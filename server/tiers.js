// server/tiers.js - Chính sách Phân Hạng Khách Hàng (Bạc, Vàng, Kim Cương) theo doanh số tháng
const express = require('express');
const router = express.Router();
const { db } = require('./db');
const { requireRole } = require('./auth');

const DEFAULT_TIERS = [
  {
    code: 'STANDARD',
    name: 'Thành Viên',
    icon: '🏷️',
    color: '#64748b',
    min_monthly_revenue: 0,
    discount_pct: 0,
    priority_level: 'NORMAL',
    priority_label: 'Tiêu chuẩn (5-7 ngày làm việc)',
    rush_slot: 'Khung giờ sản xuất tiêu chuẩn'
  },
  {
    code: 'SILVER',
    name: 'Hạng Bạc',
    icon: '🥈',
    color: '#94a3b8',
    min_monthly_revenue: 5000000,
    discount_pct: 3,
    priority_level: 'HIGH',
    priority_label: 'Ưu tiên nhanh (2-3 ngày)',
    rush_slot: 'Ưu tiên duyệt file & xếp lịch in trước khách lẻ'
  },
  {
    code: 'GOLD',
    name: 'Hạng Vàng',
    icon: '🥇',
    color: '#eab308',
    min_monthly_revenue: 15000000,
    discount_pct: 6,
    priority_level: 'RUSH',
    priority_label: 'Ưu tiên in gấp (24-48h)',
    rush_slot: 'Ưu tiên khung giờ in gấp trong ngày + Hỗ trợ giao nội thành'
  },
  {
    code: 'DIAMOND',
    name: 'Hạng Kim Cương',
    icon: '💎',
    color: '#38bdf8',
    min_monthly_revenue: 35000000,
    discount_pct: 10,
    priority_level: 'VIP_RUSH',
    priority_label: 'VIP Hỏa tốc trong ngày',
    rush_slot: 'Ưu tiên tuyệt đối khung giờ in gấp / lấy liền + Công nợ linh hoạt'
  }
];

function initTierSettings() {
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
    .run('tier_config_json', JSON.stringify(DEFAULT_TIERS));
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
    .run('tier_system_enabled', '1');
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
    .run('portal_standard_days_text', '5 - 6 ngày làm việc');
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
    .run('portal_standard_lead_days', '6');
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
    .run('portal_rush_days_text', 'Trong ngày / 24h');
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)')
    .run('portal_rush_lead_days', '1');
}
initTierSettings();

function getPortalDeliveryConfig() {
  const get = (k, def) => {
    try {
      const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      return (r && r.value !== undefined && r.value !== null && String(r.value).trim() !== '') ? r.value : def;
    } catch { return def; }
  };
  return {
    standard_text: String(get('portal_standard_days_text', '5 - 6 ngày làm việc')),
    standard_days: Math.max(1, parseInt(get('portal_standard_lead_days', '6')) || 6),
    rush_text: String(get('portal_rush_days_text', 'Trong ngày / 24h')),
    rush_days: Math.max(1, parseInt(get('portal_rush_lead_days', '1')) || 1)
  };
}

function isTierSystemEnabled() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'tier_system_enabled'").get();
    return row ? row.value !== '0' : true;
  } catch (e) {
    return true;
  }
}

function getTierConfig() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'tier_config_json'").get();
    if (row && row.value) {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed) && parsed.length >= 4) {
        return parsed.sort((a, b) => (Number(a.min_monthly_revenue) || 0) - (Number(b.min_monthly_revenue) || 0));
      }
    }
  } catch (e) { /* fallback default */ }
  return DEFAULT_TIERS;
}

// Tháng hiện tại theo giờ Việt Nam (YYYY-MM)
function getCurrentVnMonth() {
  const vn = new Date(Date.now() + 7 * 3600000);
  return vn.toISOString().slice(0, 7);
}

// Lấy doanh số tháng hiện tại của 1 khách hàng (hoặc tất cả khách hàng)
function getMonthlyRevenueMap() {
  const monthPrefix = getCurrentVnMonth(); // YYYY-MM
  const rows = db.prepare(`
    SELECT customer_id, COALESCE(SUM(total_selling), 0) AS monthly_revenue
    FROM orders
    WHERE type = 'ORDER'
      AND status != 'CANCELLED'
      AND strftime('%Y-%m', datetime(created_at, '+7 hours')) = ?
    GROUP BY customer_id
  `).all(monthPrefix);
  const map = {};
  rows.forEach(r => { map[r.customer_id] = Number(r.monthly_revenue) || 0; });
  return map;
}

function getCustomerMonthlyRevenue(customerId) {
  const monthPrefix = getCurrentVnMonth();
  const row = db.prepare(`
    SELECT COALESCE(SUM(total_selling), 0) AS monthly_revenue
    FROM orders
    WHERE customer_id = ?
      AND type = 'ORDER'
      AND status != 'CANCELLED'
      AND strftime('%Y-%m', datetime(created_at, '+7 hours')) = ?
  `).get(customerId, monthPrefix);
  return Number(row?.monthly_revenue) || 0;
}

function computeCustomerTier(customer, monthlyRevenueOverride = null, tiersOverride = null) {
  const tiers = tiersOverride || getTierConfig();
  const monthlyRevenue = monthlyRevenueOverride !== null
    ? Number(monthlyRevenueOverride) || 0
    : getCustomerMonthlyRevenue(customer.id);

  let matched = tiers[0];
  let isOverride = false;

  if (customer.tier_override && tiers.some(t => t.code === customer.tier_override)) {
    matched = tiers.find(t => t.code === customer.tier_override);
    isOverride = true;
  } else {
    for (const t of tiers) {
      if (monthlyRevenue >= (Number(t.min_monthly_revenue) || 0)) {
        matched = t;
      }
    }
  }

  const idx = tiers.findIndex(t => t.code === matched.code);
  const nextTier = (idx >= 0 && idx < tiers.length - 1) ? tiers[idx + 1] : null;
  const amountToNext = nextTier ? Math.max(0, (Number(nextTier.min_monthly_revenue) || 0) - monthlyRevenue) : 0;

  // Chiết khấu áp dụng = max(chiết khấu riêng của khách, chiết khấu theo hạng)
  const effectiveDiscount = Math.max(Number(customer.default_discount) || 0, Number(matched.discount_pct) || 0);

  return {
    ...matched,
    monthly_revenue: monthlyRevenue,
    current_month: getCurrentVnMonth(),
    is_override: isOverride,
    effective_discount_pct: effectiveDiscount,
    next_tier: nextTier ? {
      code: nextTier.code,
      name: nextTier.name,
      icon: nextTier.icon,
      min_monthly_revenue: nextTier.min_monthly_revenue,
      discount_pct: nextTier.discount_pct
    } : null,
    amount_to_next_tier: amountToNext
  };
}

// ==========================================
// ADMIN API ROUTES (mounted at /api/admin)
// ==========================================
router.get('/tiers', requireRole('ADMIN'), (req, res) => {
  res.json({
    tiers: getTierConfig(),
    enabled: isTierSystemEnabled(),
    portal_delivery: getPortalDeliveryConfig(),
    current_month: getCurrentVnMonth()
  });
});

router.put('/tiers', requireRole('ADMIN'), (req, res) => {
  try {
    const incoming = req.body?.tiers;
    const enabledProvided = typeof req.body?.enabled === 'boolean';
    const pd = req.body?.portal_delivery;

    if (enabledProvided) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('tier_system_enabled', req.body.enabled ? '1' : '0');
    }

    if (pd && typeof pd === 'object') {
      const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
      if (pd.standard_text !== undefined) up.run('portal_standard_days_text', String(pd.standard_text).trim() || '5 - 6 ngày làm việc');
      if (pd.standard_days !== undefined) up.run('portal_standard_lead_days', String(Math.max(1, parseInt(pd.standard_days) || 6)));
      if (pd.rush_text !== undefined) up.run('portal_rush_days_text', String(pd.rush_text).trim() || 'Trong ngày / 24h');
      if (pd.rush_days !== undefined) up.run('portal_rush_lead_days', String(Math.max(1, parseInt(pd.rush_days) || 1)));
    }

    let cleaned = getTierConfig();
    if (incoming !== undefined) {
      if (!Array.isArray(incoming) || incoming.length < 4) {
        return res.status(400).json({ error: 'Cần đủ 4 cấp bậc (Thành Viên, Bạc, Vàng, Kim Cương)' });
      }
      const baseByCode = Object.fromEntries(DEFAULT_TIERS.map(t => [t.code, t]));
      cleaned = incoming.map(item => {
        const base = baseByCode[item.code] || DEFAULT_TIERS[0];
        return {
          code: base.code,
          name: String(item.name || base.name).trim(),
          icon: base.icon,
          color: base.color,
          min_monthly_revenue: base.code === 'STANDARD' ? 0 : Math.max(0, Number(item.min_monthly_revenue) || 0),
          discount_pct: Math.min(50, Math.max(0, Number(item.discount_pct) || 0)),
          priority_level: base.priority_level,
          priority_label: String(item.priority_label || base.priority_label).trim(),
          rush_slot: String(item.rush_slot || base.rush_slot).trim()
        };
      });

      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('tier_config_json', JSON.stringify(cleaned));
    }

    res.json({ success: true, tiers: cleaned, enabled: isTierSystemEnabled(), portal_delivery: getPortalDeliveryConfig() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = {
  router,
  DEFAULT_TIERS,
  getTierConfig,
  isTierSystemEnabled,
  getPortalDeliveryConfig,
  getMonthlyRevenueMap,
  getCustomerMonthlyRevenue,
  computeCustomerTier
};

