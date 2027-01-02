const test = require('node:test');
const assert = require('node:assert/strict');
const { db } = require('../server/db');
const aiProvider = require('../server/ai_provider');
const { isEncrypted } = require('../server/crypto_vault');

const KEYS_TO_BACKUP = [
  'gemini_api_key',
  'openrouter_api_key',
  'openrouter_model',
  'openrouter_image_model',
  'openrouter_fallback_enabled',
  'ai_primary_provider'
];

function snapshotSettings() {
  const map = new Map();
  for (const k of KEYS_TO_BACKUP) {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
    map.set(k, row ? row.value : undefined);
  }
  return map;
}

function restoreSettings(snap) {
  const up = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  const del = db.prepare('DELETE FROM settings WHERE key = ?');
  db.transaction(() => {
    for (const [k, v] of snap.entries()) {
      if (v === undefined) del.run(k);
      else up.run(k, v);
    }
  })();
}

test('OpenRouter: mã hóa AES-256-GCM khi lưu key & giải mã khi đọc', () => {
  const snap = snapshotSettings();
  try {
    aiProvider.saveOpenRouterConfig({
      openrouter_api_key: 'sk-or-v1-test-secret-123456',
      openrouter_model: 'openai/gpt-4o-mini',
      openrouter_fallback_enabled: true,
      ai_primary_provider: 'GEMINI'
    });
    const rawRow = db.prepare("SELECT value FROM settings WHERE key = 'openrouter_api_key'").get();
    assert.ok(rawRow && isEncrypted(rawRow.value), 'openrouter_api_key phải được mã hóa AES-256-GCM');

    const cfg = aiProvider.getOpenRouterConfig();
    assert.equal(cfg.openrouter_api_key, 'sk-or-v1-test-secret-123456');
    assert.equal(cfg.openrouter_model, 'openai/gpt-4o-mini');
    assert.equal(cfg.openrouter_fallback_enabled, true);
    assert.equal(cfg.ai_primary_provider, 'GEMINI');
  } finally {
    restoreSettings(snap);
  }
});

test('OpenRouter: chuyển đổi multimodal Gemini inlineData (ảnh + PDF) sang định dạng OpenRouter', () => {
  const msgs = aiProvider.convertContentsToOpenRouterMessages([
    { text: 'Đọc báo giá này' },
    { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } },
    { inlineData: { mimeType: 'application/pdf', data: 'JVBERi0xLjQ=' } }
  ], 'Bạn là trợ lý ERP');

  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].role, 'system');
  assert.equal(msgs[1].role, 'user');
  assert.ok(Array.isArray(msgs[1].content));
  assert.equal(msgs[1].content[0].type, 'text');
  assert.equal(msgs[1].content[1].type, 'image_url');
  assert.match(msgs[1].content[1].image_url.url, /^data:image\/png;base64,/);
  assert.equal(msgs[1].content[2].type, 'file');
  assert.match(msgs[1].content[2].file.file_data, /^data:application\/pdf;base64,/);
});

test('OpenRouter Fallback: tự động chuyển sang OpenRouter khi Gemini Free lỗi 429 / Free Tier', async () => {
  const snap = snapshotSettings();
  const origFetch = global.fetch;
  try {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('gemini_api_key', 'fake-gemini-key')").run();
    aiProvider.saveOpenRouterConfig({
      openrouter_api_key: 'sk-or-v1-mock-key',
      openrouter_model: 'google/gemini-2.5-flash',
      openrouter_fallback_enabled: true,
      ai_primary_provider: 'GEMINI'
    });

    let calledUrl = '';
    let authHeader = '';
    global.fetch = async (url, opts) => {
      calledUrl = String(url);
      authHeader = opts?.headers?.Authorization || '';
      return {
        ok: true,
        status: 200,
        json: async () => ({
          model: 'google/gemini-2.5-flash',
          choices: [{ message: { content: 'Trả lời thành công từ OpenRouter!' } }]
        })
      };
    };

    const res = await aiProvider.generateTextWithFallback({
      prompt: 'Xin chào',
      geminiRunner: async () => {
        throw new Error('429 RESOURCE_EXHAUSTED: Free Tier limit = 0');
      }
    });

    assert.equal(calledUrl, aiProvider.OPENROUTER_API_URL);
    assert.equal(authHeader, 'Bearer sk-or-v1-mock-key');
    assert.equal(res.provider, 'OPENROUTER');
    assert.equal(res.fallback_from_gemini, true);
    assert.equal(res.text, 'Trả lời thành công từ OpenRouter!');
  } finally {
    global.fetch = origFetch;
    restoreSettings(snap);
  }
});

test('OpenRouter Primary: khi chọn ưu tiên OpenRouter thì bỏ qua Gemini và gọi thẳng OpenRouter', async () => {
  const snap = snapshotSettings();
  const origFetch = global.fetch;
  try {
    aiProvider.saveOpenRouterConfig({
      openrouter_api_key: 'sk-or-v1-primary-key',
      openrouter_model: 'deepseek/deepseek-chat-v3-0324',
      ai_primary_provider: 'OPENROUTER'
    });

    let geminiCalled = false;
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        model: 'deepseek/deepseek-chat-v3-0324',
        choices: [{ message: { content: '{"ok":true}' } }]
      })
    });

    const res = await aiProvider.generateTextWithFallback({
      prompt: 'Test primary',
      jsonMode: true,
      geminiRunner: async () => {
        geminiCalled = true;
        return 'should-not-run';
      }
    });

    assert.equal(geminiCalled, false);
    assert.equal(res.provider, 'OPENROUTER');
    assert.equal(res.model, 'deepseek/deepseek-chat-v3-0324');
    assert.equal(res.text, '{"ok":true}');
  } finally {
    global.fetch = origFetch;
    restoreSettings(snap);
  }
});

test('OpenRouter Image: giải mã dữ liệu ảnh base64 từ OpenRouter thành công', async () => {
  const origFetch = global.fetch;
  try {
    const sampleB64 = Buffer.from('fake-png-bytes').toString('base64');
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          message: {
            images: [{ image_url: { url: `data:image/png;base64,${sampleB64}` } }]
          }
        }]
      })
    });

    const img = await aiProvider.callOpenRouterImage({
      prompt: 'Studio photo of printed flyers',
      apiKey: 'sk-or-v1-img-key',
      model: 'google/gemini-2.5-flash-image-preview'
    });

    assert.equal(img.provider, 'OPENROUTER');
    assert.equal(img.mimeType, 'image/png');
    assert.equal(img.buffer.toString('utf8'), 'fake-png-bytes');
  } finally {
    global.fetch = origFetch;
  }
});
