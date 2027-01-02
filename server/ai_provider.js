// server/ai_provider.js - Bộ điều phối AI hợp nhất (Gemini Free -> Tự động chuyển OpenRouter khi hết quota / không hỗ trợ)
const { db } = require('./db');
const { encryptSecret, decryptSecret } = require('./crypto_vault');

const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_OPENROUTER_MODEL = 'google/gemini-2.5-flash';
const DEFAULT_OPENROUTER_IMAGE_MODEL = 'google/gemini-2.5-flash-image-preview';

const RECOMMENDED_OPENROUTER_MODELS = [
  { id: 'google/gemini-2.5-flash', label: 'Google Gemini 2.5 Flash (Nhanh, rẻ, hỗ trợ đọc ảnh/PDF)' },
  { id: 'google/gemini-2.5-flash-lite', label: 'Google Gemini 2.5 Flash Lite (Siêu tiết kiệm)' },
  { id: 'openai/gpt-4o-mini', label: 'OpenAI GPT-4o Mini (Ổn định, hỗ trợ ảnh)' },
  { id: 'deepseek/deepseek-chat-v3-0324', label: 'DeepSeek V3 (Giá rất rẻ, viết tiếng Việt tốt)' },
  { id: 'anthropic/claude-3.5-sonnet', label: 'Anthropic Claude 3.5 Sonnet (Viết bài SEO/Sales cực hay)' },
  { id: 'meta-llama/llama-3.3-70b-instruct:free', label: 'Llama 3.3 70B Instruct (:free trên OpenRouter)' }
];

(function initOpenRouterSettings() {
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  ins.run('openrouter_api_key', '');
  ins.run('openrouter_model', DEFAULT_OPENROUTER_MODEL);
  ins.run('openrouter_image_model', DEFAULT_OPENROUTER_IMAGE_MODEL);
  ins.run('openrouter_fallback_enabled', '1');
  ins.run('ai_primary_provider', 'GEMINI'); // GEMINI (ưu tiên free -> fallback OpenRouter) | OPENROUTER (chạy thẳng OpenRouter)
})();

function getOpenRouterConfig() {
  const rows = db.prepare(`
    SELECT key, value FROM settings
    WHERE key IN (
      'gemini_api_key', 'gemini_model',
      'openrouter_api_key', 'openrouter_model', 'openrouter_image_model',
      'openrouter_fallback_enabled', 'ai_primary_provider'
    )
  `).all();
  const m = {};
  rows.forEach(r => { m[r.key] = r.value; });

  const geminiKey = decryptSecret(m.gemini_api_key || '').trim();
  const openrouterKey = decryptSecret(m.openrouter_api_key || '').trim();
  return {
    gemini_api_key: geminiKey,
    gemini_model: String(m.gemini_model || 'gemini-2.5-flash').trim(),
    openrouter_api_key: openrouterKey,
    has_openrouter_key: !!openrouterKey,
    openrouter_model: String(m.openrouter_model || DEFAULT_OPENROUTER_MODEL).trim() || DEFAULT_OPENROUTER_MODEL,
    openrouter_image_model: String(m.openrouter_image_model || DEFAULT_OPENROUTER_IMAGE_MODEL).trim() || DEFAULT_OPENROUTER_IMAGE_MODEL,
    openrouter_fallback_enabled: m.openrouter_fallback_enabled !== '0',
    ai_primary_provider: String(m.ai_primary_provider || 'GEMINI').toUpperCase() === 'OPENROUTER' ? 'OPENROUTER' : 'GEMINI'
  };
}

function saveOpenRouterConfig(payload = {}) {
  const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.transaction(() => {
    if (payload.openrouter_api_key !== undefined && String(payload.openrouter_api_key).trim() !== '') {
      up.run('openrouter_api_key', encryptSecret(String(payload.openrouter_api_key).trim()));
    }
    if (payload.openrouter_model !== undefined) {
      const m = String(payload.openrouter_model || '').trim();
      up.run('openrouter_model', m || DEFAULT_OPENROUTER_MODEL);
    }
    if (payload.openrouter_image_model !== undefined) {
      const im = String(payload.openrouter_image_model || '').trim();
      up.run('openrouter_image_model', im || DEFAULT_OPENROUTER_IMAGE_MODEL);
    }
    if (payload.openrouter_fallback_enabled !== undefined) {
      up.run('openrouter_fallback_enabled', payload.openrouter_fallback_enabled ? '1' : '0');
    }
    if (payload.ai_primary_provider !== undefined) {
      const p = String(payload.ai_primary_provider || 'GEMINI').toUpperCase() === 'OPENROUTER' ? 'OPENROUTER' : 'GEMINI';
      up.run('ai_primary_provider', p);
    }
  })();
}

function hasAnyAiKey() {
  const cfg = getOpenRouterConfig();
  return !!(cfg.gemini_api_key || cfg.openrouter_api_key);
}

function isGeminiFallbackWorthyError(err) {
  const msg = String(err?.message || err || '');
  return /400|401|402|403|404|429|500|502|503|504|quota|rate.?limit|resource_exhausted|permission_denied|billing|free.?tier|unavailable|overloaded|high demand|not.?found|not.?supported|api.?key|expired|exceeded|limit|fetch failed/i.test(msg);
}

function convertContentsToOpenRouterMessages(contents, systemPrompt = '') {
  const messages = [];
  if (systemPrompt && String(systemPrompt).trim()) {
    messages.push({ role: 'system', content: String(systemPrompt).trim() });
  }

  if (typeof contents === 'string') {
    messages.push({ role: 'user', content: contents });
    return messages;
  }

  if (Array.isArray(contents)) {
    const parts = [];
    for (const item of contents) {
      if (!item) continue;
      if (typeof item === 'string') {
        parts.push({ type: 'text', text: item });
      } else if (typeof item.text === 'string') {
        parts.push({ type: 'text', text: item.text });
      } else if (item.inlineData && item.inlineData.data) {
        const mime = item.inlineData.mimeType || 'image/jpeg';
        const dataUrl = `data:${mime};base64,${item.inlineData.data}`;
        if (mime.startsWith('image/')) {
          parts.push({ type: 'image_url', image_url: { url: dataUrl } });
        } else {
          // PDF hoặc tệp nhị phân khác theo chuẩn OpenRouter file / image_url
          parts.push({
            type: 'file',
            file: { filename: mime.includes('pdf') ? 'document.pdf' : 'attachment', file_data: dataUrl }
          });
        }
      } else if (item.type === 'text' && item.text) {
        parts.push({ type: 'text', text: item.text });
      } else if (item.type === 'image_url' && item.image_url?.url) {
        parts.push(item);
      }
    }
    messages.push({ role: 'user', content: parts.length ? parts : String(contents) });
    return messages;
  }

  messages.push({ role: 'user', content: String(contents || '') });
  return messages;
}

function extractOpenRouterText(data) {
  const choice = data?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map(part => (typeof part === 'string' ? part : (part?.text || '')))
      .join('\n')
      .trim();
  }
  return '';
}

async function callOpenRouterChat({
  prompt,
  contents,
  systemPrompt = '',
  jsonMode = false,
  model,
  apiKey,
  timeoutMs = 45000
} = {}) {
  const cfg = getOpenRouterConfig();
  const key = String(apiKey || cfg.openrouter_api_key || '').trim();
  if (!key) throw new Error('Chưa cấu hình OpenRouter API Key trong Admin → Trợ Lý AI.');

  const targetModel = String(model || cfg.openrouter_model || DEFAULT_OPENROUTER_MODEL).trim();
  const messages = convertContentsToOpenRouterMessages(contents !== undefined ? contents : prompt, systemPrompt);

  const doFetch = async (withJsonFormat) => {
    const body = { model: targetModel, messages };
    if (withJsonFormat) body.response_format = { type: 'json_object' };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(OPENROUTER_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://www.intiachop.com',
          'X-Title': 'TiaChop ERP'
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = data?.error?.message || data?.message || `OpenRouter HTTP ${res.status}`;
        const e = new Error(errMsg);
        e.status = res.status;
        throw e;
      }
      const text = extractOpenRouterText(data);
      if (!text) throw new Error('OpenRouter không trả về nội dung phản hồi');
      return { text, model: data.model || targetModel, provider: 'OPENROUTER' };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await doFetch(!!jsonMode);
  } catch (err) {
    // Một số model OpenRouter không hỗ trợ response_format: json_object -> thử lại không dùng response_format
    if (jsonMode && err.status === 400) {
      return await doFetch(false);
    }
    throw err;
  }
}

async function callOpenRouterImage({
  prompt,
  model,
  apiKey,
  timeoutMs = 60000
} = {}) {
  const cfg = getOpenRouterConfig();
  const key = String(apiKey || cfg.openrouter_api_key || '').trim();
  if (!key) throw new Error('Chưa cấu hình OpenRouter API Key để tạo ảnh.');
  const targetModel = String(model || cfg.openrouter_image_model || DEFAULT_OPENROUTER_IMAGE_MODEL).trim();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(OPENROUTER_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://www.intiachop.com',
        'X-Title': 'TiaChop ERP'
      },
      body: JSON.stringify({
        model: targetModel,
        modalities: ['image', 'text'],
        messages: [{ role: 'user', content: String(prompt || '') }]
      }),
      signal: controller.signal
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || `OpenRouter Image HTTP ${res.status}`);
    }

    const msg = data?.choices?.[0]?.message || {};
    let imgUrl = '';
    if (Array.isArray(msg.images) && msg.images.length > 0) {
      imgUrl = msg.images[0]?.image_url?.url || msg.images[0]?.url || (typeof msg.images[0] === 'string' ? msg.images[0] : '');
    }
    if (!imgUrl && Array.isArray(msg.content)) {
      const imgPart = msg.content.find(p => p?.type === 'image_url' && p?.image_url?.url);
      if (imgPart) imgUrl = imgPart.image_url.url;
    }
    if (!imgUrl) throw new Error('Model OpenRouter không trả về dữ liệu ảnh.');

    const dataUriMatch = imgUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
    if (dataUriMatch) {
      return {
        buffer: Buffer.from(dataUriMatch[2], 'base64'),
        mimeType: dataUriMatch[1],
        model: targetModel,
        provider: 'OPENROUTER'
      };
    }

    // Nếu OpenRouter trả URL ảnh trực tiếp -> tải về buffer
    const dl = await fetch(imgUrl);
    if (!dl.ok) throw new Error(`Không tải được ảnh từ OpenRouter (HTTP ${dl.status})`);
    const mimeType = (dl.headers.get('content-type') || 'image/png').split(';')[0].trim();
    return {
      buffer: Buffer.from(await dl.arrayBuffer()),
      mimeType,
      model: targetModel,
      provider: 'OPENROUTER'
    };
  } finally {
    clearTimeout(timer);
  }
}

async function generateTextWithFallback({
  prompt,
  contents,
  systemPrompt = '',
  jsonMode = false,
  geminiRunner = null,
  openRouterModel = '',
  forceOpenRouter = false
} = {}) {
  const cfg = getOpenRouterConfig();
  const payloadContents = contents !== undefined ? contents : prompt;

  // 1. Nếu Admin chọn ưu tiên OpenRouter hoặc bắt buộc OpenRouter
  if ((forceOpenRouter || cfg.ai_primary_provider === 'OPENROUTER') && cfg.has_openrouter_key) {
    return await callOpenRouterChat({
      contents: payloadContents,
      systemPrompt,
      jsonMode,
      model: openRouterModel || cfg.openrouter_model
    });
  }

  // 2. Thử Gemini trước (nếu có key và có geminiRunner)
  let geminiErr = null;
  if (typeof geminiRunner === 'function' && cfg.gemini_api_key) {
    try {
      const text = await geminiRunner(cfg);
      if (text && String(text).trim()) {
        return { text: String(text).trim(), model: cfg.gemini_model, provider: 'GEMINI' };
      }
    } catch (err) {
      geminiErr = err;
    }
  } else if (!cfg.gemini_api_key) {
    geminiErr = new Error('Chưa cấu hình Gemini API Key.');
  }

  // 3. Nếu Gemini free lỗi / hết quota / không hỗ trợ hoặc chưa có key -> tự động chuyển sang OpenRouter
  const shouldFallback = cfg.has_openrouter_key && cfg.openrouter_fallback_enabled && (!cfg.gemini_api_key || isGeminiFallbackWorthyError(geminiErr) || !geminiErr);
  if (shouldFallback) {
    console.warn(`🔄 [AI Provider] Gemini không khả dụng (${geminiErr?.message || 'trống'}) → tự động chuyển sang OpenRouter (${openRouterModel || cfg.openrouter_model})`);
    const orRes = await callOpenRouterChat({
      contents: payloadContents,
      systemPrompt,
      jsonMode,
      model: openRouterModel || cfg.openrouter_model
    });
    return { ...orRes, fallback_from_gemini: true };
  }

  throw geminiErr || new Error('Chưa cấu hình Gemini API Key hoặc OpenRouter API Key trong Admin → Trợ Lý AI.');
}

module.exports = {
  OPENROUTER_API_URL,
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_OPENROUTER_IMAGE_MODEL,
  RECOMMENDED_OPENROUTER_MODELS,
  getOpenRouterConfig,
  saveOpenRouterConfig,
  hasAnyAiKey,
  isGeminiFallbackWorthyError,
  convertContentsToOpenRouterMessages,
  callOpenRouterChat,
  callOpenRouterImage,
  generateTextWithFallback
};
