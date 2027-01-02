// server/sales_ai.js - Đội Sales AI Tự Vận Hành (GĐ1 Pipeline & Lead Scoring + GĐ2 Follow-Up & KPI + GĐ3 Closed-Loop Playbooks)
const express = require('express');
const { GoogleGenAI } = require('@google/genai');
const { db } = require('./db');
const { calculateOptimalPrice } = require('./pricing');
const { decryptSecret } = require('./crypto_vault');
const { logAudit } = require('./audit');
const { buildVietQrInfo } = require('./autopilot');
const { requireRole } = require('./auth');
const aiProvider = require('./ai_provider');

const router = express.Router();

// ==========================================
// 1. AUTO-MIGRATION SCHEMA ĐỘI SALES AI
// ==========================================
db.exec(`
  CREATE TABLE IF NOT EXISTS sales_ai_leads (
    id TEXT PRIMARY KEY,
    source_type TEXT NOT NULL,
    source_id TEXT NOT NULL,
    customer_id TEXT,
    customer_name TEXT NOT NULL,
    customer_phone TEXT DEFAULT '',
    channel TEXT DEFAULT 'DIRECT',
    title TEXT DEFAULT '',
    estimated_value REAL DEFAULT 0,
    temperature TEXT DEFAULT 'WARM',
    score INTEGER DEFAULT 50,
    stage TEXT DEFAULT 'NEW',
    next_followup_at DATETIME,
    followup_count INTEGER DEFAULT 0,
    last_contact_at DATETIME,
    lost_reason TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(source_type, source_id)
  );

  CREATE TABLE IF NOT EXISTS sales_ai_followups (
    id TEXT PRIMARY KEY,
    lead_id TEXT NOT NULL,
    order_id TEXT,
    step_code TEXT DEFAULT 'MANUAL',
    channel TEXT DEFAULT 'ZALO',
    message_text TEXT NOT NULL,
    status TEXT DEFAULT 'SENT',
    created_by TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS sales_ai_playbooks (
    id TEXT PRIMARY KEY,
    category TEXT DEFAULT 'OBJECTION',
    trigger_keyword TEXT DEFAULT '',
    title TEXT NOT NULL,
    script_text TEXT NOT NULL,
    use_count INTEGER DEFAULT 0,
    win_count INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_sales_leads_temp ON sales_ai_leads(temperature, stage);
  CREATE INDEX IF NOT EXISTS idx_sales_leads_stage ON sales_ai_leads(stage);
  CREATE INDEX IF NOT EXISTS idx_sales_followups_lead ON sales_ai_followups(lead_id);
`);

(function initSalesAiDefaults() {
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  ins.run('sales_ai_morning_brief_enabled', '0');
  ins.run('sales_ai_brief_hour', '8');
  ins.run('sales_ai_brief_last_date', '');
  ins.run('sales_ai_max_followups', '3');
  ins.run('sales_ai_max_discount_pct', '5');
  ins.run('sales_ai_monthly_target', '150000000');

  const pbCount = db.prepare('SELECT COUNT(*) AS c FROM sales_ai_playbooks').get().c || 0;
  if (pbCount === 0) {
    const insPb = db.prepare(`
      INSERT INTO sales_ai_playbooks (id, category, trigger_keyword, title, script_text, use_count, win_count)
      VALUES (?, ?, ?, ?, ?, 0, 0)
    `);
    insPb.run('pb_price_high', 'OBJECTION', 'giá cao,đắt,mắc', 'Xử lý khách chê giá cao (Gợi ý tăng SL / đổi giấy)',
      'Dạ em hiểu mình đang tối ưu ngân sách ạ! Nếu mình in gấp đôi số lượng hoặc chuyển sang giấy C150 tiêu chuẩn thì đơn giá/tờ giảm rất sâu. Em gửi mình phương án tiết kiệm hơn để mình dễ cân nhắc nha!');
    insPb.run('pb_rush', 'OBJECTION', 'gấp,lấy liền,trong ngày', 'Chốt khách cần in gấp trong ngày',
      'Dạ bên em có máy in nhanh KTS tại chỗ nên hỗ trợ lấy trong ngày / 24h được ạ! Mình gửi giúp em link file thiết kế + xác nhận cọc 50% là em ưu tiên xếp máy in ngay cho mình nha.');
    insPb.run('pb_no_file', 'OBJECTION', 'chưa có file,thiết kế', 'Khách chưa có file thiết kế',
      'Dạ không sao ạ! Mình chỉ cần gửi nội dung/logo/ảnh mẫu, bên em hỗ trợ dàn trang & chỉnh sửa chuẩn in CMYK 300 DPI trước khi sản xuất để thành phẩm sắc nét nhất ạ.');
    insPb.run('pb_followup_4h', 'FOLLOWUP', '4h,báo giá', 'Nhắc nhẹ sau 4 giờ gửi báo giá',
      'Dạ chào anh/chị, không biết mình đã xem qua bảng báo giá bên em gửi lúc nãy chưa ạ? Nếu cần điều chỉnh số lượng hoặc chất liệu giấy để hợp ngân sách hơn, em hỗ trợ tính lại ngay nhé!');
    insPb.run('pb_upsell_qty', 'UPSELL', 'tăng số lượng,mốc', 'Upsell mốc số lượng tối ưu đơn giá',
      'Dạ em bật mí thêm là nếu mình nâng lên mốc số lượng tiếp theo thì đơn giá mỗi sản phẩm giảm mạnh mà tổng tiền chỉ chênh thêm chút xíu thôi ạ. Mình cân nhắc chốt mốc lợi hơn nha!');
  }
})();

// ==========================================
// 2. HELPERS (GEMINI RETRY, TELEGRAM, GUARDRAIL)
// ==========================================
function getSalesAiConfig() {
  const rows = db.prepare(`
    SELECT key, value FROM settings
    WHERE key LIKE 'sales_ai_%'
      OR key IN ('gemini_api_key', 'gemini_model', 'telegram_bot_token', 'telegram_chat_id', 'company_name', 'company_hotline')
  `).all();
  const m = {};
  rows.forEach(r => { m[r.key] = r.value; });
  return {
    morning_brief_enabled: m.sales_ai_morning_brief_enabled === '1',
    brief_hour: parseInt(m.sales_ai_brief_hour, 10) || 8,
    brief_last_date: String(m.sales_ai_brief_last_date || ''),
    max_followups: Math.max(1, Math.min(10, parseInt(m.sales_ai_max_followups, 10) || 3)),
    max_discount_pct: Math.max(0, Math.min(20, Number(m.sales_ai_max_discount_pct) || 5)),
    monthly_target: Math.max(1000000, Number(m.sales_ai_monthly_target) || 150000000),
    gemini_api_key: decryptSecret(m.gemini_api_key || ''),
    gemini_model: String(m.gemini_model || 'gemini-2.5-flash'),
    telegram_bot_token: decryptSecret(m.telegram_bot_token || ''),
    telegram_chat_id: String(m.telegram_chat_id || ''),
    company_name: m.company_name || 'In Tia Chớp',
    company_hotline: m.company_hotline || '0917 667 937'
  };
}

function sanitizeOutgoingMessage(text) {
  let out = String(text || '').trim();
  // Guardrail tuyệt đối không để lọt thuật ngữ giá vốn/lợi nhuận/tên xưởng nội bộ vào tin nhắn gửi khách
  out = out.replace(/giá vốn[^\n.,;]*/gi, '')
    .replace(/lợi nhuận gộp[^\n.,;]*/gi, '')
    .replace(/\bmargin\s*\d*%?/gi, '')
    .replace(/\bncc_[a-z0-9_]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return out;
}

async function callGeminiWithFallback(prompt) {
  const cfg = getSalesAiConfig();
  const out = await aiProvider.generateTextWithFallback({
    prompt,
    geminiRunner: async () => {
      const ai = new GoogleGenAI({ apiKey: cfg.gemini_api_key });
      const models = [...new Set([cfg.gemini_model, 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'])];
      let lastErr = null;
      for (const model of models) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const resp = await ai.models.generateContent({ model, contents: prompt });
            const text = String(resp?.text || '').trim();
            if (text) return text;
          } catch (err) {
            lastErr = err;
            const msg = String(err?.message || err || '');
            const transient = /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|temporarily/i.test(msg);
            if (transient && attempt === 0) {
              await new Promise(r => setTimeout(r, 1000));
              continue;
            }
            if (transient) break;
            throw err;
          }
        }
      }
      throw lastErr || new Error('AI Gemini đang tạm quá tải.');
    }
  });
  return out.text;
}

async function notifyTelegramSales(text) {
  try {
    const cfg = getSalesAiConfig();
    if (!cfg.telegram_bot_token || !cfg.telegram_chat_id) return false;
    const res = await fetch(`https://api.telegram.org/bot${cfg.telegram_bot_token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.telegram_chat_id, text, parse_mode: 'HTML' })
    });
    return res.ok;
  } catch (_) {
    return false;
  }
}

// ==========================================
// 3. GĐ 1: LEAD SCORING & ĐỒNG BỘ PIPELINE TỪ ERP + CSKH
// ==========================================
function scoreLead({ value = 0, text = '', hasPhone = false, isQuote = false, ageHours = 0 }) {
  let score = isQuote ? 60 : 35;
  const s = String(text || '').toLowerCase();
  if (value >= 3000000) score += 20;
  else if (value >= 1000000) score += 12;
  else if (value >= 300000) score += 6;

  if (hasPhone) score += 10;
  if (/gấp|lấy liền|trong ngày|chốt|đặt in|cọc|chuyển khoản|bao giá|báo giá|số lượng|\d+\s*(tờ|hộp|con|cái|cuốn|bộ|tấm)/.test(s)) {
    score += 15;
  }
  if (ageHours > 72) score -= 12;
  else if (ageHours > 24 && isQuote) score += 5; // báo giá 1-3 ngày là thời điểm vàng nhắc lại

  score = Math.max(10, Math.min(100, Math.round(score)));
  const temperature = score >= 70 ? 'HOT' : (score >= 45 ? 'WARM' : 'COLD');
  return { score, temperature };
}

function syncLeadsFromERP() {
  let added = 0, updated = 0;

  // 1. Báo giá đang treo (QUOTE_SENT / PENDING_REVIEW)
  const quotes = db.prepare(`
    SELECT o.id, o.code, o.total_selling, o.notes, o.status, o.partner_id, o.created_at,
      c.id AS customer_id, c.name AS customer_name, c.phone AS customer_phone,
      (SELECT GROUP_CONCAT(item_name || ' (' || quantity || ')', ', ') FROM order_items oi WHERE oi.order_id = o.id) AS items_summary
    FROM orders o
    LEFT JOIN customers c ON c.id = o.customer_id
    WHERE o.type = 'QUOTE' AND o.status IN ('QUOTE_SENT', 'PENDING_REVIEW')
    ORDER BY o.created_at DESC
    LIMIT 100
  `).all();

  const upsert = db.prepare(`
    INSERT INTO sales_ai_leads (
      id, source_type, source_id, customer_id, customer_name, customer_phone, channel,
      title, estimated_value, temperature, score, stage, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source_type, source_id) DO UPDATE SET
      estimated_value = excluded.estimated_value,
      temperature = CASE WHEN sales_ai_leads.stage IN ('WON', 'LOST') THEN sales_ai_leads.temperature ELSE excluded.temperature END,
      score = CASE WHEN sales_ai_leads.stage IN ('WON', 'LOST') THEN sales_ai_leads.score ELSE excluded.score END,
      title = excluded.title,
      updated_at = CURRENT_TIMESTAMP
  `);

  db.transaction(() => {
    quotes.forEach(q => {
      const createdMs = Date.parse(String(q.created_at || '').replace(' ', 'T') + 'Z') || Date.now();
      const ageHours = (Date.now() - createdMs) / 3600000;
      const val = Math.round(Number(q.total_selling) || 0);
      const channel = q.partner_id ? 'PARTNER' : 'DIRECT';
      const { score, temperature } = scoreLead({
        value: val,
        text: `${q.items_summary || ''} ${q.notes || ''}`,
        hasPhone: !!q.customer_phone,
        isQuote: true,
        ageHours
      });
      const existing = db.prepare("SELECT id FROM sales_ai_leads WHERE source_type='QUOTE' AND source_id=?").get(q.id);
      upsert.run(
        existing?.id || `lead_q_${q.id}`,
        'QUOTE', q.id, q.customer_id || null,
        q.customer_name || `Khách báo giá ${q.code}`, q.customer_phone || '', channel,
        `Báo giá ${q.code}: ${q.items_summary || 'Ấn phẩm in'}`,
        val, temperature, score, 'QUOTED', q.notes || ''
      );
      if (existing) updated++; else added++;
    });

    // Tự động đánh dấu WON cho các báo giá đã chuyển thành ORDER trong ERP
    db.prepare(`
      UPDATE sales_ai_leads
      SET stage = 'WON', updated_at = CURRENT_TIMESTAMP
      WHERE source_type = 'QUOTE' AND stage NOT IN ('WON', 'LOST')
        AND source_id IN (SELECT id FROM orders WHERE type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED')
    `).run();

    // 2. Hội thoại CSKH có tin nhắn khách mới nhất (chưa có đơn)
    const convs = db.prepare(`
      SELECT cc.id, cc.platform, cc.sender_name, cc.customer_id, cc.last_message_at,
        c.phone AS customer_phone,
        (SELECT message_text FROM chat_messages m WHERE m.conversation_id = cc.id ORDER BY m.created_at DESC LIMIT 1) AS last_msg
      FROM chat_conversations cc
      LEFT JOIN customers c ON c.id = cc.customer_id
      WHERE cc.last_message_at IS NOT NULL
      ORDER BY cc.last_message_at DESC
      LIMIT 30
    `).all();

    convs.forEach(cv => {
      const { score, temperature } = scoreLead({
        value: 0,
        text: cv.last_msg || '',
        hasPhone: !!cv.customer_phone,
        isQuote: false
      });
      const existing = db.prepare("SELECT id FROM sales_ai_leads WHERE source_type='CHAT' AND source_id=?").get(cv.id);
      upsert.run(
        existing?.id || `lead_c_${cv.id}`,
        'CHAT', cv.id, cv.customer_id || null,
        cv.sender_name || 'Khách chat', cv.customer_phone || '', String(cv.platform || 'FACEBOOK').toUpperCase(),
        (cv.last_msg || 'Hội thoại mới').slice(0, 120),
        0, temperature, score, 'NEW', ''
      );
      if (existing) updated++; else added++;
    });
  })();

  return { added, updated, quotes_scanned: quotes.length };
}

// ==========================================
// 4. GĐ 1: AI SOẠN KỊCH BẢN CHỐT ĐƠN / UPSELL / XỬ LÝ TỪ CHỐI
// ==========================================
async function generateClosingScript({ leadId, scenario = 'FOLLOWUP', objection = '' }) {
  const lead = db.prepare('SELECT * FROM sales_ai_leads WHERE id = ?').get(leadId);
  if (!lead) throw new Error('Không tìm thấy lead.');
  const cfg = getSalesAiConfig();

  let order = null;
  let vietqr = null;
  if (lead.source_type === 'QUOTE' && lead.source_id) {
    order = db.prepare('SELECT * FROM orders WHERE id = ?').get(lead.source_id);
    if (order && Number(order.total_selling) > 0) {
      const depositAmt = Math.round(Number(order.total_selling) * 0.5);
      const rawQr = buildVietQrInfo({
        code: order.code,
        customer_id: order.customer_id,
        total_selling: order.total_selling,
        deposit_amount: 0,
        remaining_amount: depositAmt
      });
      if (rawQr) {
        vietqr = {
          ...rawQr,
          qrUrl: rawQr.qr_url,
          transferContent: rawQr.transfer_content
        };
      }
    }
  }

  const playbooks = db.prepare('SELECT title, script_text FROM sales_ai_playbooks WHERE is_active = 1 ORDER BY win_count DESC LIMIT 4').all();
  const fmtMoney = n => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ';

  let message = '';
  try {
    const prompt = `Bạn là chuyên viên tư vấn chốt đơn in ấn tại ${cfg.company_name} (hotline ${cfg.company_hotline}).
Hãy soạn 1 tin nhắn Zalo/Messenger ngắn gọn (3–5 câu), thân thiện, xưng "em" gọi "anh/chị", tự nhiên như người thật.

Thông tin khách & cơ hội:
- Khách hàng: ${lead.customer_name}
- Nội dung: ${lead.title}
- Giá trị tạm tính: ${lead.estimated_value > 0 ? fmtMoney(lead.estimated_value) : 'Chưa báo giá'}
- Mục tiêu kịch bản: ${scenario} (FOLLOWUP = nhắc báo giá, UPSELL = gợi ý tăng số lượng/cán màng, OBJECTION = xử lý từ chối, DEPOSIT = mời cọc 50%)
${objection ? `- Băn khoăn / từ chối của khách: "${objection}"` : ''}
${order && vietqr ? `- Có thể nhắc khách cọc 50% (${fmtMoney(Math.round(order.total_selling * 0.5))}) với nội dung chuyển khoản "${vietqr.transfer_content}" để xưởng lên máy in ngay.` : ''}

Kịch bản hiệu quả của công ty để tham khảo giọng văn:
${playbooks.map(p => `- ${p.title}: ${p.script_text}`).join('\n')}

QUY TẮC BẮT BUỘC:
- TUYỆT ĐỐI KHÔNG nhắc giá vốn, lợi nhuận, tên xưởng gia công nội bộ.
- KHÔNG tự hứa giảm giá quá ${cfg.max_discount_pct}%.
- Chỉ trả về nội dung tin nhắn gửi khách (không tiêu đề, không giải thích).`;
    message = await callGeminiWithFallback(prompt);
  } catch (_) {
    const depositNote = (order && vietqr)
      ? ` Nếu chốt in hôm nay, mình cọc 50% (${fmtMoney(Math.round(order.total_selling * 0.5))}, nội dung "${vietqr.transfer_content}") để bên em ưu tiên xếp máy in ngay ạ!`
      : '';
    if (scenario === 'OBJECTION') {
      message = `Dạ chào anh/chị ${lead.customer_name}, em hiểu mình đang cân nhắc về "${objection || 'chi phí và tiến độ'}". Bên em có thể hỗ trợ điều chỉnh định lượng giấy hoặc mốc số lượng để tối ưu chi phí nhất cho mình ạ. Anh/chị cho em xin khoảng ngân sách mong muốn để em tính lại phương án hợp lý nha!`;
    } else if (scenario === 'UPSELL') {
      message = `Dạ anh/chị ${lead.customer_name} ơi, với đơn "${lead.title}", nếu mình nâng lên mốc số lượng cao hơn thì đơn giá mỗi cái sẽ giảm sâu hơn nhiều, tổng tiền chỉ chênh nhẹ thôi ạ. Em tính nhanh so sánh gửi mình xem nha!`;
    } else {
      message = `Dạ chào anh/chị ${lead.customer_name}, không biết mình đã xem qua thông tin "${lead.title}"${lead.estimated_value > 0 ? ` (tạm tính ${fmtMoney(lead.estimated_value)})` : ''} bên em gửi chưa ạ?${depositNote} Cần hỗ trợ gì thêm mình cứ nhắn em nhé!`;
    }
  }

  return {
    lead_id: lead.id,
    message: sanitizeOutgoingMessage(message),
    vietqr: vietqr || null
  };
}

// ==========================================
// 5. GĐ 2: FOLLOW-UP HÀNG ĐỢI & BÁO CÁO TELEGRAM BUỔI SÁNG
// ==========================================
function getDueFollowUps() {
  const cfg = getSalesAiConfig();
  const leads = db.prepare(`
    SELECT * FROM sales_ai_leads
    WHERE stage IN ('NEW', 'QUOTED', 'FOLLOWING')
      AND followup_count < ?
    ORDER BY score DESC, updated_at ASC
    LIMIT 50
  `).all(cfg.max_followups);

  return leads.map(l => {
    const baseTime = l.last_contact_at || l.created_at;
    const ms = Date.parse(String(baseTime || '').replace(' ', 'T') + (String(baseTime || '').includes('Z') ? '' : 'Z')) || Date.now();
    const hoursElapsed = Math.max(0, Math.round((Date.now() - ms) / 3600000));
    let recommendedStep = '4H';
    if (l.followup_count >= 2 || hoursElapsed >= 72) recommendedStep = '3D';
    else if (l.followup_count >= 1 || hoursElapsed >= 24) recommendedStep = '24H';
    return { ...l, hours_elapsed: hoursElapsed, recommended_step: recommendedStep };
  });
}

async function sendTelegramMorningBrief() {
  syncLeadsFromERP();
  const hotLeads = db.prepare(`
    SELECT customer_name, title, estimated_value, score
    FROM sales_ai_leads
    WHERE stage IN ('NEW', 'QUOTED', 'FOLLOWING') AND temperature = 'HOT'
    ORDER BY score DESC, estimated_value DESC
    LIMIT 5
  `).all();
  const pendingVal = db.prepare(`
    SELECT COALESCE(SUM(estimated_value), 0) AS total, COUNT(*) AS cnt
    FROM sales_ai_leads
    WHERE stage IN ('QUOTED', 'FOLLOWING')
  `).get();
  const fmt = n => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ';

  const lines = [
    `💼 <b>BÁO CÁO ĐỘI SALES AI BUỔI SÁNG</b>`,
    `• Cơ hội đang bám đuổi: <b>${pendingVal.cnt}</b> (Tổng giá trị: <b>${fmt(pendingVal.total)}</b>)`,
    `• Top khách HOT cần ưu tiên hôm nay:`
  ];
  if (hotLeads.length) {
    hotLeads.forEach((h, i) => {
      lines.push(`  ${i + 1}. <b>${h.customer_name}</b> (${h.score}đ) — ${h.estimated_value > 0 ? fmt(h.estimated_value) : 'Chưa báo giá'}`);
    });
  } else {
    lines.push('  (Hiện chưa có khách HOT đang chờ xử lý)');
  }
  lines.push(`👉 Mở ERP → <b>💼 Đội Sales AI</b> để duyệt & gửi tin chốt 1-click!`);
  const ok = await notifyTelegramSales(lines.join('\n'));
  return { ok, hot_count: hotLeads.length, pending_value: pendingVal.total };
}

let salesSchedulerTimer = null;
function startSalesAiScheduler() {
  if (salesSchedulerTimer) return;
  salesSchedulerTimer = setInterval(async () => {
    try {
      const cfg = getSalesAiConfig();
      if (!cfg.morning_brief_enabled) return;
      const now = new Date(Date.now() + 7 * 3600 * 1000);
      const todayStr = now.toISOString().slice(0, 10);
      if (now.getUTCHours() === cfg.brief_hour && cfg.brief_last_date !== todayStr) {
        await sendTelegramMorningBrief();
        db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('sales_ai_brief_last_date', ?)").run(todayStr);
      }
    } catch (err) {
      console.warn('[SalesAI Scheduler]', err.message);
    }
  }, 10 * 60 * 1000);
  if (salesSchedulerTimer.unref) salesSchedulerTimer.unref();
}

// ==========================================
// 6. API ROUTES (/api/sales-ai/*)
// ==========================================
router.get('/overview', (req, res) => {
  try {
    const cfg = getSalesAiConfig();
    const leads = db.prepare(`
      SELECT * FROM sales_ai_leads
      ORDER BY CASE stage WHEN 'QUOTED' THEN 1 WHEN 'FOLLOWING' THEN 2 WHEN 'NEW' THEN 3 WHEN 'WON' THEN 4 ELSE 5 END,
               score DESC, updated_at DESC
      LIMIT 200
    `).all();
    const activeLeads = leads.filter(l => !['WON', 'LOST'].includes(l.stage));
    const wonLeads = leads.filter(l => l.stage === 'WON');
    const lostLeads = leads.filter(l => l.stage === 'LOST');

    const weightedForecast = Math.round(activeLeads.reduce((s, l) => {
      const w = l.temperature === 'HOT' ? 0.6 : (l.temperature === 'WARM' ? 0.3 : 0.1);
      return s + (Number(l.estimated_value) || 0) * w;
    }, 0));

    // Doanh thu thực tháng này (GMT+7)
    const monthRev = db.prepare(`
      SELECT COALESCE(SUM(total_selling), 0) AS rev
      FROM orders
      WHERE type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED'
        AND strftime('%Y-%m', datetime(created_at, '+7 hours')) = strftime('%Y-%m', datetime('now', '+7 hours'))
    `).get().rev || 0;

    // Thống kê lý do mất đơn (GĐ 3)
    const lostReasonsMap = {};
    lostLeads.forEach(l => {
      const k = l.lost_reason || 'OTHER';
      lostReasonsMap[k] = (lostReasonsMap[k] || 0) + 1;
    });

    // Hiệu suất theo kênh (GĐ 3)
    const channelStats = db.prepare(`
      SELECT channel,
        COUNT(*) AS total,
        SUM(CASE WHEN stage = 'WON' THEN 1 ELSE 0 END) AS won,
        SUM(CASE WHEN stage = 'LOST' THEN 1 ELSE 0 END) AS lost,
        COALESCE(SUM(CASE WHEN stage = 'WON' THEN estimated_value ELSE 0 END), 0) AS won_value
      FROM sales_ai_leads
      GROUP BY channel
      ORDER BY total DESC
    `).all();

    const playbooks = db.prepare('SELECT * FROM sales_ai_playbooks ORDER BY win_count DESC, use_count DESC, created_at DESC').all();
    const dueFollowups = getDueFollowUps();

    res.json({
      config: {
        morning_brief_enabled: cfg.morning_brief_enabled,
        brief_hour: cfg.brief_hour,
        max_followups: cfg.max_followups,
        max_discount_pct: cfg.max_discount_pct,
        monthly_target: cfg.monthly_target,
        has_gemini_key: !!cfg.gemini_api_key
      },
      stats: {
        active_count: activeLeads.length,
        hot_count: activeLeads.filter(l => l.temperature === 'HOT').length,
        pipeline_value: Math.round(activeLeads.reduce((s, l) => s + (Number(l.estimated_value) || 0), 0)),
        weighted_forecast: weightedForecast,
        won_count: wonLeads.length,
        lost_count: lostLeads.length,
        win_rate: (wonLeads.length + lostLeads.length) > 0 ? Math.round((wonLeads.length / (wonLeads.length + lostLeads.length)) * 100) : 0,
        month_revenue: Math.round(monthRev),
        target_progress_pct: Math.min(200, Math.round((monthRev / cfg.monthly_target) * 100)),
        due_followups_count: dueFollowups.length
      },
      leads,
      due_followups: dueFollowups,
      playbooks,
      lost_reasons: lostReasonsMap,
      channel_stats: channelStats
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sync', (req, res) => {
  try {
    const out = syncLeadsFromERP();
    res.json({ success: true, ...out });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/leads/:id', (req, res) => {
  try {
    const lead = db.prepare('SELECT * FROM sales_ai_leads WHERE id = ?').get(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Không tìm thấy lead' });
    const b = req.body || {};
    const validStages = ['NEW', 'QUOTED', 'FOLLOWING', 'WON', 'LOST'];
    const stage = validStages.includes(b.stage) ? b.stage : lead.stage;
    const lostReason = stage === 'LOST' ? String(b.lost_reason || 'OTHER') : (b.lost_reason !== undefined ? String(b.lost_reason) : lead.lost_reason);
    const notes = b.notes !== undefined ? String(b.notes) : lead.notes;
    db.prepare('UPDATE sales_ai_leads SET stage=?, lost_reason=?, notes=?, updated_at=CURRENT_TIMESTAMP WHERE id=?')
      .run(stage, lostReason, notes, lead.id);
    if (stage === 'WON' && lead.stage !== 'WON') {
      try { require('./ai_brain').recordPlaybookWinForLead(lead.id); } catch (_) {}
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/leads/:id/script', async (req, res) => {
  try {
    const out = await generateClosingScript({
      leadId: req.params.id,
      scenario: req.body?.scenario || 'FOLLOWUP',
      objection: req.body?.objection || ''
    });
    res.json(out);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/leads/:id/followup-log', (req, res) => {
  try {
    const lead = db.prepare('SELECT * FROM sales_ai_leads WHERE id = ?').get(req.params.id);
    if (!lead) return res.status(404).json({ error: 'Không tìm thấy lead' });
    const msg = sanitizeOutgoingMessage(req.body?.message_text || '');
    if (!msg) return res.status(400).json({ error: 'Thiếu nội dung tin nhắn follow-up' });
    const id = `fu_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    db.transaction(() => {
      db.prepare(`
        INSERT INTO sales_ai_followups (id, lead_id, order_id, step_code, channel, message_text, status, created_by)
        VALUES (?, ?, ?, ?, ?, ?, 'SENT', ?)
      `).run(id, lead.id, lead.source_type === 'QUOTE' ? lead.source_id : null, String(req.body?.step_code || 'MANUAL'), String(req.body?.channel || 'ZALO'), msg, req.user?.username || 'Sales');
      db.prepare(`
        UPDATE sales_ai_leads
        SET followup_count = followup_count + 1,
            stage = CASE WHEN stage = 'NEW' OR stage = 'QUOTED' THEN 'FOLLOWING' ELSE stage END,
            last_contact_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(lead.id);
    })();
    logAudit(req, { action: 'SALES_AI_FOLLOWUP_LOGGED', entity_type: 'LEAD', entity_id: lead.id, summary: `Ghi nhận follow-up lần ${lead.followup_count + 1} cho ${lead.customer_name}` });
    res.json({ success: true, id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Playbooks CRUD (GĐ 3)
router.post('/playbooks', (req, res) => {
  try {
    const { category = 'OBJECTION', trigger_keyword = '', title = '', script_text = '' } = req.body || {};
    if (!title.trim() || !script_text.trim()) return res.status(400).json({ error: 'Vui lòng nhập tiêu đề và nội dung kịch bản' });
    const id = `pb_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    db.prepare(`
      INSERT INTO sales_ai_playbooks (id, category, trigger_keyword, title, script_text)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, category, String(trigger_keyword).trim(), String(title).trim(), sanitizeOutgoingMessage(script_text));
    res.status(201).json({ success: true, id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/playbooks/:id/track', (req, res) => {
  const isWin = !!req.body?.won;
  db.prepare(`UPDATE sales_ai_playbooks SET use_count = use_count + 1${isWin ? ', win_count = win_count + 1' : ''} WHERE id = ?`).run(req.params.id);
  res.json({ success: true });
});

router.delete('/playbooks/:id', requireRole('ADMIN'), (req, res) => {
  db.prepare('DELETE FROM sales_ai_playbooks WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

router.put('/config', requireRole('ADMIN'), (req, res) => {
  try {
    const b = req.body || {};
    const up = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    if (b.morning_brief_enabled !== undefined) up.run('sales_ai_morning_brief_enabled', b.morning_brief_enabled ? '1' : '0');
    if (b.brief_hour !== undefined) {
      const h = parseInt(b.brief_hour, 10);
      up.run('sales_ai_brief_hour', String(Number.isFinite(h) ? Math.min(23, Math.max(0, h)) : 8));
    }
    if (b.max_followups !== undefined) {
      const fu = parseInt(b.max_followups, 10);
      up.run('sales_ai_max_followups', String(Number.isFinite(fu) ? Math.max(1, Math.min(10, fu)) : 3));
    }
    if (b.max_discount_pct !== undefined) {
      const dp = Number(b.max_discount_pct);
      up.run('sales_ai_max_discount_pct', String(Number.isFinite(dp) ? Math.max(0, Math.min(20, dp)) : 5));
    }
    if (b.monthly_target !== undefined) up.run('sales_ai_monthly_target', String(Math.max(1000000, Number(b.monthly_target) || 150000000)));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/telegram-brief', async (req, res) => {
  try {
    res.json(await sendTelegramMorningBrief());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = {
  router,
  startSalesAiScheduler,
  scoreLead,
  syncLeadsFromERP,
  sanitizeOutgoingMessage,
  getDueFollowUps
};
