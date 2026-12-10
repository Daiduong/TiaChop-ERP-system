// server/portal.js - Cổng Web-to-Print (Đặt In Tự Động & Theo Dõi Đơn Hàng Cho Khách Thương Mại)
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const { db } = require('./db');
const { calculatePrice } = require('./pricing');
const { getTierConfig, isTierSystemEnabled, getPortalDeliveryConfig, computeCustomerTier } = require('./tiers');
const { analyzePrintFileBuffer, buildVietQrInfo, suggestSuppliersForItem, getAutopilotSettings } = require('./autopilot');
const gdrive = require('./gdrive');

const PORTAL_COOKIE = 'tc_portal_session';
const SESSION_DAYS = 14;
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'portal');
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50MB
const ALLOWED_EXT = new Set([
  '.pdf', '.ai', '.eps', '.psd', '.cdr', '.svg',
  '.png', '.jpg', '.jpeg', '.webp', '.tif', '.tiff',
  '.zip', '.rar'
]);

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

db.exec(`
  CREATE TABLE IF NOT EXISTS portal_sessions (
    token TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);
db.prepare('DELETE FROM portal_sessions WHERE expires_at < ?').run(Date.now());

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPin(pin, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const check = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(check, 'hex'));
}

function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  const m = raw.split(';').map(s => s.trim()).find(s => s.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : null;
}

function setPortalCookie(req, res, token) {
  const secure = (req.secure || req.headers['x-forwarded-proto'] === 'https') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${PORTAL_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
}

function getPortalCustomer(req) {
  const token = getCookie(req, PORTAL_COOKIE);
  if (!token) return null;
  const row = db.prepare(`
    SELECT c.*, s.expires_at
    FROM portal_sessions s
    JOIN customers c ON c.id = s.customer_id
    WHERE s.token = ?
  `).get(token);
  if (!row || row.expires_at < Date.now() || Number(row.portal_disabled) === 1 || !row.portal_pin_hash) {
    db.prepare('DELETE FROM portal_sessions WHERE token = ?').run(token);
    return null;
  }
  return row;
}

function requirePortalAuth(req, res, next) {
  const cust = getPortalCustomer(req);
  if (!cust) return res.status(401).json({ error: 'Vui lòng đăng nhập tài khoản khách hàng để tiếp tục' });
  req.portalCustomer = cust;
  next();
}

function cleanSpecs(specs) {
  if (!specs) return '';
  return String(specs)
    .replace(/,?\s*in\s+(?:4\/[04]|1\/[01]|2\/[02]|trở nhíp|\d+\s*màu[^\,\;]*)/gi, '')
    .replace(/,?\s*(?:tờ in\s*)?Khổ\s*[\d\.\,x\s]+(?:cm|mm)/gi, '')
    .replace(/,?\s*khổ cuộn\s*[\d\.\,x\s]+(?:cm|mm)/gi, '')
    .replace(/\s*,\s*,+/g, ', ')
    .replace(/^\s*,\s*|\s*,\s*$/g, '')
    .trim();
}

function generateOrderCode() {
  for (let i = 0; i < 20; i++) {
    const stamp = Date.now().toString().slice(-8);
    const code = i === 0 ? `WP_${stamp}` : `WP_${stamp}${Math.floor(Math.random() * 90 + 10)}`;
    if (!db.prepare('SELECT 1 FROM orders WHERE code = ?').get(code)) return code;
  }
  return `WP_${Date.now()}`;
}

// Ánh xạ trạng thái ERP sang quy trình 5 bước trực quan cho khách hàng:
// 1. Gửi đặt in -> 2. Kiểm tra file & xác nhận -> 3. Đang in -> 4. Đang gia công -> 5. Đang giao (-> Hoàn tất)
function mapOrderTrackingStage(order, items = []) {
  const st = order.status || 'PENDING_REVIEW';
  if (st === 'CANCELLED') {
    return { step: 0, code: 'CANCELLED', label: 'Đã hủy', percent: 0 };
  }
  if (st === 'COMPLETED') {
    return { step: 6, code: 'COMPLETED', label: 'Hoàn tất giao hàng', percent: 100 };
  }
  if (st === 'DELIVERING') {
    return { step: 5, code: 'DELIVERING', label: 'Đang giao hàng', percent: 88 };
  }
  if (st === 'PRODUCED') {
    return { step: 4, code: 'PRODUCED', label: 'Đã có hàng', percent: 72 };
  }
  if (st === 'IN_PRODUCTION') {
    const allDone = items.length > 0 && items.every(it => it.status === 'DONE');
    if (allDone) {
      return { step: 4, code: 'PRODUCED', label: 'Đã có hàng', percent: 72 };
    }
    return { step: 3, code: 'PRINTING', label: 'Đang in tại xưởng', percent: 55 };
  }
  if (st === 'ORDER_CONFIRMED') {
    return { step: 2, code: 'CONFIRMED', label: 'Đã kiểm tra file & Xác nhận in', percent: 35 };
  }
  return { step: 1, code: 'ORDER_SENT', label: 'Gửi đặt in — Chờ kiểm tra file & giá', percent: 15 };
}

function formatPortalProfile(customer) {
  const tierEnabled = isTierSystemEnabled();
  const tier = tierEnabled ? computeCustomerTier(customer) : null;
  return {
    id: customer.id,
    code: customer.code,
    name: customer.name,
    phone: customer.phone,
    email: customer.email,
    address: customer.address,
    customer_group: customer.customer_group,
    default_discount: Number(customer.default_discount) || 0,
    tier_system_enabled: tierEnabled,
    tier
  };
}

// ==========================================
// 1. XÁC THỰC KHÁCH HÀNG CỔNG WEB-TO-PRINT
// ==========================================
router.post('/auth/register', (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const phone = String(req.body?.phone || '').replace(/\s+/g, '').trim();
    const address = String(req.body?.address || '').trim();
    const pin = String(req.body?.pin || '').trim();

    if (!name || !phone || !pin) {
      return res.status(400).json({ error: 'Vui lòng nhập đầy đủ Họ tên/Công ty, Số điện thoại và Mật khẩu (PIN)' });
    }
    if (pin.length < 4) {
      return res.status(400).json({ error: 'Mật khẩu / PIN phải có ít nhất 4 ký tự' });
    }

    // Kiểm tra xem SĐT đã tồn tại trong danh bạ khách hàng chưa
    const existing = db.prepare("SELECT * FROM customers WHERE REPLACE(phone, ' ', '') = ?").get(phone);
    let custId;
    if (existing) {
      if (Number(existing.portal_disabled) === 1) {
        return res.status(403).json({ error: 'Tài khoản đặt in của số điện thoại này đang tạm khóa. Vui lòng liên hệ In Tia Chớp.' });
      }
      if (existing.portal_pin_hash) {
        return res.status(400).json({ error: 'Số điện thoại này đã có tài khoản đặt in. Vui lòng chuyển sang tab Đăng nhập.' });
      }
      // Khách hàng cũ của Tia Chớp kích hoạt cổng Web-to-Print lần đầu
      db.prepare('UPDATE customers SET portal_pin_hash = ?, portal_last_login = CURRENT_TIMESTAMP, address = COALESCE(NULLIF(?, \'\'), address) WHERE id = ?')
        .run(hashPin(pin), address, existing.id);
      custId = existing.id;
    } else {
      custId = `kh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const code = `KH${Date.now().toString().slice(-4)}`;
      db.prepare(`
        INSERT INTO customers (id, code, name, phone, address, customer_group, default_discount, default_show_cod, portal_pin_hash, portal_last_login)
        VALUES (?, ?, ?, ?, ?, 'CORPORATE', 0, 1, ?, CURRENT_TIMESTAMP)
      `).run(custId, code, name, phone, address, hashPin(pin));
    }

    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO portal_sessions (token, customer_id, expires_at) VALUES (?, ?, ?)')
      .run(token, custId, Date.now() + SESSION_DAYS * 86400000);
    setPortalCookie(req, res, token);

    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(custId);
    res.json({ success: true, customer: formatPortalProfile(customer) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/auth/login', (req, res) => {
  try {
    const identifier = String(req.body?.identifier || req.body?.phone || '').replace(/\s+/g, '').trim();
    const pin = String(req.body?.pin || '').trim();
    if (!identifier || !pin) {
      return res.status(400).json({ error: 'Vui lòng nhập Số điện thoại (hoặc Mã KH) và Mật khẩu/PIN' });
    }

    const customer = db.prepare(`
      SELECT * FROM customers
      WHERE REPLACE(phone, ' ', '') = ? OR UPPER(code) = UPPER(?)
      LIMIT 1
    `).get(identifier, identifier);

    if (!customer) {
      return res.status(401).json({ error: 'Không tìm thấy tài khoản khách hàng. Bạn có thể đăng ký mới ngay bên cạnh.' });
    }
    if (Number(customer.portal_disabled) === 1) {
      return res.status(403).json({ error: 'Tài khoản đặt in của bạn đang tạm khóa. Vui lòng liên hệ In Tia Chớp để mở khóa.' });
    }
    if (!customer.portal_pin_hash) {
      return res.status(401).json({ error: 'Tài khoản này chưa đặt PIN cổng đặt in. Hãy chuyển sang tab Đăng ký / Kích hoạt bằng chính SĐT này.' });
    }
    if (!verifyPin(pin, customer.portal_pin_hash)) {
      return res.status(401).json({ error: 'Sai mật khẩu / mã PIN' });
    }

    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO portal_sessions (token, customer_id, expires_at) VALUES (?, ?, ?)')
      .run(token, customer.id, Date.now() + SESSION_DAYS * 86400000);
    db.prepare('UPDATE customers SET portal_last_login = CURRENT_TIMESTAMP WHERE id = ?').run(customer.id);
    setPortalCookie(req, res, token);

    res.json({ success: true, customer: formatPortalProfile(customer) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/auth/logout', (req, res) => {
  const token = getCookie(req, PORTAL_COOKIE);
  if (token) db.prepare('DELETE FROM portal_sessions WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', `${PORTAL_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  res.json({ success: true });
});

router.get('/auth/me', (req, res) => {
  const customer = getPortalCustomer(req);
  if (!customer) return res.json({ authenticated: false, customer: null });
  res.json({ authenticated: true, customer: formatPortalProfile(customer) });
});

// ==========================================
// 2. DANH MỤC CÔNG KHAI (GIẤY, PRESET, CHÍNH SÁCH HẠNG)
// ==========================================
router.get('/catalog', (req, res) => {
  try {
    const papers = db.prepare(`
      SELECT code, name, paper_type, gsm, unit
      FROM papers WHERE is_active = 1
      ORDER BY paper_type ASC, gsm ASC
    `).all();

    const presets = db.prepare(`
      SELECT id, group_type, code, name, description, unit, width, height, quantity, pcs_per_unit, config_json
      FROM product_presets WHERE is_active = 1
      ORDER BY sort_order ASC, name ASC
    `).all().map(p => ({
      ...p,
      config: (() => { try { return JSON.parse(p.config_json || '{}'); } catch { return {}; } })()
    }));

    const settingsRows = db.prepare(`
      SELECT key, value FROM settings
      WHERE key IN ('company_name', 'company_slogan', 'company_hotline', 'company_email', 'company_address', 'bank_name', 'bank_account', 'bank_holder', 'primary_color')
    `).all();
    const company = {};
    settingsRows.forEach(r => { company[r.key] = r.value; });

    const tierEnabled = isTierSystemEnabled();
    res.json({
      papers,
      presets,
      tier_system_enabled: tierEnabled,
      portal_delivery: getPortalDeliveryConfig(),
      tiers: tierEnabled ? getTierConfig() : [],
      company
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 3. BÁO GIÁ TỨC THÌ (SO SÁNH TỰ ĐỘNG IN NHANH KTS VS IN OFFSET KHI GIAO TIÊU CHUẨN)
// ==========================================
function mapOffsetPaperVariant(paper) {
  const u = String(paper || 'C150').toUpperCase();
  if (u === 'C100' || u === 'C115') return 'C100';
  if (u === 'C200' || u === 'C250') return 'C200';
  if (u === 'C300') return 'C300';
  return 'C150';
}

function resolvePortalPrice(rawInput, customer) {
  const input = {
    ...(rawInput || {}),
    customer_id: customer?.id || null,
    price_list_id: customer?.price_list_id || null
  };
  const baseGroup = input.group || 'DIGITAL';
  const isRush = !!input.is_rush;
  const isDecal = String(input.paper || '').toUpperCase().includes('DECAL');

  // In Quảng Cáo, Tài liệu đóng lò xo, Decal, hoặc Lấy gấp → tính trực tiếp
  if (baseGroup === 'LARGE_FORMAT' || baseGroup === 'DOCUMENT_SPIRAL' || isDecal) {
    return calculatePrice(db, input);
  }
  if (isRush) {
    return calculatePrice(db, { ...input, group: 'DIGITAL', offsetProduct: null, offsetVariant: null });
  }

  // Giao tiêu chuẩn (in chậm): so sánh In Nhanh KTS với In Offset (kể cả nấc số lượng cao hơn của Offset)
  // Phương án nào giá bán thấp hơn thì tự động chọn phương án đó cho khách!
  let calcDigital = null;
  try {
    calcDigital = calculatePrice(db, {
      ...input,
      group: 'DIGITAL',
      offsetProduct: null,
      offsetVariant: null
    });
  } catch (e) { /* kích thước có thể vượt khổ KTS */ }

  let calcOffset = null;
  try {
    const card = input.portal_card || '';
    let offsetInput;
    if (input.offsetProduct) {
      offsetInput = { ...input, group: 'OFFSET' };
    } else if (card === 'namecard') {
      offsetInput = { ...input, group: 'OFFSET', offsetProduct: 'NAMECARD', offsetVariant: 'C300', unit: 'hộp' };
    } else if (card === 'flyer_a5') {
      offsetInput = { ...input, group: 'OFFSET', offsetProduct: 'FLYER_A5', offsetVariant: mapOffsetPaperVariant(input.paper), unit: 'tờ' };
    } else if (card === 'flyer_a4') {
      offsetInput = { ...input, group: 'OFFSET', offsetProduct: 'FLYER_A4', offsetVariant: mapOffsetPaperVariant(input.paper), unit: 'tờ' };
    } else {
      const sides = Number(input.printSides) === 1 ? 1 : 2;
      offsetInput = {
        ...input,
        group: 'OFFSET',
        offsetProduct: null,
        colorsFront: 4,
        colorsBack: sides === 2 ? 4 : 0
      };
    }
    calcOffset = calculatePrice(db, offsetInput);
  } catch (e) { /* kích thước có thể vượt khổ Offset */ }

  if (!calcDigital && !calcOffset) {
    return calculatePrice(db, input);
  }
  if (!calcOffset) return calcDigital;
  if (!calcDigital) return calcOffset;

  if (Number(calcOffset.suggestedSellingPrice) <= Number(calcDigital.suggestedSellingPrice)) {
    const billed = Number(calcOffset.billedQty) || Number(calcOffset.quantity);
    const reqQty = Number(calcOffset.quantity) || 1;
    if (billed > reqQty) {
      calcOffset.price_optimization_note = `Tối ưu theo nấc Offset ${billed.toLocaleString('vi-VN')} ${calcOffset.baseUnit} (rẻ hơn In Nhanh)`;
    }
    return calcOffset;
  }
  return calcDigital;
}

router.post('/quote', (req, res) => {
  try {
    const input = req.body || {};
    const customer = getPortalCustomer(req);
    const calc = resolvePortalPrice(input, customer);
    const tierEnabled = isTierSystemEnabled();
    const tier = tierEnabled
      ? (customer ? computeCustomerTier(customer) : { ...getTierConfig()[0], effective_discount_pct: 0 })
      : null;
    const discountPct = tierEnabled
      ? (Number(tier.effective_discount_pct) || 0)
      : (customer ? (Number(customer.default_discount) || 0) : 0);

    const listPrice = Math.round(Number(calc.suggestedSellingPrice) || 0);
    const discountAmount = Math.round(listPrice * discountPct / 100);
    const afterDiscount = Math.max(0, listPrice - discountAmount);
    const vatRate = 8;
    const vatAmount = Math.round(afterDiscount * vatRate / 100);
    const finalTotal = afterDiscount + vatAmount;
    const qty = Math.max(1, Number(calc.quantity) || 1);
    const unitPrice = Math.round(afterDiscount / qty);

    // TUYỆT ĐỐI KHÔNG TRẢ GIÁ VỐN / LỢI NHUẬN RA CỔNG KHÁCH HÀNG
    res.json({
      group: calc.group,
      groupLabel: calc.groupLabel,
      productName: calc.productName,
      quantity: qty,
      billed_qty: calc.billedQty || qty,
      price_optimization_note: calc.price_optimization_note || null,
      unit: calc.baseUnit,
      specs: cleanSpecs(calc.specs),
      list_price: listPrice,
      tier_discount_pct: discountPct,
      tier_discount_amount: discountAmount,
      subtotal: afterDiscount,
      vat_rate: vatRate,
      vat_amount: vatAmount,
      final_total: finalTotal,
      unit_price: unitPrice,
      tier_system_enabled: tierEnabled,
      tier: tier ? {
        code: tier.code,
        name: tier.name,
        icon: tier.icon,
        color: tier.color,
        priority_level: tier.priority_level,
        priority_label: tier.priority_label,
        rush_slot: tier.rush_slot
      } : null
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// 4. UPLOAD FILE THIẾT KẾ (STREAMING, KHÔNG CẦN MULTER)
// ==========================================
router.post('/upload', requirePortalAuth, (req, res) => {
  try {
    const rawName = decodeURIComponent(req.headers['x-file-name'] || 'design_file.pdf');
    const ext = path.extname(rawName).toLowerCase();
    if (!ALLOWED_EXT.has(ext)) {
      return res.status(400).json({
        error: `Định dạng file "${ext || 'không rõ'}" chưa được hỗ trợ. Vui lòng gửi PDF, AI, EPS, PSD, CDR, PNG, JPG, ZIP/RAR.`
      });
    }

    const safeBase = path.basename(rawName, ext).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50) || 'file';
    const storedName = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${safeBase}${ext}`;
    const fullPath = path.join(UPLOAD_DIR, storedName);

    let totalBytes = 0;
    let aborted = false;
    const out = fs.createWriteStream(fullPath);

    req.on('data', chunk => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_UPLOAD_BYTES) {
        aborted = true;
        out.destroy();
        fs.unlink(fullPath, () => {});
        if (!res.headersSent) res.status(413).json({ error: 'File vượt quá giới hạn 50MB. Vui lòng gửi link Google Drive!' });
        req.destroy();
      }
    });

    req.pipe(out);

    out.on('finish', async () => {
      if (aborted || res.headersSent) return;
      let preflight = null;
      let buf = null;
      try {
        buf = fs.readFileSync(fullPath);
        preflight = analyzePrintFileBuffer(buf, rawName, {
          targetWidthMm: Number(req.headers['x-target-width']) || 0,
          targetHeightMm: Number(req.headers['x-target-height']) || 0,
          expectedSides: Number(req.headers['x-expected-sides']) || 0
        });
      } catch (pfErr) {
        console.warn('⚠️ [Preflight]:', pfErr.message);
      }

      let fileUrl = `/uploads/portal/${storedName}`;
      let storage = 'LOCAL';
      // Nếu Admin đã bật Google Drive -> tự động đẩy file thiết kế lên Drive & xóa bản tạm trên server
      if (buf && gdrive.getGDriveConfig().is_configured) {
        try {
          const drv = await gdrive.uploadBufferToGoogleDrive({
            buffer: buf,
            fileName: `[Portal] ${rawName}`,
            mimeType: 'application/octet-stream'
          });
          if (drv && drv.view_url) {
            fileUrl = drv.view_url;
            storage = 'GOOGLE_DRIVE';
            fs.unlink(fullPath, () => {});
          }
        } catch (drvErr) {
          console.warn('⚠️ [Portal GDrive fallback to local]:', drvErr.message);
        }
      }

      res.json({
        success: true,
        file_url: fileUrl,
        file_name: rawName,
        size: totalBytes,
        storage,
        preflight
      });
    });

    out.on('error', err => {
      fs.unlink(fullPath, () => {});
      if (!res.headersSent) res.status(500).json({ error: 'Lỗi lưu file: ' + err.message });
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 5. ĐẶT IN TỰ ĐỘNG (TẠO ĐƠN HÀNG THẬT VÀO ERP)
// ==========================================
router.post('/orders', requirePortalAuth, (req, res) => {
  try {
    const customer = req.portalCustomer;
    const b = req.body || {};
    const pricingInput = b.pricing_input || b;
    const calc = resolvePortalPrice(pricingInput, customer);

    const tierEnabled = isTierSystemEnabled();
    const tier = tierEnabled ? computeCustomerTier(customer) : null;
    const discountPct = tierEnabled
      ? (Number(tier.effective_discount_pct) || 0)
      : (Number(customer.default_discount) || 0);
    const isRush = !!(b.is_rush || pricingInput.is_rush);
    const priorityLevel = isRush ? 'RUSH' : (tierEnabled ? (tier.priority_level || 'NORMAL') : 'NORMAL');

    const listPrice = Math.round(Number(calc.suggestedSellingPrice) || 0);
    const discountAmount = Math.round(listPrice * discountPct / 100);
    const afterDiscount = Math.max(0, listPrice - discountAmount);
    const vatRate = 8;
    const vatAmount = Math.round(afterDiscount * vatRate / 100);
    const grandTotal = afterDiscount + vatAmount;

    const qty = Math.max(1, Number(calc.quantity) || 1);
    const unitSelling = Math.round(afterDiscount / qty);
    const totalCost = Math.round(Number(calc.totalCost) || 0);
    const unitCost = Math.round(Number(calc.unitCost) || (totalCost / qty));
    const grossProfit = afterDiscount - totalCost;

    const orderId = `dh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const code = generateOrderCode();
    const itemId = `item_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const fileUrl = String(b.file_url || '').trim();
    const shippingAddress = String(b.shipping_address || customer.address || '').trim();
    const recipientName = String(b.recipient_name || customer.name || '').trim();
    const recipientPhone = String(b.recipient_phone || customer.phone || '').trim();
    const userNote = String(b.notes || '').trim();
    const priorityTag = (tierEnabled && tier && tier.priority_level !== 'NORMAL') ? `[${tier.icon} ${tier.name} - ${tier.priority_label}] ` : '';
    const rushTag = isRush ? '[⚡ LẤY GẤP - In Nhanh KTS] ' : (calc.group === 'OFFSET' ? '[🏭 In Offset] ' : '[🖨️ In Nhanh KTS] ');
    const preflightSummary = String(b.preflight_summary || '').trim();
    const fullNotes = `[Web-to-Print] ${rushTag}${priorityTag}${preflightSummary ? preflightSummary + ' ' : ''}${userNote}`.trim();

    // Tính hạn giao dự kiến theo cài đặt của Admin (Lấy gấp / Tiêu chuẩn)
    const pdCfg = getPortalDeliveryConfig();
    const leadDays = isRush ? pdCfg.rush_days : pdCfg.standard_days;
    const deliveryTimeText = isRush ? pdCfg.rush_text : pdCfg.standard_text;
    const deadlineDate = new Date(Date.now() + leadDays * 86400000).toISOString().slice(0, 10);

    const specsClean = cleanSpecs(calc.specs);
    const itemName = String(b.productName || calc.productName || 'Ấn phẩm đặt in').trim();
    const sizeStr = (pricingInput.width && pricingInput.height) ? `${pricingInput.width}x${pricingInput.height}mm` : '';

    // Nếu bật Smart Auto-Routing -> tự động gán xưởng tối ưu nhất cho hạng mục
    let autoSupplierId = null;
    try {
      const apCfg = getAutopilotSettings();
      if (apCfg.autopilot_auto_route_enabled === '1') {
        const best = suggestSuppliersForItem({ item_name: itemName, specs: specsClean })[0];
        if (best) autoSupplierId = best.supplier_id;
      }
    } catch (_) {}

    db.transaction(() => {
      db.prepare(`
        INSERT INTO orders (
          id, code, type, customer_id, status, delivery_deadline, delivery_time_text, shipping_address,
          recipient_name, recipient_phone, vat_rate, vat_amount, discount_amount,
          total_selling, total_cost, gross_profit, deposit_amount, remaining_amount,
          payment_status, notes, created_by, show_cod_on_delivery, source, priority_level
        ) VALUES (?, ?, 'ORDER', ?, 'PENDING_REVIEW', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'UNPAID', ?, 'Web-to-Print', ?, 'WEB_TO_PRINT', ?)
      `).run(
        orderId, code, customer.id, deadlineDate, deliveryTimeText, shippingAddress,
        recipientName, recipientPhone, vatRate, vatAmount, discountAmount,
        grandTotal, totalCost, grossProfit, grandTotal,
        fullNotes, customer.default_show_cod === 0 ? 0 : 1, priorityLevel
      );

      db.prepare(`
        INSERT INTO order_items (
          id, order_id, item_name, size, quantity, unit, specs, file_url, delivery_time,
          supplier_id, unit_cost, total_cost, unit_price, total_price, profit, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
      `).run(
        itemId, orderId, itemName, sizeStr, qty, calc.baseUnit || 'cái', specsClean, fileUrl, deliveryTimeText,
        autoSupplierId, unitCost, totalCost, unitSelling, afterDiscount, grossProfit
      );
    })();

    const vietqr = buildVietQrInfo({ id: orderId, code, total_selling: grandTotal, deposit_amount: 0, remaining_amount: grandTotal });
    res.json({
      success: true,
      order_id: orderId,
      code,
      total_selling: grandTotal,
      delivery_deadline: deadlineDate,
      delivery_time_text: deliveryTimeText,
      vietqr,
      tier: tier ? { code: tier.code, name: tier.name, icon: tier.icon, priority_label: tier.priority_label } : null
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Lấy mã VietQR & kiểm tra trạng thái thanh toán realtime cho đơn của khách
router.get('/orders/:id/vietqr', requirePortalAuth, (req, res) => {
  try {
    const order = db.prepare(`
      SELECT id, code, status, total_selling, deposit_amount, remaining_amount, payment_status
      FROM orders
      WHERE id = ? AND customer_id = ?
    `).get(req.params.id, req.portalCustomer.id);
    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    res.json({
      order,
      vietqr: buildVietQrInfo(order)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 6. THEO DÕI ĐƠN HÀNG THỜI GIAN THỰC
// ==========================================
router.get('/orders', requirePortalAuth, (req, res) => {
  try {
    const orders = db.prepare(`
      SELECT id, code, status, created_at, delivery_deadline, shipping_address, shipping_method, tracking_code,
        total_selling, deposit_amount, remaining_amount, payment_status, notes, source, priority_level
      FROM orders
      WHERE customer_id = ? AND type = 'ORDER'
      ORDER BY created_at DESC
      LIMIT 50
    `).all(req.portalCustomer.id);

    const itemStmt = db.prepare(`
      SELECT id, item_name, size, quantity, unit, specs, file_url, unit_price, total_price, status
      FROM order_items WHERE order_id = ?
    `);

    const result = orders.map(o => {
      const items = itemStmt.all(o.id);
      return {
        ...o,
        items,
        tracking: mapOrderTrackingStage(o, items)
      };
    });

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tra cứu nhanh đơn hàng công khai bằng Mã đơn + 4 số cuối SĐT
router.get('/track', (req, res) => {
  try {
    const code = String(req.query.code || '').trim().toUpperCase();
    const phone = String(req.query.phone || '').replace(/\s+/g, '').trim();
    if (!code || !phone) {
      return res.status(400).json({ error: 'Vui lòng nhập Mã đơn hàng và Số điện thoại đặt hàng' });
    }

    const order = db.prepare(`
      SELECT o.id, o.code, o.status, o.created_at, o.delivery_deadline, o.shipping_method, o.tracking_code,
        o.total_selling, o.remaining_amount, o.payment_status, o.priority_level,
        c.name as customer_name, c.phone as customer_phone, o.recipient_phone
      FROM orders o
      JOIN customers c ON o.customer_id = c.id
      WHERE UPPER(o.code) = ?
    `).get(code);

    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn hàng với mã này' });

    const cPhone = String(order.customer_phone || '').replace(/\s+/g, '');
    const rPhone = String(order.recipient_phone || '').replace(/\s+/g, '');
    const match = (cPhone && (cPhone === phone || cPhone.endsWith(phone.slice(-4))))
      || (rPhone && (rPhone === phone || rPhone.endsWith(phone.slice(-4))));
    if (!match) return res.status(403).json({ error: 'Số điện thoại không khớp với đơn hàng này' });

    const items = db.prepare('SELECT item_name, quantity, unit, specs, status FROM order_items WHERE order_id = ?').all(order.id);
    res.json({
      code: order.code,
      customer_name: order.customer_name,
      created_at: order.created_at,
      delivery_deadline: order.delivery_deadline,
      shipping_method: order.shipping_method,
      tracking_code: order.tracking_code,
      total_selling: order.total_selling,
      remaining_amount: order.remaining_amount,
      payment_status: order.payment_status,
      priority_level: order.priority_level,
      items,
      tracking: mapOrderTrackingStage(order, items)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = {
  router,
  hashPin
};

