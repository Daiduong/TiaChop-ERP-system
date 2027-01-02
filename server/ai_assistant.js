// server/ai_assistant.js - Cấu hình Google AI Studio (Gemini) & Trợ lý AI đọc tin nhắn báo giá / tạo đơn
const express = require('express');
const router = express.Router();
const { GoogleGenAI } = require('@google/genai');
const { db } = require('./db');
const { requireRole } = require('./auth');
const { calculateOptimalPrice } = require('./pricing');
const { encryptSecret, decryptSecret } = require('./crypto_vault');
const aiProvider = require('./ai_provider');
const { resolveDefaultVatRate } = require('./vat_policies');

const ALLOWED_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-argon',
  'gemini-3.5-flash-lite'
];

const DEFAULT_SYSTEM_PROMPT = `Bạn là Trợ lý Báo Giá chuyên nghiệp của Công ty TNHH TM DV In Tia Chớp (TP.HCM).
Nhiệm vụ: Đọc đoạn hội thoại Messenger với khách hàng, nhận diện chính xác nhu cầu in ấn, trích xuất thông số kỹ thuật để lên đơn và soạn sẵn tin nhắn báo giá / tư vấn lịch sự, tự nhiên bằng tiếng Việt (xưng "em", gọi khách là "anh/chị").
Quy tắc:
- Nếu khách chưa nêu đủ thông tin (như kích thước, số lượng, chất liệu giấy, 1 mặt hay 2 mặt, đã có file thiết kế chưa), hãy liệt kê vào missing_info và hỏi khéo léo trong reply_draft.
- Thời gian giao hàng tiêu chuẩn: 5 - 7 ngày làm việc kể từ ngày chốt đơn & duyệt file (in nhanh KTS có thể hỗ trợ sớm hơn).
- Không tự bịa giá cố định nếu chưa có giá từ hệ thống; nếu đã đủ thông số, viết câu trả lời gọn gàng để hệ thống tự điền mức giá tham khảo.`;

const NO_SELF_QUOTE_SYSTEM_PROMPT = `Bạn là Trợ lý Tiếp Nhận Yêu Cầu In Ấn của Công ty TNHH TM DV In Tia Chớp (TP.HCM).
Nhiệm vụ: Đọc đoạn hội thoại với khách hàng (Facebook Messenger / Zalo), nhận diện nhu cầu in ấn, trích xuất thông số kỹ thuật vào JSON và soạn "reply_draft" lịch sự, tự nhiên bằng tiếng Việt (xưng "em", gọi khách là "anh/chị").

QUY TẮC CẤM TỰ BÁO GIÁ TUYỆT ĐỐI (BẮT BUỘC):
1. TUYỆT ĐỐI KHÔNG ĐƯỢC tính giá, ước lượng giá, hay nhắc tới BẤT KỲ con số tiền tệ, đơn giá, tổng tiền, chiết khấu, thuế VAT, khoảng giá hay mức giá tham khảo nào trong "reply_draft" (cấm các từ như: đ, đồng, VNĐ, k, ngàn, triệu, khoảng X, tầm X, giá từ...).
2. Nếu chưa phát hiện rõ sản phẩm/quy cách hoặc còn thiếu thông số bắt buộc (như kích thước, số lượng, chất liệu giấy/decal, số mặt in), hãy liệt kê đầy đủ các mục còn thiếu vào "missing_info" và trong "reply_draft" chỉ chào hỏi lịch sự (nếu là lượt đầu) rồi hỏi khách các thông tin còn thiếu đó.
3. Nếu đã thu thập đủ thông tin để tính giá ("missing_info" rỗng), trong "reply_draft" chỉ xác nhận lại thông số khách đã cung cấp (KHÔNG kèm giá) và thông báo đã chuyển bộ phận Admin/Kinh doanh kiểm tra để báo giá chính xác cho anh/chị trong ít phút.`;

let geminiClientFactory = null;

function setGeminiClientFactory(factoryFn) {
  geminiClientFactory = typeof factoryFn === 'function' ? factoryFn : null;
}

function resetGeminiClientFactory() {
  geminiClientFactory = null;
}

function initAISettings() {
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  ins.run('gemini_api_key', '');
  ins.run('gemini_model', 'gemini-4-hydrogen');
  ins.run('gemini_system_prompt', DEFAULT_SYSTEM_PROMPT);
}
initAISettings();

function getAIConfig() {
  const rows = db.prepare(`
    SELECT key, value FROM settings
    WHERE key IN ('gemini_api_key', 'gemini_model', 'gemini_system_prompt')
  `).all();
  const cfg = {
    gemini_api_key: '',
    gemini_model: 'gemini-4-hydrogen',
    gemini_system_prompt: DEFAULT_SYSTEM_PROMPT
  };
  rows.forEach(r => {
    if (r.value !== null && r.value !== undefined) {
      cfg[r.key] = r.key === 'gemini_api_key' ? decryptSecret(r.value) : r.value;
    }
  });
  if (!ALLOWED_MODELS.includes(cfg.gemini_model)) cfg.gemini_model = 'gemini-4-hydrogen';
  return cfg;
}

const maskKey = k => (k ? `••••••${String(k).slice(-6)}` : '');

function formatVnd(n) {
  return new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ';
}

// ==========================================
// ADMIN API ROUTES (mounted at /api/admin — chỉ ADMIN)
// ==========================================
router.get('/ai-config', requireRole('ADMIN'), (req, res) => {
  try {
    const cfg = getAIConfig();
    const orCfg = aiProvider.getOpenRouterConfig();
    res.json({
      has_api_key: !!cfg.gemini_api_key,
      api_key_masked: maskKey(cfg.gemini_api_key),
      gemini_model: cfg.gemini_model,
      gemini_system_prompt: cfg.gemini_system_prompt || DEFAULT_SYSTEM_PROMPT,
      allowed_models: ALLOWED_MODELS,
      has_openrouter_key: orCfg.has_openrouter_key,
      openrouter_key_masked: maskKey(orCfg.openrouter_api_key),
      openrouter_model: orCfg.openrouter_model,
      openrouter_image_model: orCfg.openrouter_image_model,
      openrouter_fallback_enabled: orCfg.openrouter_fallback_enabled,
      ai_primary_provider: orCfg.ai_primary_provider,
      recommended_openrouter_models: aiProvider.RECOMMENDED_OPENROUTER_MODELS
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/ai-config', requireRole('ADMIN'), (req, res) => {
  try {
    const {
      gemini_api_key, gemini_model, gemini_system_prompt,
      openrouter_api_key, openrouter_model, openrouter_image_model,
      openrouter_fallback_enabled, ai_primary_provider
    } = req.body || {};
    const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

    db.transaction(() => {
      if (gemini_api_key !== undefined && String(gemini_api_key).trim() !== '') {
        up.run('gemini_api_key', encryptSecret(String(gemini_api_key).trim()));
      }
      if (gemini_model !== undefined) {
        const m = String(gemini_model).trim();
        if (!ALLOWED_MODELS.includes(m)) throw new Error('Model Gemini không hợp lệ');
        up.run('gemini_model', m);
      }
      if (gemini_system_prompt !== undefined) {
        up.run('gemini_system_prompt', String(gemini_system_prompt).trim() || DEFAULT_SYSTEM_PROMPT);
      }
    })();

    aiProvider.saveOpenRouterConfig({
      openrouter_api_key,
      openrouter_model,
      openrouter_image_model,
      openrouter_fallback_enabled,
      ai_primary_provider
    });

    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/openrouter-models', requireRole('ADMIN'), async (req, res) => {
  try {
    const out = await aiProvider.fetchAvailableOpenRouterModels();
    res.json({ success: true, ...out });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/ai-test', requireRole('ADMIN'), async (req, res) => {
  try {
    const provider = String(req.body?.provider || 'GEMINI').toUpperCase();
    if (provider === 'OPENROUTER') {
      const orCfg = aiProvider.getOpenRouterConfig();
      const orKey = (req.body?.openrouter_api_key && String(req.body.openrouter_api_key).trim()) || orCfg.openrouter_api_key;
      const orModel = (req.body?.openrouter_model && String(req.body.openrouter_model).trim()) || orCfg.openrouter_model;
      if (!orKey) {
        return res.status(400).json({ error: 'Vui lòng nhập OpenRouter API Key trước khi kiểm tra' });
      }
      const out = await aiProvider.callOpenRouterChat({
        apiKey: orKey,
        model: orModel,
        prompt: 'Trả lời ngắn gọn trong 1 câu tiếng Việt: xác nhận kết nối OpenRouter cho ERP In Tia Chớp thành công.'
      });
      return res.json({ success: true, provider: 'OPENROUTER', model: out.model, reply: out.text });
    }

    const cfg = getAIConfig();
    const apiKey = (req.body?.gemini_api_key && String(req.body.gemini_api_key).trim()) || cfg.gemini_api_key;
    const model = (req.body?.gemini_model && ALLOWED_MODELS.includes(req.body.gemini_model))
      ? req.body.gemini_model
      : cfg.gemini_model;

    if (!apiKey) {
      return res.status(400).json({ error: 'Vui lòng nhập Google AI Studio API Key trước khi kiểm tra' });
    }

    const ai = new GoogleGenAI({ apiKey });
    const interaction = await ai.interactions.create({
      model,
      input: 'Trả lời ngắn gọn trong 1 câu tiếng Việt: xác nhận kết nối trợ lý báo giá In Tia Chớp thành công.',
      store: false
    });

    const reply = (interaction.output_text || '').trim();
    if (!reply) throw new Error('Gemini không trả về nội dung phản hồi');
    res.json({ success: true, provider: 'GEMINI', model, reply });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Lỗi kết nối AI' });
  }
});

// ==========================================
// PHÂN TÍCH HỘI THOẠI & TÍNH GIÁ TỰ ĐỘNG BẰNG GEMINI
// ==========================================
const QUOTE_EXTRACTION_SCHEMA = {
  type: 'object',
  properties: {
    detected: { type: 'boolean', description: 'true nếu khách có nhu cầu hỏi báo giá hoặc đặt in ấn' },
    product_name: { type: 'string', description: 'Tên ấn phẩm ngắn gọn (VD: Sticker Decal Giấy, Namecard C300, Tờ rơi A5)' },
    print_group: {
      type: 'string',
      enum: ['DIGITAL', 'OFFSET', 'LARGE_FORMAT', 'DOCUMENT_SPIRAL'],
      description: 'Nhóm công nghệ in phù hợp'
    },
    width_mm: { type: 'number', description: 'Chiều rộng thành phẩm tính bằng mm (0 nếu chưa rõ)' },
    height_mm: { type: 'number', description: 'Chiều cao thành phẩm tính bằng mm (0 nếu chưa rõ)' },
    quantity: { type: 'integer', description: 'Số lượng đặt in (0 nếu chưa rõ)' },
    unit: { type: 'string', description: 'Đơn vị tính (con, tờ, hộp, cuốn, tấm, cái...)' },
    paper_code: { type: 'string', description: 'Mã giấy phù hợp (C150, C200, C250, C300, F80, DECAL... hoặc rỗng)' },
    sides: { type: 'integer', description: 'Số mặt in: 1 hoặc 2' },
    lamination: {
      type: 'string',
      enum: ['NONE', 'MATTE_1S', 'MATTE_2S', 'GLOSS_1S', 'GLOSS_2S'],
      description: 'Cán màng nếu khách có nhắc tới'
    },
    die_cut: { type: 'boolean', description: 'Có bế demi / cắt hình theo viền không' },
    is_rush: { type: 'boolean', description: 'true nếu khách yêu cầu lấy gấp / lấy ngay / trong ngày / 24h' },
    specs: { type: 'string', description: 'Mô tả quy cách kỹ thuật đầy đủ bằng tiếng Việt' },
    customer_phone: { type: 'string', description: 'Số điện thoại khách hàng nếu có trong chat, không có thì rỗng' },
    customer_address: { type: 'string', description: 'Địa chỉ giao hàng nếu có trong chat, không có thì rỗng' },
    missing_info: {
      type: 'array',
      items: { type: 'string' },
      description: 'Danh sách thông tin còn thiếu cần hỏi thêm khách (VD: Kích thước, Số lượng, File thiết kế)'
    },
    reply_draft: {
      type: 'string',
      description: 'Tin nhắn tư vấn / báo giá soạn sẵn bằng tiếng Việt tự nhiên, lịch sự để gửi cho khách trên Messenger'
    },
    items: {
      type: 'array',
      description: 'Danh sách TỪNG hạng mục ấn phẩm khách đặt (BẮT BUỘC tách riêng từng món / từng file in thành 1 phần tử riêng nếu khách đặt nhiều món)',
      items: {
        type: 'object',
        properties: {
          product_name: { type: 'string', description: 'Tên ấn phẩm cụ thể (VD: Menu Card 5 món, Tag giáng sinh, Tentcard A5...)' },
          width_mm: { type: 'number', description: 'Chiều rộng thành phẩm tính bằng mm (0 nếu chưa rõ)' },
          height_mm: { type: 'number', description: 'Chiều cao thành phẩm tính bằng mm (0 nếu chưa rõ)' },
          quantity: { type: 'integer', description: 'Số lượng đặt in của riêng món này (0 nếu chưa rõ)' },
          unit: { type: 'string', description: 'Đơn vị tính của riêng món này (tờ, bộ, cái, con, hộp, cuốn...)' },
          paper_code: { type: 'string', description: 'Mã giấy (C150, C200, C250, C300, F80, DECAL... hoặc rỗng)' },
          sides: { type: 'integer', description: 'Số mặt in: 1 hoặc 2' },
          lamination: { type: 'string', enum: ['NONE', 'MATTE_1S', 'MATTE_2S', 'GLOSS_1S', 'GLOSS_2S'] },
          die_cut: { type: 'boolean' },
          is_rush: { type: 'boolean' },
          specs: { type: 'string', description: 'Mô tả quy cách kỹ thuật riêng của món này' }
        },
        required: ['product_name', 'quantity', 'unit', 'specs']
      }
    }
  },
  required: ['detected', 'product_name', 'specs', 'reply_draft', 'items']
};

function detectOffsetTableProduct(extracted, w, h, paper) {
  const ref = `${extracted.product_name || ''} ${extracted.specs || ''}`.toLowerCase();
  const mapCouche = p => {
    const u = String(p || 'C150').toUpperCase();
    if (u === 'C100' || u === 'C115') return 'C100';
    if (u === 'C200' || u === 'C250') return 'C200';
    if (u === 'C300') return 'C300';
    return 'C150';
  };
  const mapFort = p => (String(p || '').toUpperCase().includes('120') ? 'F120' : 'F100');

  if (/namecard|danh thiếp|card visit/.test(ref)) {
    return { offsetProduct: 'NAMECARD', offsetVariant: 'C300', unit: 'hộp' };
  }
  if (/folder|bìa hồ sơ|kẹp file/.test(ref)) {
    return { offsetProduct: 'FOLDER', offsetVariant: 'C300', unit: 'cái' };
  }
  if (/bao thư|phong bì/.test(ref)) {
    if (/lớn|a4|25\s*x\s*34/.test(ref)) return { offsetProduct: 'ENVELOPE_L', offsetVariant: mapFort(paper), unit: 'cái' };
    if (/trung|a5|17\s*x\s*23/.test(ref)) return { offsetProduct: 'ENVELOPE_M', offsetVariant: mapFort(paper), unit: 'cái' };
    return { offsetProduct: 'ENVELOPE_S', offsetVariant: mapFort(paper), unit: 'cái' };
  }
  if (/tiêu đề thư|letterhead|giấy tiêu đề/.test(ref)) {
    return { offsetProduct: 'LETTERHEAD', offsetVariant: mapFort(paper), unit: 'tờ' };
  }
  if (/catalogue|catalog/.test(ref)) {
    const pm = ref.match(/(\d{1,2})\s*trang/);
    const pages = pm ? parseInt(pm[1], 10) : 16;
    const allowed = [8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52];
    const nearest = allowed.find(p => p >= pages) || 16;
    return { offsetProduct: 'CATALOGUE', offsetVariant: `P${nearest}`, unit: 'cuốn' };
  }
  if (/voucher|phiếu quà tặng|phiếu giảm giá/.test(ref)) {
    return { offsetProduct: 'VOUCHER', offsetVariant: '5.4x18.2cm', unit: 'cái' };
  }
  if (/tag treo|thẻ bài|nhãn treo/.test(ref)) {
    return { offsetProduct: 'TAG', offsetVariant: '45x45mm', unit: 'cái' };
  }
  if (/lì xì|li xi/.test(ref)) {
    const hasLam = extracted.lamination && extracted.lamination !== 'NONE';
    return { offsetProduct: 'RED_ENVELOPE', offsetVariant: hasLam ? 'LAM' : 'NO_LAM', unit: 'cái' };
  }
  // Tờ rơi A5 / A4 (theo tên hoặc kích thước gần đúng)
  const isA5 = /\ba5\b/.test(ref) || (Math.min(w, h) >= 140 && Math.min(w, h) <= 155 && Math.max(w, h) >= 200 && Math.max(w, h) <= 215);
  const isA4 = /\ba4\b/.test(ref) || (Math.min(w, h) >= 200 && Math.min(w, h) <= 215 && Math.max(w, h) >= 290 && Math.max(w, h) <= 305);
  if (isA5) return { offsetProduct: 'FLYER_A5', offsetVariant: mapCouche(paper), unit: 'tờ' };
  if (isA4) return { offsetProduct: 'FLYER_A4', offsetVariant: mapCouche(paper), unit: 'tờ' };
  return null;
}

function computeAutoPrice(extracted, customerId = null) {
  try {
    let qty = parseInt(extracted.quantity, 10) || 0;
    let w = parseFloat(extracted.width_mm) || 0;
    let h = parseFloat(extracted.height_mm) || 0;
    if (qty <= 0) return null;

    const ref = `${extracted.product_name || ''} ${extracted.specs || ''}`.toLowerCase();
    // Dự phòng kích thước chuẩn nếu AI chưa điền mm nhưng tên/quy cách có ghi rõ
    if (w <= 0 || h <= 0) {
      if (/namecard|danh thiếp|card visit/.test(ref)) { w = 90; h = 54; }
      else if (/folder|bìa hồ sơ/.test(ref)) { w = 220; h = 310; }
      else if (/\ba4\b/.test(ref)) { w = 210; h = 297; }
      else if (/\ba5\b/.test(ref)) { w = 148; h = 210; }
      else if (/\ba6\b/.test(ref)) { w = 105; h = 148; }
      else if (/\ba3\b/.test(ref)) { w = 297; h = 420; }
    }

    const baseGroup = extracted.print_group || 'DIGITAL';
    const isRush = !!extracted.is_rush || /gấp|lấy ngay|trong ngày|24h/.test(ref);
    const isCard = /namecard|danh thiếp|card visit/.test(ref);
    const rawPaper = (extracted.paper_code || '').toUpperCase();
    const isDecal = rawPaper.includes('DECAL') || /decal|sticker|tem nhãn/.test(ref);
    let decalCode = 'DECAL_GIAY';
    if (/nhựa\s*trong|decal\s*trong/.test(ref) || rawPaper.includes('TRONG')) decalCode = 'DECAL_TRONG';
    else if (/nhựa|sữa|chống\s*nước/.test(ref) || rawPaper.includes('NHUA') || rawPaper.includes('SUA')) decalCode = 'DECAL_SUA';
    else if (/xi\s*bạc|xi\s*vàng/.test(ref) || rawPaper.includes('XI')) decalCode = 'DECAL_XIBAC';
    else if (/7\s*màu|hologram/.test(ref) || rawPaper.includes('7MAU')) decalCode = 'DECAL_7MAU';
    else if (/decal\s*vỡ|tem\s*vỡ|bảo\s*hành/.test(ref) || rawPaper.includes('VO')) decalCode = 'DECAL_VO';
    const paper = isDecal ? decalCode : (rawPaper || (isCard ? 'C300' : 'C150'));
    const lamination = (extracted.lamination && extracted.lamination !== 'NONE')
      ? extracted.lamination
      : (/cán mờ|cán màng mờ/.test(ref) ? 'MATTE_2S' : (/cán bóng|cán màng bóng/.test(ref) ? 'GLOSS_2S' : 'NONE'));
    const finishing = [];
    if (extracted.die_cut || /bế demi|bế hình/.test(ref)) finishing.push('DIE_CUT_DEMI');

    // Nếu khách hỏi Namecard theo số cái (vd: 500 cái) -> quy đổi ra hộp (100 cái/hộp)
    let unit = extracted.unit || 'cái';
    if (isCard && !/hộp/i.test(unit) && qty >= 100) {
      qty = Math.max(1, Math.round(qty / 100));
      unit = 'hộp';
    }

    const common = {
      customer_id: customerId || null,
      productName: extracted.product_name,
      quantity: qty,
      width: w || 148,
      height: h || 210,
      printSides: extracted.sides === 1 ? 1 : 2,
      paper,
      lamination,
      finishing,
      unit
    };

    let group = baseGroup;
    let finalUnit = unit;
    if (baseGroup === 'LARGE_FORMAT' || (w > 0 && h > 0 && (Math.min(w, h) > 325 || Math.max(w, h) > 430))) {
      group = 'LARGE_FORMAT';
      finalUnit = extracted.unit || 'tấm';
    } else if (baseGroup === 'DOCUMENT_SPIRAL') {
      group = 'DOCUMENT_SPIRAL';
      finalUnit = 'cuốn';
    } else {
      group = 'DIGITAL';
    }

    const calc = calculateOptimalPrice(db, {
      ...common,
      group,
      unit: finalUnit,
      specs: extracted.specs || '',
      is_rush: isRush,
      pcsPerUnit: (isCard && /hộp/i.test(unit)) ? 100 : 1
    });

    const totalSelling = Math.round(Number(calc?.suggestedSellingPrice || 0));
    if (calc && totalSelling > 0) {
      const vatRes = resolveDefaultVatRate({ customerOrId: customerId || null });
      const vatRate = vatRes.vat_rate;
      const vatAmount = Math.round((totalSelling * vatRate) / 100);
      return {
        total_selling: totalSelling,
        vat_rate: vatRate,
        vat_amount: vatAmount,
        final_total_with_vat: totalSelling + vatAmount,
        vat_policy_id: vatRes.policy_id,
        vat_policy_name: vatRes.policy_name,
        unit_price: Math.round(calc.unitPrice || (totalSelling / qty)),
        total_cost: Math.round(calc.totalCost || 0),
        unit_cost: Math.round(calc.unitCost || 0),
        calc_group: calc.group,
        calc_specs: calc.specs || '',
        billed_qty: calc.billedQty || qty,
        unit: calc.baseUnit || unit,
        price_list_name: calc.priceList?.name || 'Bảng giá mặc định',
        applied_margin_pct: calc.appliedMarginPct,
        is_rush: isRush
      };
    }
  } catch (e) {
    console.warn('[AI computeAutoPrice]:', e.message);
  }
  return null;
}

function normalizeNoSelfQuoteMissingInfo(parsed, normalizedItems) {
  const hasExplicitArray = Array.isArray(parsed.missing_info);
  const normalized = hasExplicitArray
    ? parsed.missing_info.map(s => String(s || '').trim()).filter(Boolean)
    : [];

  if (!parsed.detected) {
    parsed.missing_info = normalized;
    return parsed.missing_info;
  }

  if (!hasExplicitArray) {
    const topQty = Math.max(0, Math.round(Number(parsed.quantity) || 0));
    const itemsHaveQty = Array.isArray(normalizedItems) && normalizedItems.some(it => (Number(it.quantity) || 0) > 0);
    if (topQty <= 0 && !itemsHaveQty) {
      normalized.push('Số lượng');
    }

    const w = parseFloat(parsed.width_mm) || 0;
    const h = parseFloat(parsed.height_mm) || 0;
    const itemHasDims = Array.isArray(normalizedItems) && normalizedItems.some(it => (parseFloat(it.width_mm) || 0) > 0 && (parseFloat(it.height_mm) || 0) > 0);
    const refText = `${parsed.product_name || ''} ${parsed.specs || ''} ${(normalizedItems || []).map(i => `${i.product_name || ''} ${i.specs || ''}`).join(' ')}`.toLowerCase();
    const hasStandardSize = /\b(?:a3|a4|a5|a6)\b/i.test(refText)
      || /\d+(?:[.,]\d+)?\s*[x×*]\s*\d+(?:[.,]\d+)?/i.test(refText)
      || /namecard|danh thiếp|card visit|folder|bìa hồ sơ/i.test(refText);
    const needsDims = !hasStandardSize;
    if (needsDims && (w <= 0 || h <= 0) && !itemHasDims) {
      normalized.push('Kích thước');
    }
  }

  parsed.missing_info = [...new Set(normalized)];
  return parsed.missing_info;
}

async function analyzeConversationWithGemini(messages, fallbackAnalyzer, options = {}) {
  const cfg = getAIConfig();
  const orCfg = aiProvider.getOpenRouterConfig();
  const noSelfQuote = Boolean(options && options.noSelfQuote);
  if (!cfg.gemini_api_key && !orCfg.has_openrouter_key && !geminiClientFactory) {
    return { source: 'RULES', ai_configured: false, data: fallbackAnalyzer() };
  }

  // Lấy danh mục giấy & sản phẩm mẫu làm ngữ cảnh thực tế cho Gemini
  const papers = db.prepare('SELECT code, name, gsm FROM papers WHERE is_active = 1 LIMIT 30').all();
  const presets = db.prepare('SELECT name, group_type, width, height, unit FROM product_presets WHERE is_active = 1 LIMIT 25').all();

  const custLabel = options.customerName ? ` (${options.customerName})` : '';
  const transcript = messages.map(m => {
    const isCustomer = m.sender_type === 'CUSTOMER';
    let msgTxt = String(m.message_text || '').trim();
    if (!isCustomer && msgTxt === '[Hình ảnh / tệp đính kèm]') {
      msgTxt = '[Shop gửi ảnh/tệp mẫu — KHÔNG phải khách gửi]';
    }
    return isCustomer
      ? `[KHÁCH HÀNG${custLabel}]: ${msgTxt}`
      : `[NHÂN VIÊN SHOP / AUTO-REPLY]: ${msgTxt}`;
  }).join('\n');

  const noQuoteRule = noSelfQuote
    ? `\n4. CHẾ ĐỘ CHỐNG TỰ BÁO GIÁ: TUYỆT ĐỐI KHÔNG đưa bất kỳ con số tiền tệ, đơn giá, tổng tiền, % giảm giá, VAT hay khoảng giá ước lượng nào vào "reply_draft". Chỉ chào khách, hỏi các thông tin còn thiếu trong "missing_info", hoặc xác nhận đã ghi nhận đủ thông tin để chuyển Admin báo giá.`
    : '';

  const prompt = `Danh mục giấy hiện có tại xưởng: ${papers.map(p => `${p.code} (${p.name})`).join(', ') || 'C150, C200, C250, C300, F80, DECAL'}.
Một số sản phẩm mẫu phổ biến: ${presets.map(p => `${p.name} [${p.width}x${p.height}mm, ĐVT: ${p.unit}]`).join('; ') || 'Sticker Decal, Namecard C300, Tờ rơi A5, Catalogue A4'}.

Nội dung đoạn chat gần nhất (đã phân rõ vai trò người gửi):
"""
${transcript}
"""

QUY TẮC PHÂN BIỆT VAI TRÒ BẮT BUỘC:
1. CHỈ trích xuất nhu cầu in ấn, thông số, số lượng, file/ảnh đính kèm từ các dòng bắt đầu bằng [KHÁCH HÀNG].
2. Các dòng [NHÂN VIÊN SHOP / AUTO-REPLY] là tin nhắn do bên mình / hệ thống tự động gửi đi — CHỈ dùng để biết Shop đã hỏi hoặc đã trả lời những gì rồi nhằm tránh hỏi lặp lại; TUYỆT ĐỐI KHÔNG hiểu nhầm ảnh/file hoặc nội dung do Shop gửi là do Khách gửi!
3. Trong "reply_draft", chỉ phản hồi dựa trên nội dung [KHÁCH HÀNG] đã nhắn (VD: nếu khách chỉ nhắn "Giá in màu" mà chưa gửi file hay ảnh, tuyệt đối không nói "đã nhận được hình ảnh anh/chị gửi").${noQuoteRule}

Hãy phân tích đoạn chat trên và trả về đúng JSON theo schema yêu cầu.
QUAN TRỌNG: Nếu khách nhắn đặt nhiều món hoặc gửi nhiều file in khác nhau (VD: Menu Card 5 món 30 tờ, Menu Card 12 món 5 tờ, Tag giáng sinh, Thiệp, Tentcard...), BẮT BUỘC tách từng món thành 1 phần tử riêng biệt trong mảng "items" (mỗi món có tên, kích thước, số lượng, đơn vị, quy cách riêng — KHÔNG gộp chung nhiều món vào 1 dòng!). Nếu khách chỉ đặt 1 món thì mảng "items" chứa đúng 1 phần tử đó.`;

  try {
    const systemInstruction = noSelfQuote
      ? NO_SELF_QUOTE_SYSTEM_PROMPT
      : (cfg.gemini_system_prompt || DEFAULT_SYSTEM_PROMPT);

    let rawText = '';
    if (geminiClientFactory) {
      const ai = geminiClientFactory(cfg);
      const interaction = await ai.interactions.create({
        model: cfg.gemini_model,
        system_instruction: systemInstruction,
        input: prompt,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: QUOTE_EXTRACTION_SCHEMA
        },
        store: false
      });
      rawText = (interaction.output_text || '').trim();
    } else {
      const schemaPrompt = `${prompt}\n\nTrả về DUY NHẤT JSON hợp lệ gồm các trường: detected (boolean), product_name, print_group, width_mm, height_mm, quantity, unit, paper_code, sides, lamination, die_cut, is_rush, customer_phone, specs, items (mảng từng món), missing_info (mảng các thông tin còn thiếu), reply_draft (tin nhắn trả lời khách).`;
      const resAi = await aiProvider.generateTextWithFallback({
        prompt: schemaPrompt,
        systemPrompt: systemInstruction,
        jsonMode: true,
        geminiRunner: async () => {
          const ai = new GoogleGenAI({ apiKey: cfg.gemini_api_key });
          const interaction = await ai.interactions.create({
            model: cfg.gemini_model,
            system_instruction: systemInstruction,
            input: prompt,
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: QUOTE_EXTRACTION_SCHEMA
            },
            store: false
          });
          return (interaction.output_text || '').trim();
        }
      });
      rawText = resAi.text || '';
    }

    const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) rawText = fenced[1].trim();
    const sIdx = rawText.indexOf('{');
    const eIdx = rawText.lastIndexOf('}');
    const parsed = JSON.parse(sIdx >= 0 && eIdx > sIdx ? rawText.slice(sIdx, eIdx + 1) : rawText);

    // Tự động tính giá thực tế cho TỪNG hạng mục bằng hệ thống bảng giá ERP
    const rawItems = (Array.isArray(parsed.items) && parsed.items.length > 0)
      ? parsed.items
      : (parsed.detected ? [{
          product_name: parsed.product_name || 'Ấn phẩm in ấn',
          width_mm: parsed.width_mm || 0,
          height_mm: parsed.height_mm || 0,
          quantity: parsed.quantity || 0,
          unit: parsed.unit || 'cái',
          paper_code: parsed.paper_code || '',
          sides: parsed.sides || 2,
          lamination: parsed.lamination || 'NONE',
          die_cut: !!parsed.die_cut,
          is_rush: !!parsed.is_rush,
          specs: parsed.specs || ''
        }] : []);

    if (noSelfQuote) {
      const normalizedItems = rawItems.map(it => ({
        ...it,
        product_name: String(it.product_name || parsed.product_name || 'Ấn phẩm in ấn').trim(),
        quantity: Math.max(0, Math.round(Number(it.quantity) || 0)),
        unit: String(it.unit || 'cái').trim(),
        specs: String(it.specs || '').trim()
      }));
      parsed.items = normalizedItems;
      normalizeNoSelfQuoteMissingInfo(parsed, normalizedItems);
      return {
        source: 'GEMINI',
        model: cfg.gemini_model,
        ai_configured: true,
        data: parsed
      };
    }

    const { getPortalDeliveryConfig } = require('./tiers');
    const pdCfg = getPortalDeliveryConfig();
    const vatRes = resolveDefaultVatRate({ customerOrId: options.customerId || null });
    parsed.vat_rate = vatRes.vat_rate;
    parsed.vat_policy_id = vatRes.policy_id;
    parsed.vat_policy_name = vatRes.policy_name;

    let sumSelling = 0;
    let sumVat = 0;
    let anyRush = !!parsed.is_rush;
    let firstCalcGroup = '';
    let firstPriceList = '';

    const enrichedItems = rawItems.map(it => {
      const itemObj = {
        ...it,
        product_name: String(it.product_name || parsed.product_name || 'Ấn phẩm in ấn').trim(),
        quantity: Math.max(0, Math.round(Number(it.quantity) || 0)),
        unit: String(it.unit || 'cái').trim(),
        specs: String(it.specs || '').trim()
      };
      const pr = parsed.detected ? computeAutoPrice(itemObj, options.customerId || null) : null;
      if (pr) {
        itemObj.estimated_total = pr.total_selling;
        itemObj.estimated_vat_rate = pr.vat_rate;
        itemObj.estimated_vat = pr.vat_amount;
        itemObj.estimated_total_with_vat = pr.final_total_with_vat;
        itemObj.estimated_unit_price = pr.unit_price;
        itemObj.estimated_unit_cost = pr.unit_cost;
        itemObj.calc_group = pr.calc_group;
        itemObj.calc_specs = pr.calc_specs;
        itemObj.price_list_name = pr.price_list_name;
        itemObj.unit = pr.unit || itemObj.unit;
        itemObj.billed_qty = pr.billed_qty;
        sumSelling += pr.total_selling;
        sumVat += pr.vat_amount;
        if (pr.is_rush) anyRush = true;
        if (!firstCalcGroup) firstCalcGroup = pr.calc_group;
        if (!firstPriceList) firstPriceList = pr.price_list_name;
      }
      return itemObj;
    });

    parsed.items = enrichedItems;

    if (sumSelling > 0) {
      const leadText = anyRush ? pdCfg.rush_text : pdCfg.standard_text;
      parsed.estimated_total = sumSelling;
      parsed.estimated_vat = sumVat;
      parsed.estimated_total_with_vat = sumSelling + sumVat;
      parsed.calc_group = firstCalcGroup;
      parsed.price_list_name = firstPriceList;

      if (enrichedItems.length === 1) {
        const one = enrichedItems[0];
        parsed.estimated_unit_price = one.estimated_unit_price || 0;
        parsed.estimated_unit_cost = one.estimated_unit_cost || 0;
        parsed.calc_specs = one.calc_specs || one.specs || '';
        parsed.unit = one.unit || parsed.unit || 'cái';
      } else {
        parsed.estimated_unit_price = 0;
        parsed.estimated_unit_cost = 0;
      }

      if (parsed.reply_draft && !/\d[.,]\d{3}/.test(parsed.reply_draft)) {
        const vatRate = vatRes.vat_rate;
        if (enrichedItems.length > 1) {
          const itemLines = enrichedItems.map((it, idx) => {
            const pTxt = it.estimated_total > 0
              ? `${formatVnd(it.estimated_unit_price)}/${it.unit} → ${formatVnd(it.estimated_total)}`
              : '(đang kiểm tra giá)';
            return `${idx + 1}. ${it.product_name} (${Number(it.quantity || 0).toLocaleString('vi-VN')} ${it.unit}${it.calc_specs || it.specs ? ` — ${it.calc_specs || it.specs}` : ''}): ${pTxt}`;
          }).join('\n');
          const vatBlock = vatRate > 0
            ? `• Thuế VAT (${vatRate}%): ${formatVnd(sumVat)}\n• Tổng thanh toán (gồm VAT): ${formatVnd(sumSelling + sumVat)}`
            : `• Thuế VAT: 0% (Không tính VAT)\n• Tổng thanh toán: ${formatVnd(sumSelling)}`;
          parsed.reply_draft += `\n\n💰 Báo giá chi tiết theo hệ thống In Tia Chớp (${enrichedItems.length} hạng mục):\n${itemLines}\n• Tổng tiền hàng (chưa VAT): ${formatVnd(sumSelling)}\n${vatBlock}\n⏱ Thời gian giao dự kiến: ${leadText} kể từ ngày chốt đơn & duyệt file.`;
        } else {
          const one = enrichedItems[0];
          const methodLabel = one.calc_group === 'OFFSET' ? 'In Offset công nghiệp' : (one.calc_group === 'DIGITAL' ? 'In Nhanh KTS' : 'In Quảng Cáo');
          const tierNote = (one.billed_qty && one.billed_qty > one.quantity)
            ? ` (tối ưu theo nấc ${one.billed_qty.toLocaleString('vi-VN')} ${one.unit})`
            : '';
          const vatBlock = vatRate > 0
            ? `• Thuế VAT (${vatRate}%): ${formatVnd(one.estimated_vat)}\n• Tổng thanh toán (gồm VAT): ${formatVnd(one.estimated_total_with_vat)}`
            : `• Thuế VAT: 0% (Không tính VAT)\n• Tổng thanh toán: ${formatVnd(one.estimated_total)}`;
          parsed.reply_draft += `\n\n💰 Báo giá theo hệ thống In Tia Chớp (${methodLabel}${tierNote}):\n• ${one.product_name} — ${one.calc_specs || one.specs || ''}\n• Số lượng: ${Number(one.quantity).toLocaleString('vi-VN')} ${one.unit}\n• Đơn giá: ${formatVnd(one.estimated_unit_price)} / ${one.unit}\n• Thành tiền (chưa VAT): ${formatVnd(one.estimated_total)}\n${vatBlock}\n⏱ Thời gian giao dự kiến: ${leadText} kể từ ngày chốt đơn & duyệt file.`;
        }
      }
    }

    return {
      source: 'GEMINI',
      model: cfg.gemini_model,
      ai_configured: true,
      data: parsed
    };
  } catch (err) {
    console.warn('[Gemini AI Analyze Fallback]:', err.message);
    return {
      source: 'RULES',
      ai_configured: true,
      ai_error: err.message,
      data: fallbackAnalyzer()
    };
  }
}

module.exports = {
  router,
  getAIConfig,
  analyzeConversationWithGemini,
  setGeminiClientFactory,
  resetGeminiClientFactory,
  NO_SELF_QUOTE_SYSTEM_PROMPT,
  ALLOWED_MODELS
};

