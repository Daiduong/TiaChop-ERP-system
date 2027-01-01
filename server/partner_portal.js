// server/partner_portal.js - Tầng 2: Cổng Cộng Tác Viên / Designer / Agency (/partner) + Báo Giá White-Label
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { db } = require('./db');
const { requireAuth, requireRole } = require('./auth');
const { calculateOptimalPrice } = require('./pricing');
const { buildVietQrInfo } = require('./autopilot');
const { logAudit } = require('./audit');
const { decryptSecret } = require('./crypto_vault');
const { resolveDefaultVatRate } = require('./vat_policies');

async function notifyTelegramPartner(text) {
  try {
    const getS = k => {
      const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      return r ? decryptSecret(r.value) : '';
    };
    const token = getS('telegram_bot_token');
    const chatId = getS('telegram_chat_id');
    if (!token || !chatId) return;
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
    }).catch(() => {});
  } catch (_) {}
}

const PARTNER_COOKIE = 'tc_partner_session';
const SESSION_DAYS = 14;

db.exec(`
  CREATE TABLE IF NOT EXISTS partners (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE,
    name TEXT NOT NULL,
    phone TEXT UNIQUE NOT NULL,
    email TEXT DEFAULT '',
    company_name TEXT DEFAULT '',
    logo_url TEXT DEFAULT '',
    bank_info TEXT DEFAULT '',
    commission_pct REAL DEFAULT 8,
    pin_hash TEXT NOT NULL,
    status TEXT DEFAULT 'ACTIVE',
    notes TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS partner_sessions (
    token TEXT PRIMARY KEY,
    partner_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

try {
  const oCols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
  if (!oCols.includes('partner_id')) db.exec('ALTER TABLE orders ADD COLUMN partner_id TEXT');
} catch (_) {}

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPin(pin, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const check = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(check, 'hex'));
}

function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return '';
}

function setSessionCookie(req, res, token) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `${PARTNER_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps ? '; Secure' : ''}`);
}

function getPartnerFromReq(req) {
  const token = getCookie(req, PARTNER_COOKIE);
  if (!token) return null;
  const row = db.prepare(`
    SELECT p.*, s.expires_at FROM partner_sessions s
    JOIN partners p ON p.id = s.partner_id
    WHERE s.token = ?
  `).get(token);
  if (!row || row.expires_at < Date.now() || row.status !== 'ACTIVE') {
    db.prepare('DELETE FROM partner_sessions WHERE token = ?').run(token);
    return null;
  }
  return row;
}

function requirePartnerAuth(req, res, next) {
  const p = getPartnerFromReq(req);
  if (!p) return res.status(401).json({ error: 'Vui lòng đăng nhập tài khoản Đối tác / Designer để tiếp tục' });
  req.partner = p;
  next();
}

function safePartnerProfile(p) {
  return {
    id: p.id, code: p.code, name: p.name, phone: p.phone, email: p.email,
    company_name: p.company_name, logo_url: p.logo_url, bank_info: p.bank_info,
    commission_pct: Number(p.commission_pct) || 0, status: p.status
  };
}

function getDefaultPartnerCommissionPct() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'default_partner_commission_pct'").get();
    const v = Number(row?.value);
    if (!Number.isNaN(v) && row?.value !== undefined && row?.value !== '') return Math.min(50, Math.max(0, v));
  } catch (_) {}
  return 8;
}

function getDefaultReferrerCommissionPct() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'default_referrer_commission_pct'").get();
    const v = Number(row?.value);
    if (!Number.isNaN(v) && row?.value !== undefined && row?.value !== '') return Math.min(50, Math.max(0, v));
  } catch (_) {}
  return 5;
}

// ==========================================
// 1. XÁC THỰC ĐỐI TÁC / DESIGNER / AGENCY
// ==========================================
router.post('/auth/register', (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const phone = String(req.body?.phone || '').replace(/\s+/g, '').trim();
    const company_name = String(req.body?.company_name || '').trim();
    const bank_info = String(req.body?.bank_info || '').trim();
    const pin = String(req.body?.pin || '').trim();
    if (!name || !phone || pin.length < 4) {
      return res.status(400).json({ error: 'Vui lòng nhập Họ tên, SĐT và mã PIN (≥4 ký tự)' });
    }
    if (db.prepare('SELECT 1 FROM partners WHERE phone = ?').get(phone)) {
      return res.status(400).json({ error: 'Số điện thoại này đã đăng ký đối tác. Vui lòng đăng nhập!' });
    }
    const id = `pt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const code = `CTV${Date.now().toString().slice(-4)}`;
    const defaultCommPct = getDefaultPartnerCommissionPct();
    db.prepare(`
      INSERT INTO partners (id, code, name, phone, company_name, bank_info, commission_pct, pin_hash, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')
    `).run(id, code, name, phone, company_name, bank_info, defaultCommPct, hashPin(pin));

    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO partner_sessions (token, partner_id, expires_at) VALUES (?, ?, ?)').run(token, id, Date.now() + SESSION_DAYS * 86400000);
    setSessionCookie(req, res, token);
    const p = db.prepare('SELECT * FROM partners WHERE id = ?').get(id);
    res.json({ success: true, partner: safePartnerProfile(p) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/auth/login', (req, res) => {
  try {
    const phone = String(req.body?.phone || '').replace(/\s+/g, '').trim();
    const pin = String(req.body?.pin || '').trim();
    const p = db.prepare('SELECT * FROM partners WHERE phone = ?').get(phone);
    if (!p || !verifyPin(pin, p.pin_hash)) {
      return res.status(401).json({ error: 'Sai số điện thoại hoặc mã PIN' });
    }
    if (p.status !== 'ACTIVE') return res.status(403).json({ error: 'Tài khoản đối tác đang bị tạm khóa' });

    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO partner_sessions (token, partner_id, expires_at) VALUES (?, ?, ?)').run(token, p.id, Date.now() + SESSION_DAYS * 86400000);
    setSessionCookie(req, res, token);
    res.json({ success: true, partner: safePartnerProfile(p) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/auth/me', (req, res) => {
  const p = getPartnerFromReq(req);
  if (!p) return res.json({ authenticated: false });
  res.json({ authenticated: true, partner: safePartnerProfile(p) });
});

router.post('/auth/logout', (req, res) => {
  const token = getCookie(req, PARTNER_COOKIE);
  if (token) db.prepare('DELETE FROM partner_sessions WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', `${PARTNER_COOKIE}=; Path=/; HttpOnly; Max-Age=0`);
  res.json({ success: true });
});

router.put('/profile', requirePartnerAuth, (req, res) => {
  try {
    const { company_name, logo_url, bank_info, email } = req.body || {};
    const cleanLogo = String(logo_url || '').trim();
    if (cleanLogo && !/^(https?:\/\/|\/uploads\/)/i.test(cleanLogo)) {
      return res.status(400).json({ error: 'Link logo chỉ hỗ trợ http://, https:// hoặc /uploads/...' });
    }
    db.prepare('UPDATE partners SET company_name = ?, logo_url = ?, bank_info = ?, email = ? WHERE id = ?')
      .run(String(company_name || '').trim(), cleanLogo, String(bank_info || '').trim(), String(email || '').trim(), req.partner.id);
    const updated = db.prepare('SELECT * FROM partners WHERE id = ?').get(req.partner.id);
    res.json({ success: true, partner: safePartnerProfile(updated) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 2. BÁO GIÁ TỨC THÌ + TÍNH HOA HỒNG REAL-TIME (KHÔNG LỘ GIÁ VỐN XƯỞNG)
// ==========================================
router.post('/quote', requirePartnerAuth, (req, res) => {
  try {
    const calc = calculateOptimalPrice(db, req.body || {});
    const subtotal = Math.round(Number(calc.suggestedSellingPrice) || 0);
    const vatRes = resolveDefaultVatRate({ effectiveAt: Date.now() });
    const vatRate = vatRes.vat_rate;
    const vatAmount = Math.round(subtotal * vatRate / 100);
    const finalTotal = subtotal + vatAmount;
    const commPct = Number(req.partner.commission_pct) || 0;
    const commAmount = Math.round(subtotal * commPct / 100);

    res.json({
      group: calc.group,
      groupLabel: calc.groupLabel,
      productName: calc.productName,
      quantity: calc.quantity,
      unit: calc.baseUnit,
      specs: calc.specs,
      subtotal,
      vat_rate: vatRate,
      vat_amount: vatAmount,
      vat_policy: {
        id: vatRes.policy_id,
        code: vatRes.policy_code,
        name: vatRes.policy_name
      },
      final_total: finalTotal,
      unit_price: Math.round(subtotal / Math.max(1, calc.quantity)),
      commission_pct: commPct,
      commission_amount: commAmount,
      price_optimization_note: calc.price_optimization_note || null
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

function generateUniquePartnerOrderCode(prefix = 'DH') {
  const base = `${prefix}_${Date.now().toString().slice(-8)}`;
  if (!db.prepare('SELECT 1 FROM orders WHERE code = ?').get(base)) return base;
  for (let i = 0; i < 50; i++) {
    const candidate = `${base}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    if (!db.prepare('SELECT 1 FROM orders WHERE code = ?').get(candidate)) return candidate;
  }
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function generateUniqueCustomerCode() {
  const base = `KH${Date.now().toString().slice(-4)}`;
  if (!db.prepare('SELECT 1 FROM customers WHERE code = ?').get(base)) return base;
  for (let i = 0; i < 50; i++) {
    const candidate = `${base}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    if (!db.prepare('SELECT 1 FROM customers WHERE code = ?').get(candidate)) return candidate;
  }
  return `KH${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function findCustomerByNormalizedPhone(phone) {
  const norm = String(phone || '').replace(/[\s\-.]+/g, '').trim();
  if (!norm) return null;
  return db.prepare(`
    SELECT * FROM customers
    WHERE REPLACE(REPLACE(REPLACE(phone, ' ', ''), '-', ''), '.', '') = ?
    LIMIT 1
  `).get(norm) || null;
}

// ==========================================
// 3. ĐẶT IN HỘ KHÁCH HÀNG + GHI NHẬN % HOA HỒNG TỰ ĐỘNG VÀO ERP
// ==========================================
router.post('/orders', requirePartnerAuth, (req, res) => {
  try {
    const partner = req.partner;
    const b = req.body || {};
    const clientName = String(b.client_name || '').trim() || `Khách của ${partner.name}`;
    const clientPhone = String(b.client_phone || '').replace(/\s+/g, '').trim();
    const shippingAddress = String(b.shipping_address || '').trim();
    const fileUrl = String(b.file_url || '').trim();
    const notes = String(b.notes || '').trim();

    const calc = calculateOptimalPrice(db, b.pricing_input || b);
    const subtotal = Math.round(Number(calc.suggestedSellingPrice) || 0);
    const qty = Math.max(1, Number(calc.quantity) || 1);
    const totalCost = Math.round(Number(calc.totalCost) || 0);
    const unitCost = Math.round(Number(calc.unitCost) || (totalCost / qty));
    const unitPrice = Math.round(subtotal / qty);
    const grossProfit = subtotal - totalCost;

    const commPct = Number(partner.commission_pct) || 0;
    const commAmount = Math.round(subtotal * commPct / 100);

    // Tìm hoặc tạo khách hàng trong ERP TRƯỚC khi tính VAT (để áp dụng chính sách VAT riêng của khách nếu có)
    let cust = findCustomerByNormalizedPhone(clientPhone);
    if (!cust) {
      const custId = `kh_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const custCode = generateUniqueCustomerCode();
      db.prepare(`
        INSERT INTO customers (id, code, name, phone, address, customer_group, referrer_name, referrer_phone, default_commission_pct)
        VALUES (?, ?, ?, ?, ?, 'RETAIL', ?, ?, ?)
      `).run(custId, custCode, clientName, clientPhone, shippingAddress, partner.name, partner.phone, commPct);
      cust = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
    }

    const vatRes = resolveDefaultVatRate({ customerOrId: cust, effectiveAt: Date.now() });
    const vatRate = vatRes.vat_rate;
    const vatAmount = Math.round(subtotal * vatRate / 100);
    const grandTotal = subtotal + vatAmount;

    const orderId = `dh_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const code = generateUniquePartnerOrderCode('DH');
    const itemId = `item_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const supMap = { OFFSET: 'ncc_thanhdanh', DIGITAL: 'ncc_ngocminh', LARGE_FORMAT: 'ncc_sackim', DOCUMENT_SPIRAL: 'ncc_ttl' };
    const sizeText = calc.group === 'DOCUMENT_SPIRAL'
      ? String(b.size || 'A4')
      : `${b.width || 0}x${b.height || 0}mm`;
    const paperText = calc.group === 'LARGE_FORMAT'
      ? String(b.material || 'HIFLEX')
      : (calc.group === 'DOCUMENT_SPIRAL' ? String(b.ruot?.paper || 'F80') : String(b.paper || 'C150'));

    db.transaction(() => {
      db.prepare(`
        INSERT INTO orders (
          id, code, type, customer_id, status, shipping_address, vat_rate, vat_amount, vat_policy_id, vat_effective_at,
          discount_amount, total_selling, total_cost, gross_profit, deposit_amount, remaining_amount,
          payment_status, notes, created_by, partner_id, referrer_name, referrer_phone,
          commission_pct, commission_amount, commission_status
        ) VALUES (?, ?, 'ORDER', ?, 'PENDING_REVIEW', ?, ?, ?, ?, ?, 0, ?, ?, ?, 0, ?, 'UNPAID', ?, ?, ?, ?, ?, ?, ?, 'UNPAID')
      `).run(
        orderId, code, cust.id, shippingAddress, vatRate, vatAmount, vatRes.policy_id, vatRes.effective_at,
        grandTotal, totalCost, grossProfit, grandTotal,
        `[Cổng Đối Tác: ${partner.name}]${notes ? ' ' + notes : ''}`,
        `Đối tác: ${partner.name}`, partner.id, partner.name, partner.phone, commPct, commAmount
      );

      db.prepare(`
        INSERT INTO order_items (
          id, order_id, item_name, size, quantity, unit, paper_gsm, specs, imposition_info,
          supplier_id, file_url, unit_cost, total_cost, unit_price, total_price, profit, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
      `).run(
        itemId, orderId, calc.productName || 'Ấn phẩm in',
        sizeText, qty, calc.baseUnit || 'tờ',
        paperText, calc.specs || '', calc.impositionNote || '',
        supMap[calc.group] || 'ncc_ngocminh', fileUrl,
        unitCost, totalCost, unitPrice, subtotal, grossProfit
      );
    })();

    logAudit(null, {
      action: 'PARTNER_ORDER_CREATED',
      entity_type: 'ORDER',
      entity_id: orderId,
      entity_code: code,
      summary: `Đối tác [${partner.name}] đặt đơn ${code} cho "${clientName}" (${grandTotal.toLocaleString('vi-VN')} đ • HH ${commPct}% = ${commAmount.toLocaleString('vi-VN')} đ)`
    });

    notifyTelegramPartner(
      `🤝 <b>ĐƠN MỚI TỪ CỔNG ĐỐI TÁC</b>\n` +
      `• Mã đơn: <b>${code}</b>\n` +
      `• Đối tác: <b>${partner.name}</b> (${partner.phone})\n` +
      `• Khách hàng: ${clientName}${clientPhone ? ' - ' + clientPhone : ''}\n` +
      `• Sản phẩm: ${calc.productName || 'Ấn phẩm in'} (${qty} ${calc.baseUnit || ''})\n` +
      `• Tổng tiền: <b>${grandTotal.toLocaleString('vi-VN')} đ</b> • HH ${commPct}%: ${commAmount.toLocaleString('vi-VN')} đ` +
      (fileUrl ? `\n• File: ${fileUrl}` : '')
    );

    const vietqr = buildVietQrInfo({
      code,
      customer_id: cust.id,
      total_selling: grandTotal,
      deposit_amount: 0,
      remaining_amount: grandTotal
    });
    res.status(201).json({
      success: true,
      order_id: orderId,
      order_code: code,
      vat_rate: vatRate,
      vat_amount: vatAmount,
      grand_total: grandTotal,
      commission_amount: commAmount,
      vietqr
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// 3B. GỬI YÊU CẦU BÁO GIÁ / ĐƠN PHỨC TẠP (KHÔNG CÓ MẪU / CHƯA TÍNH ĐƯỢC GIÁ)
// ==========================================
router.post('/custom-requests', requirePartnerAuth, (req, res) => {
  try {
    const partner = req.partner;
    const b = req.body || {};
    const title = String(b.title || '').trim() || 'Yêu cầu in ấn đặc biệt / phức tạp';
    const description = String(b.description || '').trim();
    if (!description || description.length < 5) {
      return res.status(400).json({ error: 'Vui lòng nhập mô tả chi tiết yêu cầu in ấn (ít nhất 5 ký tự) để nhân viên báo giá chính xác.' });
    }

    const clientName = String(b.client_name || '').trim() || `Khách của ${partner.name}`;
    const clientPhone = String(b.client_phone || '').replace(/\s+/g, '').trim();
    const shippingAddress = String(b.shipping_address || '').trim();
    const fileUrl = String(b.file_url || '').trim();
    const notes = String(b.notes || '').trim();
    const qty = Math.max(1, Number(b.quantity) || 1);
    const unit = String(b.unit || 'bộ').trim() || 'bộ';
    const deadline = String(b.deadline || '').trim();
    const budget = String(b.budget || '').trim();
    const commPct = Number(partner.commission_pct) || 0;

    // Tìm hoặc tạo khách hàng trong ERP
    let cust = findCustomerByNormalizedPhone(clientPhone);
    if (!cust) {
      const custId = `kh_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const custCode = generateUniqueCustomerCode();
      db.prepare(`
        INSERT INTO customers (id, code, name, phone, address, customer_group, referrer_name, referrer_phone, default_commission_pct)
        VALUES (?, ?, ?, ?, ?, 'RETAIL', ?, ?, ?)
      `).run(custId, custCode, clientName, clientPhone, shippingAddress, partner.name, partner.phone, commPct);
      cust = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
    }

    const orderId = `bg_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const code = generateUniquePartnerOrderCode('BG');
    const itemId = `item_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const specParts = [
      description,
      budget ? `Ngân sách dự kiến: ${budget}` : '',
      deadline ? `Cần hàng ngày: ${deadline}` : ''
    ].filter(Boolean).join(' | ');
    const fullNotes = [
      `[YÊU CẦU PHỨC TẠP TỪ ĐỐI TÁC: ${partner.name} - CHỜ NV BÁO GIÁ & TẠO ĐƠN]`,
      description,
      budget ? `Ngân sách dự kiến: ${budget}` : '',
      deadline ? `Deadline: ${deadline}` : '',
      notes ? `Ghi chú thêm: ${notes}` : ''
    ].filter(Boolean).join('\n');

    const vatRes = resolveDefaultVatRate({ customerOrId: cust, effectiveAt: Date.now() });

    db.transaction(() => {
      db.prepare(`
        INSERT INTO orders (
          id, code, type, customer_id, status, delivery_deadline, shipping_address, vat_rate, vat_amount, vat_policy_id, vat_effective_at,
          discount_amount, total_selling, total_cost, gross_profit, deposit_amount, remaining_amount,
          payment_status, notes, created_by, partner_id, referrer_name, referrer_phone,
          commission_pct, commission_amount, commission_status
        ) VALUES (?, ?, 'QUOTE', ?, 'PENDING_REVIEW', ?, ?, ?, 0, ?, ?, 0, 0, 0, 0, 0, 0, 'UNPAID', ?, ?, ?, ?, ?, ?, 0, 'UNPAID')
      `).run(
        orderId, code, cust.id, deadline || null, shippingAddress, vatRes.vat_rate, vatRes.policy_id, vatRes.effective_at,
        fullNotes, `Đối tác: ${partner.name}`, partner.id, partner.name, partner.phone, commPct
      );

      db.prepare(`
        INSERT INTO order_items (
          id, order_id, item_name, size, quantity, unit, paper_gsm, specs, imposition_info,
          supplier_id, file_url, unit_cost, total_cost, unit_price, total_price, profit, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 'PENDING')
      `).run(
        itemId, orderId, `[Yêu cầu đặc biệt] ${title}`,
        'Theo mô tả', qty, unit,
        'Theo yêu cầu', specParts, 'Chờ nhân viên kỹ thuật kiểm tra & báo giá',
        null, fileUrl
      );
    })();

    logAudit(null, {
      action: 'PARTNER_CUSTOM_REQUEST',
      entity_type: 'ORDER',
      entity_id: orderId,
      entity_code: code,
      summary: `Đối tác [${partner.name}] gửi yêu cầu báo giá phức tạp ${code} ("${title}") cho khách "${clientName}"`
    });

    notifyTelegramPartner(
      `📝 <b>YÊU CẦU BÁO GIÁ PHỨC TẠP (CỔNG ĐỐI TÁC)</b>\n` +
      `• Mã phiếu: <b>${code}</b> (Đã vào ERP — Chờ NV xử lý)\n` +
      `• Đối tác: <b>${partner.name}</b> (${partner.phone}) • HH ${commPct}%\n` +
      `• Khách hàng: ${clientName}${clientPhone ? ' - ' + clientPhone : ''}\n` +
      `• Hạng mục: <b>${title}</b> (SL: ${qty} ${unit})\n` +
      `• Mô tả: ${description.slice(0, 350)}${description.length > 350 ? '...' : ''}` +
      (deadline ? `\n• Cần hàng: ${deadline}` : '') +
      (budget ? `\n• Ngân sách dự kiến: ${budget}` : '') +
      (fileUrl ? `\n• Link file: ${fileUrl}` : '')
    );

    res.status(201).json({
      success: true,
      request_id: orderId,
      request_code: code,
      message: `Đã gửi yêu cầu ${code} thành công! Nhân viên In Tia Chớp sẽ kiểm tra, báo giá và tạo đơn cho bạn trong ít phút.`
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/orders', requirePartnerAuth, (req, res) => {
  try {
    const p = req.partner;
    const rows = db.prepare(`
      SELECT o.id, o.code, o.type, o.status, o.payment_status, o.total_selling, o.vat_amount,
        o.remaining_amount, o.commission_pct, o.commission_amount,
        COALESCE(o.commission_status, 'UNPAID') AS commission_status,
        o.created_at, c.name AS customer_name, c.phone AS customer_phone,
        (SELECT GROUP_CONCAT(item_name || ' (' || quantity || ' ' || COALESCE(unit,'') || ')', '; ')
         FROM order_items oi WHERE oi.order_id = o.id) AS items_summary
      FROM orders o
      LEFT JOIN customers c ON c.id = o.customer_id
      WHERE (o.partner_id = ? OR (o.referrer_phone = ? AND TRIM(o.referrer_phone) != ''))
        AND (o.type = 'ORDER' OR (o.type = 'QUOTE' AND o.partner_id = ?))
        AND COALESCE(o.status, '') != 'CANCELLED'
      ORDER BY o.created_at DESC
      LIMIT 200
    `).all(p.id, p.phone, p.id);

    let total_comm = 0, paid_comm = 0, unpaid_comm = 0, order_count = 0;
    rows.forEach(r => {
      if (r.type === 'ORDER') order_count++;
      const a = Math.round(Number(r.commission_amount) || 0);
      total_comm += a;
      if (r.commission_status === 'PAID') paid_comm += a;
      else unpaid_comm += a;
    });

    res.json({
      summary: { total_orders: order_count, total_requests: rows.length - order_count, total_commission: total_comm, paid_commission: paid_comm, unpaid_commission: unpaid_comm },
      orders: rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 4. ADMIN API: CẤU HÌNH % HOA HỒNG & QUẢN LÝ ĐỐI TÁC / DESIGNER
// ==========================================
router.get('/admin/config', requireAuth, requireRole('ADMIN'), (req, res) => {
  res.json({
    default_partner_commission_pct: getDefaultPartnerCommissionPct(),
    default_referrer_commission_pct: getDefaultReferrerCommissionPct()
  });
});

router.put('/admin/config', requireAuth, requireRole('ADMIN'), (req, res) => {
  try {
    const b = req.body || {};
    const partnerPct = Math.min(50, Math.max(0, Number(b.default_partner_commission_pct ?? 8) || 0));
    const referrerPct = Math.min(50, Math.max(0, Number(b.default_referrer_commission_pct ?? 5) || 0));
    const upsert = db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    let updatedPartners = 0;
    db.transaction(() => {
      upsert.run('default_partner_commission_pct', String(partnerPct));
      upsert.run('default_referrer_commission_pct', String(referrerPct));
      if (b.apply_to_all_partners) {
        updatedPartners = db.prepare("UPDATE partners SET commission_pct = ? WHERE status = 'ACTIVE'").run(partnerPct).changes;
      }
    })();
    logAudit(req, {
      action: 'UPDATE_COMMISSION_CONFIG',
      entity_type: 'SETTINGS',
      summary: `Cập nhật % HH mặc định: Đối tác ${partnerPct}% • Người giới thiệu ${referrerPct}%${b.apply_to_all_partners ? ` (áp dụng cho ${updatedPartners} đối tác)` : ''}`
    });
    res.json({
      success: true,
      default_partner_commission_pct: partnerPct,
      default_referrer_commission_pct: referrerPct,
      updated_partners: updatedPartners
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/admin/list', requireAuth, requireRole('ADMIN'), (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT p.id, p.code, p.name, p.phone, p.email, p.company_name, p.bank_info,
        p.commission_pct, p.status, p.created_at,
        (SELECT COUNT(*) FROM orders o WHERE (o.partner_id = p.id OR (o.referrer_phone = p.phone AND TRIM(o.referrer_phone) != '')) AND o.type = 'ORDER' AND COALESCE(o.status,'') != 'CANCELLED') AS orders_count,
        (SELECT COALESCE(SUM(o.commission_amount), 0) FROM orders o WHERE (o.partner_id = p.id OR (o.referrer_phone = p.phone AND TRIM(o.referrer_phone) != '')) AND o.type = 'ORDER' AND COALESCE(o.status,'') != 'CANCELLED') AS total_commission
      FROM partners p
      ORDER BY p.created_at DESC
    `).all();
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/admin/:id', requireAuth, requireRole('ADMIN'), (req, res) => {
  try {
    const { commission_pct, status } = req.body || {};
    const pct = commission_pct !== undefined ? Math.min(50, Math.max(0, Number(commission_pct) || 0)) : null;
    const st = status && ['ACTIVE', 'DISABLED'].includes(status) ? status : null;
    db.prepare('UPDATE partners SET commission_pct = COALESCE(?, commission_pct), status = COALESCE(?, status) WHERE id = ?')
      .run(pct, st, req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = { router, hashPin, verifyPin };
