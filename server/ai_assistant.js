// server/ai_assistant.js - Cấu hình Google AI Studio (Gemini) & Trợ lý AI đọc tin nhắn báo giá / tạo đơn
const express = require('express');
const router = express.Router();
const { GoogleGenAI } = require('@google/genai');
const { db } = require('./db');
const { requireRole } = require('./auth');
const { calculatePrice } = require('./pricing');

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
  rows.forEach(r => { if (r.value !== null && r.value !== undefined) cfg[r.key] = r.value; });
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
    res.json({
      has_api_key: !!cfg.gemini_api_key,
      api_key_masked: maskKey(cfg.gemini_api_key),
      gemini_model: cfg.gemini_model,
      gemini_system_prompt: cfg.gemini_system_prompt || DEFAULT_SYSTEM_PROMPT,
      allowed_models: ALLOWED_MODELS
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/ai-config', requireRole('ADMIN'), (req, res) => {
  try {
    const { gemini_api_key, gemini_model, gemini_system_prompt } = req.body || {};
    const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

    db.transaction(() => {
      if (gemini_api_key !== undefined && String(gemini_api_key).trim() !== '') {
        up.run('gemini_api_key', String(gemini_api_key).trim());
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

    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/ai-test', requireRole('ADMIN'), async (req, res) => {
  try {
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
    res.json({ success: true, model, reply });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Lỗi kết nối Google AI Studio' });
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
    }
  },
  required: ['detected', 'product_name', 'specs', 'reply_draft']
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
    const paper = isDecal ? 'DECAL' : (rawPaper || (isCard ? 'C300' : 'C150'));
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

    let calc = null;
    if (baseGroup === 'LARGE_FORMAT' || (w > 0 && h > 0 && (Math.min(w, h) > 325 || Math.max(w, h) > 430))) {
      calc = calculatePrice(db, { ...common, group: 'LARGE_FORMAT', unit: extracted.unit || 'tấm' });
    } else if (baseGroup === 'DOCUMENT_SPIRAL') {
      calc = calculatePrice(db, { ...common, group: 'DOCUMENT_SPIRAL', unit: 'cuốn' });
    } else if (isDecal || isRush) {
      // Decal hoặc Lấy gấp -> In Nhanh KTS
      calc = calculatePrice(db, {
        ...common,
        group: 'DIGITAL',
        pcsPerUnit: (isCard && /hộp/i.test(unit)) ? 100 : 1
      });
    } else {
      // Giao tiêu chuẩn: tính song song In Nhanh KTS và In Offset (kể cả bảng giá In Thành Danh + mức lời từng hạng mục)
      // Phương án nào giá tốt hơn thì tự động lấy y hệt /portal và ERP Tính Giá!
      let calcDig = null;
      try {
        calcDig = calculatePrice(db, {
          ...common,
          group: 'DIGITAL',
          pcsPerUnit: (isCard && /hộp/i.test(unit)) ? 100 : 1
        });
      } catch (e) { /* ignore */ }

      let calcOff = null;
      try {
        const offMatch = detectOffsetTableProduct(extracted, w, h, paper);
        const offInput = offMatch
          ? { ...common, group: 'OFFSET', offsetProduct: offMatch.offsetProduct, offsetVariant: offMatch.offsetVariant, unit: offMatch.unit }
          : { ...common, group: 'OFFSET', colorsFront: 4, colorsBack: extracted.sides === 1 ? 0 : 4 };
        calcOff = calculatePrice(db, offInput);
      } catch (e) { /* ignore */ }

      if (calcOff && (!calcDig || Number(calcOff.suggestedSellingPrice) <= Number(calcDig.suggestedSellingPrice))) {
        calc = calcOff;
      } else {
        calc = calcDig || calcOff;
      }
    }

    const totalSelling = Math.round(Number(calc?.suggestedSellingPrice || 0));
    if (calc && totalSelling > 0) {
      const vatAmount = Math.round(totalSelling * 0.08);
      return {
        total_selling: totalSelling,
        vat_amount: vatAmount,
        final_total_with_vat: totalSelling + vatAmount,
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

async function analyzeConversationWithGemini(messages, fallbackAnalyzer, options = {}) {
  const cfg = getAIConfig();
  if (!cfg.gemini_api_key) {
    return { source: 'RULES', ai_configured: false, data: fallbackAnalyzer() };
  }

  // Lấy danh mục giấy & sản phẩm mẫu làm ngữ cảnh thực tế cho Gemini
  const papers = db.prepare('SELECT code, name, gsm FROM papers WHERE is_active = 1 LIMIT 30').all();
  const presets = db.prepare('SELECT name, group_type, width, height, unit FROM product_presets WHERE is_active = 1 LIMIT 25').all();

  const transcript = messages.map(m => {
    const role = m.sender_type === 'CUSTOMER' ? 'Khách' : 'Shop';
    return `${role}: ${m.message_text || ''}`;
  }).join('\n');

  const prompt = `Danh mục giấy hiện có tại xưởng: ${papers.map(p => `${p.code} (${p.name})`).join(', ') || 'C150, C200, C250, C300, F80, DECAL'}.
Một số sản phẩm mẫu phổ biến: ${presets.map(p => `${p.name} [${p.width}x${p.height}mm, ĐVT: ${p.unit}]`).join('; ') || 'Sticker Decal, Namecard C300, Tờ rơi A5, Catalogue A4'}.

Nội dung đoạn chat gần nhất với khách hàng:
"""
${transcript}
"""

Hãy phân tích đoạn chat trên và trả về đúng JSON theo schema yêu cầu.`;

  try {
    const ai = new GoogleGenAI({ apiKey: cfg.gemini_api_key });
    const interaction = await ai.interactions.create({
      model: cfg.gemini_model,
      system_instruction: cfg.gemini_system_prompt || DEFAULT_SYSTEM_PROMPT,
      input: prompt,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: QUOTE_EXTRACTION_SCHEMA
      },
      store: false
    });

    const rawText = (interaction.output_text || '').trim();
    const parsed = JSON.parse(rawText);

    // Tự động tính giá thực tế bằng hệ thống bảng giá ERP (so sánh KTS vs Offset + bảng giá riêng KH + mức lời từng hạng mục)
    const pricing = parsed.detected ? computeAutoPrice(parsed, options.customerId || null) : null;
    if (pricing) {
      const { getPortalDeliveryConfig } = require('./tiers');
      const pdCfg = getPortalDeliveryConfig();
      const leadText = pricing.is_rush ? pdCfg.rush_text : pdCfg.standard_text;
      const methodLabel = pricing.calc_group === 'OFFSET' ? 'In Offset công nghiệp' : (pricing.calc_group === 'DIGITAL' ? 'In Nhanh KTS' : 'In Quảng Cáo');
      const u = pricing.unit || parsed.unit || 'cái';

      parsed.estimated_total = pricing.total_selling;
      parsed.estimated_vat = pricing.vat_amount;
      parsed.estimated_total_with_vat = pricing.final_total_with_vat;
      parsed.estimated_unit_price = pricing.unit_price;
      parsed.estimated_unit_cost = pricing.unit_cost;
      parsed.calc_group = pricing.calc_group;
      parsed.calc_specs = pricing.calc_specs;
      parsed.price_list_name = pricing.price_list_name;
      parsed.unit = u;

      // Bổ sung bảng giá chính xác từ hệ thống ERP vào tin nhắn báo giá soạn sẵn
      if (parsed.reply_draft && !/\d[.,]\d{3}/.test(parsed.reply_draft)) {
        const tierNote = (pricing.billed_qty && pricing.billed_qty > parsed.quantity)
          ? ` (tối ưu theo nấc ${pricing.billed_qty.toLocaleString('vi-VN')} ${u})`
          : '';
        parsed.reply_draft += `\n\n💰 Báo giá theo hệ thống In Tia Chớp (${methodLabel}${tierNote}):\n• ${parsed.product_name} — ${pricing.calc_specs || parsed.specs || ''}\n• Số lượng: ${Number(parsed.quantity).toLocaleString('vi-VN')} ${u}\n• Đơn giá: ${formatVnd(pricing.unit_price)} / ${u}\n• Thành tiền (chưa VAT): ${formatVnd(pricing.total_selling)}\n• Thuế VAT (8%): ${formatVnd(pricing.vat_amount)}\n• Tổng thanh toán (gồm VAT): ${formatVnd(pricing.final_total_with_vat)}\n⏱ Thời gian giao dự kiến: ${leadText} kể từ ngày chốt đơn & duyệt file.`;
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
  ALLOWED_MODELS
};

