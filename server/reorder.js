// server/reorder.js - Auto-Reorder Engine: Tự động phát hiện & nhắc khách đặt in lại theo chu kỳ tiêu thụ
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { db } = require('./db');
const zaloPersonal = require('./zalo-personal');
const { resolveDefaultVatRate } = require('./vat_policies');

// ==========================================
// 1. KHỞI TẠO BẢNG LỊCH SỬ NHẮC ĐẶT IN LẠI
// ==========================================
db.exec(`
  CREATE TABLE IF NOT EXISTS reorder_reminders (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    source_order_id TEXT NOT NULL,
    channel TEXT DEFAULT 'COPY', -- FACEBOOK | ZALO | COPY | TELEGRAM | DISMISSED
    message_text TEXT DEFAULT '',
    new_order_id TEXT DEFAULT '',
    status TEXT DEFAULT 'SENT', -- SENT | REORDERED | DISMISSED
    created_by TEXT DEFAULT 'System',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_reorder_cust_time ON reorder_reminders(customer_id, created_at DESC);
`);

function getSettings() {
  const s = {};
  db.prepare('SELECT key, value FROM settings').all().forEach(r => { s[r.key] = r.value; });
  return s;
}

function fmtMoney(n) {
  return Math.round(Number(n) || 0).toLocaleString('vi-VN') + ' đ';
}

// Ước tính chu kỳ tiêu thụ mặc định theo tên ấn phẩm nếu khách mới đặt 1 đơn
function guessDefaultCycleDays(itemNames = '') {
  const s = String(itemNames || '').toLowerCase();
  if (/tem|decal|sticker|nhãn|lót bàn|túi|hộp|ly|cốc|bill|phiếu/.test(s)) return 30;
  if (/tờ rơi|flyer|voucher|menu|brochure/.test(s)) return 40;
  if (/namecard|danh thiếp|card|catalogue|hồ sơ|tài liệu/.test(s)) return 45;
  return 45;
}

function buildReorderMessage({ customerName, itemSummary, daysSince, orderCode, hotline, companyName }) {
  const name = customerName || 'Anh/Chị';
  const hl = hotline || '0917 667 937';
  const comp = companyName || 'In Tia Chớp';
  return (
    `Chào ${name} ạ! 👋\n` +
    `Đã khoảng ${daysSince} ngày kể từ đơn in gần nhất (${orderCode}: ${itemSummary}) tại ${comp}.\n` +
    `Không biết bên mình đã sắp dùng hết và cần in bổ sung đợt mới chưa ạ?\n` +
    `✅ Xưởng vẫn lưu sẵn file in chuẩn của đợt trước — Anh/Chị chỉ cần nhắn số lượng là em giữ giá tốt & cho chạy in nhanh ngay, không cần gửi lại file!\n` +
    `📞 Nhắn trực tiếp tại đây hoặc Zalo/Hotline: ${hl} nhé ạ!`
  );
}

// ==========================================
// 2. PHÂN TÍCH KHÁCH HÀNG ĐẾN CHU KỲ ĐẶT IN LẠI
// ==========================================
function getReorderCandidates({ includeReminded = false, minDaysOverride = null } = {}) {
  const S = getSettings();
  const hotline = S.company_hotline || '0917 667 937';
  const companyName = S.company_name || 'In Tia Chớp';

  // Lấy toàn bộ đơn hàng thực (ORDER, không hủy) của từng khách hàng
  const orders = db.prepare(`
    SELECT o.id, o.code, o.customer_id, o.total_selling, o.status, o.created_at,
           c.name AS customer_name, c.code AS customer_code, c.phone AS customer_phone, c.customer_group
    FROM orders o
    JOIN customers c ON c.id = o.customer_id
    WHERE o.type = 'ORDER' AND o.status != 'CANCELLED' AND o.customer_id IS NOT NULL
    ORDER BY o.created_at DESC
  `).all();

  const byCustomer = new Map();
  for (const o of orders) {
    if (!byCustomer.has(o.customer_id)) byCustomer.set(o.customer_id, []);
    byCustomer.get(o.customer_id).push(o);
  }

  const getItems = db.prepare('SELECT item_name, quantity, unit, specs, unit_price, unit_cost, total_price FROM order_items WHERE order_id = ?');
  const getLastReminder = db.prepare(`
    SELECT * FROM reorder_reminders
    WHERE customer_id = ?
    ORDER BY created_at DESC LIMIT 1
  `);
  const getConvByCust = db.prepare(`
    SELECT id, platform, channel_id, sender_id, sender_name
    FROM chat_conversations
    WHERE customer_id = ? AND platform IN ('FACEBOOK', 'ZALO')
    ORDER BY last_message_at DESC
  `);
  const getConvByPhone = db.prepare(`
    SELECT id, platform, channel_id, sender_id, sender_name
    FROM chat_conversations
    WHERE sender_phone != '' AND sender_phone = ? AND platform IN ('FACEBOOK', 'ZALO')
    ORDER BY last_message_at DESC
  `);

  const nowMs = Date.now();
  const candidates = [];

  for (const [customerId, custOrders] of byCustomer.entries()) {
    const latest = custOrders[0];
    const lastMs = new Date(String(latest.created_at).includes('T') ? latest.created_at : String(latest.created_at).replace(' ', 'T') + 'Z').getTime();
    if (isNaN(lastMs)) continue;

    const daysSince = Math.max(0, Math.floor((nowMs - lastMs) / 86400000));
    const latestItems = getItems.all(latest.id);
    const itemSummary = latestItems.length
      ? latestItems.slice(0, 2).map(it => `${it.item_name} (${Number(it.quantity || 0).toLocaleString('vi-VN')} ${it.unit || 'cái'})`).join(', ')
      : 'Ấn phẩm in ấn';

    // Tính chu kỳ đặt hàng thật của khách (nếu >= 2 đơn cách nhau >= 5 ngày)
    let expectedCycle = guessDefaultCycleDays(itemSummary);
    if (custOrders.length >= 2) {
      const gaps = [];
      for (let i = 0; i < Math.min(custOrders.length - 1, 5); i++) {
        const t1 = new Date(String(custOrders[i].created_at).replace(' ', 'T') + 'Z').getTime();
        const t2 = new Date(String(custOrders[i + 1].created_at).replace(' ', 'T') + 'Z').getTime();
        const g = Math.round((t1 - t2) / 86400000);
        if (g >= 7 && g <= 180) gaps.push(g);
      }
      if (gaps.length) {
        const avgGap = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length);
        expectedCycle = Math.min(90, Math.max(14, avgGap));
      }
    }

    const threshold = minDaysOverride !== null ? Number(minDaysOverride) : Math.max(14, expectedCycle - 7);
    if (daysSince < threshold) continue;

    // Kiểm tra lịch sử nhắc gần đây (chống spam trong 14 ngày / tạm hoãn 30 ngày)
    const lastRem = getLastReminder.get(customerId);
    let recentlyReminded = false;
    let lastRemDaysAgo = null;
    if (lastRem && lastRem.created_at) {
      const remMs = new Date(String(lastRem.created_at).replace(' ', 'T') + 'Z').getTime();
      if (!isNaN(remMs)) {
        lastRemDaysAgo = Math.floor((nowMs - remMs) / 86400000);
        const cooldown = lastRem.status === 'DISMISSED' ? 30 : 14;
        if (lastRemDaysAgo < cooldown) recentlyReminded = true;
      }
    }
    if (recentlyReminded && !includeReminded) continue;

    // Tìm kênh chat có sẵn (Facebook / Zalo) để gửi 1-click
    let convs = getConvByCust.all(customerId);
    if (!convs.length && latest.customer_phone) {
      convs = getConvByPhone.all(String(latest.customer_phone).replace(/\s+/g, ''));
    }
    const fbConv = convs.find(c => c.platform === 'FACEBOOK') || null;
    const zaloConv = convs.find(c => c.platform === 'ZALO') || null;

    const urgency = daysSince >= expectedCycle ? 'OVERDUE' : 'DUE_SOON';
    const overdueDays = daysSince - expectedCycle;

    candidates.push({
      customer_id: customerId,
      customer_code: latest.customer_code,
      customer_name: latest.customer_name,
      customer_phone: latest.customer_phone || '',
      customer_group: latest.customer_group || 'RETAIL',
      orders_count: custOrders.length,
      last_order_id: latest.id,
      last_order_code: latest.code,
      last_order_date: latest.created_at,
      last_order_total: Math.round(Number(latest.total_selling) || 0),
      item_summary: itemSummary,
      days_since_last: daysSince,
      expected_cycle_days: expectedCycle,
      overdue_days: overdueDays,
      urgency,
      recently_reminded: recentlyReminded,
      last_reminder_status: lastRem?.status || '',
      last_reminder_days_ago: lastRemDaysAgo,
      fb_conversation_id: fbConv?.id || '',
      zalo_conversation_id: zaloConv?.id || '',
      suggested_message: buildReorderMessage({
        customerName: latest.customer_name,
        itemSummary,
        daysSince,
        orderCode: latest.code,
        hotline,
        companyName
      })
    });
  }

  candidates.sort((a, b) => {
    if (a.urgency !== b.urgency) return a.urgency === 'OVERDUE' ? -1 : 1;
    return b.last_order_total - a.last_order_total;
  });

  const overdueCount = candidates.filter(c => c.urgency === 'OVERDUE').length;
  const potentialRevenue = candidates.reduce((s, c) => s + (c.last_order_total || 0), 0);

  return {
    candidates: candidates.slice(0, 60),
    total_due: candidates.length,
    overdue_count: overdueCount,
    potential_revenue: potentialRevenue
  };
}

// ==========================================
// 3. API ROUTES (/api/reorder)
// ==========================================
router.get('/candidates', (req, res) => {
  try {
    const includeReminded = req.query.include_reminded === '1';
    const minDays = req.query.min_days !== undefined && req.query.min_days !== '' ? Number(req.query.min_days) : null;
    const data = getReorderCandidates({ includeReminded, minDaysOverride: Number.isFinite(minDays) ? minDays : null });
    res.json({ success: true, ...data });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Gửi lời nhắc đặt in lại qua Facebook Messenger, Zalo, hoặc ghi nhận đã Copy
router.post('/send', async (req, res) => {
  try {
    const { customer_id, order_id, channel = 'COPY', message_text = '' } = req.body || {};
    if (!customer_id || !order_id) return res.status(400).json({ error: 'Thiếu customer_id hoặc order_id' });
    const msg = String(message_text || '').trim();
    if (!msg) return res.status(400).json({ error: 'Nội dung tin nhắn nhắc in lại không được để trống' });

    const actor = req.user?.full_name || req.user?.username || 'Sales';
    let delivered = true;
    let warning = '';

    if (channel === 'FACEBOOK' || channel === 'ZALO') {
      const cust = db.prepare('SELECT phone FROM customers WHERE id = ?').get(customer_id);
      let conv = db.prepare('SELECT * FROM chat_conversations WHERE customer_id = ? AND platform = ? ORDER BY last_message_at DESC LIMIT 1').get(customer_id, channel);
      if (!conv && cust?.phone) {
        conv = db.prepare('SELECT * FROM chat_conversations WHERE sender_phone = ? AND platform = ? ORDER BY last_message_at DESC LIMIT 1').get(String(cust.phone).replace(/\s+/g, ''), channel);
      }
      if (!conv) {
        return res.status(400).json({ error: `Khách hàng này chưa có cuộc hội thoại ${channel} trong mục CSKH (hãy dùng nút Copy gửi thủ công).` });
      }

      if (channel === 'FACEBOOK') {
        const ch = (conv.channel_id ? db.prepare("SELECT * FROM chat_channels WHERE id = ? AND platform = 'FACEBOOK'").get(conv.channel_id) : null)
          || db.prepare("SELECT * FROM chat_channels WHERE platform = 'FACEBOOK' AND status = 'ACTIVE' AND access_token != '' ORDER BY (id = 'channel_fb_main') DESC LIMIT 1").get();
        if (!ch?.access_token) throw new Error('Chưa kết nối Page Access Token Facebook.');
        const r = await fetch(`https://graph.facebook.com/v21.0/me/messages?access_token=${encodeURIComponent(ch.access_token)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ recipient: { id: conv.sender_id }, messaging_type: 'MESSAGE_TAG', tag: 'POST_PURCHASE_UPDATE', message: { text: msg } })
        });
        const d = await r.json();
        if (!r.ok || d.error) {
          delivered = false;
          warning = d?.error?.message || `Facebook API lỗi ${r.status}`;
        }
      } else if (channel === 'ZALO') {
        try {
          await zaloPersonal.sendTextMessage(conv.sender_id, msg);
        } catch (zErr) {
          delivered = false;
          warning = zErr.message;
        }
      }

      // Lưu vào lịch sử chat CSKH
      db.prepare(`
        INSERT INTO chat_messages (id, conversation_id, sender_type, sender_name, message_text, status)
        VALUES (?, ?, 'AGENT', ?, ?, ?)
      `).run(`msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, conv.id, `${actor} (Auto-Reorder)`, msg, delivered ? 'SENT' : 'FAILED');
      db.prepare('UPDATE chat_conversations SET last_message = ?, last_message_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(`🔄 Nhắc in lại: ${msg.slice(0, 80)}`, conv.id);
    }

    const remId = `reo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    db.prepare(`
      INSERT INTO reorder_reminders (id, customer_id, source_order_id, channel, message_text, status, created_by)
      VALUES (?, ?, ?, ?, ?, 'SENT', ?)
    `).run(remId, customer_id, order_id, channel, msg, actor);

    res.json({ success: true, id: remId, delivered, warning });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// 1-Click Nhân Bản Đơn Cũ Thành Đơn In Lại Mới + Xuất VietQR
function createQuickReorderFromOrder(sourceOrderId, actor = 'Auto-Reorder', opts = {}) {
  const { buildVietQrInfo } = require('./autopilot');
  const src = db.prepare('SELECT * FROM orders WHERE id = ?').get(sourceOrderId);
  if (!src) throw new Error('Không tìm thấy đơn hàng gốc để nhân bản');
  const srcItems = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(src.id);
  if (!srcItems.length) throw new Error('Đơn hàng gốc không có hạng mục sản phẩm');

  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const explicitPolicyId = (safeOpts.vat_policy_id !== undefined && safeOpts.vat_policy_id !== null && String(safeOpts.vat_policy_id).trim() !== '')
    ? String(safeOpts.vat_policy_id).trim()
    : undefined;
  const vatResolution = resolveDefaultVatRate({
    customerOrId: src.customer_id,
    policyId: explicitPolicyId,
    effectiveAt: safeOpts.effective_at || Date.now(),
    strictPolicy: Boolean(explicitPolicyId)
  });

  let vatRate;
  if (safeOpts.vat_rate !== undefined) {
    if (
      safeOpts.vat_rate === null ||
      (typeof safeOpts.vat_rate === 'string' && safeOpts.vat_rate.trim() === '') ||
      typeof safeOpts.vat_rate === 'boolean' ||
      typeof safeOpts.vat_rate === 'object'
    ) {
      const err = new Error('Thuế suất VAT (%) phải là số hợp lệ từ 0 đến 100');
      err.statusCode = 400;
      throw err;
    }
    const numRate = Number(safeOpts.vat_rate);
    if (!Number.isFinite(numRate) || numRate < 0 || numRate > 100) {
      const err = new Error('Thuế suất VAT (%) phải là số hợp lệ từ 0 đến 100');
      err.statusCode = 400;
      throw err;
    }
    vatRate = Math.round(numRate * 100) / 100;
  } else if ((Number(src.vat_rate) || 0) > 0 && safeOpts.preserveSourceVat !== true) {
    vatRate = vatResolution.vat_rate;
  } else {
    vatRate = Math.max(0, Number(src.vat_rate) || 0);
  }

  const vatPolicyId = explicitPolicyId
    || (safeOpts.preserveSourceVat === true ? (src.vat_policy_id || vatResolution.policy_id || null) : (vatResolution.policy_id || null));
  const vatEffectiveAt = vatResolution.effective_at;

  const discountAmt = Math.max(0, Math.round(Number(src.discount_amount) || 0));
  const shippingFee = Math.max(0, Math.round(Number(src.shipping_fee) || 0));
  const shippingPayer = src.shipping_payer || 'CUSTOMER';
  const shippingFeeToAdd = (shippingPayer === 'CUSTOMER' || shippingPayer === 'ADVANCE_COLLECT') ? shippingFee : 0;
  const itemsSum = srcItems.reduce((s, it) => s + Math.round(Number(it.total_price) || 0), 0);
  const preVatSubtotal = itemsSum > 0
    ? Math.max(0, itemsSum - discountAmt)
    : Math.max(0, Math.round(Number(src.total_selling) || 0) - Math.round(Number(src.vat_amount) || 0) - shippingFeeToAdd);
  const vatAmount = Math.round((preVatSubtotal * vatRate) / 100);
  const grandTotal = (safeOpts.vat_rate === undefined && ((Number(src.vat_rate) || 0) === 0 || safeOpts.preserveSourceVat === true) && itemsSum === 0)
    ? Math.round(Number(src.total_selling) || 0)
    : Math.round(preVatSubtotal + vatAmount + shippingFeeToAdd);

  const newOrderId = `ord_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const codeBase = `DH_${String(Date.now()).slice(-8)}`;
  let newCode = codeBase;
  if (db.prepare('SELECT 1 FROM orders WHERE code = ?').get(newCode)) {
    let found = null;
    for (let i = 0; i < 50; i++) {
      const candidate = `${codeBase}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      if (!db.prepare('SELECT 1 FROM orders WHERE code = ?').get(candidate)) {
        found = candidate;
        break;
      }
    }
    newCode = found || `DH_${Date.now()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  }

  db.transaction(() => {
    db.prepare(`
      INSERT INTO orders (
        id, code, type, customer_id, contact_id, status,
        vat_rate, vat_amount, vat_policy_id, vat_effective_at, discount_amount, shipping_fee, shipping_payer,
        shipping_method, shipping_address, recipient_name, recipient_phone,
        show_cod_on_delivery, total_selling, total_cost, gross_profit,
        deposit_amount, remaining_amount, payment_status, delivery_time_text, notes
      ) VALUES (?, ?, 'ORDER', ?, ?, 'ORDER_CONFIRMED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'UNPAID', ?, ?)
    `).run(
      newOrderId, newCode, src.customer_id, src.contact_id || null,
      vatRate, vatAmount, vatPolicyId, vatEffectiveAt, discountAmt,
      shippingFee, shippingPayer,
      src.shipping_method || 'Ahamove', src.shipping_address || '',
      src.recipient_name || '', src.recipient_phone || '',
      src.show_cod_on_delivery ?? 1,
      grandTotal, src.total_cost || 0, src.gross_profit || 0,
      grandTotal, src.delivery_time_text || '2 - 3 ngày làm việc',
      `Đặt in lại từ đơn ${src.code} (${actor})`
    );

    const insIt = db.prepare(`
      INSERT INTO order_items (
        id, order_id, item_name, specs, quantity, unit,
        supplier_id, file_url, imposition_info, delivery_time,
        unit_cost, total_cost, unit_price, total_price, profit
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    srcItems.forEach((it, i) => {
      insIt.run(
        `oi_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
        newOrderId, it.item_name, it.specs || '', it.quantity, it.unit || 'cái',
        it.supplier_id || null, it.file_url || '', it.imposition_info || '', it.delivery_time || '',
        it.unit_cost || 0, it.total_cost || 0, it.unit_price || 0, it.total_price || 0, it.profit || 0
      );
    });

    db.prepare(`
      INSERT INTO reorder_reminders (id, customer_id, source_order_id, channel, message_text, new_order_id, status, created_by)
      VALUES (?, ?, ?, 'REORDER', ?, ?, 'REORDERED', ?)
    `).run(`reo_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, src.customer_id, src.id, `Tạo đơn in lại ${newCode}`, newOrderId, actor);
  })();

  const vietqr = buildVietQrInfo({
    code: newCode,
    customer_id: src.customer_id,
    total_selling: grandTotal,
    deposit_amount: 0,
    remaining_amount: grandTotal
  });

  return {
    order_id: newOrderId,
    order_code: newCode,
    source_code: src.code,
    vat_rate: vatRate,
    vat_amount: vatAmount,
    vat_policy_id: vatPolicyId,
    vat_effective_at: vatEffectiveAt,
    total_selling: grandTotal,
    vietqr
  };
}

router.post('/quick-reorder', (req, res) => {
  try {
    const { order_id, vat_rate, vat_policy_id, preserve_source_vat } = req.body || {};
    if (!order_id) return res.status(400).json({ error: 'Thiếu order_id' });
    const actor = req.user?.full_name || req.user?.username || 'Sales';
    const opts = {};
    if (vat_rate !== undefined) opts.vat_rate = vat_rate;
    if (vat_policy_id !== undefined) opts.vat_policy_id = vat_policy_id;
    if (preserve_source_vat !== undefined) opts.preserveSourceVat = Boolean(preserve_source_vat);
    const out = createQuickReorderFromOrder(order_id, actor, opts);
    res.json({ success: true, ...out });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

router.post('/dismiss', (req, res) => {
  try {
    const { customer_id, order_id } = req.body || {};
    if (!customer_id || !order_id) return res.status(400).json({ error: 'Thiếu thông tin khách hàng / đơn hàng' });
    const actor = req.user?.full_name || req.user?.username || 'Sales';
    db.prepare(`
      INSERT INTO reorder_reminders (id, customer_id, source_order_id, channel, message_text, status, created_by)
      VALUES (?, ?, ?, 'DISMISSED', 'Tạm hoãn nhắc 30 ngày', 'DISMISSED', ?)
    `).run(`reo_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`, customer_id, order_id, actor);
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Gửi báo cáo danh sách khách đến kỳ đặt in lại về Telegram
async function sendTelegramReorderDigest({ force = false } = {}) {
  const S = getSettings();
  if (!S.telegram_bot_token || !S.telegram_chat_id) {
    if (force) throw new Error('Chưa cấu hình Telegram Bot Token / Chat ID trong Quản Trị Hệ Thống.');
    return { skipped: true };
  }
  const data = getReorderCandidates({ includeReminded: false });
  if (!data.candidates.length) {
    if (force) return { sent: false, message: 'Hiện chưa có khách hàng nào đến chu kỳ đặt in lại.' };
    return { sent: false };
  }
  const top = data.candidates.slice(0, 8);
  const lines = top.map((c, idx) =>
    `${idx + 1}. <b>${c.customer_name}</b> (${c.days_since_last} ngày • ${c.urgency === 'OVERDUE' ? '🔴 Quá kỳ' : '🟡 Sắp đến kỳ'})\n   └ ${c.item_summary} — ~<b>${fmtMoney(c.last_order_total)}</b>`
  ).join('\n');
  const text =
    `🔄 <b>BÁO CÁO KHÁCH HÀNG ĐẾN KỲ ĐẶT IN LẠI (AUTO-REORDER)</b>\n` +
    `👥 Tổng số khách cần chăm sóc: <b>${data.total_due} khách</b> (${data.overdue_count} quá kỳ)\n` +
    `💰 Doanh thu tiềm năng ước tính: <b>${fmtMoney(data.potential_revenue)}</b>\n\n` +
    `${lines}\n\n` +
    `👉 Mở ERP → tab <b>👥 Khách Hàng → 🔄 Nhắc Khách In Lại</b> để gửi lời nhắc hoặc tạo đơn in lại trong 1 click!`;

  await fetch(`https://api.telegram.org/bot${S.telegram_bot_token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: S.telegram_chat_id, text, parse_mode: 'HTML' })
  });
  return { sent: true, total_due: data.total_due, potential_revenue: data.potential_revenue };
}

router.post('/telegram-digest', async (req, res) => {
  try {
    const out = await sendTelegramReorderDigest({ force: true });
    res.json({ success: true, ...out });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Tự động gửi báo cáo Auto-Reorder mỗi sáng Thứ 2 lúc 08:30 giờ VN
let reorderSchedulerStarted = false;
function startAutoReorderScheduler() {
  if (reorderSchedulerStarted) return;
  reorderSchedulerStarted = true;
  setInterval(async () => {
    try {
      const vn = new Date(Date.now() + 7 * 3600000);
      const dayOfWeek = vn.getUTCDay(); // 1 = Monday
      const hm = vn.toISOString().slice(11, 16);
      const dateStr = vn.toISOString().slice(0, 10);
      if (dayOfWeek === 1 && hm >= '08:30' && hm < '09:00') {
        const last = db.prepare("SELECT value FROM settings WHERE key = 'auto_reorder_last_tg_date'").get()?.value || '';
        if (last !== dateStr) {
          db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('auto_reorder_last_tg_date', ?)").run(dateStr);
          await sendTelegramReorderDigest({ force: false }).catch(() => {});
        }
      }
    } catch (_) {}
  }, 10 * 60 * 1000);
}

module.exports = {
  router,
  getReorderCandidates,
  createQuickReorderFromOrder,
  sendTelegramReorderDigest,
  startAutoReorderScheduler
};
