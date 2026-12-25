// server/cskh_ai_intake.js - Bộ điều phối AI Auto-Intake, Chống Tự Báo Giá & Báo Giá Admin Đa Kênh
const crypto = require('crypto');
const { db } = require('./db');
const { analyzeConversationWithGemini } = require('./ai_assistant');
const telegramBot = require('./telegram_bot');

const ZALO_E2EE_RE = /^🔒\s*\[Tin nhắn Zalo đang bật Mã hóa đầu cuối/i;

// =============================================================================
// 1. KHỞI TẠO SCHEMA & SETTINGS (IDEMPOTENT, KHÔNG CIRCULAR REQUIRE)
// =============================================================================
function initIntakeSchema() {
  db.exec(`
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

  try { db.exec('ALTER TABLE chat_messages ADD COLUMN mid TEXT'); } catch (_) {}
  try { db.exec("ALTER TABLE chat_conversations ADD COLUMN ai_intake_state TEXT DEFAULT 'IDLE'"); } catch (_) {}
  try { db.exec('ALTER TABLE chat_conversations ADD COLUMN ai_paused INTEGER DEFAULT 0'); } catch (_) {}
  try { db.exec('ALTER TABLE chat_messages ADD COLUMN is_auto_reply INTEGER DEFAULT 0'); } catch (_) {}

  db.exec(`
    CREATE TABLE IF NOT EXISTS cskh_quote_requests (
      id TEXT PRIMARY KEY,
      quote_code TEXT UNIQUE NOT NULL,
      conversation_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      channel_id TEXT,
      sender_id TEXT NOT NULL,
      sender_name TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING_PRICE',
      product_name TEXT,
      specs_summary TEXT,
      extracted_json TEXT,
      missing_info_json TEXT,
      telegram_message_id INTEGER,
      telegram_prompt_message_id INTEGER,
      telegram_chat_id TEXT,
      admin_price REAL,
      admin_note TEXT,
      final_customer_message TEXT,
      outbound_message_id TEXT,
      quoted_via TEXT,
      quoted_by TEXT,
      send_error TEXT,
      quoted_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id) ON DELETE CASCADE
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_cskh_qr_code ON cskh_quote_requests(quote_code);
    CREATE INDEX IF NOT EXISTS idx_cskh_qr_conv_status ON cskh_quote_requests(conversation_id, status);
    CREATE INDEX IF NOT EXISTS idx_cskh_qr_tg_msg ON cskh_quote_requests(telegram_message_id);
  `);

  const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  insSetting.run('cskh_ai_messenger_enabled', '0');
  insSetting.run('cskh_ai_zalo_enabled', '0');
  insSetting.run('cskh_ai_debounce_ms', '1500');
  insSetting.run('cskh_ai_quote_seq', '1000');
}
initIntakeSchema();

function generateId(prefix = 'qr') {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

function nextQuoteCode() {
  return db.transaction(() => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'cskh_ai_quote_seq'").get();
    const current = parseInt(row?.value, 10);
    const next = (Number.isFinite(current) && current >= 1000 ? current : 1000) + 1;
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('cskh_ai_quote_seq', ?)").run(String(next));
    return `BGQ_${next}`;
  })();
}

// =============================================================================
// 2. CẤU HÌNH KÊNH & DI CHANNEL SENDER
// =============================================================================
let channelSenderFn = null;
let debounceOverrideMs = null;

function setChannelSender(fn) {
  channelSenderFn = typeof fn === 'function' ? fn : null;
}

function resetChannelSender() {
  channelSenderFn = null;
}

function setDebounceMs(ms) {
  if (ms === null || ms === undefined) {
    debounceOverrideMs = null;
    return;
  }
  const n = Number(ms);
  debounceOverrideMs = Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

function resetDebounceMs() {
  debounceOverrideMs = null;
}

function getSettingValue(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row && row.value !== null && row.value !== undefined ? String(row.value) : fallback;
}

function isChannelEnabled(platform) {
  const p = String(platform || '').toUpperCase();
  if (p === 'FACEBOOK') return getSettingValue('cskh_ai_messenger_enabled', '0') === '1';
  if (p === 'ZALO') return getSettingValue('cskh_ai_zalo_enabled', '0') === '1';
  return false;
}

function getIntakeConfig() {
  const tgCfg = telegramBot.getTelegramConfig();
  const dbDebounce = parseInt(getSettingValue('cskh_ai_debounce_ms', '1500'), 10);
  return {
    cskh_ai_messenger_enabled: getSettingValue('cskh_ai_messenger_enabled', '0') === '1',
    cskh_ai_zalo_enabled: getSettingValue('cskh_ai_zalo_enabled', '0') === '1',
    cskh_ai_debounce_ms: Number.isFinite(dbDebounce) && dbDebounce >= 0 ? dbDebounce : 1500,
    telegram_configured: Boolean(tgCfg.configured)
  };
}

function getEffectiveDebounceMs() {
  if (debounceOverrideMs !== null) return debounceOverrideMs;
  const dbDebounce = parseInt(getSettingValue('cskh_ai_debounce_ms', '1500'), 10);
  return Number.isFinite(dbDebounce) && dbDebounce >= 0 ? dbDebounce : 1500;
}

function toToggleValue(v) {
  if (v === true || v === 1 || v === '1' || v === 'true') return '1';
  return '0';
}

function setIntakeConfig(patch = {}) {
  const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.transaction(() => {
    if (patch.cskh_ai_messenger_enabled !== undefined) {
      up.run('cskh_ai_messenger_enabled', toToggleValue(patch.cskh_ai_messenger_enabled));
    }
    if (patch.cskh_ai_zalo_enabled !== undefined) {
      up.run('cskh_ai_zalo_enabled', toToggleValue(patch.cskh_ai_zalo_enabled));
    }
    if (patch.cskh_ai_debounce_ms !== undefined) {
      const n = Math.round(Number(patch.cskh_ai_debounce_ms));
      if (!Number.isFinite(n) || n < 0 || n > 60000) {
        throw new Error('cskh_ai_debounce_ms phải nằm trong khoảng 0 - 60000 ms');
      }
      up.run('cskh_ai_debounce_ms', String(n));
    }
  })();
  return getIntakeConfig();
}

function setConversationAiPaused(conversationId, paused) {
  const conv = db.prepare('SELECT id FROM chat_conversations WHERE id = ?').get(String(conversationId || ''));
  if (!conv) return { ok: false, statusCode: 404, error: 'Không tìm thấy cuộc hội thoại' };
  const val = paused ? 1 : 0;
  db.prepare('UPDATE chat_conversations SET ai_paused = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(val, conv.id);
  return { ok: true, conversation_id: conv.id, ai_paused: val };
}

async function sendOutboundCustomerMessage({ platform, channelId, conversationId, senderId, text }) {
  if (channelSenderFn) {
    try {
      const r = await channelSenderFn({ platform, channelId, conversationId, senderId, text });
      if (!r || typeof r !== 'object') {
        return { ok: Boolean(r), messageId: null, warning: null, error: r ? null : 'Gửi tin nhắn thất bại' };
      }
      return {
        ok: r.ok !== undefined ? Boolean(r.ok) : !r.error,
        messageId: r.messageId || r.message_id || null,
        warning: r.warning || null,
        error: r.error || null
      };
    } catch (err) {
      return { ok: false, messageId: null, warning: null, error: err.message };
    }
  }

  if (String(senderId || '').startsWith('sim_')) {
    return { ok: true, messageId: null, warning: null, error: null };
  }

  if (platform === 'ZALO') {
    try {
      const zaloPersonal = require('./zalo-personal');
      const r = await zaloPersonal.sendTextMessage(senderId, text);
      return { ok: true, messageId: r?.msgId ? String(r.msgId) : null, warning: null, error: null };
    } catch (err) {
      return { ok: false, messageId: null, warning: null, error: err.message || 'Gửi Zalo thất bại' };
    }
  }

  if (platform === 'FACEBOOK') {
    try {
      const cskh = require('./cskh');
      if (typeof cskh.sendFacebookTextMessage === 'function') {
        const r = await cskh.sendFacebookTextMessage(channelId, senderId, text);
        return {
          ok: Boolean(r?.ok),
          messageId: r?.messageId || r?.message_id || null,
          warning: r?.warning || null,
          error: r?.error || null
        };
      }
      return { ok: false, messageId: null, warning: null, error: 'Chưa hỗ trợ sendFacebookTextMessage' };
    } catch (err) {
      return { ok: false, messageId: null, warning: null, error: err.message || 'Gửi Messenger thất bại' };
    }
  }

  return { ok: false, messageId: null, warning: null, error: `Kênh không hợp lệ: ${platform}` };
}

// =============================================================================
// 3. BỘ LỌC CHỐNG TỰ BÁO GIÁ (STRICT ANTI-SELF-QUOTING GUARD)
// =============================================================================
const PRINT_OR_DIM_LOOKAHEAD = '(?:(?:tờ|con|cái|hộp|cuốn|tấm|bộ|chiếc|mẫu|tem|nhãn|sticker|namecard|danh\\s*thiếp|card|túi|bao|thẻ|vé|phiếu|bản|lượt|ngày|giờ|cm|mm|m|trang|mặt|gsm)(?![\\p{L}\\d])|[x×*]\\s*\\d)';
const RE_CURRENCY_SUFFIX = /\d[\d.,]*\s*(?:đ|đồng|vnd|vnđ|k(?:\d+)?|ngàn|nghìn|triệu|tr(?:\d+)?|củ)(?![\p{L}\d])/iu;
const RE_PRICE_KEYWORD_NUM = new RegExp(`(?<!\\p{L})(?:giá|báo\\s*giá|đơn\\s*giá|thành\\s*tiền|tổng\\s*tiền|tổng\\s*cộng|tổng\\s*thanh\\s*toán|tạm\\s*tính|ước\\s*tính|chi\\s*phí|chỉ\\s*từ|chỉ\\s*còn)(?!\\p{L})[^\\n.!?]{0,25}?(?<![\\p{L}\\d])\\d[\\d.,]*(?![\\d.,])(?!\\s*${PRINT_OR_DIM_LOOKAHEAD})`, 'iu');
const RE_HET_PRICE_NUM = new RegExp(`(?<!\\p{L})hết(?!\\p{L})[^\\n.!?]{0,15}?(?<![\\p{L}\\d])\\d{4,}[\\d.,]*(?![\\d.,])(?!\\s*${PRINT_OR_DIM_LOOKAHEAD})`, 'iu');
const RE_APPROX_PRICE_NUM = new RegExp(`(?<!\\p{L})(?:khoảng|tầm|dao\\s*động)(?!\\p{L})\\s*[:\\-]?\\s*(?<![\\p{L}\\d])\\d[\\d.,]*(?![\\d.,])(?!\\s*${PRINT_OR_DIM_LOOKAHEAD})`, 'iu');
const RE_THOUSANDS_PRICE_NUM = new RegExp(`(?<!\\d)\\d{1,3}(?:[.,]\\d{3})+(?![\\d.,])(?!\\s*${PRINT_OR_DIM_LOOKAHEAD})(?![\\p{L}\\d])`, 'iu');
const RE_SLASH_UNIT_PRICE = /\d[\d.,]*\s*\/\s*(?:tờ|con|cái|hộp|cuốn|m2|m²|tấm|bộ|chiếc|tem|cây)(?![\p{L}\d])/iu;
const RE_INTERNAL_COST_TERMS = /(?:total_cost|unit_cost|giá\s*vốn|lợi\s*nhuận|margin|ncc_|suggestedSellingPrice|appliedMarginPct|báo\s*giá\s*(?:chi\s*tiết\s*)?theo\s*hệ\s*thống)/iu;

function containsPriceOrEstimate(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (RE_CURRENCY_SUFFIX.test(s)) return true;
  if (RE_PRICE_KEYWORD_NUM.test(s)) return true;
  if (RE_HET_PRICE_NUM.test(s)) return true;
  if (RE_APPROX_PRICE_NUM.test(s)) return true;
  if (RE_THOUSANDS_PRICE_NUM.test(s)) return true;
  if (RE_SLASH_UNIT_PRICE.test(s)) return true;
  if (RE_INTERNAL_COST_TERMS.test(s)) return true;
  return false;
}

function validateAndSanitizeNoPriceText(candidateText, context = {}) {
  const {
    isFirstReply = false,
    detected = false,
    missingInfo = [],
    productName = '',
    specsSummary = '',
    mode = null
  } = context || {};

  const effectiveMode = mode || (detected
    ? ((Array.isArray(missingInfo) && missingInfo.length > 0) ? 'MISSING_INFO' : 'COMPLETE')
    : 'GREETING');

  const raw = String(candidateText || '').trim();
  if (raw && !containsPriceOrEstimate(raw)) {
    return raw;
  }

  let safeText = '';
  if (effectiveMode === 'COMPLETE') {
    const safeProd = (productName && !containsPriceOrEstimate(productName))
      ? String(productName).trim()
      : 'ấn phẩm in ấn';
    const safeSpecs = (specsSummary && !containsPriceOrEstimate(specsSummary))
      ? String(specsSummary).trim()
      : '';
    const detail = safeSpecs ? ` (${safeSpecs})` : '';
    safeText = `Dạ em đã ghi nhận đầy đủ thông tin ${safeProd}${detail}. Em xin phép chuyển ngay sang bộ phận Admin/Kinh doanh kiểm tra để gửi báo giá chính xác nhất cho anh/chị trong ít phút ạ!`;
    if (containsPriceOrEstimate(safeText)) {
      safeText = 'Dạ em đã ghi nhận đầy đủ thông tin đặt in và chuyển ngay cho Admin kiểm tra để gửi báo giá chính xác cho anh/chị trong ít phút ạ!';
    }
  } else if (effectiveMode === 'MISSING_INFO') {
    const cleanMissing = (Array.isArray(missingInfo) ? missingInfo : [])
      .map(s => String(s || '').trim())
      .filter(s => s && !containsPriceOrEstimate(s));
    const askList = cleanMissing.length > 0 ? cleanMissing.join(', ') : 'kích thước, số lượng, chất liệu in';
    const prefix = isFirstReply ? 'Dạ In Tia Chớp xin chào anh/chị ạ! ' : 'Dạ ';
    safeText = `${prefix}Để bên em kiểm tra và báo giá chính xác, anh/chị vui lòng cho em xin thêm thông tin: ${askList} nhé ạ.`;
    if (containsPriceOrEstimate(safeText)) {
      safeText = 'Dạ anh/chị vui lòng cung cấp thêm kích thước, số lượng và quy cách in để em chuyển bộ phận báo giá hỗ trợ mình nhé ạ!';
    }
  } else {
    safeText = isFirstReply
      ? 'Dạ In Tia Chớp xin chào anh/chị ạ! Anh/chị đang cần in ấn phẩm gì (kích thước, số lượng, chất liệu) để em ghi nhận và chuyển bộ phận báo giá hỗ trợ mình ngay nhé ạ?'
      : 'Dạ anh/chị vui lòng cho em biết thêm loại ấn phẩm, kích thước, số lượng và chất liệu mình cần in để em chuyển bộ phận báo giá hỗ trợ ngay ạ!';
  }

  // Final fail-safe assertion
  if (containsPriceOrEstimate(safeText)) {
    return 'Dạ em đã ghi nhận yêu cầu và chuyển bộ phận báo giá kiểm tra phản hồi anh/chị trong ít phút ạ!';
  }
  return safeText;
}

// =============================================================================
// 4. FALLBACK ANALYZER ĐA LƯỢT KHÔNG TỰ BỊA SỐ LƯỢNG / KHÔNG TỰ BÁO GIÁ
// =============================================================================
const L = '\\p{L}';
const wordRe = alts => new RegExp(`(?<!${L})(?:${alts})(?!${L})`, 'iu');
const RE_PRINT_INTENT = wordRe('in|in ấn|in an|báo giá|bao gia|đặt in|dat in|decal|sticker|tem|nhãn|namecard|card|danh thiếp|catalogue|catalog|tờ rơi|flyer|brochure|folder|bìa hồ sơ|bao thư|phong bì|voucher|tag|lì xì|standee|hiflex|pp|bạt|poster|túi giấy|hộp giấy|menu|lịch|tài liệu');
const RE_STICKER = wordRe('decal|sticker|tem|nhãn');
const RE_CARD = wordRe('namecard|danh thiếp|card visit');
const RE_FLYER = wordRe('tờ rơi|flyer|brochure');
const RE_CATALOG = wordRe('catalogue|catalog|cuốn|sách|tài liệu');
const RE_FOLDER = wordRe('folder|bìa hồ sơ|kẹp file');
const RE_ENVELOPE = wordRe('bao thư|phong bì');
const RE_BANNER = wordRe('hiflex|standee|pp|bạt|poster|băng rôn');

function noQuoteFallbackAnalyzer(messages = []) {
  const customerRows = (Array.isArray(messages) ? messages : [])
    .filter(m => m && m.sender_type === 'CUSTOMER');

  const combinedText = customerRows
    .map(m => String(m.message_text || '').trim())
    .filter(t => t && !ZALO_E2EE_RE.test(t))
    .join('\n');

  if (!combinedText || !RE_PRINT_INTENT.test(combinedText)) {
    return {
      detected: false,
      product_name: '',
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
      reply_draft: 'Dạ In Tia Chớp xin chào anh/chị ạ! Anh/chị đang cần tư vấn in ấn phẩm nào (kích thước, số lượng, chất liệu) để em ghi nhận và hỗ trợ mình ngay nhé ạ?',
      items: []
    };
  }

  // Tách SĐT để không nhầm thành số lượng
  let phone = '';
  let cleanText = combinedText;
  const phoneMatch = combinedText.match(/(?<!\d)(?:\+?84|0)([35789]\d{8})(?!\d)/);
  if (phoneMatch) {
    phone = '0' + phoneMatch[1];
    cleanText = combinedText.replace(phoneMatch[0], ' ');
  }

  // Nhận diện sản phẩm (ưu tiên thông tin mới nhất nếu khách đổi loại, nhưng scan tổng hợp)
  let productName = '';
  let unit = 'cái';
  let printGroup = 'DIGITAL';
  let hasStandardSize = false;
  let widthMm = 0;
  let heightMm = 0;
  let paperCode = '';
  let dieCut = false;

  if (RE_STICKER.test(cleanText)) {
    productName = 'Sticker / Tem Decal';
    unit = 'con';
    paperCode = /nhựa\s*trong/i.test(cleanText) ? 'DECAL_TRONG'
      : (/nhựa|sữa|chống\s*nước/i.test(cleanText) ? 'DECAL_SUA' : 'DECAL_GIAY');
    dieCut = /bế|demi|cắt/i.test(cleanText);
  } else if (RE_CARD.test(cleanText)) {
    productName = 'Namecard / Danh thiếp';
    unit = 'hộp';
    paperCode = 'C300';
    widthMm = 90;
    heightMm = 54;
    hasStandardSize = true;
  } else if (RE_FOLDER.test(cleanText)) {
    productName = 'Folder / Bìa hồ sơ';
    unit = 'cái';
    paperCode = 'C300';
    widthMm = 220;
    heightMm = 310;
    hasStandardSize = true;
  } else if (RE_FLYER.test(cleanText)) {
    productName = 'Tờ rơi / Flyer';
    unit = 'tờ';
    paperCode = /c100|c150|c200|c250|c300/i.test(cleanText)
      ? cleanText.match(/\b(c100|c150|c200|c250|c300)\b/i)[1].toUpperCase()
      : 'C150';
  } else if (RE_CATALOG.test(cleanText)) {
    productName = 'Catalogue / Tài liệu';
    unit = 'cuốn';
  } else if (RE_ENVELOPE.test(cleanText)) {
    productName = 'Bao thư / Phong bì';
    unit = 'cái';
  } else if (RE_BANNER.test(cleanText)) {
    productName = 'In Khổ Lớn (PP / Hiflex / Standee)';
    unit = 'tấm';
    printGroup = 'LARGE_FORMAT';
  }

  // Bóc kích thước (VD: 5x5cm, 90x54mm, A4, A5...)
  const sizeMatch = cleanText.match(/(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(cm|mm|m)?/i);
  if (sizeMatch) {
    const u = (sizeMatch[3] || 'cm').toLowerCase();
    const factor = u === 'mm' ? 1 : (u === 'm' ? 1000 : 10);
    widthMm = Math.round(parseFloat(sizeMatch[1].replace(',', '.')) * factor);
    heightMm = Math.round(parseFloat(sizeMatch[2].replace(',', '.')) * factor);
    cleanText = cleanText.replace(sizeMatch[0], ' ');
  } else if (/\ba3\b/i.test(cleanText)) {
    widthMm = 297; heightMm = 420; hasStandardSize = true;
  } else if (/\ba4\b/i.test(cleanText)) {
    widthMm = 210; heightMm = 297; hasStandardSize = true;
  } else if (/\ba5\b/i.test(cleanText)) {
    widthMm = 148; heightMm = 210; hasStandardSize = true;
  } else if (/\ba6\b/i.test(cleanText)) {
    widthMm = 105; heightMm = 148; hasStandardSize = true;
  }

  // Bóc số lượng thực tế (KHÔNG tự bịa 1000 hay 5)
  let quantity = 0;
  const qtyUnitRe = /(?<!\p{L})(\d[\d.,]*)\s*(con|cái|tờ|hộp|bộ|cuốn|tấm|chiếc|mẫu|tem|cây)(?!\p{L})/giu;
  const qtyKeywordRe = /(?<!\p{L})(?:sl|số\s*lượng)\s*[:=]?\s*(\d[\d.,]*)(?!\p{L})/giu;
  const matchesUnit = [...cleanText.matchAll(qtyUnitRe)];
  const matchesKw = [...cleanText.matchAll(qtyKeywordRe)];
  const lastMatch = matchesUnit.length ? matchesUnit[matchesUnit.length - 1]
    : (matchesKw.length ? matchesKw[matchesKw.length - 1] : null);
  if (lastMatch) {
    const n = parseInt(String(lastMatch[1]).replace(/[.,]/g, ''), 10);
    if (Number.isFinite(n) && n > 0 && n <= 10000000) {
      quantity = n;
      if (lastMatch[2]) unit = lastMatch[2].toLowerCase();
    }
  }

  const sides = /1\s*mặt/i.test(combinedText) ? 1 : 2;
  const lamination = /cán\s*mờ|màng\s*mờ/i.test(combinedText)
    ? 'MATTE_2S'
    : (/cán\s*bóng|màng\s*bóng/i.test(combinedText) ? 'GLOSS_2S' : 'NONE');
  const isRush = /gấp|lấy\s*ngay|trong\s*ngày|24h/i.test(combinedText);

  const missingInfo = [];
  if (!productName) missingInfo.push('Loại ấn phẩm cần in');
  if (!hasStandardSize && (widthMm <= 0 || heightMm <= 0)) missingInfo.push('Kích thước');
  if (quantity <= 0) missingInfo.push('Số lượng');

  const specParts = [];
  if (widthMm > 0 && heightMm > 0) specParts.push(`Kích thước ${widthMm}x${heightMm}mm`);
  if (quantity > 0) specParts.push(`SL ${quantity.toLocaleString('vi-VN')} ${unit}`);
  if (paperCode) specParts.push(`Giấy/Chất liệu ${paperCode}`);
  if (dieCut) specParts.push('Bế demi');
  const specs = specParts.join(', ');

  const finalProduct = productName || 'Ấn phẩm in ấn';
  const replyDraft = missingInfo.length > 0
    ? `Dạ để bên em kiểm tra và báo giá chính xác, anh/chị vui lòng cho em xin thêm thông tin: ${missingInfo.join(', ')} nhé ạ.`
    : `Dạ em đã ghi nhận đầy đủ thông tin ${finalProduct}${specs ? ` (${specs})` : ''}. Em chuyển ngay cho Admin kiểm tra để gửi báo giá chính xác cho anh/chị trong ít phút ạ!`;

  return {
    detected: true,
    product_name: finalProduct,
    print_group: printGroup,
    width_mm: widthMm,
    height_mm: heightMm,
    quantity,
    unit,
    paper_code: paperCode,
    sides,
    lamination,
    die_cut: dieCut,
    is_rush: isRush,
    specs,
    customer_phone: phone,
    customer_address: '',
    missing_info: missingInfo,
    reply_draft: replyDraft,
    items: [{
      product_name: finalProduct,
      width_mm: widthMm,
      height_mm: heightMm,
      quantity,
      unit,
      paper_code: paperCode,
      sides,
      lamination,
      die_cut: dieCut,
      is_rush: isRush,
      specs
    }]
  };
}

// =============================================================================
// 5. CHUẨN HÓA SPEC, PARSE GIÁ ADMIN & ĐỊNH DẠNG VND
// =============================================================================
function formatVndPrice(amount) {
  const n = Math.round(Number(amount) || 0);
  return `${new Intl.NumberFormat('vi-VN').format(n)} đ`;
}

function parseNumericToken(numStr, hasMultiplier) {
  const s = String(numStr || '').trim();
  if (!s || /^-/.test(s)) return null;
  const clean = s.replace(/^\+/, '');
  if (!/^\d[\d.,]*$/.test(clean)) return null;

  if (hasMultiplier) {
    // Với đơn vị k / tr: 1.5tr -> 1.5; 1,5tr -> 1.5; 1.500k -> 1500
    if (/^\d{1,3}(?:\.\d{3})+$/.test(clean) && !/,/.test(clean) && hasMultiplier === 'k') {
      return Number(clean.replace(/\./g, ''));
    }
    if (/^\d{1,3}(?:,\d{3})+$/.test(clean) && !/\./.test(clean) && hasMultiplier === 'k') {
      return Number(clean.replace(/,/g, ''));
    }
    const normalized = clean.replace(/,/g, '.');
    if ((normalized.match(/\./g) || []).length > 1) return null;
    const val = Number(normalized);
    return Number.isFinite(val) ? val : null;
  }

  // Không có multiplier (số tiền VND trực tiếp): 550000, 550.000, 550,000
  if (/^\d{1,3}(?:\.\d{3})+$/.test(clean)) {
    return Number(clean.replace(/\./g, ''));
  }
  if (/^\d{1,3}(?:,\d{3})+$/.test(clean)) {
    return Number(clean.replace(/,/g, ''));
  }
  if (/[.,]/.test(clean)) {
    // Tránh hiểu nhầm dấu thập phân lẻ khi không phải format hàng nghìn, trừ dạng hợp lệ đơn giản
    const normalized = clean.replace(/,/g, '.');
    if ((normalized.match(/\./g) || []).length > 1) return null;
    const val = Number(normalized);
    return Number.isFinite(val) ? val : null;
  }
  const val = Number(clean);
  return Number.isFinite(val) ? val : null;
}

function parseAdminPriceAndNote(rawInput) {
  if (typeof rawInput === 'number') {
    if (!Number.isFinite(rawInput) || rawInput <= 0) return { price: null, note: '' };
    return { price: Math.round(rawInput), note: '' };
  }
  const str = String(rawInput ?? '').trim();
  if (!str) return { price: null, note: '' };

  let pricePart = str;
  let pipeNote = '';
  const pipeIdx = str.indexOf('|');
  if (pipeIdx >= 0) {
    pricePart = str.slice(0, pipeIdx).trim();
    pipeNote = str.slice(pipeIdx + 1).trim();
  }

  const m = pricePart.match(/^([+-]?\d[\d.,]*)\s*(k|ngàn|nghìn|tr|triệu|củ|đ|đồng|vnd|vnđ)?(?=$|\s|[|,;])/iu);
  if (!m) return { price: null, note: '' };

  const numToken = m[1];
  const unitToken = (m[2] || '').toLowerCase();
  const tailNote = pricePart.slice(m[0].length).trim();

  // Nếu còn phần dư ngay sau số mà có "|" đã tách trước, đảm bảo không chấp nhận ký tự dính lỗi
  let multType = null;
  let multiplier = 1;
  if (unitToken === 'k' || unitToken === 'ngàn' || unitToken === 'nghìn') {
    multType = 'k';
    multiplier = 1000;
  } else if (unitToken === 'tr' || unitToken === 'triệu' || unitToken === 'củ') {
    multType = 'tr';
    multiplier = 1000000;
  }

  const base = parseNumericToken(numToken, multType);
  if (base === null || !Number.isFinite(base) || base <= 0) {
    return { price: null, note: '' };
  }

  const finalPrice = Math.round(base * multiplier);
  if (!Number.isFinite(finalPrice) || finalPrice <= 0) {
    return { price: null, note: '' };
  }

  const note = [tailNote, pipeNote].filter(Boolean).join(' ').trim();
  return { price: finalPrice, note };
}

function parseAdminPrice(rawInput) {
  return parseAdminPriceAndNote(rawInput).price;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildSpecsSummary(data) {
  if (!data || typeof data !== 'object') return '';
  const items = Array.isArray(data.items) && data.items.length > 0 ? data.items : null;
  if (items && items.length > 1) {
    return items.map((it, idx) => {
      const qtyTxt = Number(it.quantity) > 0 ? `${Number(it.quantity).toLocaleString('vi-VN')} ${it.unit || 'cái'}` : '';
      const dimTxt = (Number(it.width_mm) > 0 && Number(it.height_mm) > 0) ? `${it.width_mm}x${it.height_mm}mm` : '';
      const parts = [dimTxt, qtyTxt, it.specs].filter(Boolean).join(' - ');
      return `${idx + 1}. ${it.product_name || 'Ấn phẩm'}${parts ? ` (${parts})` : ''}`;
    }).join('; ');
  }

  const one = items ? items[0] : data;
  const parts = [];
  const w = Number(one.width_mm || data.width_mm) || 0;
  const h = Number(one.height_mm || data.height_mm) || 0;
  const qty = Number(one.quantity || data.quantity) || 0;
  const unit = one.unit || data.unit || 'cái';
  const paper = one.paper_code || data.paper_code || '';
  const specs = one.specs || data.specs || '';
  if (w > 0 && h > 0) parts.push(`${w}x${h}mm`);
  if (qty > 0) parts.push(`SL ${qty.toLocaleString('vi-VN')} ${unit}`);
  if (paper) parts.push(`Giấy ${paper}`);
  if (specs && !parts.some(p => specs.includes(p))) parts.push(specs);
  return parts.join(' • ');
}

function isSimpleAckMessage(text) {
  const s = String(text || '').trim().toLowerCase();
  if (!s) return true;
  if (RE_PRINT_INTENT.test(s)) return false;
  if (/\d+\s*[x×*]\s*\d+/i.test(s)) return false;
  if (/\d+\s*(con|cái|tờ|hộp|bộ|cuốn|tấm)/i.test(s)) return false;
  return /^(?:ok|oke|okay|vâng|dạ|uh|ừ|cảm ơn|cam on|thanks|thank you|tks|chốt|đồng ý|duyệt|được rồi|rồi ạ|tốt quá|tuyệt|đã nhận|chuyển khoản|ck rồi|👍|🙏|❤️|👌)[\s!.,?]*$/i.test(s)
    || /(?:cảm ơn|thanks|ok chốt|chốt đơn|đồng ý giá|giá ok)/i.test(s);
}

function hasMaterialSpecChange(existingReq, newData, newSpecsSummary) {
  if (!existingReq || !newData || !newData.detected) return false;
  const oldProd = String(existingReq.product_name || '').trim().toLowerCase();
  const newProd = String(newData.product_name || '').trim().toLowerCase();
  const oldSpecs = String(existingReq.specs_summary || '').trim().toLowerCase();
  const newSpecs = String(newSpecsSummary || '').trim().toLowerCase();

  let oldQty = 0;
  try {
    const parsedOld = JSON.parse(existingReq.extracted_json || '{}');
    oldQty = Number(parsedOld.quantity) || 0;
  } catch (_) {}
  const newQty = Number(newData.quantity) || 0;

  if (newProd && oldProd && newProd !== oldProd) return true;
  if (newQty > 0 && oldQty > 0 && newQty !== oldQty) return true;
  if (newSpecs && oldSpecs && newSpecs !== oldSpecs) return true;
  return false;
}

// =============================================================================
// 6. GỬI THÔNG BÁO TELEGRAM ADMIN & QUẢN LÝ YÊU CẦU BÁO GIÁ
// =============================================================================
function buildTelegramQuoteCard(quoteReq, isUpdate = false) {
  const channelLabel = quoteReq.platform === 'ZALO' ? '💬 Zalo Cá Nhân' : '🔵 Facebook Messenger';
  const title = isUpdate
    ? `🔄 <b>CẬP NHẬT YÊU CẦU BÁO GIÁ #${escapeHtml(quoteReq.quote_code)}</b>`
    : `📩 <b>YÊU CẦU BÁO GIÁ MỚI #${escapeHtml(quoteReq.quote_code)}</b>`;

  const lines = [
    title,
    `• Kênh: ${channelLabel}`,
    `• Khách hàng: <b>${escapeHtml(quoteReq.sender_name || quoteReq.sender_id)}</b>`,
    `• Sản phẩm: <b>${escapeHtml(quoteReq.product_name || 'Ấn phẩm in ấn')}</b>`
  ];
  if (quoteReq.specs_summary) {
    lines.push(`• Quy cách: ${escapeHtml(quoteReq.specs_summary)}`);
  }
  lines.push('');
  lines.push(`👉 Reply trực tiếp tin nhắn này bằng giá tiền (VD: <code>550000</code> hoặc <code>550k | Giao 2 ngày</code>)`);
  lines.push(`👉 Hoặc gõ lệnh: <code>/baogia ${escapeHtml(quoteReq.quote_code)} 550000</code>`);
  return lines.join('\n');
}

async function notifyAdminTelegram(quoteReq, isUpdate = false) {
  const tgCfg = telegramBot.getTelegramConfig();
  if (!tgCfg.configured) return null;

  const text = buildTelegramQuoteCard(quoteReq, isUpdate);
  const res = await telegramBot.sendMessage(tgCfg.chatId, text, {
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [[
        { text: `💰 Nhập Giá (#${quoteReq.quote_code})`, callback_data: `cq_prompt:${quoteReq.id}` },
        { text: '❌ Hủy', callback_data: `cq_cancel:${quoteReq.id}` }
      ]]
    }
  });

  if (res && res.message_id) {
    db.prepare(`
      UPDATE cskh_quote_requests
      SET telegram_message_id = ?, telegram_chat_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(res.message_id, String(tgCfg.chatId), quoteReq.id);
  }
  return res;
}

function hydrateQuoteRow(row) {
  if (!row) return null;
  let extracted = null;
  let missing_info = [];
  try { extracted = row.extracted_json ? JSON.parse(row.extracted_json) : null; } catch (_) {}
  try { missing_info = row.missing_info_json ? JSON.parse(row.missing_info_json) : []; } catch (_) {}
  return {
    ...row,
    extracted,
    missing_info: Array.isArray(missing_info) ? missing_info : []
  };
}

function findQuoteRequest(idOrCode) {
  const key = String(idOrCode || '').trim();
  if (!key) return null;
  return db.prepare(`
    SELECT * FROM cskh_quote_requests
    WHERE id = ? OR UPPER(quote_code) = UPPER(?)
    LIMIT 1
  `).get(key, key) || null;
}

function listQuoteRequests(filters = {}) {
  const { status, conversation_id, platform, limit = 100 } = filters || {};
  let sql = 'SELECT * FROM cskh_quote_requests WHERE 1=1';
  const params = [];
  if (status && status !== 'ALL') {
    sql += ' AND status = ?';
    params.push(String(status));
  }
  if (conversation_id) {
    sql += ' AND conversation_id = ?';
    params.push(String(conversation_id));
  }
  if (platform && platform !== 'ALL') {
    sql += ' AND platform = ?';
    params.push(String(platform).toUpperCase());
  }
  const lim = Math.min(500, Math.max(1, parseInt(limit, 10) || 100));
  sql += ` ORDER BY created_at DESC, rowid DESC LIMIT ${lim}`;
  return db.prepare(sql).all(...params).map(hydrateQuoteRow);
}

const inFlightQuoteIds = new Set();

async function submitAdminQuote(quoteIdOrCode, options = {}) {
  const {
    adminPrice,
    adminNote = '',
    customMessage = '',
    quotedVia = 'ERP_UI',
    quotedBy = 'Admin'
  } = options || {};

  const quoteReq = findQuoteRequest(quoteIdOrCode);
  if (!quoteReq) {
    return { ok: false, statusCode: 404, error: 'Không tìm thấy yêu cầu báo giá' };
  }

  if (quoteReq.status === 'QUOTED') {
    return {
      ok: false,
      statusCode: 409,
      already_quoted: true,
      quote_request: hydrateQuoteRow(quoteReq),
      error: `Yêu cầu #${quoteReq.quote_code} đã được báo giá (${formatVndPrice(quoteReq.admin_price)}) trước đó.`
    };
  }

  if (quoteReq.status === 'CANCELLED') {
    return {
      ok: false,
      statusCode: 409,
      cancelled: true,
      quote_request: hydrateQuoteRow(quoteReq),
      error: `Yêu cầu #${quoteReq.quote_code} đã bị hủy trước đó.`
    };
  }

  const parsedPrice = parseAdminPrice(adminPrice);
  if (!parsedPrice || parsedPrice <= 0) {
    return { ok: false, statusCode: 400, error: 'Mức giá không hợp lệ (phải là số dương > 0)' };
  }

  const conv = db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(quoteReq.conversation_id);
  if (!conv) {
    return { ok: false, statusCode: 404, error: 'Không tìm thấy cuộc hội thoại tương ứng' };
  }

  if (inFlightQuoteIds.has(quoteReq.id)) {
    return {
      ok: false,
      statusCode: 409,
      in_flight: true,
      quote_request: hydrateQuoteRow(quoteReq),
      error: `Yêu cầu #${quoteReq.quote_code} đang được xử lý báo giá đồng thời.`
    };
  }
  inFlightQuoteIds.add(quoteReq.id);

  try {
    const freshReq = db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(quoteReq.id);
    if (!freshReq || freshReq.status === 'QUOTED' || freshReq.status === 'CANCELLED') {
      return {
        ok: false,
        statusCode: 409,
        already_quoted: freshReq?.status === 'QUOTED',
        cancelled: freshReq?.status === 'CANCELLED',
        quote_request: hydrateQuoteRow(freshReq),
        error: `Yêu cầu #${quoteReq.quote_code} đã được xử lý trước đó.`
      };
    }

    const priceStr = formatVndPrice(parsedPrice);
    const noteStr = String(adminNote || '').trim();
    const rawDigits = String(Math.round(parsedPrice));
    let customerMessage = String(customMessage || '').trim();
    if (customerMessage) {
      const compactMsg = customerMessage.replace(/[.,]/g, '');
      const exactDigitRe = new RegExp(`(?<!\\d)${rawDigits}(?!\\d)`);
      if (!customerMessage.includes(priceStr) && !exactDigitRe.test(compactMsg)) {
        customerMessage += `\n💰 Tổng báo giá: ${priceStr}`;
      }
    } else {
      const prod = quoteReq.product_name || 'ấn phẩm in ấn';
      const specsPart = quoteReq.specs_summary ? `\n✨ Quy cách: ${quoteReq.specs_summary}` : '';
      const notePart = noteStr ? `\n📝 Ghi chú: ${noteStr}` : '';
      customerMessage =
        `Dạ In Tia Chớp xin gửi báo giá ${prod} (Mã #${quoteReq.quote_code}):${specsPart}\n` +
        `💰 Tổng báo giá: ${priceStr}${notePart}\n` +
        `👉 Anh/chị xác nhận chốt đơn hoặc nhắn em nếu cần điều chỉnh thêm nhé ạ!`;
    }

    const sendRes = await sendOutboundCustomerMessage({
      platform: conv.platform,
      channelId: conv.channel_id || quoteReq.channel_id,
      conversationId: conv.id,
      senderId: conv.sender_id,
      text: customerMessage
    });

    const sendOk = Boolean(sendRes.ok);
    const msgStatus = sendOk ? 'SENT' : 'FAILED';
    const msgId = generateId('msg');
    const actor = String(quotedBy || 'Admin').trim() || 'Admin';
    const newReqStatus = sendOk ? 'QUOTED' : 'SEND_FAILED';
    const sendErr = sendOk ? null : (sendRes.error || sendRes.warning || 'Gửi tin nhắn thất bại');

    db.transaction(() => {
      db.prepare(`
        INSERT INTO chat_messages (id, conversation_id, sender_type, sender_name, message_text, mid, status, is_auto_reply)
        VALUES (?, ?, 'AGENT', ?, ?, ?, ?, 0)
      `).run(msgId, conv.id, actor, customerMessage, sendRes.messageId || null, msgStatus);

      db.prepare(`
        UPDATE chat_conversations
        SET last_message = ?,
            last_message_at = CURRENT_TIMESTAMP,
            unread_count = 0,
            ai_intake_state = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(customerMessage, sendOk ? 'QUOTED' : 'WAITING_ADMIN_PRICE', conv.id);

      db.prepare(`
        UPDATE cskh_quote_requests
        SET status = ?,
            admin_price = ?,
            admin_note = ?,
            final_customer_message = ?,
            outbound_message_id = ?,
            quoted_via = ?,
            quoted_by = ?,
            send_error = ?,
            quoted_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        newReqStatus,
        parsedPrice,
        noteStr,
        customerMessage,
        sendRes.messageId || null,
        String(quotedVia || 'ERP_UI'),
        actor,
        sendErr,
        quoteReq.id
      );
    })();

    const updatedReq = hydrateQuoteRow(db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(quoteReq.id));

    if (quotedVia === 'ERP_UI') {
      const tgCfg = telegramBot.getTelegramConfig();
      if (tgCfg.configured) {
        const statusIcon = sendOk ? '✅' : '⚠️';
        telegramBot.sendMessage(
          tgCfg.chatId,
          `${statusIcon} Yêu cầu <b>#${escapeHtml(quoteReq.quote_code)}</b> đã được báo giá trên ERP: <b>${escapeHtml(priceStr)}</b> (${escapeHtml(actor)})${sendOk ? '' : `\nLỗi gửi: ${escapeHtml(sendErr || '')}`}`,
          { parse_mode: 'HTML' }
        ).catch(() => {});
      }
    }

    return {
      ok: true,
      delivered: sendOk,
      message_id: msgId,
      warning: sendRes.warning || null,
      send_error: sendErr,
      quote_request: updatedReq
    };
  } finally {
    inFlightQuoteIds.delete(quoteReq.id);
  }
}

async function cancelQuoteRequest(quoteIdOrCode, options = {}) {
  const quoteReq = findQuoteRequest(quoteIdOrCode);
  if (!quoteReq) {
    return { ok: false, statusCode: 404, error: 'Không tìm thấy yêu cầu báo giá' };
  }
  if (quoteReq.status === 'QUOTED') {
    return { ok: false, statusCode: 409, error: `Yêu cầu #${quoteReq.quote_code} đã báo giá xong, không thể hủy` };
  }

  db.transaction(() => {
    db.prepare(`
      UPDATE cskh_quote_requests
      SET status = 'CANCELLED',
          quoted_by = COALESCE(?, quoted_by),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(options.cancelledBy || null, quoteReq.id);

    db.prepare(`
      UPDATE chat_conversations
      SET ai_intake_state = CASE WHEN ai_intake_state IN ('WAITING_ADMIN_PRICE', 'COLLECTING') THEN 'IDLE' ELSE ai_intake_state END,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(quoteReq.conversation_id);
  })();

  return {
    ok: true,
    quote_request: hydrateQuoteRow(db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(quoteReq.id))
  };
}

// =============================================================================
// 7. ĐIỀU PHỐI INTAKE ĐA LƯỢT (PER-CONVERSATION MUTEX & DEBOUNCE)
// =============================================================================
const convStateMap = new Map();

function getConvLock(conversationId) {
  let entry = convStateMap.get(conversationId);
  if (!entry) {
    entry = { running: false, pendingRerun: false, lastAnalyzedCustomerId: null, timer: null, waiters: [] };
    convStateMap.set(conversationId, entry);
  }
  return entry;
}

function resolveWaiters(entry, result) {
  const list = entry.waiters.splice(0, entry.waiters.length);
  for (const fn of list) {
    try { fn(result); } catch (_) {}
  }
}

async function saveAutoReplyAndSend(conv, text, nextIntakeState = null) {
  const sendRes = await sendOutboundCustomerMessage({
    platform: conv.platform,
    channelId: conv.channel_id,
    conversationId: conv.id,
    senderId: conv.sender_id,
    text
  });
  const msgId = generateId('msg');
  const status = sendRes.ok ? 'SENT' : 'FAILED';

  db.transaction(() => {
    db.prepare(`
      INSERT INTO chat_messages (id, conversation_id, sender_type, sender_name, message_text, mid, status, is_auto_reply)
      VALUES (?, ?, 'AGENT', 'AI CSKH Tia Chớp', ?, ?, ?, 1)
    `).run(msgId, conv.id, text, sendRes.messageId || null, status);

    db.prepare(`
      UPDATE chat_conversations
      SET last_message = ?,
          last_message_at = CURRENT_TIMESTAMP,
          ai_intake_state = COALESCE(?, ai_intake_state),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(text, nextIntakeState, conv.id);
  })();

  return { message_id: msgId, delivered: Boolean(sendRes.ok), send_error: sendRes.error || null };
}

async function runIntakeOnce(conversationId, { isRerun = false, entry = null } = {}) {
  const conv = db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(conversationId);
  if (!conv) return { skipped: true, reason: 'conversation_not_found' };
  if (conv.ai_paused === 1) return { skipped: true, reason: 'ai_paused' };
  if (!isChannelEnabled(conv.platform)) return { skipped: true, reason: 'channel_disabled' };

  const latestMsg = db.prepare(`
    SELECT id, sender_type, message_text, is_auto_reply, created_at, rowid
    FROM chat_messages
    WHERE conversation_id = ?
    ORDER BY created_at DESC, rowid DESC
    LIMIT 1
  `).get(conv.id);

  if (!latestMsg) return { skipped: true, reason: 'no_messages' };

  const latestCustomer = db.prepare(`
    SELECT id, message_text, created_at, rowid
    FROM chat_messages
    WHERE conversation_id = ? AND sender_type = 'CUSTOMER'
    ORDER BY created_at DESC, rowid DESC
    LIMIT 1
  `).get(conv.id);

  if (!latestCustomer) return { skipped: true, reason: 'no_customer_messages' };

  const hasManualAgentAfterCustomer = Boolean(db.prepare(`
    SELECT 1 FROM chat_messages
    WHERE conversation_id = ?
      AND sender_type != 'CUSTOMER'
      AND COALESCE(is_auto_reply, 0) = 0
      AND (created_at > ? OR (created_at = ? AND rowid > ?))
    LIMIT 1
  `).get(conv.id, latestCustomer.created_at, latestCustomer.created_at, latestCustomer.rowid));

  if (hasManualAgentAfterCustomer) {
    return { skipped: true, reason: 'latest_not_customer' };
  }

  if (isRerun) {
    if (entry && entry.lastAnalyzedCustomerId && latestCustomer.id === entry.lastAnalyzedCustomerId) {
      return { skipped: true, reason: 'already_analyzed_latest_customer' };
    }
  } else if (latestMsg.sender_type !== 'CUSTOMER') {
    return { skipped: true, reason: 'latest_not_customer' };
  }

  if (ZALO_E2EE_RE.test(String(latestCustomer.message_text || '').trim())) {
    return { skipped: true, reason: 'zalo_e2ee_placeholder' };
  }

  if (entry) {
    entry.lastAnalyzedCustomerId = latestCustomer.id;
  }

  const rows = db.prepare(`
    SELECT id, sender_type, sender_name, message_text, is_auto_reply, created_at
    FROM chat_messages
    WHERE conversation_id = ?
    ORDER BY created_at DESC, rowid DESC
    LIMIT 20
  `).all(conv.id).reverse();

  const agentCount = db.prepare(`
    SELECT COUNT(*) AS cnt FROM chat_messages
    WHERE conversation_id = ? AND sender_type != 'CUSTOMER'
  `).get(conv.id)?.cnt || 0;
  const isFirstReply = agentCount === 0;

  const activePending = db.prepare(`
    SELECT * FROM cskh_quote_requests
    WHERE conversation_id = ? AND status = 'PENDING_PRICE'
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(conv.id);

  const latestQuoted = db.prepare(`
    SELECT * FROM cskh_quote_requests
    WHERE conversation_id = ? AND status = 'QUOTED'
    ORDER BY quoted_at DESC, created_at DESC LIMIT 1
  `).get(conv.id);

  const collectingReq = db.prepare(`
    SELECT * FROM cskh_quote_requests
    WHERE conversation_id = ? AND status = 'COLLECTING'
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(conv.id);

  const aiResult = await analyzeConversationWithGemini(
    rows,
    () => noQuoteFallbackAnalyzer(rows),
    {
      customerId: conv.customer_id || null,
      customerName: conv.sender_name || '',
      noSelfQuote: true
    }
  );

  const data = aiResult?.data || {};
  const detected = Boolean(data.detected);
  const missingInfo = Array.isArray(data.missing_info)
    ? [...new Set(data.missing_info.map(s => String(s || '').trim()).filter(Boolean))]
    : [];
  const productName = String(data.product_name || 'Ấn phẩm in ấn').trim() || 'Ấn phẩm in ấn';
  const specsSummary = buildSpecsSummary(data);

  // Case A: Đã có yêu cầu PENDING_PRICE đang chờ Admin định giá
  if (activePending) {
    const specsChanged = hasMaterialSpecChange(activePending, data, specsSummary);
    if (specsChanged) {
      db.prepare(`
        UPDATE cskh_quote_requests
        SET product_name = ?,
            specs_summary = ?,
            extracted_json = ?,
            missing_info_json = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        productName,
        specsSummary,
        JSON.stringify(data),
        JSON.stringify(missingInfo),
        activePending.id
      );

      const updatedReq = db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(activePending.id);
      await notifyAdminTelegram(updatedReq, true).catch(() => null);

      const ackUpdate = validateAndSanitizeNoPriceText(
        `Dạ em đã cập nhật thông tin mới (${productName}${specsSummary ? ` — ${specsSummary}` : ''}) và chuyển ngay sang Admin kiểm tra giá lại cho anh/chị ạ!`,
        { isFirstReply: false, detected: true, missingInfo: [], productName, specsSummary, mode: 'COMPLETE' }
      );
      const sent = await saveAutoReplyAndSend(conv, ackUpdate, 'WAITING_ADMIN_PRICE');
      return { action: 'UPDATED_PENDING_PRICE', quote_request_id: activePending.id, quote_code: activePending.quote_code, ...sent };
    }

    const ackWait = validateAndSanitizeNoPriceText(
      'Dạ bên em đã chuyển thông tin cho Admin tính giá, anh/chị vui lòng đợi trong ít phút ạ!',
      { isFirstReply: false, detected: true, missingInfo: [], productName, specsSummary, mode: 'COMPLETE' }
    );
    const sent = await saveAutoReplyAndSend(conv, ackWait, 'WAITING_ADMIN_PRICE');
    return { action: 'ACK_PENDING_PRICE', quote_request_id: activePending.id, quote_code: activePending.quote_code, ...sent };
  }

  // Case B: Hội thoại đã QUOTED trước đó — tránh tạo trùng BGQ_... khi khách chỉ cảm ơn/xác nhận
  if (latestQuoted) {
    const latestTxt = String(latestCustomer.message_text || '').trim();
    const isSimpleAck = isSimpleAckMessage(latestTxt);
    const sameAsQuoted = !hasMaterialSpecChange(latestQuoted, data, specsSummary);
    if (isSimpleAck || !detected || (sameAsQuoted && !RE_PRINT_INTENT.test(latestTxt))) {
      const ackQuoted = validateAndSanitizeNoPriceText(
        'Dạ em cảm ơn anh/chị ạ! Nếu anh/chị cần chốt đơn hoặc tư vấn thêm ấn phẩm khác cứ nhắn em hỗ trợ ngay nhé ạ.',
        { isFirstReply: false, detected: false, mode: 'GREETING' }
      );
      const sent = await saveAutoReplyAndSend(conv, ackQuoted, 'QUOTED');
      return { action: 'ACK_QUOTED', quote_request_id: latestQuoted.id, quote_code: latestQuoted.quote_code, ...sent };
    }
  }

  // Case C: Chưa phát hiện rõ nhu cầu in ấn (!detected)
  if (!detected) {
    const replyText = validateAndSanitizeNoPriceText(data.reply_draft, {
      isFirstReply,
      detected: false,
      mode: 'GREETING'
    });
    const sent = await saveAutoReplyAndSend(conv, replyText, isFirstReply ? 'GREETED' : conv.ai_intake_state);
    return { action: 'GREETING', ...sent };
  }

  // Case D: Đã phát hiện nhu cầu nhưng còn thiếu thông tin (missing_info.length > 0)
  if (missingInfo.length > 0) {
    let reqId = collectingReq?.id;
    let quoteCode = collectingReq?.quote_code;
    if (reqId) {
      db.prepare(`
        UPDATE cskh_quote_requests
        SET product_name = ?,
            specs_summary = ?,
            extracted_json = ?,
            missing_info_json = ?,
            sender_name = COALESCE(?, sender_name),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(productName, specsSummary, JSON.stringify(data), JSON.stringify(missingInfo), conv.sender_name || null, reqId);
    } else {
      reqId = generateId('qr');
      quoteCode = nextQuoteCode();
      db.prepare(`
        INSERT INTO cskh_quote_requests (
          id, quote_code, conversation_id, platform, channel_id, sender_id, sender_name,
          status, product_name, specs_summary, extracted_json, missing_info_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'COLLECTING', ?, ?, ?, ?)
      `).run(
        reqId, quoteCode, conv.id, conv.platform, conv.channel_id || null, conv.sender_id, conv.sender_name || '',
        productName, specsSummary, JSON.stringify(data), JSON.stringify(missingInfo)
      );
    }

    const replyText = validateAndSanitizeNoPriceText(data.reply_draft, {
      isFirstReply,
      detected: true,
      missingInfo,
      productName,
      specsSummary,
      mode: 'MISSING_INFO'
    });
    const sent = await saveAutoReplyAndSend(conv, replyText, 'COLLECTING');
    return { action: 'ASK_MISSING_INFO', quote_request_id: reqId, quote_code: quoteCode, missing_info: missingInfo, ...sent };
  }

  // Case E: Đủ thông tin (missing_info.length === 0) -> Tạo PENDING_PRICE & gửi Admin
  let reqId = collectingReq?.id;
  let quoteCode = collectingReq?.quote_code;
  if (reqId) {
    db.prepare(`
      UPDATE cskh_quote_requests
      SET status = 'PENDING_PRICE',
          product_name = ?,
          specs_summary = ?,
          extracted_json = ?,
          missing_info_json = '[]',
          sender_name = COALESCE(?, sender_name),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(productName, specsSummary, JSON.stringify(data), conv.sender_name || null, reqId);
  } else {
    reqId = generateId('qr');
    quoteCode = nextQuoteCode();
    db.prepare(`
      INSERT INTO cskh_quote_requests (
        id, quote_code, conversation_id, platform, channel_id, sender_id, sender_name,
        status, product_name, specs_summary, extracted_json, missing_info_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_PRICE', ?, ?, ?, '[]')
    `).run(
      reqId, quoteCode, conv.id, conv.platform, conv.channel_id || null, conv.sender_id, conv.sender_name || '',
      productName, specsSummary, JSON.stringify(data)
    );
  }

  const customerAck = validateAndSanitizeNoPriceText(data.reply_draft, {
    isFirstReply,
    detected: true,
    missingInfo: [],
    productName,
    specsSummary,
    mode: 'COMPLETE'
  });
  const sent = await saveAutoReplyAndSend(conv, customerAck, 'WAITING_ADMIN_PRICE');

  const createdReq = db.prepare('SELECT * FROM cskh_quote_requests WHERE id = ?').get(reqId);
  const tgRes = await notifyAdminTelegram(createdReq, false).catch(() => null);

  return {
    action: 'CREATED_PENDING_PRICE',
    quote_request_id: reqId,
    quote_code: quoteCode,
    telegram_notified: Boolean(tgRes && tgRes.message_id),
    ...sent
  };
}

async function processConversationIntake(conversationId) {
  const entry = getConvLock(conversationId);
  if (entry.running) {
    entry.pendingRerun = true;
    return { queued: true };
  }

  entry.running = true;
  let lastResult = null;
  let isRerun = false;
  try {
    do {
      entry.pendingRerun = false;
      lastResult = await runIntakeOnce(conversationId, { isRerun, entry });
      isRerun = true;
    } while (entry.pendingRerun);
  } finally {
    entry.running = false;
    resolveWaiters(entry, lastResult);
    if (!entry.timer && entry.waiters.length === 0) {
      convStateMap.delete(conversationId);
    }
  }
  return lastResult;
}

function onIncomingCustomerMessage(payload = {}) {
  const { conversationId, platform, isHistorical = false } = payload || {};
  if (isHistorical) return Promise.resolve({ skipped: true, reason: 'historical' });
  if (!conversationId) return Promise.resolve({ skipped: true, reason: 'missing_conversation_id' });

  const conv = db.prepare('SELECT id, platform, ai_paused FROM chat_conversations WHERE id = ?').get(String(conversationId));
  if (!conv) return Promise.resolve({ skipped: true, reason: 'conversation_not_found' });

  const effectivePlatform = platform || conv.platform;
  if (!isChannelEnabled(effectivePlatform)) {
    return Promise.resolve({ skipped: true, reason: 'channel_disabled' });
  }
  if (conv.ai_paused === 1) {
    return Promise.resolve({ skipped: true, reason: 'ai_paused' });
  }

  const debounceMs = getEffectiveDebounceMs();
  if (debounceMs <= 0) {
    return processConversationIntake(conv.id);
  }

  const entry = getConvLock(conv.id);
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }

  return new Promise(resolve => {
    entry.waiters.push(resolve);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      processConversationIntake(conv.id).catch(err => {
        resolveWaiters(entry, { error: err.message });
      });
    }, debounceMs);
    if (entry.timer.unref) entry.timer.unref();
  });
}

async function flushPendingIntake(conversationId = null) {
  const targets = conversationId
    ? (convStateMap.has(conversationId) ? [conversationId] : [])
    : [...convStateMap.keys()];

  const results = [];
  for (const cid of targets) {
    const entry = convStateMap.get(cid);
    if (!entry) continue;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
      results.push(await processConversationIntake(cid));
    } else if (entry.running) {
      results.push(await new Promise(resolve => entry.waiters.push(resolve)));
    }
  }
  return results;
}

// =============================================================================
// 8. TELEGRAM ADMIN HANDLERS (REPLY / COMMAND / INLINE CALLBACKS)
// =============================================================================
async function handleTelegramMessage(msg) {
  if (!msg || !msg.chat) return;
  const tgCfg = telegramBot.getTelegramConfig();
  if (!tgCfg.chatId || String(msg.chat.id) !== String(tgCfg.chatId).trim()) {
    return;
  }

  const text = String(msg.text || '').trim();
  if (!text) return;
  const adminActor = msg.from
    ? (`${msg.from.first_name || ''} ${msg.from.last_name || ''}`.trim() || msg.from.username || 'Telegram Admin')
    : 'Telegram Admin';

  // 1. Lệnh /baogia <CODE> <PRICE> [note] hoặc /bg <CODE> <PRICE> [note]
  const cmdMatch = text.match(/^\/(?:baogia|bg)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/i);
  if (cmdMatch) {
    const argsStr = String(cmdMatch[1] || '').trim();
    if (!argsStr) {
      await telegramBot.sendMessage(
        tgCfg.chatId,
        '⚠️ Cú pháp: <code>/baogia BGQ_1001 550000 [ghi chú]</code> hoặc <code>/bg BGQ_1001 550k | Giao 2 ngày</code>',
        { parse_mode: 'HTML', reply_to_message_id: msg.message_id }
      );
      return;
    }

    const firstSpace = argsStr.search(/\s/);
    if (firstSpace < 0) {
      await telegramBot.sendMessage(
        tgCfg.chatId,
        `⚠️ Thiếu mức giá cho mã <b>${escapeHtml(argsStr)}</b>. VD: <code>/baogia ${escapeHtml(argsStr)} 550000</code>`,
        { parse_mode: 'HTML', reply_to_message_id: msg.message_id }
      );
      return;
    }

    const quoteCode = argsStr.slice(0, firstSpace).trim();
    const priceAndNoteRaw = argsStr.slice(firstSpace).trim();
    const { price, note } = parseAdminPriceAndNote(priceAndNoteRaw);
    if (!price || price <= 0) {
      await telegramBot.sendMessage(
        tgCfg.chatId,
        `⚠️ Mức giá không hợp lệ: "<code>${escapeHtml(priceAndNoteRaw)}</code>". Vui lòng nhập số dương (VD: <code>550000</code>, <code>550k</code>, <code>1.5tr</code>).`,
        { parse_mode: 'HTML', reply_to_message_id: msg.message_id }
      );
      return;
    }

    const res = await submitAdminQuote(quoteCode, {
      adminPrice: price,
      adminNote: note,
      quotedVia: 'TELEGRAM',
      quotedBy: adminActor
    });

    if (!res.ok) {
      await telegramBot.sendMessage(tgCfg.chatId, `⚠️ ${escapeHtml(res.error)}`, {
        parse_mode: 'HTML',
        reply_to_message_id: msg.message_id
      });
      return;
    }

    const q = res.quote_request;
    const statusLine = res.delivered
      ? `✅ Đã gửi báo giá <b>#${escapeHtml(q.quote_code)}</b> (${escapeHtml(formatVndPrice(q.admin_price))}) tới khách <b>${escapeHtml(q.sender_name || q.sender_id)}</b> qua ${escapeHtml(q.platform)}.`
      : `⚠️ Đã lưu giá <b>#${escapeHtml(q.quote_code)}</b> (${escapeHtml(formatVndPrice(q.admin_price))}) nhưng gửi cho khách thất bại: ${escapeHtml(res.send_error || '')}`;
    await telegramBot.sendMessage(tgCfg.chatId, statusLine, {
      parse_mode: 'HTML',
      reply_to_message_id: msg.message_id
    });
    return;
  }

  // 2. Reply trực tiếp vào tin nhắn thông báo hoặc ForceReply prompt của bot
  const replyToId = msg.reply_to_message?.message_id;
  if (!replyToId) return;

  const quoteReq = db.prepare(`
    SELECT * FROM cskh_quote_requests
    WHERE telegram_message_id = ? OR telegram_prompt_message_id = ?
    LIMIT 1
  `).get(replyToId, replyToId);

  if (!quoteReq) return;

  const { price, note } = parseAdminPriceAndNote(text);
  if (!price || price <= 0) {
    await telegramBot.sendMessage(
      tgCfg.chatId,
      `⚠️ Giá không hợp lệ cho <b>#${escapeHtml(quoteReq.quote_code)}</b>. Vui lòng nhập số tiền hợp lệ (VD: <code>550000</code>, <code>550k</code>, <code>550.000đ | Giao 2 ngày</code>).`,
      { parse_mode: 'HTML', reply_to_message_id: msg.message_id }
    );
    return;
  }

  const res = await submitAdminQuote(quoteReq.id, {
    adminPrice: price,
    adminNote: note,
    quotedVia: 'TELEGRAM',
    quotedBy: adminActor
  });

  if (!res.ok) {
    await telegramBot.sendMessage(tgCfg.chatId, `⚠️ ${escapeHtml(res.error)}`, {
      parse_mode: 'HTML',
      reply_to_message_id: msg.message_id
    });
    return;
  }

  const q = res.quote_request;
  const statusLine = res.delivered
    ? `✅ Đã gửi báo giá <b>#${escapeHtml(q.quote_code)}</b> (${escapeHtml(formatVndPrice(q.admin_price))}) tới khách <b>${escapeHtml(q.sender_name || q.sender_id)}</b> qua ${escapeHtml(q.platform)}.`
    : `⚠️ Đã lưu giá <b>#${escapeHtml(q.quote_code)}</b> (${escapeHtml(formatVndPrice(q.admin_price))}) nhưng gửi cho khách thất bại: ${escapeHtml(res.send_error || '')}`;
  await telegramBot.sendMessage(tgCfg.chatId, statusLine, {
    parse_mode: 'HTML',
    reply_to_message_id: msg.message_id
  });
}

async function handleTelegramCallback(cb) {
  if (!cb || !cb.data) return;
  const tgCfg = telegramBot.getTelegramConfig();
  const chatId = cb.message?.chat?.id;
  if (!tgCfg.chatId || String(chatId ?? '') !== String(tgCfg.chatId).trim()) {
    return;
  }

  const data = String(cb.data);
  const adminActor = cb.from
    ? (`${cb.from.first_name || ''} ${cb.from.last_name || ''}`.trim() || cb.from.username || 'Telegram Admin')
    : 'Telegram Admin';

  if (data.startsWith('cq_prompt:')) {
    const id = data.slice('cq_prompt:'.length).trim();
    const quoteReq = findQuoteRequest(id);
    if (!quoteReq) {
      await telegramBot.answerCallbackQuery(cb.id, 'Không tìm thấy yêu cầu báo giá', { show_alert: true });
      return;
    }
    if (quoteReq.status === 'QUOTED' || quoteReq.status === 'CANCELLED') {
      await telegramBot.answerCallbackQuery(cb.id, `Yêu cầu #${quoteReq.quote_code} đã ở trạng thái ${quoteReq.status}`, { show_alert: true });
      return;
    }

    const promptRes = await telegramBot.sendMessage(
      tgCfg.chatId,
      `💰 Nhập giá cho yêu cầu <b>#${escapeHtml(quoteReq.quote_code)}</b> (${escapeHtml(quoteReq.sender_name || quoteReq.sender_id)}):\nReply tin nhắn này bằng số tiền (VD: <code>550000</code> hoặc <code>550k | Giao 2 ngày</code>)`,
      {
        parse_mode: 'HTML',
        reply_markup: { force_reply: true, selective: true }
      }
    );
    if (promptRes && promptRes.message_id) {
      db.prepare('UPDATE cskh_quote_requests SET telegram_prompt_message_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(promptRes.message_id, quoteReq.id);
    }
    await telegramBot.answerCallbackQuery(cb.id, `Đã mở ô nhập giá #${quoteReq.quote_code}`);
    return;
  }

  if (data.startsWith('cq_cancel:')) {
    const id = data.slice('cq_cancel:'.length).trim();
    const res = await cancelQuoteRequest(id, { cancelledBy: adminActor });
    if (!res.ok) {
      await telegramBot.answerCallbackQuery(cb.id, res.error || 'Không thể hủy yêu cầu', { show_alert: true });
      return;
    }
    const q = res.quote_request;
    await telegramBot.answerCallbackQuery(cb.id, `Đã hủy yêu cầu #${q.quote_code}`);
    if (cb.message?.message_id) {
      await telegramBot.editMessageText(
        tgCfg.chatId,
        cb.message.message_id,
        `❌ <b>ĐÃ HỦY YÊU CẦU #${escapeHtml(q.quote_code)}</b> (${escapeHtml(q.sender_name || q.sender_id)}) bởi ${escapeHtml(adminActor)}`,
        { parse_mode: 'HTML' }
      ).catch(() => null);
    }
  }
}

let handlersRegistered = false;
function ensureTelegramHandlersRegistered() {
  if (handlersRegistered) return;
  telegramBot.registerMessageHandler(handleTelegramMessage);
  telegramBot.registerCallbackHandler('cq_', handleTelegramCallback);
  handlersRegistered = true;
}
ensureTelegramHandlersRegistered();

module.exports = {
  initIntakeSchema,
  getIntakeConfig,
  setIntakeConfig,
  isChannelEnabled,
  setConversationAiPaused,
  setChannelSender,
  resetChannelSender,
  setDebounceMs,
  resetDebounceMs,
  containsPriceOrEstimate,
  validateAndSanitizeNoPriceText,
  noQuoteFallbackAnalyzer,
  parseAdminPrice,
  parseAdminPriceAndNote,
  formatVndPrice,
  onIncomingCustomerMessage,
  flushPendingIntake,
  submitAdminQuote,
  cancelQuoteRequest,
  listQuoteRequests,
  findQuoteRequest,
  handleTelegramMessage,
  handleTelegramCallback
};
