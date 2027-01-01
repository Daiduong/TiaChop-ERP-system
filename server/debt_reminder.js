// server/debt_reminder.js - Quản lý nhắc nợ tự động theo chu kỳ khách hàng & Cảnh báo qua Telegram
const express = require('express');
const router = express.Router();
const { db } = require('./db');
const { encryptSecret, decryptSecret } = require('./crypto_vault');
const { requireRole } = require('./auth');
const { resolveDefaultVatRate } = require('./vat_policies');

const ALLOWED_REMINDER_DAYS = [0, 7, 15, 30];

// Khởi tạo bảng lịch sử nhắc nợ & cấu hình Telegram mặc định
function initDebtReminder() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS debt_reminder_logs (
      id TEXT PRIMARY KEY,
      customer_id TEXT,
      customer_name TEXT,
      overdue_amount REAL DEFAULT 0,
      overdue_days INTEGER DEFAULT 0,
      reminder_cycle_days INTEGER DEFAULT 0,
      channel TEXT DEFAULT 'TELEGRAM',
      status TEXT DEFAULT 'SENT',
      error_message TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS order_alert_logs (
      id TEXT PRIMARY KEY,
      alert_type TEXT NOT NULL, -- UNSENT_FACTORY, OVERDUE_DELIVERY, COMBINED
      unsent_count INTEGER DEFAULT 0,
      overdue_count INTEGER DEFAULT 0,
      summary TEXT,
      status TEXT DEFAULT 'SENT',
      error_message TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  ins.run('telegram_bot_token', '');
  ins.run('telegram_chat_id', '');
  ins.run('telegram_debt_enabled', '0');
  ins.run('telegram_debt_hour', '08:30');
  ins.run('telegram_unsent_enabled', '0');
  ins.run('telegram_overdue_delivery_enabled', '0');
  ins.run('telegram_order_alert_last_date', '');
  ins.run('telegram_daily_payment_invoice_enabled', '1');
  ins.run('telegram_daily_payment_invoice_hour', '17:30');
  ins.run('telegram_daily_payment_invoice_last_date', '');
}

initDebtReminder();

function escHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatVnd(n) {
  return new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ';
}

function cycleLabel(days) {
  const d = Number(days) || 0;
  if (d === 7) return '1 tuần (7 ngày)';
  if (d === 15) return '15 ngày';
  if (d === 30) return '1 tháng (30 ngày)';
  return d > 0 ? `${d} ngày` : 'Không nhắc';
}

function getTelegramSettings() {
  const rows = db.prepare(`
    SELECT key, value FROM settings
    WHERE key IN (
      'telegram_bot_token', 'telegram_chat_id', 'telegram_debt_enabled', 'telegram_debt_hour',
      'telegram_unsent_enabled', 'telegram_overdue_delivery_enabled', 'telegram_order_alert_last_date',
      'telegram_daily_payment_invoice_enabled', 'telegram_daily_payment_invoice_hour', 'telegram_daily_payment_invoice_last_date'
    )
  `).all();
  const cfg = {
    telegram_bot_token: '',
    telegram_chat_id: '',
    telegram_debt_enabled: '0',
    telegram_debt_hour: '08:30',
    telegram_unsent_enabled: '0',
    telegram_overdue_delivery_enabled: '0',
    telegram_order_alert_last_date: '',
    telegram_daily_payment_invoice_enabled: '1',
    telegram_daily_payment_invoice_hour: '17:30',
    telegram_daily_payment_invoice_last_date: ''
  };
  rows.forEach(r => {
    cfg[r.key] = r.key === 'telegram_bot_token' ? decryptSecret(r.value ?? '') : (r.value ?? '');
  });
  return cfg;
}

// Gửi tin nhắn Telegram (HTML)
async function sendTelegramMessage(botToken, chatId, htmlText) {
  if (!botToken || !chatId) {
    throw new Error('Chưa cấu hình đầy đủ Telegram Bot Token hoặc Chat ID');
  }
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: String(chatId).trim(),
      text: htmlText,
      parse_mode: 'HTML',
      disable_web_page_preview: true
    }),
    signal: AbortSignal.timeout(10000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.description || `Telegram API lỗi HTTP ${res.status}`);
  }
  return data;
}

// Parse SQLite timestamp (UTC) hoặc ISO thành milliseconds
function parseDbDateMs(val) {
  if (!val) return NaN;
  const s = String(val);
  const iso = s.includes('T') ? s : s.replace(' ', 'T') + (s.length <= 10 ? 'T00:00:00Z' : 'Z');
  return new Date(iso).getTime();
}

// Lấy danh sách KHÁCH HÀNG đang có công nợ quá hạn so với chu kỳ nhắc nợ đã cấu hình của khách
function getOverdueCustomers() {
  const rows = db.prepare(`
    SELECT c.id as customer_id, c.code as customer_code, c.name as customer_name, c.phone as customer_phone,
      COALESCE(c.debt_reminder_days, 0) as debt_reminder_days,
      c.last_debt_reminded_at,
      COUNT(o.id) as unpaid_orders_count,
      COALESCE(SUM(o.remaining_amount), 0) as total_debt,
      MIN(o.created_at) as oldest_unpaid_date
    FROM customers c
    JOIN orders o ON o.customer_id = c.id
    WHERE o.type = 'ORDER'
      AND o.status != 'CANCELLED'
      AND o.payment_status != 'PAID'
      AND o.remaining_amount > 0
      AND COALESCE(c.debt_reminder_days, 0) > 0
    GROUP BY c.id
    HAVING total_debt > 0
    ORDER BY total_debt DESC
  `).all();

  const nowMs = Date.now();
  const overdue = [];

  for (const r of rows) {
    const oldestMs = parseDbDateMs(r.oldest_unpaid_date);
    if (!Number.isFinite(oldestMs)) continue;
    const maxDebtDays = Math.max(0, Math.floor((nowMs - oldestMs) / 86400000));
    if (maxDebtDays < r.debt_reminder_days) continue;

    overdue.push({
      customer_id: r.customer_id,
      customer_code: r.customer_code,
      customer_name: r.customer_name,
      customer_phone: r.customer_phone,
      debt_reminder_days: r.debt_reminder_days,
      last_debt_reminded_at: r.last_debt_reminded_at,
      max_debt_days: maxDebtDays,
      unpaid_orders_count: r.unpaid_orders_count,
      overdue_amount: Number(r.total_debt) || 0
    });
  }

  return overdue;
}

// Ngày hiện tại theo giờ Việt Nam (YYYY-MM-DD)
function getVnDateStr(date = new Date()) {
  const vn = new Date(date.getTime() + 7 * 3600000);
  return vn.toISOString().slice(0, 10);
}

function getVnTimeHM(date = new Date()) {
  const vn = new Date(date.getTime() + 7 * 3600000);
  return vn.toISOString().slice(11, 16); // HH:MM
}

function wasRemindedToday(lastRemindedAt) {
  if (!lastRemindedAt) return false;
  const ms = parseDbDateMs(lastRemindedAt);
  if (!Number.isFinite(ms)) return false;
  return getVnDateStr(new Date(ms)) === getVnDateStr(new Date());
}

// Chạy kiểm tra và gửi cảnh báo Telegram cho Admin
async function runDebtReminderCheck({ force = false } = {}) {
  const cfg = getTelegramSettings();
  if (!force && cfg.telegram_debt_enabled !== '1') {
    return { skipped: true, reason: 'Chưa bật nhắc nợ tự động' };
  }
  if (!cfg.telegram_bot_token || !cfg.telegram_chat_id) {
    if (force) throw new Error('Vui lòng cấu hình Telegram Bot Token và Chat ID trước khi gửi');
    return { skipped: true, reason: 'Thiếu cấu hình Telegram' };
  }

  const allOverdue = getOverdueCustomers();
  const targets = force ? allOverdue : allOverdue.filter(c => !wasRemindedToday(c.last_debt_reminded_at));

  if (targets.length === 0) {
    return {
      sent: false,
      overdue_count: allOverdue.length,
      reminded_count: 0,
      message: allOverdue.length === 0
        ? 'Hiện không có khách hàng nào quá hạn công nợ theo chu kỳ đã cấu hình.'
        : 'Tất cả khách hàng quá hạn đều đã được gửi thông báo hôm nay.'
    };
  }

  const todayDisplay = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10).split('-').reverse().join('/');
  const totalOverdue = targets.reduce((s, c) => s + c.overdue_amount, 0);

  const lines = [
    `🚨 <b>CẢNH BÁO CÔNG NỢ QUÁ HẠN - IN TIA CHỚP</b>`,
    `📅 Ngày: <b>${todayDisplay}</b> | Số khách quá hạn: <b>${targets.length}</b>`,
    `💰 Tổng nợ quá hạn: <b>${escHtml(formatVnd(totalOverdue))}</b>`,
    `━━━━━━━━━━━━━━━━━━━━`
  ];

  targets.forEach((c, idx) => {
    const overdueExtra = c.max_debt_days - c.debt_reminder_days;
    lines.push(
      `\n<b>${idx + 1}. ${escHtml(c.customer_name)}</b> ${c.customer_code ? `(${escHtml(c.customer_code)})` : ''}`,
      c.customer_phone ? `📞 SĐT: <code>${escHtml(c.customer_phone)}</code>` : null,
      `⏱ Chu kỳ nhắc nợ: <b>${escHtml(cycleLabel(c.debt_reminder_days))}</b> | Đã nợ: <b>${c.max_debt_days} ngày</b>${overdueExtra > 0 ? ` (quá ${overdueExtra} ngày)` : ' (đến hạn)'}`,
      `💵 Tổng công nợ: <b>${escHtml(formatVnd(c.overdue_amount))}</b> (${c.unpaid_orders_count} đơn chưa tất toán)`
    );
  });

  const messageText = lines.filter(Boolean).join('\n');

  const insertLog = db.prepare(`
    INSERT INTO debt_reminder_logs (id, customer_id, customer_name, overdue_amount, overdue_days, reminder_cycle_days, channel, status, error_message)
    VALUES (?, ?, ?, ?, ?, ?, 'TELEGRAM', ?, ?)
  `);
  const updateCustomer = db.prepare(`UPDATE customers SET last_debt_reminded_at = CURRENT_TIMESTAMP WHERE id = ?`);

  try {
    await sendTelegramMessage(cfg.telegram_bot_token, cfg.telegram_chat_id, messageText);
    db.transaction(() => {
      for (const c of targets) {
        updateCustomer.run(c.customer_id);
        insertLog.run(
          `drl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          c.customer_id, c.customer_name, c.overdue_amount, c.max_debt_days, c.debt_reminder_days, 'SENT', ''
        );
      }
    })();
    console.log(`📨 [Debt Reminder] Đã gửi cảnh báo Telegram cho ${targets.length} khách quá hạn (Tổng: ${formatVnd(totalOverdue)})`);
    return {
      sent: true,
      overdue_count: allOverdue.length,
      reminded_count: targets.length,
      total_overdue_amount: totalOverdue
    };
  } catch (err) {
    for (const c of targets) {
      insertLog.run(
        `drl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        c.customer_id, c.customer_name, c.overdue_amount, c.max_debt_days, c.debt_reminder_days, 'FAILED', err.message
      );
    }
    throw err;
  }
}

// ==========================================
// QUÉT ĐƠN HÀNG CHƯA GỬI XƯỞNG & ĐƠN HÀNG QUÁ HẠN GIAO
// ==========================================
const ORDER_STATUS_VN = {
  PENDING_REVIEW: 'Chờ duyệt file & giá',
  ORDER_CONFIRMED: 'Đã chốt — Chờ gửi xưởng',
  IN_PRODUCTION: 'Đang in xưởng',
  PRODUCED: 'Đã có hàng',
  DELIVERING: 'Đang giao hàng'
};

function fmtDateVN(isoDate) {
  if (!isoDate) return 'Chưa hẹn';
  const s = String(isoDate).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.split('-').reverse().join('/') : s;
}

// 1. Đơn hàng chưa gửi xưởng (có hạng mục còn PENDING hoặc đơn đang PENDING_REVIEW / ORDER_CONFIRMED)
function getUnsentToFactoryOrders() {
  const rows = db.prepare(`
    SELECT o.id, o.code, o.status, o.created_at, o.delivery_deadline, o.total_selling,
           c.name AS customer_name, c.phone AS customer_phone,
           COUNT(oi.id) AS total_items,
           SUM(CASE WHEN oi.status = 'PENDING' THEN 1 ELSE 0 END) AS pending_items,
           GROUP_CONCAT(CASE WHEN oi.status = 'PENDING' THEN oi.item_name || ' (' || oi.quantity || ' ' || COALESCE(oi.unit, '') || ')' END, '; ') AS pending_summary
    FROM orders o
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN order_items oi ON oi.order_id = o.id
    WHERE o.type = 'ORDER'
      AND o.status IN ('PENDING_REVIEW', 'ORDER_CONFIRMED', 'IN_PRODUCTION')
    GROUP BY o.id
    HAVING pending_items > 0 OR (o.status IN ('PENDING_REVIEW', 'ORDER_CONFIRMED') AND total_items = 0)
    ORDER BY COALESCE(o.delivery_deadline, '9999-12-31') ASC, o.created_at ASC
  `).all();
  return rows;
}

// 2. Đơn hàng quá hạn giao (chưa hoàn tất / chưa hủy, có delivery_deadline < hôm nay giờ VN)
function getOverdueDeliveryOrders() {
  const todayVn = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const rows = db.prepare(`
    SELECT o.id, o.code, o.status, o.created_at, o.delivery_deadline, o.total_selling,
           c.name AS customer_name, c.phone AS customer_phone,
           CAST(julianday(?) - julianday(substr(o.delivery_deadline, 1, 10)) AS INTEGER) AS overdue_days,
           GROUP_CONCAT(oi.item_name || ' (' || oi.quantity || ' ' || COALESCE(oi.unit, '') || ')', '; ') AS items_summary
    FROM orders o
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN order_items oi ON oi.order_id = o.id
    WHERE o.type = 'ORDER'
      AND o.status NOT IN ('DELIVERED', 'COMPLETED', 'CANCELLED')
      AND o.delivery_deadline IS NOT NULL
      AND TRIM(o.delivery_deadline) != ''
      AND substr(o.delivery_deadline, 1, 10) < ?
    GROUP BY o.id
    ORDER BY overdue_days DESC, o.delivery_deadline ASC
  `).all(todayVn, todayVn);
  return rows;
}

// Chạy kiểm tra & gửi cảnh báo Telegram cho Đơn chưa gửi xưởng + Đơn quá hạn giao
async function runOrderAlertCheck({ force = false, type = 'all' } = {}) {
  const cfg = getTelegramSettings();
  const checkUnsent = force ? (type === 'all' || type === 'unsent') : (cfg.telegram_unsent_enabled === '1');
  const checkOverdue = force ? (type === 'all' || type === 'overdue_delivery') : (cfg.telegram_overdue_delivery_enabled === '1');

  if (!force && !checkUnsent && !checkOverdue) {
    return { skipped: true, reason: 'Chưa bật cảnh báo đơn hàng tự động' };
  }
  if (!cfg.telegram_bot_token || !cfg.telegram_chat_id) {
    if (force) throw new Error('Vui lòng cấu hình Telegram Bot Token và Chat ID trước khi gửi');
    return { skipped: true, reason: 'Thiếu cấu hình Telegram' };
  }

  const todayVn = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  if (!force && cfg.telegram_order_alert_last_date === todayVn) {
    return { skipped: true, reason: 'Đã gửi cảnh báo đơn hàng hôm nay' };
  }

  const unsentOrders = checkUnsent ? getUnsentToFactoryOrders() : [];
  const overdueOrders = checkOverdue ? getOverdueDeliveryOrders() : [];

  if (unsentOrders.length === 0 && overdueOrders.length === 0) {
    return {
      sent: false,
      unsent_count: 0,
      overdue_delivery_count: 0,
      message: 'Hiện không có đơn hàng nào chưa gửi xưởng hoặc quá hạn giao!'
    };
  }

  const todayDisplay = todayVn.split('-').reverse().join('/');
  const lines = [
    `📦 <b>CẢNH BÁO TIẾN ĐỘ ĐƠN HÀNG - IN TIA CHỚP</b>`,
    `📅 Ngày: <b>${todayDisplay}</b>`,
    checkUnsent ? `🏭 Đơn chưa gửi xưởng: <b>${unsentOrders.length} đơn</b>` : null,
    checkOverdue ? `⏰ Đơn quá hạn giao: <b>${overdueOrders.length} đơn</b>` : null,
    `━━━━━━━━━━━━━━━━━━━━`
  ];

  if (overdueOrders.length > 0) {
    lines.push(`\n🔴 <b>ĐƠN HÀNG QUÁ HẠN GIAO (${overdueOrders.length} đơn):</b>`);
    overdueOrders.slice(0, 15).forEach((o, idx) => {
      const stLabel = ORDER_STATUS_VN[o.status] || o.status;
      lines.push(
        `<b>${idx + 1}. ${escHtml(o.code)}</b> — ${escHtml(o.customer_name || 'Khách lẻ')}`,
        `   ⏰ Hạn giao: <b>${fmtDateVN(o.delivery_deadline)}</b> (trễ <b>${o.overdue_days} ngày</b>) • TT: <i>${escHtml(stLabel)}</i>`,
        o.items_summary ? `   📄 ${escHtml(String(o.items_summary).slice(0, 120))}` : null
      );
    });
    if (overdueOrders.length > 15) lines.push(`<i>... và ${overdueOrders.length - 15} đơn quá hạn khác.</i>`);
  }

  if (unsentOrders.length > 0) {
    lines.push(`\n🟡 <b>ĐƠN HÀNG CHƯA GỬI XƯỞNG (${unsentOrders.length} đơn):</b>`);
    unsentOrders.slice(0, 15).forEach((o, idx) => {
      const stLabel = ORDER_STATUS_VN[o.status] || o.status;
      lines.push(
        `<b>${idx + 1}. ${escHtml(o.code)}</b> — ${escHtml(o.customer_name || 'Khách lẻ')}`,
        `   🏭 Chưa gửi: <b>${o.pending_items || 1} món</b> • Hạn giao: <b>${fmtDateVN(o.delivery_deadline)}</b> • TT: <i>${escHtml(stLabel)}</i>`,
        o.pending_summary ? `   📄 ${escHtml(String(o.pending_summary).slice(0, 120))}` : null
      );
    });
    if (unsentOrders.length > 15) lines.push(`<i>... và ${unsentOrders.length - 15} đơn chưa gửi xưởng khác.</i>`);
  }

  const messageText = lines.filter(Boolean).join('\n');
  const alertType = (unsentOrders.length > 0 && overdueOrders.length > 0)
    ? 'COMBINED'
    : (overdueOrders.length > 0 ? 'OVERDUE_DELIVERY' : 'UNSENT_FACTORY');
  const summary = `${unsentOrders.length} đơn chưa gửi xưởng, ${overdueOrders.length} đơn quá hạn giao`;

  const insertLog = db.prepare(`
    INSERT INTO order_alert_logs (id, alert_type, unsent_count, overdue_count, summary, status, error_message)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  try {
    await sendTelegramMessage(cfg.telegram_bot_token, cfg.telegram_chat_id, messageText);
    insertLog.run(`oal_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, alertType, unsentOrders.length, overdueOrders.length, summary, 'SENT', '');
    if (!force) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('telegram_order_alert_last_date', todayVn);
    }
    console.log(`📨 [Order Alert] Đã gửi cảnh báo Telegram: ${summary}`);
    return {
      sent: true,
      unsent_count: unsentOrders.length,
      overdue_delivery_count: overdueOrders.length,
      summary
    };
  } catch (err) {
    insertLog.run(`oal_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, alertType, unsentOrders.length, overdueOrders.length, summary, 'FAILED', err.message);
    throw err;
  }
}

// 3. Tổng hợp đơn hàng đã nhận tiền trong ngày & cảnh báo xuất Hóa Đơn VAT
function getDailyPaidAndInvoiceSummary(dateIso = null) {
  const targetDate = (dateIso && /^\d{4}-\d{2}-\d{2}$/.test(dateIso))
    ? dateIso
    : new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

  // Danh sách các đơn hàng có giao dịch thu tiền (INCOME) trong ngày targetDate (giờ VN)
  const paidToday = db.prepare(`
    SELECT
      o.id, o.code, o.status, o.total_selling, o.deposit_amount, o.remaining_amount,
      o.payment_status, o.vat_rate, o.vat_amount, o.vat_invoice_no, o.vat_invoiced_at,
      c.name AS customer_name, c.tax_code AS customer_tax_code,
      SUM(t.amount) AS received_today,
      COUNT(t.id) AS tx_count,
      GROUP_CONCAT(DISTINCT COALESCE(t.payment_method, 'BANK_TRANSFER')) AS payment_methods
    FROM transactions t
    JOIN orders o ON o.id = t.order_id
    LEFT JOIN customers c ON c.id = o.customer_id
    WHERE t.type LIKE 'INCOME%'
      AND t.order_id IS NOT NULL
      AND o.status != 'CANCELLED'
      AND date(COALESCE(t.transaction_date, t.created_at), '+7 hours') = ?
    GROUP BY o.id
    ORDER BY MAX(COALESCE(t.transaction_date, t.created_at)) DESC
  `).all(targetDate).map(r => {
    const hasVat = (Number(r.vat_rate) || 0) > 0 || (Number(r.vat_amount) || 0) > 0;
    const isInvoiced = !!(String(r.vat_invoice_no || '').trim() || r.vat_invoiced_at);
    return {
      ...r,
      received_today: Math.round(Number(r.received_today) || 0),
      total_selling: Math.round(Number(r.total_selling) || 0),
      deposit_amount: Math.max(0, Math.round((Number(r.total_selling) || 0) - (Number(r.remaining_amount) || 0))),
      remaining_amount: Math.round(Number(r.remaining_amount) || 0),
      has_vat: hasVat,
      is_invoiced: isInvoiced,
      needs_invoice: hasVat && !isInvoiced
    };
  });

  // Toàn bộ các đơn có VAT đã nhận tiền (từ hôm nay hoặc trước đó) nhưng CHƯA XUẤT HÓA ĐƠN
  const pendingVatOrders = db.prepare(`
    SELECT
      o.id, o.code, o.created_at, o.updated_at, o.total_selling, o.deposit_amount, o.remaining_amount,
      o.payment_status, o.vat_rate, o.vat_amount,
      c.name AS customer_name, c.tax_code AS customer_tax_code
    FROM orders o
    LEFT JOIN customers c ON c.id = o.customer_id
    WHERE o.type = 'ORDER'
      AND o.status != 'CANCELLED'
      AND (COALESCE(o.total_selling, 0) - COALESCE(o.remaining_amount, 0)) > 0
      AND (COALESCE(o.vat_rate, 0) > 0 OR COALESCE(o.vat_amount, 0) > 0)
      AND (o.vat_invoice_no IS NULL OR TRIM(o.vat_invoice_no) = '')
      AND o.vat_invoiced_at IS NULL
    ORDER BY o.updated_at DESC
    LIMIT 30
  `).all().map(r => ({
    ...r,
    total_selling: Math.round(Number(r.total_selling) || 0),
    deposit_amount: Math.max(0, Math.round((Number(r.total_selling) || 0) - (Number(r.remaining_amount) || 0))),
    vat_amount: Math.round(Number(r.vat_amount) || 0)
  }));

  const todayIds = new Set(paidToday.map(x => x.id));
  const backlogPendingVat = pendingVatOrders.filter(x => !todayIds.has(x.id));
  const totalReceivedToday = paidToday.reduce((s, r) => s + r.received_today, 0);
  const todayNeedInvoiceCount = paidToday.filter(r => r.needs_invoice).length;

  return {
    date: targetDate,
    paid_today: paidToday,
    paid_today_count: paidToday.length,
    total_received_today: totalReceivedToday,
    today_need_invoice_count: todayNeedInvoiceCount,
    pending_vat_orders: pendingVatOrders,
    pending_vat_count: pendingVatOrders.length,
    backlog_pending_vat: backlogPendingVat
  };
}

async function runDailyPaymentInvoiceReport({ force = false, dateIso = null } = {}) {
  const cfg = getTelegramSettings();
  if (!force && cfg.telegram_daily_payment_invoice_enabled !== '1') {
    return { skipped: true, reason: 'Chưa bật báo cáo thu tiền & xuất HĐ tự động' };
  }
  if (!cfg.telegram_bot_token || !cfg.telegram_chat_id) {
    if (force) throw new Error('Vui lòng cấu hình Telegram Bot Token và Chat ID trước khi gửi');
    return { skipped: true, reason: 'Thiếu cấu hình Telegram' };
  }

  const todayVn = (dateIso && /^\d{4}-\d{2}-\d{2}$/.test(dateIso))
    ? dateIso
    : new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

  if (!force && cfg.telegram_daily_payment_invoice_last_date === todayVn) {
    return { skipped: true, reason: 'Đã gửi báo cáo thu tiền & xuất HĐ hôm nay' };
  }

  const data = getDailyPaidAndInvoiceSummary(todayVn);
  if (data.paid_today_count === 0 && data.pending_vat_count === 0) {
    return {
      sent: false,
      paid_today_count: 0,
      pending_vat_count: 0,
      message: 'Hôm nay chưa có đơn nhận tiền và không có đơn tồn nào cần xuất hóa đơn VAT.'
    };
  }

  const todayDisplay = todayVn.split('-').reverse().join('/');
  const lines = [
    `💰 <b>TỔNG HỢP THU TIỀN &amp; CẢNH BÁO XUẤT HÓA ĐƠN</b>`,
    `📅 Ngày: <b>${todayDisplay}</b>`,
    `💵 Tổng tiền nhận hôm nay: <b>${formatVnd(data.total_received_today)}</b> (${data.paid_today_count} đơn)`,
    `🧾 Đơn đã thu tiền <b>CHƯA XUẤT HĐ VAT</b>: <b>${data.pending_vat_count} đơn</b>${data.today_need_invoice_count > 0 ? ` (trong đó <b>${data.today_need_invoice_count} đơn</b> thu hôm nay)` : ''}`,
    `━━━━━━━━━━━━━━━━━━━━`
  ];

  if (data.paid_today.length > 0) {
    const defaultVatRate = resolveDefaultVatRate().vat_rate;
    lines.push(`\n✅ <b>1. ĐƠN HÀNG ĐÃ NHẬN TIỀN HÔM NAY (${data.paid_today.length} đơn):</b>`);
    data.paid_today.slice(0, 20).forEach((o, idx) => {
      const displayVatRate = Number(o.vat_rate) > 0 ? Number(o.vat_rate) : defaultVatRate;
      const vatPctLabel = displayVatRate > 0 ? ` (${displayVatRate}%)` : '';
      const invBadge = o.needs_invoice
        ? `🚨 <b>CHƯA XUẤT HĐ VAT${vatPctLabel}</b>`
        : (o.is_invoiced ? `✅ Đã xuất HĐ: <code>${escHtml(o.vat_invoice_no || 'Đã xuất')}</code>` : '⚪ Không VAT');
      const payBadge = o.payment_status === 'PAID' ? 'Đã TT đủ' : `Còn nợ ${formatVnd(o.remaining_amount)}`;
      lines.push(
        `<b>${idx + 1}. ${escHtml(o.code)}</b> — ${escHtml(o.customer_name || 'Khách lẻ')}${o.customer_tax_code ? ` (MST: <code>${escHtml(o.customer_tax_code)}</code>)` : ''}`,
        `   💵 Thu hôm nay: <b>+${formatVnd(o.received_today)}</b> • Tổng đơn: ${formatVnd(o.total_selling)} (<i>${payBadge}</i>)`,
        `   ${invBadge}`
      );
    });
    if (data.paid_today.length > 20) {
      lines.push(`<i>... và ${data.paid_today.length - 20} đơn nhận tiền khác.</i>`);
    }
  } else {
    lines.push(`\nℹ️ Hôm nay chưa phát sinh giao dịch thu tiền đơn hàng mới.`);
  }

  if (data.backlog_pending_vat.length > 0) {
    lines.push(`\n🚨 <b>2. CẢNH BÁO ĐƠN ĐÃ THU TIỀN TỪ TRƯỚC CHƯA XUẤT HĐ (${data.backlog_pending_vat.length} đơn):</b>`);
    data.backlog_pending_vat.slice(0, 12).forEach((o, idx) => {
      lines.push(
        `<b>${idx + 1}. ${escHtml(o.code)}</b> — ${escHtml(o.customer_name || 'Khách lẻ')}${o.customer_tax_code ? ` (MST: <code>${escHtml(o.customer_tax_code)}</code>)` : ''}`,
        `   💵 Đã thu: <b>${formatVnd(o.deposit_amount)}</b> / ${formatVnd(o.total_selling)} • VAT: ${formatVnd(o.vat_amount)}`
      );
    });
    if (data.backlog_pending_vat.length > 12) {
      lines.push(`<i>... và ${data.backlog_pending_vat.length - 12} đơn tồn chưa xuất HĐ khác.</i>`);
    }
  }

  const messageText = lines.filter(Boolean).join('\n');
  const summary = `Thu ${formatVnd(data.total_received_today)} (${data.paid_today_count} đơn) • ${data.pending_vat_count} đơn cần xuất HĐ VAT`;

  const insertLog = db.prepare(`
    INSERT INTO order_alert_logs (id, alert_type, unsent_count, overdue_count, summary, status, error_message)
    VALUES (?, 'DAILY_PAYMENT_INVOICE', ?, ?, ?, ?, ?)
  `);

  try {
    await sendTelegramMessage(cfg.telegram_bot_token, cfg.telegram_chat_id, messageText);
    insertLog.run(`dpi_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, data.paid_today_count, data.pending_vat_count, summary, 'SENT', '');
    if (!force) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('telegram_daily_payment_invoice_last_date', todayVn);
    }
    console.log(`📨 [Daily Payment & VAT Alert] Đã gửi Telegram: ${summary}`);
    return {
      sent: true,
      paid_today_count: data.paid_today_count,
      total_received_today: data.total_received_today,
      pending_vat_count: data.pending_vat_count,
      summary
    };
  } catch (err) {
    insertLog.run(`dpi_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, data.paid_today_count, data.pending_vat_count, summary, 'FAILED', err.message);
    throw err;
  }
}

// ==========================================
// BACKGROUND SCHEDULER (Kiểm tra mỗi 5 phút)
// ==========================================
let schedulerStarted = false;
function startDebtReminderScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const tick = async () => {
    try {
      const cfg = getTelegramSettings();
      if (!cfg.telegram_bot_token || !cfg.telegram_chat_id) return;

      const targetHM = /^\d{2}:\d{2}$/.test(cfg.telegram_debt_hour) ? cfg.telegram_debt_hour : '08:30';
      const nowHM = getVnTimeHM();
      if (nowHM >= targetHM) {
        if (cfg.telegram_debt_enabled === '1') {
          await runDebtReminderCheck({ force: false });
        }
        if (cfg.telegram_unsent_enabled === '1' || cfg.telegram_overdue_delivery_enabled === '1') {
          await runOrderAlertCheck({ force: false });
        }
      }

      // Tổng hợp đơn đã nhận tiền trong ngày & cảnh báo xuất Hóa Đơn VAT (mặc định 17:30 cuối ngày)
      const targetInvoiceHM = /^\d{2}:\d{2}$/.test(cfg.telegram_daily_payment_invoice_hour)
        ? cfg.telegram_daily_payment_invoice_hour
        : '17:30';
      if (nowHM >= targetInvoiceHM && cfg.telegram_daily_payment_invoice_enabled === '1') {
        await runDailyPaymentInvoiceReport({ force: false });
      }
    } catch (err) {
      console.warn('[Telegram Alert Scheduler Error]:', err.message);
    }
  };

  // Kiểm tra lần đầu sau 15s khi server khởi chạy, sau đó định kỳ mỗi 5 phút
  setTimeout(tick, 15000);
  setInterval(tick, 5 * 60 * 1000);
}

// ==========================================
// API ROUTES (mounted at /api/admin — chỉ ADMIN được truy cập)
// ==========================================
const maskToken = t => (t ? `••••••${String(t).slice(-6)}` : '');

// Lấy cấu hình Telegram (nhắc nợ + cảnh báo đơn hàng)
router.get('/telegram-config', requireRole('ADMIN'), (req, res) => {
  try {
    const cfg = getTelegramSettings();
    const dailyInv = getDailyPaidAndInvoiceSummary();
    res.json({
      telegram_debt_enabled: cfg.telegram_debt_enabled === '1',
      telegram_unsent_enabled: cfg.telegram_unsent_enabled === '1',
      telegram_overdue_delivery_enabled: cfg.telegram_overdue_delivery_enabled === '1',
      telegram_debt_hour: cfg.telegram_debt_hour || '08:30',
      telegram_daily_payment_invoice_enabled: cfg.telegram_daily_payment_invoice_enabled === '1',
      telegram_daily_payment_invoice_hour: cfg.telegram_daily_payment_invoice_hour || '17:30',
      telegram_chat_id: cfg.telegram_chat_id || '',
      has_bot_token: !!cfg.telegram_bot_token,
      bot_token_masked: maskToken(cfg.telegram_bot_token),
      overdue_count: getOverdueCustomers().length,
      unsent_orders_count: getUnsentToFactoryOrders().length,
      overdue_delivery_count: getOverdueDeliveryOrders().length,
      paid_today_count: dailyInv.paid_today_count,
      total_received_today: dailyInv.total_received_today,
      pending_vat_count: dailyInv.pending_vat_count
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Lưu cấu hình Telegram (chỉ Admin)
router.put('/telegram-config', requireRole('ADMIN'), (req, res) => {
  try {
    const {
      telegram_bot_token, telegram_chat_id, telegram_debt_enabled, telegram_debt_hour,
      telegram_unsent_enabled, telegram_overdue_delivery_enabled,
      telegram_daily_payment_invoice_enabled, telegram_daily_payment_invoice_hour
    } = req.body || {};
    const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    const toFlag = v => (v === true || v === 1 || v === '1') ? '1' : '0';

    db.transaction(() => {
      if (telegram_bot_token !== undefined && String(telegram_bot_token).trim() !== '') {
        up.run('telegram_bot_token', encryptSecret(String(telegram_bot_token).trim()));
      }
      if (telegram_chat_id !== undefined) {
        up.run('telegram_chat_id', String(telegram_chat_id).trim());
      }
      if (telegram_debt_enabled !== undefined) {
        up.run('telegram_debt_enabled', toFlag(telegram_debt_enabled));
      }
      if (telegram_unsent_enabled !== undefined) {
        up.run('telegram_unsent_enabled', toFlag(telegram_unsent_enabled));
      }
      if (telegram_overdue_delivery_enabled !== undefined) {
        up.run('telegram_overdue_delivery_enabled', toFlag(telegram_overdue_delivery_enabled));
      }
      if (telegram_debt_hour !== undefined && /^\d{2}:\d{2}$/.test(String(telegram_debt_hour).trim())) {
        up.run('telegram_debt_hour', String(telegram_debt_hour).trim());
      }
      if (telegram_daily_payment_invoice_enabled !== undefined) {
        up.run('telegram_daily_payment_invoice_enabled', toFlag(telegram_daily_payment_invoice_enabled));
      }
      if (telegram_daily_payment_invoice_hour !== undefined && /^\d{2}:\d{2}$/.test(String(telegram_daily_payment_invoice_hour).trim())) {
        up.run('telegram_daily_payment_invoice_hour', String(telegram_daily_payment_invoice_hour).trim());
      }
    })();

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Xem tổng hợp đơn đã nhận tiền trong ngày & cảnh báo xuất HĐ VAT
router.get('/daily-payment-invoice/summary', requireRole('ADMIN'), (req, res) => {
  try {
    res.json(getDailyPaidAndInvoiceSummary(req.query?.date || null));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Chạy gửi ngay báo cáo tổng hợp đơn nhận tiền trong ngày & cảnh báo xuất HĐ qua Telegram
router.post('/daily-payment-invoice/run', requireRole('ADMIN'), async (req, res) => {
  try {
    const result = await runDailyPaymentInvoiceReport({ force: true, dateIso: req.body?.date || null });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Chạy kiểm tra & gửi cảnh báo Đơn chưa gửi xưởng / Quá hạn giao qua Telegram ngay lập tức
router.post('/order-alerts/run', requireRole('ADMIN'), async (req, res) => {
  try {
    const type = req.body?.type || 'all';
    const result = await runOrderAlertCheck({ force: true, type });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Lịch sử gửi cảnh báo đơn hàng
router.get('/order-alerts/logs', requireRole('ADMIN'), (req, res) => {
  try {
    const logs = db.prepare('SELECT * FROM order_alert_logs ORDER BY created_at DESC LIMIT 30').all();
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Gửi tin nhắn test Telegram (chỉ Admin)
router.post('/telegram-test', requireRole('ADMIN'), async (req, res) => {
  try {
    const cfg = getTelegramSettings();
    const token = (req.body?.telegram_bot_token && String(req.body.telegram_bot_token).trim()) || cfg.telegram_bot_token;
    const chatId = (req.body?.telegram_chat_id && String(req.body.telegram_chat_id).trim()) || cfg.telegram_chat_id;

    if (!token || !chatId) {
      return res.status(400).json({ error: 'Vui lòng nhập Telegram Bot Token và Chat ID để kiểm tra' });
    }

    const nowVn = new Date(Date.now() + 7 * 3600000).toISOString().replace('T', ' ').slice(0, 19);
    await sendTelegramMessage(
      token,
      chatId,
      `✅ <b>Kết nối Telegram thành công!</b>\n🏢 Hệ thống <b>ERP In Tia Chớp</b> đã sẵn sàng gửi cảnh báo công nợ quá hạn tự động.\n🕒 Thời gian test: <code>${nowVn}</code>`
    );
    res.json({ success: true, message: 'Đã gửi tin nhắn thử nghiệm tới Telegram thành công!' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Chạy kiểm tra & gửi cảnh báo công nợ quá hạn qua Telegram ngay lập tức (chỉ Admin)
router.post('/debt-reminder/run', requireRole('ADMIN'), async (req, res) => {
  try {
    const result = await runDebtReminderCheck({ force: true });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Xem lịch sử gửi nhắc nợ gần đây (chỉ Admin)
router.get('/debt-reminder/logs', requireRole('ADMIN'), (req, res) => {
  try {
    const logs = db.prepare('SELECT * FROM debt_reminder_logs ORDER BY created_at DESC LIMIT 30').all();
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = {
  router,
  ALLOWED_REMINDER_DAYS,
  getOverdueCustomers,
  getDailyPaidAndInvoiceSummary,
  runDebtReminderCheck,
  runDailyPaymentInvoiceReport,
  startDebtReminderScheduler,
  parseDbDateMs
};

