// server/zalo-personal.js - Kết nối Zalo Cá Nhân qua Quét Mã QR (zca-js) cho CSKH Đa Kênh
let Zalo = null;
let LoginQRCallbackEventType = {};
let ThreadType = { User: 0, Group: 1 };
let zcaLoadError = null;
try {
  const zca = require('zca-js');
  Zalo = zca.Zalo;
  LoginQRCallbackEventType = zca.LoginQRCallbackEventType || {};
  ThreadType = zca.ThreadType || ThreadType;
} catch (err) {
  zcaLoadError = 'Chưa cài đặt thư viện zca-js trên server. Vui lòng chạy: npm install && pm2 restart erp-app';
  console.warn('⚠️ [Zalo Cá Nhân]', zcaLoadError);
}
const { db } = require('./db');

const CHANNEL_ID = 'channel_zalo_personal';

let incomingCustomerHandler = null;
let customZaloSender = null;

function setIncomingCustomerHandler(fn) {
  incomingCustomerHandler = typeof fn === 'function' ? fn : null;
}

function resetIncomingCustomerHandler() {
  incomingCustomerHandler = null;
}

function setZaloSender(fn) {
  customZaloSender = typeof fn === 'function' ? fn : null;
}

function resetZaloSender() {
  customZaloSender = null;
}

const state = {
  status: 'DISCONNECTED', // DISCONNECTED | QR_READY | SCANNED | CONNECTING | CONNECTED | ERROR
  qrImage: null,
  scannedUser: null,
  account: null,
  lastError: null,
  api: null,
  abortQR: null,
  userCache: new Map(),
  groupCache: new Map()
};

function ensureZaloChannel() {
  const row = db.prepare('SELECT id FROM chat_channels WHERE id = ?').get(CHANNEL_ID);
  if (!row) {
    db.prepare(`
      INSERT INTO chat_channels (id, platform, name, page_id, access_token, status, metadata)
      VALUES (?, 'ZALO', 'Zalo Cá Nhân (CSKH)', '', '', 'INACTIVE', '{}')
    `).run(CHANNEL_ID);
  }
}

function generateId(prefix = 'zmsg') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function saveCredentials(creds, accountInfo = null) {
  ensureZaloChannel();
  const meta = accountInfo ? JSON.stringify(accountInfo) : null;
  db.prepare(`
    UPDATE chat_channels
    SET access_token = ?,
        page_id = COALESCE(?, page_id),
        name = COALESCE(?, name),
        metadata = COALESCE(?, metadata),
        status = 'ACTIVE',
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    JSON.stringify(creds),
    accountInfo?.uid ? String(accountInfo.uid) : null,
    accountInfo?.name ? `Zalo: ${accountInfo.name}` : null,
    meta,
    CHANNEL_ID
  );
}

function clearCredentials() {
  ensureZaloChannel();
  db.prepare(`
    UPDATE chat_channels
    SET access_token = '', page_id = '', status = 'INACTIVE', metadata = '{}', updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(CHANNEL_ID);
}

async function resolveZaloUser(api, uid, fallbackName = '') {
  const key = String(uid || '');
  if (!key) return { name: fallbackName || 'Khách Zalo', avatar: null };
  const cached = state.userCache.get(key);
  if (cached && (Date.now() - cached.ts) < 3600000) return cached;

  let name = fallbackName || `Khách Zalo #${key.slice(-4)}`;
  let avatar = null;
  try {
    const info = await api.getUserInfo(key);
    const prof = info?.changed_profiles?.[key] || info?.unchanged_profiles?.[key] || Object.values(info?.changed_profiles || {})[0];
    if (prof) {
      if (prof.zaloName || prof.displayName) name = prof.zaloName || prof.displayName;
      if (prof.avatar) avatar = prof.avatar;
    }
  } catch (e) { /* bỏ qua nếu không lấy được profile */ }

  const entry = { name, avatar, ts: Date.now() };
  state.userCache.set(key, entry);
  return entry;
}

async function resolveZaloGroup(api, groupId) {
  const key = String(groupId || '');
  if (!key) return { name: 'Nhóm Zalo', avatar: null };
  const cached = state.groupCache.get(key);
  if (cached && (Date.now() - cached.ts) < 3600000) return cached;

  let name = `Nhóm Zalo #${key.slice(-4)}`;
  let avatar = null;
  try {
    const info = await api.getGroupInfo(key);
    const grp = info?.gridInfoMap?.[key] || Object.values(info?.gridInfoMap || {})[0];
    if (grp) {
      if (grp.name) name = grp.name;
      if (grp.fullAvt || grp.avt) avatar = grp.fullAvt || grp.avt;
    }
  } catch (e) { /* bỏ qua nếu không lấy được thông tin nhóm */ }

  const entry = { name, avatar, ts: Date.now() };
  state.groupCache.set(key, entry);
  return entry;
}

function extractMessagePayload(msg) {
  const content = msg?.data?.content;
  const msgType = String(msg?.data?.msgType || '');
  const attachments = [];
  let text = '';

  // Phát hiện tin nhắn Mã hóa đầu cuối (E2EE) của Zalo (msgType chứa .ec hoặc chuỗi ciphertext base64 Signal)
  const isE2EE = /\.ec\b|e2ee/i.test(msgType)
    || (typeof content === 'string' && content.length >= 60 && !/\s/.test(content) && /^Az[A-Za-z0-9+/=_-]{50,}$/.test(content));

  if (isE2EE) {
    return {
      text: '🔒 [Tin nhắn Zalo đang bật Mã hóa đầu cuối (E2EE) — vui lòng tắt Mã hóa đầu cuối cho cuộc trò chuyện này trên Zalo hoặc dùng tài khoản chưa bật E2EE để ERP đọc được nội dung]',
      attachments: []
    };
  }

  if (typeof content === 'string') {
    text = content.trim();
  } else if (content && typeof content === 'object') {
    const href = content.href || content.hdUrl || content.normalUrl || '';
    const thumb = content.thumb || '';
    const title = content.title || '';
    const desc = content.description || '';
    if (href || thumb) {
      const isImage = /photo|image|sticker/i.test(msgType) || /\.(png|jpe?g|webp|gif)(\?|$)/i.test(href || thumb);
      attachments.push({ type: isImage ? 'image' : 'file', url: href || thumb, name: title || '' });
    }
    text = [title, desc].filter(Boolean).join(' - ').trim();
    if (!text) {
      if (/photo|image/i.test(msgType)) text = '[Hình ảnh]';
      else if (/sticker/i.test(msgType)) text = '[Nhãn dán]';
      else if (/voice|audio/i.test(msgType)) text = '[Tin nhắn thoại]';
      else if (/file|share/i.test(msgType)) text = '[Tệp đính kèm]';
      else text = '[Tin nhắn Zalo]';
    }
  }
  return { text, attachments };
}

function upsertZaloConversation({ convKey, convName, avatar, preview, isSelf, isGroup, senderName, text, attachments, mid }) {
  try {
    const existing = db.prepare("SELECT id, sender_name FROM chat_conversations WHERE platform = 'ZALO' AND sender_id = ?").get(convKey);
    let convId;

    if (!existing) {
      convId = generateId('conv');
      db.prepare(`
        INSERT INTO chat_conversations (id, channel_id, platform, sender_id, sender_name, sender_avatar, last_message, last_message_at, unread_count, tags)
        VALUES (?, ?, 'ZALO', ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, ?)
      `).run(convId, CHANNEL_ID, convKey, convName, avatar, preview, isSelf ? 0 : 1, isGroup ? 'GROUP' : null);
    } else {
      convId = existing.id;
      db.prepare(`
        UPDATE chat_conversations
        SET sender_name = CASE
              WHEN (sender_name LIKE 'Khách Zalo%' OR sender_name LIKE 'Nhóm Zalo%') AND ? != '' THEN ?
              ELSE sender_name
            END,
            sender_avatar = COALESCE(?, sender_avatar),
            last_message = ?,
            last_message_at = CURRENT_TIMESTAMP,
            unread_count = unread_count + ?,
            tags = COALESCE(?, tags),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(convName, convName, avatar, preview, isSelf ? 0 : 1, isGroup ? 'GROUP' : null, convId);
    }

    const msgId = generateId('zmsg');
    const senderType = isSelf ? 'AGENT' : 'CUSTOMER';

    const r = db.prepare(`
      INSERT OR IGNORE INTO chat_messages (id, conversation_id, sender_type, sender_name, message_text, attachments, status, mid)
      VALUES (?, ?, ?, ?, ?, ?, 'SENT', ?)
    `).run(msgId, convId, senderType, senderName, text, attachments.length ? JSON.stringify(attachments) : null, mid);

    return { convId, msgId, inserted: r.changes > 0 };
  } catch (dbErr) {
    console.warn('[Zalo CSKH save message]', dbErr.message);
    return { convId: null, msgId: null, inserted: false };
  }
}

async function handleIncomingMessage(api, msg) {
  try {
    if (!msg) return;
    const isGroup = msg.type === ThreadType.Group;
    const isUser = msg.type === ThreadType.User;
    if (!isUser && !isGroup) return;

    const threadId = String(msg.threadId || '');
    if (!threadId) return;

    const isSelf = !!msg.isSelf;
    const rawMid = msg.data?.msgId || msg.data?.cliMsgId || `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const mid = `zalo_${rawMid}`;
    const { text, attachments } = extractMessagePayload(msg);
    if (!text && !attachments.length) return;

    const fallbackName = (!isSelf && msg.data?.dName) ? msg.data.dName : '';
    const previewBody = text || '[Tệp đính kèm]';

    if (isGroup) {
      const senderUid = String(msg.data?.uidFrom || '');
      const [groupProfile, memberProfile] = await Promise.all([
        resolveZaloGroup(api, threadId),
        isSelf
          ? Promise.resolve({ name: state.account?.name || 'Zalo Tia Chớp' })
          : (fallbackName ? Promise.resolve({ name: fallbackName }) : resolveZaloUser(api, senderUid, ''))
      ]);
      const memberName = memberProfile?.name || fallbackName || 'Thành viên nhóm';
      const convName = `[Nhóm] ${groupProfile.name}`;
      return upsertZaloConversation({
        convKey: `grp_${threadId}`,
        convName,
        avatar: groupProfile.avatar,
        preview: `${memberName}: ${previewBody}`,
        isSelf,
        isGroup: true,
        senderName: isSelf ? (state.account?.name || 'Zalo Tia Chớp') : memberName,
        text,
        attachments,
        mid
      });
    }

    const profile = await resolveZaloUser(api, threadId, fallbackName);
    const upRes = upsertZaloConversation({
      convKey: threadId,
      convName: profile.name,
      avatar: profile.avatar,
      preview: previewBody,
      isSelf,
      isGroup: false,
      senderName: isSelf ? (state.account?.name || 'Zalo Tia Chớp') : profile.name,
      text,
      attachments,
      mid
    });

    if (!isSelf && !isGroup && upRes && upRes.inserted && incomingCustomerHandler) {
      try {
        await incomingCustomerHandler({
          conversationId: upRes.convId,
          messageId: upRes.msgId,
          platform: 'ZALO',
          channelId: CHANNEL_ID,
          isHistorical: false
        });
      } catch (hookErr) {
        console.warn('[Zalo CSKH incoming handler]', hookErr.message);
      }
    }
    return upRes;
  } catch (err) {
    console.warn('[Zalo CSKH message handler]', err.message);
  }
}

async function attachApi(api, credsToSave = null) {
  // Dừng listener cũ nếu có
  try { state.api?.listener?.stop?.(); } catch (e) { /* ignore */ }

  state.api = api;
  state.qrImage = null;
  state.scannedUser = null;
  state.abortQR = null;
  state.lastError = null;

  let uid = '';
  let name = 'Zalo Cá Nhân';
  let avatar = null;
  try {
    uid = String(api.getOwnId ? api.getOwnId() : '');
    const info = await api.fetchAccountInfo();
    const prof = info?.profile || info;
    if (prof) {
      if (prof.zaloName || prof.displayName) name = prof.zaloName || prof.displayName;
      if (prof.avatar) avatar = prof.avatar;
      if (!uid && prof.userId) uid = String(prof.userId);
    }
  } catch (e) {
    console.warn('[Zalo fetchAccountInfo]', e.message);
  }

  state.account = { uid, name, avatar };
  state.status = 'CONNECTED';

  if (credsToSave) {
    saveCredentials(credsToSave, state.account);
  } else {
    // Cập nhật metadata tài khoản vào DB
    ensureZaloChannel();
    db.prepare("UPDATE chat_channels SET page_id = ?, name = ?, metadata = ?, status = 'ACTIVE', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(uid, `Zalo: ${name}`, JSON.stringify(state.account), CHANNEL_ID);
  }

  api.listener.on('message', msg => {
    Promise.resolve(handleIncomingMessage(api, msg)).catch(err => {
      console.warn('[Zalo CSKH listener]', err?.message || err);
    });
  });
  api.listener.on('closed', (code, reason) => {
    console.warn(`[Zalo Listener] Đã đóng kết nối (${code}): ${reason || ''}`);
    if (state.api === api && state.status === 'CONNECTED') {
      state.status = 'DISCONNECTED';
      state.lastError = 'Phiên Zalo bị ngắt kết nối. Vui lòng bấm Kết nối lại hoặc quét lại mã QR.';
    }
  });
  api.listener.on('error', err => {
    console.warn('[Zalo Listener Error]', err?.message || err);
  });

  api.listener.start();
  console.log(`✅ [Zalo Cá Nhân] Đã kết nối thành công: ${name} (${uid})`);
}

async function startQRLogin() {
  ensureZaloChannel();
  if (!Zalo) {
    state.status = 'ERROR';
    state.lastError = zcaLoadError;
    return getStatus();
  }
  // Hủy phiên QR cũ nếu đang chờ
  try { state.abortQR?.(); } catch (e) { /* ignore */ }
  try { state.api?.listener?.stop?.(); } catch (e) { /* ignore */ }

  state.api = null;
  state.account = null;
  state.qrImage = null;
  state.scannedUser = null;
  state.lastError = null;
  state.status = 'CONNECTING';

  let latestCreds = null;
  const zalo = new Zalo({ selfListen: true, checkUpdate: false, logging: false });

  // Chạy loginQR bất đồng bộ, đợi tới khi có QRCodeGenerated đầu tiên rồi trả về UI ngay
  return new Promise((resolve) => {
    let resolved = false;
    const finishEarly = () => {
      if (!resolved) {
        resolved = true;
        resolve(getStatus());
      }
    };

    const timer = setTimeout(() => {
      if (!resolved) {
        state.lastError = 'Không nhận được mã QR từ Zalo (kiểm tra kết nối mạng của server).';
        state.status = 'ERROR';
        finishEarly();
      }
    }, 15000);

    zalo.loginQR({}, (event) => {
      if (!event) return;
      if (event.type === LoginQRCallbackEventType.QRCodeGenerated) {
        const img = event.data?.image || '';
        state.qrImage = img.startsWith('data:') ? img : `data:image/png;base64,${img}`;
        state.status = 'QR_READY';
        state.abortQR = event.actions?.abort || null;
        clearTimeout(timer);
        finishEarly();
      } else if (event.type === LoginQRCallbackEventType.QRCodeScanned) {
        state.status = 'SCANNED';
        state.scannedUser = {
          display_name: event.data?.display_name || 'Tài khoản Zalo',
          avatar: event.data?.avatar || null
        };
      } else if (event.type === LoginQRCallbackEventType.QRCodeExpired) {
        state.status = 'DISCONNECTED';
        state.qrImage = null;
        state.lastError = 'Mã QR đã hết hạn. Vui lòng bấm Tạo mã QR mới.';
        clearTimeout(timer);
        finishEarly();
      } else if (event.type === LoginQRCallbackEventType.QRCodeDeclined) {
        state.status = 'DISCONNECTED';
        state.qrImage = null;
        state.scannedUser = null;
        state.lastError = 'Bạn đã từ chối xác nhận đăng nhập trên điện thoại.';
        clearTimeout(timer);
        finishEarly();
      } else if (event.type === LoginQRCallbackEventType.GotLoginInfo) {
        latestCreds = {
          cookie: event.data?.cookie,
          imei: event.data?.imei,
          userAgent: event.data?.userAgent
        };
        state.status = 'CONNECTING';
      }
    }).then(async (api) => {
      clearTimeout(timer);
      await attachApi(api, latestCreds);
      finishEarly();
    }).catch((err) => {
      clearTimeout(timer);
      if (state.status !== 'DISCONNECTED') {
        state.status = 'ERROR';
        state.qrImage = null;
        state.lastError = err?.message || 'Đăng nhập Zalo QR thất bại';
      }
      finishEarly();
    });
  });
}

async function reconnectSaved() {
  ensureZaloChannel();
  if (!Zalo) {
    state.status = 'ERROR';
    state.lastError = zcaLoadError;
    return getStatus();
  }
  const row = db.prepare('SELECT * FROM chat_channels WHERE id = ?').get(CHANNEL_ID);
  if (!row || !row.access_token) {
    state.status = 'DISCONNECTED';
    state.lastError = 'Chưa có phiên Zalo đã lưu. Vui lòng quét mã QR để đăng nhập.';
    return getStatus();
  }
  let creds;
  try {
    creds = JSON.parse(row.access_token);
  } catch {
    state.status = 'DISCONNECTED';
    state.lastError = 'Dữ liệu phiên Zalo không hợp lệ. Vui lòng quét lại mã QR.';
    return getStatus();
  }
  try {
    state.status = 'CONNECTING';
    state.lastError = null;
    const zalo = new Zalo({ selfListen: true, checkUpdate: false, logging: false });
    const api = await zalo.login(creds);
    await attachApi(api);
    return getStatus();
  } catch (err) {
    state.status = 'ERROR';
    state.lastError = 'Phiên Zalo cũ đã hết hạn (' + (err?.message || 'lỗi đăng nhập') + '). Vui lòng quét lại mã QR.';
    return getStatus();
  }
}

function initAutoReconnect() {
  ensureZaloChannel();
  if (!Zalo) return;
  const row = db.prepare("SELECT access_token, status FROM chat_channels WHERE id = ?").get(CHANNEL_ID);
  if (row && row.status === 'ACTIVE' && row.access_token) {
    console.log('🔄 [Zalo Cá Nhân] Đang tự động khôi phục phiên đã lưu...');
    reconnectSaved().catch(() => {});
  }
}

function disconnect() {
  try { state.abortQR?.(); } catch (e) { /* ignore */ }
  try { state.api?.listener?.stop?.(); } catch (e) { /* ignore */ }
  state.api = null;
  state.abortQR = null;
  state.qrImage = null;
  state.scannedUser = null;
  state.account = null;
  state.lastError = null;
  state.status = 'DISCONNECTED';
  clearCredentials();
  return getStatus();
}

async function sendTextMessage(senderId, text) {
  if (customZaloSender) {
    return await customZaloSender(String(senderId || ''), String(text));
  }
  if (!state.api || state.status !== 'CONNECTED') {
    throw new Error('Zalo cá nhân chưa được kết nối. Vui lòng vào Quản Trị → Kênh Kết Nối để quét mã QR.');
  }
  const sid = String(senderId || '');
  const isGroup = sid.startsWith('grp_');
  const realThreadId = isGroup ? sid.slice(4) : sid;
  return state.api.sendMessage(String(text), realThreadId, isGroup ? ThreadType.Group : ThreadType.User);
}

function getStatus() {
  ensureZaloChannel();
  const row = db.prepare('SELECT access_token, metadata, status FROM chat_channels WHERE id = ?').get(CHANNEL_ID);
  return {
    status: state.status,
    connected: state.status === 'CONNECTED',
    hasSavedSession: !!(row && row.access_token),
    qrImage: state.qrImage,
    scannedUser: state.scannedUser,
    account: state.account,
    lastError: state.lastError
  };
}

module.exports = {
  CHANNEL_ID,
  initAutoReconnect,
  startQRLogin,
  reconnectSaved,
  disconnect,
  sendTextMessage,
  getStatus,
  handleIncomingMessage,
  upsertZaloConversation,
  setIncomingCustomerHandler,
  resetIncomingCustomerHandler,
  setZaloSender,
  resetZaloSender
};

