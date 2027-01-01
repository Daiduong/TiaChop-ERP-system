const { db } = require('./db');

const VN_OFFSET_MS = 7 * 3600 * 1000;

function makeBadRequestError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0);
}

function daysInMonth(year, month) {
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1] || 0;
}

function roundVatRate(val) {
  if (val === undefined || val === null || val === '' || typeof val === 'boolean' || typeof val === 'object') {
    return NaN;
  }
  const num = Number(val);
  if (!Number.isFinite(num)) return NaN;
  return Math.round(num * 100) / 100;
}

function validateVatRateValue(val, label = 'Thuế suất VAT (%)') {
  if (val === undefined || val === null || (typeof val === 'string' && val.trim() === '') || typeof val === 'boolean' || typeof val === 'object') {
    return { valid: false, error: `${label} phải là số hợp lệ từ 0 đến 100` };
  }
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    return { valid: false, error: `${label} phải là số hợp lệ từ 0 đến 100` };
  }
  return { valid: true, value: Math.round(num * 100) / 100 };
}

function formatVietnamIso(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num)) return null;
  const d = new Date(num + VN_OFFSET_MS);
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}+07:00`;
}

function parseEffectiveTimestamp(input, { required = false } = {}) {
  if (input === undefined || input === null || (typeof input === 'string' && input.trim() === '')) {
    if (required) {
      return { valid: false, error: 'Thời điểm áp dụng không được để trống' };
    }
    const now = Date.now();
    return { valid: true, ms: now, iso: formatVietnamIso(now), isEmpty: true };
  }

  if (input instanceof Date) {
    const ms = input.getTime();
    if (!Number.isFinite(ms)) {
      return { valid: false, error: 'Giá trị ngày giờ không hợp lệ' };
    }
    const truncated = Math.trunc(ms);
    return { valid: true, ms: truncated, iso: formatVietnamIso(truncated), isEmpty: false };
  }

  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      return { valid: false, error: 'Timestamp ngày giờ không hợp lệ' };
    }
    const truncated = Math.trunc(input);
    return { valid: true, ms: truncated, iso: formatVietnamIso(truncated), isEmpty: false };
  }

  if (typeof input !== 'string') {
    return { valid: false, error: 'Định dạng ngày giờ không hợp lệ' };
  }

  const raw = input.trim();

  // Numeric epoch milliseconds string (e.g. from Express req.query.effective_at="1801414800000"),
  // while rejecting short/ambiguous numbers like "123" or "20270229".
  if (/^-?\d{10,16}$/.test(raw)) {
    const ms = Number(raw);
    if (!Number.isSafeInteger(ms)) {
      return { valid: false, error: `Timestamp ngày giờ không hợp lệ: ${raw}` };
    }
    return { valid: true, ms, iso: formatVietnamIso(ms), isEmpty: false };
  }

  // Date-only: YYYY-MM-DD -> start of day in Vietnam (+07:00)
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
      return { valid: false, error: `Ngày không hợp lệ: ${raw}` };
    }
    const ms = Date.UTC(year, month - 1, day, 0, 0, 0, 0) - VN_OFFSET_MS;
    return { valid: true, ms, iso: formatVietnamIso(ms), isEmpty: false };
  }

  // Datetime: YYYY-MM-DD[T ]HH:mm(:ss(.sss)?)?(Z|+HH:MM|-HH:MM|+HHMM|-HHMM)?
  const dtMatch = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|z|[+-]\d{2}:?\d{2})?$/.exec(raw);
  if (!dtMatch) {
    return { valid: false, error: `Định dạng ngày giờ không hợp lệ: ${raw}` };
  }

  const year = Number(dtMatch[1]);
  const month = Number(dtMatch[2]);
  const day = Number(dtMatch[3]);
  const hour = Number(dtMatch[4]);
  const minute = Number(dtMatch[5]);
  const second = dtMatch[6] !== undefined ? Number(dtMatch[6]) : 0;
  const millis = dtMatch[7] !== undefined ? Number(dtMatch[7].slice(0, 3).padEnd(3, '0')) : 0;
  const tz = dtMatch[8];

  if (month < 1 || month > 12) {
    return { valid: false, error: `Tháng không hợp lệ trong ngày giờ: ${raw}` };
  }
  if (day < 1 || day > daysInMonth(year, month)) {
    return { valid: false, error: `Ngày không tồn tại trong lịch: ${raw}` };
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return { valid: false, error: `Giờ/phút/giây không hợp lệ: ${raw}` };
  }

  let offsetMinutes = 7 * 60; // Mặc định giờ Việt Nam (+07:00)
  if (tz) {
    if (tz === 'Z' || tz === 'z') {
      offsetMinutes = 0;
    } else {
      const tzParts = /^([+-])(\d{2}):?(\d{2})$/.exec(tz);
      if (!tzParts) {
        return { valid: false, error: `Múi giờ không hợp lệ: ${raw}` };
      }
      const sign = tzParts[1] === '-' ? -1 : 1;
      const offH = Number(tzParts[2]);
      const offM = Number(tzParts[3]);
      if (offH > 23 || offM > 59) {
        return { valid: false, error: `Múi giờ không hợp lệ: ${raw}` };
      }
      offsetMinutes = sign * (offH * 60 + offM);
    }
  }

  const ms = Date.UTC(year, month - 1, day, hour, minute, second, millis) - offsetMinutes * 60000;
  if (!Number.isFinite(ms)) {
    return { valid: false, error: `Ngày giờ không hợp lệ: ${raw}` };
  }
  return { valid: true, ms, iso: formatVietnamIso(ms), isEmpty: false };
}

function getRuleBoundMs(rule, boundKey) {
  const msKey = `${boundKey}_ms`;
  if (rule[msKey] !== undefined && rule[msKey] !== null && rule[msKey] !== '') {
    const n = Number(rule[msKey]);
    return Number.isFinite(n) ? n : null;
  }
  if (rule[boundKey]) {
    const parsed = parseEffectiveTimestamp(rule[boundKey], { required: true });
    return parsed.valid ? parsed.ms : null;
  }
  return null;
}

function normalizeRuleDto(r) {
  if (!r) return null;
  const fromMs = getRuleBoundMs(r, 'effective_from');
  const toMs = getRuleBoundMs(r, 'effective_to');
  return {
    id: r.id,
    policy_id: r.policy_id,
    name: String(r.name || '').trim(),
    vat_rate: roundVatRate(r.vat_rate),
    effective_from: fromMs !== null ? (r.effective_from || formatVietnamIso(fromMs)) : null,
    effective_to: toMs !== null ? (r.effective_to || formatVietnamIso(toMs)) : null,
    effective_from_ms: fromMs,
    effective_to_ms: toMs,
    priority: Number(r.priority) || 0,
    is_active: r.is_active === undefined ? true : Boolean(Number(r.is_active)),
    note: String(r.note || '').trim(),
    created_at: r.created_at || null,
    updated_at: r.updated_at || null
  };
}

function normalizePolicyDto(row, extra = {}) {
  if (!row) return null;
  return {
    id: row.id,
    code: String(row.code || '').trim().toUpperCase(),
    name: String(row.name || '').trim(),
    description: String(row.description || '').trim(),
    fallback_rate: roundVatRate(row.fallback_rate),
    is_default: Boolean(Number(row.is_default)),
    is_active: row.is_active === undefined ? true : Boolean(Number(row.is_active)),
    sort_order: Number(row.sort_order) || 0,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
    ...extra
  };
}

function evaluatePolicyRulesInMemory(policy, rules = [], effectiveMs = Date.now()) {
  const ts = Number.isFinite(Number(effectiveMs)) ? Number(effectiveMs) : Date.now();
  const list = Array.isArray(rules) ? rules : [];

  const matching = [];
  for (const r of list) {
    if (!r) continue;
    const isActive = r.is_active === undefined ? true : Boolean(Number(r.is_active));
    if (!isActive) continue;
    const fromMs = getRuleBoundMs(r, 'effective_from');
    const toMs = getRuleBoundMs(r, 'effective_to');
    if (fromMs !== null && ts < fromMs) continue;
    if (toMs !== null && ts >= toMs) continue;
    matching.push({ raw: r, fromMs, toMs });
  }

  matching.sort((a, b) => {
    const prioDiff = (Number(b.raw.priority) || 0) - (Number(a.raw.priority) || 0);
    if (prioDiff !== 0) return prioDiff;

    const aFrom = a.fromMs === null ? -Infinity : a.fromMs;
    const bFrom = b.fromMs === null ? -Infinity : b.fromMs;
    if (bFrom !== aFrom) return bFrom - aFrom;

    const aBoundedTo = a.toMs !== null ? 0 : 1;
    const bBoundedTo = b.toMs !== null ? 0 : 1;
    if (aBoundedTo !== bBoundedTo) return aBoundedTo - bBoundedTo;

    const aSpan = (a.fromMs !== null && a.toMs !== null) ? (a.toMs - a.fromMs) : Infinity;
    const bSpan = (b.fromMs !== null && b.toMs !== null) ? (b.toMs - b.fromMs) : Infinity;
    if (aSpan !== bSpan) return aSpan - bSpan;

    const updCmp = String(b.raw.updated_at || '').localeCompare(String(a.raw.updated_at || ''));
    if (updCmp !== 0) return updCmp;

    const crtCmp = String(b.raw.created_at || '').localeCompare(String(a.raw.created_at || ''));
    if (crtCmp !== 0) return crtCmp;

    return String(a.raw.id || '').localeCompare(String(b.raw.id || ''));
  });

  if (matching.length > 0) {
    const winner = matching[0].raw;
    return {
      vat_rate: roundVatRate(winner.vat_rate),
      match_type: 'RULE',
      matched_rule: normalizeRuleDto(winner)
    };
  }

  const fb = policy ? roundVatRate(policy.fallback_rate) : 8;
  return {
    vat_rate: Number.isFinite(fb) ? fb : 8,
    match_type: 'POLICY_FALLBACK',
    matched_rule: null
  };
}

function syncDefaultVatRateToSettings() {
  try {
    const defPolicy = db.prepare(`
      SELECT * FROM vat_policies
      WHERE is_active = 1 AND is_default = 1
      ORDER BY sort_order ASC, created_at ASC
      LIMIT 1
    `).get() || db.prepare(`
      SELECT * FROM vat_policies
      WHERE is_active = 1
      ORDER BY sort_order ASC, created_at ASC
      LIMIT 1
    `).get();
    if (!defPolicy) return;
    const rules = db.prepare('SELECT * FROM vat_policy_rules WHERE policy_id = ? AND is_active = 1').all(defPolicy.id);
    const evalRes = evaluatePolicyRulesInMemory(defPolicy, rules, Date.now());
    db.prepare(`
      INSERT INTO settings (key, value) VALUES ('default_vat_rate', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(String(evalRes.vat_rate));
  } catch (_) {
    // Bảng settings có thể chưa tồn tại nếu module này được load trước admin.js
  }
}

function ensureVatPoliciesSeeded() {
  try {
    const countRow = db.prepare('SELECT COUNT(*) AS c FROM vat_policies').get();
    if (countRow && Number(countRow.c) > 0) {
      return false;
    }

    let inserted = false;
    db.transaction(() => {
      const innerCount = db.prepare('SELECT COUNT(*) AS c FROM vat_policies').get();
      if (innerCount && Number(innerCount.c) > 0) return;

      const insPolicy = db.prepare(`
        INSERT OR IGNORE INTO vat_policies (
          id, code, name, description, fallback_rate, is_default, is_active, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insPolicy.run(
        'vp_default',
        'VAT_DEFAULT',
        'Chính sách VAT mặc định (8%)',
        'Chính sách mặc định hệ thống — có thể thêm lịch thay đổi thuế suất theo ngày giờ',
        8,
        1,
        1,
        0
      );
      insPolicy.run(
        'vp_standard_10',
        'VAT_10',
        'Thuế suất chuẩn 10%',
        'Áp dụng thuế suất chuẩn 10%',
        10,
        0,
        1,
        10
      );
      insPolicy.run(
        'vp_exempt_0',
        'VAT_0',
        'Không chịu thuế / Miễn VAT (0%)',
        'Áp dụng cho khách hàng / đơn hàng không tính VAT',
        0,
        0,
        1,
        20
      );

      const start2024 = parseEffectiveTimestamp('2024-01-01T00:00:00.000+07:00', { required: true });
      db.prepare(`
        INSERT OR IGNORE INTO vat_policy_rules (
          id, policy_id, name, vat_rate, effective_from, effective_to,
          effective_from_ms, effective_to_ms, priority, is_active, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'vpr_default_8',
        'vp_default',
        'Thuế suất ưu đãi 8%',
        8,
        start2024.iso,
        null,
        start2024.ms,
        null,
        0,
        1,
        'Quy tắc mặc định ban đầu'
      );

      inserted = true;
    })();

    syncDefaultVatRateToSettings();
    return inserted;
  } catch (_) {
    return false;
  }
}

function readSystemFallbackVatRate() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'default_vat_rate'").get();
    if (row) {
      const check = validateVatRateValue(row.value);
      if (check.valid) return check.value;
    }
  } catch (_) {}
  return 8;
}

function resolveDefaultVatRate({ policyId, policyCode, customerOrId, effectiveAt, strictPolicy = false } = {}) {
  ensureVatPoliciesSeeded();

  const tsCheck = parseEffectiveTimestamp(effectiveAt, { required: false });
  if (!tsCheck.valid) {
    throw makeBadRequestError(tsCheck.error);
  }
  const effectiveMs = tsCheck.ms;
  const effectiveIso = tsCheck.iso;

  let selectedPolicy = null;
  let policySource = 'DEFAULT';
  let isCustomerSpecific = false;

  const trimmedPolicyId = policyId !== undefined && policyId !== null ? String(policyId).trim() : '';
  const trimmedPolicyCode = policyCode !== undefined && policyCode !== null ? String(policyCode).trim().toUpperCase() : '';

  if (trimmedPolicyId || trimmedPolicyCode) {
    const explicitRow = trimmedPolicyId
      ? db.prepare('SELECT * FROM vat_policies WHERE id = ?').get(trimmedPolicyId)
      : db.prepare('SELECT * FROM vat_policies WHERE UPPER(code) = ?').get(trimmedPolicyCode);

    if (!explicitRow || Number(explicitRow.is_active) !== 1) {
      if (strictPolicy) {
        throw makeBadRequestError('Chính sách VAT không tồn tại hoặc đã ngừng áp dụng');
      }
    } else {
      selectedPolicy = explicitRow;
      policySource = 'EXPLICIT';
      isCustomerSpecific = false;
    }
  }

  if (!selectedPolicy) {
    let custPolicyId = null;
    if (customerOrId && typeof customerOrId === 'object') {
      if (customerOrId.vat_policy_id !== undefined) {
        custPolicyId = customerOrId.vat_policy_id;
      } else if (customerOrId.id) {
        const custRow = db.prepare('SELECT vat_policy_id FROM customers WHERE id = ?').get(String(customerOrId.id).trim());
        custPolicyId = custRow?.vat_policy_id || null;
      }
    } else if (typeof customerOrId === 'string' && customerOrId.trim()) {
      const custRow = db.prepare('SELECT vat_policy_id FROM customers WHERE id = ?').get(customerOrId.trim());
      custPolicyId = custRow?.vat_policy_id || null;
    }

    if (custPolicyId && String(custPolicyId).trim()) {
      const custPolicyRow = db.prepare('SELECT * FROM vat_policies WHERE id = ? AND is_active = 1').get(String(custPolicyId).trim());
      if (custPolicyRow) {
        selectedPolicy = custPolicyRow;
        policySource = 'CUSTOMER';
        isCustomerSpecific = true;
      }
    }
  }

  if (!selectedPolicy) {
    const defRow = db.prepare(`
      SELECT * FROM vat_policies
      WHERE is_active = 1 AND is_default = 1
      ORDER BY sort_order ASC, created_at ASC
      LIMIT 1
    `).get() || db.prepare(`
      SELECT * FROM vat_policies
      WHERE is_active = 1
      ORDER BY sort_order ASC, created_at ASC
      LIMIT 1
    `).get();

    if (defRow) {
      selectedPolicy = defRow;
      policySource = 'DEFAULT';
      isCustomerSpecific = false;
    }
  }

  if (!selectedPolicy) {
    return {
      vat_rate: readSystemFallbackVatRate(),
      policy_id: null,
      policy_code: null,
      policy_name: 'Mặc định hệ thống',
      policy_source: 'SYSTEM_FALLBACK',
      is_customer_specific: false,
      match_type: 'SYSTEM_FALLBACK',
      matched_rule: null,
      effective_at: effectiveIso,
      effective_at_ms: effectiveMs
    };
  }

  const activeRules = db.prepare('SELECT * FROM vat_policy_rules WHERE policy_id = ? AND is_active = 1').all(selectedPolicy.id);
  const evalRes = evaluatePolicyRulesInMemory(selectedPolicy, activeRules, effectiveMs);

  return {
    vat_rate: evalRes.vat_rate,
    policy_id: selectedPolicy.id,
    policy_code: String(selectedPolicy.code || '').trim().toUpperCase(),
    policy_name: String(selectedPolicy.name || '').trim(),
    policy_source: policySource,
    is_customer_specific: isCustomerSpecific,
    match_type: evalRes.match_type,
    matched_rule: evalRes.matched_rule,
    effective_at: effectiveIso,
    effective_at_ms: effectiveMs
  };
}

function resolveVatPoliciesMapForCustomers(policyIds = [], effectiveAt = undefined) {
  ensureVatPoliciesSeeded();
  const tsCheck = parseEffectiveTimestamp(effectiveAt, { required: false });
  if (!tsCheck.valid) throw makeBadRequestError(tsCheck.error);
  const effectiveMs = tsCheck.ms;
  const effectiveIso = tsCheck.iso;

  let policies = [];
  let rules = [];
  try {
    policies = db.prepare(`
      SELECT * FROM vat_policies
      ORDER BY is_default DESC, is_active DESC, sort_order ASC, created_at ASC
    `).all();
    rules = db.prepare('SELECT * FROM vat_policy_rules WHERE is_active = 1').all();
  } catch (_) {
    policies = [];
    rules = [];
  }

  const rulesByPolicy = new Map();
  for (const r of rules) {
    if (!rulesByPolicy.has(r.policy_id)) rulesByPolicy.set(r.policy_id, []);
    rulesByPolicy.get(r.policy_id).push(r);
  }

  const defaultRow = policies.find(p => Number(p.is_active) === 1 && Number(p.is_default) === 1)
    || policies.find(p => Number(p.is_active) === 1)
    || null;

  const defaultResolution = defaultRow
    ? (() => {
        const evalRes = evaluatePolicyRulesInMemory(defaultRow, rulesByPolicy.get(defaultRow.id) || [], effectiveMs);
        return {
          vat_rate: evalRes.vat_rate,
          policy_id: defaultRow.id,
          policy_code: String(defaultRow.code || '').trim().toUpperCase(),
          policy_name: String(defaultRow.name || '').trim(),
          policy_source: 'DEFAULT',
          is_customer_specific: false,
          match_type: evalRes.match_type,
          matched_rule: evalRes.matched_rule,
          effective_at: effectiveIso,
          effective_at_ms: effectiveMs
        };
      })()
    : {
        vat_rate: readSystemFallbackVatRate(),
        policy_id: null,
        policy_code: null,
        policy_name: 'Mặc định hệ thống',
        policy_source: 'SYSTEM_FALLBACK',
        is_customer_specific: false,
        match_type: 'SYSTEM_FALLBACK',
        matched_rule: null,
        effective_at: effectiveIso,
        effective_at_ms: effectiveMs
      };

  const rawById = new Map();
  const selectedById = new Map();
  for (const p of policies) {
    rawById.set(p.id, p);
    const evalRes = evaluatePolicyRulesInMemory(p, rulesByPolicy.get(p.id) || [], effectiveMs);
    selectedById.set(p.id, normalizePolicyDto(p, {
      current_resolved: {
        ...evalRes,
        effective_at: effectiveIso,
        effective_at_ms: effectiveMs
      }
    }));
  }

  const resolvedById = new Map();
  const uniqueIds = new Set((Array.isArray(policyIds) ? policyIds : []).filter(Boolean).map(id => String(id).trim()));
  for (const id of uniqueIds) {
    const p = rawById.get(id);
    if (p && Number(p.is_active) === 1) {
      const evalRes = evaluatePolicyRulesInMemory(p, rulesByPolicy.get(p.id) || [], effectiveMs);
      resolvedById.set(id, {
        vat_rate: evalRes.vat_rate,
        policy_id: p.id,
        policy_code: String(p.code || '').trim().toUpperCase(),
        policy_name: String(p.name || '').trim(),
        policy_source: 'CUSTOMER',
        is_customer_specific: true,
        match_type: evalRes.match_type,
        matched_rule: evalRes.matched_rule,
        effective_at: effectiveIso,
        effective_at_ms: effectiveMs
      });
    } else {
      resolvedById.set(id, defaultResolution);
    }
  }

  return {
    defaultPolicy: defaultRow ? normalizePolicyDto(defaultRow) : null,
    defaultResolution,
    selectedById,
    resolvedById,
    getSelected(policyId) {
      if (!policyId) return null;
      return selectedById.get(String(policyId).trim()) || null;
    },
    getResolved(policyId) {
      if (!policyId) return defaultResolution;
      const key = String(policyId).trim();
      if (resolvedById.has(key)) return resolvedById.get(key);
      const p = rawById.get(key);
      if (p && Number(p.is_active) === 1) {
        const evalRes = evaluatePolicyRulesInMemory(p, rulesByPolicy.get(p.id) || [], effectiveMs);
        return {
          vat_rate: evalRes.vat_rate,
          policy_id: p.id,
          policy_code: String(p.code || '').trim().toUpperCase(),
          policy_name: String(p.name || '').trim(),
          policy_source: 'CUSTOMER',
          is_customer_specific: true,
          match_type: evalRes.match_type,
          matched_rule: evalRes.matched_rule,
          effective_at: effectiveIso,
          effective_at_ms: effectiveMs
        };
      }
      return defaultResolution;
    }
  };
}

function sortRulesList(rules) {
  return [...rules].sort((a, b) => {
    const activeDiff = (Number(b.is_active) || 0) - (Number(a.is_active) || 0);
    if (activeDiff !== 0) return activeDiff;
    const prioDiff = (Number(b.priority) || 0) - (Number(a.priority) || 0);
    if (prioDiff !== 0) return prioDiff;
    const aFrom = getRuleBoundMs(a, 'effective_from');
    const bFrom = getRuleBoundMs(b, 'effective_from');
    const aVal = aFrom === null ? -Infinity : aFrom;
    const bVal = bFrom === null ? -Infinity : bFrom;
    if (bVal !== aVal) return bVal - aVal;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

function listVatPolicies({ activeOnly = false, includeRules = true, withCounts = false, effectiveAt = undefined } = {}) {
  ensureVatPoliciesSeeded();

  const tsCheck = parseEffectiveTimestamp(effectiveAt, { required: false });
  if (!tsCheck.valid) throw makeBadRequestError(tsCheck.error);
  const effectiveMs = tsCheck.ms;
  const effectiveIso = tsCheck.iso;

  const where = activeOnly ? 'WHERE is_active = 1' : '';
  const policies = db.prepare(`
    SELECT * FROM vat_policies
    ${where}
    ORDER BY is_default DESC, is_active DESC, sort_order ASC, created_at ASC
  `).all();

  const ruleWhere = activeOnly ? 'WHERE is_active = 1' : '';
  const allRules = db.prepare(`SELECT * FROM vat_policy_rules ${ruleWhere}`).all();
  const rulesByPolicy = new Map();
  for (const r of allRules) {
    if (!rulesByPolicy.has(r.policy_id)) rulesByPolicy.set(r.policy_id, []);
    rulesByPolicy.get(r.policy_id).push(r);
  }

  const countsMap = new Map();
  if (withCounts) {
    try {
      db.prepare(`
        SELECT vat_policy_id, COUNT(*) AS cnt
        FROM customers
        WHERE vat_policy_id IS NOT NULL AND vat_policy_id != ''
        GROUP BY vat_policy_id
      `).all().forEach(r => countsMap.set(r.vat_policy_id, Number(r.cnt) || 0));
    } catch (_) {}
  }

  return policies.map(p => {
    const rawRules = sortRulesList(rulesByPolicy.get(p.id) || []);
    const activeRules = rawRules.filter(r => Number(r.is_active) === 1);
    const evalRes = evaluatePolicyRulesInMemory(p, activeRules, effectiveMs);
    const extra = {
      current_resolved: {
        ...evalRes,
        effective_at: effectiveIso,
        effective_at_ms: effectiveMs
      }
    };
    if (includeRules) {
      extra.rules = rawRules.map(normalizeRuleDto);
    }
    if (withCounts) {
      extra.assigned_customers_count = countsMap.get(p.id) || 0;
    }
    return normalizePolicyDto(p, extra);
  });
}

function getVatPolicyById(id, { includeRules = true, withCounts = false, effectiveAt = undefined } = {}) {
  ensureVatPoliciesSeeded();
  if (!id || !String(id).trim()) return null;

  const tsCheck = parseEffectiveTimestamp(effectiveAt, { required: false });
  if (!tsCheck.valid) throw makeBadRequestError(tsCheck.error);
  const effectiveMs = tsCheck.ms;
  const effectiveIso = tsCheck.iso;

  const row = db.prepare('SELECT * FROM vat_policies WHERE id = ?').get(String(id).trim());
  if (!row) return null;

  const rawRules = sortRulesList(db.prepare('SELECT * FROM vat_policy_rules WHERE policy_id = ?').all(row.id));
  const activeRules = rawRules.filter(r => Number(r.is_active) === 1);
  const evalRes = evaluatePolicyRulesInMemory(row, activeRules, effectiveMs);

  const extra = {
    current_resolved: {
      ...evalRes,
      effective_at: effectiveIso,
      effective_at_ms: effectiveMs
    }
  };
  if (includeRules) {
    extra.rules = rawRules.map(normalizeRuleDto);
  }
  if (withCounts) {
    const cntRow = db.prepare('SELECT COUNT(*) AS cnt FROM customers WHERE vat_policy_id = ?').get(row.id);
    extra.assigned_customers_count = Number(cntRow?.cnt) || 0;
  }
  return normalizePolicyDto(row, extra);
}

function parseBooleanFlag(val, defaultVal) {
  if (val === undefined) return defaultVal;
  return Boolean(val === true || val === 1 || val === '1' || val === 'true');
}

function validatePolicyPayload(payload = {}, { partial = false, existing = null, excludeId = null } = {}) {
  const src = payload && typeof payload === 'object' ? payload : {};

  let code;
  if (src.code !== undefined) {
    code = String(src.code ?? '').trim().toUpperCase();
  } else if (partial && existing) {
    code = String(existing.code || '').trim().toUpperCase();
  } else {
    code = '';
  }
  if (!/^[A-Z0-9_-]{2,32}$/.test(code)) {
    return { valid: false, error: 'Mã chính sách VAT phải gồm 2–32 ký tự chữ hoa, số, "_" hoặc "-"' };
  }

  const name = (src.name !== undefined)
    ? String(src.name ?? '').trim()
    : (partial && existing ? String(existing.name || '').trim() : '');
  if (!name) {
    return { valid: false, error: 'Tên chính sách VAT không được để trống' };
  }

  const description = (src.description !== undefined)
    ? String(src.description ?? '').trim()
    : (partial && existing ? String(existing.description || '').trim() : '');

  let fallbackRate;
  if (src.fallback_rate !== undefined) {
    const rateCheck = validateVatRateValue(src.fallback_rate, 'Thuế suất mặc định (fallback %)');
    if (!rateCheck.valid) return rateCheck;
    fallbackRate = rateCheck.value;
  } else if (partial && existing) {
    fallbackRate = roundVatRate(existing.fallback_rate);
  } else {
    return { valid: false, error: 'Thuế suất mặc định (fallback_rate) không được để trống' };
  }

  const isActive = parseBooleanFlag(src.is_active, partial && existing ? Boolean(Number(existing.is_active)) : true);
  const isDefault = parseBooleanFlag(src.is_default, partial && existing ? Boolean(Number(existing.is_default)) : false);

  if (isDefault && !isActive) {
    return { valid: false, error: 'Không thể đặt chính sách ngừng áp dụng làm mặc định' };
  }

  const sortOrder = (src.sort_order !== undefined && src.sort_order !== null && src.sort_order !== '')
    ? (parseInt(src.sort_order, 10) || 0)
    : (partial && existing ? (Number(existing.sort_order) || 0) : 0);

  const dup = excludeId
    ? db.prepare('SELECT id FROM vat_policies WHERE UPPER(code) = ? AND id != ? LIMIT 1').get(code, excludeId)
    : db.prepare('SELECT id FROM vat_policies WHERE UPPER(code) = ? LIMIT 1').get(code);
  if (dup) {
    return { valid: false, error: `Mã chính sách VAT '${code}' đã tồn tại` };
  }

  return {
    valid: true,
    data: {
      code,
      name,
      description,
      fallback_rate: fallbackRate,
      is_default: isDefault,
      is_active: isActive,
      sort_order: sortOrder
    }
  };
}

function validateRulePayload(payload = {}, { partial = false, existing = null } = {}) {
  const src = payload && typeof payload === 'object' ? payload : {};

  let vatRate;
  if (src.vat_rate !== undefined) {
    const rateCheck = validateVatRateValue(src.vat_rate, 'Thuế suất VAT (%)');
    if (!rateCheck.valid) return rateCheck;
    vatRate = rateCheck.value;
  } else if (partial && existing) {
    vatRate = roundVatRate(existing.vat_rate);
  } else {
    return { valid: false, error: 'Thuế suất VAT (%) của quy tắc không được để trống' };
  }

  let effectiveFrom = null;
  let effectiveFromMs = null;
  if (src.effective_from !== undefined) {
    if (src.effective_from === null || (typeof src.effective_from === 'string' && src.effective_from.trim() === '')) {
      effectiveFrom = null;
      effectiveFromMs = null;
    } else {
      const parsedFrom = parseEffectiveTimestamp(src.effective_from, { required: true });
      if (!parsedFrom.valid) return parsedFrom;
      effectiveFrom = parsedFrom.iso;
      effectiveFromMs = parsedFrom.ms;
    }
  } else if (partial && existing) {
    effectiveFromMs = getRuleBoundMs(existing, 'effective_from');
    effectiveFrom = effectiveFromMs !== null ? (existing.effective_from || formatVietnamIso(effectiveFromMs)) : null;
  }

  let effectiveTo = null;
  let effectiveToMs = null;
  if (src.effective_to !== undefined) {
    if (src.effective_to === null || (typeof src.effective_to === 'string' && src.effective_to.trim() === '')) {
      effectiveTo = null;
      effectiveToMs = null;
    } else {
      const parsedTo = parseEffectiveTimestamp(src.effective_to, { required: true });
      if (!parsedTo.valid) return parsedTo;
      effectiveTo = parsedTo.iso;
      effectiveToMs = parsedTo.ms;
    }
  } else if (partial && existing) {
    effectiveToMs = getRuleBoundMs(existing, 'effective_to');
    effectiveTo = effectiveToMs !== null ? (existing.effective_to || formatVietnamIso(effectiveToMs)) : null;
  }

  if (effectiveFromMs !== null && effectiveToMs !== null && effectiveFromMs >= effectiveToMs) {
    return { valid: false, error: 'Thời điểm bắt đầu (effective_from) phải nhỏ hơn thời điểm kết thúc (effective_to)' };
  }

  const name = (src.name !== undefined)
    ? String(src.name ?? '').trim()
    : (partial && existing ? String(existing.name || '').trim() : '');
  const note = (src.note !== undefined)
    ? String(src.note ?? '').trim()
    : (partial && existing ? String(existing.note || '').trim() : '');

  let priority = 0;
  if (src.priority !== undefined && src.priority !== null && src.priority !== '') {
    const pNum = Number(src.priority);
    if (!Number.isFinite(pNum)) {
      return { valid: false, error: 'Độ ưu tiên (priority) phải là số nguyên hợp lệ' };
    }
    priority = Math.trunc(pNum);
  } else if (partial && existing) {
    priority = Number(existing.priority) || 0;
  }

  const isActive = parseBooleanFlag(src.is_active, partial && existing ? Boolean(Number(existing.is_active)) : true);

  return {
    valid: true,
    data: {
      name,
      vat_rate: vatRate,
      effective_from: effectiveFrom,
      effective_to: effectiveTo,
      effective_from_ms: effectiveFromMs,
      effective_to_ms: effectiveToMs,
      priority,
      is_active: isActive,
      note
    }
  };
}

function createVatPolicy(payload = {}) {
  ensureVatPoliciesSeeded();
  const check = validatePolicyPayload(payload, { partial: false });
  if (!check.valid) throw makeBadRequestError(check.error);

  const data = check.data;

  const validatedRules = [];
  if (payload.rules !== undefined) {
    if (!Array.isArray(payload.rules)) {
      throw makeBadRequestError('Danh sách quy tắc (rules) phải là một mảng');
    }
    for (const rawRule of payload.rules) {
      const rCheck = validateRulePayload(rawRule, { partial: false });
      if (!rCheck.valid) throw makeBadRequestError(rCheck.error);
      validatedRules.push(rCheck.data);
    }
  }

  const policyId = `vp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  db.transaction(() => {
    const activeCount = db.prepare('SELECT COUNT(*) AS c FROM vat_policies WHERE is_active = 1').get().c || 0;
    let shouldBeDefault = data.is_default;
    if (activeCount === 0) {
      if (!data.is_active) {
        throw makeBadRequestError('Hệ thống phải có ít nhất 1 chính sách VAT đang hoạt động');
      }
      shouldBeDefault = true;
    }

    if (shouldBeDefault) {
      db.prepare('UPDATE vat_policies SET is_default = 0 WHERE is_default = 1').run();
    }

    db.prepare(`
      INSERT INTO vat_policies (
        id, code, name, description, fallback_rate, is_default, is_active, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      policyId,
      data.code,
      data.name,
      data.description,
      data.fallback_rate,
      shouldBeDefault ? 1 : 0,
      data.is_active ? 1 : 0,
      data.sort_order
    );

    const insRule = db.prepare(`
      INSERT INTO vat_policy_rules (
        id, policy_id, name, vat_rate, effective_from, effective_to,
        effective_from_ms, effective_to_ms, priority, is_active, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (let i = 0; i < validatedRules.length; i++) {
      const r = validatedRules[i];
      const ruleId = `vpr_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`;
      insRule.run(
        ruleId,
        policyId,
        r.name,
        r.vat_rate,
        r.effective_from,
        r.effective_to,
        r.effective_from_ms,
        r.effective_to_ms,
        r.priority,
        r.is_active ? 1 : 0,
        r.note
      );
    }

    if (shouldBeDefault && data.is_active) {
      syncDefaultVatRateToSettings();
    }
  })();

  return getVatPolicyById(policyId, { includeRules: true, withCounts: true });
}

function updateVatPolicy(id, payload = {}) {
  ensureVatPoliciesSeeded();
  const existing = db.prepare('SELECT * FROM vat_policies WHERE id = ?').get(id);
  if (!existing) return null;

  const check = validatePolicyPayload(payload, {
    partial: true,
    existing,
    excludeId: id
  });
  if (!check.valid) throw makeBadRequestError(check.error);

  const data = check.data;
  const wasDefault = Number(existing.is_default) === 1;
  const wasActive = Number(existing.is_active) === 1;

  if (wasDefault && !data.is_active) {
    throw makeBadRequestError('Không thể tạm ngưng chính sách VAT mặc định. Vui lòng chọn chính sách khác làm mặc định trước.');
  }
  if (wasDefault && payload.is_default !== undefined && !data.is_default) {
    throw makeBadRequestError('Không thể bỏ trạng thái mặc định trực tiếp. Vui lòng chọn chính sách khác làm mặc định.');
  }
  if (wasActive && !data.is_active) {
    const otherActive = db.prepare('SELECT COUNT(*) AS c FROM vat_policies WHERE is_active = 1 AND id != ?').get(id).c || 0;
    if (otherActive === 0) {
      throw makeBadRequestError('Không thể tạm ngưng chính sách VAT đang hoạt động cuối cùng.');
    }
  }

  db.transaction(() => {
    if (data.is_default) {
      db.prepare('UPDATE vat_policies SET is_default = 0 WHERE is_default = 1 AND id != ?').run(id);
    }

    db.prepare(`
      UPDATE vat_policies
      SET code = ?, name = ?, description = ?, fallback_rate = ?,
          is_default = ?, is_active = ?, sort_order = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      data.code,
      data.name,
      data.description,
      data.fallback_rate,
      data.is_default ? 1 : 0,
      data.is_active ? 1 : 0,
      data.sort_order,
      id
    );

    if (data.is_default && data.is_active) {
      syncDefaultVatRateToSettings();
    }
  })();

  return getVatPolicyById(id, { includeRules: true, withCounts: true });
}

function setDefaultVatPolicy(id) {
  ensureVatPoliciesSeeded();
  const existing = db.prepare('SELECT * FROM vat_policies WHERE id = ?').get(id);
  if (!existing) return null;

  if (Number(existing.is_active) !== 1) {
    throw makeBadRequestError('Không thể đặt chính sách ngừng áp dụng làm mặc định. Vui lòng kích hoạt chính sách trước.');
  }

  db.transaction(() => {
    db.prepare('UPDATE vat_policies SET is_default = 0 WHERE is_default = 1').run();
    db.prepare(`
      UPDATE vat_policies
      SET is_default = 1, is_active = 1, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(id);
    syncDefaultVatRateToSettings();
  })();

  return getVatPolicyById(id, { includeRules: true, withCounts: true });
}

function deleteVatPolicy(id) {
  ensureVatPoliciesSeeded();
  const existing = db.prepare('SELECT * FROM vat_policies WHERE id = ?').get(id);
  if (!existing) return null;

  if (Number(existing.is_default) === 1) {
    throw makeBadRequestError('Không thể xóa chính sách VAT mặc định. Vui lòng chọn chính sách khác làm mặc định trước.');
  }

  if (Number(existing.is_active) === 1) {
    const otherActive = db.prepare('SELECT COUNT(*) AS c FROM vat_policies WHERE is_active = 1 AND id != ?').get(id).c || 0;
    if (otherActive === 0) {
      throw makeBadRequestError('Không thể xóa chính sách VAT đang hoạt động cuối cùng.');
    }
  }

  let unassignedCustomersCount = 0;
  db.transaction(() => {
    const custRes = db.prepare('UPDATE customers SET vat_policy_id = NULL WHERE vat_policy_id = ?').run(id);
    unassignedCustomersCount = Number(custRes.changes) || 0;
    db.prepare('UPDATE orders SET vat_policy_id = NULL WHERE vat_policy_id = ?').run(id);
    db.prepare('DELETE FROM vat_policy_rules WHERE policy_id = ?').run(id);
    db.prepare('DELETE FROM vat_policies WHERE id = ?').run(id);
  })();

  return {
    deleted: normalizePolicyDto(existing),
    unassigned_customers_count: unassignedCustomersCount
  };
}

function createVatPolicyRule(policyId, payload = {}) {
  ensureVatPoliciesSeeded();
  const policy = db.prepare('SELECT * FROM vat_policies WHERE id = ?').get(policyId);
  if (!policy) return null;

  const check = validateRulePayload(payload, { partial: false });
  if (!check.valid) throw makeBadRequestError(check.error);

  const data = check.data;
  const ruleId = `vpr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  let createdRule = null;
  db.transaction(() => {
    db.prepare(`
      INSERT INTO vat_policy_rules (
        id, policy_id, name, vat_rate, effective_from, effective_to,
        effective_from_ms, effective_to_ms, priority, is_active, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ruleId,
      policyId,
      data.name,
      data.vat_rate,
      data.effective_from,
      data.effective_to,
      data.effective_from_ms,
      data.effective_to_ms,
      data.priority,
      data.is_active ? 1 : 0,
      data.note
    );

    createdRule = db.prepare('SELECT * FROM vat_policy_rules WHERE id = ?').get(ruleId);
    if (Number(policy.is_default) === 1 && Number(policy.is_active) === 1) {
      syncDefaultVatRateToSettings();
    }
  })();

  return {
    rule: normalizeRuleDto(createdRule),
    policy: getVatPolicyById(policyId, { includeRules: true, withCounts: true })
  };
}

function updateVatPolicyRule(policyId, ruleId, payload = {}) {
  ensureVatPoliciesSeeded();
  const policy = db.prepare('SELECT * FROM vat_policies WHERE id = ?').get(policyId);
  if (!policy) return null;

  const existing = db.prepare('SELECT * FROM vat_policy_rules WHERE id = ?').get(ruleId);
  if (!existing || existing.policy_id !== policyId) return null;

  const check = validateRulePayload(payload, { partial: true, existing });
  if (!check.valid) throw makeBadRequestError(check.error);

  const data = check.data;
  let updatedRule = null;
  db.transaction(() => {
    db.prepare(`
      UPDATE vat_policy_rules
      SET name = ?, vat_rate = ?, effective_from = ?, effective_to = ?,
          effective_from_ms = ?, effective_to_ms = ?, priority = ?,
          is_active = ?, note = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND policy_id = ?
    `).run(
      data.name,
      data.vat_rate,
      data.effective_from,
      data.effective_to,
      data.effective_from_ms,
      data.effective_to_ms,
      data.priority,
      data.is_active ? 1 : 0,
      data.note,
      ruleId,
      policyId
    );

    updatedRule = db.prepare('SELECT * FROM vat_policy_rules WHERE id = ?').get(ruleId);
    if (Number(policy.is_default) === 1 && Number(policy.is_active) === 1) {
      syncDefaultVatRateToSettings();
    }
  })();

  return {
    rule: normalizeRuleDto(updatedRule),
    policy: getVatPolicyById(policyId, { includeRules: true, withCounts: true })
  };
}

function deleteVatPolicyRule(policyId, ruleId) {
  ensureVatPoliciesSeeded();
  const policy = db.prepare('SELECT * FROM vat_policies WHERE id = ?').get(policyId);
  if (!policy) return null;

  const existing = db.prepare('SELECT * FROM vat_policy_rules WHERE id = ?').get(ruleId);
  if (!existing || existing.policy_id !== policyId) return null;

  db.transaction(() => {
    db.prepare('DELETE FROM vat_policy_rules WHERE id = ? AND policy_id = ?').run(ruleId, policyId);
    if (Number(policy.is_default) === 1 && Number(policy.is_active) === 1) {
      syncDefaultVatRateToSettings();
    }
  })();

  return {
    deleted: normalizeRuleDto(existing),
    policy: getVatPolicyById(policyId, { includeRules: true, withCounts: true })
  };
}

ensureVatPoliciesSeeded();

module.exports = {
  parseEffectiveTimestamp,
  formatVietnamIso,
  roundVatRate,
  ensureVatPoliciesSeeded,
  resolveDefaultVatRate,
  resolveVatPoliciesMapForCustomers,
  listVatPolicies,
  getVatPolicyById,
  createVatPolicy,
  updateVatPolicy,
  setDefaultVatPolicy,
  deleteVatPolicy,
  createVatPolicyRule,
  updateVatPolicyRule,
  deleteVatPolicyRule,
  evaluatePolicyRulesInMemory
};
