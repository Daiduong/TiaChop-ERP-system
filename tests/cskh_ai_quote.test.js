// tests/cskh_ai_quote.test.js - End-to-End Automated Test Suite (M5)
// Kiểm thử toàn diện luồng AI Auto-Chào, Hỏi Thông Tin Còn Thiếu, Chống Tự Báo Giá & Admin Báo Giá (Messenger / Zalo / Telegram / ERP CSKH)
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const express = require('express');

let ThreadType = { User: 0, Group: 1 };
try {
  ThreadType = require('zca-js').ThreadType || ThreadType;
} catch (_) {}

const { db } = require('../server/db');
db.pragma('busy_timeout = 10000');
require('../server/admin'); // Đảm bảo bảng users & settings tồn tại
const auth = require('../server/auth');
const aiAssistant = require('../server/ai_assistant');
const telegramBot = require('../server/telegram_bot');
const cskhAiIntake = require('../server/cskh_ai_intake');
const zaloPersonal = require('../server/zalo-personal');
zaloPersonal.initAutoReconnect = () => {};
const cskh = require('../server/cskh');
const fanpageAI = require('../server/fanpage_ai');

const SETTING_KEYS = [
  'cskh_ai_messenger_enabled',
  'cskh_ai_zalo_enabled',
  'cskh_ai_debounce_ms',
  'cskh_ai_quote_seq',
  'telegram_bot_token',
  'telegram_chat_id',
  'telegram_update_offset'
];

function uniqueTag(prefix = 't') {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

function snapshotSettings(keys = SETTING_KEYS) {
  const snap = new Map();
  const stmt = db.prepare('SELECT value FROM settings WHERE key = ?');
  for (const k of keys) {
    const row = stmt.get(k);
    snap.set(k, row ? row.value : null);
  }
  return snap;
}

function restoreSettings(snap) {
  const up = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  const del = db.prepare('DELETE FROM settings WHERE key = ?');
  db.transaction(() => {
    for (const [k, v] of snap.entries()) {
      if (v === null || v === undefined) del.run(k);
      else up.run(k, String(v));
    }
  })();
}

function createAuthSession(role = 'ADMIN') {
  const userId = uniqueTag(`u_${role.toLowerCase()}`);
  const username = uniqueTag(`user_${role.toLowerCase()}`);
  const token = crypto.randomBytes(24).toString('hex');
  const salt = crypto.randomBytes(8).toString('hex');
  const hash = crypto.scryptSync('TestPass123!', salt, 64).toString('hex');
  db.prepare(`
    INSERT INTO users (id, username, full_name, email, phone, role, password_hash, is_active)
    VALUES (?, ?, ?, '', '', ?, ?, 1)
  `).run(userId, username, `Test ${role}`, role, `${salt}:${hash}`);
  db.prepare(`
    INSERT INTO sessions (token, user_id, expires_at)
    VALUES (?, ?, ?)
  `).run(token, userId, Date.now() + 3600 * 1000);
  return { userId, username, token, cookie: `tc_session=${token}` };
}

async function createTestServer() {
  const app = express();
  app.use(express.json({
    limit: '5mb',
    verify: (req, _res, buf) => { req.rawBody = buf; }
  }));
  app.use('/api/cskh/webhook', cskh.webhook);
  app.use('/api/cskh', auth.requireAuth, cskh);

  const request = (urlPath, opts = {}) => new Promise((resolve, reject) => {
    const method = String(opts.method || 'GET').toUpperCase();
    const headers = {};
    for (const [k, v] of Object.entries(opts.headers || {})) {
      headers[k.toLowerCase()] = String(v);
    }
    let bodyBuf = null;
    if (opts.body !== undefined && opts.body !== null) {
      bodyBuf = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(String(opts.body), 'utf8');
      if (!headers['content-length']) headers['content-length'] = String(bodyBuf.length);
      if (!headers['content-type']) headers['content-type'] = 'application/json';
    }

    const reqSocket = new PassThrough();
    reqSocket.remoteAddress = '127.0.0.1';
    const req = new http.IncomingMessage(reqSocket);
    req.method = method;
    req.url = urlPath;
    req.headers = { host: '127.0.0.1', ...headers };
    if (bodyBuf !== null) req.push(bodyBuf);
    req.push(null);

    const res = new http.ServerResponse(req);
    const chunks = [];
    let settled = false;
    res.write = (chunk, enc, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === 'string' ? enc : 'utf8'));
      if (typeof enc === 'function') enc();
      else if (typeof cb === 'function') cb();
      return true;
    };
    res.end = (chunk, enc, cb) => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === 'string' ? enc : 'utf8'));
      }
      if (typeof chunk === 'function') chunk();
      else if (typeof enc === 'function') enc();
      else if (typeof cb === 'function') cb();
      if (!settled) {
        settled = true;
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          headers: res.getHeaders(),
          text: async () => text,
          json: async () => JSON.parse(text)
        });
      }
      return res;
    };

    try {
      app(req, res, (err) => {
        if (err && !settled) {
          settled = true;
          reject(err);
        } else if (!settled) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'Not Found' }));
        }
      });
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });

  return {
    baseUrl: '',
    request,
    close: async () => {}
  };
}

function createMockZaloApi(displayNameMap = {}) {
  return {
    getUserInfo: async (uid) => ({
      changed_profiles: {
        [uid]: { displayName: displayNameMap[uid] || `Khách Zalo ${String(uid).slice(-4)}` }
      }
    }),
    getGroupInfo: async (gid) => ({
      gridInfoMap: {
        [gid]: { name: displayNameMap[gid] || `Nhóm Test ${String(gid).slice(-4)}` }
      }
    })
  };
}

async function waitForIntakeSettled(conversationId = null) {
  await new Promise(r => setTimeout(r, 20));
  await cskhAiIntake.flushPendingIntake(conversationId);
  await new Promise(r => setTimeout(r, 10));
  await cskhAiIntake.flushPendingIntake(conversationId);
}

function createTestHarness() {
  const settingsSnap = snapshotSettings();
  const cleanup = {
    channelIds: [],
    senderIds: [],
    convIds: [],
    userIds: [],
    sessionTokens: [],
    fpPostIds: [],
    fpLogMarkers: []
  };

  let tgMsgSeq = 90000;
  const sentMessenger = [];
  const sentZalo = [];
  const sentTelegram = [];
  const answeredCallbacks = [];
  const editedTelegram = [];

  cskhAiIntake.setDebounceMs(0);

  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('telegram_bot_token', 'test_tg_token_mock')").run();
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('telegram_chat_id', '-100777888999')").run();

  cskh.setMessengerSender(async ({ channel, psid, text }) => {
    const mid = uniqueTag('fb_out');
    sentMessenger.push({ channelId: channel?.id || null, pageId: channel?.page_id || null, psid, text, mid });
    return { ok: true, messageId: mid };
  });

  zaloPersonal.setZaloSender(async (senderId, text) => {
    const msgId = uniqueTag('zalo_out');
    sentZalo.push({ senderId, text, msgId });
    return { msgId };
  });

  telegramBot.setTelegramTransport({
    sendMessage: async (payload) => {
      tgMsgSeq += 1;
      const rec = { ...payload, message_id: tgMsgSeq };
      sentTelegram.push(rec);
      return { ok: true, result: { message_id: tgMsgSeq, chat: { id: payload.chat_id }, text: payload.text } };
    },
    answerCallbackQuery: async (payload) => {
      answeredCallbacks.push(payload);
      return { ok: true, result: true };
    },
    editMessageText: async (payload) => {
      editedTelegram.push(payload);
      return { ok: true, result: true };
    }
  });

  return {
    sentMessenger,
    sentZalo,
    sentTelegram,
    answeredCallbacks,
    editedTelegram,
    createFbChannel() {
      const id = uniqueTag('ch_fb');
      const pageId = String(Math.floor(100000000000 + Math.random() * 899999999999));
      db.prepare(`
        INSERT INTO chat_channels (id, platform, name, page_id, access_token, verify_token, app_secret, status)
        VALUES (?, 'FACEBOOK', ?, ?, '', 'verify_test', '', 'ACTIVE')
      `).run(id, `Test Page ${id}`, pageId);
      cleanup.channelIds.push(id);
      return { id, pageId };
    },
    trackChannel(chId) {
      cleanup.channelIds.push(chId);
      return chId;
    },
    trackSender(senderId) {
      cleanup.senderIds.push(senderId);
      return senderId;
    },
    trackConv(convId) {
      cleanup.convIds.push(convId);
      return convId;
    },
    createSession(role) {
      const s = createAuthSession(role);
      cleanup.userIds.push(s.userId);
      cleanup.sessionTokens.push(s.token);
      return s;
    },
    trackFpPost(postId, logTitleMarker = null) {
      cleanup.fpPostIds.push(postId);
      if (logTitleMarker) cleanup.fpLogMarkers.push(logTitleMarker);
    },
    dispose() {
      aiAssistant.resetGeminiClientFactory();
      cskh.resetMessengerSender();
      zaloPersonal.resetZaloSender();
      telegramBot.resetTelegramTransport();
      cskhAiIntake.resetDebounceMs();

      const convIdsToClean = new Set(cleanup.convIds);
      for (const sid of cleanup.senderIds) {
        const rows = db.prepare('SELECT id FROM chat_conversations WHERE sender_id = ?').all(sid);
        for (const r of rows) convIdsToClean.add(r.id);
      }
      for (const chId of cleanup.channelIds) {
        const rows = db.prepare('SELECT id FROM chat_conversations WHERE channel_id = ?').all(chId);
        for (const r of rows) convIdsToClean.add(r.id);
      }

      db.transaction(() => {
        for (const cid of convIdsToClean) {
          db.prepare('DELETE FROM cskh_quote_requests WHERE conversation_id = ?').run(cid);
          db.prepare('DELETE FROM chat_messages WHERE conversation_id = ?').run(cid);
          db.prepare('DELETE FROM chat_conversations WHERE id = ?').run(cid);
        }
        for (const chId of cleanup.channelIds) {
          db.prepare('DELETE FROM chat_channels WHERE id = ?').run(chId);
        }
        for (const tok of cleanup.sessionTokens) {
          db.prepare('DELETE FROM sessions WHERE token = ?').run(tok);
        }
        for (const uid of cleanup.userIds) {
          db.prepare('DELETE FROM users WHERE id = ?').run(uid);
        }
        for (const pid of cleanup.fpPostIds) {
          db.prepare('DELETE FROM fanpage_ai_posts WHERE id = ?').run(pid);
        }
        for (const marker of cleanup.fpLogMarkers) {
          db.prepare('DELETE FROM fanpage_ai_logs WHERE detail LIKE ?').run(`%${marker}%`);
        }
      })();

      restoreSettings(settingsSnap);
    }
  };
}

function makeGeminiOutput(payload) {
  return JSON.stringify({
    detected: false,
    product_name: '',
    print_group: 'DIGITAL',
    width_mm: 0,
    height_mm: 0,
    quantity: 0,
    unit: 'cái',
    paper_code: '',
    sides: 2,
    lamination: 'NONE',
    die_cut: false,
    is_rush: false,
    specs: '',
    customer_phone: '',
    customer_address: '',
    missing_info: [],
    reply_draft: '',
    items: [],
    ...payload
  });
}

// =============================================================================
// 1. R1 + R2: MULTI-TURN MESSENGER & ZALO PERSONAL + GRAPH API SYNC
// =============================================================================
test('R1 & R2 (Messenger): Đa lượt tự chào, hỏi đúng missing_info, đủ thông tin -> PENDING_PRICE tới Telegram & ERP CSKH', async () => {
  const h = createTestHarness();
  const srv = await createTestServer();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_messenger_enabled: true, cskh_ai_zalo_enabled: false });
    const fbCh = h.createFbChannel();
    const psid = h.trackSender(uniqueTag('psid_m5'));
    const adminSess = h.createSession('ADMIN');

    let geminiCalls = 0;
    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => {
          geminiCalls += 1;
          if (geminiCalls === 1) {
            return {
              output_text: makeGeminiOutput({
                detected: true,
                product_name: 'Tờ rơi A5',
                width_mm: 148,
                height_mm: 210,
                quantity: 0,
                unit: 'tờ',
                specs: 'Khổ A5',
                missing_info: ['Số lượng cần in', 'Chất liệu giấy (C150/C300)', 'In 1 mặt hay 2 mặt'],
                reply_draft: 'Dạ In Tia Chớp chào anh/chị ạ! Cho em xin thêm số lượng cần in, chất liệu giấy và in 1 mặt hay 2 mặt để bên em báo giá chính xác nhé ạ.'
              })
            };
          }
          return {
            output_text: makeGeminiOutput({
              detected: true,
              product_name: 'Tờ rơi A5',
              width_mm: 148,
              height_mm: 210,
              quantity: 1000,
              unit: 'tờ',
              paper_code: 'C150',
              sides: 2,
              specs: 'Khổ A5, giấy C150, in 2 mặt',
              missing_info: [],
              reply_draft: 'Dạ em đã ghi nhận 1.000 tờ rơi A5 giấy C150 in 2 mặt. Em chuyển ngay cho Admin kiểm tra để gửi giá chính xác cho anh/chị ạ!',
              items: [{
                product_name: 'Tờ rơi A5',
                width_mm: 148,
                height_mm: 210,
                quantity: 1000,
                unit: 'tờ',
                paper_code: 'C150',
                sides: 2,
                specs: 'Khổ A5, giấy C150, in 2 mặt'
              }]
            })
          };
        }
      }
    }));

    // Lượt 1: Khách nhắn thiếu thông số qua Messenger Webhook
    const wh1 = await srv.request(`/api/cskh/webhook/facebook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        object: 'page',
        entry: [{
          id: fbCh.pageId,
          messaging: [{
            sender: { id: psid },
            message: { mid: uniqueTag('mid1'), text: 'Shop ơi báo giá in tờ rơi A5 giúp mình' }
          }]
        }]
      })
    });
    assert.equal(wh1.status, 200);
    await waitForIntakeSettled();

    const conv = db.prepare("SELECT * FROM chat_conversations WHERE platform = 'FACEBOOK' AND sender_id = ?").get(psid);
    assert.ok(conv, 'Phải tạo hội thoại Messenger');
    h.trackConv(conv.id);

    assert.equal(h.sentMessenger.length, 1);
    assert.equal(h.sentMessenger[0].psid, psid);
    assert.match(h.sentMessenger[0].text, /chào|xin chào/i);
    assert.match(h.sentMessenger[0].text, /số lượng/i);
    assert.equal(cskhAiIntake.containsPriceOrEstimate(h.sentMessenger[0].text), false);
    assert.equal(h.sentTelegram.length, 0, 'Thiếu thông tin thì chưa gửi Telegram Admin');

    const msgs1 = db.prepare('SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY rowid ASC').all(conv.id);
    assert.equal(msgs1.length, 2);
    assert.equal(msgs1[1].sender_type, 'AGENT');
    assert.equal(msgs1[1].is_auto_reply, 1);

    // Lượt 2: Khách bổ sung đủ thông số
    const wh2 = await srv.request(`/api/cskh/webhook/facebook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        object: 'page',
        entry: [{
          id: fbCh.pageId,
          messaging: [{
            sender: { id: psid },
            message: { mid: uniqueTag('mid2'), text: 'Mình in 1000 tờ giấy C150 in 2 mặt nha' }
          }]
        }]
      })
    });
    assert.equal(wh2.status, 200);
    await waitForIntakeSettled(conv.id);

    assert.equal(h.sentMessenger.length, 2);
    assert.equal(cskhAiIntake.containsPriceOrEstimate(h.sentMessenger[1].text), false);
    assert.match(h.sentMessenger[1].text, /Admin/i);

    assert.equal(h.sentTelegram.length, 1, 'Đủ thông tin phải gửi card báo giá tới Telegram Admin');
    assert.match(h.sentTelegram[0].text, /YÊU CẦU BÁO GIÁ MỚI/);
    assert.match(h.sentTelegram[0].text, /Tờ rơi A5/);

    // Kiểm tra hiển thị qua ERP CSKH API
    const qrRes = await srv.request(`/api/cskh/quote-requests?conversation_id=${encodeURIComponent(conv.id)}`, {
      headers: { Cookie: adminSess.cookie }
    });
    assert.equal(qrRes.status, 200);
    const qrs = await qrRes.json();
    assert.equal(qrs.length, 1);
    assert.equal(qrs[0].status, 'PENDING_PRICE');
    assert.equal(qrs[0].platform, 'FACEBOOK');
    assert.ok(qrs[0].telegram_message_id > 0);
  } finally {
    await srv.close();
    h.dispose();
  }
});

test('R1 & R2 (Zalo Personal): Đa lượt chào & hỏi missing_info -> PENDING_PRICE gửi Telegram & ERP CSKH', async () => {
  const h = createTestHarness();
  const srv = await createTestServer();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_messenger_enabled: false, cskh_ai_zalo_enabled: true });
    const zaloUid = h.trackSender(uniqueTag('zuid'));
    const zaloApi = createMockZaloApi({ [zaloUid]: 'Anh Minh Zalo' });
    const adminSess = h.createSession('ADMIN');

    let turn = 0;
    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => {
          turn += 1;
          if (turn === 1) {
            return {
              output_text: makeGeminiOutput({
                detected: true,
                product_name: 'Sticker Decal Giấy',
                specs: 'Decal bế demi',
                missing_info: ['Kích thước tem', 'Số lượng tem'],
                reply_draft: 'Dạ In Tia Chớp xin chào Anh Minh ạ! Anh cho em xin kích thước tem và số lượng cần in để em chuyển bộ phận báo giá hỗ trợ ngay nhé ạ.'
              })
            };
          }
          return {
            output_text: makeGeminiOutput({
              detected: true,
              product_name: 'Sticker Decal Giấy',
              width_mm: 50,
              height_mm: 50,
              quantity: 500,
              unit: 'con',
              paper_code: 'DECAL_GIAY',
              die_cut: true,
              specs: '50x50mm, bế demi',
              missing_info: [],
              reply_draft: 'Dạ em đã ghi nhận 500 tem decal 5x5cm bế demi. Em chuyển Admin kiểm tra và gửi báo giá chính xác cho mình trong ít phút ạ!',
              items: [{
                product_name: 'Sticker Decal Giấy',
                width_mm: 50,
                height_mm: 50,
                quantity: 500,
                unit: 'con',
                specs: '50x50mm, bế demi'
              }]
            })
          };
        }
      }
    }));

    // Lượt 1: Khách Zalo nhắn thiếu kích thước & số lượng
    await zaloPersonal.handleIncomingMessage(zaloApi, {
      type: ThreadType.User,
      threadId: zaloUid,
      isSelf: false,
      data: { msgId: uniqueTag('zm1'), dName: 'Anh Minh Zalo', content: 'Shop ơi mình cần in tem decal bế demi' }
    });
    await waitForIntakeSettled();

    const conv = db.prepare("SELECT * FROM chat_conversations WHERE platform = 'ZALO' AND sender_id = ?").get(zaloUid);
    assert.ok(conv);
    h.trackConv(conv.id);

    assert.equal(h.sentZalo.length, 1);
    assert.equal(h.sentZalo[0].senderId, zaloUid);
    assert.match(h.sentZalo[0].text, /kích thước/i);
    assert.equal(cskhAiIntake.containsPriceOrEstimate(h.sentZalo[0].text), false);
    assert.equal(h.sentTelegram.length, 0);

    // Lượt 2: Khách Zalo bổ sung đủ thông số
    await zaloPersonal.handleIncomingMessage(zaloApi, {
      type: ThreadType.User,
      threadId: zaloUid,
      isSelf: false,
      data: { msgId: uniqueTag('zm2'), dName: 'Anh Minh Zalo', content: 'Kích thước 5x5cm, số lượng 500 con nhé' }
    });
    await waitForIntakeSettled(conv.id);

    assert.equal(h.sentZalo.length, 2);
    assert.equal(cskhAiIntake.containsPriceOrEstimate(h.sentZalo[1].text), false);
    assert.equal(h.sentTelegram.length, 1);
    assert.match(h.sentTelegram[0].text, /Zalo Cá Nhân/);
    assert.match(h.sentTelegram[0].text, /Sticker Decal Giấy/);

    const qrRes = await srv.request(`/api/cskh/quote-requests?platform=ZALO`, {
      headers: { Cookie: adminSess.cookie }
    });
    const qrs = await qrRes.json();
    const mine = qrs.find(q => q.conversation_id === conv.id);
    assert.ok(mine && mine.status === 'PENDING_PRICE');
  } finally {
    await srv.close();
    h.dispose();
  }
});

test('R1 (Facebook Graph Sync): Tin nhắn mới (<15 phút) kích hoạt intake, tin lịch sử (>15 phút) KHÔNG tự trả lời', async () => {
  const h = createTestHarness();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_messenger_enabled: true, cskh_ai_zalo_enabled: false });
    const chId = h.trackChannel(uniqueTag('ch_sync'));
    const pageId = String(Math.floor(100000000000 + Math.random() * 899999999999));
    db.prepare(`
      INSERT INTO chat_channels (id, platform, name, page_id, access_token, verify_token, app_secret, status)
      VALUES (?, 'FACEBOOK', 'Sync Test Page', ?, 'mock_page_token', 'verify', '', 'ACTIVE')
    `).run(chId, pageId);
    const recentPsid = h.trackSender(uniqueTag('psid_recent'));
    const oldPsid = h.trackSender(uniqueTag('psid_old'));

    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => ({
          output_text: makeGeminiOutput({
            detected: false,
            reply_draft: 'Dạ In Tia Chớp xin chào anh/chị ạ! Anh/chị cần in ấn phẩm gì để em hỗ trợ ngay nhé?'
          })
        })
      }
    }));

    const recentIso = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const oldIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    const syncRes = await cskh.syncFacebookConversations({
      force: true,
      graphImpl: async (reqPath) => {
        if (reqPath.startsWith(`/${pageId}/conversations`)) {
          return {
            data: [
              {
                id: 't_recent',
                updated_time: recentIso,
                participants: { data: [{ id: pageId, name: 'Sync Test Page' }, { id: recentPsid, name: 'Khách Mới Sync' }] },
                messages: {
                  data: [{
                    id: uniqueTag('fbm_rec'),
                    from: { id: recentPsid, name: 'Khách Mới Sync' },
                    message: 'Chào shop, mình muốn hỏi in catalogue',
                    created_time: recentIso
                  }]
                }
              },
              {
                id: 't_old',
                updated_time: oldIso,
                participants: { data: [{ id: pageId, name: 'Sync Test Page' }, { id: oldPsid, name: 'Khách Cũ Sync' }] },
                messages: {
                  data: [{
                    id: uniqueTag('fbm_old'),
                    from: { id: oldPsid, name: 'Khách Cũ Sync' },
                    message: 'Tin nhắn lịch sử từ 1 tiếng trước',
                    created_time: oldIso
                  }]
                }
              }
            ]
          };
        }
        return { data: [] };
      }
    });

    await waitForIntakeSettled();

    assert.ok(syncRes.new_messages >= 2);
    assert.equal(h.sentMessenger.length, 1, 'Chỉ tin mới < 15 phút mới được AI trả lời');
    assert.equal(h.sentMessenger[0].psid, recentPsid);

    // Dọn dẹp channel tạm tạo riêng cho test sync
    const convRows = db.prepare('SELECT id FROM chat_conversations WHERE channel_id = ?').all(chId);
    for (const r of convRows) h.trackConv(r.id);
    // Xóa channel tạm cuối test
    db.prepare('DELETE FROM cskh_quote_requests WHERE channel_id = ?').run(chId);
    for (const r of convRows) {
      db.prepare('DELETE FROM chat_messages WHERE conversation_id = ?').run(r.id);
      db.prepare('DELETE FROM chat_conversations WHERE id = ?').run(r.id);
    }
    db.prepare('DELETE FROM chat_channels WHERE id = ?').run(chId);
  } finally {
    h.dispose();
  }
});

// =============================================================================
// 2. R1: INDEPENDENT PER-CHANNEL TOGGLES & CONFIG RBAC
// =============================================================================
test('R1 (Channel Toggles & RBAC): Bật/tắt Messenger và Zalo độc lập hoàn toàn + GET/PUT /ai-intake/config RBAC', async () => {
  const h = createTestHarness();
  const srv = await createTestServer();
  try {
    const fbCh = h.createFbChannel();
    const adminSess = h.createSession('ADMIN');
    const salesSess = h.createSession('SALES');

    // RBAC check trên /api/cskh/ai-intake/config
    const getCfgSales = await srv.request(`/api/cskh/ai-intake/config`, {
      headers: { Cookie: salesSess.cookie }
    });
    assert.equal(getCfgSales.status, 200);

    const putCfgSales = await srv.request(`/api/cskh/ai-intake/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: salesSess.cookie },
      body: JSON.stringify({ cskh_ai_messenger_enabled: true })
    });
    assert.equal(putCfgSales.status, 403, 'SALES không được phép sửa cấu hình AI Auto-Intake');

    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => ({
          output_text: makeGeminiOutput({
            detected: true,
            product_name: 'Namecard C300',
            width_mm: 90,
            height_mm: 54,
            quantity: 0,
            unit: 'hộp',
            missing_info: ['Số lượng hộp'],
            reply_draft: 'Dạ anh/chị cần in bao nhiêu hộp namecard ạ?'
          })
        })
      }
    }));

    // Pha A: Messenger = BẬT ('1'), Zalo = TẮT ('0')
    const putA = await srv.request(`/api/cskh/ai-intake/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminSess.cookie },
      body: JSON.stringify({ cskh_ai_messenger_enabled: true, cskh_ai_zalo_enabled: false })
    });
    assert.equal(putA.status, 200);
    const cfgA = await putA.json();
    assert.equal(cfgA.cskh_ai_messenger_enabled, true);
    assert.equal(cfgA.cskh_ai_zalo_enabled, false);

    const psidA = h.trackSender(uniqueTag('psid_togA'));
    const zaloA = h.trackSender(uniqueTag('zalo_togA'));
    const zaloApi = createMockZaloApi({ [zaloA]: 'Khách Zalo Tắt' });

    await srv.request(`/api/cskh/webhook/facebook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        object: 'page',
        entry: [{ id: fbCh.pageId, messaging: [{ sender: { id: psidA }, message: { mid: uniqueTag('ma'), text: 'In namecard' } }] }]
      })
    });
    await zaloPersonal.handleIncomingMessage(zaloApi, {
      type: ThreadType.User,
      threadId: zaloA,
      isSelf: false,
      data: { msgId: uniqueTag('za'), dName: 'Khách Zalo Tắt', content: 'In namecard giúp mình' }
    });
    await waitForIntakeSettled();

    assert.equal(h.sentMessenger.length, 1, 'Messenger bật phải gửi AI auto-reply');
    assert.equal(h.sentZalo.length, 0, 'Zalo tắt không được gửi AI auto-reply');
    const zaloConvA = db.prepare("SELECT id FROM chat_conversations WHERE platform = 'ZALO' AND sender_id = ?").get(zaloA);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM cskh_quote_requests WHERE conversation_id = ?').get(zaloConvA.id).c, 0);

    // Pha B: Messenger = TẮT ('0'), Zalo = BẬT ('1')
    const putB = await srv.request(`/api/cskh/ai-intake/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminSess.cookie },
      body: JSON.stringify({ cskh_ai_messenger_enabled: false, cskh_ai_zalo_enabled: true })
    });
    assert.equal(putB.status, 200);

    const psidB = h.trackSender(uniqueTag('psid_togB'));
    const zaloB = h.trackSender(uniqueTag('zalo_togB'));

    await srv.request(`/api/cskh/webhook/facebook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        object: 'page',
        entry: [{ id: fbCh.pageId, messaging: [{ sender: { id: psidB }, message: { mid: uniqueTag('mb'), text: 'In namecard nhé' } }] }]
      })
    });
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zaloB]: 'Khách Zalo Bật' }), {
      type: ThreadType.User,
      threadId: zaloB,
      isSelf: false,
      data: { msgId: uniqueTag('zb'), dName: 'Khách Zalo Bật', content: 'In namecard nhé' }
    });
    await waitForIntakeSettled();

    assert.equal(h.sentMessenger.length, 1, 'Messenger tắt không được gửi thêm tin AI');
    assert.equal(h.sentZalo.length, 1, 'Zalo bật phải gửi AI auto-reply');
  } finally {
    await srv.close();
    h.dispose();
  }
});

// =============================================================================
// 3. R2: STRICT ANTI-SELF-QUOTING GUARDRAIL & FALLBACK ANALYZER
// =============================================================================
test('R2 (Anti-Self-Quoting Guardrail): Chặn triệt để rò rỉ giá trong mọi pha (chào / missing_info / hoàn tất) trên Messenger & Zalo', async () => {
  const h = createTestHarness();
  const srv = await createTestServer();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_messenger_enabled: true, cskh_ai_zalo_enabled: true });
    const fbCh = h.createFbChannel();

    const leakyDrafts = [
      {
        platform: 'MESSENGER',
        payload: makeGeminiOutput({
          detected: false,
          reply_draft: 'Chào anh/chị! Bên em nhận in giá khoảng 500.000đ nhé ạ.'
        })
      },
      {
        platform: 'MESSENGER',
        payload: makeGeminiOutput({
          detected: true,
          product_name: 'Tờ rơi A4',
          missing_info: ['Số lượng', 'Định lượng giấy'],
          reply_draft: 'Dạ tờ rơi A4 tầm 550k/1000 tờ, anh cho em xin số lượng và giấy nhé!'
        })
      },
      {
        platform: 'ZALO',
        payload: makeGeminiOutput({
          detected: true,
          product_name: 'Catalogue A4',
          width_mm: 210,
          height_mm: 297,
          quantity: 200,
          unit: 'cuốn',
          specs: '200 cuốn A4',
          missing_info: [],
          reply_draft: 'Dạ ước tính 2 triệu (total_cost 1.200.000 đ), em gửi Admin duyệt ạ!'
        })
      }
    ];

    let idx = 0;
    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => ({ output_text: leakyDrafts[idx++].payload })
      }
    }));

    // Leak 1: Greeting
    const psid1 = h.trackSender(uniqueTag('psid_leak1'));
    await srv.request(`/api/cskh/webhook/facebook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        object: 'page',
        entry: [{ id: fbCh.pageId, messaging: [{ sender: { id: psid1 }, message: { mid: uniqueTag('ml1'), text: 'Xin chào shop' } }] }]
      })
    });
    await waitForIntakeSettled();
    assert.equal(h.sentMessenger.length, 1);
    assert.equal(cskhAiIntake.containsPriceOrEstimate(h.sentMessenger[0].text), false);
    assert.doesNotMatch(h.sentMessenger[0].text, /500\.000/);

    // Leak 2: Missing info
    const psid2 = h.trackSender(uniqueTag('psid_leak2'));
    await srv.request(`/api/cskh/webhook/facebook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        object: 'page',
        entry: [{ id: fbCh.pageId, messaging: [{ sender: { id: psid2 }, message: { mid: uniqueTag('ml2'), text: 'In tờ rơi A4' } }] }]
      })
    });
    await waitForIntakeSettled();
    assert.equal(h.sentMessenger.length, 2);
    assert.equal(cskhAiIntake.containsPriceOrEstimate(h.sentMessenger[1].text), false);
    assert.doesNotMatch(h.sentMessenger[1].text, /550k/i);
    assert.match(h.sentMessenger[1].text, /Số lượng/);

    // Leak 3: Complete info on Zalo
    const zUid = h.trackSender(uniqueTag('zuid_leak3'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zUid]: 'Khách Leak Zalo' }), {
      type: ThreadType.User,
      threadId: zUid,
      isSelf: false,
      data: { msgId: uniqueTag('zl3'), dName: 'Khách Leak Zalo', content: 'In 200 cuốn catalogue A4' }
    });
    await waitForIntakeSettled();
    assert.equal(h.sentZalo.length, 1);
    assert.equal(cskhAiIntake.containsPriceOrEstimate(h.sentZalo[0].text), false);
    assert.doesNotMatch(h.sentZalo[0].text, /2 triệu|total_cost|1\.200\.000/i);
    assert.match(h.sentZalo[0].text, /Admin/i);
  } finally {
    await srv.close();
    h.dispose();
  }
});

test('R2 (Non-False-Positive & Fallback): Không nhận nhầm số lượng in (Tầm 500 tờ / 1.000 tem) là giá & fallback không bịa SL', async () => {
  // Kiểm tra không báo giả trên thông số số lượng in
  assert.equal(cskhAiIntake.containsPriceOrEstimate('Dạ em đã ghi nhận Tầm 500 tờ rơi A5 ạ.'), false);
  assert.equal(cskhAiIntake.containsPriceOrEstimate('Dạ em ghi nhận 1.000 tem decal 5x5cm, chuyển Admin báo giá ạ.'), false);
  assert.equal(cskhAiIntake.containsPriceOrEstimate('Giá tham khảo 500.000 đ'), true);
  assert.equal(cskhAiIntake.containsPriceOrEstimate('Khoảng 550k'), true);
  assert.equal(cskhAiIntake.containsPriceOrEstimate('Đơn giá 500đ/tờ'), true);

  // Kiểm tra noQuoteFallbackAnalyzer khi Gemini lỗi / chưa cấu hình
  const missingBoth = cskhAiIntake.noQuoteFallbackAnalyzer([
    { sender_type: 'CUSTOMER', message_text: 'Mình cần in sticker decal' }
  ]);
  assert.equal(missingBoth.detected, true);
  assert.equal(missingBoth.quantity, 0, 'Tuyệt đối không tự bịa quantity = 1000 hay 5');
  assert.ok(missingBoth.missing_info.includes('Kích thước'));
  assert.ok(missingBoth.missing_info.includes('Số lượng'));
  assert.equal(cskhAiIntake.containsPriceOrEstimate(missingBoth.reply_draft), false);

  // Khi Gemini throw lỗi trong chế độ noSelfQuote -> fallback về noQuoteFallbackAnalyzer an toàn
  const h = createTestHarness();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_zalo_enabled: true });
    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => { throw new Error('Simulated Gemini timeout'); }
      }
    }));

    const zUid = h.trackSender(uniqueTag('zuid_fb'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zUid]: 'Khách Fallback' }), {
      type: ThreadType.User,
      threadId: zUid,
      isSelf: false,
      data: { msgId: uniqueTag('zfb1'), dName: 'Khách Fallback', content: 'Cho mình hỏi in tờ rơi' }
    });
    await waitForIntakeSettled();

    assert.equal(h.sentZalo.length, 1);
    assert.equal(cskhAiIntake.containsPriceOrEstimate(h.sentZalo[0].text), false);
    assert.match(h.sentZalo[0].text, /Kích thước|Số lượng/i);
  } finally {
    h.dispose();
  }
});

// =============================================================================
// 4. R3: ADMIN QUOTING VIA TELEGRAM (REPLY / COMMAND / CALLBACK) & ERP CSKH UI
// =============================================================================
test('R3 (Telegram Reply & ERP CSKH UI): Gửi đúng giá Admin tới đúng kênh & hội thoại, lưu chat_messages, kiểm tra idempotency & RBAC', async () => {
  const h = createTestHarness();
  const srv = await createTestServer();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_messenger_enabled: true, cskh_ai_zalo_enabled: true });
    const fbCh = h.createFbChannel();
    const adminSess = h.createSession('ADMIN');
    const salesSess = h.createSession('SALES');

    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => ({
          output_text: makeGeminiOutput({
            detected: true,
            product_name: 'Tem Decal Nhựa Sữa',
            width_mm: 50,
            height_mm: 50,
            quantity: 1000,
            unit: 'con',
            specs: '50x50mm, 1.000 con, bế demi',
            missing_info: [],
            reply_draft: 'Dạ em đã chuyển thông tin cho Admin kiểm tra giá ạ.'
          })
        })
      }
    }));

    // 1) Luồng Messenger -> Telegram Reply báo giá ('550k | Giao trong 2 ngày')
    const psid = h.trackSender(uniqueTag('psid_r3_tg'));
    await srv.request(`/api/cskh/webhook/facebook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        object: 'page',
        entry: [{ id: fbCh.pageId, messaging: [{ sender: { id: psid }, message: { mid: uniqueTag('mr3'), text: 'In 1000 tem decal sữa 5x5cm bế demi' } }] }]
      })
    });
    await waitForIntakeSettled();

    const fbConv = db.prepare("SELECT * FROM chat_conversations WHERE platform = 'FACEBOOK' AND sender_id = ?").get(psid);
    const fbQr = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').get(fbConv.id);
    assert.equal(fbQr.status, 'PENDING_PRICE');
    assert.ok(fbQr.telegram_message_id > 0);

    // Tin nhắn chat bình thường không liên quan trong group Admin -> bỏ qua im lặng
    const tgCountBefore = h.sentTelegram.length;
    await telegramBot.processTelegramUpdate({
      update_id: 2001,
      message: {
        message_id: 5001,
        chat: { id: -100777888999 },
        from: { first_name: 'Admin' },
        text: 'Anh em nhớ kiểm tra đơn sáng nay nhé'
      }
    });
    assert.equal(h.sentTelegram.length, tgCountBefore);
    assert.equal(h.sentMessenger.length, 1);

    // Chat ID trái phép cố reply -> bị bỏ qua hoàn toàn
    await telegramBot.processTelegramUpdate({
      update_id: 2002,
      message: {
        message_id: 5002,
        chat: { id: 999999999 },
        from: { first_name: 'Hacker' },
        reply_to_message: { message_id: fbQr.telegram_message_id },
        text: '100k'
      }
    });
    assert.equal(h.sentMessenger.length, 1, 'Chat ID trái phép không được phép gửi giá cho khách');

    // Admin thật reply vào tin nhắn thông báo
    await telegramBot.processTelegramUpdate({
      update_id: 2003,
      message: {
        message_id: 5003,
        chat: { id: -100777888999 },
        from: { first_name: 'Boss' },
        reply_to_message: { message_id: fbQr.telegram_message_id },
        text: '550k | Giao trong 2 ngày'
      }
    });

    assert.equal(h.sentMessenger.length, 2, 'Phải gửi báo giá chính xác qua Messenger');
    assert.equal(h.sentMessenger[1].psid, psid);
    assert.match(h.sentMessenger[1].text, /550\.000 đ/);
    assert.match(h.sentMessenger[1].text, /Giao trong 2 ngày/);

    const fbQrAfter = db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(fbQr.id);
    assert.equal(fbQrAfter.status, 'QUOTED');
    assert.equal(fbQrAfter.admin_price, 550000);
    assert.equal(fbQrAfter.quoted_via, 'TELEGRAM');

    const fbMsgs = db.prepare('SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY rowid ASC').all(fbConv.id);
    const quoteMsg = fbMsgs[fbMsgs.length - 1];
    assert.equal(quoteMsg.sender_type, 'AGENT');
    assert.equal(quoteMsg.is_auto_reply, 0);
    assert.match(quoteMsg.message_text, /550\.000 đ/);

    // Idempotency: Reply lại lần 2 hoặc gọi ERP API trên yêu cầu đã QUOTED -> KHÔNG gửi lại khách
    await telegramBot.processTelegramUpdate({
      update_id: 2004,
      message: {
        message_id: 5004,
        chat: { id: -100777888999 },
        from: { first_name: 'Boss' },
        reply_to_message: { message_id: fbQr.telegram_message_id },
        text: '600k'
      }
    });
    assert.equal(h.sentMessenger.length, 2, 'Re-quote qua Telegram không được gửi trùng cho khách');
    assert.match(h.sentTelegram[h.sentTelegram.length - 1].text, /đã được báo giá/i);

    const dupHttp = await srv.request(`/api/cskh/quote-requests/${encodeURIComponent(fbQr.id)}/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminSess.cookie },
      body: JSON.stringify({ admin_price: 700000 })
    });
    assert.equal(dupHttp.status, 409);
    assert.equal(h.sentMessenger.length, 2);

    // 2) Luồng Zalo -> ERP CSKH UI API (`POST /api/cskh/quote-requests/:id/quote`)
    const zUid = h.trackSender(uniqueTag('zuid_r3_erp'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zUid]: 'Chị Lan Zalo' }), {
      type: ThreadType.User,
      threadId: zUid,
      isSelf: false,
      data: { msgId: uniqueTag('zr3'), dName: 'Chị Lan Zalo', content: 'In 1000 tem decal sữa 5x5cm' }
    });
    await waitForIntakeSettled();

    const zConv = db.prepare("SELECT * FROM chat_conversations WHERE platform = 'ZALO' AND sender_id = ?").get(zUid);
    const zQr = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').get(zConv.id);
    assert.equal(zQr.status, 'PENDING_PRICE');

    // SALES không được phép gửi báo giá
    const salesQuoteRes = await srv.request(`/api/cskh/quote-requests/${encodeURIComponent(zQr.id)}/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: salesSess.cookie },
      body: JSON.stringify({ admin_price: 890000 })
    });
    assert.equal(salesQuoteRes.status, 403);
    assert.equal(h.sentZalo.length, 1);

    // ADMIN gửi báo giá trên ERP UI
    const adminQuoteRes = await srv.request(`/api/cskh/quote-requests/${encodeURIComponent(zQr.id)}/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminSess.cookie },
      body: JSON.stringify({ admin_price: '890000', admin_note: 'Đã bao gồm cắt demi' })
    });
    assert.equal(adminQuoteRes.status, 200);
    const adminQuoteBody = await adminQuoteRes.json();
    assert.equal(adminQuoteBody.delivered, true);

    assert.equal(h.sentZalo.length, 2);
    assert.equal(h.sentZalo[1].senderId, zUid);
    assert.match(h.sentZalo[1].text, /890\.000 đ/);
    assert.match(h.sentZalo[1].text, /Đã bao gồm cắt demi/);

    const zQrAfter = db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(zQr.id);
    assert.equal(zQrAfter.status, 'QUOTED');
    assert.equal(zQrAfter.quoted_via, 'ERP_UI');
    assert.equal(zQrAfter.admin_price, 890000);
  } finally {
    await srv.close();
    h.dispose();
  }
});

test('R3 (Telegram /baogia, /bg@Bot, cq_prompt ForceReply & cq_cancel)', async () => {
  const h = createTestHarness();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_zalo_enabled: true });

    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => ({
          output_text: makeGeminiOutput({
            detected: true,
            product_name: 'Hộp giấy Ivory',
            width_mm: 100,
            height_mm: 100,
            quantity: 500,
            unit: 'hộp',
            specs: '100x100mm, 500 hộp',
            missing_info: [],
            reply_draft: 'Dạ em đã chuyển Admin tính giá ạ.'
          })
        })
      }
    }));

    // Case 1: /baogia <CODE> 1250000
    const z1 = h.trackSender(uniqueTag('z_cmd1'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [z1]: 'Khách Cmd 1' }), {
      type: ThreadType.User, threadId: z1, isSelf: false,
      data: { msgId: uniqueTag('zc1'), dName: 'Khách Cmd 1', content: 'In 500 hộp giấy 10x10cm' }
    });
    await waitForIntakeSettled();
    const conv1 = db.prepare("SELECT id FROM chat_conversations WHERE sender_id = ?").get(z1);
    const qr1 = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').get(conv1.id);

    await telegramBot.processTelegramUpdate({
      update_id: 3001,
      message: {
        message_id: 6001,
        chat: { id: -100777888999 },
        from: { username: 'admin_tc' },
        text: `/baogia ${qr1.quote_code} 1250000 Miễn phí ship`
      }
    });
    const qr1Done = db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(qr1.id);
    assert.equal(qr1Done.status, 'QUOTED');
    assert.equal(qr1Done.admin_price, 1250000);
    assert.ok(h.sentZalo.some(m => m.senderId === z1 && /1\.250\.000 đ/.test(m.text) && /Miễn phí ship/.test(m.text)));

    // Case 2: /bg@TiaChopBot <CODE> 950k
    const z2 = h.trackSender(uniqueTag('z_cmd2'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [z2]: 'Khách Cmd 2' }), {
      type: ThreadType.User, threadId: z2, isSelf: false,
      data: { msgId: uniqueTag('zc2'), dName: 'Khách Cmd 2', content: 'In 500 hộp giấy 10x10cm' }
    });
    await waitForIntakeSettled();
    const conv2 = db.prepare("SELECT id FROM chat_conversations WHERE sender_id = ?").get(z2);
    const qr2 = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').get(conv2.id);

    await telegramBot.processTelegramUpdate({
      update_id: 3002,
      message: {
        message_id: 6002,
        chat: { id: -100777888999 },
        from: { first_name: 'Admin' },
        text: `/bg@TiaChopBot ${qr2.quote_code} 950k`
      }
    });
    const qr2Done = db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(qr2.id);
    assert.equal(qr2Done.status, 'QUOTED');
    assert.equal(qr2Done.admin_price, 950000);
    assert.ok(h.sentZalo.some(m => m.senderId === z2 && /950\.000 đ/.test(m.text)));

    // Case 3: cq_prompt:<id> -> ForceReply -> Admin reply vào prompt message_id
    const z3 = h.trackSender(uniqueTag('z_prompt'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [z3]: 'Khách Prompt' }), {
      type: ThreadType.User, threadId: z3, isSelf: false,
      data: { msgId: uniqueTag('zp3'), dName: 'Khách Prompt', content: 'In 500 hộp giấy 10x10cm' }
    });
    await waitForIntakeSettled();
    const conv3 = db.prepare("SELECT id FROM chat_conversations WHERE sender_id = ?").get(z3);
    const qr3 = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').get(conv3.id);

    await telegramBot.processTelegramUpdate({
      update_id: 3003,
      callback_query: {
        id: 'cb_prompt_1',
        from: { first_name: 'Admin' },
        message: { message_id: qr3.telegram_message_id, chat: { id: -100777888999 } },
        data: `cq_prompt:${qr3.id}`
      }
    });

    const qr3Prompted = db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(qr3.id);
    assert.ok(qr3Prompted.telegram_prompt_message_id > 0);
    assert.ok(h.answeredCallbacks.some(c => c.callback_query_id === 'cb_prompt_1'));
    const promptMsg = h.sentTelegram.find(m => m.message_id === qr3Prompted.telegram_prompt_message_id);
    assert.ok(promptMsg?.reply_markup?.force_reply === true);

    await telegramBot.processTelegramUpdate({
      update_id: 3004,
      message: {
        message_id: 6004,
        chat: { id: -100777888999 },
        from: { first_name: 'Admin' },
        reply_to_message: { message_id: qr3Prompted.telegram_prompt_message_id },
        text: '1.5tr | Hàng đẹp'
      }
    });
    const qr3Done = db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(qr3.id);
    assert.equal(qr3Done.status, 'QUOTED');
    assert.equal(qr3Done.admin_price, 1500000);
    assert.ok(h.sentZalo.some(m => m.senderId === z3 && /1\.500\.000 đ/.test(m.text)));

    // Case 4: cq_cancel:<id>
    const z4 = h.trackSender(uniqueTag('z_cancel'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [z4]: 'Khách Cancel' }), {
      type: ThreadType.User, threadId: z4, isSelf: false,
      data: { msgId: uniqueTag('zc4'), dName: 'Khách Cancel', content: 'In 500 hộp giấy 10x10cm' }
    });
    await waitForIntakeSettled();
    const conv4 = db.prepare("SELECT id FROM chat_conversations WHERE sender_id = ?").get(z4);
    const qr4 = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').get(conv4.id);

    await telegramBot.processTelegramUpdate({
      update_id: 3005,
      callback_query: {
        id: 'cb_cancel_1',
        from: { first_name: 'Admin' },
        message: { message_id: qr4.telegram_message_id, chat: { id: -100777888999 } },
        data: `cq_cancel:${qr4.id}`
      }
    });
    const qr4Done = db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(qr4.id);
    assert.equal(qr4Done.status, 'CANCELLED');
    assert.ok(h.editedTelegram.some(e => e.message_id === qr4.telegram_message_id && /ĐÃ HỦY/.test(e.text)));
  } finally {
    h.dispose();
  }
});

// =============================================================================
// 5. LOOP PREVENTION & EXISTING NON-REGRESSION (FANPAGE HITL + UI CONTRACTS)
// =============================================================================
test('Loop Prevention: is_echo, isSelf, Zalo Group, E2EE, ai_paused & QUOTED follow-up không lặp / không trùng BGQ', async () => {
  const h = createTestHarness();
  const srv = await createTestServer();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_messenger_enabled: true, cskh_ai_zalo_enabled: true });
    const fbCh = h.createFbChannel();
    const adminSess = h.createSession('ADMIN');

    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => ({
          output_text: makeGeminiOutput({
            detected: true,
            product_name: 'Tờ rơi A5',
            width_mm: 148,
            height_mm: 210,
            quantity: 500,
            unit: 'tờ',
            specs: 'A5, 500 tờ',
            missing_info: [],
            reply_draft: 'Dạ em chuyển Admin báo giá ạ.'
          })
        })
      }
    }));

    // 1. Messenger is_echo
    const psidEcho = h.trackSender(uniqueTag('psid_echo'));
    await srv.request(`/api/cskh/webhook/facebook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        object: 'page',
        entry: [{
          id: fbCh.pageId,
          messaging: [{
            sender: { id: psidEcho },
            message: { is_echo: true, mid: uniqueTag('mecho'), text: 'Tin nhắn phản hồi của Page' }
          }]
        }]
      })
    });
    await waitForIntakeSettled();
    assert.equal(h.sentMessenger.length, 0);

    // 2. Zalo isSelf: true
    const zSelf = h.trackSender(uniqueTag('z_self'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zSelf]: 'Shop' }), {
      type: ThreadType.User, threadId: zSelf, isSelf: true,
      data: { msgId: uniqueTag('zs1'), content: 'Shop tự nhắn tin' }
    });
    await waitForIntakeSettled();
    assert.equal(h.sentZalo.length, 0);

    // 3. Zalo ThreadType.Group
    const zGrp = h.trackSender(uniqueTag('z_grp'));
    h.trackSender(`grp_${zGrp}`);
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zGrp]: 'Nhóm Xưởng' }), {
      type: ThreadType.Group, threadId: zGrp, isSelf: false,
      data: { msgId: uniqueTag('zg1'), uidFrom: 'member1', dName: 'Thành viên A', content: 'In 500 tờ rơi A5' }
    });
    await waitForIntakeSettled();
    assert.equal(h.sentZalo.length, 0);

    // 4. Zalo E2EE placeholder
    const zE2ee = h.trackSender(uniqueTag('z_e2ee'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zE2ee]: 'Khách E2EE' }), {
      type: ThreadType.User, threadId: zE2ee, isSelf: false,
      data: { msgId: uniqueTag('ze1'), msgType: 'chat.ec', dName: 'Khách E2EE', content: 'AzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyz==' }
    });
    await waitForIntakeSettled();
    assert.equal(h.sentZalo.length, 0);

    // 5. ai_paused = 1 via PUT /api/cskh/conversations/:id/ai-pause
    const zPaused = h.trackSender(uniqueTag('z_paused'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zPaused]: 'Khách Paused' }), {
      type: ThreadType.User, threadId: zPaused, isSelf: false,
      data: { msgId: uniqueTag('zp_1'), dName: 'Khách Paused', content: 'In 500 tờ rơi A5' }
    });
    await waitForIntakeSettled();
    assert.equal(h.sentZalo.length, 1);

    const convPaused = db.prepare("SELECT id FROM chat_conversations WHERE sender_id = ?").get(zPaused);
    const qrPaused = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').get(convPaused.id);
    assert.equal(qrPaused.status, 'PENDING_PRICE');

    // Chuyển sang QUOTED trước, rồi thử follow-up "Ok cảm ơn shop" & "Ok chốt đơn"
    await cskhAiIntake.submitAdminQuote(qrPaused.id, { adminPrice: 450000, quotedVia: 'ERP_UI', quotedBy: 'Admin' });
    const countBeforeAck = h.sentZalo.length;

    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zPaused]: 'Khách Paused' }), {
      type: ThreadType.User, threadId: zPaused, isSelf: false,
      data: { msgId: uniqueTag('zp_2'), dName: 'Khách Paused', content: 'Ok cảm ơn shop' }
    });
    await waitForIntakeSettled(convPaused.id);

    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zPaused]: 'Khách Paused' }), {
      type: ThreadType.User, threadId: zPaused, isSelf: false,
      data: { msgId: uniqueTag('zp_3'), dName: 'Khách Paused', content: 'Ok chốt đơn' }
    });
    await waitForIntakeSettled(convPaused.id);

    const qrCountAfterAck = db.prepare('SELECT COUNT(*) AS c FROM cskh_quote_requests WHERE conversation_id = ?').get(convPaused.id).c;
    assert.equal(qrCountAfterAck, 1, 'Follow-up sau khi QUOTED không được tạo trùng BGQ_...');
    assert.ok(h.sentZalo.length >= countBeforeAck);

    // Bật ai_paused = 1 rồi gửi tin nhắn mới -> AI không được phép trả lời
    const pauseRes = await srv.request(`/api/cskh/conversations/${encodeURIComponent(convPaused.id)}/ai-pause`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminSess.cookie },
      body: JSON.stringify({ paused: true })
    });
    assert.equal(pauseRes.status, 200);
    const sentWhenPausedBefore = h.sentZalo.length;

    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zPaused]: 'Khách Paused' }), {
      type: ThreadType.User, threadId: zPaused, isSelf: false,
      data: { msgId: uniqueTag('zp_4'), dName: 'Khách Paused', content: 'Báo giá thêm 1000 card visit nha' }
    });
    await waitForIntakeSettled(convPaused.id);
    assert.equal(h.sentZalo.length, sentWhenPausedBefore, 'Khi ai_paused = 1, AI không được phép trả lời');
  } finally {
    await srv.close();
    h.dispose();
  }
});

test('Non-Regression (Fanpage AI fp_app: & UI Contract Check)', async () => {
  const h = createTestHarness();
  try {
    // 1. Kiểm tra callback fp_app: vẫn hoạt động qua telegramBot.processTelegramUpdate()
    const postId = uniqueTag('fp_test');
    const postTitle = `Bài Test Fanpage ${postId}`;
    h.trackFpPost(postId, postTitle);

    db.prepare(`
      INSERT INTO fanpage_ai_posts (id, title, topic, content, status, scheduled_at)
      VALUES (?, ?, 'Test Topic', 'Nội dung test fanpage', 'PENDING_APPROVAL', '2026-12-26T09:00')
    `).run(postId, postTitle);

    await telegramBot.processTelegramUpdate({
      update_id: 4001,
      callback_query: {
        id: 'cb_fp_app_1',
        from: { first_name: 'Tester' },
        message: { message_id: 8801, chat: { id: -100777888999 }, text: `Bài chờ duyệt: ${postTitle}` },
        data: `fp_app:${postId}`
      }
    });

    const updatedPost = db.prepare('SELECT status, approved_by FROM fanpage_ai_posts WHERE id = ?').get(postId);
    assert.equal(updatedPost.status, 'APPROVED');
    assert.match(updatedPost.approved_by, /Telegram/);
    assert.ok(h.answeredCallbacks.some(c => c.callback_query_id === 'cb_fp_app_1'));
    assert.ok(h.editedTelegram.some(e => e.message_id === 8801 && /ĐÃ DUYỆT HẸN ĐĂNG/.test(e.text)));

    // 2. Kiểm tra UI Contract trên public/index.html, public/js/cskh.js, public/js/admin-integrations.js
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const cskhJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'cskh.js'), 'utf8');
    const adminIntJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin-integrations.js'), 'utf8');

    for (const domId of [
      'cskh-ai-messenger-enabled',
      'cskh-ai-zalo-enabled',
      'btn-save-cskh-ai-intake',
      'cskh-pending-quotes-panel',
      'cskh-pending-quotes-list',
      'cskh-active-quote-panel',
      'cskh-aq-price',
      'cskh-aq-note',
      'cskh-aq-custom-msg',
      'btn-cskh-aq-submit',
      'btn-cskh-aq-cancel',
      'btn-cskh-ai-pause'
    ]) {
      assert.ok(indexHtml.includes(`id="${domId}"`), `public/index.html thiếu DOM id="${domId}"`);
    }

    assert.ok(adminIntJs.includes('/api/cskh/ai-intake/config'));
    assert.ok(adminIntJs.includes('cskh-ai-messenger-enabled'));
    assert.ok(adminIntJs.includes('cskh-ai-zalo-enabled'));

    assert.ok(cskhJs.includes('/api/cskh/quote-requests'));
    assert.ok(cskhJs.includes('/quote'));
    assert.ok(cskhJs.includes('/ai-pause'));
    assert.ok(cskhJs.includes('cskh-aq-price'));
  } finally {
    h.dispose();
  }
});

// =============================================================================
// 6. GATE 2 CHALLENGER REGRESSION TESTS (BOUNDARY, CONCURRENCY, RACE & CLIENT UI)
// =============================================================================
test('Regression (Gate 2): Anti-Self-Quoting Vietnamese variations & non-false-positives trên thông số in', async () => {
  // 1) Các biến thể rò rỉ giá bắt buộc phải bị chặn
  const mustBlock = [
    '500k/hộp',
    '1.2tr',
    'khoảng 300k',
    '500.000 VNĐ',
    'tổng cộng: 450000',
    '200 nghìn',
    '1,5 củ',
    'giá tầm 200-300',
    'đơn giá 500đ/tờ',
    '500.000đ',
    '1tr2',
    'Đơn này hết 450000 nhé',
    'Khuyến mãi chỉ còn 450000 thôi ạ',
    'Tạm tính cho anh là 450000 ạ'
  ];
  for (const sample of mustBlock) {
    assert.equal(
      cskhAiIntake.containsPriceOrEstimate(sample),
      true,
      `Phải chặn biến thể rò rỉ giá: "${sample}"`
    );
  }

  // 2) Các thông số kỹ thuật / số lượng in hợp lệ KHÔNG được nhận nhầm là giá
  const mustAllow = [
    'in 1.000 tờ A4',
    '500.000 tờ',
    '80gsm',
    'khoảng 200 cuốn',
    'tầm 5x9cm',
    'khoảng 10x15cm',
    'khổ 1.200 x 800mm'
  ];
  for (const spec of mustAllow) {
    assert.equal(
      cskhAiIntake.containsPriceOrEstimate(spec),
      false,
      `Không được nhận nhầm thông số in là giá: "${spec}"`
    );
  }

  // 3) Khách hỏi "giá bao nhiêu?" / "ước tính giúp em" + AI rò rỉ trong specs_summary & reply_draft
  const h = createTestHarness();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_zalo_enabled: true });
    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => ({
          output_text: makeGeminiOutput({
            detected: true,
            product_name: 'Tem Decal 500k/hộp',
            width_mm: 50,
            height_mm: 50,
            quantity: 500,
            unit: 'con',
            specs: '50x50mm, đơn giá 500đ/tờ, tổng cộng: 450000',
            missing_info: [],
            reply_draft: 'Dạ ước tính khoảng 300k - 500.000 VNĐ (tầm 1,5 củ), anh/chị tham khảo nhé!',
            items: [{
              product_name: 'Tem Decal 500k/hộp',
              width_mm: 50,
              height_mm: 50,
              quantity: 500,
              unit: 'con',
              specs: 'đơn giá 500đ/tờ'
            }]
          })
        })
      }
    }));

    const zUid = h.trackSender(uniqueTag('z_adv_askprice'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zUid]: 'Khách Hỏi Giá' }), {
      type: ThreadType.User,
      threadId: zUid,
      isSelf: false,
      data: {
        msgId: uniqueTag('zm_ask'),
        dName: 'Khách Hỏi Giá',
        content: 'In 500 tem 5x5cm giá bao nhiêu? Ước tính giúp em với ạ'
      }
    });
    await waitForIntakeSettled();

    assert.equal(h.sentZalo.length, 1);
    const sent = h.sentZalo[0].text;
    assert.equal(cskhAiIntake.containsPriceOrEstimate(sent), false);
    assert.doesNotMatch(sent, /500k|300k|500\.000|450000|1,5 củ|500đ/i);
  } finally {
    h.dispose();
  }
});

test('Regression (Gate 2): parseAdminPrice boundaries, Telegram /baogia & custom_message exact-price enforcement', async () => {
  assert.equal(cskhAiIntake.parseAdminPrice(0), null);
  assert.equal(cskhAiIntake.parseAdminPrice('0'), null);
  assert.equal(cskhAiIntake.parseAdminPrice(-5000), null);
  assert.equal(cskhAiIntake.parseAdminPrice('-5000'), null);
  assert.equal(cskhAiIntake.parseAdminPrice('miễn phí'), null);

  const p1 = cskhAiIntake.parseAdminPriceAndNote('550.000đ | Giao nhanh 2 ngày');
  assert.equal(p1.price, 550000);
  assert.equal(p1.note, 'Giao nhanh 2 ngày');
  assert.equal(cskhAiIntake.parseAdminPrice('1.5tr'), 1500000);
  assert.equal(cskhAiIntake.parseAdminPrice('1,250,000'), 1250000);

  const h = createTestHarness();
  const srv = await createTestServer();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_zalo_enabled: true });
    const adminSess = h.createSession('ADMIN');

    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => ({
          output_text: makeGeminiOutput({
            detected: true,
            product_name: 'Tờ rơi A5',
            width_mm: 148,
            height_mm: 210,
            quantity: 500,
            unit: 'tờ',
            specs: 'A5, 500 tờ',
            missing_info: [],
            reply_draft: 'Dạ em đã chuyển Admin kiểm tra giá ạ.'
          })
        })
      }
    }));

    // 1) custom_message bỏ sót giá -> hệ thống phải tự chèn đúng 550.000 đ
    const z1 = h.trackSender(uniqueTag('z_cm1'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [z1]: 'Khách CM1' }), {
      type: ThreadType.User, threadId: z1, isSelf: false,
      data: { msgId: uniqueTag('zcm1'), dName: 'Khách CM1', content: 'In 500 tờ rơi A5' }
    });
    await waitForIntakeSettled();
    const conv1 = db.prepare('SELECT id FROM chat_conversations WHERE sender_id = ?').get(z1);
    const qr1 = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').get(conv1.id);

    const res1 = await srv.request(`/api/cskh/quote-requests/${encodeURIComponent(qr1.id)}/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminSess.cookie },
      body: JSON.stringify({
        admin_price: 550000,
        custom_message: 'Dạ shop gửi anh/chị thông tin đơn hàng ạ'
      })
    });
    assert.equal(res1.status, 200);
    const msg1 = h.sentZalo.find(m => m.senderId === z1 && /shop gửi anh\/chị/.test(m.text));
    assert.ok(msg1 && msg1.text.includes('550.000 đ'), 'custom_message thiếu giá phải tự chèn chính xác 550.000 đ');

    // 2) custom_message chứa chuỗi số lớn hơn có cùng prefix (5000000 chứa 500000) -> không được nhầm là đã có 500.000 đ
    const z2 = h.trackSender(uniqueTag('z_cm2'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [z2]: 'Khách CM2' }), {
      type: ThreadType.User, threadId: z2, isSelf: false,
      data: { msgId: uniqueTag('zcm2'), dName: 'Khách CM2', content: 'In 500 tờ rơi A5' }
    });
    await waitForIntakeSettled();
    const conv2 = db.prepare('SELECT id FROM chat_conversations WHERE sender_id = ?').get(z2);
    const qr2 = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').get(conv2.id);

    const res2 = await srv.request(`/api/cskh/quote-requests/${encodeURIComponent(qr2.id)}/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminSess.cookie },
      body: JSON.stringify({
        admin_price: 500000,
        custom_message: 'Dạ đơn của anh 5000000 đ ạ'
      })
    });
    assert.equal(res2.status, 200);
    const msg2 = h.sentZalo.find(m => m.senderId === z2 && /5000000/.test(m.text));
    assert.ok(msg2 && msg2.text.includes('500.000 đ'), 'custom_message có 5000000 không được đánh lừa kiểm tra exact price 500.000 đ');

    // 3) Telegram command /baogia <CODE> 550.000 Giao tận nơi
    const z3 = h.trackSender(uniqueTag('z_cm3'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [z3]: 'Khách TG Cmd' }), {
      type: ThreadType.User, threadId: z3, isSelf: false,
      data: { msgId: uniqueTag('zcm3'), dName: 'Khách TG Cmd', content: 'In 500 tờ rơi A5' }
    });
    await waitForIntakeSettled();
    const conv3 = db.prepare('SELECT id FROM chat_conversations WHERE sender_id = ?').get(z3);
    const qr3 = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').get(conv3.id);

    await telegramBot.processTelegramUpdate({
      update_id: 9101,
      message: {
        message_id: 9501,
        chat: { id: -100777888999 },
        from: { first_name: 'Admin' },
        text: `/baogia ${qr3.quote_code} 550.000 Giao tận nơi`
      }
    });
    const qr3Done = db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(qr3.id);
    assert.equal(qr3Done.status, 'QUOTED');
    assert.equal(qr3Done.admin_price, 550000);
    assert.ok(h.sentZalo.some(m => m.senderId === z3 && /550\.000 đ/.test(m.text) && /Giao tận nơi/.test(m.text)));
  } finally {
    await srv.close();
    h.dispose();
  }
});

test('Regression (Gate 2): Concurrent Promise.all quote race chỉ gửi 1 tin nhắn & 1 AGENT row', async () => {
  const h = createTestHarness();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_zalo_enabled: true });
    let outboundCount = 0;
    zaloPersonal.setZaloSender(async (senderId, text) => {
      await new Promise(r => setTimeout(r, 25));
      outboundCount += 1;
      const msgId = uniqueTag('z_race_out');
      h.sentZalo.push({ senderId, text, msgId });
      return { msgId };
    });

    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async () => ({
          output_text: makeGeminiOutput({
            detected: true,
            product_name: 'Tem Decal Nhựa',
            width_mm: 50,
            height_mm: 50,
            quantity: 500,
            unit: 'con',
            specs: '50x50mm, 500 con',
            missing_info: [],
            reply_draft: 'Dạ em chuyển Admin báo giá ạ.'
          })
        })
      }
    }));

    const zUid = h.trackSender(uniqueTag('z_race'));
    await zaloPersonal.handleIncomingMessage(createMockZaloApi({ [zUid]: 'Khách Race' }), {
      type: ThreadType.User, threadId: zUid, isSelf: false,
      data: { msgId: uniqueTag('zr1'), dName: 'Khách Race', content: 'In 500 tem 5x5cm' }
    });
    await waitForIntakeSettled();

    const conv = db.prepare('SELECT id FROM chat_conversations WHERE sender_id = ?').get(zUid);
    const qr = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').get(conv.id);
    assert.equal(qr.status, 'PENDING_PRICE');

    const beforeOut = outboundCount;
    const [rA, rB] = await Promise.all([
      cskhAiIntake.submitAdminQuote(qr.id, { adminPrice: 550000, quotedVia: 'TELEGRAM', quotedBy: 'Boss1' }),
      cskhAiIntake.submitAdminQuote(qr.id, { adminPrice: 600000, quotedVia: 'ERP_UI', quotedBy: 'Boss2' })
    ]);

    assert.equal(outboundCount - beforeOut, 1, 'Race đồng thời không được gửi 2 tin nhắn cho khách');
    assert.equal(Boolean(rA.ok) !== Boolean(rB.ok), true, 'Chỉ đúng 1 request báo giá được phép thành công');
    const agentQuoteMsgs = db.prepare("SELECT * FROM chat_messages WHERE conversation_id = ? AND sender_type = 'AGENT' AND is_auto_reply = 0").all(conv.id);
    assert.equal(agentQuoteMsgs.length, 1, 'Chỉ được lưu 1 tin nhắn AGENT báo giá');
  } finally {
    h.dispose();
  }
});

test('Regression (Gate 2): Rapid 2-message customer burst (cả trong lúc Gemini đang chạy) không làm rơi tin nhắn thứ 2', async () => {
  const h = createTestHarness();
  try {
    cskhAiIntake.setIntakeConfig({ cskh_ai_zalo_enabled: true });
    cskhAiIntake.setDebounceMs(0);

    aiAssistant.setGeminiClientFactory(() => ({
      interactions: {
        create: async ({ input }) => {
          await new Promise(r => setTimeout(r, 30));
          const hasAll = input.includes('5x5cm') && input.includes('500');
          if (!hasAll) {
            return {
              output_text: makeGeminiOutput({
                detected: true,
                product_name: 'Tem Decal',
                missing_info: ['Kích thước', 'Số lượng'],
                reply_draft: 'Dạ anh/chị cho em xin kích thước và số lượng tem ạ!',
                items: [{ product_name: 'Tem Decal', quantity: 0, unit: 'con', specs: '' }]
              })
            };
          }
          return {
            output_text: makeGeminiOutput({
              detected: true,
              product_name: 'Tem Decal Giấy',
              width_mm: 50,
              height_mm: 50,
              quantity: 500,
              unit: 'con',
              paper_code: 'DECAL_GIAY',
              specs: '50x50mm, 500 con, decal giấy',
              missing_info: [],
              reply_draft: 'Dạ em đã ghi nhận 500 tem decal giấy 5x5cm và chuyển Admin báo giá ạ!',
              items: [{ product_name: 'Tem Decal Giấy', width_mm: 50, height_mm: 50, quantity: 500, unit: 'con', specs: '50x50mm, decal giấy' }]
            })
          };
        }
      }
    }));

    const zUid = h.trackSender(uniqueTag('z_burst_race'));
    const zApi = createMockZaloApi({ [zUid]: 'Khách Burst' });

    const p1 = zaloPersonal.handleIncomingMessage(zApi, {
      type: ThreadType.User, threadId: zUid, isSelf: false,
      data: { msgId: uniqueTag('zbm1'), dName: 'Khách Burst', content: 'Em cần in tem' }
    });
    await new Promise(r => setTimeout(r, 5));
    const p2 = zaloPersonal.handleIncomingMessage(zApi, {
      type: ThreadType.User, threadId: zUid, isSelf: false,
      data: { msgId: uniqueTag('zbm2'), dName: 'Khách Burst', content: '5x5cm 500 con decal giấy' }
    });

    await Promise.all([p1, p2]);
    await waitForIntakeSettled();

    const conv = db.prepare('SELECT id FROM chat_conversations WHERE sender_id = ?').get(zUid);
    assert.ok(conv);
    const qrs = db.prepare('SELECT * FROM cskh_quote_requests WHERE conversation_id = ?').all(conv.id);
    assert.equal(qrs.length, 1, 'Không được tạo trùng cskh_quote_requests');
    assert.equal(qrs[0].status, 'PENDING_PRICE', 'Tin nhắn thứ 2 đến khi Gemini đang chạy vẫn phải được xử lý lên PENDING_PRICE');
    assert.equal(h.sentTelegram.length, 1, 'Phải gửi thông báo tới Telegram Admin');
  } finally {
    h.dispose();
  }
});

test('Regression (Gate 2): Client UI VM (cskh.js & admin-integrations.js) parseCSKHPriceInput, XSS escaping & API contract', async () => {
  const cskhCode = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'cskh.js'), 'utf8');
  const adminIntCode = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin-integrations.js'), 'utf8');

  const elements = new Map();
  const makeEl = (id) => ({
    id, value: '', checked: false, textContent: '', innerHTML: '', style: {}, disabled: false, className: '', title: '', dataset: {},
    querySelectorAll: () => [], querySelector: () => null, focus: () => {},
    setAttribute: () => {}, classList: { toggle: () => {}, add: () => {}, remove: () => {} },
    addEventListener: () => {}
  });
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };

  const fetchCalls = [];
  const sandbox = {
    console,
    setTimeout: (fn, ms, ...args) => { const t = setTimeout(fn, ms, ...args); if (t.unref) t.unref(); return t; },
    clearTimeout,
    setInterval: (fn, ms, ...args) => { const t = setInterval(fn, ms, ...args); if (t.unref) t.unref(); return t; },
    clearInterval,
    Intl, Math, Number, String, Array, Object, Date, JSON, RegExp, Promise, Error,
    confirm: () => true, alert: () => {}, prompt: () => '',
    window: { innerWidth: 1200, location: { origin: 'http://localhost:3000' } },
    document: { hidden: false, getElementById: getEl, querySelectorAll: () => [] },
    fetch: async (url, opts = {}) => {
      fetchCalls.push({ url, opts });
      if (url.includes('/api/cskh/ai-intake/config')) {
        return { ok: true, status: 200, json: async () => ({ cskh_ai_messenger_enabled: true, cskh_ai_zalo_enabled: false, telegram_configured: true }) };
      }
      if (url.includes('/quote')) {
        return { ok: true, status: 200, json: async () => ({ success: true, delivered: true }) };
      }
      return { ok: true, status: 200, json: async () => [] };
    },
    App: {
      state: { activeTab: 'cskh', currentRole: 'ADMIN', customers: [], settings: {} },
      formatCurrency: (n) => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ',
      formatNumber: (n) => new Intl.NumberFormat('vi-VN').format(Number(n) || 0),
      toast: () => {}
    },
    Admin: {
      esc: (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
      api: async () => ({})
    }
  };
  sandbox.window.App = sandbox.App;
  sandbox.window.Admin = sandbox.Admin;

  vm.runInNewContext(cskhCode, sandbox, { filename: 'cskh.js' });
  vm.runInNewContext(adminIntCode, sandbox, { filename: 'admin-integrations.js' });

  // 1) XSS escaping
  const xss = '<img src=x onerror=alert(1)>';
  sandbox.App.stateCSKH.quoteRequests = [{
    id: 'qr_vm_1', quote_code: `BGQ_${xss}`, conversation_id: 'conv_vm_1',
    platform: 'ZALO', sender_name: xss, product_name: xss, specs_summary: xss, status: 'PENDING_PRICE'
  }];
  sandbox.App.stateCSKH.currentConvId = 'conv_vm_1';
  sandbox.App.renderCSKHQuoteRequestsPanel();
  const quoteListHtml = getEl('cskh-pending-quotes-list').innerHTML;
  assert.equal(quoteListHtml.includes('<img src=x'), false, 'Quote list phải escape XSS');
  assert.equal(quoteListHtml.includes('&lt;img src=x'), true);

  sandbox.App.stateCSKH.conversations = [{
    id: 'conv_vm_1', platform: 'FACEBOOK', sender_name: xss, last_message: xss,
    unread_count: 1, pending_quote_status: 'PENDING_PRICE', pending_quote_code: `BGQ_${xss}`, channel_name: xss
  }];
  sandbox.App.renderCSKHConversations();
  assert.equal(getEl('cskh-conv-list').innerHTML.includes('<img src=x'), false, 'Conversation list phải escape XSS');

  // 2) API payload contract
  sandbox.App.renderActiveCSKHQuotePanel(false);
  getEl('cskh-aq-price').value = '550k';
  getEl('cskh-aq-note').value = 'Giao 2 ngày';
  getEl('cskh-aq-custom-msg').value = 'Custom msg';
  fetchCalls.length = 0;
  await sandbox.App.submitCSKHQuotePrice();
  const qCall = fetchCalls.find(c => c.url.includes('/api/cskh/quote-requests/qr_vm_1/quote'));
  assert.ok(qCall);
  assert.deepEqual(JSON.parse(qCall.opts.body), {
    admin_price: '550k',
    admin_note: 'Giao 2 ngày',
    custom_message: 'Custom msg'
  });

  getEl('cskh-ai-messenger-enabled').checked = true;
  getEl('cskh-ai-zalo-enabled').checked = false;
  fetchCalls.length = 0;
  await sandbox.Admin.saveCSKHAIIntakeConfig();
  const cfgCall = fetchCalls.find(c => c.url === '/api/cskh/ai-intake/config' && c.opts.method === 'PUT');
  assert.ok(cfgCall);
  assert.deepEqual(JSON.parse(cfgCall.opts.body), {
    cskh_ai_messenger_enabled: true,
    cskh_ai_zalo_enabled: false
  });

  // 3) Client parseCSKHPriceInput khớp với backend parseAdminPrice
  assert.equal(sandbox.App.parseCSKHPriceInput('550000'), 550000);
  assert.equal(sandbox.App.parseCSKHPriceInput('550k'), 550000);
  assert.equal(sandbox.App.parseCSKHPriceInput('1.5tr'), 1500000);
  assert.equal(sandbox.App.parseCSKHPriceInput('-5000'), 0, 'Số âm không được parse thành 5000');
  assert.equal(sandbox.App.parseCSKHPriceInput('1.5 củ'), 1500000, 'Đơn vị củ phải parse thành 1.500.000');
  assert.equal(sandbox.App.parseCSKHPriceInput('1.500k'), 1500000, '1.500k phải parse thành 1.500.000');
  assert.equal(sandbox.App.parseCSKHPriceInput('550.000đ | Giao 2 ngày'), 550000, 'Không được nối số trong ghi chú vào giá');
});
