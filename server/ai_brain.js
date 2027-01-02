// server/ai_brain.js - Trung Tâm Trí Tuệ Hợp Nhất (BI Copilot + Vòng Khép Kín SEO⇄Fanpage⇄Sales + Smart Profit Optimizer + Vision Parser + Predictive CFO + Self-Learning)
const express = require('express');
const { GoogleGenAI } = require('@google/genai');
const { db } = require('./db');
const { calculateOptimalPrice } = require('./pricing');
const supplierPricing = require('./supplier_pricing');
const { decryptSecret } = require('./crypto_vault');
const { logAudit } = require('./audit');
const aiProvider = require('./ai_provider');

const router = express.Router();

function getAiCfg() {
  const rows = db.prepare(`
    SELECT key, value FROM settings
    WHERE key IN ('gemini_api_key', 'gemini_model', 'telegram_bot_token', 'telegram_chat_id', 'company_name', 'company_hotline')
  `).all();
  const m = {};
  rows.forEach(r => { m[r.key] = r.value; });
  return {
    apiKey: decryptSecret(m.gemini_api_key || ''),
    model: String(m.gemini_model || 'gemini-2.5-flash'),
    tgToken: decryptSecret(m.telegram_bot_token || ''),
    tgChatId: String(m.telegram_chat_id || ''),
    companyName: m.company_name || 'In Tia Chớp',
    hotline: m.company_hotline || '0917 667 937'
  };
}

async function callGemini(contents) {
  const cfg = getAiCfg();
  const out = await aiProvider.generateTextWithFallback({
    contents,
    geminiRunner: async () => {
      const ai = new GoogleGenAI({ apiKey: cfg.apiKey });
      const models = [...new Set([cfg.model, 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'])];
      let lastErr = null;
      for (const model of models) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const resp = await ai.models.generateContent({ model, contents });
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

async function notifyTg(text) {
  try {
    const cfg = getAiCfg();
    if (!cfg.tgToken || !cfg.tgChatId) return false;
    const r = await fetch(`https://api.telegram.org/bot${cfg.tgToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.tgChatId, text, parse_mode: 'HTML' })
    });
    return r.ok;
  } catch (_) {
    return false;
  }
}

const fmt = n => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ';

// ==========================================
// #1 TRỢ LÝ GIÁM ĐỐC AI (BI COPILOT - READ-ONLY)
// ==========================================
function buildExecutiveSnapshot() {
  const revThisMonth = db.prepare(`
    SELECT COALESCE(SUM(total_selling),0) AS rev, COALESCE(SUM(gross_profit),0) AS profit, COUNT(*) AS cnt
    FROM orders WHERE type='ORDER' AND COALESCE(status,'')!='CANCELLED'
      AND strftime('%Y-%m', datetime(created_at, '+7 hours')) = strftime('%Y-%m', datetime('now', '+7 hours'))
  `).get();

  const revLastMonth = db.prepare(`
    SELECT COALESCE(SUM(total_selling),0) AS rev, COALESCE(SUM(gross_profit),0) AS profit, COUNT(*) AS cnt
    FROM orders WHERE type='ORDER' AND COALESCE(status,'')!='CANCELLED'
      AND strftime('%Y-%m', datetime(created_at, '+7 hours')) = strftime('%Y-%m', datetime('now', '+7 hours', '-1 month'))
  `).get();

  const topDebtors = db.prepare(`
    SELECT c.name, c.phone, COUNT(o.id) AS orders_cnt, COALESCE(SUM(o.remaining_amount),0) AS debt,
      MIN(o.created_at) AS oldest_order
    FROM orders o JOIN customers c ON c.id=o.customer_id
    WHERE o.type='ORDER' AND COALESCE(o.status,'')!='CANCELLED' AND o.payment_status!='PAID' AND o.remaining_amount>0
    GROUP BY c.id ORDER BY debt DESC LIMIT 8
  `).all();

  const topProfitProducts = db.prepare(`
    SELECT oi.item_name, COUNT(*) AS cnt, COALESCE(SUM(oi.total_price),0) AS revenue, COALESCE(SUM(oi.profit),0) AS profit
    FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE o.type='ORDER' AND COALESCE(o.status,'')!='CANCELLED'
    GROUP BY LOWER(TRIM(oi.item_name)) ORDER BY profit DESC LIMIT 8
  `).all();

  const supplierIssues = db.prepare(`
    SELECT s.name,
      COUNT(oi.id) AS total_jobs,
      SUM(CASE WHEN oi.status='PRINTING' THEN 1 ELSE 0 END) AS active_jobs,
      SUM(CASE WHEN COALESCE(oi.actual_supplier_cost,0) > COALESCE(oi.total_cost,0) AND COALESCE(oi.total_cost,0)>0 THEN 1 ELSE 0 END) AS price_over_jobs
    FROM suppliers s LEFT JOIN order_items oi ON oi.supplier_id=s.id
    GROUP BY s.id ORDER BY price_over_jobs DESC, active_jobs DESC
  `).all();

  const pendingComm = db.prepare(`
    SELECT COALESCE(SUM(commission_amount),0) AS amt, COUNT(*) AS cnt
    FROM orders WHERE type='ORDER' AND COALESCE(status,'')!='CANCELLED'
      AND COALESCE(commission_status,'UNPAID')!='PAID' AND COALESCE(commission_amount,0)>0
  `).get();

  return {
    rev_this_month: revThisMonth,
    rev_last_month: revLastMonth,
    top_debtors: topDebtors,
    top_profit_products: topProfitProducts,
    supplier_issues: supplierIssues,
    pending_commissions: pendingComm
  };
}

async function askExecutiveCopilot(question) {
  const q = String(question || '').trim();
  if (!q) throw new Error('Vui lòng nhập câu hỏi.');
  const snap = buildExecutiveSnapshot();

  try {
    const prompt = `Bạn là Trợ lý Giám Đốc AI (BI Copilot) của ${getAiCfg().companyName}.
Hãy trả lời ngắn gọn, súc tích, có con số chính xác và đề xuất hành động cụ thể bằng tiếng Việt (tối đa 8 dòng, dùng gạch đầu dòng rõ ràng).

DỮ LIỆU THẬT TỪ SQLITE ERP (chỉ đọc):
${JSON.stringify(snap, null, 2)}

CÂU HỎI CỦA GIÁM ĐỐC: "${q}"`;
    const answer = await callGemini(prompt);
    return { answer, snapshot: snap, source: 'AI_GEMINI' };
  } catch (_) {
    // Fallback xác định theo từ khóa (luôn trả lời được bằng số thật kể cả khi Gemini bận)
    const ql = q.toLowerCase();
    let answer = '';
    if (/nợ|thu tiền|công nợ/.test(ql)) {
      answer = `Top khách đang nợ nhiều nhất:\n` +
        (snap.top_debtors.slice(0, 5).map((d, i) => `${i + 1}. ${d.name}: ${fmt(d.debt)} (${d.orders_cnt} đơn)`).join('\n') || 'Hiện không có công nợ quá hạn.');
    } else if (/lời|lợi nhuận|sản phẩm/.test(ql)) {
      answer = `Top sản phẩm sinh lời cao nhất:\n` +
        (snap.top_profit_products.slice(0, 5).map((p, i) => `${i + 1}. ${p.item_name}: lãi ${fmt(p.profit)} / DT ${fmt(p.revenue)} (${p.cnt} đơn)`).join('\n') || 'Chưa có dữ liệu.');
    } else if (/xưởng|lệch giá|ncc/.test(ql)) {
      answer = `Tình hình xưởng gia công:\n` +
        snap.supplier_issues.map(s => `• ${s.name}: ${s.active_jobs} job đang in • ${s.price_over_jobs} job bị lệch giá tăng`).join('\n');
    } else {
      const diff = (snap.rev_this_month.rev || 0) - (snap.rev_last_month.rev || 0);
      answer = `Tổng quan nhanh:\n• Doanh thu tháng này: ${fmt(snap.rev_this_month.rev)} (${snap.rev_this_month.cnt} đơn, lãi gộp ${fmt(snap.rev_this_month.profit)})\n• Tháng trước: ${fmt(snap.rev_last_month.rev)} (Chênh lệch: ${diff >= 0 ? '+' : ''}${fmt(diff)})\n• Hoa hồng chờ chi: ${fmt(snap.pending_commissions.amt)} (${snap.pending_commissions.cnt} đơn)\n• Khách nợ lớn nhất: ${snap.top_debtors[0] ? `${snap.top_debtors[0].name} (${fmt(snap.top_debtors[0].debt)})` : 'Không có'}`;
    }
    return { answer, snapshot: snap, source: 'DIRECT_SQL' };
  }
}

// ==========================================
// #2 VÒNG KHÉP KÍN: SEO AI ⇄ FANPAGE AI ⇄ SALES AI
// ==========================================
function pushSeoArticleToFanpage(articleId) {
  const art = db.prepare('SELECT * FROM seo_articles WHERE id = ?').get(articleId);
  if (!art) throw new Error('Không tìm thấy bài viết SEO.');
  const cfg = getAiCfg();
  const postId = `fp_seo_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
  const link = art.wp_post_url || 'https://www.intiachop.com';
  const caption = `📣 ${art.title}\n\n${art.meta_description || art.excerpt || ''}\n\n✅ Xem bảng giá chi tiết & lưu ý kỹ thuật trước khi in tại bình luận đầu tiên!\n📞 Hotline/Zalo: ${cfg.hotline}`;
  const firstComment = `👉 Đọc bài đầy đủ & xem bảng giá mới nhất tại: ${link}`;

  db.prepare(`
    INSERT INTO fanpage_ai_posts (
      id, title, content, hashtags, image_prompt, pillar_code, status, source_insight,
      first_comment_text, created_at
    ) VALUES (?, ?, ?, ?, ?, 'EDUCATE', 'PENDING_APPROVAL', ?, ?, CURRENT_TIMESTAMP)
  `).run(
    postId,
    art.title,
    caption,
    '#InTiaChop #InNhanhTPHCM #InAnBinhThanh',
    art.image_prompt || `Professional print shop photography for ${art.primary_keyword}`,
    `Từ bài SEO AI: ${art.primary_keyword}`,
    firstComment
  );

  return { success: true, fanpage_post_id: postId, title: art.title };
}

function pushSalesInsightsToSeoClusters() {
  const leads = db.prepare(`
    SELECT title, notes, lost_reason FROM sales_ai_leads
    ORDER BY created_at DESC LIMIT 60
  `).all();
  const kwCandidates = [
    { rx: /decal|sticker|tem/i, pillar: 'In Tem Decal', kw: 'bảng giá in tem decal nhựa sữa chống nước TPHCM' },
    { rx: /tờ rơi|flyer/i, pillar: 'In Tờ Rơi', kw: 'bảng giá in tờ rơi A5 số lượng ít lấy liền' },
    { rx: /namecard|danh thiếp/i, pillar: 'In Namecard', kw: 'in namecard C300 cán mờ lấy gấp Bình Thạnh' },
    { rx: /standee|hiflex|bạt|formex/i, pillar: 'In Khổ Lớn', kw: 'in standee PP và bạt hiflex giá rẻ TPHCM' },
    { rx: /lò xo|tài liệu|bìa cứng/i, pillar: 'Tài Liệu Lò Xo', kw: 'in tài liệu đóng lò xo bìa cứng giá sỉ TPHCM' }
  ];

  const added = [];
  const existsStmt = db.prepare('SELECT id FROM seo_clusters WHERE LOWER(primary_keyword) = LOWER(?)');
  const insStmt = db.prepare(`
    INSERT INTO seo_clusters (id, pillar_name, primary_keyword, secondary_keywords, search_intent, priority, notes, status)
    VALUES (?, ?, ?, 'báo giá in nhanh, in lấy liền TPHCM', 'PRICING', 'HIGH', ?, 'IDEA')
  `);

  for (const c of kwCandidates) {
    const hits = leads.filter(l => c.rx.test(`${l.title || ''} ${l.notes || ''}`)).length;
    if (hits > 0 && !existsStmt.get(c.kw)) {
      const id = `cls_sales_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      insStmt.run(id, c.pillar, c.kw, `Tự đẩy từ Sales AI (${hits} khách hỏi/báo giá gần đây)`);
      added.push({ id, primary_keyword: c.kw, hits });
    }
  }
  return { added_count: added.length, added };
}

// ==========================================
// #3 SMART PROFIT OPTIMIZER (ĐỀ XUẤT XƯỞNG TỐI ƯU NHẤT)
// ==========================================
function optimizeSupplierSelection(input = {}) {
  const base = input.autoCompare ? calculateOptimalPrice(db, input) : calculateOptimalPrice(db, input);
  const grp = base.group || input.group || 'DIGITAL';
  const suppliers = db.prepare('SELECT * FROM suppliers ORDER BY name ASC').all();
  const eligible = suppliers.filter(s => {
    const pg = s.pricing_group || 'ALL';
    return pg === 'ALL' || pg === grp;
  });
  const pool = eligible.length ? eligible : suppliers;

  const statsRows = db.prepare(`
    SELECT supplier_id,
      COUNT(*) AS total_jobs,
      SUM(CASE WHEN status='PRINTING' THEN 1 ELSE 0 END) AS active_jobs,
      SUM(CASE WHEN COALESCE(actual_supplier_cost,0) > COALESCE(total_cost,0) AND COALESCE(total_cost,0)>0 THEN 1 ELSE 0 END) AS over_jobs
    FROM order_items WHERE supplier_id IS NOT NULL GROUP BY supplier_id
  `).all();
  const statMap = new Map(statsRows.map(r => [r.supplier_id, r]));

  const evaluated = pool.map(s => {
    const calc = supplierPricing.applySupplierPricingFactor(db, base, s, input);
    const st = statMap.get(s.id) || { total_jobs: 0, active_jobs: 0, over_jobs: 0 };
    const overRate = st.total_jobs > 0 ? (st.over_jobs / st.total_jobs) : 0;
    return {
      supplier_id: s.id,
      supplier_name: s.name,
      pricing_source: calc.selectedSupplier?.pricing_source || 'FACTOR',
      total_cost: Math.round(Number(calc.totalCost) || 0),
      suggested_selling: Math.round(Number(calc.suggestedSellingPrice) || 0),
      gross_profit: Math.round((Number(calc.suggestedSellingPrice) || 0) - (Number(calc.totalCost) || 0)),
      lead_days: Number(s.default_lead_days) || 2,
      active_jobs: st.active_jobs || 0,
      over_rate_pct: Math.round(overRate * 100)
    };
  });

  const minCost = Math.min(...evaluated.map(e => Math.max(1, e.total_cost)));
  const scored = evaluated.map(e => {
    const costScore = (minCost / Math.max(1, e.total_cost)) * 50; // 50% trọng số giá vốn
    const speedScore = Math.max(0, 20 - (e.lead_days - 1) * 4); // 20% tốc độ giao
    const loadScore = Math.max(0, 15 - e.active_jobs * 2); // 15% không bị kẹt máy
    const reliabilityScore = Math.max(0, 15 - (e.over_rate_pct * 0.3)); // 15% ít lệch giá lịch sử
    const importBonus = e.pricing_source === 'IMPORTED' ? 5 : 0;
    return {
      ...e,
      ai_score: Math.min(100, Math.round(costScore + speedScore + loadScore + reliabilityScore + importBonus))
    };
  }).sort((a, b) => b.ai_score - a.ai_score);

  if (scored.length) scored[0].recommended = true;
  return { group: grp, recommended: scored[0] || null, ranking: scored };
}

// ==========================================
// #4 AI ĐỌC ẢNH / BILL / PDF BÁO GIÁ (MULTIMODAL VISION)
// ==========================================
async function parseMediaWithVision({ file_base64, mime_type = 'image/jpeg', mode = 'CHAT_ORDER' }) {
  if (!file_base64) throw new Error('Vui lòng chọn ảnh hoặc file PDF.');
  const cleanB64 = String(file_base64).includes(',') ? String(file_base64).split(',').pop() : String(file_base64);
  const prompts = {
    CHAT_ORDER: 'Đọc ảnh chụp tin nhắn / yêu cầu đặt in này và trả về DUY NHẤT JSON: { "summary": "tóm tắt ngắn", "items": [ { "item_name": "...", "size": "...", "paper": "...", "quantity": số, "unit": "...", "notes": "..." } ] }',
    SUPPLIER_QUOTE: 'Đọc ảnh/PDF báo giá xưởng in này và trả về DUY NHẤT JSON: { "supplier_name": "...", "summary": "tóm tắt", "items": [ { "item_name": "...", "quantity": số, "unit": "...", "unit_cost": số VNĐ, "total_cost": số VNĐ } ] }',
    BANK_BILL: 'Đọc ảnh bill chuyển khoản ngân hàng này và trả về DUY NHẤT JSON: { "amount": số VNĐ, "transfer_content": "nội dung chuyển khoản", "bank_ref": "mã giao dịch", "recipient": "tên người nhận", "time": "thời gian" }'
  };
  const raw = await callGemini([
    { inlineData: { mimeType: mime_type, data: cleanB64 } },
    prompts[mode] || prompts.CHAT_ORDER
  ]);
  let txt = raw;
  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) txt = fenced[1].trim();
  const s = txt.indexOf('{');
  const e = txt.lastIndexOf('}');
  const parsed = (s >= 0 && e > s) ? JSON.parse(txt.slice(s, e + 1)) : { raw: txt };
  return { mode, parsed };
}

// ==========================================
// #5 PREDICTIVE CFO (DỰ BÁO DÒNG TIỀN 14-30 NGÀY & CẢNH BÁO)
// ==========================================
function getCfoForecast() {
  const txIn = db.prepare("SELECT COALESCE(SUM(amount),0) AS s FROM transactions WHERE type LIKE 'INCOME%'").get().s || 0;
  const txOut = db.prepare("SELECT COALESCE(SUM(amount),0) AS s FROM transactions WHERE type LIKE 'EXPENSE%'").get().s || 0;
  const cashBalance = Math.round(txIn - txOut);

  const ar = db.prepare(`
    SELECT COALESCE(SUM(remaining_amount),0) AS total, COUNT(*) AS cnt
    FROM orders WHERE type='ORDER' AND COALESCE(status,'')!='CANCELLED' AND payment_status!='PAID' AND remaining_amount>0
  `).get();

  const apItems = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN COALESCE(oi.actual_supplier_cost,0)>0 THEN oi.actual_supplier_cost ELSE oi.total_cost END),0) AS total
    FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE o.type='ORDER' AND COALESCE(o.status,'')!='CANCELLED' AND oi.supplier_id IS NOT NULL
  `).get().total || 0;
  const apPaid = db.prepare("SELECT COALESCE(SUM(amount),0) AS s FROM transactions WHERE type='EXPENSE_SUPPLIER'").get().s || 0;
  const apEstimated = Math.max(0, Math.round(apItems - apPaid));

  const unpaidComm = db.prepare(`
    SELECT COALESCE(SUM(commission_amount),0) AS total, COUNT(*) AS cnt
    FROM orders WHERE type='ORDER' AND COALESCE(status,'')!='CANCELLED'
      AND COALESCE(commission_status,'UNPAID')!='PAID' AND COALESCE(commission_amount,0)>0
  `).get();

  const topOverdue = db.prepare(`
    SELECT c.name, c.phone, COALESCE(SUM(o.remaining_amount),0) AS debt, COUNT(o.id) AS orders_cnt
    FROM orders o JOIN customers c ON c.id=o.customer_id
    WHERE o.type='ORDER' AND COALESCE(o.status,'')!='CANCELLED' AND o.payment_status!='PAID' AND o.remaining_amount>0
    GROUP BY c.id ORDER BY debt DESC LIMIT 3
  `).all();

  const projectedIn14 = Math.round(ar.total * 0.55);
  const projectedOut14 = Math.round(apEstimated * 0.6 + (unpaidComm.total || 0));
  const net14 = cashBalance + projectedIn14 - projectedOut14;
  const net30 = cashBalance + Math.round(ar.total * 0.85) - (apEstimated + Math.round(unpaidComm.total || 0));

  const status = net14 < 0 ? 'ALERT' : (net14 < 10000000 ? 'WATCH' : 'HEALTHY');
  return {
    status,
    cash_balance: cashBalance,
    ar_total: Math.round(ar.total),
    ar_orders_count: ar.cnt,
    ap_estimated: apEstimated,
    unpaid_commission: Math.round(unpaidComm.total || 0),
    unpaid_commission_count: unpaidComm.cnt || 0,
    projected_14d_net: net14,
    projected_30d_net: net30,
    top_collect_targets: topOverdue
  };
}

// ==========================================
// #6 SELF-LEARNING REAL-TIME CHO ĐỘI SALES AI
// ==========================================
function recordPlaybookWinForLead(leadId) {
  try {
    const lastFu = db.prepare('SELECT step_code FROM sales_ai_followups WHERE lead_id = ? ORDER BY created_at DESC LIMIT 1').get(leadId);
    if (!lastFu) return { updated: false };
    const cat = lastFu.step_code === 'UPSELL' ? 'UPSELL' : (lastFu.step_code === 'OBJECTION' ? 'OBJECTION' : 'FOLLOWUP');
    const r = db.prepare('UPDATE sales_ai_playbooks SET win_count = win_count + 1, use_count = use_count + 1 WHERE id = (SELECT id FROM sales_ai_playbooks WHERE category = ? ORDER BY use_count ASC LIMIT 1)').run(cat);
    return { updated: r.changes > 0, category: cat };
  } catch (_) {
    return { updated: false };
  }
}

// ==========================================
// ROUTES (/api/ai-brain/*)
// ==========================================
router.post('/copilot', async (req, res) => {
  if (req.user?.role !== 'ADMIN') return res.status(403).json({ error: 'Chỉ Giám đốc (Admin) mới sử dụng Trợ lý BI Copilot.' });
  try {
    res.json(await askExecutiveCopilot(req.body?.question));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/seo-to-fanpage/:articleId', (req, res) => {
  try {
    res.json(pushSeoArticleToFanpage(req.params.articleId));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/sales-insights-to-seo', (req, res) => {
  try {
    res.json({ success: true, ...pushSalesInsightsToSeoClusters() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/optimize-supplier', (req, res) => {
  if (!['ADMIN', 'COORDINATOR', 'ACCOUNTANT'].includes(req.user?.role)) {
    return res.status(403).json({ error: 'Bạn không có quyền xem tối ưu giá vốn xưởng.' });
  }
  try {
    res.json(optimizeSupplierSelection(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/parse-media', async (req, res) => {
  try {
    res.json(await parseMediaWithVision(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/cfo-forecast', (req, res) => {
  if (!['ADMIN', 'ACCOUNTANT'].includes(req.user?.role)) {
    return res.status(403).json({ error: 'Chỉ Admin / Kế toán mới xem dự báo dòng tiền CFO.' });
  }
  try {
    res.json(getCfoForecast());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/cfo-alert', async (req, res) => {
  if (!['ADMIN', 'ACCOUNTANT'].includes(req.user?.role)) {
    return res.status(403).json({ error: 'Chỉ Admin / Kế toán mới gửi cảnh báo CFO.' });
  }
  try {
    const f = getCfoForecast();
    const lines = [
      `🔮 <b>CẢNH BÁO DÒNG TIỀN CFO (14 NGÀY TỚI)</b>`,
      `• Trạng thái: <b>${f.status === 'ALERT' ? '🔴 CẦN THU GẤP' : (f.status === 'WATCH' ? '🟡 CẦN THEO DÕI' : '🟢 AN TOÀN')}</b>`,
      `• Tồn quỹ hiện tại: <b>${fmt(f.cash_balance)}</b>`,
      `• Phải thu khách (AR): <b>${fmt(f.ar_total)}</b> (${f.ar_orders_count} đơn)`,
      `• Phải trả xưởng + HH: <b>${fmt(f.ap_estimated + f.unpaid_commission)}</b>`,
      `• Dự báo ròng 14 ngày: <b>${fmt(f.projected_14d_net)}</b>`,
      ...(f.top_collect_targets.length ? [`• Gợi ý ưu tiên thu ngay:`] : []),
      ...f.top_collect_targets.map((d, i) => `  ${i + 1}. ${d.name}: ${fmt(d.debt)}`)
    ];
    const ok = await notifyTg(lines.join('\n'));
    res.json({ ok, forecast: f });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = {
  router,
  buildExecutiveSnapshot,
  pushSeoArticleToFanpage,
  pushSalesInsightsToSeoClusters,
  optimizeSupplierSelection,
  getCfoForecast,
  recordPlaybookWinForLead
};
