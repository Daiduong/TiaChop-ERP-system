const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { db } = require('./db');
const { calculatePrice, calculateOptimalPrice } = require('./pricing');
const { logAudit } = require('./audit');
const { requireAuth, requireRole } = require('./auth');
const {
  ensureCompanyBankAccountsSeeded,
  getDefaultCompanyBankAccount,
  resolveCustomerBankAccount,
  resolveBankAccountsMapForCustomers,
  listCompanyBankAccounts
} = require('./bank_accounts');
const {
  ensureVatPoliciesSeeded,
  resolveDefaultVatRate,
  resolveVatPoliciesMapForCustomers,
  listVatPolicies,
  parseEffectiveTimestamp
} = require('./vat_policies');

function parseStrictVatRate(rawVal) {
  if (
    rawVal === undefined ||
    rawVal === null ||
    (typeof rawVal === 'string' && rawVal.trim() === '') ||
    typeof rawVal === 'boolean' ||
    typeof rawVal === 'object'
  ) {
    const err = new Error('Thuế suất VAT (%) phải là số hợp lệ từ 0 đến 100');
    err.statusCode = 400;
    throw err;
  }
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    const err = new Error('Thuế suất VAT (%) phải là số hợp lệ từ 0 đến 100');
    err.statusCode = 400;
    throw err;
  }
  return Math.round(num * 100) / 100;
}

// Helper sinh ID ngẫu nhiên và mã chứng từ
function generateId(prefix = 'id') {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function generateOrderCode(type = 'ORDER') {
  const prefix = type === 'QUOTE' ? 'BG' : 'DH';
  const stamp = Date.now().toString().slice(-8);
  const base = `${prefix}_${stamp}`;
  if (!db.prepare('SELECT 1 FROM orders WHERE code = ?').get(base)) return base;
  for (let i = 0; i < 50; i++) {
    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const candidate = `${base}${suffix}`;
    if (!db.prepare('SELECT 1 FROM orders WHERE code = ?').get(candidate)) return candidate;
  }
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

// Chỉ Admin/Điều phối được thao tác lệnh xưởng & tạo xưởng (Sales/Kế toán chỉ xem)
router.use(['/suppliers/jobs', '/suppliers'], (req, res, next) => {
  if (req.method === 'GET') return next();
  if (['ADMIN', 'COORDINATOR'].includes(req.user?.role)) return next();
  res.status(403).json({ error: 'Bạn không có quyền thao tác lệnh xưởng' });
});

// ==========================================
// PHÂN QUYỀN DỮ LIỆU: SALES chỉ thấy dữ liệu do chính mình tạo
// ==========================================
const isSalesUser = req => req.user?.role === 'SALES';

function ensureAuthenticated(req, res, next) {
  if (req.user) return next();
  return requireAuth(req, res, next);
}

function hasPartnersTable() {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'partners'").get();
  } catch (_) {
    return false;
  }
}

function hasOrdersPartnerIdColumn() {
  try {
    return db.prepare('PRAGMA table_info(orders)').all().some(c => c.name === 'partner_id');
  } catch (_) {
    return false;
  }
}

function getCommissionSettingPct(key, fallback) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    const v = Number(row?.value);
    if (!Number.isNaN(v) && row?.value !== undefined && row?.value !== '') {
      return Math.min(50, Math.max(0, v));
    }
  } catch (_) {}
  return fallback;
}

function normalizeRefName(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeRefPhone(str) {
  return String(str || '')
    .replace(/[\s.\-()]+/g, '')
    .toLowerCase()
    .trim();
}

function findActivePartnerByPhone(phone) {
  if (!hasPartnersTable()) return null;
  const normPhone = normalizeRefPhone(phone);
  if (!normPhone) return null;
  return db.prepare(`
    SELECT id, name, phone, commission_pct, status
    FROM partners
    WHERE status = 'ACTIVE'
      AND LOWER(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(phone, ' ', ''), '.', ''), '-', ''), '(', ''), ')', '')) = ?
    LIMIT 1
  `).get(normPhone) || null;
}

// Chặn Sales truy cập đơn hàng / khách hàng của người khác (theo :id)
router.use('/orders/:id', (req, res, next) => {
  if (!isSalesUser(req)) return next();
  const row = db.prepare('SELECT created_by_user_id FROM orders WHERE id = ?').get(req.params.id);
  if (row && row.created_by_user_id !== req.user.id) {
    return res.status(403).json({ error: 'Bạn chỉ được thao tác trên đơn hàng do mình tạo' });
  }
  next();
});
router.use('/customers/:id', (req, res, next) => {
  if (!isSalesUser(req)) return next();
  const row = db.prepare('SELECT created_by_user_id FROM customers WHERE id = ?').get(req.params.id);
  if (row && row.created_by_user_id !== req.user.id) {
    return res.status(403).json({ error: 'Bạn chỉ được thao tác trên khách hàng do mình tạo' });
  }
  next();
});

// ==========================================
// 1. DASHBOARD & STATS
// ==========================================
router.get('/settings', (req, res) => {
  try {
    const { SENSITIVE_SETTING_KEYS } = require('./crypto_vault');
    const hidden = new Set(SENSITIVE_SETTING_KEYS);
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const out = {};
    rows.forEach(r => { if (!hidden.has(r.key)) out[r.key] = r.value; });
    const defaultBank = getDefaultCompanyBankAccount();
    out.default_bank_account = defaultBank;
    if (defaultBank && defaultBank.account_no) {
      out.bank_name = defaultBank.bank_name;
      out.bank_account = defaultBank.account_no;
      out.bank_holder = defaultBank.account_holder;
    }
    const defaultVat = resolveDefaultVatRate();
    out.default_vat_policy = defaultVat;
    out.default_vat_rate = defaultVat.vat_rate;
    res.json(out);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/stats', (req, res) => {
  try {
    const salesOnly = isSalesUser(req);
    const ownParams = salesOnly ? [req.user.id] : [];
    const ordersSummary = db.prepare(`
      SELECT 
        COUNT(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' THEN 1 END) as total_orders,
        COUNT(CASE WHEN type = 'QUOTE' THEN 1 END) as total_quotes,
        COUNT(CASE WHEN status = 'ORDER_CONFIRMED' THEN 1 END) as confirmed_count,
        COUNT(CASE WHEN status = 'IN_PRODUCTION' THEN 1 END) as in_production_count,
        COUNT(CASE WHEN status = 'PRODUCED' THEN 1 END) as ready_count,
        COUNT(CASE WHEN status = 'DELIVERING' THEN 1 END) as delivering_count,
        COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END) as completed_count,
        -- Cảnh báo đặc biệt
        COUNT(CASE WHEN type = 'ORDER' AND status NOT IN ('COMPLETED', 'CANCELLED') THEN 1 END) as uncompleted_orders_count,
        COUNT(CASE WHEN type = 'ORDER' AND status IN ('PRODUCED', 'DELIVERING') THEN 1 END) as undelivered_orders_count,
        COUNT(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND payment_status != 'PAID' AND remaining_amount > 0 THEN 1 END) as unpaid_orders_count,
        COALESCE(SUM(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' THEN total_selling ELSE 0 END), 0) as total_revenue,
        COALESCE(SUM(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' THEN total_cost ELSE 0 END), 0) as total_cost,
        COALESCE(SUM(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' THEN gross_profit ELSE 0 END), 0) as total_profit,
        COALESCE(SUM(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND payment_status != 'PAID' THEN remaining_amount ELSE 0 END), 0) as total_receivable_debt,
        -- Doanh thu & số đơn theo Ngày / Tháng / Năm (giờ Việt Nam UTC+7, loại đơn hủy)
        COALESCE(SUM(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND date(datetime(created_at, '+7 hours')) = date('now', '+7 hours') THEN total_selling ELSE 0 END), 0) as revenue_today,
        COUNT(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND date(datetime(created_at, '+7 hours')) = date('now', '+7 hours') THEN 1 END) as orders_today,
        COALESCE(SUM(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND date(datetime(created_at, '+7 hours')) = date('now', '+7 hours') THEN gross_profit ELSE 0 END), 0) as profit_today,
        COALESCE(SUM(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND strftime('%Y-%m', datetime(created_at, '+7 hours')) = strftime('%Y-%m', 'now', '+7 hours') THEN total_selling ELSE 0 END), 0) as revenue_month,
        COUNT(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND strftime('%Y-%m', datetime(created_at, '+7 hours')) = strftime('%Y-%m', 'now', '+7 hours') THEN 1 END) as orders_month,
        COALESCE(SUM(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND strftime('%Y-%m', datetime(created_at, '+7 hours')) = strftime('%Y-%m', 'now', '+7 hours') THEN gross_profit ELSE 0 END), 0) as profit_month,
        COALESCE(SUM(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND strftime('%Y', datetime(created_at, '+7 hours')) = strftime('%Y', 'now', '+7 hours') THEN total_selling ELSE 0 END), 0) as revenue_year,
        COUNT(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND strftime('%Y', datetime(created_at, '+7 hours')) = strftime('%Y', 'now', '+7 hours') THEN 1 END) as orders_year,
        COALESCE(SUM(CASE WHEN type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND strftime('%Y', datetime(created_at, '+7 hours')) = strftime('%Y', 'now', '+7 hours') THEN gross_profit ELSE 0 END), 0) as profit_year
      FROM orders${salesOnly ? ' WHERE created_by_user_id = ?' : ''}
    `).get(...ownParams);

    const vnNow = new Date(Date.now() + 7 * 3600 * 1000);
    const pad2 = n => String(n).padStart(2, '0');
    const periodLabels = {
      today: `${pad2(vnNow.getUTCDate())}/${pad2(vnNow.getUTCMonth() + 1)}/${vnNow.getUTCFullYear()}`,
      month: `${pad2(vnNow.getUTCMonth() + 1)}/${vnNow.getUTCFullYear()}`,
      year: `${vnNow.getUTCFullYear()}`
    };

    // Thu chi tháng này
    const cashflow = db.prepare(`
      SELECT 
        COALESCE(SUM(CASE WHEN type LIKE 'INCOME%' THEN amount ELSE 0 END), 0) as total_income,
        COALESCE(SUM(CASE WHEN type LIKE 'EXPENSE%' THEN amount ELSE 0 END), 0) as total_expense
      FROM transactions${salesOnly ? ' WHERE order_id IN (SELECT id FROM orders WHERE created_by_user_id = ?)' : ''}
    `).get(...ownParams);

    // 5 đơn hàng mới nhất cần chú ý
    const recentOrders = db.prepare(`
      SELECT o.*, c.name as customer_name, c.code as customer_code
      FROM orders o
      JOIN customers c ON o.customer_id = c.id
      ${salesOnly ? 'WHERE o.created_by_user_id = ?' : ''}
      ORDER BY o.created_at DESC
      LIMIT 6
    `).all(...ownParams);

    // Danh sách xưởng in và số job đang chạy
    const suppliersLoad = db.prepare(`
      SELECT s.id, s.name, s.specialties, s.phone,
        COUNT(oi.id) as active_jobs
      FROM suppliers s
      LEFT JOIN order_items oi ON oi.supplier_id = s.id AND oi.status = 'PRINTING'
      GROUP BY s.id
    `).all();

    res.json({
      summary: ordersSummary,
      periodLabels,
      cashflow,
      recentOrders,
      suppliersLoad
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 2. KHÁCH HÀNG (CRM) & NGƯỜI LIÊN HỆ
// Trạng thái bật/tắt Chính sách Phân hạng khách hàng (dùng cho giao diện ERP)
router.get('/tier-policy-status', (req, res) => {
  try {
    const { isTierSystemEnabled } = require('./tiers');
    res.json({ enabled: isTierSystemEnabled() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Danh sách bảng giá (dùng cho dropdown gán khách hàng & bộ tính giá)
router.get('/price-lists/options', (req, res) => {
  try {
    const rows = db.prepare('SELECT id, code, name, description, default_margin_pct FROM price_lists WHERE is_active = 1 ORDER BY name ASC').all();
    res.json(rows);
  } catch (err) {
    res.json([]);
  }
});

// Danh sách tài khoản ngân hàng nhận thanh toán của công ty (đang hoạt động)
router.get('/bank-accounts/options', requireRole('ADMIN', 'SALES', 'ACCOUNTANT', 'COORDINATOR'), (req, res) => {
  try {
    const accounts = listCompanyBankAccounts({ activeOnly: true, withCounts: false }).map(a => ({
      id: a.id,
      bank_name: a.bank_name,
      bank_code: a.bank_code,
      account_no: a.account_no,
      account_holder: a.account_holder,
      branch: a.branch,
      label: a.label,
      is_default: a.is_default
    }));
    const def = accounts.find(a => a.is_default) || accounts[0] || null;
    res.json({
      default_account_id: def ? def.id : null,
      accounts
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Danh sách chính sách % VAT đang hoạt động (tất cả vai trò ERP)
router.get('/vat-policies/options', ensureAuthenticated, (req, res) => {
  try {
    const policies = listVatPolicies({ activeOnly: true, includeRules: true, withCounts: false });
    const resolved_default = resolveDefaultVatRate();
    const defPolicy = policies.find(p => p.is_default) || policies[0] || null;
    res.json({
      default_policy_id: defPolicy ? defPolicy.id : (resolved_default.policy_id || null),
      resolved_default,
      policies
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Tính thử / tra cứu % VAT theo chính sách, khách hàng và thời điểm áp dụng
router.get('/vat-policies/resolve', ensureAuthenticated, (req, res) => {
  try {
    const { policy_id, policy_code, customer_id, effective_at } = req.query || {};
    const resolved = resolveDefaultVatRate({
      policyId: policy_id,
      policyCode: policy_code,
      customerOrId: customer_id,
      effectiveAt: effective_at,
      strictPolicy: true
    });
    res.json(resolved);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// ==========================================
// 2A. DANH SÁCH NGƯỜI GIỚI THIỆU / ĐỐI TÁC (HỢP NHẤT PARTNERS + CUSTOMERS + ORDERS)
// ==========================================
router.get('/referrers', ensureAuthenticated, (req, res) => {
  try {
    const default_referrer_commission_pct = getCommissionSettingPct('default_referrer_commission_pct', 5);
    const default_partner_commission_pct = getCommissionSettingPct('default_partner_commission_pct', 8);
    const salesOnly = isSalesUser(req);
    const candidates = [];

    if (hasPartnersTable()) {
      const partnerRows = db.prepare(`
        SELECT id AS partner_id, name, phone, bank_info, company_name, commission_pct
        FROM partners
        WHERE status = 'ACTIVE'
          AND TRIM(COALESCE(name, '')) != ''
        ORDER BY name ASC
      `).all();
      for (const p of partnerRows) {
        const rawPct = Number(p.commission_pct);
        candidates.push({
          partner_id: p.partner_id,
          name: String(p.name || '').trim(),
          phone: String(p.phone || '').trim(),
          bank_info: String(p.bank_info || '').trim(),
          company_name: String(p.company_name || '').trim(),
          commission_pct: Number.isFinite(rawPct) ? Math.min(50, Math.max(0, rawPct)) : default_partner_commission_pct,
          source: 'PARTNER'
        });
      }
    }

    const custRows = db.prepare(`
      SELECT TRIM(referrer_name) AS name,
             TRIM(COALESCE(referrer_phone, '')) AS phone,
             COALESCE(default_commission_pct, 0) AS commission_pct
      FROM customers
      WHERE TRIM(COALESCE(referrer_name, '')) != ''
        ${salesOnly ? 'AND created_by_user_id = ?' : ''}
      ORDER BY created_at DESC
    `).all(...(salesOnly ? [req.user.id] : []));
    for (const c of custRows) {
      const rawPct = Number(c.commission_pct);
      candidates.push({
        partner_id: null,
        name: String(c.name || '').trim(),
        phone: String(c.phone || '').trim(),
        bank_info: '',
        company_name: '',
        commission_pct: Number.isFinite(rawPct) ? Math.min(50, Math.max(0, rawPct)) : 0,
        source: 'CUSTOMER'
      });
    }

    const orderRows = db.prepare(`
      SELECT TRIM(referrer_name) AS name,
             TRIM(COALESCE(referrer_phone, '')) AS phone,
             COALESCE(commission_pct, 0) AS commission_pct
      FROM orders
      WHERE TRIM(COALESCE(referrer_name, '')) != ''
        AND COALESCE(status, '') != 'CANCELLED'
        ${salesOnly ? 'AND created_by_user_id = ?' : ''}
      ORDER BY created_at DESC
    `).all(...(salesOnly ? [req.user.id] : []));
    for (const o of orderRows) {
      const rawPct = Number(o.commission_pct);
      candidates.push({
        partner_id: null,
        name: String(o.name || '').trim(),
        phone: String(o.phone || '').trim(),
        bank_info: '',
        company_name: '',
        commission_pct: Number.isFinite(rawPct) ? Math.min(50, Math.max(0, rawPct)) : 0,
        source: 'ORDER'
      });
    }

    const referrers = [];
    const byPhone = new Map();
    const byName = new Map();

    for (const item of candidates) {
      const nName = normalizeRefName(item.name);
      const nPhone = normalizeRefPhone(item.phone);
      if (!nName) continue;

      const existing = (nPhone && byPhone.get(nPhone)) || byName.get(nName);
      if (existing) {
        if (existing.source !== 'PARTNER') {
          if (!existing.phone && item.phone) {
            existing.phone = item.phone;
            if (nPhone && !byPhone.has(nPhone)) byPhone.set(nPhone, existing);
          }
          if ((!existing.commission_pct || existing.commission_pct <= 0) && item.commission_pct > 0) {
            existing.commission_pct = item.commission_pct;
          }
        }
        continue;
      }

      referrers.push(item);
      byName.set(nName, item);
      if (nPhone && !byPhone.has(nPhone)) byPhone.set(nPhone, item);
    }

    referrers.sort((a, b) => {
      const pa = a.source === 'PARTNER' ? 0 : 1;
      const pb = b.source === 'PARTNER' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return String(a.name || '').localeCompare(String(b.name || ''), 'vi');
    });

    res.json({
      default_referrer_commission_pct,
      default_partner_commission_pct,
      referrers
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 2. API KHÁCH HÀNG (CUSTOMERS & CONTACTS)
// ==========================================
router.get('/customers', (req, res) => {
  try {
    const customers = db.prepare(`
      SELECT c.*, pl.name AS price_list_name, pl.code AS price_list_code,
        (SELECT COUNT(*) FROM orders WHERE customer_id = c.id) as orders_count,
        (SELECT COALESCE(SUM(remaining_amount), 0) FROM orders WHERE customer_id = c.id AND type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED' AND payment_status != 'PAID') as total_debt,
        (SELECT COUNT(*) FROM portal_sessions ps WHERE ps.customer_id = c.id AND ps.expires_at > ?) as portal_active_sessions
      FROM customers c
      LEFT JOIN price_lists pl ON pl.id = c.price_list_id AND pl.is_active = 1
      ${isSalesUser(req) ? 'WHERE c.created_by_user_id = ?' : ''}
      ORDER BY c.created_at DESC
    `).all(...(isSalesUser(req) ? [Date.now(), req.user.id] : [Date.now()]));

    const contacts = db.prepare('SELECT * FROM customer_contacts').all();
    const contactsByCustomer = {};
    contacts.forEach(ct => {
      if (!contactsByCustomer[ct.customer_id]) contactsByCustomer[ct.customer_id] = [];
      contactsByCustomer[ct.customer_id].push(ct);
    });

    const { getTierConfig, getMonthlyRevenueMap, computeCustomerTier } = require('./tiers');
    const tiersCfg = getTierConfig();
    const revMap = getMonthlyRevenueMap();
    const bankAccountsCtx = resolveBankAccountsMapForCustomers(customers.map(c => c.bank_account_id));
    const vatPoliciesCtx = resolveVatPoliciesMapForCustomers(customers.map(c => c.vat_policy_id));

    const result = customers.map(c => {
      const { portal_pin_hash, ...safeCust } = c;
      const bankAccountId = c.bank_account_id || null;
      const vatPolicyId = c.vat_policy_id || null;
      return {
        ...safeCust,
        bank_account_id: bankAccountId,
        selected_bank_account: bankAccountsCtx.getSelected(bankAccountId),
        resolved_bank_account: bankAccountsCtx.getResolved(bankAccountId),
        vat_policy_id: vatPolicyId,
        selected_vat_policy: vatPoliciesCtx.getSelected(vatPolicyId),
        resolved_vat: vatPoliciesCtx.getResolved(vatPolicyId),
        has_portal_pin: !!portal_pin_hash,
        portal_disabled: Number(c.portal_disabled) === 1,
        portal_last_login: c.portal_last_login || null,
        portal_active_sessions: Number(c.portal_active_sessions) || 0,
        tier: computeCustomerTier(c, revMap[c.id] || 0, tiersCfg),
        contacts: contactsByCustomer[c.id] || []
      };
    });

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/customers', (req, res) => {
  try {
    const { code, name, phone, email, address, customer_group, tax_company, tax_code, tax_email, default_discount, default_show_cod, debt_reminder_days, tier_override, portal_pin, price_list_id, bank_account_id, vat_policy_id, referrer_name, referrer_phone, default_commission_pct, notes, contacts } = req.body;
    const id = generateId('kh');
    const autoCode = code || `KH${Date.now().toString().slice(-4)}`;
    const showCod = (default_show_cod === 0 || default_show_cod === '0' || default_show_cod === false) ? 0 : 1;
    const parsedReminder = [0, 7, 15, 30].includes(Number(debt_reminder_days)) ? Number(debt_reminder_days) : 0;
    const validTiers = ['', 'STANDARD', 'SILVER', 'GOLD', 'DIAMOND'];
    const parsedTier = validTiers.includes(String(tier_override || '')) ? String(tier_override || '') : '';
    const parsedPriceListId = (price_list_id && price_list_id !== 'DEFAULT') ? String(price_list_id).trim() : null;
    const parsedBankAccountId = (bank_account_id !== undefined && bank_account_id !== null && String(bank_account_id).trim() !== '')
      ? String(bank_account_id).trim()
      : null;

    if (parsedBankAccountId) {
      ensureCompanyBankAccountsSeeded();
      const bankRow = db.prepare('SELECT id, is_active FROM company_bank_accounts WHERE id = ?').get(parsedBankAccountId);
      if (!bankRow) {
        return res.status(400).json({ error: 'Tài khoản ngân hàng đã chọn không tồn tại' });
      }
      if (Number(bankRow.is_active) !== 1) {
        return res.status(400).json({ error: 'Tài khoản ngân hàng đã chọn hiện đang ngừng sử dụng' });
      }
    }

    const parsedVatPolicyId = (vat_policy_id !== undefined && vat_policy_id !== null && String(vat_policy_id).trim() !== '')
      ? String(vat_policy_id).trim()
      : null;

    if (parsedVatPolicyId) {
      ensureVatPoliciesSeeded();
      const vatRow = db.prepare('SELECT id, is_active FROM vat_policies WHERE id = ?').get(parsedVatPolicyId);
      if (!vatRow) {
        return res.status(400).json({ error: 'Chính sách VAT đã chọn không tồn tại' });
      }
      if (Number(vatRow.is_active) !== 1) {
        return res.status(400).json({ error: 'Chính sách VAT đã chọn hiện đang ngừng áp dụng' });
      }
    }

    const parsedCommPct = Math.min(50, Math.max(0, parseFloat(default_commission_pct) || 0));
    const { hashPin } = require('./portal');
    const pinHash = (portal_pin && String(portal_pin).trim().length >= 4) ? hashPin(String(portal_pin).trim()) : null;

    const insert = db.prepare(`
      INSERT INTO customers (id, code, name, phone, email, address, customer_group, tax_company, tax_code, tax_email, default_discount, default_show_cod, debt_reminder_days, tier_override, portal_pin_hash, price_list_id, bank_account_id, vat_policy_id, referrer_name, referrer_phone, default_commission_pct, notes, created_by_user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insert.run(id, autoCode, name, phone || '', email || '', address || '', customer_group || 'RETAIL', tax_company || '', tax_code || '', tax_email || '', default_discount || 0, showCod, parsedReminder, parsedTier, pinHash, parsedPriceListId, parsedBankAccountId, parsedVatPolicyId, String(referrer_name || '').trim(), String(referrer_phone || '').trim(), parsedCommPct, notes || '', req.user?.id || null);

    // Lưu người liên hệ nếu có
    if (Array.isArray(contacts)) {
      const insertContact = db.prepare(`
        INSERT INTO customer_contacts (id, customer_id, name, phone, position, email)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      contacts.forEach(c => {
        if (c.name) {
          insertContact.run(generateId('ct'), id, c.name, c.phone || '', c.position || '', c.email || '');
        }
      });
    }

    res.json({ success: true, id, code: autoCode });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Cập nhật thông tin khách hàng
router.put('/customers/:id', (req, res) => {
  try {
    const { code, name, phone, email, address, customer_group, tax_company, tax_code, tax_email, default_discount, default_show_cod, debt_reminder_days, tier_override, portal_pin, price_list_id, bank_account_id, vat_policy_id, referrer_name, referrer_phone, default_commission_pct, notes } = req.body;
    const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });

    const showCod = (default_show_cod !== undefined && default_show_cod !== null)
      ? ((default_show_cod === 0 || default_show_cod === '0' || default_show_cod === false) ? 0 : 1)
      : (existing.default_show_cod !== undefined ? existing.default_show_cod : 1);

    const reminderDays = (debt_reminder_days !== undefined && debt_reminder_days !== null)
      ? ([0, 7, 15, 30].includes(Number(debt_reminder_days)) ? Number(debt_reminder_days) : 0)
      : (existing.debt_reminder_days || 0);

    const validTiers = ['', 'STANDARD', 'SILVER', 'GOLD', 'DIAMOND'];
    const nextTier = (tier_override !== undefined && validTiers.includes(String(tier_override)))
      ? String(tier_override)
      : (existing.tier_override || '');

    const nextPriceListId = price_list_id !== undefined
      ? ((price_list_id && price_list_id !== 'DEFAULT') ? String(price_list_id).trim() : null)
      : (existing.price_list_id || null);

    let nextBankAccountId = existing.bank_account_id || null;
    if (bank_account_id !== undefined) {
      const cleanedBankId = (bank_account_id === null || String(bank_account_id).trim() === '')
        ? null
        : String(bank_account_id).trim();
      if (cleanedBankId) {
        ensureCompanyBankAccountsSeeded();
        const bankRow = db.prepare('SELECT id, is_active FROM company_bank_accounts WHERE id = ?').get(cleanedBankId);
        if (!bankRow) {
          return res.status(400).json({ error: 'Tài khoản ngân hàng đã chọn không tồn tại' });
        }
        if (cleanedBankId !== (existing.bank_account_id || null) && Number(bankRow.is_active) !== 1) {
          return res.status(400).json({ error: 'Không thể chọn tài khoản ngân hàng đang ngừng sử dụng' });
        }
      }
      nextBankAccountId = cleanedBankId;
    }

    let nextVatPolicyId = existing.vat_policy_id || null;
    if (vat_policy_id !== undefined) {
      const cleanedVatId = (vat_policy_id === null || String(vat_policy_id).trim() === '')
        ? null
        : String(vat_policy_id).trim();
      if (cleanedVatId) {
        ensureVatPoliciesSeeded();
        const vatRow = db.prepare('SELECT id, is_active FROM vat_policies WHERE id = ?').get(cleanedVatId);
        if (!vatRow) {
          return res.status(400).json({ error: 'Chính sách VAT đã chọn không tồn tại' });
        }
        if (cleanedVatId !== (existing.vat_policy_id || null) && Number(vatRow.is_active) !== 1) {
          return res.status(400).json({ error: 'Không thể chọn chính sách VAT đang ngừng áp dụng' });
        }
      }
      nextVatPolicyId = cleanedVatId;
    }

    let nextPinHash = existing.portal_pin_hash || null;
    if (portal_pin !== undefined && String(portal_pin).trim() !== '') {
      if (String(portal_pin).trim().length < 4) {
        return res.status(400).json({ error: 'Mã PIN cổng khách hàng phải có ít nhất 4 ký tự' });
      }
      const { hashPin } = require('./portal');
      nextPinHash = hashPin(String(portal_pin).trim());
    }

    db.prepare(`
      UPDATE customers SET
        code = COALESCE(?, code),
        name = COALESCE(?, name),
        phone = COALESCE(?, phone),
        email = COALESCE(?, email),
        address = COALESCE(?, address),
        customer_group = COALESCE(?, customer_group),
        tax_company = COALESCE(?, tax_company),
        tax_code = COALESCE(?, tax_code),
        tax_email = COALESCE(?, tax_email),
        default_discount = COALESCE(?, default_discount),
        default_show_cod = ?,
        debt_reminder_days = ?,
        tier_override = ?,
        portal_pin_hash = ?,
        price_list_id = ?,
        bank_account_id = ?,
        vat_policy_id = ?,
        referrer_name = COALESCE(?, referrer_name),
        referrer_phone = COALESCE(?, referrer_phone),
        default_commission_pct = COALESCE(?, default_commission_pct),
        notes = COALESCE(?, notes)
      WHERE id = ?
    `).run(
      code || null, name || null, phone || null, email || null, address || null,
      customer_group || null, tax_company || null, tax_code || null, tax_email || null,
      default_discount !== undefined ? default_discount : null,
      showCod,
      reminderDays,
      nextTier,
      nextPinHash,
      nextPriceListId,
      nextBankAccountId,
      nextVatPolicyId,
      referrer_name !== undefined ? String(referrer_name || '').trim() : null,
      referrer_phone !== undefined ? String(referrer_phone || '').trim() : null,
      default_commission_pct !== undefined ? Math.min(50, Math.max(0, parseFloat(default_commission_pct) || 0)) : null,
      notes !== undefined ? notes : null,
      req.params.id
    );

    // Đồng bộ lựa chọn COD cho các đơn CHƯA hoàn tất của khách (đơn đã xong giữ nguyên lịch sử)
    try {
      if (default_show_cod !== undefined && default_show_cod !== null) {
        db.prepare(`
          UPDATE orders
          SET show_cod_on_delivery = ?, updated_at = CURRENT_TIMESTAMP
          WHERE customer_id = ? AND status NOT IN ('COMPLETED', 'CANCELLED')
        `).run(showCod, req.params.id);
      }
    } catch (syncErr) {
      console.warn('[Sync orders show_cod_on_delivery error]:', syncErr.message);
    }

    res.json({ success: true });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Quản lý tài khoản đăng nhập Cổng Đặt In (Web-to-Print) của từng khách hàng
router.put('/customers/:id/portal-account', (req, res) => {
  try {
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
    if (!customer) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });

    const { phone, portal_pin, clear_pin, portal_disabled, revoke_sessions } = req.body || {};

    let nextPhone = customer.phone || '';
    if (phone !== undefined) {
      const cleanedPhone = String(phone).trim();
      if (cleanedPhone) {
        const dup = db.prepare("SELECT id, name FROM customers WHERE REPLACE(phone, ' ', '') = ? AND id != ?")
          .get(cleanedPhone.replace(/\s+/g, ''), customer.id);
        if (dup) {
          return res.status(400).json({ error: `Số điện thoại này đang gắn với khách hàng "${dup.name}". Vui lòng dùng SĐT khác.` });
        }
      }
      nextPhone = cleanedPhone;
    }

    let nextPinHash = customer.portal_pin_hash || null;
    if (clear_pin === true) {
      nextPinHash = null;
    } else if (portal_pin !== undefined && String(portal_pin).trim() !== '') {
      const pinStr = String(portal_pin).trim();
      if (pinStr.length < 4) {
        return res.status(400).json({ error: 'Mã PIN đăng nhập phải có ít nhất 4 ký tự' });
      }
      const { hashPin } = require('./portal');
      nextPinHash = hashPin(pinStr);
    }

    const nextDisabled = (portal_disabled !== undefined)
      ? (portal_disabled ? 1 : 0)
      : (Number(customer.portal_disabled) === 1 ? 1 : 0);

    db.prepare(`
      UPDATE customers
      SET phone = ?, portal_pin_hash = ?, portal_disabled = ?
      WHERE id = ?
    `).run(nextPhone, nextPinHash, nextDisabled, customer.id);

    if (revoke_sessions === true || clear_pin === true || nextDisabled === 1) {
      db.prepare('DELETE FROM portal_sessions WHERE customer_id = ?').run(customer.id);
    }

    const sessRow = db.prepare('SELECT COUNT(*) AS cnt FROM portal_sessions WHERE customer_id = ? AND expires_at > ?')
      .get(customer.id, Date.now());

    res.json({
      success: true,
      phone: nextPhone,
      has_portal_pin: !!nextPinHash,
      portal_disabled: nextDisabled === 1,
      portal_active_sessions: Number(sessRow?.cnt) || 0
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Áp dụng nhanh chu kỳ nhắc nợ cho nhiều khách hàng cùng lúc (theo nhóm hoặc tất cả)
router.patch('/customers/bulk-debt-reminder', (req, res) => {
  try {
    if (!['ADMIN', 'ACCOUNTANT'].includes(req.user?.role)) {
      return res.status(403).json({ error: 'Chỉ Admin hoặc Kế toán được cấu hình nhắc nợ' });
    }
    const days = Number(req.body?.debt_reminder_days);
    const group = String(req.body?.customer_group || 'ALL').trim();
    if (![0, 7, 15, 30].includes(days)) {
      return res.status(400).json({ error: 'Chu kỳ nhắc nợ không hợp lệ (chỉ nhận 0, 7, 15, 30)' });
    }
    let result;
    if (group === 'ALL') {
      result = db.prepare('UPDATE customers SET debt_reminder_days = ?').run(days);
    } else {
      result = db.prepare('UPDATE customers SET debt_reminder_days = ? WHERE customer_group = ?').run(days, group);
    }
    res.json({ success: true, updated_count: result.changes, debt_reminder_days: days });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cập nhật nhanh chu kỳ nhắc nợ công nợ của khách hàng (0 = tắt, 7 = 1 tuần, 15 = 15 ngày, 30 = 1 tháng)
router.patch('/customers/:id/debt-reminder', (req, res) => {
  try {
    if (!['ADMIN', 'ACCOUNTANT'].includes(req.user?.role)) {
      return res.status(403).json({ error: 'Chỉ Admin hoặc Kế toán được cấu hình nhắc nợ' });
    }
    const days = Number(req.body?.debt_reminder_days);
    if (![0, 7, 15, 30].includes(days)) {
      return res.status(400).json({ error: 'Chu kỳ nhắc nợ chỉ hỗ trợ: Không nhắc (0), 1 tuần (7), 15 ngày (15), 1 tháng (30)' });
    }
    const r = db.prepare('UPDATE customers SET debt_reminder_days = ? WHERE id = ?').run(days, req.params.id);
    if (r.changes === 0) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    res.json({ success: true, debt_reminder_days: days });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Thêm người liên hệ vào KH
router.post('/customers/:id/contacts', (req, res) => {
  try {
    const customerId = req.params.id;
    const { name, phone, position, email } = req.body;
    const contactId = generateId('ct');
    db.prepare(`
      INSERT INTO customer_contacts (id, customer_id, name, phone, position, email)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(contactId, customerId, name, phone || '', position || '', email || '');
    res.json({ success: true, id: contactId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 3. NHÀ CUNG CẤP & XƯỞNG IN (SRM)
// ==========================================
router.get('/suppliers', (req, res) => {
  try {
    const canSeeSecret = ['ADMIN', 'COORDINATOR'].includes(req.user?.role);
    const suppliers = db.prepare(`
      SELECT s.*,
        (SELECT COUNT(*) FROM order_items WHERE supplier_id = s.id AND status = 'PRINTING') as printing_count,
        (SELECT COALESCE(SUM(total_cost), 0) FROM order_items WHERE supplier_id = s.id) as total_worked_amount,
        (SELECT COUNT(*) FROM supplier_price_items WHERE supplier_id = s.id) as price_items_count
      FROM suppliers s
      ORDER BY s.name ASC
    `).all().map(s => {
      if (canSeeSecret) return s;
      const { portal_token, ...safe } = s;
      return safe;
    });
    res.json(suppliers);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Danh sách tất cả các lệnh / hạng mục chuyển qua xưởng in
router.get('/suppliers/jobs', (req, res) => {
  try {
    const { supplier_id, status } = req.query;
    let query = `
      SELECT 
        oi.id, oi.order_id, oi.item_name, oi.specs, oi.quantity, oi.unit,
        oi.supplier_id, oi.file_url, oi.imposition_info, oi.status, oi.total_cost, oi.unit_cost,
        o.code as order_code, o.type as order_type, o.delivery_deadline, o.status as order_status,
        o.created_at as order_created_at,
        c.name as customer_name, c.code as customer_code,
        s.name as supplier_name, s.phone as supplier_phone
      FROM order_items oi
      JOIN orders o ON oi.order_id = o.id
      JOIN customers c ON o.customer_id = c.id
      LEFT JOIN suppliers s ON oi.supplier_id = s.id
      WHERE o.type = 'ORDER'
        AND LOWER(oi.item_name) NOT LIKE '%giao hàng%'
        AND LOWER(oi.item_name) NOT LIKE '%vận chuyển%'
        AND LOWER(oi.item_name) NOT LIKE '%xe máy%'
        AND LOWER(oi.item_name) NOT LIKE '%ahamove%'
        AND LOWER(oi.item_name) NOT LIKE '%grab%'
        AND LOWER(oi.item_name) NOT LIKE '%ghtk%'
        AND LOWER(oi.item_name) NOT LIKE '%viettel post%'
        AND LOWER(oi.item_name) NOT LIKE '%chành xe%'
        AND LOWER(oi.unit) NOT IN ('chuyến', 'lượt ship')
    `;
    const params = [];

    if (supplier_id && supplier_id !== 'ALL') {
      if (supplier_id === 'UNASSIGNED') {
        query += ` AND (oi.supplier_id IS NULL OR oi.supplier_id = '')`;
      } else {
        query += ` AND oi.supplier_id = ?`;
        params.push(supplier_id);
      }
    }

    if (status && status !== 'ALL') {
      if (status === 'PENDING') {
        // Lệnh chờ gửi xưởng: chỉ lấy đơn hàng chính thức đang chờ in hoặc đang sản xuất (chưa hoàn thành / chưa hủy)
        query += ` AND oi.status = 'PENDING' AND o.status NOT IN ('COMPLETED', 'CANCELLED')`;
      } else {
        query += ` AND oi.status = ?`;
        params.push(status);
      }
    }

    query += ` ORDER BY o.created_at DESC, oi.id DESC`;

    const jobs = db.prepare(query).all(...params);
    res.json(jobs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cập nhật trạng thái hạng mục in (Gửi xưởng: PENDING -> PRINTING, hoặc Hoàn thành: DONE)
router.patch('/suppliers/jobs/:id/status', (req, res) => {
  try {
    const { status } = req.body;
    const validStatuses = ['PENDING', 'PRINTING', 'DONE'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: 'Trạng thái không hợp lệ' });
    }

    const item = db.prepare('SELECT * FROM order_items WHERE id = ?').get(req.params.id);
    if (!item) {
      return res.status(404).json({ error: 'Không tìm thấy hạng mục lệnh in' });
    }

    db.prepare('UPDATE order_items SET status = ? WHERE id = ?').run(status, req.params.id);

    // Nếu chuyển sang PRINTING (Gửi xưởng), tự động cập nhật đơn hàng sang IN_PRODUCTION nếu đơn đang ở trạng thái trước đó
    if (status === 'PRINTING') {
      const order = db.prepare('SELECT status FROM orders WHERE id = ?').get(item.order_id);
      if (order && ['DRAFT', 'PENDING_REVIEW', 'ORDER_CONFIRMED', 'QUOTE_SENT'].includes(order.status)) {
        db.prepare("UPDATE orders SET status = 'IN_PRODUCTION', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(item.order_id);
      }
    }

    res.json({ success: true, id: req.params.id, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Gán xưởng hàng loạt và tùy chọn gửi xưởng
router.post('/suppliers/jobs/batch-assign-and-send', (req, res) => {
  try {
    const { item_ids, supplier_id, send_now } = req.body;

    if (!Array.isArray(item_ids) || item_ids.length === 0) {
      return res.status(400).json({ error: 'Vui lòng chọn ít nhất 1 lệnh in' });
    }
    if (!supplier_id) {
      return res.status(400).json({ error: 'Vui lòng chọn xưởng in cần gán' });
    }

    const supplier = db.prepare('SELECT id, name FROM suppliers WHERE id = ?').get(supplier_id);
    if (!supplier) {
      return res.status(404).json({ error: 'Không tìm thấy xưởng in được chọn' });
    }

    const placeholders = item_ids.map(() => '?').join(',');
    const items = db.prepare(`SELECT id, order_id, status FROM order_items WHERE id IN (${placeholders})`).all(...item_ids);

    if (items.length === 0) {
      return res.status(404).json({ error: 'Không tìm thấy các hạng mục được chọn' });
    }

    const updateSupplierStmt = db.prepare('UPDATE order_items SET supplier_id = ? WHERE id = ?');
    const updatePrintingStmt = db.prepare("UPDATE order_items SET supplier_id = ?, status = 'PRINTING' WHERE id = ?");
    const checkOrderStmt = db.prepare("SELECT status FROM orders WHERE id = ?");
    const updateOrderStmt = db.prepare("UPDATE orders SET status = 'IN_PRODUCTION', updated_at = CURRENT_TIMESTAMP WHERE id = ?");

    const orderIds = new Set();
    const transaction = db.transaction(() => {
      for (const it of items) {
        if (send_now) {
          updatePrintingStmt.run(supplier_id, it.id);
        } else {
          updateSupplierStmt.run(supplier_id, it.id);
        }
        orderIds.add(it.order_id);
      }

      if (send_now) {
        for (const orderId of orderIds) {
          const order = checkOrderStmt.get(orderId);
          if (order && ['DRAFT', 'PENDING_REVIEW', 'ORDER_CONFIRMED', 'QUOTE_SENT'].includes(order.status)) {
            updateOrderStmt.run(orderId);
          }
        }
      }
    });

    transaction();

    res.json({
      success: true,
      count: items.length,
      supplier_name: supplier.name,
      sent_to_supplier: !!send_now
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Gửi xưởng hàng loạt (gôm nhóm theo danh sách item_ids hoặc theo supplier_id)
router.post('/suppliers/jobs/batch-send', (req, res) => {
  try {
    const { item_ids, supplier_id } = req.body;
    let itemsToUpdate = [];

    if (Array.isArray(item_ids) && item_ids.length > 0) {
      const placeholders = item_ids.map(() => '?').join(',');
      itemsToUpdate = db.prepare(`
        SELECT id, order_id FROM order_items 
        WHERE id IN (${placeholders}) AND status = 'PENDING'
      `).all(...item_ids);
    } else if (supplier_id) {
      itemsToUpdate = db.prepare(`
        SELECT id, order_id FROM order_items 
        WHERE supplier_id = ? AND status = 'PENDING'
      `).all(supplier_id);
    } else {
      return res.status(400).json({ error: 'Cần cung cấp danh sách item_ids hoặc supplier_id' });
    }

    if (itemsToUpdate.length === 0) {
      return res.json({ success: true, count: 0, message: 'Không có lệnh in nào ở trạng thái chờ gửi xưởng' });
    }

    const updateItemStmt = db.prepare("UPDATE order_items SET status = 'PRINTING' WHERE id = ?");
    const checkOrderStmt = db.prepare("SELECT status FROM orders WHERE id = ?");
    const updateOrderStmt = db.prepare("UPDATE orders SET status = 'IN_PRODUCTION', updated_at = CURRENT_TIMESTAMP WHERE id = ?");

    const orderIds = new Set();
    const transaction = db.transaction(() => {
      for (const it of itemsToUpdate) {
        updateItemStmt.run(it.id);
        orderIds.add(it.order_id);
      }

      for (const orderId of orderIds) {
        const order = checkOrderStmt.get(orderId);
        if (order && ['DRAFT', 'PENDING_REVIEW', 'ORDER_CONFIRMED', 'QUOTE_SENT'].includes(order.status)) {
          updateOrderStmt.run(orderId);
        }
      }
    });

    transaction();

    res.json({
      success: true,
      count: itemsToUpdate.length,
      updated_items: itemsToUpdate.map(it => it.id),
      affected_orders: Array.from(orderIds)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Auto-migration cho cấu hình báo giá theo từng xưởng trên bảng suppliers & bảng giá import riêng từng xưởng
try {
  const sCols = db.prepare('PRAGMA table_info(suppliers)').all().map(c => c.name);
  if (!sCols.includes('pricing_group')) db.exec("ALTER TABLE suppliers ADD COLUMN pricing_group TEXT DEFAULT 'ALL'");
  if (!sCols.includes('cost_factor')) db.exec('ALTER TABLE suppliers ADD COLUMN cost_factor REAL DEFAULT 1.0');
  if (!sCols.includes('default_lead_days')) db.exec('ALTER TABLE suppliers ADD COLUMN default_lead_days INTEGER DEFAULT 2');
  if (!sCols.includes('portal_token')) db.exec('ALTER TABLE suppliers ADD COLUMN portal_token TEXT');

  // Gắn đúng nhóm công nghệ mặc định 1 lần cho 4 xưởng gốc để bảng So sánh xưởng lọc chính xác
  const seeded = db.prepare("SELECT value FROM settings WHERE key = 'supplier_groups_seeded_v1'").get();
  if (!seeded) {
    db.prepare("UPDATE suppliers SET pricing_group = 'OFFSET' WHERE id = 'ncc_thanhdanh' AND pricing_group = 'ALL'").run();
    db.prepare("UPDATE suppliers SET pricing_group = 'DIGITAL' WHERE id = 'ncc_ngocminh' AND pricing_group = 'ALL'").run();
    db.prepare("UPDATE suppliers SET pricing_group = 'LARGE_FORMAT' WHERE id = 'ncc_sackim' AND pricing_group = 'ALL'").run();
    db.prepare("UPDATE suppliers SET pricing_group = 'DOCUMENT_SPIRAL' WHERE id = 'ncc_ttl' AND pricing_group = 'ALL'").run();
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('supplier_groups_seeded_v1', '1')").run();
  }
} catch (_) {}

db.exec(`
  CREATE TABLE IF NOT EXISTS supplier_price_items (
    id TEXT PRIMARY KEY,
    supplier_id TEXT NOT NULL,
    group_code TEXT DEFAULT 'ALL',
    item_key TEXT DEFAULT '',
    item_name TEXT NOT NULL,
    size_mm TEXT DEFAULT '',
    paper_or_material TEXT DEFAULT '',
    min_qty INTEGER DEFAULT 1,
    max_qty INTEGER DEFAULT 999999999,
    unit TEXT DEFAULT 'tờ',
    unit_cost REAL NOT NULL DEFAULT 0,
    price_type TEXT DEFAULT 'UNIT',
    notes TEXT DEFAULT '',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_sup_price_items_sup ON supplier_price_items(supplier_id);
`);

const supplierPricing = require('./supplier_pricing');
const matchSupplierImportedPrice = (supplierId, calc, input) => supplierPricing.matchSupplierImportedPrice(db, supplierId, calc, input);
const applySupplierPricingFactor = (calc, supplier, input) => supplierPricing.applySupplierPricingFactor(db, calc, supplier, input);

router.post('/suppliers', (req, res) => {
  try {
    const crypto = require('crypto');
    const {
      name, phone, address, specialties, vat_supported, bank_info, notes,
      pricing_group = 'ALL', cost_factor = 1.0, default_lead_days = 2
    } = req.body || {};
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Vui lòng nhập tên xưởng in' });
    const id = generateId('ncc');
    const safeGroup = ['ALL', 'DIGITAL', 'OFFSET', 'LARGE_FORMAT', 'DOCUMENT_SPIRAL'].includes(pricing_group) ? pricing_group : 'ALL';
    const rawFactor = Number(cost_factor);
    const safeFactor = (!Number.isNaN(rawFactor) && rawFactor > 0.2 && rawFactor <= 5) ? rawFactor : 1.0;
    const safeDays = Math.max(1, Math.min(30, parseInt(default_lead_days, 10) || 2));
    const portalToken = 'sup_' + crypto.randomBytes(12).toString('hex');

    db.prepare(`
      INSERT INTO suppliers (id, name, phone, address, specialties, vat_supported, bank_info, notes, pricing_group, cost_factor, default_lead_days, portal_token)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, String(name).trim(), phone || '', address || '', specialties || '',
      vat_supported ? 1 : 0, bank_info || '', notes || '',
      safeGroup, safeFactor, safeDays, portalToken
    );
    const created = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
    logAudit(req, {
      action: 'SUPPLIER_CREATED',
      entity_type: 'SUPPLIER',
      entity_id: id,
      summary: `Thêm xưởng mới: ${created.name} (Nhóm: ${safeGroup}, Hệ số giá: ${Math.round((safeFactor - 1) * 100)}%)`
    });
    res.json({ success: true, id, supplier: created });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/suppliers/:id', (req, res) => {
  try {
    const existing = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy xưởng in' });
    const {
      name, phone, address, specialties, vat_supported, bank_info, notes,
      pricing_group, cost_factor, default_lead_days
    } = req.body || {};
    const nextName = String(name !== undefined ? name : existing.name).trim();
    if (!nextName) return res.status(400).json({ error: 'Tên xưởng không được để trống' });
    const safeGroup = ['ALL', 'DIGITAL', 'OFFSET', 'LARGE_FORMAT', 'DOCUMENT_SPIRAL'].includes(pricing_group)
      ? pricing_group
      : (existing.pricing_group || 'ALL');
    const rawFactor = cost_factor !== undefined ? Number(cost_factor) : Number(existing.cost_factor ?? 1.0);
    const safeFactor = (!Number.isNaN(rawFactor) && rawFactor > 0.2 && rawFactor <= 5) ? rawFactor : 1.0;
    const safeDays = default_lead_days !== undefined
      ? Math.max(1, Math.min(30, parseInt(default_lead_days, 10) || 2))
      : (Number(existing.default_lead_days) || 2);

    db.prepare(`
      UPDATE suppliers
      SET name = ?, phone = ?, address = ?, specialties = ?, vat_supported = ?,
          bank_info = ?, notes = ?, pricing_group = ?, cost_factor = ?, default_lead_days = ?
      WHERE id = ?
    `).run(
      nextName,
      phone !== undefined ? phone : existing.phone,
      address !== undefined ? address : existing.address,
      specialties !== undefined ? specialties : existing.specialties,
      vat_supported !== undefined ? (vat_supported ? 1 : 0) : existing.vat_supported,
      bank_info !== undefined ? bank_info : existing.bank_info,
      notes !== undefined ? notes : existing.notes,
      safeGroup, safeFactor, safeDays, existing.id
    );
    const updated = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(existing.id);
    logAudit(req, {
      action: 'SUPPLIER_UPDATED',
      entity_type: 'SUPPLIER',
      entity_id: existing.id,
      summary: `Cập nhật xưởng: ${updated.name} (Nhóm: ${safeGroup}, Hệ số giá: ${Math.round((safeFactor - 1) * 100)}%)`
    });
    res.json({ success: true, supplier: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/suppliers/:id', (req, res) => {
  try {
    if (!req.user || req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Chỉ Giám đốc (Admin) mới có quyền xóa xưởng in.' });
    }
    const existing = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy xưởng in' });

    const jobsCount = db.prepare('SELECT COUNT(*) AS c FROM order_items WHERE supplier_id = ?').get(existing.id).c || 0;
    const force = req.query.force === '1';
    if (jobsCount > 0 && !force) {
      return res.status(409).json({
        error: `Xưởng "${existing.name}" đang gắn với ${jobsCount} lệnh in. Vui lòng xác nhận nếu bạn muốn gỡ liên kết xưởng khỏi các lệnh cũ và xóa xưởng này.`,
        has_jobs: true,
        jobs_count: jobsCount
      });
    }

    db.transaction(() => {
      if (jobsCount > 0) {
        db.prepare('UPDATE order_items SET supplier_id = NULL WHERE supplier_id = ?').run(existing.id);
      }
      db.prepare('DELETE FROM supplier_price_items WHERE supplier_id = ?').run(existing.id);
      db.prepare('DELETE FROM suppliers WHERE id = ?').run(existing.id);
    })();

    logAudit(req, {
      action: 'SUPPLIER_DELETED',
      entity_type: 'SUPPLIER',
      entity_id: existing.id,
      summary: `Admin xóa xưởng "${existing.name}"${jobsCount > 0 ? ` (đã gỡ liên kết khỏi ${jobsCount} lệnh in cũ)` : ''}`
    });

    res.json({ success: true, deleted_name: existing.name, unlinked_jobs: jobsCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// IMPORT & QUẢN LÝ BẢNG GIÁ RIÊNG TỪNG XƯỞNG (EXCEL / CSV)
// ==========================================
router.get('/suppliers/:id/prices', (req, res) => {
  if (!['ADMIN', 'COORDINATOR', 'ACCOUNTANT'].includes(req.user?.role)) {
    return res.status(403).json({ error: 'Bạn không có quyền xem bảng giá vốn của xưởng.' });
  }
  try {
    const items = db.prepare(`
      SELECT * FROM supplier_price_items
      WHERE supplier_id = ?
      ORDER BY group_code ASC, item_name ASC, min_qty ASC
    `).all(req.params.id);
    res.json(items);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/suppliers/:id/prices/template', async (req, res) => {
  if (!['ADMIN', 'COORDINATOR', 'ACCOUNTANT'].includes(req.user?.role)) {
    return res.status(403).json({ error: 'Bạn không có quyền tải mẫu bảng giá xưởng.' });
  }
  try {
    const ExcelJS = require('exceljs');
    const sup = db.prepare('SELECT name FROM suppliers WHERE id = ?').get(req.params.id);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('BangGiaXuong');
    const headers = ['Nhóm (DIGITAL/OFFSET/LARGE_FORMAT/DOCUMENT_SPIRAL/ALL)', 'Mã SP (Tùy chọn)', 'Tên sản phẩm / Hạng mục *', 'Kích thước (mm hoặc A4/m2)', 'Giấy / Vật liệu', 'SL từ', 'SL đến', 'ĐVT', 'Giá vốn (VNĐ) *', 'Kiểu tính (UNIT/LOT/M2)', 'Ghi chú'];
    const hdr = ws.addRow(headers);
    hdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    hdr.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0284C7' } }; });

    const samples = [
      ['DIGITAL', 'FLYER_A5', 'Tờ rơi A5 C150 2 mặt', '148x210', 'C150', 1, 500, 'tờ', 950, 'UNIT', 'In nhanh KTS'],
      ['OFFSET', 'FLYER_A5', 'Tờ rơi A5 C150 2 mặt (lô 1000)', '148x210', 'C150', 1000, 1000, 'tờ', 520000, 'LOT', 'Giá trọn lô Offset'],
      ['DIGITAL', 'NAMECARD', 'Namecard C300 cán mờ 2 mặt', '90x54', 'C300', 1, 50, 'hộp', 35000, 'UNIT', 'Hộp 100 cái'],
      ['DIGITAL', '', 'Tem Decal nhựa sữa bế demi 5x5cm', '50x50', 'DECAL_SUA', 100, 5000, 'con', 350, 'UNIT', 'Chống nước'],
      ['LARGE_FORMAT', 'HIFLEX', 'In Bạt Hiflex 3.2dzem', 'm2', 'HIFLEX', 1, 9999, 'm2', 28000, 'M2', 'Tính theo m²'],
      ['LARGE_FORMAT', 'PP', 'In PP trong nhà cán màng', 'm2', 'PP', 1, 9999, 'm2', 52000, 'M2', 'Tính theo m²'],
      ['DOCUMENT_SPIRAL', 'DOC_A4', 'Tài liệu A4 đóng lò xo bìa cứng', 'A4', 'F80', 1, 500, 'cuốn', 28000, 'UNIT', 'Gói chuẩn 60 trang']
    ];
    samples.forEach(r => ws.addRow(r));
    ws.columns = [
      { width: 20 }, { width: 14 }, { width: 32 }, { width: 16 }, { width: 14 },
      { width: 10 }, { width: 12 }, { width: 10 }, { width: 15 }, { width: 16 }, { width: 22 }
    ];

    const buf = await wb.xlsx.writeBuffer();
    const safeName = (sup?.name || 'Xuong').replace(/[^a-zA-Z0-9_-]/g, '_');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Mau_BangGia_${safeName}.xlsx"`);
    res.send(Buffer.from(buf));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/suppliers/:id/prices/import', async (req, res) => {
  try {
    const sup = db.prepare('SELECT id, name FROM suppliers WHERE id = ?').get(req.params.id);
    if (!sup) return res.status(404).json({ error: 'Không tìm thấy xưởng in' });

    const { file_base64, filename = '', url = '', use_ai = false, preview_only = false, items: rawItems, replace_all = false } = req.body || {};
    let parsedRows = [];
    let method = 'DIRECT';
    let warnings = [];

    if (Array.isArray(rawItems)) {
      parsedRows = rawItems;
    } else {
      const { smartParsePriceSource } = require('./supplier_price_importer');
      const parsed = await smartParsePriceSource({
        file_base64,
        filename,
        url,
        use_ai: !!use_ai,
        supplierName: sup.name
      });
      parsedRows = parsed.items || [];
      method = parsed.method || 'STRUCTURED';
      warnings = parsed.warnings || [];
    }

    const validRows = parsedRows.filter(r => String(r.item_name || '').trim() && Number(r.unit_cost) > 0);
    if (!validRows.length) {
      return res.status(400).json({
        error: 'Không tìm thấy dòng bảng giá hợp lệ nào. Hãy thử bật "✨ AI đọc thông minh" nếu file/link có bố cục tự do.'
      });
    }

    if (preview_only) {
      return res.json({
        success: true,
        preview: true,
        supplier_name: sup.name,
        method,
        warnings,
        count: validRows.length,
        items: validRows
      });
    }

    const validGroups = new Set(['ALL', 'DIGITAL', 'OFFSET', 'LARGE_FORMAT', 'DOCUMENT_SPIRAL']);
    const validTypes = new Set(['UNIT', 'LOT', 'M2']);

    db.transaction(() => {
      if (replace_all) {
        db.prepare('DELETE FROM supplier_price_items WHERE supplier_id = ?').run(sup.id);
      }
      const ins = db.prepare(`
        INSERT INTO supplier_price_items (
          id, supplier_id, group_code, item_key, item_name, size_mm, paper_or_material,
          min_qty, max_qty, unit, unit_cost, price_type, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      validRows.forEach((r, i) => {
        const g = validGroups.has(String(r.group_code || '').toUpperCase()) ? String(r.group_code).toUpperCase() : 'ALL';
        const pt = validTypes.has(String(r.price_type || '').toUpperCase()) ? String(r.price_type).toUpperCase() : 'UNIT';
        ins.run(
          `spi_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
          sup.id, g, String(r.item_key || '').trim().toUpperCase(),
          String(r.item_name).trim(), String(r.size_mm || '').trim(),
          String(r.paper_or_material || '').trim().toUpperCase(),
          Math.max(1, Math.round(Number(r.min_qty) || 1)),
          Math.max(1, Math.round(Number(r.max_qty) || 999999999)),
          String(r.unit || 'tờ').trim() || 'tờ',
          Math.round(Number(r.unit_cost)),
          pt, String(r.notes || '').trim()
        );
      });
    })();

    logAudit(req, {
      action: 'SUPPLIER_PRICES_IMPORTED',
      entity_type: 'SUPPLIER',
      entity_id: sup.id,
      summary: `Import ${validRows.length} dòng bảng giá cho xưởng "${sup.name}" (${url ? 'từ Link' : filename || 'Excel'} • ${method})${replace_all ? ' [thay thế]' : ''}`
    });

    res.json({
      success: true,
      supplier_name: sup.name,
      method,
      warnings,
      imported_count: validRows.length,
      skipped_count: Math.max(0, parsedRows.length - validRows.length)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/suppliers/:id/prices/:itemId', (req, res) => {
  try {
    const { unit_cost, min_qty, max_qty } = req.body || {};
    const cost = Math.round(Number(unit_cost) || 0);
    if (cost <= 0) return res.status(400).json({ error: 'Giá vốn phải lớn hơn 0' });
    const r = db.prepare(`
      UPDATE supplier_price_items
      SET unit_cost = ?,
          min_qty = COALESCE(?, min_qty),
          max_qty = COALESCE(?, max_qty),
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND supplier_id = ?
    `).run(
      cost,
      min_qty !== undefined ? Math.max(1, Math.round(Number(min_qty) || 1)) : null,
      max_qty !== undefined ? Math.max(1, Math.round(Number(max_qty) || 999999999)) : null,
      req.params.itemId,
      req.params.id
    );
    if (r.changes === 0) return res.status(404).json({ error: 'Không tìm thấy dòng giá' });
    res.json({ success: true, unit_cost: cost });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/suppliers/:id/prices/:itemId', (req, res) => {
  try {
    db.prepare('DELETE FROM supplier_price_items WHERE id = ? AND supplier_id = ?').run(req.params.itemId, req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/suppliers/:id/prices', (req, res) => {
  try {
    const r = db.prepare('DELETE FROM supplier_price_items WHERE supplier_id = ?').run(req.params.id);
    res.json({ success: true, deleted: r.changes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 4. BÁO GIÁ & ĐƠN HÀNG (ORDERS & QUOTES)
// ==========================================
router.get('/orders', (req, res) => {
  try {
    const { status, type, customer_id, q, alert_filter } = req.query;
    let query = `
      SELECT o.*, c.name as customer_name, c.code as customer_code, c.phone as customer_phone,
        c.default_show_cod, c.bank_account_id,
        ct.name as contact_name, ct.phone as contact_phone
      FROM orders o
      JOIN customers c ON o.customer_id = c.id
      LEFT JOIN customer_contacts ct ON o.contact_id = ct.id
      WHERE 1=1
    `;
    const params = [];
    if (isSalesUser(req)) {
      query += ` AND o.created_by_user_id = ?`;
      params.push(req.user.id);
    }

    if (alert_filter === 'UNDELIVERED') {
      // Đơn chưa giao: đã xong ở xưởng hoặc đang đi giao, chưa đến tay khách hoàn thành
      query += ` AND o.type = 'ORDER' AND o.status IN ('PRODUCED', 'DELIVERING')`;
    } else if (alert_filter === 'UNPAID') {
      // Đơn còn nợ: chưa thanh toán đủ và còn số tiền nợ > 0
      query += ` AND o.type = 'ORDER' AND COALESCE(o.status, '') != 'CANCELLED' AND o.payment_status != 'PAID' AND o.remaining_amount > 0`;
    } else if (alert_filter === 'UNCOMPLETED') {
      // Đơn chưa hoàn tất: các đơn đang xử lý chưa sang COMPLETED hoặc CANCELLED
      query += ` AND o.type = 'ORDER' AND o.status NOT IN ('COMPLETED', 'CANCELLED')`;
    }

    if (type) {
      query += ` AND o.type = ?`;
      params.push(type);
    }
    if (status && status !== 'ALL') {
      query += ` AND o.status = ?`;
      params.push(status);
    }
    if (customer_id) {
      query += ` AND o.customer_id = ?`;
      params.push(customer_id);
    }

    query += ` ORDER BY o.created_at DESC`;

    const orders = db.prepare(query).all(...params);

    // Lấy items cho từng order (chia lô 400 ID để không bao giờ vượt giới hạn biến của SQLite khi >999 đơn)
    const orderIds = orders.map(o => o.id);
    let itemsByOrder = {};
    if (orderIds.length > 0) {
      const CHUNK = 400;
      for (let i = 0; i < orderIds.length; i += CHUNK) {
        const chunkIds = orderIds.slice(i, i + CHUNK);
        const placeholders = chunkIds.map(() => '?').join(',');
        const items = db.prepare(`
          SELECT oi.*, s.name as supplier_name 
          FROM order_items oi
          LEFT JOIN suppliers s ON oi.supplier_id = s.id
          WHERE oi.order_id IN (${placeholders})
        `).all(...chunkIds);

        items.forEach(it => {
          if (!itemsByOrder[it.order_id]) itemsByOrder[it.order_id] = [];
          itemsByOrder[it.order_id].push(it);
        });
      }
    }

    const bankAccountsCtx = resolveBankAccountsMapForCustomers(orders.map(o => o.bank_account_id));

    let result = orders.map(o => ({
      ...o,
      resolved_bank_account: bankAccountsCtx.getResolved(o.bank_account_id),
      items: itemsByOrder[o.id] || []
    }));

    // Tìm kiếm thông minh không phân biệt hoa/thường, có/không dấu tiếng Việt, bỏ dấu "_" mã đơn, tìm cả SĐT, tên món hàng, số HĐ VAT, người giới thiệu
    if (q && String(q).trim()) {
      const norm = s => String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi, 'd')
        .toLowerCase()
        .trim();
      const tokens = norm(q).split(/\s+/).filter(Boolean);
      result = result.filter(o => {
        const codeCompact = String(o.code || '').replace(/_/g, '');
        const itemsText = (o.items || []).map(it => `${it.item_name || ''} ${it.specs || ''} ${it.supplier_name || ''}`).join(' ');
        const haystack = norm([
          o.code, codeCompact, o.customer_name, o.customer_code, o.customer_phone,
          o.contact_name, o.contact_phone,
          o.notes, o.recipient_name, o.recipient_phone, o.referrer_name, o.referrer_phone,
          o.vat_invoice_no, itemsText
        ].join(' '));
        return tokens.every(t => haystack.includes(t) || haystack.includes(t.replace(/_/g, '')));
      });
    }

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/orders/:id', (req, res) => {
  try {
    const order = db.prepare(`
      SELECT o.*, c.name as customer_name, c.code as customer_code, c.phone as customer_phone,
        c.email as customer_email, c.address as customer_full_address,
        c.tax_company, c.tax_code, c.tax_email, c.default_show_cod, c.bank_account_id,
        ct.name as contact_name, ct.phone as contact_phone
      FROM orders o
      JOIN customers c ON o.customer_id = c.id
      LEFT JOIN customer_contacts ct ON o.contact_id = ct.id
      WHERE o.id = ?
    `).get(req.params.id);

    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });

    const resolvedBankAccount = resolveCustomerBankAccount({
      id: order.customer_id,
      bank_account_id: order.bank_account_id
    });

    const items = db.prepare(`
      SELECT oi.*, s.name as supplier_name, s.phone as supplier_phone
      FROM order_items oi
      LEFT JOIN suppliers s ON oi.supplier_id = s.id
      WHERE oi.order_id = ?
    `).all(order.id);

    const transactions = db.prepare(`
      SELECT * FROM transactions WHERE order_id = ? ORDER BY created_at DESC
    `).all(order.id);

    res.json({
      ...order,
      resolved_bank_account: resolvedBankAccount,
      items,
      transactions
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/orders', (req, res) => {
  try {
    const {
      type = 'ORDER',
      customer_id,
      contact_id,
      delivery_deadline,
      delivery_time_text,
      shipping_address,
      shipping_fee = 0,
      shipping_payer = 'CUSTOMER',
      shipping_method = '',
      tracking_code = '',
      recipient_name = '',
      recipient_phone = '',
      delivery_notes = '',
      vat_rate,
      vat_policy_id,
      vat_effective_at,
      discount_amount = 0,
      deposit_amount = 0,
      show_cod_on_delivery,
      partner_id,
      referrer_name,
      referrer_phone,
      commission_pct,
      commission_amount,
      notes = '',
      items = []
    } = req.body;

    if (isSalesUser(req)) {
      const cust = db.prepare('SELECT created_by_user_id FROM customers WHERE id = ?').get(customer_id);
      if (!cust || cust.created_by_user_id !== req.user.id) {
        return res.status(403).json({ error: 'Bạn chỉ được lên đơn cho khách hàng do mình tạo' });
      }
    }

    const id = generateId('dh');
    const code = generateOrderCode(type);

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Đơn hàng phải có ít nhất 1 dòng sản phẩm' });
    }
    for (const it of items) {
      const q = Number(it.quantity);
      const uCost = Number(it.unit_cost || 0);
      const uPrice = Number(it.unit_price || 0);
      if (!Number.isFinite(q) || q <= 0 || uCost < 0 || uPrice < 0) {
        return res.status(400).json({ error: 'Số lượng phải > 0 và đơn giá / giá vốn không được âm' });
      }
    }
    if (Number(discount_amount) < 0 || Number(deposit_amount) < 0 || Number(shipping_fee) < 0) {
      return res.status(400).json({ error: 'Chiết khấu, tiền cọc và phí ship không được âm' });
    }

    const cleanedVatPolicyId = (vat_policy_id !== undefined && vat_policy_id !== null && String(vat_policy_id).trim() !== '')
      ? String(vat_policy_id).trim()
      : null;
    const hasExplicitVatEffectiveAt = vat_effective_at !== undefined && vat_effective_at !== null && String(vat_effective_at).trim() !== '';
    if (hasExplicitVatEffectiveAt) {
      const tsCheck = parseEffectiveTimestamp(vat_effective_at, { required: true });
      if (!tsCheck.valid) {
        return res.status(400).json({ error: tsCheck.error });
      }
    }
    const vatResolution = resolveDefaultVatRate({
      policyId: cleanedVatPolicyId,
      customerOrId: customer_id,
      effectiveAt: hasExplicitVatEffectiveAt ? vat_effective_at : undefined,
      strictPolicy: true
    });
    const isVatRateOmitted = vat_rate === undefined || vat_rate === null || (typeof vat_rate === 'string' && vat_rate.trim() === '');
    const parsedVatRate = isVatRateOmitted
      ? vatResolution.vat_rate
      : parseStrictVatRate(vat_rate);
    const finalVatPolicyId = cleanedVatPolicyId || vatResolution.policy_id || null;
    const finalVatEffectiveAt = vatResolution.effective_at;

    let total_selling = 0;
    let total_cost = 0;

    items.forEach(it => {
      const lineCost = Math.round((parseFloat(it.unit_cost) || 0) * (parseInt(it.quantity) || 1));
      const linePrice = Math.round((parseFloat(it.unit_price) || 0) * (parseInt(it.quantity) || 1));
      total_cost += lineCost;
      total_selling += linePrice;
    });

    const parsedDiscount = Math.max(0, Math.round(parseFloat(discount_amount) || 0));
    const finalSellingAfterDiscount = Math.max(0, total_selling - parsedDiscount);
    const vat_amount = Math.round((finalSellingAfterDiscount * parsedVatRate) / 100);
    const parsedShippingFee = Math.max(0, Math.round(parseFloat(shipping_fee) || 0));
    const payer = ['CUSTOMER', 'ADVANCE_COLLECT', 'SHOP'].includes(shipping_payer) ? shipping_payer : 'CUSTOMER';
    // Phí ship cộng vào tổng tiền đơn hàng khi:
    // 1. CUSTOMER: Khách thanh toán kèm vào đơn hàng
    // 2. ADVANCE_COLLECT: Mình ứng trước trả shipper, gom thu khách cuối tháng & xuất hóa đơn chung
    const shippingFeeToAdd = (payer === 'CUSTOMER' || payer === 'ADVANCE_COLLECT') ? parsedShippingFee : 0;
    const grand_total = Math.round(finalSellingAfterDiscount + vat_amount + shippingFeeToAdd);

    // Nếu SHOP trả phí ship (Freeship), đây là chi phí công ty tự chịu
    const shopShippingCost = (payer === 'SHOP') ? parsedShippingFee : 0;
    const gross_profit = Math.round(finalSellingAfterDiscount - total_cost - shopShippingCost);
    const parsedDeposit = Math.max(0, Math.round(parseFloat(deposit_amount) || 0));
    const remaining_amount = Math.max(0, grand_total - parsedDeposit);

    let payment_status = 'UNPAID';
    if (parsedDeposit >= grand_total && grand_total > 0) {
      payment_status = 'PAID';
    } else if (parsedDeposit > 0) {
      payment_status = 'PARTIAL';
    }

    // Trạng thái ban đầu:
    // Nếu là BÁO GIÁ -> QUOTE_SENT (Chờ khách duyệt)
    // Nếu là ĐƠN HÀNG -> ORDER_CONFIRMED (Đã chốt in, bất kể có cọc ngay hay nợ công nợ B2B)
    const initialStatus = type === 'QUOTE' ? 'QUOTE_SENT' : 'ORDER_CONFIRMED';

    // Xác định mặc định hiển thị COD: ưu tiên body truyền lên, nếu không lấy theo default_show_cod của KH (mặc định 1)
    let showCod = 1;
    if (show_cod_on_delivery !== undefined && show_cod_on_delivery !== null) {
      showCod = (show_cod_on_delivery === 0 || show_cod_on_delivery === '0' || show_cod_on_delivery === false) ? 0 : 1;
    } else {
      const custPref = db.prepare('SELECT default_show_cod FROM customers WHERE id = ?').get(customer_id);
      if (custPref && custPref.default_show_cod !== null && custPref.default_show_cod !== undefined) {
        showCod = custPref.default_show_cod ? 1 : 0;
      }
    }

    // Hoa hồng người giới thiệu (tự kế thừa từ khách hàng chỉ khi referrer_name === undefined; tính trên doanh thu trước VAT)
    const custRef = db.prepare('SELECT default_show_cod, referrer_name, referrer_phone, default_commission_pct FROM customers WHERE id = ?').get(customer_id) || {};
    const inheritCustRef = referrer_name === undefined;
    const finalRefName = String(inheritCustRef ? (custRef.referrer_name || '') : (referrer_name || '')).trim();
    const finalRefPhone = String(referrer_phone !== undefined ? (referrer_phone || '') : (inheritCustRef ? (custRef.referrer_phone || '') : '')).trim();
    const finalCommPct = Math.min(50, Math.max(0, parseFloat(commission_pct !== undefined ? commission_pct : (inheritCustRef ? (custRef.default_commission_pct || 0) : 0)) || 0));
    const parsedCommAmt = (commission_amount !== undefined && commission_amount !== null && String(commission_amount).trim() !== '')
      ? Math.max(0, Math.round(Number(commission_amount) || 0))
      : (finalCommPct > 0 ? Math.round(finalSellingAfterDiscount * finalCommPct / 100) : 0);

    const partnersExists = hasPartnersTable();
    const ordersHasPartnerId = hasOrdersPartnerIdColumn();
    const rawPartnerId = (partner_id !== undefined && partner_id !== null) ? String(partner_id).trim() : '';
    let finalPartnerId = null;
    if (rawPartnerId) {
      if (!partnersExists) {
        return res.status(400).json({ error: 'Đối tác giới thiệu không tồn tại hoặc đã ngừng hoạt động' });
      }
      const pt = db.prepare('SELECT id, status FROM partners WHERE id = ?').get(rawPartnerId);
      if (!pt || pt.status !== 'ACTIVE') {
        return res.status(400).json({ error: 'Đối tác giới thiệu không hợp lệ hoặc đã tạm khóa' });
      }
      finalPartnerId = pt.id;
    } else if (finalRefPhone) {
      const matchedPt = findActivePartnerByPhone(finalRefPhone);
      if (matchedPt) finalPartnerId = matchedPt.id;
    }

    const insertOrderCols = [
      'id', 'code', 'type', 'customer_id', 'contact_id', 'status', 'delivery_deadline', 'delivery_time_text', 'shipping_address',
      'shipping_fee', 'shipping_payer', 'shipping_method', 'tracking_code', 'recipient_name', 'recipient_phone', 'delivery_notes',
      'vat_rate', 'vat_amount', 'vat_policy_id', 'vat_effective_at', 'discount_amount', 'total_selling', 'total_cost', 'gross_profit',
      'deposit_amount', 'remaining_amount', 'payment_status', 'notes', 'created_by', 'created_by_user_id', 'show_cod_on_delivery',
      ...(ordersHasPartnerId ? ['partner_id'] : []),
      'referrer_name', 'referrer_phone', 'commission_pct', 'commission_amount', 'commission_status'
    ];
    const insertOrderPlaceholders = insertOrderCols.slice(0, -1).map(() => '?').join(', ') + ", 'UNPAID'";
    const insertOrder = db.prepare(`
      INSERT INTO orders (${insertOrderCols.join(', ')})
      VALUES (${insertOrderPlaceholders})
    `);

    db.transaction(() => {
      insertOrder.run(
        id, code, type, customer_id, contact_id || null, initialStatus, delivery_deadline || null, String(delivery_time_text || '').trim() || null, shipping_address || '',
        parsedShippingFee, payer, shipping_method || '', tracking_code || '', recipient_name || '', recipient_phone || '', delivery_notes || '',
        parsedVatRate, vat_amount, finalVatPolicyId, finalVatEffectiveAt, parsedDiscount, grand_total, total_cost, gross_profit,
        parsedDeposit, remaining_amount, payment_status, notes, req.user?.full_name || 'Dương Trần', req.user?.id || null, showCod,
        ...(ordersHasPartnerId ? [finalPartnerId] : []),
        finalRefName, finalRefPhone, finalCommPct, parsedCommAmt
      );

      // Lưu các line items
      const insertItem = db.prepare(`
        INSERT INTO order_items (
          id, order_id, item_name, size, quantity, unit, paper_gsm, specs, imposition_info,
          supplier_id, file_url, delivery_time, unit_cost, total_cost, unit_price, total_price, profit, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      items.forEach(it => {
        const q = parseInt(it.quantity) || 1;
        const uCost = Math.round(parseFloat(it.unit_cost) || 0);
        const uPrice = Math.round(parseFloat(it.unit_price) || 0);
        const tCost = uCost * q;
        const tPrice = uPrice * q;
        const profit = tPrice - tCost;

        insertItem.run(
          generateId('item'), id, it.item_name || 'Ấn phẩm in', it.size || '', q, it.unit || 'bộ',
          it.paper_gsm || '', it.specs || '', it.imposition_info || '',
          it.supplier_id || null, it.file_url || '', String(it.delivery_time || '').trim() || null,
          uCost, tCost, uPrice, tPrice, profit, 'PENDING'
        );
      });

      // Nếu có cọc trước thì tạo giao dịch
      if (parsedDeposit > 0) {
        db.prepare(`
          INSERT INTO transactions (id, order_id, type, category, amount, payment_method, ref_code, notes)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          generateId('tx'), id, 'INCOME_DEPOSIT', 'BAN_HANG', parsedDeposit, 'BANK_TRANSFER', 'COC_KHI_TAO_DON', 'Tiền cọc khi khởi tạo đơn hàng'
        );
      }
    })();

    res.json({ success: true, id, code });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Cập nhật toàn bộ nội dung đơn hàng (chỉ cho phép khi chưa COMPLETED / CANCELLED)
router.put('/orders/:id', (req, res) => {
  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });

    if (['COMPLETED', 'CANCELLED'].includes(order.status)) {
      return res.status(400).json({ error: 'Không thể sửa đơn hàng đã hoàn thành hoặc đã hủy' });
    }

    const {
      customer_id,
      contact_id,
      delivery_deadline,
      delivery_time_text,
      shipping_address,
      shipping_fee = 0,
      shipping_payer = 'CUSTOMER',
      shipping_method = '',
      tracking_code = '',
      recipient_name = '',
      recipient_phone = '',
      delivery_notes = '',
      show_cod_on_delivery,
      vat_rate,
      vat_policy_id,
      vat_effective_at,
      discount_amount = 0,
      partner_id,
      referrer_name,
      referrer_phone,
      commission_pct,
      commission_amount,
      notes = '',
      items = []
    } = req.body;

    if (isSalesUser(req)) {
      if (order.created_by_user_id && order.created_by_user_id !== req.user.id) {
        return res.status(403).json({ error: 'Bạn chỉ được sửa đơn hàng do mình tạo' });
      }
      if (customer_id && customer_id !== order.customer_id) {
        const cust = db.prepare('SELECT created_by_user_id FROM customers WHERE id = ?').get(customer_id);
        if (!cust || cust.created_by_user_id !== req.user.id) {
          return res.status(403).json({ error: 'Bạn không có quyền chuyển đơn sang khách hàng này' });
        }
      }
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'Đơn hàng phải có ít nhất 1 dòng sản phẩm' });
    }
    for (const it of items) {
      const q = Number(it.quantity);
      if (!Number.isFinite(q) || q <= 0 || Number(it.unit_cost || 0) < 0 || Number(it.unit_price || 0) < 0) {
        return res.status(400).json({ error: 'Số lượng phải > 0 và đơn giá / giá vốn không được âm' });
      }
    }
    if (Number(discount_amount) < 0 || Number(shipping_fee) < 0) {
      return res.status(400).json({ error: 'Chiết khấu và phí ship không được âm' });
    }

    const parsedVatRate = (vat_rate === undefined)
      ? Math.max(0, Number(order.vat_rate) || 0)
      : parseStrictVatRate(vat_rate);

    let nextVatPolicyId = order.vat_policy_id || null;
    if (vat_policy_id !== undefined) {
      const cleanedPolicyId = (vat_policy_id === null || String(vat_policy_id).trim() === '')
        ? null
        : String(vat_policy_id).trim();
      if (cleanedPolicyId) {
        ensureVatPoliciesSeeded();
        const vpRow = db.prepare('SELECT id, is_active FROM vat_policies WHERE id = ?').get(cleanedPolicyId);
        if (!vpRow) {
          return res.status(400).json({ error: 'Chính sách VAT đã chọn không tồn tại' });
        }
        if (cleanedPolicyId !== (order.vat_policy_id || null) && Number(vpRow.is_active) !== 1) {
          return res.status(400).json({ error: 'Không thể chọn chính sách VAT đang ngừng áp dụng' });
        }
      }
      nextVatPolicyId = cleanedPolicyId;
    }

    let nextVatEffectiveAt = order.vat_effective_at || null;
    if (vat_effective_at !== undefined) {
      if (vat_effective_at === null || (typeof vat_effective_at === 'string' && vat_effective_at.trim() === '')) {
        nextVatEffectiveAt = null;
      } else {
        const tsCheck = parseEffectiveTimestamp(vat_effective_at, { required: true });
        if (!tsCheck.valid) {
          return res.status(400).json({ error: tsCheck.error });
        }
        nextVatEffectiveAt = tsCheck.iso;
      }
    }

    let total_selling = 0;
    let total_cost = 0;

    items.forEach(it => {
      const lineCost = Math.round((parseFloat(it.unit_cost) || 0) * (parseInt(it.quantity) || 1));
      const linePrice = Math.round((parseFloat(it.unit_price) || 0) * (parseInt(it.quantity) || 1));
      total_cost += lineCost;
      total_selling += linePrice;
    });

    const parsedDiscount = Math.max(0, Math.round(parseFloat(discount_amount) || 0));
    const finalSellingAfterDiscount = Math.max(0, total_selling - parsedDiscount);
    const vat_amount = Math.round((finalSellingAfterDiscount * parsedVatRate) / 100);
    const parsedShippingFee = Math.max(0, Math.round(parseFloat(shipping_fee) || 0));
    const payer = ['CUSTOMER', 'ADVANCE_COLLECT', 'SHOP'].includes(shipping_payer) ? shipping_payer : 'CUSTOMER';
    const shippingFeeToAdd = (payer === 'CUSTOMER' || payer === 'ADVANCE_COLLECT') ? parsedShippingFee : 0;
    const grand_total = Math.round(finalSellingAfterDiscount + vat_amount + shippingFeeToAdd);

    const shopShippingCost = (payer === 'SHOP') ? parsedShippingFee : 0;
    const gross_profit = Math.round(finalSellingAfterDiscount - total_cost - shopShippingCost);

    // Tính lại số tiền còn nợ dựa trên deposit_amount hiện tại trong DB
    const totalPaid = Math.round(db.prepare(`
      SELECT COALESCE(SUM(amount), 0) as paid FROM transactions WHERE order_id = ? AND type LIKE 'INCOME%'
    `).get(req.params.id)?.paid || 0);
    const remaining_amount = Math.max(0, grand_total - totalPaid);

    let payment_status = 'UNPAID';
    if (totalPaid >= grand_total && grand_total > 0) payment_status = 'PAID';
    else if (totalPaid > 0) payment_status = 'PARTIAL';

    const showCodVal = (show_cod_on_delivery !== undefined && show_cod_on_delivery !== null)
      ? ((show_cod_on_delivery === 0 || show_cod_on_delivery === '0' || show_cod_on_delivery === false) ? 0 : 1)
      : (order.show_cod_on_delivery !== undefined ? order.show_cod_on_delivery : 1);

    const nextRefName = referrer_name !== undefined ? String(referrer_name || '').trim() : (order.referrer_name || '');
    const nextRefPhone = referrer_phone !== undefined ? String(referrer_phone || '').trim() : (order.referrer_phone || '');
    const nextCommPct = commission_pct !== undefined
      ? Math.min(50, Math.max(0, parseFloat(commission_pct) || 0))
      : (Number(order.commission_pct) || 0);
    let nextCommAmt;
    if (commission_amount !== undefined && commission_amount !== null && String(commission_amount).trim() !== '') {
      nextCommAmt = Math.max(0, Math.round(Number(commission_amount) || 0));
    } else if (nextCommPct > 0) {
      nextCommAmt = Math.round(finalSellingAfterDiscount * nextCommPct / 100);
    } else if (commission_amount === undefined && commission_pct === undefined) {
      nextCommAmt = Math.max(0, Math.round(Number(order.commission_amount) || 0));
    } else {
      nextCommAmt = 0;
    }

    const partnersExists = hasPartnersTable();
    const ordersHasPartnerId = hasOrdersPartnerIdColumn();
    const currentOrderPartnerId = ordersHasPartnerId ? (order.partner_id || null) : null;
    let nextPartnerId = currentOrderPartnerId;

    if (partner_id !== undefined) {
      const reqPartnerId = partner_id === null ? '' : String(partner_id).trim();
      if (!reqPartnerId) {
        if (nextRefPhone) {
          const matchedPt = findActivePartnerByPhone(nextRefPhone);
          nextPartnerId = matchedPt ? matchedPt.id : null;
        } else {
          nextPartnerId = null;
        }
      } else {
        if (!partnersExists) {
          return res.status(400).json({ error: 'Đối tác giới thiệu không tồn tại' });
        }
        const pt = db.prepare('SELECT id, status FROM partners WHERE id = ?').get(reqPartnerId);
        if (!pt) {
          return res.status(400).json({ error: 'Đối tác giới thiệu không tồn tại' });
        }
        if (reqPartnerId !== currentOrderPartnerId && pt.status !== 'ACTIVE') {
          return res.status(400).json({ error: 'Đối tác giới thiệu không hợp lệ hoặc đã tạm khóa' });
        }
        nextPartnerId = pt.id;
      }
    } else if (!nextRefName && !nextRefPhone) {
      nextPartnerId = null;
    } else if (!currentOrderPartnerId && referrer_phone !== undefined && nextRefPhone) {
      const matchedPt = findActivePartnerByPhone(nextRefPhone);
      if (matchedPt) nextPartnerId = matchedPt.id;
    }

    db.transaction(() => {
      // Update bảng orders
      db.prepare(`
        UPDATE orders SET
          customer_id = ?, contact_id = ?, delivery_deadline = ?, delivery_time_text = ?, shipping_address = ?,
          shipping_fee = ?, shipping_payer = ?, shipping_method = ?, tracking_code = ?, recipient_name = ?, recipient_phone = ?, delivery_notes = ?,
          vat_rate = ?, vat_amount = ?, vat_policy_id = ?, vat_effective_at = ?, discount_amount = ?, total_selling = ?, total_cost = ?,
          gross_profit = ?, remaining_amount = ?, payment_status = ?, notes = ?, show_cod_on_delivery = ?,
          ${ordersHasPartnerId ? 'partner_id = ?,' : ''}
          referrer_name = ?, referrer_phone = ?, commission_pct = ?, commission_amount = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        customer_id, contact_id || null, delivery_deadline || null, String(delivery_time_text || '').trim() || null, shipping_address || '',
        parsedShippingFee, payer, shipping_method || '', tracking_code || '', recipient_name || '', recipient_phone || '', delivery_notes || '',
        parsedVatRate, vat_amount, nextVatPolicyId, nextVatEffectiveAt, parsedDiscount, grand_total, total_cost,
        gross_profit, remaining_amount, payment_status, notes, showCodVal,
        ...(ordersHasPartnerId ? [nextPartnerId] : []),
        nextRefName, nextRefPhone, nextCommPct, nextCommAmt,
        req.params.id
      );

      // Lưu lại trạng thái của các items cũ để bảo toàn nếu item đó đã gửi xưởng hoặc đã xong
      const oldItems = db.prepare('SELECT id, item_name, supplier_id, status FROM order_items WHERE order_id = ?').all(req.params.id);
      const oldStatusMap = new Map();
      oldItems.forEach(it => {
        if (it.id) oldStatusMap.set(it.id, it.status);
        const key = `${it.item_name}__${it.supplier_id || ''}`;
        if (!oldStatusMap.has(key)) oldStatusMap.set(key, it.status);
      });

      const isCompletedOrDelivered = ['COMPLETED', 'DELIVERED', 'PRODUCED'].includes(order.status);

      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(req.params.id);

      const insertItem = db.prepare(`
        INSERT INTO order_items (
          id, order_id, item_name, size, quantity, unit, paper_gsm, specs, imposition_info,
          supplier_id, file_url, delivery_time, unit_cost, total_cost, unit_price, total_price, profit, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      items.forEach(it => {
        const q = parseInt(it.quantity) || 1;
        const uCost = Math.round(parseFloat(it.unit_cost) || 0);
        const uPrice = Math.round(parseFloat(it.unit_price) || 0);
        const tCost = uCost * q;
        const tPrice = uPrice * q;
        const profit = tPrice - tCost;

        let itemStatus = it.status;
        if (!itemStatus || !['PENDING', 'PRINTING', 'DONE'].includes(itemStatus)) {
          if (isCompletedOrDelivered) {
            itemStatus = 'DONE';
          } else {
            const matchedOldStatus = (it.id && oldStatusMap.get(it.id)) || oldStatusMap.get(`${it.item_name || ''}__${it.supplier_id || ''}`);
            itemStatus = matchedOldStatus || 'PENDING';
          }
        }

        insertItem.run(
          generateId('item'), req.params.id, it.item_name || 'Ấn phẩm in', it.size || '', q, it.unit || 'bộ',
          it.paper_gsm || '', it.specs || '', it.imposition_info || '',
          it.supplier_id || null, it.file_url || '', String(it.delivery_time || '').trim() || null,
          uCost, tCost, uPrice, tPrice, profit, itemStatus
        );
      });
    })();

    res.json({ success: true, id: req.params.id, code: order.code });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// Cập nhật trạng thái đơn hàng (1-click transition)
router.patch('/orders/:id/status', (req, res) => {
  try {
    const { status } = req.body;
    const prev = db.prepare('SELECT code, status, total_selling FROM orders WHERE id = ?').get(req.params.id);
    db.prepare('UPDATE orders SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(status, req.params.id);

    // Nếu đơn hàng chuyển sang Đã có hàng / Đang giao hoặc Hoàn thành, tự động cập nhật các lệnh xưởng chưa xong thành 'DONE'
    if (['PRODUCED', 'DELIVERING', 'COMPLETED'].includes(status)) {
      db.prepare("UPDATE order_items SET status = 'DONE' WHERE order_id = ? AND status != 'DONE'").run(req.params.id);
    }
    // Nếu đơn hàng bị HỦY, có thể hủy các lệnh PENDING
    else if (status === 'CANCELLED') {
      db.prepare("UPDATE order_items SET status = 'CANCELLED' WHERE order_id = ? AND status = 'PENDING'").run(req.params.id);
    }

    if (prev && prev.status !== status) {
      logAudit(req, {
        action: status === 'CANCELLED' ? 'ORDER_CANCELLED' : 'ORDER_STATUS_CHANGED',
        entity_type: 'ORDER',
        entity_id: req.params.id,
        entity_code: prev.code || '',
        summary: status === 'CANCELLED'
          ? `Hủy đơn ${prev.code} (${Math.round(prev.total_selling || 0).toLocaleString('vi-VN')} đ)`
          : `Đổi trạng thái đơn ${prev.code}: ${prev.status} → ${status}`,
        old_value: prev.status,
        new_value: status
      });
    }

    res.json({ success: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cập nhật nhanh trạng thái ẩn/hiện COD của đơn hàng
router.patch('/orders/:id/toggle-cod', (req, res) => {
  try {
    const { show_cod } = req.body;
    const order = db.prepare('SELECT id, customer_id, show_cod_on_delivery FROM orders WHERE id = ?').get(req.params.id);
    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });

    let newShowCod;
    if (show_cod !== undefined && show_cod !== null) {
      newShowCod = (show_cod === 1 || show_cod === true || show_cod === '1') ? 1 : 0;
    } else {
      // Đảo ngược
      newShowCod = (order.show_cod_on_delivery === 0 || order.show_cod_on_delivery === false) ? 1 : 0;
    }

    db.prepare('UPDATE orders SET show_cod_on_delivery = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(newShowCod, req.params.id);

    res.json({ success: true, show_cod_on_delivery: newShowCod });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cập nhật thông tin giao vận (đơn vị ship, mã vận đơn, phí ship, ghi chú)
router.patch('/orders/:id/delivery', (req, res) => {
  try {
    const {
      status,
      shipping_fee,
      shipping_payer,
      shipping_method,
      tracking_code,
      recipient_name,
      recipient_phone,
      shipping_address,
      delivery_notes,
      show_cod_on_delivery
    } = req.body;

    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });

    // Tính lại grand_total và remaining_amount theo payer (CUSTOMER, ADVANCE_COLLECT hay SHOP)
    const oldPayer = order.shipping_payer || 'CUSTOMER';
    const newPayer = shipping_payer !== undefined 
      ? (['CUSTOMER', 'ADVANCE_COLLECT', 'SHOP'].includes(shipping_payer) ? shipping_payer : 'CUSTOMER') 
      : oldPayer;

    const oldFee = order.shipping_fee || 0;
    const parsedFee = (shipping_fee !== undefined && shipping_fee !== null) ? Math.max(0, parseFloat(shipping_fee) || 0) : oldFee;

    // Chi phí ship cộng vào giá bán trước đó
    const oldFeeInSelling = (oldPayer === 'CUSTOMER' || oldPayer === 'ADVANCE_COLLECT') ? oldFee : 0;
    const newFeeInSelling = (newPayer === 'CUSTOMER' || newPayer === 'ADVANCE_COLLECT') ? parsedFee : 0;
    const feeDiff = newFeeInSelling - oldFeeInSelling;

    const newGrandTotal = Math.max(0, order.total_selling + feeDiff);

    // Tính lại remaining_amount
    const totalPaid = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) as paid FROM transactions WHERE order_id = ? AND type LIKE 'INCOME%'
    `).get(req.params.id)?.paid || 0;
    const newRemaining = Math.max(0, newGrandTotal - totalPaid);

    // Tính lại gross_profit nếu shop chịu phí ship
    const oldShopShip = (oldPayer === 'SHOP') ? oldFee : 0;
    const newShopShip = (newPayer === 'SHOP') ? parsedFee : 0;
    const newGrossProfit = order.gross_profit + oldShopShip - newShopShip;

    const newStatus = status || order.status;
    const showCodVal = (show_cod_on_delivery !== undefined && show_cod_on_delivery !== null)
      ? ((show_cod_on_delivery === 0 || show_cod_on_delivery === '0' || show_cod_on_delivery === false) ? 0 : 1)
      : (order.show_cod_on_delivery !== undefined ? order.show_cod_on_delivery : 1);

    db.prepare(`
      UPDATE orders SET
        status = ?,
        shipping_fee = ?,
        shipping_payer = ?,
        shipping_method = COALESCE(?, shipping_method),
        tracking_code = COALESCE(?, tracking_code),
        recipient_name = COALESCE(?, recipient_name),
        recipient_phone = COALESCE(?, recipient_phone),
        shipping_address = COALESCE(?, shipping_address),
        delivery_notes = COALESCE(?, delivery_notes),
        total_selling = ?,
        remaining_amount = ?,
        gross_profit = ?,
        show_cod_on_delivery = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      newStatus,
      parsedFee,
      newPayer,
      shipping_method !== undefined ? shipping_method : null,
      tracking_code !== undefined ? tracking_code : null,
      recipient_name !== undefined ? recipient_name : null,
      recipient_phone !== undefined ? recipient_phone : null,
      shipping_address !== undefined ? shipping_address : null,
      delivery_notes !== undefined ? delivery_notes : null,
      newGrandTotal,
      newRemaining,
      newGrossProfit,
      showCodVal,
      req.params.id
    );

    // Đồng bộ trạng thái các hạng mục sản xuất nếu đơn đã làm xong hoặc giao hàng
    if (['PRODUCED', 'DELIVERING', 'COMPLETED'].includes(newStatus)) {
      db.prepare("UPDATE order_items SET status = 'DONE' WHERE order_id = ? AND status != 'DONE'").run(req.params.id);
    }

    res.json({ success: true, id: req.params.id, status: newStatus, shipping_fee: parsedFee, shipping_payer: newPayer });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cập nhật thông tin đơn hàng / Chuyển từ BÁO GIÁ sang ĐƠN HÀNG
router.patch('/orders/:id/convert-to-order', (req, res) => {
  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn' });

    const newCode = order.code.replace('BG_', 'DH_');
    db.prepare(`
      UPDATE orders 
      SET type = 'ORDER', code = ?, status = 'ORDER_CONFIRMED', updated_at = CURRENT_TIMESTAMP 
      WHERE id = ?
    `).run(newCode, req.params.id);

    res.json({ success: true, code: newCode });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Chỉ ADMIN: Chuyển ngược từ ĐƠN HÀNG sang BÁO GIÁ
router.patch('/orders/:id/convert-to-quote', (req, res) => {
  try {
    if (!req.user || req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Chỉ Giám đốc (Admin) mới có quyền chuyển Đơn hàng thành Báo giá.' });
    }
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    if (order.type === 'QUOTE') return res.status(400).json({ error: 'Phiếu này hiện đã là Báo giá rồi.' });
    if (order.vat_invoice_no && String(order.vat_invoice_no).trim()) {
      return res.status(400).json({ error: `Không thể chuyển về Báo giá vì đơn ${order.code} đã xuất hóa đơn VAT số ${order.vat_invoice_no}.` });
    }
    if ((Number(order.deposit_amount) || 0) > 0 || order.payment_status === 'PAID') {
      return res.status(400).json({ error: `Không thể chuyển về Báo giá vì đơn ${order.code} đã có ghi nhận thanh toán/đặt cọc.` });
    }

    let newCode = String(order.code || '').replace(/^(DH|WP)_/, 'BG_');
    if (!newCode.startsWith('BG_')) newCode = `BG_${newCode}`;
    const conflict = db.prepare('SELECT id FROM orders WHERE code = ? AND id != ?').get(newCode, order.id);
    if (conflict) newCode = `${newCode}_${Date.now().toString().slice(-3)}`;

    db.prepare(`
      UPDATE orders
      SET type = 'QUOTE', code = ?, status = 'QUOTE_SENT', updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newCode, order.id);

    logAudit(req, {
      action: 'ORDER_CONVERTED_TO_QUOTE',
      entity_type: 'ORDER',
      entity_id: order.id,
      entity_code: newCode,
      summary: `Admin chuyển ngược Đơn hàng ${order.code} → Báo giá ${newCode}`,
      old_value: { type: order.type, code: order.code, status: order.status },
      new_value: { type: 'QUOTE', code: newCode, status: 'QUOTE_SENT' }
    });

    res.json({ success: true, old_code: order.code, code: newCode });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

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

// Thêm thanh toán / Thu cọc
router.post('/orders/:id/transactions', requireRole('ADMIN', 'ACCOUNTANT'), (req, res) => {
  try {
    const orderId = req.params.id;
    const { amount, type = 'INCOME_BALANCE', payment_method = 'BANK_TRANSFER', ref_code = '', notes = '' } = req.body;
    const numAmount = Math.round(parseFloat(amount) || 0);
    if (numAmount <= 0) {
      return res.status(400).json({ error: 'Số tiền thanh toán phải lớn hơn 0' });
    }

    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn' });

    const txId = generateId('tx');
    let newRemaining = 0;
    let newPayStatus = 'UNPAID';
    let totalPaid = 0;

    db.transaction(() => {
      db.prepare(`
        INSERT INTO transactions (id, order_id, type, category, amount, payment_method, ref_code, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(txId, orderId, type, 'BAN_HANG', numAmount, payment_method, ref_code, notes);

      totalPaid = Math.round(db.prepare(`
        SELECT COALESCE(SUM(amount), 0) as paid FROM transactions 
        WHERE order_id = ? AND type LIKE 'INCOME%'
      `).get(orderId).paid || 0);

      newRemaining = Math.max(0, Math.round(Number(order.total_selling) || 0) - totalPaid);
      if (newRemaining <= 0) newPayStatus = 'PAID';
      else if (totalPaid > 0) newPayStatus = 'PARTIAL';

      // Đồng bộ deposit_amount = tổng đã thanh toán để luôn khớp với remaining_amount trên mọi báo cáo & bảng kê
      db.prepare(`
        UPDATE orders 
        SET deposit_amount = ?, remaining_amount = ?, payment_status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(totalPaid, newRemaining, newPayStatus, orderId);

      syncLinkedVatAndStatementsForOrder(orderId, {
        paymentMethod: payment_method,
        refCode: ref_code,
        notes,
        paidBy: req.user?.full_name || req.user?.username || null
      });
    })();

    logAudit(req, {
      action: 'ORDER_PAYMENT',
      entity_type: 'ORDER',
      entity_id: orderId,
      entity_code: order?.code || '',
      summary: `Thu ${Math.round(Number(amount) || 0).toLocaleString('vi-VN')} đ (${payment_method || 'CK'}) cho đơn ${order?.code || orderId} — còn nợ ${Math.round(newRemaining).toLocaleString('vi-VN')} đ`,
      old_value: { remaining: order?.remaining_amount, payment_status: order?.payment_status },
      new_value: { paid_added: Number(amount) || 0, total_paid: totalPaid, remaining: newRemaining, payment_status: newPayStatus }
    });

    res.json({ success: true, txId, deposit_amount: totalPaid, remaining_amount: newRemaining, payment_status: newPayStatus });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 5. CÔNG CỤ TÍNH GIÁ NHANH & BÌNH BÀI (PRICING ENGINE)
// ==========================================
router.get('/pricing/configs', (req, res) => {
  try {
    const configs = db.prepare('SELECT * FROM print_configs').all();
    res.json(configs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// QUẢN LÝ SẢN PHẨM MẪU (PRODUCT PRESETS)
// ==========================================
router.get('/presets', (req, res) => {
  try {
    const { group, q } = req.query;
    let sql = 'SELECT * FROM product_presets WHERE is_active = 1';
    const params = [];
    if (group) {
      sql += ' AND group_type = ?';
      params.push(group);
    }
    if (q) {
      sql += ' AND (name LIKE ? OR code LIKE ? OR description LIKE ?)';
      const term = `%${q}%`;
      params.push(term, term, term);
    }
    sql += ' ORDER BY group_type ASC, sort_order ASC, name ASC';
    const rows = db.prepare(sql).all(...params);
    const result = rows.map(r => {
      let cfg = {};
      try {
        cfg = r.config_json ? JSON.parse(r.config_json) : {};
      } catch (e) {
        cfg = {};
      }
      return {
        ...r,
        config: cfg
      };
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/presets', requireRole('ADMIN'), (req, res) => {
  try {
    const {
      group_type, code, name, description, unit,
      width, height, quantity, pcs_per_unit,
      supplier_id, config
    } = req.body || {};

    if (!group_type || !name) {
      return res.status(400).json({ error: 'Vui lòng cung cấp nhóm công nghệ in và tên sản phẩm mẫu' });
    }

    const id = generateId('preset');
    const finalCode = (code || `SPM_${Date.now().toString().slice(-6)}`).trim().toUpperCase();
    const configStr = typeof config === 'object' ? JSON.stringify(config) : (config || '{}');

    db.prepare(`
      INSERT INTO product_presets (
        id, group_type, code, name, description, unit,
        width, height, quantity, pcs_per_unit, supplier_id, config_json, is_active, sort_order
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 99
      )
    `).run(
      id,
      group_type,
      finalCode,
      name.trim(),
      description || '',
      unit || 'cái',
      Number(width) || 0,
      Number(height) || 0,
      parseInt(quantity) || 1,
      parseInt(pcs_per_unit) || 1,
      supplier_id || null,
      configStr
    );

    const created = db.prepare('SELECT * FROM product_presets WHERE id = ?').get(id);
    res.json({ success: true, preset: created });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/presets/:id', requireRole('ADMIN'), (req, res) => {
  try {
    const {
      name, description, unit, width, height, quantity,
      pcs_per_unit, supplier_id, config, is_active, sort_order
    } = req.body || {};

    const existing = db.prepare('SELECT * FROM product_presets WHERE id = ?').get(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Không tìm thấy sản phẩm mẫu' });
    }

    const configStr = config !== undefined ? (typeof config === 'object' ? JSON.stringify(config) : config) : existing.config_json;

    db.prepare(`
      UPDATE product_presets SET
        name = COALESCE(?, name),
        description = COALESCE(?, description),
        unit = COALESCE(?, unit),
        width = COALESCE(?, width),
        height = COALESCE(?, height),
        quantity = COALESCE(?, quantity),
        pcs_per_unit = COALESCE(?, pcs_per_unit),
        supplier_id = COALESCE(?, supplier_id),
        config_json = COALESCE(?, config_json),
        is_active = COALESCE(?, is_active),
        sort_order = COALESCE(?, sort_order),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      name !== undefined ? name.trim() : null,
      description !== undefined ? description : null,
      unit !== undefined ? unit : null,
      width !== undefined ? Number(width) : null,
      height !== undefined ? Number(height) : null,
      quantity !== undefined ? parseInt(quantity) : null,
      pcs_per_unit !== undefined ? parseInt(pcs_per_unit) : null,
      supplier_id !== undefined ? supplier_id : null,
      configStr,
      is_active !== undefined ? parseInt(is_active) : null,
      sort_order !== undefined ? parseInt(sort_order) : null,
      req.params.id
    );

    const updated = db.prepare('SELECT * FROM product_presets WHERE id = ?').get(req.params.id);
    res.json({ success: true, preset: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/presets/:id', requireRole('ADMIN'), (req, res) => {
  try {
    const existing = db.prepare('SELECT * FROM product_presets WHERE id = ?').get(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Không tìm thấy sản phẩm mẫu' });
    }
    db.prepare('DELETE FROM product_presets WHERE id = ?').run(req.params.id);
    res.json({ success: true, message: 'Đã xóa sản phẩm mẫu thành công' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/pricing/calculate', (req, res) => {
  try {
    const body = req.body || {};
    let result = body.autoCompare ? calculateOptimalPrice(db, body) : calculatePrice(db, body);
    if (body.supplier_id) {
      const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(body.supplier_id);
      if (sup) result = applySupplierPricingFactor(result, sup, body);
    }
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// So sánh báo giá theo từng xưởng (giá vốn, giá bán đề xuất, lợi nhuận, thời gian giao)
router.post('/pricing/compare-suppliers', (req, res) => {
  if (!['ADMIN', 'COORDINATOR', 'ACCOUNTANT'].includes(req.user?.role)) {
    return res.status(403).json({ error: 'Bạn không có quyền xem so sánh giá vốn theo từng xưởng.' });
  }
  try {
    const body = req.body || {};
    const base = body.autoCompare ? calculateOptimalPrice(db, body) : calculatePrice(db, body);
    const grp = base.group || body.group || 'DIGITAL';
    const allSuppliers = db.prepare('SELECT * FROM suppliers ORDER BY name ASC').all();
    const eligible = allSuppliers.filter(s => {
      const pg = s.pricing_group || 'ALL';
      return pg === 'ALL' || pg === grp || s.id === body.supplier_id;
    });
    const list = (eligible.length ? eligible : allSuppliers).map(s => {
      const calc = applySupplierPricingFactor(base, s, body);
      const totalCost = Math.round(Number(calc.totalCost) || 0);
      const selling = Math.round(Number(calc.suggestedSellingPrice) || 0);
      const profit = selling - totalCost;
      const factor = Number(s.cost_factor) || 1.0;
      return {
        supplier_id: s.id,
        supplier_name: s.name,
        pricing_group: s.pricing_group || 'ALL',
        cost_factor: factor,
        cost_diff_pct: Math.round((factor - 1) * 1000) / 10,
        default_lead_days: Number(s.default_lead_days) || 2,
        vat_supported: !!s.vat_supported,
        pricing_source: calc.selectedSupplier?.pricing_source || 'FACTOR',
        matched_item_name: calc.selectedSupplier?.matched_item_name || null,
        total_cost: totalCost,
        unit_cost: Math.round(Number(calc.unitCost) || 0),
        suggested_selling: selling,
        gross_profit: profit,
        margin_pct: selling > 0 ? Math.round((profit / selling) * 1000) / 10 : 0
      };
    }).sort((a, b) => a.total_cost - b.total_cost);

    res.json({ group: grp, base_cost: base.totalCost, base_selling: base.suggestedSellingPrice, suppliers: list });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// 6. TÀI CHÍNH, SỔ CÔNG NỢ & NHẬT KÝ THU CHI
// ==========================================
router.get('/finance', (req, res) => {
  try {
    const { parseDbDateMs } = require('./debt_reminder');
    const nowMs = Date.now();

    // Sổ công nợ phải thu của khách hàng (AR)
    const rawDebts = db.prepare(`
      SELECT c.id, c.code, c.name, c.phone,
        COALESCE(c.debt_reminder_days, 0) as debt_reminder_days,
        c.last_debt_reminded_at,
        COUNT(o.id) as unpaid_orders_count,
        COALESCE(SUM(o.total_selling), 0) as total_ordered,
        COALESCE(SUM(o.deposit_amount), 0) as total_deposited,
        COALESCE(SUM(o.remaining_amount), 0) as current_debt,
        MIN(o.created_at) as oldest_unpaid_date
      FROM customers c
      JOIN orders o ON o.customer_id = c.id
      WHERE o.payment_status != 'PAID' AND o.type = 'ORDER' AND o.status != 'CANCELLED'
      GROUP BY c.id
      HAVING current_debt > 0
      ORDER BY current_debt DESC
    `).all();

    // Tính tuổi công nợ & trạng thái quá hạn theo từng KHÁCH HÀNG
    const customerDebts = rawDebts.map(d => {
      const oldestMs = parseDbDateMs(d.oldest_unpaid_date);
      const oldestDebtDays = Number.isFinite(oldestMs) ? Math.max(0, Math.floor((nowMs - oldestMs) / 86400000)) : 0;
      const isOverdue = d.debt_reminder_days > 0 && oldestDebtDays >= d.debt_reminder_days;

      return {
        ...d,
        oldest_debt_days: oldestDebtDays,
        overdue_amount: isOverdue ? d.current_debt : 0,
        is_overdue: isOverdue
      };
    });

    // Nhật ký giao dịch thu chi mới nhất
    const transactions = db.prepare(`
      SELECT t.*, o.code as order_code, c.name as customer_name
      FROM transactions t
      LEFT JOIN orders o ON t.order_id = o.id
      LEFT JOIN customers c ON o.customer_id = c.id
      ORDER BY t.created_at DESC
      LIMIT 20
    `).all();

    // Tổng hợp VAT
    const vatReport = db.prepare(`
      SELECT 
        COUNT(CASE WHEN vat_rate > 0 THEN 1 END) as vat_orders_count,
        COALESCE(SUM(vat_amount), 0) as total_vat_collected
      FROM orders
      WHERE type = 'ORDER'
    `).get();

    res.json({
      customerDebts,
      transactions,
      vatReport
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 7. QUẢN LÝ HOA HỒNG NGƯỜI GIỚI THIỆU (% HH)
// ==========================================
router.get('/finance/commissions', (req, res) => {
  try {
    const { referrer, status, month } = req.query || {};
    const where = ["o.type = 'ORDER'", "COALESCE(o.status, '') != 'CANCELLED'", "(COALESCE(o.commission_amount, 0) > 0 OR (o.referrer_name IS NOT NULL AND TRIM(o.referrer_name) != ''))"];
    const params = [];
    if (referrer && String(referrer).trim()) {
      where.push('o.referrer_name = ?');
      params.push(String(referrer).trim());
    }
    if (status && ['UNPAID', 'PAID'].includes(status)) {
      where.push("COALESCE(o.commission_status, 'UNPAID') = ?");
      params.push(status);
    }
    if (month && /^\d{4}-\d{2}$/.test(month)) {
      where.push("strftime('%Y-%m', datetime(o.created_at, '+7 hours')) = ?");
      params.push(month);
    }

    const items = db.prepare(`
      SELECT o.id, o.code, o.created_at, o.status, o.payment_status,
        o.total_selling, o.vat_amount, o.remaining_amount,
        o.referrer_name, o.referrer_phone, o.commission_pct, o.commission_amount,
        COALESCE(o.commission_status, 'UNPAID') AS commission_status, o.commission_paid_at,
        c.name AS customer_name, c.code AS customer_code
      FROM orders o
      LEFT JOIN customers c ON c.id = o.customer_id
      WHERE ${where.join(' AND ')}
      ORDER BY o.created_at DESC
      LIMIT 300
    `).all(...params);

    const partnerUnion = hasPartnersTable()
      ? "UNION ALL SELECT name AS referrer_name, phone AS referrer_phone FROM partners WHERE status = 'ACTIVE' AND name IS NOT NULL AND TRIM(name) != ''"
      : '';
    const referrers = db.prepare(`
      SELECT DISTINCT TRIM(referrer_name) AS name, MAX(TRIM(COALESCE(referrer_phone, ''))) AS phone
      FROM (
        SELECT referrer_name, referrer_phone FROM orders WHERE referrer_name IS NOT NULL AND TRIM(referrer_name) != ''
        UNION ALL
        SELECT referrer_name, referrer_phone FROM customers WHERE referrer_name IS NOT NULL AND TRIM(referrer_name) != ''
        ${partnerUnion}
      )
      GROUP BY TRIM(referrer_name)
      ORDER BY name ASC
    `).all();

    let total_commission = 0, paid_commission = 0, unpaid_commission = 0;
    items.forEach(it => {
      const amt = Math.round(Number(it.commission_amount) || 0);
      total_commission += amt;
      if (it.commission_status === 'PAID') paid_commission += amt;
      else unpaid_commission += amt;
    });

    res.json({
      summary: { total_commission, paid_commission, unpaid_commission, orders_count: items.length },
      referrers,
      items
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/finance/commissions/:orderId/pay', (req, res) => {
  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.orderId);
    if (!order) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
    if (order.commission_status === 'PAID') return res.status(400).json({ error: 'Hoa hồng đơn này đã được chi trả trước đó' });
    const commAmt = Math.round(Number(order.commission_amount) || 0);
    if (commAmt <= 0) return res.status(400).json({ error: 'Đơn hàng này không có tiền hoa hồng cần chi' });

    const paymentMethod = String(req.body?.payment_method || 'BANK_TRANSFER').trim();
    const notes = String(req.body?.notes || '').trim();
    const txId = `tx_hh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const txNote = `Chi hoa hồng giới thiệu (${order.commission_pct || 0}%) cho ${order.referrer_name || 'Người giới thiệu'}${order.referrer_phone ? ` (${order.referrer_phone})` : ''} — đơn ${order.code}${notes ? ` • ${notes}` : ''}`;

    db.transaction(() => {
      db.prepare(`
        UPDATE orders
        SET commission_status = 'PAID', commission_paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(order.id);

      db.prepare(`
        INSERT INTO transactions (id, type, order_id, amount, payment_method, ref_code, category, notes, transaction_date)
        VALUES (?, 'EXPENSE_COMMISSION', ?, ?, ?, ?, 'Chi hoa hồng người giới thiệu', ?, CURRENT_TIMESTAMP)
      `).run(txId, order.id, commAmt, paymentMethod, `HH_${order.code}`, txNote);
    })();

    logAudit(req, {
      action: 'COMMISSION_PAID',
      entity_type: 'ORDER',
      entity_id: order.id,
      entity_code: order.code,
      summary: txNote,
      old_value: { commission_status: 'UNPAID', commission_amount: commAmt },
      new_value: { commission_status: 'PAID', payment_method: paymentMethod, tx_id: txId }
    });

    res.json({ success: true, tx_id: txId, order_code: order.code, commission_amount: commAmt });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// BẢNG KÊ CHI TRẢ HOA HỒNG (COMMISSION STATEMENTS)
// ==========================================
db.exec(`
  CREATE TABLE IF NOT EXISTS commission_statements (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    referrer_name TEXT NOT NULL,
    referrer_phone TEXT DEFAULT '',
    bank_info TEXT DEFAULT '',
    period_label TEXT DEFAULT '',
    orders_count INTEGER DEFAULT 0,
    total_revenue_before_vat REAL DEFAULT 0,
    total_commission REAL DEFAULT 0,
    status TEXT DEFAULT 'DRAFT',
    payment_method TEXT DEFAULT '',
    tx_id TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    paid_at DATETIME,
    created_by TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS commission_statement_orders (
    statement_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    commission_amount REAL DEFAULT 0,
    PRIMARY KEY (statement_id, order_id)
  );
`);

router.get('/finance/commission-statements', (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT * FROM commission_statements
      ORDER BY created_at DESC
      LIMIT 100
    `).all();
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/finance/commission-statements', (req, res) => {
  try {
    const b = req.body || {};
    const orderIds = Array.isArray(b.order_ids) ? [...new Set(b.order_ids.filter(Boolean))] : [];
    if (!orderIds.length) return res.status(400).json({ error: 'Vui lòng chọn ít nhất 1 đơn hàng chưa chi hoa hồng' });

    const placeholders = orderIds.map(() => '?').join(',');
    const orders = db.prepare(`
      SELECT id, code, total_selling, vat_amount, referrer_name, referrer_phone,
        commission_pct, commission_amount, COALESCE(commission_status, 'UNPAID') AS commission_status,
        payment_status, created_at
      FROM orders
      WHERE id IN (${placeholders}) AND type = 'ORDER' AND COALESCE(status, '') != 'CANCELLED'
    `).all(...orderIds);

    if (!orders.length) return res.status(404).json({ error: 'Không tìm thấy đơn hàng hợp lệ' });

    const eligible = orders.filter(o => o.commission_status !== 'PAID' && (Number(o.commission_amount) || 0) > 0);
    if (!eligible.length) return res.status(400).json({ error: 'Các đơn đã chọn đều đã chi hoa hồng hoặc không có tiền hoa hồng' });

    // Kiểm tra cùng 1 người giới thiệu (tránh gộp nhầm 2 người khác nhau vào 1 bảng kê chi)
    const refNames = [...new Set(eligible.map(o => String(o.referrer_name || '').trim()).filter(Boolean))];
    if (refNames.length > 1) {
      return res.status(400).json({ error: `Đang chọn đơn của nhiều người giới thiệu (${refNames.join(', ')}). Vui lòng lọc & chọn đơn của cùng 1 người để lập bảng kê chi.` });
    }

    const referrerName = refNames[0] || String(b.referrer_name || 'Người giới thiệu').trim();
    const referrerPhone = String(b.referrer_phone || eligible.find(o => o.referrer_phone)?.referrer_phone || '').trim();

    // Tự động tra STK ngân hàng từ bảng partners nếu khớp SĐT hoặc tên
    let bankInfo = String(b.bank_info || '').trim();
    if (!bankInfo) {
      try {
        const pt = referrerPhone
          ? db.prepare('SELECT bank_info FROM partners WHERE phone = ? LIMIT 1').get(referrerPhone)
          : db.prepare('SELECT bank_info FROM partners WHERE name = ? LIMIT 1').get(referrerName);
        if (pt && pt.bank_info) bankInfo = pt.bank_info;
      } catch (_) {}
    }

    let totalRevBeforeVat = 0;
    let totalComm = 0;
    eligible.forEach(o => {
      totalRevBeforeVat += Math.max(0, (Number(o.total_selling) || 0) - (Number(o.vat_amount) || 0));
      totalComm += Math.round(Number(o.commission_amount) || 0);
    });

    const now = new Date();
    const ym = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}`;
    const cntToday = db.prepare("SELECT COUNT(*) AS c FROM commission_statements WHERE code LIKE ?").get(`BK_HH${ym}%`).c || 0;
    const code = `BK_HH${ym}_${String(cntToday + 1).padStart(2, '0')}`;
    const id = `bkhh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const periodLabel = String(b.period_label || `Tháng ${now.getMonth() + 1}/${now.getFullYear()}`).trim();
    const notes = String(b.notes || '').trim();
    const createdBy = req.user?.full_name || req.user?.username || 'Admin';

    db.transaction(() => {
      db.prepare(`
        INSERT INTO commission_statements (
          id, code, referrer_name, referrer_phone, bank_info, period_label,
          orders_count, total_revenue_before_vat, total_commission, status, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)
      `).run(id, code, referrerName, referrerPhone, bankInfo, periodLabel, eligible.length, Math.round(totalRevBeforeVat), totalComm, notes, createdBy);

      const insOrd = db.prepare('INSERT OR IGNORE INTO commission_statement_orders (statement_id, order_id, commission_amount) VALUES (?, ?, ?)');
      eligible.forEach(o => insOrd.run(id, o.id, Math.round(Number(o.commission_amount) || 0)));
    })();

    logAudit(req, {
      action: 'COMMISSION_STATEMENT_CREATED',
      entity_type: 'COMMISSION_STATEMENT',
      entity_id: id,
      entity_code: code,
      summary: `Lập bảng kê chi hoa hồng ${code} cho ${referrerName} (${eligible.length} đơn • ${totalComm.toLocaleString('vi-VN')} đ)`
    });

    const created = db.prepare('SELECT * FROM commission_statements WHERE id = ?').get(id);
    res.status(201).json({ success: true, statement: created });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/finance/commission-statements/:id', (req, res) => {
  try {
    const st = db.prepare('SELECT * FROM commission_statements WHERE id = ?').get(req.params.id);
    if (!st) return res.status(404).json({ error: 'Không tìm thấy bảng kê hoa hồng' });
    const orders = db.prepare(`
      SELECT o.id, o.code, o.created_at, o.status, o.payment_status,
        o.total_selling, o.vat_amount, o.commission_pct, o.commission_amount,
        COALESCE(o.commission_status, 'UNPAID') AS commission_status,
        c.name AS customer_name, c.code AS customer_code
      FROM commission_statement_orders cso
      JOIN orders o ON o.id = cso.order_id
      LEFT JOIN customers c ON c.id = o.customer_id
      WHERE cso.statement_id = ?
      ORDER BY o.created_at ASC
    `).all(st.id);

    const companyRows = db.prepare("SELECT key, value FROM settings WHERE key IN ('company_name', 'company_address', 'company_phone', 'company_hotline', 'company_tax_code', 'company_bank_info')").all();
    const company = {};
    companyRows.forEach(r => { company[r.key] = r.value; });

    res.json({ statement: st, orders, company });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/finance/commission-statements/:id/pay', (req, res) => {
  try {
    const st = db.prepare('SELECT * FROM commission_statements WHERE id = ?').get(req.params.id);
    if (!st) return res.status(404).json({ error: 'Không tìm thấy bảng kê hoa hồng' });
    if (st.status === 'PAID') return res.status(400).json({ error: 'Bảng kê hoa hồng này đã được xác nhận chi trả trước đó' });

    const linkedOrders = db.prepare(`
      SELECT o.id, o.code, o.commission_amount, COALESCE(o.commission_status, 'UNPAID') AS commission_status
      FROM commission_statement_orders cso
      JOIN orders o ON o.id = cso.order_id
      WHERE cso.statement_id = ?
    `).all(st.id);

    const unpaidOrders = linkedOrders.filter(o => o.commission_status !== 'PAID' && (Number(o.commission_amount) || 0) > 0);
    const payAmount = unpaidOrders.length
      ? unpaidOrders.reduce((s, o) => s + Math.round(Number(o.commission_amount) || 0), 0)
      : Math.round(Number(st.total_commission) || 0);
    if (payAmount <= 0) return res.status(400).json({ error: 'Không còn khoản hoa hồng chưa chi nào trong bảng kê này' });

    const paymentMethod = String(req.body?.payment_method || 'BANK_TRANSFER').trim();
    const notes = String(req.body?.notes || '').trim();
    const txId = `tx_bkhh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const orderCodes = unpaidOrders.map(o => o.code).join(', ');
    const txNote = `Chi hoa hồng theo bảng kê ${st.code} cho ${st.referrer_name}${st.referrer_phone ? ` (${st.referrer_phone})` : ''} (${unpaidOrders.length} đơn: ${orderCodes})${notes ? ` • ${notes}` : ''}`;

    db.transaction(() => {
      const updOrd = db.prepare(`
        UPDATE orders
        SET commission_status = 'PAID', commission_paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `);
      unpaidOrders.forEach(o => updOrd.run(o.id));

      db.prepare(`
        INSERT INTO transactions (id, type, order_id, amount, payment_method, ref_code, category, notes, transaction_date)
        VALUES (?, 'EXPENSE_COMMISSION', ?, ?, ?, ?, 'Chi hoa hồng theo bảng kê', ?, CURRENT_TIMESTAMP)
      `).run(txId, unpaidOrders[0]?.id || null, payAmount, paymentMethod, st.code, txNote);

      db.prepare(`
        UPDATE commission_statements
        SET status = 'PAID', payment_method = ?, tx_id = ?, paid_at = CURRENT_TIMESTAMP,
            notes = CASE WHEN ? != '' THEN ? ELSE notes END
        WHERE id = ?
      `).run(paymentMethod, txId, notes, notes, st.id);
    })();

    logAudit(req, {
      action: 'COMMISSION_STATEMENT_PAID',
      entity_type: 'COMMISSION_STATEMENT',
      entity_id: st.id,
      entity_code: st.code,
      summary: txNote,
      old_value: { status: 'DRAFT' },
      new_value: { status: 'PAID', amount: payAmount, tx_id: txId, orders_paid: unpaidOrders.length }
    });

    res.json({ success: true, statement_code: st.code, paid_amount: payAmount, orders_paid: unpaidOrders.length, tx_id: txId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/finance/commission-statements/:id', (req, res) => {
  try {
    const st = db.prepare('SELECT * FROM commission_statements WHERE id = ?').get(req.params.id);
    if (!st) return res.status(404).json({ error: 'Không tìm thấy bảng kê' });
    if (st.status === 'PAID') return res.status(400).json({ error: 'Không thể xóa bảng kê đã xác nhận chi trả' });
    db.transaction(() => {
      db.prepare('DELETE FROM commission_statement_orders WHERE statement_id = ?').run(st.id);
      db.prepare('DELETE FROM commission_statements WHERE id = ?').run(st.id);
    })();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router._matchSupplierImportedPrice = matchSupplierImportedPrice;
router._applySupplierPricingFactor = applySupplierPricingFactor;
module.exports = router;
