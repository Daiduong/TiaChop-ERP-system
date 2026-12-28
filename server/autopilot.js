// server/autopilot.js - Zero-Touch AI Print Autopilot:
// 1. AI Preflight kiểm tra file in tự động (PDF / PNG / JPG: kích thước, DPI, hệ màu, số trang, tràn lề)
// 2. VietQR Thanh toán & Webhook tự động gạch nợ (SePay / Casso / Generic)
// 3. Smart Auto-Routing điều phối xưởng tối ưu theo chuyên môn, tải xưởng & độ uy tín giá
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { db } = require('./db');
const { encryptSecret, decryptSecret } = require('./crypto_vault');

const webhookRouter = express.Router();
const apiRouter = express.Router();

// ==========================================
// 0. CẤU HÌNH AUTOPILOT & BẢNG LOG WEBHOOK
// ==========================================
db.exec(`
  CREATE TABLE IF NOT EXISTS payment_webhook_logs (
    id TEXT PRIMARY KEY,
    provider TEXT DEFAULT 'VIETQR',
    order_id TEXT,
    order_code TEXT,
    amount REAL DEFAULT 0,
    ref_code TEXT,
    status TEXT DEFAULT 'MATCHED',
    raw_content TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

function getAutopilotSettings() {
  const rows = db.prepare(`
    SELECT key, value FROM settings
    WHERE key IN (
      'bank_name', 'bank_account', 'bank_holder',
      'vietqr_webhook_secret', 'autopilot_auto_confirm_on_paid', 'autopilot_auto_route_enabled',
      'telegram_bot_token', 'telegram_chat_id'
    )
  `).all();
  const cfg = {};
  rows.forEach(r => {
    cfg[r.key] = (r.key === 'vietqr_webhook_secret' || r.key === 'telegram_bot_token')
      ? decryptSecret(r.value)
      : r.value;
  });

  if (!cfg.vietqr_webhook_secret) {
    const secret = 'tc_vqr_' + crypto.randomBytes(12).toString('hex');
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('vietqr_webhook_secret', encryptSecret(secret));
    cfg.vietqr_webhook_secret = secret;
  }
  if (cfg.autopilot_auto_confirm_on_paid === undefined) {
    cfg.autopilot_auto_confirm_on_paid = '1';
  }
  return cfg;
}

const BANK_CODE_MAP = [
  [/vietcombank|vcb/i, 'VCB'],
  [/techcombank|tcb/i, 'TCB'],
  [/mbbank|mb\b|quan doi/i, 'MB'],
  [/acb|a chau/i, 'ACB'],
  [/bidv/i, 'BIDV'],
  [/vietinbank|icb|cong thuong/i, 'ICB'],
  [/vpbank|vpb/i, 'VPB'],
  [/tpbank|tpb|tien phong/i, 'TPB'],
  [/sacombank|stb/i, 'STB'],
  [/agribank|vba/i, 'VBA'],
  [/hdbank|hdb/i, 'HDB'],
  [/vib/i, 'VIB'],
  [/shb/i, 'SHB'],
  [/ocb|phuong dong/i, 'OCB'],
  [/eximbank|eib/i, 'EIB'],
  [/msb|hang hai/i, 'MSB'],
  [/seabank/i, 'SEAB'],
  [/nam a|nab/i, 'NAB'],
  [/lienviet|lpbank/i, 'LPB']
];

function resolveVietQrBankCode(bankName) {
  const s = String(bankName || '').trim();
  for (const [re, code] of BANK_CODE_MAP) {
    if (re.test(s)) return code;
  }
  return 'VCB';
}

function buildVietQrInfo(order) {
  const cfg = getAutopilotSettings();
  const bankCode = resolveVietQrBankCode(cfg.bank_name);
  const accountNo = String(cfg.bank_account || '').replace(/\s+/g, '');
  const accountName = String(cfg.bank_holder || 'IN TIA CHOP').trim();
  const totalSelling = Math.round(Number(order.total_selling) || 0);
  const depositAmt = Math.round(Number(order.deposit_amount) || 0);
  const remaining = order.remaining_amount !== undefined && order.remaining_amount !== null
    ? Math.max(0, Math.round(Number(order.remaining_amount) || 0))
    : Math.max(0, totalSelling - depositAmt);
  const addInfo = `TT ${order.code}`;
  const qrUrl = accountNo
    ? `https://img.vietqr.io/image/${bankCode}-${accountNo}-compact2.png?amount=${remaining}&addInfo=${encodeURIComponent(addInfo)}&accountName=${encodeURIComponent(accountName)}`
    : '';
  return {
    bank_code: bankCode,
    bank_name: cfg.bank_name || bankCode,
    account_no: accountNo,
    account_name: accountName,
    amount: remaining,
    transfer_content: addInfo,
    qr_url: qrUrl
  };
}

// ==========================================
// 1. AI PREFLIGHT ENGINE (PDF / PNG / JPG)
// ==========================================
function parsePngDimensions(buf) {
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A, IHDR width@16, height@20 (big-endian uint32)
  if (buf.length < 24) return null;
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4E || buf[3] !== 0x47) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function parseJpegDimensions(buf) {
  if (buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  let offset = 2;
  while (offset + 8 < buf.length) {
    if (buf[offset] !== 0xFF) { offset++; continue; }
    const marker = buf[offset + 1];
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    if (
      (marker >= 0xC0 && marker <= 0xC3) ||
      (marker >= 0xC5 && marker <= 0xC7) ||
      (marker >= 0xC9 && marker <= 0xCB) ||
      (marker >= 0xCD && marker <= 0xCF)
    ) {
      const height = buf.readUInt16BE(offset + 5);
      const width = buf.readUInt16BE(offset + 7);
      return { width, height };
    }
    if (marker === 0xD9 || marker === 0xDA) break;
    const len = buf.readUInt16BE(offset + 2);
    if (len < 2) break;
    offset += 2 + len;
  }
  return null;
}

function parsePdfMetadata(buf) {
  // Quét phần text Latin1 của PDF (đọc tối đa 2MB đầu + 512KB cuối để cực nhanh ngay cả với file lớn)
  const headStr = buf.slice(0, Math.min(buf.length, 2 * 1024 * 1024)).toString('latin1');
  const tailStr = buf.length > 2 * 1024 * 1024
    ? buf.slice(Math.max(0, buf.length - 512 * 1024)).toString('latin1')
    : '';
  const text = headStr + '\n' + tailStr;

  const parseBox = (name) => {
    const m = text.match(new RegExp(`\\/${name}\\s*\\[\\s*(-?[\\d.]+)\\s+(-?[\\d.]+)\\s+(-?[\\d.]+)\\s+(-?[\\d.]+)\\s*\\]`));
    if (!m) return null;
    const wPt = Math.abs(parseFloat(m[3]) - parseFloat(m[1]));
    const hPt = Math.abs(parseFloat(m[4]) - parseFloat(m[2]));
    return {
      widthMm: Math.round(wPt * 0.352778 * 10) / 10,
      heightMm: Math.round(hPt * 0.352778 * 10) / 10
    };
  };

  const mediaBox = parseBox('MediaBox');
  const trimBox = parseBox('TrimBox');
  const bleedBox = parseBox('BleedBox');

  let pages = 0;
  const countMatches = [...text.matchAll(/\/Count\s+(\d+)/g)].map(m => parseInt(m[1], 10));
  if (countMatches.length) {
    pages = Math.max(...countMatches);
  } else {
    const pageMatches = text.match(/\/Type\s*\/Page\b/g);
    pages = pageMatches ? pageMatches.length : 1;
  }

  const hasCmyk = /\/DeviceCMYK|CMYK/i.test(text);
  const hasRgb = /\/DeviceRGB|sRGB/i.test(text);
  const colorSpace = hasCmyk ? (hasRgb ? 'CMYK + RGB' : 'CMYK') : (hasRgb ? 'RGB' : 'UNKNOWN');

  let hasBleed = false;
  if (mediaBox && trimBox) {
    const dw = mediaBox.widthMm - trimBox.widthMm;
    const dh = mediaBox.heightMm - trimBox.heightMm;
    if (dw >= 1.5 && dh >= 1.5) hasBleed = true;
  } else if (bleedBox && trimBox) {
    if ((bleedBox.widthMm - trimBox.widthMm) >= 1.5) hasBleed = true;
  }

  return {
    widthMm: (trimBox || mediaBox)?.widthMm || 0,
    heightMm: (trimBox || mediaBox)?.heightMm || 0,
    mediaWidthMm: mediaBox?.widthMm || 0,
    mediaHeightMm: mediaBox?.heightMm || 0,
    pages: Math.max(1, pages),
    colorSpace,
    hasBleed
  };
}

function analyzePrintFileBuffer(buf, fileName = '', opts = {}) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  const targetW = Number(opts.targetWidthMm) || 0;
  const targetH = Number(opts.targetHeightMm) || 0;
  const expectedSides = Number(opts.expectedSides) || 0;
  const sizeMb = Number((buf.length / (1024 * 1024)).toFixed(2));

  const checks = [];
  const result = {
    file_name: fileName,
    file_type: ext.replace('.', '').toUpperCase() || 'FILE',
    file_size_mb: sizeMb,
    detected_width_mm: 0,
    detected_height_mm: 0,
    pixel_width: 0,
    pixel_height: 0,
    dpi: 0,
    pages: 1,
    color_space: 'UNKNOWN',
    has_bleed: false,
    status: 'PASS',
    score: 100,
    checks,
    summary: ''
  };

  if (ext === '.pdf') {
    const meta = parsePdfMetadata(buf);
    result.detected_width_mm = meta.widthMm;
    result.detected_height_mm = meta.heightMm;
    result.pages = meta.pages;
    result.color_space = meta.colorSpace;
    result.has_bleed = meta.hasBleed;

    // 1. Kiểm tra kích thước
    if (meta.widthMm > 0 && meta.heightMm > 0) {
      if (targetW > 0 && targetH > 0) {
        const matchNormal = Math.abs(meta.widthMm - targetW) <= 8 && Math.abs(meta.heightMm - targetH) <= 8;
        const matchRotated = Math.abs(meta.widthMm - targetH) <= 8 && Math.abs(meta.heightMm - targetW) <= 8;
        const ratioA = Math.max(meta.widthMm, meta.heightMm) / Math.max(1, Math.min(meta.widthMm, meta.heightMm));
        const ratioT = Math.max(targetW, targetH) / Math.max(1, Math.min(targetW, targetH));
        const ratioDiff = Math.abs(ratioA - ratioT) / ratioT;

        if (matchNormal || matchRotated) {
          checks.push({ key: 'size', label: 'Kích thước file PDF', status: 'pass', detail: `${meta.widthMm} × ${meta.heightMm} mm — Khớp kích thước đặt in (${targetW} × ${targetH} mm)` });
        } else if (ratioDiff <= 0.06) {
          checks.push({ key: 'size', label: 'Kích thước file PDF', status: 'warn', detail: `File ${meta.widthMm} × ${meta.heightMm} mm khác kích thước đặt (${targetW} × ${targetH} mm) nhưng đúng tỷ lệ — xưởng có thể scale vừa khổ.` });
        } else {
          checks.push({ key: 'size', label: 'Kích thước file PDF', status: 'fail', detail: `File ${meta.widthMm} × ${meta.heightMm} mm sai lệch tỷ lệ so với khổ đặt (${targetW} × ${targetH} mm). Cần kiểm tra lại trước khi in!` });
        }
      } else {
        checks.push({ key: 'size', label: 'Kích thước file PDF', status: 'pass', detail: `Phát hiện khổ ${meta.widthMm} × ${meta.heightMm} mm` });
      }
    }

    // 2. Kiểm tra tràn lề (Bleed)
    if (meta.hasBleed) {
      checks.push({ key: 'bleed', label: 'Tràn lề xén (Bleed)', status: 'pass', detail: 'Có TrimBox / tràn lề chuẩn in ấn.' });
    } else if (targetW > 0 && meta.mediaWidthMm >= targetW + 2 && meta.mediaHeightMm >= targetH + 2) {
      result.has_bleed = true;
      checks.push({ key: 'bleed', label: 'Tràn lề xén (Bleed)', status: 'pass', detail: `Khổ file (${meta.mediaWidthMm}×${meta.mediaHeightMm}mm) đã chừa dư tràn lề xén.` });
    } else {
      checks.push({ key: 'bleed', label: 'Tràn lề xén (Bleed)', status: 'warn', detail: 'Chưa phát hiện tràn lề 2mm. Nếu nền màu sát mép, nên chừa thêm 2mm mỗi cạnh.' });
    }

    // 3. Kiểm tra hệ màu
    if (meta.colorSpace === 'CMYK') {
      checks.push({ key: 'color', label: 'Hệ màu in', status: 'pass', detail: 'Chuẩn hệ màu CMYK — màu in ra sát thiết kế.' });
    } else if (meta.colorSpace === 'RGB' || meta.colorSpace === 'CMYK + RGB') {
      checks.push({ key: 'color', label: 'Hệ màu in', status: 'warn', detail: `File có chứa hệ màu ${meta.colorSpace}. Khi chuyển sang CMYK in thực tế màu có thể trầm hơn 5–10%.` });
    }

    // 4. Kiểm tra số trang vs số mặt in
    if (expectedSides === 2 && meta.pages === 1) {
      checks.push({ key: 'pages', label: 'Số trang file', status: 'warn', detail: `Bạn chọn in 2 mặt nhưng file PDF chỉ có 1 trang.` });
    } else {
      checks.push({ key: 'pages', label: 'Số trang file', status: 'pass', detail: `File có ${meta.pages} trang.` });
    }
  } else if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
    const dims = ext === '.png' ? parsePngDimensions(buf) : parseJpegDimensions(buf);
    if (dims && dims.width > 0 && dims.height > 0) {
      result.pixel_width = dims.width;
      result.pixel_height = dims.height;

      if (targetW > 0 && targetH > 0) {
        // So khớp chiều ngang/dọc tối ưu
        const sameOrient = (dims.width >= dims.height) === (targetW >= targetH);
        const wMm = sameOrient ? targetW : targetH;
        const hMm = sameOrient ? targetH : targetW;
        const dpiW = dims.width / (wMm / 25.4);
        const dpiH = dims.height / (hMm / 25.4);
        const dpi = Math.round(Math.min(dpiW, dpiH));
        result.dpi = dpi;
        result.detected_width_mm = Math.round((dims.width / 300) * 25.4);
        result.detected_height_mm = Math.round((dims.height / 300) * 25.4);

        if (dpi >= 300) {
          checks.push({ key: 'dpi', label: 'Độ phân giải (DPI)', status: 'pass', detail: `${dpi} DPI (${dims.width}×${dims.height} px) — Sắc nét đạt chuẩn in ấn.` });
        } else if (dpi >= 150) {
          checks.push({ key: 'dpi', label: 'Độ phân giải (DPI)', status: 'warn', detail: `${dpi} DPI (${dims.width}×${dims.height} px) — Chấp nhận được cho khổ lớn/xem xa, nên >= 300 DPI nếu in chữ nhỏ.` });
        } else {
          checks.push({ key: 'dpi', label: 'Độ phân giải (DPI)', status: 'fail', detail: `Chỉ đạt ${dpi} DPI (${dims.width}×${dims.height} px) cho khổ ${targetW}×${targetH}mm — Ảnh sẽ bị mờ/vỡ nét khi in!` });
        }

        const ratioImg = Math.max(dims.width, dims.height) / Math.min(dims.width, dims.height);
        const ratioTarget = Math.max(targetW, targetH) / Math.min(targetW, targetH);
        const ratioDiff = Math.abs(ratioImg - ratioTarget) / ratioTarget;
        if (ratioDiff <= 0.06) {
          checks.push({ key: 'ratio', label: 'Tỷ lệ khung hình', status: 'pass', detail: 'Khớp tỷ lệ kích thước đặt in.' });
        } else {
          checks.push({ key: 'ratio', label: 'Tỷ lệ khung hình', status: 'warn', detail: `Tỷ lệ ảnh (${dims.width}×${dims.height}) lệch ${Math.round(ratioDiff * 100)}% so với khổ đặt (${targetW}×${targetH}mm) — có thể bị cắt mép.` });
        }
      } else {
        checks.push({ key: 'dpi', label: 'Kích thước ảnh', status: 'pass', detail: `${dims.width} × ${dims.height} pixel.` });
      }
      checks.push({ key: 'color', label: 'Hệ màu ảnh', status: 'warn', detail: 'File ảnh PNG/JPG mặc định hệ màu RGB — hệ thống sẽ tự chuyển sang CMYK khi bình bài.' });
    } else {
      checks.push({ key: 'parse', label: 'Đọc định dạng ảnh', status: 'warn', detail: 'Không đọc được kích thước pixel, nhân viên kỹ thuật sẽ kiểm tra thủ công.' });
    }
  } else {
    checks.push({ key: 'format', label: 'Định dạng file gốc', status: 'pass', detail: `Đã nhận file ${result.file_type} (${sizeMb} MB) — đạt chuẩn file thiết kế gốc.` });
  }

  // Tính tổng điểm & trạng thái tổng hợp
  let fails = 0;
  let warns = 0;
  checks.forEach(c => {
    if (c.status === 'fail') fails++;
    else if (c.status === 'warn') warns++;
  });
  result.score = Math.max(10, 100 - fails * 35 - warns * 10);
  result.status = fails > 0 ? 'FAIL' : (warns > 0 ? 'WARN' : 'PASS');

  const statusText = result.status === 'PASS'
    ? 'Đạt chuẩn in'
    : (result.status === 'WARN' ? 'Cần lưu ý nhẹ' : 'Cảnh báo lỗi file');
  const dimsText = result.detected_width_mm
    ? `${result.detected_width_mm}×${result.detected_height_mm}mm`
    : (result.pixel_width ? `${result.pixel_width}×${result.pixel_height}px` : '');
  result.summary = `[AI Preflight: ${statusText} ${result.score}/100] ${result.file_type}${dimsText ? ' ' + dimsText : ''}${result.dpi ? ' • ' + result.dpi + ' DPI' : ''}${result.pages > 1 ? ' • ' + result.pages + ' trang' : ''}${result.color_space !== 'UNKNOWN' ? ' • ' + result.color_space : ''}`;

  return result;
}

// ==========================================
// 2. VIETQR WEBHOOK TỰ ĐỘNG GẠCH NỢ (SEPAY / CASSO / GENERIC)
// ==========================================
async function notifyPaymentTelegram(order, amount, refCode, newStatus, autoConfirmed) {
  try {
    const cfg = getAutopilotSettings();
    if (!cfg.telegram_bot_token || !cfg.telegram_chat_id) return;
    const fmtVnd = n => Math.round(Number(n) || 0).toLocaleString('vi-VN') + ' đ';
    const remaining = Math.max(0, Math.round((Number(order.total_selling) || 0) - (Number(order.paid_amount) || 0)));
    const msg =
      `💰 <b>VIETQR GẠCH NỢ TỰ ĐỘNG THÀNH CÔNG!</b>\n` +
      `🧾 Đơn hàng: <b>${order.code}</b>\n` +
      `💵 Số tiền nhận: <b>+${fmtVnd(amount)}</b>\n` +
      `📌 Trạng thái TT: <b>${newStatus === 'PAID' ? '✅ ĐÃ THANH TOÁN ĐỦ' : `⏳ Đã cọc (còn ${fmtVnd(remaining)})`}</b>\n` +
      (autoConfirmed ? `⚡ Autopilot: Đã tự động chuyển sang <b>Xác nhận & Chuẩn bị in</b>\n` : '') +
      (refCode ? `🔖 Mã GD: <code>${refCode}</code>` : '');

    await fetch(`https://api.telegram.org/bot${cfg.telegram_bot_token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.telegram_chat_id, text: msg, parse_mode: 'HTML' })
    });
  } catch (e) {
    console.warn('⚠️ [VietQR Telegram]:', e.message);
  }
}

function syncLinkedVatAndStatementsForOrder(orderId, meta = {}) {
  try {
    const orderRow = db.prepare('SELECT id, vat_invoice_id FROM orders WHERE id = ?').get(orderId);
    if (!orderRow) return;

    if (orderRow.vat_invoice_id) {
      const hasViTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='vat_invoices'").get();
      if (hasViTable) {
        const viCols = new Set(db.prepare('PRAGMA table_info(vat_invoices)').all().map(c => c.name));
        if (viCols.has('payment_status') && viCols.has('paid_amount')) {
          const inv = db.prepare("SELECT * FROM vat_invoices WHERE id = ? AND status = 'ACTIVE'").get(orderRow.vat_invoice_id);
          if (inv) {
            const invOrders = db.prepare(`
              SELECT total_selling, remaining_amount, payment_status
              FROM orders
              WHERE vat_invoice_id = ? AND COALESCE(status, '') != 'CANCELLED'
            `).all(inv.id);
            if (invOrders.length > 0) {
              const invTotal = invOrders.reduce((a, o) => a + Math.max(0, Math.round(Number(o.total_selling) || 0)), 0);
              const invRem = invOrders.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : Math.max(0, Math.round(Number(o.remaining_amount) || 0))), 0);
              const invPaid = Math.max(0, invTotal - invRem);
              const invPayStatus = invRem <= 0 ? 'PAID' : (invPaid > 0 ? 'PARTIAL' : 'UNPAID');
              const nowStr = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
              const nextPaidAt = invPayStatus === 'PAID'
                ? (meta.paidAtDate || inv.paid_at || nowStr)
                : (invPayStatus === 'PARTIAL' ? (meta.paidAtDate || inv.paid_at || null) : null);

              db.prepare(`
                UPDATE vat_invoices
                SET payment_status = ?, paid_amount = ?, paid_at = ?, payment_method = ?, payment_ref = ?, payment_notes = ?, paid_by = ?
                WHERE id = ?
              `).run(
                invPayStatus,
                invPaid,
                nextPaidAt,
                meta.paymentMethod || inv.payment_method || null,
                meta.refCode || inv.payment_ref || null,
                meta.notes || inv.payment_notes || null,
                meta.paidBy || inv.paid_by || null,
                inv.id
              );
            }
          }
        }
      }
    }

    const hasStTables = db.prepare("SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type='table' AND name IN ('statements', 'statement_orders')").get()?.cnt === 2;
    if (hasStTables) {
      const stRows = db.prepare(`
        SELECT DISTINCT s.id, s.status
        FROM statement_orders so
        JOIN statements s ON s.id = so.statement_id
        WHERE so.order_id = ? AND COALESCE(s.status, '') != 'CANCELLED'
      `).all(orderId);
      for (const st of stRows) {
        const allStOrders = db.prepare(`
          SELECT o.total_selling, o.remaining_amount, o.payment_status
          FROM statement_orders so
          JOIN orders o ON o.id = so.order_id
          WHERE so.statement_id = ? AND COALESCE(o.status, '') != 'CANCELLED'
        `).all(st.id);
        if (!allStOrders.length) continue;
        const stTotalAmt = allStOrders.reduce((a, o) => a + Math.max(0, Math.round(Number(o.total_selling) || 0)), 0);
        const newStRem = allStOrders.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : Math.max(0, Math.round(Number(o.remaining_amount) || 0))), 0);
        const newStDep = Math.max(0, stTotalAmt - newStRem);
        const newStStatus = newStRem <= 0 ? 'PAID' : st.status;
        db.prepare(`
          UPDATE statements
          SET deposit_amount = ?, remaining_amount = ?, status = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(newStDep, newStRem, newStStatus, st.id);
      }
    }
  } catch (_) {}
}

async function processVietQrPayment({ amount, content, refCode, provider = 'VIETQR', orderCodeOverride = null }) {
  const payAmount = Math.round(Number(amount) || 0);
  if (payAmount <= 0) throw new Error('Số tiền chuyển khoản phải > 0');

  // Chống trùng lặp giao dịch khi webhook retry
  const cleanRef = String(refCode || '').trim();
  if (cleanRef) {
    const dup = db.prepare('SELECT id FROM transactions WHERE ref_code = ?').get(cleanRef);
    if (dup) return { duplicate: true, message: 'Giao dịch này đã được ghi nhận trước đó' };
  }

  // Tìm mã đơn hàng / báo giá (WP, DH, BG) HOẶC mã bảng kê công nợ (BK) trong nội dung chuyển khoản
  let order = null;
  let statement = null;
  const rawContent = String(content || '').trim();
  const orderCandidates = [];
  const bkCandidates = [];
  if (orderCodeOverride) {
    const ov = String(orderCodeOverride).trim().toUpperCase();
    if (ov.startsWith('BK')) bkCandidates.push(ov);
    else orderCandidates.push(ov);
  }

  const orderMatches = rawContent.match(/(?:WP|DH|BG)[_\-\s]?\d{4,12}/gi) || [];
  orderMatches.forEach(m => {
    const clean = m.toUpperCase().replace(/[\s\-]/g, '');
    orderCandidates.push(clean);
    if (!clean.includes('_')) orderCandidates.push(clean.slice(0, 2) + '_' + clean.slice(2));
  });

  const bkMatches = rawContent.match(/\bBK[A-Z0-9_\-]{2,20}\b/gi) || [];
  bkMatches.forEach(m => {
    const norm = m.toUpperCase().replace(/[\s\-]/g, '');
    bkCandidates.push(norm);
    bkCandidates.push(norm.replace(/_/g, ''));
  });

  for (const code of [...new Set(orderCandidates)]) {
    order = db.prepare('SELECT * FROM orders WHERE UPPER(code) = UPPER(?)').get(code);
    if (order) break;
  }

  if (!order && bkCandidates.length > 0) {
    for (const bkCode of [...new Set(bkCandidates)]) {
      const stripped = bkCode.replace(/_/g, '');
      statement = db.prepare(`
        SELECT s.*, c.name AS customer_name
        FROM statements s
        LEFT JOIN customers c ON c.id = s.customer_id
        WHERE COALESCE(s.status, '') != 'CANCELLED'
          AND (UPPER(s.code) = UPPER(?) OR UPPER(REPLACE(s.code, '_', '')) = UPPER(?))
        ORDER BY s.created_at DESC LIMIT 1
      `).get(bkCode, stripped);
      if (statement) break;
    }
  }

  const logId = 'wh_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

  // Trường hợp 1: Khách quét VietQR thanh toán theo BẢNG KÊ CÔNG NỢ (BK...)
  if (!order && statement) {
    const stOrders = db.prepare(`
      SELECT o.* FROM statement_orders so
      JOIN orders o ON o.id = so.order_id
      WHERE so.statement_id = ? AND COALESCE(o.status, '') != 'CANCELLED'
        AND o.payment_status != 'PAID' AND COALESCE(o.remaining_amount, 0) > 0
      ORDER BY o.created_at ASC
    `).all(statement.id);

    let left = payAmount;
    const paidCodes = [];
    db.transaction(() => {
      stOrders.forEach((o, idx) => {
        if (left <= 0) return;
        const oRem = Math.max(0, Math.round(Number(o.remaining_amount) || 0));
        if (oRem <= 0) return;
        const alloc = Math.min(left, oRem);
        const txId = `tx_vqr_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`;
        const txRef = cleanRef ? (idx === 0 ? cleanRef : `${cleanRef}_${idx + 1}`) : txId;

        db.prepare(`
          INSERT INTO transactions (id, type, order_id, amount, payment_method, ref_code, category, notes, transaction_date)
          VALUES (?, 'INCOME_PAYMENT', ?, ?, 'BANK_TRANSFER', ?, 'VietQR Bảng Kê', ?, CURRENT_TIMESTAMP)
        `).run(txId, o.id, alloc, txRef, `[VietQR Bảng kê ${statement.code}] ${rawContent}`);

        const totalPaid = db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE order_id = ? AND type LIKE 'INCOME%'").get(o.id).s;
        const newRem = Math.max(0, Math.round(Number(o.total_selling) || 0) - totalPaid);
        const newPaySt = newRem <= 0 ? 'PAID' : (totalPaid > 0 ? 'PARTIAL' : 'UNPAID');
        db.prepare(`
          UPDATE orders SET deposit_amount = ?, remaining_amount = ?, payment_status = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(totalPaid, newRem, newPaySt, o.id);

        left -= alloc;
        paidCodes.push(o.code);
      });

      const newStRem = db.prepare(`
        SELECT COALESCE(SUM(CASE WHEN o.payment_status != 'PAID' THEN o.remaining_amount ELSE 0 END), 0) AS r
        FROM statement_orders so
        JOIN orders o ON o.id = so.order_id
        WHERE so.statement_id = ? AND COALESCE(o.status, '') != 'CANCELLED'
      `).get(statement.id).r;
      const newStDep = Math.max(0, Math.round(Number(statement.total_amount) || 0) - newStRem);
      const newStStatus = newStRem <= 0 ? 'PAID' : statement.status;

      db.prepare(`
        UPDATE statements SET deposit_amount = ?, remaining_amount = ?, status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(newStDep, newStRem, newStStatus, statement.id);

      stOrders.forEach(o => {
        syncLinkedVatAndStatementsForOrder(o.id, {
          paymentMethod: 'BANK_TRANSFER',
          refCode: cleanRef || logId,
          notes: `[VietQR Bảng kê ${statement.code}] ${rawContent}`,
          paidBy: 'VietQR'
        });
      });

      db.prepare(`
        INSERT INTO payment_webhook_logs (id, provider, order_id, order_code, amount, ref_code, status, raw_content)
        VALUES (?, ?, ?, ?, ?, ?, 'MATCHED', ?)
      `).run(logId, provider, statement.id, statement.code, payAmount, cleanRef || logId, rawContent.slice(0, 500));
    })();

    const stAfter = db.prepare('SELECT status, remaining_amount, deposit_amount FROM statements WHERE id = ?').get(statement.id);
    try {
      require('./audit').logAudit(null, {
        action: 'STATEMENT_PAYMENT',
        entity_type: 'STATEMENT',
        entity_id: statement.id,
        entity_code: statement.code,
        summary: `[VietQR Tự động] Thu ${payAmount.toLocaleString('vi-VN')} đ theo bảng kê ${statement.code} — gạch nợ ${paidCodes.length} đơn`,
        new_value: { collected: payAmount, paid_orders: paidCodes, status: stAfter.status }
      });
    } catch (_) {}

    return {
      matched: true,
      matched_type: 'STATEMENT',
      statement_id: statement.id,
      statement_code: statement.code,
      paid_orders: paidCodes,
      paid_orders_count: paidCodes.length,
      deposit_amount: stAfter.deposit_amount,
      remaining_amount: stAfter.remaining_amount,
      payment_status: stAfter.status
    };
  }

  if (!order) {
    db.prepare(`
      INSERT INTO payment_webhook_logs (id, provider, order_id, order_code, amount, ref_code, status, raw_content)
      VALUES (?, ?, NULL, ?, ?, ?, 'UNMATCHED', ?)
    `).run(logId, provider, orderCandidates[0] || bkCandidates[0] || '', payAmount, cleanRef, rawContent.slice(0, 500));
    return { matched: false, message: 'Không tìm thấy mã đơn hàng / bảng kê tương ứng trong nội dung chuyển khoản' };
  }

  const cfg = getAutopilotSettings();
  const txId = 'tx_vqr_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const newPaid = Math.round((Number(order.deposit_amount) || 0) + payAmount);
  const totalSelling = Math.round(Number(order.total_selling) || 0);
  const newRemaining = Math.max(0, totalSelling - newPaid);
  const newPayStatus = newRemaining <= 0 ? 'PAID' : 'PARTIAL';
  const isQuote = order.type === 'QUOTE';
  const shouldAutoConfirm = cfg.autopilot_auto_confirm_on_paid === '1' && (order.status === 'PENDING_REVIEW' || order.status === 'QUOTE_SENT' || isQuote);
  const nextOrderType = (isQuote && shouldAutoConfirm) ? 'ORDER' : order.type;
  const nextOrderStatus = shouldAutoConfirm ? 'ORDER_CONFIRMED' : order.status;

  db.transaction(() => {
    db.prepare(`
      INSERT INTO transactions (id, type, order_id, amount, payment_method, ref_code, category, notes, transaction_date)
      VALUES (?, 'INCOME', ?, ?, 'BANK_TRANSFER', ?, 'ORDER_PAYMENT', ?, CURRENT_TIMESTAMP)
    `).run(txId, order.id, payAmount, cleanRef || txId, `[VietQR Tự động] ${rawContent || 'Thanh toán đơn ' + order.code}`);

    db.prepare(`
      UPDATE orders
      SET type = ?, deposit_amount = ?, remaining_amount = ?, payment_status = ?, status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(nextOrderType, newPaid, newRemaining, newPayStatus, nextOrderStatus, order.id);

    syncLinkedVatAndStatementsForOrder(order.id, {
      paymentMethod: 'BANK_TRANSFER',
      refCode: cleanRef || txId,
      notes: `[VietQR Tự động] ${rawContent || 'Thanh toán đơn ' + order.code}`,
      paidBy: 'VietQR'
    });

    db.prepare(`
      INSERT INTO payment_webhook_logs (id, provider, order_id, order_code, amount, ref_code, status, raw_content)
      VALUES (?, ?, ?, ?, ?, ?, 'MATCHED', ?)
    `).run(logId, provider, order.id, order.code, payAmount, cleanRef || txId, rawContent.slice(0, 500));
  })();

  const updatedOrder = { ...order, deposit_amount: newPaid, remaining_amount: newRemaining, paid_amount: newPaid, payment_status: newPayStatus, status: nextOrderStatus };
  notifyPaymentTelegram(updatedOrder, payAmount, cleanRef || txId, newPayStatus, shouldAutoConfirm).catch(() => {});

  return {
    matched: true,
    order_id: order.id,
    order_code: order.code,
    deposit_amount: newPaid,
    remaining_amount: newRemaining,
    payment_status: newPayStatus,
    order_status: nextOrderStatus,
    auto_confirmed: shouldAutoConfirm,
    transaction_id: txId
  };
}

// Endpoint công khai nhận webhook từ SePay / Casso / Ngân hàng (xác thực bằng vietqr_webhook_secret)
webhookRouter.post('/vietqr', async (req, res) => {
  try {
    const cfg = getAutopilotSettings();
    const authHeader = String(req.headers.authorization || '').trim();
    const xSecret = String(req.headers['x-webhook-secret'] || req.query.secret || '').trim();
    const token = authHeader.replace(/^(Apikey|Bearer)\s+/i, '').trim() || xSecret;

    if (!token || token !== cfg.vietqr_webhook_secret) {
      return res.status(401).json({ error: 'Webhook secret không hợp lệ' });
    }

    const body = req.body || {};
    // Hỗ trợ chuẩn SePay (transferType === 'in', transferAmount, content, referenceCode)
    // và Casso (data: [{ amount, description, tid }]) hoặc generic ({ amount, content, ref_code })
    const records = Array.isArray(body.data) ? body.data : [body];
    const results = [];

    for (const rec of records) {
      if (rec.transferType && String(rec.transferType).toLowerCase() !== 'in') continue;
      const amt = Number(rec.transferAmount ?? rec.amount ?? 0);
      if (amt <= 0) continue;
      const content = rec.content || rec.description || rec.addInfo || '';
      const refCode = rec.referenceCode || rec.tid || rec.id || rec.ref_code || '';
      const r = await processVietQrPayment({
        amount: amt,
        content,
        refCode: refCode ? String(refCode) : '',
        provider: rec.gateway || (Array.isArray(body.data) ? 'CASSO' : 'SEPAY')
      });
      results.push(r);
    }

    res.json({ success: true, processed: results.length, results });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// 3. SMART AUTO-ROUTING (ĐIỀU PHỐI XƯỞNG TỐI ƯU)
// ==========================================
function normText(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase();
}

function suggestSuppliersForItem(item) {
  const suppliers = db.prepare('SELECT id, name, specialties AS specialty, phone FROM suppliers ORDER BY name ASC').all();
  if (!suppliers.length) return [];

  // 1. Tải xưởng hiện tại (số lệnh đang in)
  const loadMap = new Map();
  db.prepare(`
    SELECT oi.supplier_id, COUNT(oi.id) AS active_jobs
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE oi.supplier_id IS NOT NULL AND o.status IN ('ORDER_CONFIRMED', 'IN_PRODUCTION') AND oi.status != 'DONE'
    GROUP BY oi.supplier_id
  `).all().forEach(r => loadMap.set(r.supplier_id, Number(r.active_jobs) || 0));

  // 2. Độ tin cậy đối soát (tỷ lệ khớp giá)
  const reliabilityMap = new Map();
  db.prepare(`
    SELECT supplier_id,
           SUM(CASE WHEN reconcile_status = 'MATCHED' THEN 1 ELSE 0 END) AS matched_cnt,
           SUM(CASE WHEN reconcile_status = 'DISCREPANCY' THEN 1 ELSE 0 END) AS diff_cnt
    FROM order_items
    WHERE supplier_id IS NOT NULL AND reconcile_status IN ('MATCHED', 'DISCREPANCY')
    GROUP BY supplier_id
  `).all().forEach(r => reliabilityMap.set(r.supplier_id, r));

  // 3. Lịch sử từng làm sản phẩm tương tự
  const itemText = normText(`${item.item_name || ''} ${item.specs || ''}`);
  const keywords = itemText.split(/[^a-z0-9]+/).filter(w => w.length >= 3).slice(0, 6);
  const histRows = db.prepare(`
    SELECT supplier_id, item_name, specs, COALESCE(actual_supplier_cost, total_cost) AS eff_cost, quantity
    FROM order_items
    WHERE supplier_id IS NOT NULL AND quantity > 0
    ORDER BY id DESC LIMIT 400
  `).all();

  const isOffset = /offset|500 to|1000 to|2000 to|catalogue|to roi.*offset/i.test(itemText);
  const isLargeFormat = /hiflex|pp |decal sua|backlit|canvas|standee|kho lon|bang ron|formex|bat /i.test(itemText);
  const isBox = /hop |tui giay|bao bi|thung carton/i.test(itemText);
  const isDigital = !isOffset && !isLargeFormat && !isBox;

  const ranked = suppliers.map(s => {
    const specText = normText(`${s.name} ${s.specialty || ''}`);
    let score = 40; // điểm nền
    const reasons = [];

    // Điểm chuyên môn (+35)
    let specHit = false;
    if (isOffset && /offset|to roi|catalogue|gia cong/.test(specText)) { score += 35; specHit = true; reasons.push('Đúng chuyên môn In Offset'); }
    else if (isLargeFormat && /kho lon|quang cao|hiflex|pp|decal|ky thuat so|sac kim/.test(specText)) { score += 35; specHit = true; reasons.push('Đúng chuyên môn In Khổ Lớn / QC'); }
    else if (isBox && /hop|bao bi|tui|carton|gia cong/.test(specText)) { score += 35; specHit = true; reasons.push('Đúng chuyên môn Hộp / Bao bì'); }
    else if (isDigital && /nhanh|kts|photo|ky thuat so|tem|menu|tai lieu|ngoc minh/.test(specText)) { score += 35; specHit = true; reasons.push('Đúng chuyên môn In Nhanh KTS'); }
    if (!specHit && s.specialty) {
      // Thử khớp từ khóa trực tiếp
      if (keywords.some(k => specText.includes(k))) { score += 20; reasons.push('Phù hợp danh mục sản phẩm'); }
    }

    // Điểm lịch sử đã từng làm mặt hàng tương tự (+15)
    const similar = histRows.filter(h => h.supplier_id === s.id && keywords.some(k => normText(h.item_name).includes(k)));
    if (similar.length >= 3) { score += 15; reasons.push(`Đã từng làm ${similar.length} lệnh tương tự`); }
    else if (similar.length >= 1) { score += 8; reasons.push(`Có kinh nghiệm mặt hàng này (${similar.length} lệnh)`); }

    // Điểm tải xưởng (+10)
    const activeJobs = loadMap.get(s.id) || 0;
    if (activeJobs <= 2) { score += 10; reasons.push(`Đang trống tải (${activeJobs} lệnh đang in)`); }
    else if (activeJobs <= 5) { score += 5; reasons.push(`Tải vừa phải (${activeJobs} lệnh)`); }
    else { score -= 5; reasons.push(`Đang bận (${activeJobs} lệnh đang in)`); }

    // Điểm độ chuẩn xác giá (+10)
    const rel = reliabilityMap.get(s.id);
    if (rel && (rel.matched_cnt + rel.diff_cnt) > 0) {
      const rate = Math.round((rel.matched_cnt / (rel.matched_cnt + rel.diff_cnt)) * 100);
      if (rate >= 85) { score += 10; reasons.push(`Độ khớp giá cao (${rate}%)`); }
      else if (rate >= 65) { score += 5; }
    }

    return {
      supplier_id: s.id,
      supplier_name: s.name,
      specialty: s.specialty || '',
      active_jobs: activeJobs,
      score: Math.min(100, Math.max(10, score)),
      reasons
    };
  });

  ranked.sort((a, b) => b.score - a.score || a.active_jobs - b.active_jobs);
  return ranked.slice(0, 4);
}

// ==========================================
// 4. API QUẢN TRỊ AUTOPILOT (ĐÃ ĐĂNG NHẬP)
// ==========================================
apiRouter.get('/config', (req, res) => {
  try {
    const cfg = getAutopilotSettings();
    const recentLogs = db.prepare('SELECT * FROM payment_webhook_logs ORDER BY created_at DESC LIMIT 20').all();
    res.json({
      bank_code: resolveVietQrBankCode(cfg.bank_name),
      bank_name: cfg.bank_name || '',
      bank_account: cfg.bank_account || '',
      bank_holder: cfg.bank_holder || '',
      vietqr_webhook_secret: cfg.vietqr_webhook_secret,
      autopilot_auto_confirm_on_paid: cfg.autopilot_auto_confirm_on_paid === '1',
      autopilot_auto_route_enabled: cfg.autopilot_auto_route_enabled === '1',
      recent_webhooks: recentLogs
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

apiRouter.put('/config', (req, res) => {
  try {
    const { vietqr_webhook_secret, autopilot_auto_confirm_on_paid, autopilot_auto_route_enabled } = req.body || {};
    const upsert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    if (vietqr_webhook_secret && String(vietqr_webhook_secret).trim()) {
      upsert.run('vietqr_webhook_secret', encryptSecret(String(vietqr_webhook_secret).trim()));
    }
    if (autopilot_auto_confirm_on_paid !== undefined) {
      upsert.run('autopilot_auto_confirm_on_paid', autopilot_auto_confirm_on_paid ? '1' : '0');
    }
    if (autopilot_auto_route_enabled !== undefined) {
      upsert.run('autopilot_auto_route_enabled', autopilot_auto_route_enabled ? '1' : '0');
    }
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Giả lập webhook VietQR thanh toán để Admin kiểm thử luồng gạch nợ tự động trong 1 click
apiRouter.post('/vietqr/simulate', async (req, res) => {
  try {
    const { order_code, amount } = req.body || {};
    if (!order_code) return res.status(400).json({ error: 'Vui lòng nhập mã đơn hàng cần test (VD: WP_... hoặc DH_...)' });
    const order = db.prepare('SELECT * FROM orders WHERE UPPER(code) = UPPER(?)').get(String(order_code).trim());
    if (!order) return res.status(404).json({ error: `Không tìm thấy đơn hàng ${order_code}` });
    const payAmt = Number(amount) > 0
      ? Math.round(Number(amount))
      : Math.max(1000, Math.round((Number(order.total_selling) || 0) - (Number(order.deposit_amount) || 0)));

    const result = await processVietQrPayment({
      amount: payAmt,
      content: `TT ${order.code} (Test VietQR Autopilot)`,
      refCode: 'TEST_VQR_' + Date.now(),
      provider: 'SIMULATE',
      orderCodeOverride: order.code
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Gợi ý xưởng tối ưu cho danh sách hạng mục bất kỳ (dùng được cả khi đang tạo đơn mới chưa lưu)
apiRouter.post('/suggest-items', (req, res) => {
  try {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const recommendations = items.map((it, idx) => ({
      index: idx,
      item_name: it.item_name || `Mục ${idx + 1}`,
      suggestions: suggestSuppliersForItem(it)
    }));
    res.json({ success: true, recommendations });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Gợi ý xưởng tối ưu cho toàn bộ hạng mục của 1 đơn hàng
apiRouter.get('/route-order/:orderId', (req, res) => {
  try {
    const order = db.prepare('SELECT id, code, status FROM orders WHERE id = ?').get(req.params.orderId);
    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
    const recommendations = items.map(it => ({
      item_id: it.id,
      item_name: it.item_name,
      current_supplier_id: it.supplier_id || '',
      suggestions: suggestSuppliersForItem(it)
    }));
    res.json({ order_id: order.id, order_code: order.code, recommendations });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Áp dụng điều phối xưởng tự động cho các hạng mục chưa gán xưởng (hoặc theo assignments gửi lên)
apiRouter.post('/route-order/:orderId/apply', (req, res) => {
  try {
    const order = db.prepare('SELECT id, code FROM orders WHERE id = ?').get(req.params.orderId);
    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
    const customMap = new Map(
      Array.isArray(req.body?.assignments)
        ? req.body.assignments.map(a => [a.item_id, a.supplier_id])
        : []
    );

    const upd = db.prepare('UPDATE order_items SET supplier_id = ? WHERE id = ?');
    const applied = [];
    db.transaction(() => {
      for (const it of items) {
        let targetSupId = customMap.get(it.id);
        if (!targetSupId && !it.supplier_id) {
          const best = suggestSuppliersForItem(it)[0];
          if (best) targetSupId = best.supplier_id;
        }
        if (targetSupId) {
          upd.run(targetSupId, it.id);
          applied.push({ item_id: it.id, supplier_id: targetSupId });
        }
      }
    })();

    res.json({ success: true, applied_count: applied.length, applied });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = {
  webhookRouter,
  apiRouter,
  analyzePrintFileBuffer,
  buildVietQrInfo,
  processVietQrPayment,
  suggestSuppliersForItem,
  getAutopilotSettings,
  resolveVietQrBankCode
};
