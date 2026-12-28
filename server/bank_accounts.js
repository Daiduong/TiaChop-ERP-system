const { db } = require('./db');

const KNOWN_VIETQR_CODES = new Set([
  'VCB', 'TCB', 'MB', 'ACB', 'BIDV', 'ICB', 'VPB', 'TPB', 'STB', 'VBA',
  'HDB', 'VIB', 'SHB', 'OCB', 'EIB', 'MSB', 'SEAB', 'NAB', 'LPB',
  'CAKE', 'TIMO', 'VAB', 'PVCB', 'BAB', 'KLB', 'SHBVN', 'WVN'
]);

const BANK_CODE_MAP = [
  [/shbvn|shinhan/i, 'SHBVN'],
  [/wooribank|\bwvn\b|woori/i, 'WVN'],
  [/pvcombank|\bpvcb\b|pvcom/i, 'PVCB'],
  [/vietabank|\bvab\b|viet\s*a\b/i, 'VAB'],
  [/bacabank|\bbab\b|bac\s*a\b/i, 'BAB'],
  [/kienlongbank|\bklb\b|kien\s*long/i, 'KLB'],
  [/\bcake\b/i, 'CAKE'],
  [/\btimo\b/i, 'TIMO'],
  [/vietcombank|\bvcb\b/i, 'VCB'],
  [/techcombank|\btcb\b/i, 'TCB'],
  [/mbbank|\bmb\b|quan\s*doi/i, 'MB'],
  [/\bacb\b|a\s*chau/i, 'ACB'],
  [/\bbidv\b|dau\s*tu\s*va\s*phat\s*trien/i, 'BIDV'],
  [/vietinbank|\bicb\b|cong\s*thuong/i, 'ICB'],
  [/vpbank|\bvpb\b|viet\s*nam\s*thinh\s*vuong/i, 'VPB'],
  [/tpbank|\btpb\b|tien\s*phong/i, 'TPB'],
  [/sacombank|\bstb\b|sai\s*gon\s*thuong\s*tin/i, 'STB'],
  [/agribank|\bvba\b|nong\s*nghiep/i, 'VBA'],
  [/hdbank|\bhdb\b/i, 'HDB'],
  [/\bvib\b|quoc\s*te/i, 'VIB'],
  [/\bshb\b|sai\s*gon\s*ha\s*noi/i, 'SHB'],
  [/\bocb\b|phuong\s*dong/i, 'OCB'],
  [/eximbank|\beib\b|xuat\s*nhap\s*khau/i, 'EIB'],
  [/\bmsb\b|hang\s*hai/i, 'MSB'],
  [/seabank|\bseab\b|dong\s*nam\s*a/i, 'SEAB'],
  [/nam\s*a|\bnab\b/i, 'NAB'],
  [/lienviet|lpbank|\blpb\b|loc\s*phat/i, 'LPB']
];

function stripVietnameseDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function resolveVietQrBankCode(bankName) {
  const raw = String(bankName || '').trim();
  if (!raw) return 'VCB';
  const upper = raw.toUpperCase();
  if (KNOWN_VIETQR_CODES.has(upper)) return upper;

  const normalized = stripVietnameseDiacritics(raw);
  for (const [re, code] of BANK_CODE_MAP) {
    if (re.test(normalized)) return code;
  }
  return 'VCB';
}

function normalizeAccountNo(accountNo) {
  return String(accountNo || '').replace(/\s+/g, '');
}

function normalizeBankAccountDto(row, extra = {}) {
  if (!row) return null;
  const bankName = String(row.bank_name || '').trim();
  const bankCode = String(row.bank_code || resolveVietQrBankCode(bankName)).trim().toUpperCase();
  const dto = {
    id: row.id ?? null,
    bank_name: bankName,
    bank_code: bankCode,
    account_no: normalizeAccountNo(row.account_no),
    account_holder: String(row.account_holder || '').trim(),
    branch: String(row.branch || '').trim(),
    label: String(row.label || '').trim(),
    is_default: Boolean(Number(row.is_default)),
    is_active: row.is_active === undefined ? true : Boolean(Number(row.is_active))
  };
  return { ...dto, ...extra };
}

function readLegacySettingsBankMap() {
  try {
    const rows = db.prepare(`
      SELECT key, value FROM settings
      WHERE key IN ('bank_name', 'bank_account', 'bank_holder', 'company_name')
    `).all();
    const map = {};
    rows.forEach(r => { map[r.key] = r.value; });
    return map;
  } catch (_) {
    return {};
  }
}

function getLegacySettingsBankAccount() {
  const map = readLegacySettingsBankMap();
  const bankName = String(map.bank_name || 'Vietcombank').trim() || 'Vietcombank';
  const accountNo = normalizeAccountNo(map.bank_account || '');
  const accountHolder = String(map.bank_holder || map.company_name || 'CÔNG TY TNHH TM DV IN TIA CHỚP').trim();
  return {
    id: null,
    bank_name: bankName,
    bank_code: resolveVietQrBankCode(bankName),
    account_no: accountNo,
    account_holder: accountHolder,
    branch: '',
    label: '',
    is_default: true,
    is_active: true,
    source: 'LEGACY_SETTINGS',
    is_customer_specific: false
  };
}

function ensureCompanyBankAccountsSeeded() {
  try {
    const countRow = db.prepare('SELECT COUNT(*) AS c FROM company_bank_accounts').get();
    if (!countRow || Number(countRow.c) > 0) return false;

    const map = readLegacySettingsBankMap();
    const accountNo = normalizeAccountNo(map.bank_account || '');
    if (!accountNo) return false;

    const bankName = String(map.bank_name || 'Vietcombank').trim() || 'Vietcombank';
    const bankCode = resolveVietQrBankCode(bankName);
    const accountHolder = String(map.bank_holder || map.company_name || 'CÔNG TY TNHH TM DV IN TIA CHỚP').trim();

    db.prepare(`
      INSERT OR IGNORE INTO company_bank_accounts (
        id, bank_name, bank_code, account_no, account_holder,
        branch, label, note, is_default, is_active, sort_order
      ) VALUES (?, ?, ?, ?, ?, '', ?, '', 1, 1, 0)
    `).run('cba_default', bankName, bankCode, accountNo, accountHolder, 'Tài khoản mặc định');
    return true;
  } catch (_) {
    return false;
  }
}

function syncDefaultBankAccountToSettings(account) {
  if (!account) return;
  const bankName = String(account.bank_name || '').trim();
  const accountNo = normalizeAccountNo(account.account_no ?? account.bank_account ?? '');
  const accountHolder = String(account.account_holder ?? account.bank_holder ?? '').trim();
  if (!bankName || !accountNo || !accountHolder) return;

  try {
    const upsert = db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    upsert.run('bank_name', bankName);
    upsert.run('bank_account', accountNo);
    upsert.run('bank_holder', accountHolder);
  } catch (_) {
    // settings table might not exist in isolated unit tests before admin.js is loaded
  }
}

function getDefaultCompanyBankAccount() {
  ensureCompanyBankAccountsSeeded();
  try {
    const defRow = db.prepare(`
      SELECT * FROM company_bank_accounts
      WHERE is_active = 1 AND is_default = 1
      ORDER BY sort_order ASC, created_at ASC
      LIMIT 1
    `).get();
    if (defRow) {
      return normalizeBankAccountDto(defRow, {
        source: 'DEFAULT',
        is_customer_specific: false
      });
    }

    const fallbackActive = db.prepare(`
      SELECT * FROM company_bank_accounts
      WHERE is_active = 1
      ORDER BY sort_order ASC, created_at ASC
      LIMIT 1
    `).get();
    if (fallbackActive) {
      return normalizeBankAccountDto(fallbackActive, {
        source: 'DEFAULT',
        is_customer_specific: false
      });
    }
  } catch (_) {}

  return getLegacySettingsBankAccount();
}

function resolveCustomerBankAccount(customerOrId, opts = {}) {
  ensureCompanyBankAccountsSeeded();

  try {
    // 1. Explicit override
    if (opts && opts.explicitBankAccountId) {
      const explicitRow = db.prepare(`
        SELECT * FROM company_bank_accounts
        WHERE id = ? AND is_active = 1
      `).get(String(opts.explicitBankAccountId).trim());
      if (explicitRow) {
        return normalizeBankAccountDto(explicitRow, {
          source: 'EXPLICIT',
          is_customer_specific: false
        });
      }
    }

    // 2. Customer-specific active account
    let bankAccountId = null;
    if (customerOrId && typeof customerOrId === 'object') {
      if (customerOrId.bank_account_id !== undefined) {
        bankAccountId = customerOrId.bank_account_id;
      } else if (customerOrId.id) {
        const custRow = db.prepare('SELECT bank_account_id FROM customers WHERE id = ?').get(customerOrId.id);
        bankAccountId = custRow?.bank_account_id || null;
      }
    } else if (typeof customerOrId === 'string' && customerOrId.trim()) {
      const custRow = db.prepare('SELECT bank_account_id FROM customers WHERE id = ?').get(customerOrId.trim());
      bankAccountId = custRow?.bank_account_id || null;
    }

    if (bankAccountId && String(bankAccountId).trim()) {
      const custBankRow = db.prepare(`
        SELECT * FROM company_bank_accounts
        WHERE id = ? AND is_active = 1
      `).get(String(bankAccountId).trim());
      if (custBankRow) {
        return normalizeBankAccountDto(custBankRow, {
          source: 'CUSTOMER',
          is_customer_specific: true
        });
      }
    }
  } catch (_) {}

  // 3, 4, 5. Default company bank account -> defensive active -> legacy settings
  return getDefaultCompanyBankAccount();
}

function resolveBankAccountsMapForCustomers(bankAccountIds = []) {
  ensureCompanyBankAccountsSeeded();

  let rows = [];
  try {
    rows = db.prepare(`
      SELECT * FROM company_bank_accounts
      ORDER BY is_default DESC, is_active DESC, sort_order ASC, created_at ASC
    `).all();
  } catch (_) {
    rows = [];
  }

  const defaultRow = rows.find(r => Number(r.is_active) === 1 && Number(r.is_default) === 1)
    || rows.find(r => Number(r.is_active) === 1)
    || null;

  const defaultAccount = defaultRow
    ? normalizeBankAccountDto(defaultRow, { source: 'DEFAULT', is_customer_specific: false })
    : getLegacySettingsBankAccount();

  const rawById = new Map();
  const selectedById = new Map();
  for (const r of rows) {
    rawById.set(r.id, r);
    selectedById.set(r.id, normalizeBankAccountDto(r, {
      source: Number(r.is_active) === 1 ? 'CUSTOMER' : 'DEFAULT',
      is_customer_specific: Number(r.is_active) === 1
    }));
  }

  const resolvedById = new Map();
  const uniqueIds = new Set((Array.isArray(bankAccountIds) ? bankAccountIds : []).filter(Boolean).map(id => String(id).trim()));
  for (const id of uniqueIds) {
    const r = rawById.get(id);
    if (r && Number(r.is_active) === 1) {
      resolvedById.set(id, normalizeBankAccountDto(r, { source: 'CUSTOMER', is_customer_specific: true }));
    } else {
      resolvedById.set(id, defaultAccount);
    }
  }

  return {
    defaultAccount,
    selectedById,
    resolvedById,
    getSelected(bankAccountId) {
      if (!bankAccountId) return null;
      return selectedById.get(String(bankAccountId).trim()) || null;
    },
    getResolved(bankAccountId) {
      if (!bankAccountId) return defaultAccount;
      const key = String(bankAccountId).trim();
      if (resolvedById.has(key)) return resolvedById.get(key);
      const r = rawById.get(key);
      if (r && Number(r.is_active) === 1) {
        return normalizeBankAccountDto(r, { source: 'CUSTOMER', is_customer_specific: true });
      }
      return defaultAccount;
    }
  };
}

function listCompanyBankAccounts({ activeOnly = false, withCounts = false } = {}) {
  ensureCompanyBankAccountsSeeded();
  const where = activeOnly ? 'WHERE is_active = 1' : '';
  const rows = db.prepare(`
    SELECT * FROM company_bank_accounts
    ${where}
    ORDER BY is_default DESC, is_active DESC, sort_order ASC, created_at ASC
  `).all();

  const countsMap = new Map();
  if (withCounts) {
    try {
      db.prepare(`
        SELECT bank_account_id, COUNT(*) AS cnt
        FROM customers
        WHERE bank_account_id IS NOT NULL AND bank_account_id != ''
        GROUP BY bank_account_id
      `).all().forEach(r => countsMap.set(r.bank_account_id, Number(r.cnt) || 0));
    } catch (_) {}
  }

  return rows.map(r => {
    const extra = {
      note: String(r.note || '').trim(),
      sort_order: Number(r.sort_order) || 0,
      created_at: r.created_at,
      updated_at: r.updated_at
    };
    if (withCounts) {
      extra.assigned_customers_count = countsMap.get(r.id) || 0;
    }
    return normalizeBankAccountDto(r, extra);
  });
}

function validateBankAccountPayload(payload = {}, opts = {}) {
  const { partial = false, existing = null, excludeId = null, checkDuplicate = true } = opts;
  const src = payload && typeof payload === 'object' ? payload : {};

  const bankName = (src.bank_name !== undefined)
    ? String(src.bank_name ?? '').trim()
    : (partial && existing ? String(existing.bank_name || '').trim() : '');
  if (!bankName) {
    return { valid: false, error: 'Tên ngân hàng không được để trống' };
  }

  const rawAccountNo = (src.account_no !== undefined)
    ? src.account_no
    : (partial && existing ? existing.account_no : '');
  const accountNo = normalizeAccountNo(rawAccountNo);
  if (!/^[A-Za-z0-9]{4,32}$/.test(accountNo)) {
    return { valid: false, error: 'Số tài khoản phải gồm 4–32 ký tự chữ hoặc số (không chứa ký tự đặc biệt)' };
  }

  const accountHolder = (src.account_holder !== undefined)
    ? String(src.account_holder ?? '').trim()
    : (partial && existing ? String(existing.account_holder || '').trim() : '');
  if (!accountHolder) {
    return { valid: false, error: 'Tên chủ tài khoản không được để trống' };
  }

  let bankCode;
  if (src.bank_code !== undefined && String(src.bank_code ?? '').trim() !== '') {
    bankCode = String(src.bank_code).trim().toUpperCase();
    if (!/^[A-Z0-9]{2,16}$/.test(bankCode)) {
      return { valid: false, error: 'Mã ngân hàng VietQR không hợp lệ (2–16 ký tự chữ/số)' };
    }
  } else if (partial && existing && src.bank_name === undefined) {
    bankCode = String(existing.bank_code || resolveVietQrBankCode(bankName)).trim().toUpperCase();
  } else {
    bankCode = resolveVietQrBankCode(bankName);
  }

  const branch = (src.branch !== undefined)
    ? String(src.branch ?? '').trim()
    : (partial && existing ? String(existing.branch || '').trim() : '');
  const label = (src.label !== undefined)
    ? String(src.label ?? '').trim()
    : (partial && existing ? String(existing.label || '').trim() : '');
  const note = (src.note !== undefined)
    ? String(src.note ?? '').trim()
    : (partial && existing ? String(existing.note || '').trim() : '');

  const isActive = (src.is_active !== undefined)
    ? Boolean(src.is_active === true || src.is_active === 1 || src.is_active === '1')
    : (partial && existing ? Boolean(Number(existing.is_active)) : true);

  const isDefault = (src.is_default !== undefined)
    ? Boolean(src.is_default === true || src.is_default === 1 || src.is_default === '1')
    : (partial && existing ? Boolean(Number(existing.is_default)) : false);

  const sortOrder = (src.sort_order !== undefined && src.sort_order !== null && src.sort_order !== '')
    ? (parseInt(src.sort_order, 10) || 0)
    : (partial && existing ? (Number(existing.sort_order) || 0) : 0);

  if (isDefault && !isActive) {
    return { valid: false, error: 'Không thể đặt tài khoản ngừng sử dụng làm mặc định' };
  }

  if (checkDuplicate && isActive) {
    const dup = excludeId
      ? db.prepare(`
          SELECT id, bank_name, account_no FROM company_bank_accounts
          WHERE is_active = 1 AND UPPER(bank_code) = ? AND REPLACE(account_no, ' ', '') = ? AND id != ?
          LIMIT 1
        `).get(bankCode, accountNo, excludeId)
      : db.prepare(`
          SELECT id, bank_name, account_no FROM company_bank_accounts
          WHERE is_active = 1 AND UPPER(bank_code) = ? AND REPLACE(account_no, ' ', '') = ?
          LIMIT 1
        `).get(bankCode, accountNo);

    if (dup) {
      return { valid: false, error: `Tài khoản ${bankCode} - ${accountNo} đã tồn tại và đang hoạt động` };
    }
  }

  return {
    valid: true,
    data: {
      bank_name: bankName,
      bank_code: bankCode,
      account_no: accountNo,
      account_holder: accountHolder,
      branch,
      label,
      note,
      is_default: isDefault,
      is_active: isActive,
      sort_order: sortOrder
    }
  };
}

function makeBadRequestError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function createCompanyBankAccount(payload) {
  ensureCompanyBankAccountsSeeded();
  const check = validateBankAccountPayload(payload, { partial: false, checkDuplicate: true });
  if (!check.valid) throw makeBadRequestError(check.error);

  const data = check.data;
  const id = `cba_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  let createdRow = null;
  db.transaction(() => {
    const activeCount = db.prepare('SELECT COUNT(*) AS c FROM company_bank_accounts WHERE is_active = 1').get().c || 0;
    let shouldBeDefault = data.is_default;
    if (activeCount === 0) {
      if (!data.is_active) throw makeBadRequestError('Hệ thống phải có ít nhất 1 tài khoản ngân hàng đang hoạt động');
      shouldBeDefault = true;
    }

    if (shouldBeDefault) {
      db.prepare('UPDATE company_bank_accounts SET is_default = 0 WHERE is_default = 1').run();
    }

    db.prepare(`
      INSERT INTO company_bank_accounts (
        id, bank_name, bank_code, account_no, account_holder,
        branch, label, note, is_default, is_active, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      data.bank_name,
      data.bank_code,
      data.account_no,
      data.account_holder,
      data.branch,
      data.label,
      data.note,
      shouldBeDefault ? 1 : 0,
      data.is_active ? 1 : 0,
      data.sort_order
    );

    createdRow = db.prepare('SELECT * FROM company_bank_accounts WHERE id = ?').get(id);
    if (shouldBeDefault && data.is_active) {
      syncDefaultBankAccountToSettings(createdRow);
    }
  })();

  return normalizeBankAccountDto(createdRow, {
    note: String(createdRow.note || '').trim(),
    sort_order: Number(createdRow.sort_order) || 0,
    assigned_customers_count: 0,
    created_at: createdRow.created_at,
    updated_at: createdRow.updated_at
  });
}

function updateCompanyBankAccount(id, payload = {}) {
  ensureCompanyBankAccountsSeeded();
  const existing = db.prepare('SELECT * FROM company_bank_accounts WHERE id = ?').get(id);
  if (!existing) return null;

  const check = validateBankAccountPayload(payload, {
    partial: true,
    existing,
    excludeId: id,
    checkDuplicate: true
  });
  if (!check.valid) throw makeBadRequestError(check.error);

  const data = check.data;
  const wasDefault = Number(existing.is_default) === 1;
  const wasActive = Number(existing.is_active) === 1;

  if (wasDefault && !data.is_active) {
    throw makeBadRequestError('Không thể xóa/tạm ngưng tài khoản mặc định. Vui lòng chọn tài khoản khác làm mặc định trước.');
  }
  if (wasDefault && payload.is_default !== undefined && !data.is_default) {
    throw makeBadRequestError('Không thể bỏ trạng thái mặc định trực tiếp. Vui lòng chọn tài khoản khác làm mặc định.');
  }
  if (wasActive && !data.is_active) {
    const otherActive = db.prepare('SELECT COUNT(*) AS c FROM company_bank_accounts WHERE is_active = 1 AND id != ?').get(id).c || 0;
    if (otherActive === 0) {
      throw makeBadRequestError('Không thể tạm ngưng tài khoản ngân hàng đang hoạt động cuối cùng.');
    }
  }

  let updatedRow = null;
  db.transaction(() => {
    if (data.is_default) {
      db.prepare('UPDATE company_bank_accounts SET is_default = 0 WHERE is_default = 1 AND id != ?').run(id);
    }

    db.prepare(`
      UPDATE company_bank_accounts
      SET bank_name = ?, bank_code = ?, account_no = ?, account_holder = ?,
          branch = ?, label = ?, note = ?, is_default = ?, is_active = ?,
          sort_order = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      data.bank_name,
      data.bank_code,
      data.account_no,
      data.account_holder,
      data.branch,
      data.label,
      data.note,
      data.is_default ? 1 : 0,
      data.is_active ? 1 : 0,
      data.sort_order,
      id
    );

    updatedRow = db.prepare('SELECT * FROM company_bank_accounts WHERE id = ?').get(id);
    if (Number(updatedRow.is_default) === 1 && Number(updatedRow.is_active) === 1) {
      syncDefaultBankAccountToSettings(updatedRow);
    }
  })();

  const cntRow = db.prepare('SELECT COUNT(*) AS c FROM customers WHERE bank_account_id = ?').get(id);
  return normalizeBankAccountDto(updatedRow, {
    note: String(updatedRow.note || '').trim(),
    sort_order: Number(updatedRow.sort_order) || 0,
    assigned_customers_count: Number(cntRow?.c) || 0,
    created_at: updatedRow.created_at,
    updated_at: updatedRow.updated_at
  });
}

function setDefaultCompanyBankAccount(id) {
  ensureCompanyBankAccountsSeeded();
  const existing = db.prepare('SELECT * FROM company_bank_accounts WHERE id = ?').get(id);
  if (!existing) return null;

  if (Number(existing.is_active) !== 1) {
    throw makeBadRequestError('Không thể đặt tài khoản ngừng sử dụng làm mặc định. Vui lòng kích hoạt tài khoản trước.');
  }

  let updatedRow = null;
  db.transaction(() => {
    db.prepare('UPDATE company_bank_accounts SET is_default = 0 WHERE is_default = 1').run();
    db.prepare(`
      UPDATE company_bank_accounts
      SET is_default = 1, is_active = 1, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(id);
    updatedRow = db.prepare('SELECT * FROM company_bank_accounts WHERE id = ?').get(id);
    syncDefaultBankAccountToSettings(updatedRow);
  })();

  const cntRow = db.prepare('SELECT COUNT(*) AS c FROM customers WHERE bank_account_id = ?').get(id);
  return normalizeBankAccountDto(updatedRow, {
    note: String(updatedRow.note || '').trim(),
    sort_order: Number(updatedRow.sort_order) || 0,
    assigned_customers_count: Number(cntRow?.c) || 0,
    created_at: updatedRow.created_at,
    updated_at: updatedRow.updated_at
  });
}

function deleteCompanyBankAccount(id) {
  ensureCompanyBankAccountsSeeded();
  const existing = db.prepare('SELECT * FROM company_bank_accounts WHERE id = ?').get(id);
  if (!existing) return null;

  if (Number(existing.is_default) === 1) {
    throw makeBadRequestError('Không thể xóa/tạm ngưng tài khoản mặc định. Vui lòng chọn tài khoản khác làm mặc định trước.');
  }

  if (Number(existing.is_active) === 1) {
    const otherActive = db.prepare('SELECT COUNT(*) AS c FROM company_bank_accounts WHERE is_active = 1 AND id != ?').get(id).c || 0;
    if (otherActive === 0) {
      throw makeBadRequestError('Không thể xóa tài khoản ngân hàng đang hoạt động cuối cùng.');
    }
  }

  let unassignedCount = 0;
  db.transaction(() => {
    const res = db.prepare('UPDATE customers SET bank_account_id = NULL WHERE bank_account_id = ?').run(id);
    unassignedCount = Number(res.changes) || 0;
    db.prepare('DELETE FROM company_bank_accounts WHERE id = ?').run(id);
  })();

  return {
    deleted: normalizeBankAccountDto(existing),
    unassigned_customers_count: unassignedCount
  };
}

function buildVietQrPayload(opts = {}) {
  const bank = opts.bankAccount || resolveCustomerBankAccount(opts.customerId || null, {
    explicitBankAccountId: opts.explicitBankAccountId || null
  });
  const bankCode = bank.bank_code || resolveVietQrBankCode(bank.bank_name);
  const accountNo = normalizeAccountNo(bank.account_no);
  const accountName = String(bank.account_holder || 'IN TIA CHOP').trim();
  const amount = Math.max(0, Math.round(Number(opts.amount) || 0));
  const code = String(opts.orderCode || '').trim();
  const transferContent = code ? `TT ${code}` : 'THANH TOAN';
  const qrUrl = accountNo
    ? `https://img.vietqr.io/image/${bankCode}-${accountNo}-compact2.png?amount=${amount}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(accountName)}`
    : '';

  return {
    bank_code: bankCode,
    bank_name: bank.bank_name || bankCode,
    account_no: accountNo,
    account_name: accountName,
    amount,
    transfer_content: transferContent,
    qr_url: qrUrl,
    bank_account_id: bank.id || null,
    bank_source: bank.source || 'DEFAULT',
    is_customer_specific: Boolean(bank.is_customer_specific)
  };
}

module.exports = {
  BANK_CODE_MAP,
  KNOWN_VIETQR_CODES,
  resolveVietQrBankCode,
  normalizeAccountNo,
  normalizeBankAccountDto,
  ensureCompanyBankAccountsSeeded,
  syncDefaultBankAccountToSettings,
  getDefaultCompanyBankAccount,
  resolveCustomerBankAccount,
  resolveBankAccountsMapForCustomers,
  listCompanyBankAccounts,
  validateBankAccountPayload,
  createCompanyBankAccount,
  updateCompanyBankAccount,
  setDefaultCompanyBankAccount,
  deleteCompanyBankAccount,
  buildVietQrPayload
};
