// server/cskh.js - CSKH đa kênh: Webhook Facebook (công khai, có ký xác thực) + API quản lý (yêu cầu đăng nhập)
const express = require('express');
const crypto = require('crypto');
const { db } = require('./db');
const { encryptSecret, decryptSecret } = require('./crypto_vault');
const { requireRole } = require('./auth');
const { resolveCustomerBankAccount } = require('./bank_accounts');
const { resolveDefaultVatRate } = require('./vat_policies');
const zaloPersonal = require('./zalo-personal');

const router = express.Router();   // API nội bộ - được mount SAU requireAuth
const webhook = express.Router();  // Webhook công khai cho Meta - mount TRƯỚC requireAuth

const GRAPH = `https://graph.facebook.com/${process.env.FB_GRAPH_VERSION || 'v21.0'}`;
const DEFAULT_VERIFY_TOKEN = 'tiachop_cskh_verify_token_2026';

// -----------------------------------------------------------------------------
// Khởi tạo bảng
// -----------------------------------------------------------------------------
function initCSKHTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_channels (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      name TEXT NOT NULL,
      page_id TEXT,
      access_token TEXT,
      verify_token TEXT,
      app_secret TEXT,
      status TEXT DEFAULT 'ACTIVE',
      metadata TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS chat_conversations (
      id TEXT PRIMARY KEY,
      channel_id TEXT,
      platform TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      sender_name TEXT,
      sender_avatar TEXT,
      sender_phone TEXT,
      customer_id TEXT,
      status TEXT DEFAULT 'OPEN',
      last_message TEXT,
      last_message_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      assigned_user_id TEXT,
      unread_count INTEGER DEFAULT 0,
      tags TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES customers(id)
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      sender_type TEXT NOT NULL,
      sender_name TEXT,
      message_text TEXT,
      attachments TEXT,
      suggested_order_data TEXT,
      status TEXT DEFAULT 'SENT',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id)
    );
  `);

  // Migration: mã tin nhắn Facebook (mid) để chống xử lý trùng khi Meta gửi lại webhook
  try { db.exec('ALTER TABLE chat_messages ADD COLUMN mid TEXT'); } catch (e) { /* đã có */ }
  for (const sql of [
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_messages_mid ON chat_messages(mid) WHERE mid IS NOT NULL',
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_conv_sender ON chat_conversations(platform, sender_id)',
    'CREATE INDEX IF NOT EXISTS idx_chat_messages_conv ON chat_messages(conversation_id, created_at)'
  ]) {
    try { db.exec(sql); } catch (e) { console.warn('[CSKH index]', e.message); }
  }

  const existingFb = db.prepare("SELECT id FROM chat_channels WHERE platform = 'FACEBOOK'").get();
  if (!existingFb) {
    db.prepare(`
      INSERT INTO chat_channels (id, platform, name, page_id, verify_token, status)
      VALUES ('channel_fb_main', 'FACEBOOK', 'Fanpage Facebook Tia Chớp', '', ?, 'ACTIVE')
    `).run(DEFAULT_VERIFY_TOKEN);
  }

  // Dọn tin nhắn AGENT bị nhân đôi trước đây (bản ERP chưa có mid vs bản FB sync có mid)
  try {
    db.prepare(`
      DELETE FROM chat_messages
      WHERE sender_type != 'CUSTOMER'
        AND (mid IS NULL OR mid = '')
        AND EXISTS (
          SELECT 1 FROM chat_messages m2
          WHERE m2.conversation_id = chat_messages.conversation_id
            AND m2.id != chat_messages.id
            AND m2.sender_type != 'CUSTOMER'
            AND m2.mid IS NOT NULL AND m2.mid != ''
            AND TRIM(m2.message_text) = TRIM(chat_messages.message_text)
            AND ABS(strftime('%s', m2.created_at) - strftime('%s', chat_messages.created_at)) <= 600
        )
    `).run();
  } catch (_) {}
}
initCSKHTables();

const cskhAiIntake = require('./cskh_ai_intake');
cskhAiIntake.initIntakeSchema();

let customMessengerSender = null;
function setMessengerSender(fn) {
  customMessengerSender = typeof fn === 'function' ? fn : null;
}
function resetMessengerSender() {
  customMessengerSender = null;
}

async function sendFacebookTextMessage(channelOrId, psid, text) {
  let channel = null;
  if (channelOrId && typeof channelOrId === 'object') {
    channel = channelOrId;
  } else if (typeof channelOrId === 'string' && channelOrId.trim()) {
    channel = getFbChannelById(channelOrId.trim()) || getFbChannel();
  } else {
    channel = getFbChannel();
  }

  const recipientId = String(psid || '');
  const msgText = String(text || '');

  if (customMessengerSender) {
    try {
      const r = await customMessengerSender({ channel, psid: recipientId, text: msgText });
      if (!r || typeof r !== 'object') {
        return { ok: Boolean(r), messageId: null, warning: null, error: r ? null : 'Gửi Messenger thất bại' };
      }
      if (r.error) {
        return { ok: false, messageId: null, warning: r.error, error: r.error };
      }
      return {
        ok: r.ok !== undefined ? Boolean(r.ok) : true,
        messageId: r.messageId || r.message_id || null,
        warning: r.warning || null,
        error: null
      };
    } catch (e) {
      return { ok: false, messageId: null, warning: e.message, error: e.message };
    }
  }

  if (recipientId.startsWith('sim_')) {
    return {
      ok: true,
      messageId: `sim_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      warning: null,
      error: null
    };
  }

  if (!channel?.access_token) {
    const warn = 'Chưa cấu hình Page Access Token nên tin chưa được gửi tới khách.';
    return { ok: false, messageId: null, warning: warn, error: warn };
  }

  try {
    const payload = { recipient: { id: recipientId }, messaging_type: 'RESPONSE', message: { text: msgText } };
    let r = await graph('/me/messages', channel.access_token, { method: 'POST', body: payload });
    // Nếu một ứng dụng khác (Meta AI Agent / Page Inbox) đang giữ quyền thread → tự động tiếp quản rồi gửi lại
    if (r.error && (r.error.code === 10 || /thread|kiểm soát/i.test(r.error.message || ''))) {
      await graph('/me/take_thread_control', channel.access_token, {
        method: 'POST',
        body: { recipient: { id: recipientId }, metadata: 'ERP Tia Chop takeover' }
      }).catch(() => null);
      r = await graph('/me/messages', channel.access_token, { method: 'POST', body: payload });
    }
    if (r.error) {
      return { ok: false, messageId: null, warning: r.error.message, error: r.error.message };
    }
    return {
      ok: true,
      messageId: r.message_id ? String(r.message_id) : null,
      warning: null,
      error: null
    };
  } catch (e) {
    const warn = 'Không kết nối được Facebook: ' + e.message;
    return { ok: false, messageId: null, warning: warn, error: warn };
  }
}

cskhAiIntake.setChannelSender(async ({ platform, channelId, conversationId, senderId, text }) => {
  const p = String(platform || '').toUpperCase();
  if (p === 'FACEBOOK') {
    let ch = channelId ? getFbChannelById(channelId) : null;
    if (!ch && conversationId) {
      const conv = db.prepare('SELECT channel_id FROM chat_conversations WHERE id = ?').get(conversationId);
      if (conv?.channel_id) ch = getFbChannelById(conv.channel_id);
    }
    if (!ch) ch = getFbChannel();
    return await sendFacebookTextMessage(ch, senderId, text);
  }
  if (p === 'ZALO') {
    try {
      const r = await zaloPersonal.sendTextMessage(senderId, text);
      return {
        ok: true,
        messageId: r?.msgId ? String(r.msgId) : (r?.messageId || r?.message_id || null),
        warning: null,
        error: null
      };
    } catch (e) {
      return { ok: false, messageId: null, warning: e.message, error: e.message };
    }
  }
  return { ok: false, messageId: null, warning: null, error: `Kênh không hỗ trợ: ${platform}` };
});

zaloPersonal.setIncomingCustomerHandler((evt) => cskhAiIntake.onIncomingCustomerMessage(evt));

function generateId(prefix = 'cskh') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

// Gọi Graph API: token đặt ở header (không để lộ trên URL/log), có timeout
async function graph(path, token, { method = 'GET', body, timeoutMs = 8000 } = {}) {
  const res = await fetch(`${GRAPH}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs)
  });
  return res.json();
}

function decryptChannelRow(ch) {
  if (!ch) return ch;
  return { ...ch, access_token: decryptSecret(ch.access_token), app_secret: decryptSecret(ch.app_secret) };
}

function getFbChannel(pageId) {
  if (pageId) {
    const byPage = db.prepare("SELECT * FROM chat_channels WHERE platform = 'FACEBOOK' AND page_id = ? AND status = 'ACTIVE'").get(String(pageId));
    if (byPage) return decryptChannelRow(byPage);
  }
  return decryptChannelRow(db.prepare("SELECT * FROM chat_channels WHERE platform = 'FACEBOOK' AND status = 'ACTIVE' ORDER BY (id = 'channel_fb_main') DESC, (page_id != '') DESC, created_at ASC LIMIT 1").get());
}

function getFbChannelById(channelId) {
  if (!channelId) return null;
  return decryptChannelRow(db.prepare("SELECT * FROM chat_channels WHERE id = ? AND platform = 'FACEBOOK'").get(String(channelId)) || null);
}

function getAllFbChannels() {
  return db.prepare(`
    SELECT * FROM chat_channels
    WHERE platform = 'FACEBOOK' AND status = 'ACTIVE' AND page_id IS NOT NULL AND TRIM(page_id) != '' AND access_token IS NOT NULL AND TRIM(access_token) != ''
    ORDER BY (id = 'channel_fb_main') DESC, created_at ASC
  `).all().map(decryptChannelRow);
}

async function resolvePageAccessToken(pageId, rawToken, appSecret = '') {
  if (!pageId || !rawToken) return { token: rawToken, exchangedNote: '' };
  try {
    const me = await graph('/me?fields=id,name', rawToken);
    if (me && me.id && String(me.id) !== String(pageId)) {
      let userToken = rawToken;
      if (appSecret) {
        const appInfo = await graph('/app?fields=id', userToken).catch(() => null);
        if (appInfo && appInfo.id) {
          const ex = await graph(
            `/oauth/access_token?grant_type=fb_exchange_token&client_id=${encodeURIComponent(appInfo.id)}&client_secret=${encodeURIComponent(appSecret)}&fb_exchange_token=${encodeURIComponent(userToken)}`,
            userToken
          ).catch(() => null);
          if (ex && ex.access_token) userToken = ex.access_token;
        }
      }
      let pageTok = '';
      const directPage = await graph(`/${encodeURIComponent(pageId)}?fields=access_token,name`, userToken).catch(() => null);
      if (directPage && directPage.access_token) {
        pageTok = directPage.access_token;
      } else {
        const accs = await graph('/me/accounts?fields=id,name,access_token&limit=50', userToken).catch(() => null);
        const hit = (accs?.data || []).find(p => String(p.id) === String(pageId) && p.access_token);
        if (hit) pageTok = hit.access_token;
      }
      if (pageTok) {
        return {
          token: pageTok,
          exchangedNote: appSecret
            ? 'Đã tự động đổi User Token sang Page Access Token vĩnh viễn!'
            : 'Đã tự động đổi User Token sang Page Access Token!'
        };
      }
    }
  } catch (_) {}
  return { token: rawToken, exchangedNote: '' };
}

function verifySignature(req, secret) {
  const sig = req.get('x-hub-signature-256');
  if (!sig || !req.rawBody) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(req.rawBody).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// -----------------------------------------------------------------------------
// 1. WEBHOOK FACEBOOK (công khai)
// -----------------------------------------------------------------------------
webhook.get('/facebook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  const channels = db.prepare("SELECT verify_token FROM chat_channels WHERE platform = 'FACEBOOK' AND status = 'ACTIVE'").all();
  const validTokens = new Set([DEFAULT_VERIFY_TOKEN, ...channels.map(c => c.verify_token).filter(Boolean)]);

  if (mode === 'subscribe' && token && validTokens.has(token)) {
    console.log('✅ Webhook Facebook xác thực thành công');
    return res.status(200).send(String(challenge));
  }
  console.warn('❌ Webhook Facebook xác thực thất bại (sai Verify Token)');
  res.sendStatus(403);
});

webhook.post('/facebook', async (req, res) => {
  try {
    const body = req.body || {};
    if (body.object !== 'page' || !Array.isArray(body.entry)) return res.sendStatus(404);

    const insertMsg = db.prepare(`
      INSERT OR IGNORE INTO chat_messages (id, conversation_id, sender_type, sender_name, message_text, attachments, suggested_order_data, mid)
      VALUES (?, ?, 'CUSTOMER', ?, ?, ?, ?, ?)
    `);
    const pendingIntakeEvents = [];

    for (const entry of body.entry) {
      const channel = getFbChannel(entry.id);
      if (!channel) continue;
      // Page gửi tới phải khớp Page đã cấu hình (nếu đã cấu hình)
      if (channel.page_id && String(entry.id) !== String(channel.page_id)) continue;

      // Xác thực chữ ký Meta nếu đã khai báo App Secret
      if (channel.app_secret) {
        if (!verifySignature(req, channel.app_secret)) {
          console.warn('❌ Webhook Facebook: chữ ký X-Hub-Signature-256 không hợp lệ, bỏ qua');
          return res.sendStatus(403);
        }
      }

      // Hỗ trợ cả entry.messaging (chính) và entry.standby (khi Meta AI Agent / Business Suite đang giữ luồng)
      const events = [...(entry.messaging || []), ...(entry.standby || [])];
      if (events.length > 0) {
        console.log(`📩 [FB Webhook] Nhận ${events.length} sự kiện từ Page ${entry.id}`);
      }
      for (const ev of events) {
        const psid = ev?.sender?.id;
        const msg = ev?.message;
        if (!psid || !msg || msg.is_echo) continue;

        const hasAttachment = Array.isArray(msg.attachments) && msg.attachments.length > 0;
        const text = String(msg.text || '').slice(0, 5000) || (hasAttachment ? '[Hình ảnh / tệp đính kèm]' : '');
        if (!text) continue;
        const attachments = hasAttachment ? JSON.stringify(msg.attachments) : '[]';

        // Chỉ gọi lấy hồ sơ khi là hội thoại mới (tránh chậm & tốn quota)
        const existing = db.prepare("SELECT id, sender_name FROM chat_conversations WHERE platform = 'FACEBOOK' AND sender_id = ? AND (channel_id = ? OR channel_id IS NULL)").get(psid, channel.id);
        let senderName = existing?.sender_name || `Khách Facebook (${psid.slice(-4)})`;
        let senderAvatar = '';
        if ((!existing || /^Khách Facebook \(/.test(existing.sender_name || '')) && channel.access_token) {
          try {
            const p = await graph(`/${psid}?fields=first_name,last_name,profile_pic`, channel.access_token, { timeoutMs: 3000 });
            if (p && (p.first_name || p.last_name)) {
              senderName = `${p.last_name || ''} ${p.first_name || ''}`.trim();
              senderAvatar = p.profile_pic || '';
            }
          } catch (e) { /* bỏ qua, dùng tên mặc định */ }
        }

        const suggested = analyzeMessageForPrintingOrder(text);

        db.transaction(() => {
          let convId = existing?.id;
          if (!convId) {
            const recheck = db.prepare("SELECT id FROM chat_conversations WHERE platform = 'FACEBOOK' AND sender_id = ?").get(psid);
            convId = recheck?.id;
          }
          if (!convId) {
            convId = generateId('conv');
            db.prepare(`
              INSERT INTO chat_conversations (id, channel_id, platform, sender_id, sender_name, sender_avatar, last_message, last_message_at, unread_count)
              VALUES (?, ?, 'FACEBOOK', ?, ?, ?, ?, CURRENT_TIMESTAMP, 0)
            `).run(convId, channel.id, psid, senderName, senderAvatar, text);
          }
          const msgId = generateId('msg');
          const r = insertMsg.run(msgId, convId, senderName, text, attachments,
            suggested ? JSON.stringify(suggested) : null, msg.mid || null);
          if (r.changes === 0) return; // webhook gửi lại → đã xử lý rồi
          db.prepare(`
            UPDATE chat_conversations
            SET last_message = ?, last_message_at = CURRENT_TIMESTAMP, unread_count = unread_count + 1,
                status = CASE WHEN status IN ('RESOLVED','ORDERED') THEN 'OPEN' ELSE status END,
                sender_name = CASE WHEN ? != '' THEN ? ELSE sender_name END,
                sender_avatar = CASE WHEN ? != '' THEN ? ELSE sender_avatar END,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).run(text, senderName, senderName, senderAvatar, senderAvatar, convId);
          pendingIntakeEvents.push({
            conversationId: convId,
            messageId: msgId,
            platform: 'FACEBOOK',
            channelId: channel.id,
            isHistorical: false
          });
        })();
      }
    }
    res.status(200).send('EVENT_RECEIVED');
    for (const evt of pendingIntakeEvents) {
      Promise.resolve(cskhAiIntake.onIncomingCustomerMessage(evt)).catch(err => {
        console.warn('[CSKH AI Webhook Intake]', err.message);
      });
    }
  } catch (err) {
    console.error('Lỗi tiếp nhận Webhook Facebook:', err.message);
    res.sendStatus(500); // Meta sẽ gửi lại; mid chống trùng
  }
});

// -----------------------------------------------------------------------------
// 2. AI/NLP bóc tách yêu cầu in ấn từ tin nhắn
// -----------------------------------------------------------------------------
const L = '\\p{L}';
const word = alts => new RegExp(`(?<!${L})(?:${alts})(?!${L})`, 'iu');
const RE_INTENT = word('in|in ấn|báo giá|bao gia|in an|decal|sticker|tem|nhãn|namecard|card|danh thiếp|catalogue|tờ rơi|brochure|hiflex|standee');
const RE_STICKER = word('decal|sticker|tem|nhãn');
const RE_CARD = word('namecard|card|danh thiếp');
const RE_FLYER = word('tờ rơi|flyer');
const RE_CATALOG = word('catalogue|cuốn|sách');

function analyzeMessageForPrintingOrder(text) {
  if (!text || !RE_INTENT.test(text)) return null;

  const result = {
    detected: true, product_name: 'Ấn phẩm in', specs: '', quantity: 1000, unit: 'cái',
    customer_phone: null, customer_name: null, estimated_price: null
  };
  const specParts = [];

  if (RE_STICKER.test(text)) {
    result.product_name = 'Sticker / Tem Decal'; result.unit = 'con';
    specParts.push('Decal Giấy, In KTS, bế demi thành phẩm');
  } else if (RE_CARD.test(text)) {
    result.product_name = 'Namecard / Danh thiếp'; result.unit = 'hộp'; result.quantity = 5;
    specParts.push('Giấy C300, In 2 mặt, Cán màng mờ 2 mặt, hộp mica');
  } else if (RE_FLYER.test(text)) {
    result.product_name = 'Tờ rơi / Flyer'; result.unit = 'tờ';
    specParts.push('Khổ A5, Giấy C150, In màu 2 mặt');
  } else if (RE_CATALOG.test(text)) {
    result.product_name = 'Catalogue / Cuốn'; result.unit = 'cuốn';
    specParts.push('Khổ A4, Bìa C300 cán màng, ruột C150, bấm 2 kim giữa');
  }

  // SĐT (trước, rồi loại khỏi chuỗi để không bị nhầm thành số lượng)
  let rest = text;
  const phone = text.match(/(?<!\d)(?:\+?84|0)([35789]\d{8})(?!\d)/);
  if (phone) { result.customer_phone = '0' + phone[1]; rest = text.replace(phone[0], ' '); }

  const qty = rest.match(/(?<!\p{L})(?:sl|số lượng|in|làm)\s*[:=]?\s*(\d[\d.,]*)\s*(con|cái|tờ|hộp|bộ|cuốn)?/iu)
    || rest.match(/(\d[\d.,]*)\s*(con|cái|tờ|hộp|bộ|cuốn)(?!\p{L})/iu);
  if (qty) {
    const n = parseInt(qty[1].replace(/[.,]/g, ''), 10);
    if (Number.isFinite(n) && n > 0 && n <= 10000000) {
      result.quantity = n;
      if (qty[2]) result.unit = qty[2].toLowerCase();
    }
  }

  const size = rest.match(/(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(cm|mm)?/i);
  if (size) specParts.push(`Kích thước: ${size[1]}x${size[2]}${(size[3] || 'cm').toLowerCase()}`);

  result.specs = specParts.join(' - ');
  return result;
}

// -----------------------------------------------------------------------------
// 3. API NỘI BỘ (đã qua requireAuth)
// -----------------------------------------------------------------------------
router.get('/conversations', (req, res) => {
  try {
    const { status, platform, q, unread_only, channel_id } = req.query;
    let query = `
      SELECT c.*,
             COALESCE(c.ai_intake_state, 'IDLE') AS ai_intake_state,
             COALESCE(c.ai_paused, 0) AS ai_paused,
             cust.name as customer_name, cust.code as customer_code, cust.phone as customer_phone,
             ch.name as channel_name, ch.page_id as channel_page_id,
             (SELECT qr.id FROM cskh_quote_requests qr WHERE qr.conversation_id = c.id AND qr.status IN ('PENDING_PRICE', 'SEND_FAILED') ORDER BY qr.created_at DESC, qr.rowid DESC LIMIT 1) AS pending_quote_id,
             (SELECT qr.quote_code FROM cskh_quote_requests qr WHERE qr.conversation_id = c.id AND qr.status IN ('PENDING_PRICE', 'SEND_FAILED') ORDER BY qr.created_at DESC, qr.rowid DESC LIMIT 1) AS pending_quote_code,
             (SELECT qr.status FROM cskh_quote_requests qr WHERE qr.conversation_id = c.id AND qr.status IN ('PENDING_PRICE', 'SEND_FAILED') ORDER BY qr.created_at DESC, qr.rowid DESC LIMIT 1) AS pending_quote_status
      FROM chat_conversations c
      LEFT JOIN customers cust ON c.customer_id = cust.id
      LEFT JOIN chat_channels ch ON c.channel_id = ch.id
      WHERE 1=1
    `;
    const params = [];
    if (status && status !== 'ALL') { query += ' AND c.status = ?'; params.push(status); }
    if (platform && platform !== 'ALL') { query += ' AND c.platform = ?'; params.push(platform); }
    if (channel_id && channel_id !== 'ALL') { query += ' AND c.channel_id = ?'; params.push(channel_id); }
    if (unread_only === '1') { query += ' AND COALESCE(c.unread_count, 0) > 0'; }
    if (q) {
      query += ' AND (c.sender_name LIKE ? OR c.sender_phone LIKE ? OR c.last_message LIKE ? OR cust.name LIKE ? OR ch.name LIKE ?)';
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }
    query += ' ORDER BY c.last_message_at DESC LIMIT 100';
    res.json(db.prepare(query).all(...params));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Liên kết / gỡ liên kết hội thoại CSKH với khách hàng ERP
router.put('/conversations/:id/link-customer', (req, res) => {
  try {
    const conv = db.prepare('SELECT id FROM chat_conversations WHERE id = ?').get(req.params.id);
    if (!conv) return res.status(404).json({ error: 'Không tìm thấy hội thoại' });
    const customerId = req.body?.customer_id ? String(req.body.customer_id).trim() : null;
    if (customerId) {
      const cust = db.prepare('SELECT id, phone FROM customers WHERE id = ?').get(customerId);
      if (!cust) return res.status(404).json({ error: 'Không tìm thấy khách hàng ERP' });
      db.prepare("UPDATE chat_conversations SET customer_id = ?, sender_phone = COALESCE(NULLIF(sender_phone, ''), ?) WHERE id = ?")
        .run(cust.id, cust.phone || '', conv.id);
    } else {
      db.prepare('UPDATE chat_conversations SET customer_id = NULL WHERE id = ?').run(conv.id);
    }
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Tóm tắt nhanh lịch sử đơn & công nợ của khách hàng đang chat
router.get('/conversations/:id/customer-summary', (req, res) => {
  try {
    const conv = db.prepare('SELECT customer_id FROM chat_conversations WHERE id = ?').get(req.params.id);
    if (!conv || !conv.customer_id) {
      return res.json({
        linked: false,
        resolved_bank_account: resolveCustomerBankAccount(null),
        resolved_vat: resolveDefaultVatRate()
      });
    }
    const cust = db.prepare('SELECT id, code, name, phone, address, bank_account_id, vat_policy_id FROM customers WHERE id = ?').get(conv.customer_id);
    if (!cust) {
      return res.json({
        linked: false,
        resolved_bank_account: resolveCustomerBankAccount(null),
        resolved_vat: resolveDefaultVatRate()
      });
    }

    const agg = db.prepare(`
      SELECT COUNT(id) AS orders_count,
             COALESCE(SUM(total_selling), 0) AS total_revenue,
             COALESCE(SUM(CASE WHEN payment_status != 'PAID' THEN remaining_amount ELSE 0 END), 0) AS total_debt
      FROM orders
      WHERE customer_id = ? AND type = 'ORDER' AND status != 'CANCELLED'
    `).get(cust.id) || {};

    const recentOrders = db.prepare(`
      SELECT id, code, status, payment_status, total_selling, remaining_amount, created_at
      FROM orders
      WHERE customer_id = ? AND type = 'ORDER' AND status != 'CANCELLED'
      ORDER BY created_at DESC
      LIMIT 3
    `).all(cust.id);

    res.json({
      linked: true,
      customer: cust,
      orders_count: Number(agg.orders_count) || 0,
      total_revenue: Math.round(Number(agg.total_revenue) || 0),
      total_debt: Math.round(Number(agg.total_debt) || 0),
      recent_orders: recentOrders,
      resolved_bank_account: resolveCustomerBankAccount(cust),
      resolved_vat: resolveDefaultVatRate({ customerOrId: cust })
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/conversations/:id/messages', (req, res) => {
  try {
    const messages = db.prepare(
      'SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC'
    ).all(req.params.id);
    db.prepare('UPDATE chat_conversations SET unread_count = 0 WHERE id = ?').run(req.params.id);
    res.json(messages);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/conversations/:id/reply', async (req, res) => {
  try {
    const text = String(req.body?.message_text || '').trim();
    if (!text) return res.status(400).json({ error: 'Nội dung tin nhắn không được để trống' });
    if (text.length > 2000) return res.status(400).json({ error: 'Tin nhắn quá dài (tối đa 2000 ký tự)' });

    const conv = db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(req.params.id);
    if (!conv) return res.status(404).json({ error: 'Không tìm thấy cuộc hội thoại' });

    const msgId = generateId('msg');
    const senderName = req.user?.full_name || req.user?.username || 'Nhân viên CSKH';
    let status = 'SENT';
    let warning = null;
    let fbMid = null;

    if (conv.sender_id.startsWith('sim_') && !(conv.platform === 'FACEBOOK' && customMessengerSender)) {
      status = 'SENT';
    } else if (conv.platform === 'FACEBOOK') {
      const channel = (conv.channel_id ? getFbChannelById(conv.channel_id) : null) || getFbChannel();
      const sendRes = await sendFacebookTextMessage(channel, conv.sender_id, text);
      if (!sendRes.ok) {
        status = 'FAILED';
        warning = sendRes.warning || sendRes.error;
      } else if (sendRes.messageId && !String(sendRes.messageId).startsWith('sim_')) {
        fbMid = String(sendRes.messageId);
      }
    } else if (conv.platform === 'ZALO') {
      try {
        await zaloPersonal.sendTextMessage(conv.sender_id, text);
      } catch (e) {
        status = 'FAILED';
        warning = e.message || 'Không gửi được tin nhắn Zalo cá nhân';
      }
    }

    db.transaction(() => {
      db.prepare(`INSERT INTO chat_messages (id, conversation_id, sender_type, sender_name, message_text, mid, status)
                  VALUES (?, ?, 'AGENT', ?, ?, ?, ?)`).run(msgId, conv.id, senderName, text, fbMid, status);
      db.prepare('UPDATE chat_conversations SET last_message = ?, last_message_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(text, conv.id);
    })();

    res.json({ success: true, id: msgId, delivered: status === 'SENT', warning });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tạo hội thoại thử (chỉ Admin)
router.post('/conversations/simulate', requireRole('ADMIN'), (req, res) => {
  try {
    const sender_name = String(req.body?.sender_name || 'Khách Hàng Facebook (Test)').slice(0, 100);
    const message_text = String(req.body?.message_text || 'Shop ơi báo giá in 1.000 tem decal 5x5cm bế demi').slice(0, 2000);
    const convId = generateId('conv');
    db.transaction(() => {
      db.prepare(`INSERT INTO chat_conversations (id, channel_id, platform, sender_id, sender_name, last_message, unread_count)
                  VALUES (?, 'channel_fb_main', 'FACEBOOK', ?, ?, ?, 1)`).run(convId, 'sim_' + Date.now(), sender_name, message_text);
      const suggested = analyzeMessageForPrintingOrder(message_text);
      db.prepare(`INSERT INTO chat_messages (id, conversation_id, sender_type, sender_name, message_text, suggested_order_data)
                  VALUES (?, ?, 'CUSTOMER', ?, ?, ?)`).run(generateId('msg'), convId, sender_name, message_text, suggested ? JSON.stringify(suggested) : null);
    })();
    res.json({ success: true, conversation_id: convId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/conversations/:id/ai-analyze', async (req, res) => {
  try {
    const { analyzeConversationWithGemini } = require('./ai_assistant');
    const allRows = db.prepare(`
      SELECT sender_type, sender_name, message_text FROM chat_messages
      WHERE conversation_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 20
    `).all(req.params.id).reverse();

    const fallbackAnalyzer = () => {
      const customerRows = allRows.filter(r => r.sender_type === 'CUSTOMER');
      let merged = null;
      let phone = null;
      for (const r of customerRows) {
        const a = analyzeMessageForPrintingOrder(r.message_text);
        if (!a) continue;
        if (a.customer_phone) phone = a.customer_phone;
        merged = a;
      }
      if (merged) merged.customer_phone = merged.customer_phone || phone;
      return merged;
    };

    const conv = db.prepare('SELECT customer_id, sender_name FROM chat_conversations WHERE id = ?').get(req.params.id);
    const result = await analyzeConversationWithGemini(allRows, fallbackAnalyzer, {
      customerId: conv?.customer_id || null,
      customerName: conv?.sender_name || ''
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =============================================================================
// 3B. AI SALES AGENT: TỰ TẠO PHIẾU BÁO GIÁ + XUẤT VIETQR + GỬI NGAY TRONG CHAT CSKH
// =============================================================================
function createQuoteAndVietQrForConversation(conv, payload = {}, actor = 'AI Sales Agent') {
  const { buildVietQrInfo } = require('./autopilot');

  // Chuẩn hóa danh sách nhiều hạng mục (hoặc fallback 1 món nếu truyền dạng cũ)
  const rawList = (Array.isArray(payload.items) && payload.items.length > 0)
    ? payload.items
    : [{
        product_name: payload.product_name || 'Ấn phẩm in ấn',
        quantity: payload.quantity || 100,
        unit: payload.unit || 'cái',
        specs: payload.specs || '',
        unit_price: payload.unit_price || 0,
        unit_cost: payload.unit_cost || 0,
        total_selling: payload.total_selling || 0
      }];

  const normalizedItems = rawList.map(it => {
    const qty = Math.max(1, Math.round(Number(it.quantity) || 1));
    const uPrice = Math.max(0, Number(it.unit_price ?? it.estimated_unit_price) || 0);
    const uCost = Math.max(0, Number(it.unit_cost ?? it.estimated_unit_cost) || 0);
    const lineSelling = (it.total_selling || it.estimated_total)
      ? Math.round(Number(it.total_selling ?? it.estimated_total))
      : Math.round(uPrice * qty);
    const finalUnitPrice = uPrice > 0 ? uPrice : (lineSelling > 0 ? Math.round(lineSelling / qty) : 0);
    const lineCost = Math.round(uCost * qty);
    return {
      item_name: String(it.item_name || it.product_name || 'Ấn phẩm in ấn').trim(),
      specs: String(it.calc_specs || it.specs || '').trim(),
      quantity: qty,
      unit: String(it.unit || 'cái').trim(),
      unit_price: finalUnitPrice,
      unit_cost: uCost,
      total_price: lineSelling,
      total_cost: lineCost,
      profit: lineSelling - lineCost
    };
  });

  const totalSellingRaw = normalizedItems.reduce((s, it) => s + it.total_price, 0)
    || Math.round(Number(payload.total_selling) || 0);
  if (totalSellingRaw <= 0) {
    throw new Error('Chưa có đơn giá / tổng tiền hợp lệ để tạo báo giá & mã VietQR.');
  }

  const isRateOmitted = payload.vat_rate === undefined || payload.vat_rate === null || (typeof payload.vat_rate === 'string' && payload.vat_rate.trim() === '');
  const rawPolicyId = (payload.vat_policy_id !== undefined && payload.vat_policy_id !== null && String(payload.vat_policy_id).trim() !== '')
    ? String(payload.vat_policy_id).trim()
    : undefined;
  const rawEffectiveAt = (payload.effective_at !== undefined && payload.effective_at !== null && String(payload.effective_at).trim() !== '')
    ? payload.effective_at
    : undefined;

  const vatResolution = resolveDefaultVatRate({
    customerOrId: conv.customer_id || null,
    policyId: rawPolicyId,
    effectiveAt: rawEffectiveAt,
    strictPolicy: true
  });

  let vatRate;
  if (isRateOmitted) {
    vatRate = vatResolution.vat_rate;
  } else {
    if (typeof payload.vat_rate === 'boolean' || typeof payload.vat_rate === 'object') {
      const err = new Error('Thuế suất VAT (%) phải là số hợp lệ từ 0 đến 100');
      err.statusCode = 400;
      throw err;
    }
    const numRate = Number(payload.vat_rate);
    if (!Number.isFinite(numRate) || numRate < 0 || numRate > 100) {
      const err = new Error('Thuế suất VAT (%) phải là số hợp lệ từ 0 đến 100');
      err.statusCode = 400;
      throw err;
    }
    vatRate = Math.round(numRate * 100) / 100;
  }
  const vatPolicyId = rawPolicyId || vatResolution.policy_id || null;
  const vatEffectiveAt = vatResolution.effective_at;

  const vatAmount = Math.round((totalSellingRaw * vatRate) / 100);
  const grandTotal = totalSellingRaw + vatAmount;
  const totalCost = normalizedItems.reduce((s, it) => s + it.total_cost, 0);
  const grossProfit = totalSellingRaw - totalCost;
  const depositPercent = [50, 100].includes(Number(payload.deposit_percent)) ? Number(payload.deposit_percent) : 50;
  const qrAmount = Math.max(1000, Math.round((grandTotal * depositPercent) / 100));

  const docType = payload.doc_type === 'ORDER' ? 'ORDER' : 'QUOTE';
  const prefix = docType === 'ORDER' ? 'DH' : 'BG';
  const orderId = `ord_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const orderStamp = `${prefix}_${String(Date.now()).slice(-8)}`;
  let orderCode = orderStamp;
  if (db.prepare('SELECT 1 FROM orders WHERE code = ?').get(orderCode)) {
    let found = null;
    for (let i = 0; i < 50; i++) {
      const candidate = `${orderStamp}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      if (!db.prepare('SELECT 1 FROM orders WHERE code = ?').get(candidate)) {
        found = candidate;
        break;
      }
    }
    orderCode = found || `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  }
  const initialStatus = docType === 'ORDER' ? 'ORDER_CONFIRMED' : 'QUOTE_SENT';

  let customerId = conv.customer_id || null;
  db.transaction(() => {
    // Tự liên kết hoặc tạo nhanh khách hàng nếu hội thoại chưa gắn khách ERP
    if (!customerId) {
      const phone = String(payload.customer_phone || conv.sender_phone || '').replace(/\s+/g, '');
      if (phone) {
        const byPhone = db.prepare('SELECT id FROM customers WHERE phone = ? LIMIT 1').get(phone);
        if (byPhone) customerId = byPhone.id;
      }
      if (!customerId) {
        customerId = `cust_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        let custCode = `KH_${String(Date.now()).slice(-6)}`;
        if (db.prepare('SELECT 1 FROM customers WHERE code = ?').get(custCode)) {
          custCode = `KH_${String(Date.now()).slice(-6)}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        }
        db.prepare(`
          INSERT INTO customers (id, code, name, phone, address, customer_group, notes)
          VALUES (?, ?, ?, ?, ?, 'RETAIL', ?)
        `).run(
          customerId,
          custCode,
          String(conv.sender_name || 'Khách chat CSKH').trim(),
          phone,
          String(payload.customer_address || '').trim(),
          `Tạo tự động bởi AI Sales Agent từ ${conv.platform}`
        );
      }
      db.prepare('UPDATE chat_conversations SET customer_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(customerId, conv.id);
    }

    db.prepare(`
      INSERT INTO orders (
        id, code, type, customer_id, status,
        vat_rate, vat_amount, vat_policy_id, vat_effective_at, discount_amount, shipping_fee, shipping_payer,
        total_selling, total_cost, gross_profit, deposit_amount, remaining_amount,
        payment_status, recipient_name, recipient_phone, shipping_address, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'CUSTOMER', ?, ?, ?, 0, ?, 'UNPAID', ?, ?, ?, ?)
    `).run(
      orderId, orderCode, docType, customerId, initialStatus,
      vatRate, vatAmount, vatPolicyId, vatEffectiveAt,
      grandTotal, totalCost, grossProfit, grandTotal,
      String(conv.sender_name || '').trim(),
      String(payload.customer_phone || conv.sender_phone || '').trim(),
      String(payload.customer_address || '').trim(),
      `Tạo nhanh bởi AI Sales Agent (${actor}) từ chat ${conv.platform}`
    );

    const insItem = db.prepare(`
      INSERT INTO order_items (
        id, order_id, item_name, specs, quantity, unit,
        unit_cost, total_cost, unit_price, total_price, profit
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    normalizedItems.forEach((it, idx) => {
      const itemId = `oi_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
      insItem.run(
        itemId, orderId, it.item_name, it.specs, it.quantity, it.unit,
        it.unit_cost, it.total_cost, it.unit_price, it.total_price, it.profit
      );
    });
  })();

  const vietqr = buildVietQrInfo({
    code: orderCode,
    customer_id: customerId,
    total_selling: grandTotal,
    deposit_amount: 0,
    remaining_amount: qrAmount
  });

  const fmt = n => Math.round(Number(n) || 0).toLocaleString('vi-VN') + ' đ';
  const payLabel = depositPercent === 100 ? 'Thanh toán 100%' : `Đặt cọc ${depositPercent}%`;
  const customDraft = String(payload.reply_text || '').trim();
  const itemsText = normalizedItems.length > 1
    ? normalizedItems.map((it, i) => `${i + 1}. ${it.item_name} (${it.quantity.toLocaleString('vi-VN')} ${it.unit}${it.specs ? ` — ${it.specs}` : ''}): ${fmt(it.total_price)}`).join('\n')
    : `📦 Sản phẩm: ${normalizedItems[0].item_name}${normalizedItems[0].specs ? `\n✨ Quy cách: ${normalizedItems[0].specs}` : ''}\n🔢 Số lượng: ${normalizedItems[0].quantity.toLocaleString('vi-VN')} ${normalizedItems[0].unit}`;

  const baseBody = customDraft || (
    `⚡ BÁO GIÁ IN ẤN — MÃ PHIẾU ${orderCode}\n` +
    `${itemsText}\n` +
    `💵 Thành tiền (chưa VAT): ${fmt(totalSellingRaw)}` +
    (vatRate > 0 ? `\n🧾 Thuế VAT (${vatRate}%): ${fmt(vatAmount)}\n💰 TỔNG CỘNG (gồm VAT): ${fmt(grandTotal)}` : `\n💰 TỔNG CỘNG: ${fmt(grandTotal)}`)
  );

  const qrBlock = vietqr.qr_url
    ? `\n\n💳 THÔNG TIN CHUYỂN KHOẢN (${payLabel}: ${fmt(qrAmount)}):\n` +
      `• Ngân hàng: ${vietqr.bank_name}\n` +
      `• Số TK: ${vietqr.account_no}\n` +
      `• Chủ TK: ${vietqr.account_name}\n` +
      `• Nội dung CK: ${vietqr.transfer_content}\n` +
      `👉 Anh/chị quét mã VietQR bên dưới để chốt đơn, hệ thống tự động xác nhận ngay khi nhận được tiền ạ!`
    : '';

  return {
    order_id: orderId,
    order_code: orderCode,
    doc_type: docType,
    customer_id: customerId,
    items_count: normalizedItems.length,
    total_selling: totalSellingRaw,
    vat_rate: vatRate,
    vat_amount: vatAmount,
    vat_policy_id: vatPolicyId,
    vat_effective_at: vatEffectiveAt,
    grand_total: grandTotal,
    deposit_percent: depositPercent,
    qr_amount: qrAmount,
    vietqr,
    message_text: `${baseBody}${qrBlock}`.trim()
  };
}

router.post('/conversations/:id/ai-quote-vietqr', async (req, res) => {
  try {
    const conv = db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(req.params.id);
    if (!conv) return res.status(404).json({ error: 'Không tìm thấy cuộc hội thoại' });

    const actor = req.user?.full_name || req.user?.username || 'AI Sales Agent';
    const sendToCustomer = req.body?.send_to_customer !== false;
    const result = createQuoteAndVietQrForConversation(conv, req.body || {}, actor);

    let sendStatus = 'SENT';
    let warning = null;

    if (sendToCustomer) {
      const qrUrl = result.vietqr?.qr_url || '';
      const textToSend = conv.platform === 'ZALO' && qrUrl
        ? `${result.message_text}\n🔗 Link mã VietQR: ${qrUrl}`
        : result.message_text;

      if (conv.sender_id.startsWith('sim_')) {
        sendStatus = 'SENT';
      } else if (conv.platform === 'FACEBOOK') {
        const channel = (conv.channel_id ? getFbChannelById(conv.channel_id) : null) || getFbChannel();
        if (!channel?.access_token) {
          sendStatus = 'FAILED';
          warning = 'Đã tạo phiếu báo giá & mã VietQR nhưng chưa cấu hình Page Access Token để gửi Messenger.';
        } else {
          try {
            const payloadText = { recipient: { id: conv.sender_id }, messaging_type: 'RESPONSE', message: { text: textToSend } };
            let r = await graph('/me/messages', channel.access_token, { method: 'POST', body: payloadText });
            if (r.error && (r.error.code === 10 || /thread|kiểm soát/i.test(r.error.message || ''))) {
              await graph('/me/take_thread_control', channel.access_token, {
                method: 'POST',
                body: { recipient: { id: conv.sender_id }, metadata: 'ERP Tia Chop AI Sales takeover' }
              }).catch(() => null);
              r = await graph('/me/messages', channel.access_token, { method: 'POST', body: payloadText });
            }
            if (r.error) {
              sendStatus = 'FAILED';
              warning = r.error.message;
            } else if (qrUrl) {
              // Gửi tiếp ảnh mã VietQR trực tiếp vào khung chat Messenger của khách
              await graph('/me/messages', channel.access_token, {
                method: 'POST',
                body: {
                  recipient: { id: conv.sender_id },
                  messaging_type: 'RESPONSE',
                  message: { attachment: { type: 'image', payload: { url: qrUrl, is_reusable: true } } }
                }
              }).catch(() => null);
            }
          } catch (e) {
            sendStatus = 'FAILED';
            warning = 'Không gửi được Messenger: ' + e.message;
          }
        }
      } else if (conv.platform === 'ZALO') {
        try {
          await zaloPersonal.sendTextMessage(conv.sender_id, textToSend);
        } catch (e) {
          sendStatus = 'FAILED';
          warning = 'Gửi Zalo thất bại: ' + e.message;
        }
      }

      const attachments = result.vietqr?.qr_url
        ? JSON.stringify([{ type: 'image', payload: { url: result.vietqr.qr_url }, title: `VietQR ${result.order_code}` }])
        : '[]';

      const msgId = generateId('msg');
      db.transaction(() => {
        db.prepare(`
          INSERT INTO chat_messages (id, conversation_id, sender_type, sender_name, message_text, attachments, status)
          VALUES (?, ?, 'AGENT', ?, ?, ?, ?)
        `).run(msgId, conv.id, actor, result.message_text, attachments, sendStatus);
        db.prepare(`
          UPDATE chat_conversations
          SET last_message = ?, last_message_at = CURRENT_TIMESTAMP, unread_count = 0, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(`⚡ Đã gửi Báo giá & VietQR (${result.order_code})`, conv.id);
      })();
    }

    res.json({ success: true, ...result, status: sendStatus, warning });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------------
// 3C. API AI AUTO-INTAKE & ADMIN BÁO GIÁ (TELEGRAM / ERP CSKH)
// -----------------------------------------------------------------------------
router.get('/ai-intake/config', (req, res) => {
  try {
    res.json(cskhAiIntake.getIntakeConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/ai-intake/config', requireRole('ADMIN'), (req, res) => {
  try {
    res.json(cskhAiIntake.setIntakeConfig(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/quote-requests', (req, res) => {
  try {
    res.json(cskhAiIntake.listQuoteRequests(req.query || {}));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/quote-requests/:id/quote', requireRole('ADMIN'), async (req, res) => {
  try {
    const body = req.body || {};
    const result = await cskhAiIntake.submitAdminQuote(req.params.id, {
      adminPrice: body.admin_price ?? body.adminPrice,
      adminNote: body.admin_note ?? body.adminNote ?? '',
      customMessage: body.custom_message ?? body.customMessage ?? '',
      quotedVia: 'ERP_UI',
      quotedBy: req.user?.username || req.user?.full_name || 'admin'
    });
    if (!result.ok) {
      return res.status(result.statusCode || 400).json({ error: result.error || 'Không thể gửi báo giá', ...result });
    }
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/quote-requests/:id/cancel', requireRole('ADMIN'), async (req, res) => {
  try {
    const actor = req.user?.username || req.user?.full_name || 'admin';
    const result = await cskhAiIntake.cancelQuoteRequest(req.params.id, {
      cancelledBy: actor,
      actor
    });
    if (!result.ok) {
      return res.status(result.statusCode || 400).json({ error: result.error || 'Không thể hủy yêu cầu', ...result });
    }
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/conversations/:id/ai-pause', (req, res) => {
  try {
    const result = cskhAiIntake.setConversationAiPaused(req.params.id, Boolean(req.body?.paused));
    if (!result.ok) {
      return res.status(result.statusCode || 400).json({ error: result.error || 'Không thể cập nhật trạng thái AI' });
    }
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---- Cấu hình kênh ----
const maskToken = t => (t ? `••••••${String(t).slice(-6)}` : '');

router.get('/channels', (req, res) => {
  try {
    const rows = db.prepare('SELECT * FROM chat_channels').all().map(decryptChannelRow);
    const isAdmin = req.user?.role === 'ADMIN';
    res.json(rows.map(c => ({
      id: c.id, platform: c.platform, name: c.name, status: c.status,
      connected: !!(c.page_id && c.access_token),
      has_app_secret: !!c.app_secret,
      ...(isAdmin ? {
        page_id: c.page_id, verify_token: c.verify_token,
        access_token_masked: maskToken(c.access_token), has_access_token: !!c.access_token
      } : {})
    })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/channels', requireRole('ADMIN'), async (req, res) => {
  try {
    const blank = v => (v === undefined || v === null || String(v).trim() === '' ? '' : String(v).trim());
    const name = blank(req.body?.name);
    const page_id = blank(req.body?.page_id);
    const rawToken = blank(req.body?.access_token);
    const verify_token = blank(req.body?.verify_token) || DEFAULT_VERIFY_TOKEN;
    const app_secret = blank(req.body?.app_secret);

    if (!name) return res.status(400).json({ error: 'Vui lòng nhập Tên Fanpage' });
    if (!page_id || !/^\d{5,30}$/.test(page_id)) return res.status(400).json({ error: 'Page ID Facebook chỉ gồm chữ số (5–30 ký tự)' });

    const dup = db.prepare("SELECT id, name FROM chat_channels WHERE platform = 'FACEBOOK' AND page_id = ?").get(page_id);
    if (dup) return res.status(400).json({ error: `Page ID ${page_id} đã tồn tại ở kênh "${dup.name}"` });

    const { token: finalToken, exchangedNote } = rawToken
      ? await resolvePageAccessToken(page_id, rawToken, app_secret)
      : { token: '', exchangedNote: '' };

    const id = `channel_fb_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    db.prepare(`
      INSERT INTO chat_channels (id, platform, name, page_id, access_token, verify_token, app_secret, status)
      VALUES (?, 'FACEBOOK', ?, ?, ?, ?, ?, 'ACTIVE')
    `).run(id, name, page_id, finalToken ? encryptSecret(finalToken) : '', verify_token, app_secret ? encryptSecret(app_secret) : '');

    let subscribed = null, subscribe_error = null;
    if (page_id && finalToken) {
      try {
        const s = await graph(`/${page_id}/subscribed_apps?subscribed_fields=messages,messaging_postbacks`, finalToken, { method: 'POST' });
        subscribed = !!s.success;
        if (s.error) subscribe_error = s.error.message;
      } catch (e) { subscribed = false; subscribe_error = e.message; }
    }
    res.status(201).json({ success: true, id, subscribed, subscribe_error, token_exchanged: exchangedNote });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/channels/:id', requireRole('ADMIN'), (req, res) => {
  try {
    const ch = db.prepare('SELECT * FROM chat_channels WHERE id = ?').get(req.params.id);
    if (!ch) return res.status(404).json({ error: 'Không tìm thấy kênh' });
    if (ch.id === 'channel_fb_main') {
      return res.status(400).json({ error: 'Không thể xóa kênh Fanpage chính mặc định (chỉ có thể chỉnh sửa hoặc xóa các Fanpage phụ).' });
    }
    db.prepare('DELETE FROM chat_channels WHERE id = ?').run(ch.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/channels/:id', requireRole('ADMIN'), async (req, res) => {
  try {
    const blank = v => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
    const { name, page_id, access_token, verify_token, app_secret, status } = req.body || {};
    if (status && !['ACTIVE', 'INACTIVE'].includes(status)) return res.status(400).json({ error: 'Trạng thái không hợp lệ' });
    if (page_id && !/^\d{5,30}$/.test(String(page_id).trim())) return res.status(400).json({ error: 'Page ID chỉ gồm chữ số' });

    const existingChRaw = db.prepare('SELECT * FROM chat_channels WHERE id = ?').get(req.params.id);
    if (!existingChRaw) return res.status(404).json({ error: 'Không tìm thấy kênh' });
    const existingCh = decryptChannelRow(existingChRaw);

    const finalPageId = blank(page_id) || existingCh.page_id || '';
    const finalSecret = blank(app_secret) || existingCh.app_secret || '';
    let finalToken = blank(access_token);
    let tokenExchangedNote = '';

    // Tự động chuyển User Access Token -> Page Access Token vĩnh viễn cho đúng Page ID
    if (existingCh.platform === 'FACEBOOK' && finalPageId && (finalToken || existingCh.access_token)) {
      const candidateToken = finalToken || existingCh.access_token;
      const resolved = await resolvePageAccessToken(finalPageId, candidateToken, finalSecret);
      if (resolved.exchangedNote) {
        finalToken = resolved.token;
        tokenExchangedNote = resolved.exchangedNote;
      }
    }

    const r = db.prepare(`
      UPDATE chat_channels SET
        name = COALESCE(?, name), page_id = COALESCE(?, page_id),
        access_token = COALESCE(?, access_token), verify_token = COALESCE(?, verify_token),
        app_secret = COALESCE(?, app_secret), status = COALESCE(?, status),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      blank(name),
      blank(page_id),
      finalToken ? encryptSecret(finalToken) : null,
      blank(verify_token),
      blank(app_secret) ? encryptSecret(blank(app_secret)) : null,
      blank(status),
      req.params.id
    );
    if (r.changes === 0) return res.status(404).json({ error: 'Không tìm thấy kênh' });

    // Tự đăng ký webhook cho Page và báo kết quả thật cho người dùng
    const ch = decryptChannelRow(db.prepare('SELECT * FROM chat_channels WHERE id = ?').get(req.params.id));
    let subscribed = null, subscribe_error = null;
    if (ch.platform === 'FACEBOOK' && ch.page_id && ch.access_token) {
      try {
        const s = await graph(`/${ch.page_id}/subscribed_apps?subscribed_fields=messages,messaging_postbacks`, ch.access_token, { method: 'POST' });
        subscribed = !!s.success;
        if (s.error) subscribe_error = s.error.message;
      } catch (e) { subscribed = false; subscribe_error = e.message; }
    }
    res.json({ success: true, subscribed, subscribe_error, token_exchanged: tokenExchangedNote });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Kiểm tra kết nối thực tế với Facebook
router.post('/channels/:id/check', requireRole('ADMIN'), async (req, res) => {
  try {
    const ch = db.prepare('SELECT * FROM chat_channels WHERE id = ?').get(req.params.id);
    if (!ch) return res.status(404).json({ error: 'Không tìm thấy kênh' });
    const out = { ok: false, checks: [], warnings: [] };
    const add = (label, pass, detail = '') => out.checks.push({ label, pass, detail });

    if (!ch.page_id || !ch.access_token) {
      add('Đã lưu Page ID & Access Token', false, 'Chưa nhập đủ thông tin');
      return res.json(out);
    }
    add('Đã lưu Page ID & Access Token', true);

    const me = await graph('/me?fields=id,name', ch.access_token).catch(e => ({ error: { message: e.message } }));
    if (me.error) { add('Token còn hiệu lực', false, me.error.message); return res.json(out); }
    add('Token còn hiệu lực', true, `Page: ${me.name}`);
    add('Page ID khớp với Token', String(me.id) === String(ch.page_id), `Token thuộc Page ${me.id}`);

    const dbg = await graph(`/debug_token?input_token=${encodeURIComponent(ch.access_token)}`, ch.access_token).catch(() => null);
    const scopes = dbg?.data?.scopes || [];
    if (dbg?.data) {
      add('Có quyền pages_messaging', scopes.includes('pages_messaging'), scopes.includes('pages_messaging') ? '' : 'Thiếu quyền → không nhận/gửi được tin');
      add('Có quyền pages_manage_engagement (Auto First-Comment)', scopes.includes('pages_manage_engagement'), scopes.includes('pages_manage_engagement') ? '' : 'Thiếu quyền → không tự thả bình luận đầu tiên / trả lời bình luận được');
      const exp = Number(dbg.data.expires_at || 0);
      if (exp === 0) {
        add('Thời hạn Token', true, 'Không bao giờ hết hạn (Vĩnh viễn)');
      } else {
        const expStr = new Date(exp * 1000).toLocaleString('vi-VN');
        out.warnings.push(`Token này là bản tạm thời (hết hạn lúc ${expStr}). Hãy dán User Access Token (cùng App Secret) rồi bấm Lưu để ERP tự đổi sang Page Token vĩnh viễn!`);
      }
    }

    const subs = await graph(`/${ch.page_id}/subscribed_apps`, ch.access_token).catch(() => ({ data: [] }));
    const fields = (subs.data || []).flatMap(a => a.subscribed_fields || []);
    add('Page đã đăng ký webhook "messages"', fields.includes('messages'), fields.join(', ') || 'Chưa đăng ký');

    if (!ch.app_secret) out.warnings.push('Chưa nhập App Secret: webhook chưa được xác thực chữ ký Meta (nên nhập để chống giả mạo).');
    out.ok = out.checks.every(c => c.pass);
    res.json(out);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -----------------------------------------------------------------------------
// 4. ĐỒNG BỘ HỘI THOẠI & TIN NHẮN THẬT TRỰC TIẾP TỪ FACEBOOK GRAPH API
// (Hoạt động cả khi chạy localhost không có ngrok hoặc khi Meta AI giữ luồng)
// -----------------------------------------------------------------------------
let lastFbSyncAt = 0;
async function syncFacebookConversations({ force = false, graphImpl = null } = {}) {
  const now = Date.now();
  if (!force && now - lastFbSyncAt < 10000) {
    return { skipped: true, synced_conversations: 0, new_messages: 0 };
  }
  const channels = getAllFbChannels();
  if (!channels.length) {
    throw new Error('Chưa cấu hình Page ID hoặc Page Access Token cho Fanpage Facebook nào');
  }
  lastFbSyncAt = now;
  const callGraph = typeof graphImpl === 'function' ? graphImpl : graph;

  let syncedConvs = 0;
  let newMsgs = 0;
  const pageErrors = [];
  const intakeCandidates = [];

  const findConv = db.prepare("SELECT id, sender_name FROM chat_conversations WHERE platform = 'FACEBOOK' AND sender_id = ? AND (channel_id = ? OR channel_id IS NULL)");
  const insertConv = db.prepare(`
    INSERT INTO chat_conversations (id, channel_id, platform, sender_id, sender_name, last_message, last_message_at, unread_count)
    VALUES (?, ?, 'FACEBOOK', ?, ?, ?, ?, 0)
  `);
  const insertMsg = db.prepare(`
    INSERT OR IGNORE INTO chat_messages (id, conversation_id, sender_type, sender_name, message_text, attachments, suggested_order_data, mid, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateConv = db.prepare(`
    UPDATE chat_conversations
    SET channel_id = COALESCE(channel_id, ?),
        sender_name = CASE WHEN ? != '' THEN ? ELSE sender_name END,
        last_message = ?, last_message_at = ?,
        unread_count = unread_count + ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);

  const toSqliteUtc = iso => {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return new Date().toISOString().replace('T', ' ').slice(0, 19);
    return d.toISOString().replace('T', ' ').slice(0, 19);
  };

  for (const ch of channels) {
    try {
      const data = await callGraph(
        `/${ch.page_id}/conversations?limit=25&fields=id,updated_time,participants,messages.limit(20){id,from,message,created_time,attachments}`,
        ch.access_token,
        { timeoutMs: 12000 }
      );
      if (data.error) {
        pageErrors.push(`${ch.name}: ${data.error.message}`);
        continue;
      }

      const convs = Array.isArray(data.data) ? data.data : [];
      db.transaction(() => {
        for (const c of convs) {
          const participants = c.participants?.data || [];
          const customer = participants.find(p => String(p.id) !== String(ch.page_id));
          if (!customer || !customer.id) continue;

          const psid = String(customer.id);
          const customerName = customer.name || `Khách Facebook (${psid.slice(-4)})`;
          const rawMsgs = (c.messages?.data || []).slice().reverse(); // cũ → mới
          if (rawMsgs.length === 0) continue;

          let existing = findConv.get(psid, ch.id);
          let convId = existing?.id;
          if (!convId) {
            const recheck = db.prepare("SELECT id FROM chat_conversations WHERE platform = 'FACEBOOK' AND sender_id = ?").get(psid);
            convId = recheck?.id;
          }
          const latestRaw = rawMsgs[rawMsgs.length - 1];
          const latestText = String(latestRaw.message || '').slice(0, 5000) || (latestRaw.attachments?.data?.length ? '[Hình ảnh / tệp đính kèm]' : '');
          const latestTime = toSqliteUtc(latestRaw.created_time || c.updated_time);

          if (!convId) {
            convId = generateId('conv');
            insertConv.run(convId, ch.id, psid, customerName, latestText, latestTime);
          }

          let addedCustomerMsgs = 0;
          for (let idx = 0; idx < rawMsgs.length; idx++) {
            const m = rawMsgs[idx];
            const isPage = String(m.from?.id) === String(ch.page_id);
            const hasAtt = Array.isArray(m.attachments?.data) && m.attachments.data.length > 0;
            const text = String(m.message || '').slice(0, 5000) || (hasAtt ? '[Hình ảnh / tệp đính kèm]' : '');
            if (!text) continue;
            const attJson = hasAtt ? JSON.stringify(m.attachments.data) : '[]';
            const suggested = !isPage ? analyzeMessageForPrintingOrder(text) : null;
            const createdUtc = toSqliteUtc(m.created_time);

            // Nếu là tin nhắn Shop gửi từ ERP trước đó (chưa có mid), gắn mid vào bản ghi cũ thay vì chèn trùng
            if (isPage && m.id) {
              const dupAgent = db.prepare(`
                SELECT id FROM chat_messages
                WHERE conversation_id = ?
                  AND sender_type != 'CUSTOMER'
                  AND (mid IS NULL OR mid = '')
                  AND TRIM(message_text) = TRIM(?)
                  AND ABS(strftime('%s', created_at) - strftime('%s', ?)) <= 1200
                ORDER BY created_at DESC LIMIT 1
              `).get(convId, text, createdUtc);
              if (dupAgent) {
                db.prepare('UPDATE chat_messages SET mid = ? WHERE id = ?').run(m.id, dupAgent.id);
                continue;
              }
            }

            const msgId = generateId('msg');
            const r = insertMsg.run(
              msgId, convId, isPage ? 'AGENT' : 'CUSTOMER',
              m.from?.name || (isPage ? ch.name : customerName),
              text, attJson, suggested ? JSON.stringify(suggested) : null,
              m.id || null, createdUtc
            );
            if (r.changes > 0) {
              newMsgs++;
              if (!isPage && existing) addedCustomerMsgs++;
              if (!isPage && idx === rawMsgs.length - 1) {
                const msgTimeMs = m.created_time ? new Date(m.created_time).getTime() : NaN;
                if (Number.isFinite(msgTimeMs) && (Date.now() - msgTimeMs <= 15 * 60 * 1000)) {
                  intakeCandidates.push({
                    conversationId: convId,
                    messageId: msgId,
                    platform: 'FACEBOOK',
                    channelId: ch.id,
                    isHistorical: false
                  });
                }
              }
            }
          }

          updateConv.run(ch.id, customerName, customerName, latestText, latestTime, addedCustomerMsgs, convId);
          syncedConvs++;
        }
      })();
    } catch (e) {
      pageErrors.push(`${ch.name}: ${e.message}`);
    }
  }

  if (intakeCandidates.length > 0) {
    await Promise.allSettled(
      intakeCandidates.map(evt =>
        Promise.resolve(cskhAiIntake.onIncomingCustomerMessage(evt)).catch(err => {
          console.warn('[CSKH AI Sync Intake]', err.message);
        })
      )
    );
  }

  return { synced_conversations: syncedConvs, new_messages: newMsgs, synced_pages: channels.length, errors: pageErrors };
}

router.post('/sync/facebook', async (req, res) => {
  try {
    const force = req.body?.force !== false;
    const result = await syncFacebookConversations({ force });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// =============================================================================
// 5. KẾT NỐI ZALO CÁ NHÂN QUA QUÉT MÃ QR (CHỈ ADMIN)
// =============================================================================
router.get('/zalo/status', (req, res) => {
  res.json(zaloPersonal.getStatus());
});

router.post('/zalo/qr-start', requireRole('ADMIN'), async (req, res) => {
  try {
    const status = await zaloPersonal.startQRLogin();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/zalo/reconnect', requireRole('ADMIN'), async (req, res) => {
  try {
    const status = await zaloPersonal.reconnectSaved();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/zalo/disconnect', requireRole('ADMIN'), (req, res) => {
  try {
    const status = zaloPersonal.disconnect();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tự động khôi phục phiên Zalo đã lưu khi khởi động server
const zaloReconnectTimer = setTimeout(() => zaloPersonal.initAutoReconnect(), 1500);
if (zaloReconnectTimer.unref) zaloReconnectTimer.unref();

module.exports = router;
module.exports.webhook = webhook;
module.exports.analyzeMessageForPrintingOrder = analyzeMessageForPrintingOrder;
module.exports.createQuoteAndVietQrForConversation = createQuoteAndVietQrForConversation;
module.exports.syncFacebookConversations = syncFacebookConversations;
module.exports.sendFacebookTextMessage = sendFacebookTextMessage;
module.exports.setMessengerSender = setMessengerSender;
module.exports.resetMessengerSender = resetMessengerSender;
