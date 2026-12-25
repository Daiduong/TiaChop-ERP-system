// server/telegram_bot.js - Bộ điều phối Telegram Bot thống nhất (Single getUpdates Poller & Transport Dispatcher)
const { db } = require('./db');
const { decryptSecret } = require('./crypto_vault');

// Khởi tạo offset mặc định một cách an toàn
try {
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('telegram_update_offset', '0')").run();
} catch (_) {}

const callbackHandlers = [];
const messageHandlers = [];

let customTransport = null;
let pollTimer = null;
let pollBusy = false;

function getTelegramConfig() {
  const rows = db.prepare(
    "SELECT key, value FROM settings WHERE key IN ('telegram_bot_token', 'telegram_chat_id')"
  ).all();
  const map = {};
  for (const r of rows) {
    map[r.key] = r.value;
  }
  const botToken = String(decryptSecret(map.telegram_bot_token || '') || '').trim();
  const chatId = String(map.telegram_chat_id || '').trim();
  return {
    botToken,
    chatId,
    configured: Boolean(botToken && chatId)
  };
}

function getUpdateOffset() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'telegram_update_offset'").get();
  const n = parseInt(row?.value, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function advanceUpdateOffset(nextOffset) {
  const parsed = Number(nextOffset);
  if (!Number.isInteger(parsed) || parsed <= 0) return getUpdateOffset();
  const current = getUpdateOffset();
  if (parsed > current) {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('telegram_update_offset', ?)").run(String(parsed));
    return parsed;
  }
  return current;
}

function setTelegramTransport(mockTransport) {
  customTransport = mockTransport && typeof mockTransport === 'object' ? mockTransport : null;
}

function resetTelegramTransport() {
  customTransport = null;
}

async function sendMessage(chatId, text, options = {}) {
  const cfg = getTelegramConfig();
  const targetChatId = String(chatId || cfg.chatId || '').trim();
  if (!targetChatId) return null;

  const payload = {
    chat_id: targetChatId,
    text: String(text ?? ''),
    ...options
  };

  if (customTransport && typeof customTransport.sendMessage === 'function') {
    try {
      const res = await customTransport.sendMessage(payload, cfg);
      if (!res) return null;
      if (typeof res === 'object' && 'ok' in res) {
        return res.ok ? (res.result ?? res) : null;
      }
      return res;
    } catch (_) {
      return null;
    }
  }

  if (!cfg.botToken) return null;
  try {
    const r = await fetch(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data?.ok) return null;
    return data.result || null;
  } catch (_) {
    return null;
  }
}

async function answerCallbackQuery(callbackQueryId, text = '', options = {}) {
  if (!callbackQueryId) return null;
  const cfg = getTelegramConfig();
  const payload = {
    callback_query_id: String(callbackQueryId),
    ...(text !== undefined && text !== null && text !== '' ? { text: String(text) } : {}),
    ...options
  };

  if (customTransport && typeof customTransport.answerCallbackQuery === 'function') {
    try {
      const res = await customTransport.answerCallbackQuery(payload, cfg);
      if (res === undefined) return true;
      if (res && typeof res === 'object' && 'ok' in res) {
        return res.ok ? (res.result ?? true) : null;
      }
      return res;
    } catch (_) {
      return null;
    }
  }

  if (!cfg.botToken) return null;
  try {
    const r = await fetch(`https://api.telegram.org/bot${cfg.botToken}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data?.ok) return null;
    return data.result ?? true;
  } catch (_) {
    return null;
  }
}

async function editMessageText(chatId, messageId, text, options = {}) {
  const cfg = getTelegramConfig();
  const targetChatId = String(chatId || cfg.chatId || '').trim();
  if (!targetChatId || !messageId) return null;

  const payload = {
    chat_id: targetChatId,
    message_id: messageId,
    text: String(text ?? ''),
    ...options
  };

  if (customTransport && typeof customTransport.editMessageText === 'function') {
    try {
      const res = await customTransport.editMessageText(payload, cfg);
      if (!res) return null;
      if (typeof res === 'object' && 'ok' in res) {
        return res.ok ? (res.result ?? res) : null;
      }
      return res;
    } catch (_) {
      return null;
    }
  }

  if (!cfg.botToken) return null;
  try {
    const r = await fetch(`https://api.telegram.org/bot${cfg.botToken}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data?.ok) return null;
    return data.result ?? true;
  } catch (_) {
    return null;
  }
}

function registerCallbackHandler(prefixOrPredicate, handlerFn) {
  if (typeof handlerFn !== 'function') {
    throw new TypeError('handlerFn must be a function');
  }
  if (
    typeof prefixOrPredicate !== 'string' &&
    typeof prefixOrPredicate !== 'function' &&
    !(prefixOrPredicate instanceof RegExp)
  ) {
    throw new TypeError('prefixOrPredicate must be a string prefix, RegExp, or predicate function');
  }
  const existing = callbackHandlers.find(
    h => h.matcher === prefixOrPredicate && h.handler === handlerFn
  );
  if (!existing) {
    callbackHandlers.push({ matcher: prefixOrPredicate, handler: handlerFn });
  }
  return () => {
    const idx = callbackHandlers.findIndex(
      h => h.matcher === prefixOrPredicate && h.handler === handlerFn
    );
    if (idx >= 0) callbackHandlers.splice(idx, 1);
  };
}

function registerMessageHandler(handlerFn) {
  if (typeof handlerFn !== 'function') {
    throw new TypeError('handlerFn must be a function');
  }
  if (!messageHandlers.includes(handlerFn)) {
    messageHandlers.push(handlerFn);
  }
  return () => {
    const idx = messageHandlers.indexOf(handlerFn);
    if (idx >= 0) messageHandlers.splice(idx, 1);
  };
}

function matchesCallback(matcher, callbackQuery, update) {
  const data = String(callbackQuery?.data || '');
  if (typeof matcher === 'string') return data.startsWith(matcher);
  if (matcher instanceof RegExp) return matcher.test(data);
  if (typeof matcher === 'function') return Boolean(matcher(callbackQuery, update));
  return false;
}

async function processTelegramUpdate(update) {
  if (!update || typeof update !== 'object') return { handled: false, handlers_invoked: 0 };
  let handledCount = 0;
  try {
    if (update.callback_query) {
      const cb = update.callback_query;
      for (const entry of [...callbackHandlers]) {
        if (matchesCallback(entry.matcher, cb, update)) {
          try {
            await entry.handler(cb, update);
            handledCount++;
          } catch (err) {
            console.warn('⚠️ [TelegramBot] Callback handler error:', err.message);
          }
        }
      }
    }
    if (update.message) {
      const msg = update.message;
      for (const handler of [...messageHandlers]) {
        try {
          await handler(msg, update);
          handledCount++;
        } catch (err) {
          console.warn('⚠️ [TelegramBot] Message handler error:', err.message);
        }
      }
    }
  } finally {
    if (Number.isInteger(update.update_id) && update.update_id >= 0) {
      advanceUpdateOffset(update.update_id + 1);
    }
  }
  return { handled: handledCount > 0, handlers_invoked: handledCount };
}

async function fetchUpdates(offset) {
  const cfg = getTelegramConfig();
  const params = {
    offset: offset > 0 ? offset : undefined,
    timeout: 0,
    limit: 20,
    allowed_updates: ['message', 'callback_query']
  };

  if (customTransport && typeof customTransport.getUpdates === 'function') {
    const res = await customTransport.getUpdates(params, cfg);
    if (Array.isArray(res)) return res;
    if (res && res.ok && Array.isArray(res.result)) return res.result;
    return [];
  }

  if (!cfg.botToken || !cfg.chatId) return [];
  const qs = new URLSearchParams({
    timeout: '0',
    limit: '20',
    allowed_updates: JSON.stringify(['message', 'callback_query'])
  });
  if (offset > 0) qs.set('offset', String(offset));
  const r = await fetch(`https://api.telegram.org/bot${cfg.botToken}/getUpdates?${qs.toString()}`);
  const data = await r.json().catch(() => null);
  if (!r.ok || !data?.ok || !Array.isArray(data.result)) return [];
  return data.result;
}

async function pollOnce() {
  if (pollBusy) return { skipped: true, processed: 0 };
  const cfg = getTelegramConfig();
  const hasMockGetUpdates = Boolean(customTransport && typeof customTransport.getUpdates === 'function');
  if (!hasMockGetUpdates && !cfg.configured) {
    return { skipped: true, processed: 0 };
  }
  pollBusy = true;
  try {
    const offset = getUpdateOffset();
    const updates = await fetchUpdates(offset);
    if (!updates.length) return { skipped: false, processed: 0 };
    const sorted = [...updates].sort((a, b) => (a.update_id || 0) - (b.update_id || 0));
    let processed = 0;
    for (const upd of sorted) {
      await processTelegramUpdate(upd);
      processed++;
    }
    return { skipped: false, processed };
  } catch (err) {
    console.warn('⚠️ [TelegramBot] pollOnce error:', err.message);
    return { skipped: false, processed: 0, error: err.message };
  } finally {
    pollBusy = false;
  }
}

function startPolling(intervalMs = 5000) {
  if (pollTimer) return pollTimer;
  const ms = Math.max(250, Number(intervalMs) || 5000);
  pollTimer = setInterval(() => {
    pollOnce().catch(() => {});
  }, ms);
  if (pollTimer.unref) pollTimer.unref();
  return pollTimer;
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

module.exports = {
  getTelegramConfig,
  getUpdateOffset,
  sendMessage,
  answerCallbackQuery,
  editMessageText,
  registerCallbackHandler,
  registerMessageHandler,
  processTelegramUpdate,
  setTelegramTransport,
  resetTelegramTransport,
  startPolling,
  stopPolling,
  pollOnce
};
