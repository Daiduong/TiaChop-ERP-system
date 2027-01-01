const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const { db } = require('./db');
const { requireRole } = require('./auth');
const { logAudit } = require('./audit');
const {
  resolveVietQrBankCode,
  normalizeAccountNo,
  ensureCompanyBankAccountsSeeded,
  getDefaultCompanyBankAccount,
  listCompanyBankAccounts,
  createCompanyBankAccount,
  updateCompanyBankAccount,
  setDefaultCompanyBankAccount,
  deleteCompanyBankAccount
} = require('./bank_accounts');
const {
  ensureVatPoliciesSeeded,
  resolveDefaultVatRate,
  listVatPolicies,
  getVatPolicyById,
  createVatPolicy,
  updateVatPolicy,
  setDefaultVatPolicy,
  deleteVatPolicy,
  createVatPolicyRule,
  updateVatPolicyRule,
  deleteVatPolicyRule
} = require('./vat_policies');

const SIGN_UPLOAD_DIR = path.join(__dirname, '..', 'public', 'uploads', 'signatures');
if (!fs.existsSync(SIGN_UPLOAD_DIR)) fs.mkdirSync(SIGN_UPLOAD_DIR, { recursive: true });

// ==========================================
// KHỞI TẠO BẢNG QUẢN TRỊ
// ==========================================
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    role TEXT NOT NULL DEFAULT 'SALES', -- ADMIN, SALES, ACCOUNTANT, COORDINATOR
    password_hash TEXT NOT NULL,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );
`);

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

const DEFAULT_SETTINGS = {
  company_name: 'CÔNG TY IN TIA CHỚP',
  company_slogan: 'Dịch Vụ & Thương Mại In Ấn Chuyên Nghiệp',
  company_address: 'TP. Hồ Chí Minh',
  company_hotline: '0903 000 000',
  company_email: 'contact@tiachop.vn',
  company_website: 'tiachop.vn',
  company_tax_code: '',
  bank_name: 'Vietcombank',
  bank_account: '0071000123456',
  bank_holder: 'NGUYỄN DƯƠNG TRÂN',
  quote_terms: 'Tạm ứng 50% khi duyệt file in và chốt đơn hàng, thanh toán 50% còn lại khi nhận đủ hàng.\nBáo giá có hiệu lực trong 7 ngày kể từ ngày lập.',
  order_terms: 'Đơn hàng được sản xuất theo file đã duyệt, mọi thay đổi sau khi chạy in sẽ tính phí.\nThanh toán số tiền còn lại khi nhận đủ hàng.\nKhiếu nại về chất lượng trong vòng 48 giờ kể từ khi nhận hàng.',
  quote_validity_days: '7',
  job_ticket_requirements: 'Canh đúng màu theo file in, kiểm tra kỹ chính tả trước khi chạy số lượng.\nCắt xén chuẩn kích thước, đóng gói bằng màng co/hộp chống va đập.',
  sign_customer_label: 'ĐẠI DIỆN KHÁCH HÀNG',
  sign_company_label: 'ĐẠI DIỆN IN TIA CHỚP',
  sign_company_name: 'Dương Trần',
  sign_company_image: '',
  primary_color: '#0284c7',
  fanpage_ai_contact_footer: '────────────────────\n⚡ CÔNG TY TNHH TM DV IN TIA CHỚP\n📞 Hotline / Zalo báo giá nhanh: 0917 667 937\n🌐 Website: https://tiachop.com\n📍 Địa chỉ: TP. Hồ Chí Minh',
  gdrive_enabled: '0',
  gdrive_folder_id: '',
  gdrive_service_account_json: '',
  gdrive_apps_script_url: ''
};

// Seed mặc định
(function seed() {
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  Object.entries(DEFAULT_SETTINGS).forEach(([k, v]) => ins.run(k, v));

  const count = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (count === 0) {
    db.prepare(`INSERT INTO users (id, username, full_name, email, phone, role, password_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run('u_admin', 'admin', 'Dương Trần', 'contact@tiachop.vn', '0903000000', 'ADMIN', hashPassword('admin123'));
    console.log('👤 Đã tạo tài khoản admin mặc định: admin / admin123');
  }

  ensureCompanyBankAccountsSeeded();
  ensureVatPoliciesSeeded();
})();

const safeUser = u => { const { password_hash, ...rest } = u; return rest; };

// ==========================================
// USERS
// ==========================================
router.get('/users', (req, res) => {
  res.json(db.prepare('SELECT * FROM users ORDER BY created_at ASC').all().map(safeUser));
});

router.post('/users', (req, res) => {
  try {
    const { username, full_name, email, phone, role, password } = req.body;
    if (!username || !full_name || !password) return res.status(400).json({ error: 'Thiếu tên đăng nhập, họ tên hoặc mật khẩu' });
    const id = `u_${Date.now()}`;
    db.prepare(`INSERT INTO users (id, username, full_name, email, phone, role, password_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, username.trim(), full_name, email || '', phone || '', role || 'SALES', hashPassword(password));
    res.json({ success: true, id });
  } catch (err) {
    res.status(400).json({ error: err.message.includes('UNIQUE') ? 'Tên đăng nhập đã tồn tại' : err.message });
  }
});

router.put('/users/:id', (req, res) => {
  try {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
    if (!u) return res.status(404).json({ error: 'Không tìm thấy người dùng' });
    const { full_name, email, phone, role, is_active, password } = req.body;

    // Không cho khoá / hạ quyền admin cuối cùng
    const admins = db.prepare("SELECT COUNT(*) c FROM users WHERE role='ADMIN' AND is_active=1").get().c;
    const losingAdmin = u.role === 'ADMIN' && u.is_active && (role !== 'ADMIN' || is_active === 0 || is_active === false);
    if (losingAdmin && admins <= 1) return res.status(400).json({ error: 'Phải còn ít nhất 1 tài khoản Admin đang hoạt động' });

    db.prepare(`UPDATE users SET full_name=?, email=?, phone=?, role=?, is_active=? WHERE id=?`)
      .run(full_name ?? u.full_name, email ?? u.email, phone ?? u.phone, role ?? u.role,
        is_active === undefined ? u.is_active : (is_active ? 1 : 0), u.id);
    if (password) db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(password), u.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/users/:id', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return res.status(404).json({ error: 'Không tìm thấy người dùng' });
  const admins = db.prepare("SELECT COUNT(*) c FROM users WHERE role='ADMIN'").get().c;
  if (u.role === 'ADMIN' && admins <= 1) return res.status(400).json({ error: 'Không thể xoá Admin cuối cùng' });
  db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  res.json({ success: true });
});

// ==========================================
// TÀI KHOẢN NGÂN HÀNG NHẬN THANH TOÁN (COMPANY BANK ACCOUNTS)
// ==========================================
router.get('/bank-accounts', requireRole('ADMIN'), (req, res) => {
  try {
    const accounts = listCompanyBankAccounts({ withCounts: true });
    const def = accounts.find(a => a.is_active && a.is_default) || null;
    res.json({
      accounts,
      default_account_id: def ? def.id : null
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/bank-accounts', requireRole('ADMIN'), (req, res) => {
  try {
    const account = createCompanyBankAccount(req.body || {});
    logAudit(req, {
      action: 'BANK_ACCOUNT_CREATED',
      entity_type: 'BANK_ACCOUNT',
      entity_id: account.id,
      entity_code: `${account.bank_code}_${account.account_no}`,
      summary: `Thêm tài khoản ngân hàng ${account.bank_name} (${account.bank_code}) - ${account.account_no}${account.is_default ? ' [Mặc định]' : ''}`,
      new_value: account
    });
    res.status(201).json({ success: true, account });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

router.put('/bank-accounts/:id', requireRole('ADMIN'), (req, res) => {
  try {
    const before = db.prepare('SELECT * FROM company_bank_accounts WHERE id = ?').get(req.params.id);
    if (!before) return res.status(404).json({ error: 'Không tìm thấy tài khoản ngân hàng' });
    const account = updateCompanyBankAccount(req.params.id, req.body || {});
    logAudit(req, {
      action: 'BANK_ACCOUNT_UPDATED',
      entity_type: 'BANK_ACCOUNT',
      entity_id: account.id,
      entity_code: `${account.bank_code}_${account.account_no}`,
      summary: `Cập nhật tài khoản ngân hàng ${account.bank_name} (${account.bank_code}) - ${account.account_no}`,
      old_value: before,
      new_value: account
    });
    res.json({ success: true, account });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

router.post('/bank-accounts/:id/set-default', requireRole('ADMIN'), (req, res) => {
  try {
    const account = setDefaultCompanyBankAccount(req.params.id);
    if (!account) return res.status(404).json({ error: 'Không tìm thấy tài khoản ngân hàng' });
    logAudit(req, {
      action: 'BANK_ACCOUNT_SET_DEFAULT',
      entity_type: 'BANK_ACCOUNT',
      entity_id: account.id,
      entity_code: `${account.bank_code}_${account.account_no}`,
      summary: `Đặt tài khoản mặc định công ty: ${account.bank_name} (${account.bank_code}) - ${account.account_no}`,
      new_value: account
    });
    res.json({ success: true, account });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

router.delete('/bank-accounts/:id', requireRole('ADMIN'), (req, res) => {
  try {
    const result = deleteCompanyBankAccount(req.params.id);
    if (!result) return res.status(404).json({ error: 'Không tìm thấy tài khoản ngân hàng' });
    logAudit(req, {
      action: 'BANK_ACCOUNT_DELETED',
      entity_type: 'BANK_ACCOUNT',
      entity_id: req.params.id,
      entity_code: `${result.deleted.bank_code}_${result.deleted.account_no}`,
      summary: `Xóa tài khoản ngân hàng ${result.deleted.bank_name} - ${result.deleted.account_no} (gỡ khỏi ${result.unassigned_customers_count} khách hàng)`,
      old_value: result.deleted
    });
    res.json({ success: true, unassigned_customers_count: result.unassigned_customers_count });
  } catch (err) {
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// ==========================================
// CHÍNH SÁCH % VAT THEO NGÀY GIỜ (VAT POLICIES)
// ==========================================
router.get('/vat-policies', requireRole('ADMIN'), (req, res) => {
  try {
    const effectiveAt = req.query?.effective_at;
    const policies = listVatPolicies({ includeRules: true, withCounts: true, effectiveAt });
    const def = policies.find(p => p.is_active && p.is_default) || null;
    res.json({
      policies,
      default_policy_id: def ? def.id : null
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.post('/vat-policies', requireRole('ADMIN'), (req, res) => {
  try {
    const policy = createVatPolicy(req.body || {});
    logAudit(req, {
      action: 'VAT_POLICY_CREATED',
      entity_type: 'VAT_POLICY',
      entity_id: policy.id,
      entity_code: policy.code,
      summary: `Tạo chính sách VAT ${policy.name} (${policy.code}), mặc định fallback ${policy.fallback_rate}%${policy.is_default ? ' [Mặc định]' : ''}`,
      new_value: policy
    });
    res.status(201).json({ success: true, policy });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.put('/vat-policies/:id', requireRole('ADMIN'), (req, res) => {
  try {
    const before = getVatPolicyById(req.params.id, { includeRules: false });
    if (!before) return res.status(404).json({ error: 'Không tìm thấy chính sách VAT' });
    const policy = updateVatPolicy(req.params.id, req.body || {});
    logAudit(req, {
      action: 'VAT_POLICY_UPDATED',
      entity_type: 'VAT_POLICY',
      entity_id: policy.id,
      entity_code: policy.code,
      summary: `Cập nhật chính sách VAT ${policy.name} (${policy.code}), fallback ${policy.fallback_rate}%`,
      old_value: before,
      new_value: policy
    });
    res.json({ success: true, policy });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.post('/vat-policies/:id/set-default', requireRole('ADMIN'), (req, res) => {
  try {
    const policy = setDefaultVatPolicy(req.params.id);
    if (!policy) return res.status(404).json({ error: 'Không tìm thấy chính sách VAT' });
    logAudit(req, {
      action: 'VAT_POLICY_SET_DEFAULT',
      entity_type: 'VAT_POLICY',
      entity_id: policy.id,
      entity_code: policy.code,
      summary: `Đặt chính sách VAT mặc định hệ thống: ${policy.name} (${policy.code})`,
      new_value: policy
    });
    res.json({ success: true, policy });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.delete('/vat-policies/:id', requireRole('ADMIN'), (req, res) => {
  try {
    const result = deleteVatPolicy(req.params.id);
    if (!result) return res.status(404).json({ error: 'Không tìm thấy chính sách VAT' });
    logAudit(req, {
      action: 'VAT_POLICY_DELETED',
      entity_type: 'VAT_POLICY',
      entity_id: req.params.id,
      entity_code: result.deleted.code,
      summary: `Xóa chính sách VAT ${result.deleted.name} (${result.deleted.code}) (gỡ khỏi ${result.unassigned_customers_count} khách hàng)`,
      old_value: result.deleted
    });
    res.json({ success: true, unassigned_customers_count: result.unassigned_customers_count });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.post('/vat-policies/:policyId/rules', requireRole('ADMIN'), (req, res) => {
  try {
    const result = createVatPolicyRule(req.params.policyId, req.body || {});
    if (!result) return res.status(404).json({ error: 'Không tìm thấy chính sách VAT' });
    logAudit(req, {
      action: 'VAT_POLICY_RULE_CREATED',
      entity_type: 'VAT_POLICY_RULE',
      entity_id: result.rule.id,
      entity_code: result.policy.code,
      summary: `Thêm quy tắc VAT ${result.rule.vat_rate}% cho chính sách ${result.policy.code} (${result.rule.effective_from || '∞'} → ${result.rule.effective_to || '∞'})`,
      new_value: result.rule
    });
    res.status(201).json({ success: true, rule: result.rule, policy: result.policy });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.put('/vat-policies/:policyId/rules/:ruleId', requireRole('ADMIN'), (req, res) => {
  try {
    const before = db.prepare('SELECT * FROM vat_policy_rules WHERE id = ? AND policy_id = ?').get(req.params.ruleId, req.params.policyId);
    const result = updateVatPolicyRule(req.params.policyId, req.params.ruleId, req.body || {});
    if (!result) return res.status(404).json({ error: 'Không tìm thấy quy tắc VAT thuộc chính sách này' });
    logAudit(req, {
      action: 'VAT_POLICY_RULE_UPDATED',
      entity_type: 'VAT_POLICY_RULE',
      entity_id: result.rule.id,
      entity_code: result.policy.code,
      summary: `Cập nhật quy tắc VAT ${result.rule.vat_rate}% cho chính sách ${result.policy.code}`,
      old_value: before || null,
      new_value: result.rule
    });
    res.json({ success: true, rule: result.rule, policy: result.policy });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.delete('/vat-policies/:policyId/rules/:ruleId', requireRole('ADMIN'), (req, res) => {
  try {
    const result = deleteVatPolicyRule(req.params.policyId, req.params.ruleId);
    if (!result) return res.status(404).json({ error: 'Không tìm thấy quy tắc VAT thuộc chính sách này' });
    logAudit(req, {
      action: 'VAT_POLICY_RULE_DELETED',
      entity_type: 'VAT_POLICY_RULE',
      entity_id: req.params.ruleId,
      entity_code: result.policy.code,
      summary: `Xóa quy tắc VAT ${result.deleted.vat_rate}% khỏi chính sách ${result.policy.code}`,
      old_value: result.deleted
    });
    res.json({ success: true, policy: result.policy });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// ==========================================
// SETTINGS (THÔNG TIN MẪU IN)
// ==========================================
router.get('/settings', (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = { ...DEFAULT_SETTINGS };
  rows.forEach(r => { out[r.key] = r.value; });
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
});

router.put('/settings', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const hasBankFields = ('bank_name' in body) || ('bank_account' in body) || ('bank_holder' in body);

  let bankSyncPlan = null;
  if (hasBankFields) {
    ensureCompanyBankAccountsSeeded();
    const curRows = db.prepare("SELECT key, value FROM settings WHERE key IN ('bank_name', 'bank_account', 'bank_holder', 'company_name')").all();
    const curMap = { ...DEFAULT_SETTINGS };
    curRows.forEach(r => { curMap[r.key] = r.value; });

    const currentDefault = db.prepare(`
      SELECT * FROM company_bank_accounts
      WHERE is_active = 1 AND is_default = 1
      ORDER BY sort_order ASC, created_at ASC
      LIMIT 1
    `).get() || db.prepare(`
      SELECT * FROM company_bank_accounts
      WHERE is_active = 1
      ORDER BY sort_order ASC, created_at ASC
      LIMIT 1
    `).get() || null;

    const nextBankName = ('bank_name' in body)
      ? String(body.bank_name ?? '').trim()
      : String(currentDefault?.bank_name || curMap.bank_name || '').trim();
    const nextAccountNo = ('bank_account' in body)
      ? normalizeAccountNo(body.bank_account)
      : normalizeAccountNo(currentDefault?.account_no || curMap.bank_account || '');
    const nextHolder = ('bank_holder' in body)
      ? String(body.bank_holder ?? '').trim()
      : String(currentDefault?.account_holder || curMap.bank_holder || curMap.company_name || '').trim();

    if (!nextBankName) {
      return res.status(400).json({ error: 'Tên ngân hàng không được để trống' });
    }
    if (!/^[A-Za-z0-9]{4,32}$/.test(nextAccountNo)) {
      return res.status(400).json({ error: 'Số tài khoản phải gồm 4–32 ký tự chữ hoặc số' });
    }
    if (!nextHolder) {
      return res.status(400).json({ error: 'Tên chủ tài khoản không được để trống' });
    }

    const bankNameChanged = !currentDefault || nextBankName !== String(currentDefault.bank_name || '').trim();
    const nextBankCode = bankNameChanged
      ? resolveVietQrBankCode(nextBankName)
      : String(currentDefault.bank_code || resolveVietQrBankCode(nextBankName)).trim().toUpperCase();

    const collision = currentDefault
      ? db.prepare(`
          SELECT id FROM company_bank_accounts
          WHERE is_active = 1 AND UPPER(bank_code) = ? AND REPLACE(account_no, ' ', '') = ? AND id != ?
          LIMIT 1
        `).get(nextBankCode, nextAccountNo, currentDefault.id)
      : db.prepare(`
          SELECT id FROM company_bank_accounts
          WHERE is_active = 1 AND UPPER(bank_code) = ? AND REPLACE(account_no, ' ', '') = ?
          LIMIT 1
        `).get(nextBankCode, nextAccountNo);

    if (collision) {
      return res.status(400).json({ error: `Tài khoản ${nextBankCode} - ${nextAccountNo} đã tồn tại trong danh sách tài khoản đang hoạt động` });
    }

    bankSyncPlan = {
      currentDefault,
      nextBankName,
      nextBankCode,
      nextAccountNo,
      nextHolder
    };
  }

  const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const tx = db.transaction(obj => {
    Object.entries(obj).forEach(([k, v]) => {
      if (!(k in DEFAULT_SETTINGS)) return;
      if (bankSyncPlan && k === 'bank_name') up.run(k, bankSyncPlan.nextBankName);
      else if (bankSyncPlan && k === 'bank_account') up.run(k, bankSyncPlan.nextAccountNo);
      else if (bankSyncPlan && k === 'bank_holder') up.run(k, bankSyncPlan.nextHolder);
      else up.run(k, String(v ?? ''));
    });

    if (bankSyncPlan) {
      if (bankSyncPlan.currentDefault) {
        if (Number(bankSyncPlan.currentDefault.is_default) !== 1) {
          db.prepare('UPDATE company_bank_accounts SET is_default = 0 WHERE is_default = 1').run();
        }
        db.prepare(`
          UPDATE company_bank_accounts
          SET bank_name = ?, bank_code = ?, account_no = ?, account_holder = ?,
              is_default = 1, is_active = 1, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(
          bankSyncPlan.nextBankName,
          bankSyncPlan.nextBankCode,
          bankSyncPlan.nextAccountNo,
          bankSyncPlan.nextHolder,
          bankSyncPlan.currentDefault.id
        );
      } else {
        const hasDefaultId = db.prepare("SELECT 1 FROM company_bank_accounts WHERE id = 'cba_default'").get();
        const newId = hasDefaultId ? `cba_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` : 'cba_default';
        db.prepare('UPDATE company_bank_accounts SET is_default = 0 WHERE is_default = 1').run();
        db.prepare(`
          INSERT INTO company_bank_accounts (
            id, bank_name, bank_code, account_no, account_holder,
            branch, label, note, is_default, is_active, sort_order
          ) VALUES (?, ?, ?, ?, ?, '', ?, '', 1, 1, 0)
        `).run(
          newId,
          bankSyncPlan.nextBankName,
          bankSyncPlan.nextBankCode,
          bankSyncPlan.nextAccountNo,
          bankSyncPlan.nextHolder,
          'Tài khoản mặc định'
        );
      }
      // Ensure settings also has all three synchronized even if only one of bank_* was passed
      up.run('bank_name', bankSyncPlan.nextBankName);
      up.run('bank_account', bankSyncPlan.nextAccountNo);
      up.run('bank_holder', bankSyncPlan.nextHolder);
    }
  });
  tx(body);
  res.json({ success: true });
});

// Upload ảnh chữ ký mẫu in (PNG/JPG/WEBP, tối đa 5MB)
router.post('/settings/signature-upload', (req, res) => {
  try {
    const rawName = decodeURIComponent(req.headers['x-file-name'] || 'signature.png');
    const ext = path.extname(rawName).toLowerCase();
    const allowed = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
    if (!allowed.has(ext)) {
      return res.status(400).json({ error: 'Chỉ hỗ trợ ảnh chữ ký định dạng PNG, JPG, WEBP, GIF.' });
    }
    const maxBytes = 5 * 1024 * 1024;
    const storedName = `sig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}${ext}`;
    const fullPath = path.join(SIGN_UPLOAD_DIR, storedName);
    const out = fs.createWriteStream(fullPath);
    let total = 0;
    let aborted = false;

    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        out.destroy();
        fs.unlink(fullPath, () => {});
        if (!res.headersSent) res.status(413).json({ error: 'Ảnh chữ ký vượt quá 5MB.' });
        req.destroy();
      }
    });
    req.pipe(out);
    out.on('finish', () => {
      if (aborted || res.headersSent) return;
      const url = `/uploads/signatures/${storedName}`;
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('sign_company_image', url);
      res.json({ success: true, url });
    });
    out.on('error', err => {
      fs.unlink(fullPath, () => {});
      if (!res.headersSent) res.status(500).json({ error: 'Lỗi lưu ảnh chữ ký: ' + err.message });
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/settings/signature', (req, res) => {
  try {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('sign_company_image', '');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// BẢNG GIÁ VẬT TƯ & GIA CÔNG
// ==========================================
router.get('/price-configs', (req, res) => {
  res.json(db.prepare('SELECT * FROM print_configs ORDER BY category, name').all());
});

// ==========================================
// QUẢN LÝ DANH MỤC LOẠI GIẤY (PAPERS CATALOG)
// ==========================================
// Đảm bảo bảng papers tồn tại
db.exec(`
  CREATE TABLE IF NOT EXISTS papers (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    paper_type TEXT NOT NULL DEFAULT 'COUCHE',
    gsm INTEGER NOT NULL DEFAULT 150,
    size_spec TEXT DEFAULT '32x43',
    unit TEXT DEFAULT 'tờ',
    cost_per_sheet REAL DEFAULT 0,
    cost_per_kg REAL DEFAULT 0,
    notes TEXT,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

router.get('/papers', (req, res) => {
  try {
    const list = db.prepare('SELECT * FROM papers ORDER BY paper_type, gsm ASC, name ASC').all();
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/papers', (req, res) => {
  try {
    const { code, name, paper_type, gsm, size_spec, unit, cost_per_sheet, cost_per_kg, notes } = req.body;
    if (!name) return res.status(400).json({ error: 'Tên loại giấy không được để trống' });
    
    // Tạo code tự động nếu không nhập
    const cleanCode = (code || name.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 15)).trim();
    if (!cleanCode) return res.status(400).json({ error: 'Mã giấy không hợp lệ' });

    // Kiểm tra trùng mã
    const existing = db.prepare('SELECT id FROM papers WHERE code = ?').get(cleanCode);
    if (existing) return res.status(400).json({ error: `Mã giấy '${cleanCode}' đã tồn tại!` });

    const id = `paper_${Date.now()}`;
    const costSheet = Number(cost_per_sheet) || 0;
    const costKg = Number(cost_per_kg) || 0;
    const gsmNum = Number(gsm) || 150;

    db.prepare(`
      INSERT INTO papers (id, code, name, paper_type, gsm, size_spec, unit, cost_per_sheet, cost_per_kg, notes, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      id,
      cleanCode,
      name.trim(),
      paper_type || 'COUCHE',
      gsmNum,
      size_spec || '32x43',
      unit || 'tờ',
      costSheet,
      costKg,
      notes || ''
    );

    // Đồng bộ vào print_configs để bộ tính giá KTS hoặc cấu hình dùng được ngay
    try {
      const cfgId = `cfg_paper_${cleanCode.toLowerCase()}`;
      const existingCfg = db.prepare('SELECT id FROM print_configs WHERE code = ? OR id = ?').get(cleanCode, cfgId);
      const unitText = unit ? `${unit} ${size_spec || '32x43'}` : 'tờ 32x43';
      const meta = JSON.stringify({ gsm: gsmNum, paper_type });
      if (existingCfg) {
        db.prepare('UPDATE print_configs SET name = ?, base_cost = ?, unit = ?, metadata = ? WHERE id = ?')
          .run(name.trim(), costSheet, unitText, meta, existingCfg.id);
      } else {
        db.prepare("INSERT INTO print_configs (id, category, name, code, base_cost, unit, metadata) VALUES (?, 'PAPER', ?, ?, ?, ?, ?)")
          .run(cfgId, name.trim(), cleanCode, costSheet, unitText, meta);
      }
    } catch (syncErr) {
      console.warn('Lưu print_configs sync warning:', syncErr.message);
    }

    res.json({ success: true, id, code: cleanCode });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/papers/:id', (req, res) => {
  try {
    const existing = db.prepare('SELECT * FROM papers WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy loại giấy' });

    const { code, name, paper_type, gsm, size_spec, unit, cost_per_sheet, cost_per_kg, notes, is_active } = req.body;
    const cleanCode = (code || existing.code).trim();

    // Check unique code if changed
    if (cleanCode !== existing.code) {
      const dup = db.prepare('SELECT id FROM papers WHERE code = ? AND id != ?').get(cleanCode, req.params.id);
      if (dup) return res.status(400).json({ error: `Mã giấy '${cleanCode}' đã được sử dụng!` });
    }

    const costSheet = cost_per_sheet !== undefined ? Number(cost_per_sheet) : existing.cost_per_sheet;
    const costKg = cost_per_kg !== undefined ? Number(cost_per_kg) : existing.cost_per_kg;
    const gsmNum = gsm !== undefined ? Number(gsm) : existing.gsm;

    db.prepare(`
      UPDATE papers SET
        code = ?,
        name = ?,
        paper_type = ?,
        gsm = ?,
        size_spec = ?,
        unit = ?,
        cost_per_sheet = ?,
        cost_per_kg = ?,
        notes = ?,
        is_active = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      cleanCode,
      name ?? existing.name,
      paper_type ?? existing.paper_type,
      gsmNum,
      size_spec ?? existing.size_spec,
      unit ?? existing.unit,
      costSheet,
      costKg,
      notes ?? existing.notes,
      is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active,
      req.params.id
    );

    // Đồng bộ sang print_configs nếu mã tương ứng có trong print_configs hoặc ghi đè
    try {
      const cfgId = `cfg_paper_${cleanCode.toLowerCase()}`;
      const existingCfg = db.prepare('SELECT id FROM print_configs WHERE code = ? OR id = ?').get(cleanCode, cfgId);
      const unitText = `${unit || existing.unit || 'tờ'} ${size_spec || existing.size_spec || '32x43'}`;
      const meta = JSON.stringify({ gsm: gsmNum, paper_type: paper_type ?? existing.paper_type });
      if (existingCfg) {
        db.prepare('UPDATE print_configs SET name = ?, base_cost = ?, unit = ?, metadata = ? WHERE id = ?')
          .run(name ?? existing.name, costSheet, unitText, meta, existingCfg.id);
      } else {
        db.prepare("INSERT INTO print_configs (id, category, name, code, base_cost, unit, metadata) VALUES (?, 'PAPER', ?, ?, ?, ?, ?)")
          .run(cfgId, name ?? existing.name, cleanCode, costSheet, unitText, meta);
      }
    } catch (syncErr) {
      console.warn('Lưu print_configs sync warning:', syncErr.message);
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/papers/:id', (req, res) => {
  try {
    const existing = db.prepare('SELECT * FROM papers WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy loại giấy' });

    // Xoá mềm hoặc xoá khỏi DB
    db.prepare('DELETE FROM papers WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/price-configs/:id', (req, res) => {
  const { name, base_cost, unit } = req.body;
  const before = db.prepare('SELECT * FROM print_configs WHERE id = ?').get(req.params.id);
  if (!before) return res.status(404).json({ error: 'Không tìm thấy cấu hình' });
  db.prepare('UPDATE print_configs SET name = COALESCE(?, name), base_cost = COALESCE(?, base_cost), unit = COALESCE(?, unit) WHERE id = ?')
    .run(name ?? null, base_cost === undefined ? null : Number(base_cost), unit ?? null, req.params.id);
  const after = db.prepare('SELECT * FROM print_configs WHERE id = ?').get(req.params.id);
  if (before.base_cost !== after.base_cost || before.name !== after.name || before.unit !== after.unit) {
    db.prepare(`INSERT INTO price_history (id, config_id, code, name, old_cost, new_cost, old_unit, new_unit, changed_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(crypto.randomUUID(), after.id, after.code, after.name, before.base_cost, after.base_cost,
        before.unit, after.unit, req.user?.full_name || req.user?.username || '');
  }
  res.json({ success: true });
});

// ==========================================
// LỊCH SỬ THAY ĐỔI BẢNG GIÁ
// ==========================================
db.exec(`
  CREATE TABLE IF NOT EXISTS price_history (
    id TEXT PRIMARY KEY,
    config_id TEXT,
    code TEXT,
    name TEXT,
    old_cost REAL,
    new_cost REAL,
    old_unit TEXT,
    new_unit TEXT,
    changed_by TEXT,
    changed_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS price_checks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    input TEXT NOT NULL,           -- JSON đầu vào của Bộ Tính Giá
    expected_cost REAL,            -- Giá mua / giá vốn xưởng chuẩn từ NCC
    expected_price REAL,           -- Giá bán chuẩn (hoặc tính theo tỷ suất)
    tolerance_pct REAL DEFAULT 2,  -- % sai lệch cho phép
    note TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Đảm bảo bảng price_checks cũ có đầy đủ cột expected_cost
try {
  const pcCols = db.prepare('PRAGMA table_info(price_checks)').all().map(c => c.name);
  if (!pcCols.includes('expected_cost')) {
    db.exec('ALTER TABLE price_checks ADD COLUMN expected_cost REAL');
  }
} catch (_) {}

router.get('/price-history', (req, res) => {
  const limit = Math.min(500, parseInt(req.query.limit) || 100);
  res.json(db.prepare('SELECT * FROM price_history ORDER BY changed_at DESC, rowid DESC LIMIT ?').all(limit));
});

// ==========================================
// KIỂM TRA & ĐỐI CHIẾU TÍNH GIÁ
// ==========================================
const { calculatePrice } = require('./pricing');

// Giả lập db với đơn giá bị ghi đè (để xem trước tác động khi sửa bảng giá, chưa lưu)
function dbWithOverrides(overrides) {
  if (!overrides) return db;
  return {
    prepare: sql => ({
      all: () => db.prepare(sql).all().map(r =>
        (r.code in overrides) ? { ...r, base_cost: overrides[r.code] } : r)
    })
  };
}

function evalCheck(check, database) {
  let input = {};
  try { input = JSON.parse(check.input); } catch (e) { /* input hỏng */ }
  try {
    const r = calculatePrice(database, input);
    return { price: r.suggestedSellingPrice, cost: r.totalCost, error: null, group: r.group };
  } catch (e) {
    return { price: null, cost: null, error: e.message, group: input.group };
  }
}

function judge(val, expected, tol) {
  if (val === null) return 'LOI';
  if (expected === null || expected === undefined) return 'CHUA_CHUAN';
  const diffPct = expected ? Math.abs(val - expected) / expected * 100 : (val ? 100 : 0);
  return diffPct <= (tol ?? 2) ? 'OK' : 'LECH';
}

function runAll(overrides) {
  const checks = db.prepare('SELECT * FROM price_checks ORDER BY created_at, rowid').all();
  const cur = dbWithOverrides(null);
  const sim = overrides ? dbWithOverrides(overrides) : null;
  return checks.map(c => {
    const now = evalCheck(c, cur);
    // Ưu tiên đối chiếu giá mua/giá vốn xưởng (expected_cost). Nếu không có mới fallback sang expected_price
    const hasExpectedCost = (c.expected_cost !== null && c.expected_cost !== undefined);
    const targetBenchmark = hasExpectedCost ? c.expected_cost : c.expected_price;
    const targetActual = hasExpectedCost ? now.cost : now.price;

    const row = {
      id: c.id, name: c.name, note: c.note, group: now.group,
      input: JSON.parse(c.input || '{}'),
      expected_cost: c.expected_cost,
      expected: c.expected_price,
      tolerance_pct: c.tolerance_pct,
      price: now.price,
      cost: now.cost,
      error: now.error,
      // So sánh trực tiếp giá mua từ nhà cung cấp
      cost_diff: (now.cost !== null && c.expected_cost !== null) ? now.cost - c.expected_cost : null,
      cost_diff_pct: (now.cost !== null && c.expected_cost) ? Math.round((now.cost - c.expected_cost) / c.expected_cost * 1000) / 10 : null,
      diff: (targetActual !== null && targetBenchmark !== null) ? targetActual - targetBenchmark : null,
      diff_pct: (targetActual !== null && targetBenchmark) ? Math.round((targetActual - targetBenchmark) / targetBenchmark * 1000) / 10 : null,
      status: judge(targetActual, targetBenchmark, c.tolerance_pct)
    };
    if (sim) {
      const after = evalCheck(c, sim);
      row.sim_price = after.price;
      row.sim_cost = after.cost;
      row.sim_error = after.error;
      const simActual = hasExpectedCost ? after.cost : after.price;
      row.sim_change = (simActual !== null && targetActual !== null) ? simActual - targetActual : null;
      row.sim_change_pct = (simActual !== null && targetActual) ? Math.round((simActual - targetActual) / targetActual * 1000) / 10 : null;
      row.sim_status = judge(simActual, targetBenchmark, c.tolerance_pct);
    }
    return row;
  });
}

// Bộ ca kiểm tra mẫu (giá chuẩn ban đầu = kết quả hiện tại, Admin cần đối chiếu & điều chỉnh)
function seedPriceChecks() {
  if (db.prepare('SELECT COUNT(*) c FROM price_checks').get().c > 0) return;
  const samples = [
    ['Namecard C300 cán mờ 2 mặt - 10 hộp', { group: 'DIGITAL', productName: 'Namecard', quantity: 10, pcsPerUnit: 100, width: 90, height: 54, sheetSize: '320x430', paper: 'C300', printSides: 2, lamination: 'MATTE_2S', finishing: [], marginPercent: 40 }],
    ['Tờ rơi A5 C150 in 2 mặt - 1.000 tờ', { group: 'DIGITAL', productName: 'Tờ rơi A5', quantity: 1000, pcsPerUnit: 1, width: 148, height: 210, sheetSize: '320x430', paper: 'C150', printSides: 2, lamination: 'NONE', finishing: [], marginPercent: 40 }],
    ['Offset catalogue A4 C150 4/4 - 2.000 tờ', { group: 'OFFSET', productName: 'Tờ rơi A4 offset', quantity: 2000, width: 210, height: 297, sheetSize: '430x650', paperType: 'COUCHE', gsm: 150, colorsFront: 4, colorsBack: 4, workAndTurn: false, lamination: 'NONE', finishing: [], marginPercent: 40 }],
    ['Bạt Hiflex 1m x 2m - 1 tấm', { group: 'LARGE_FORMAT', productName: 'Bạt Hiflex', quantity: 1, width: 1000, height: 2000, material: 'HIFLEX', finishing: ['EYELET'], marginPercent: 40 }]
  ];
  const ins = db.prepare('INSERT INTO price_checks (id, name, input, expected_cost, expected_price, tolerance_pct, note, created_by) VALUES (?, ?, ?, ?, ?, 2, ?, ?)');
  samples.forEach(([name, input]) => {
    let cost = null;
    let price = null;
    try {
      const r = calculatePrice(db, input);
      cost = r.totalCost;
      price = r.suggestedSellingPrice;
    } catch (e) { /* bỏ qua */ }
    ins.run(crypto.randomUUID(), name, JSON.stringify(input), cost, price, 'Đối chiếu giá vốn xưởng / giá mua từ NCC thực tế.', 'system');
  });
}
seedPriceChecks();

router.get('/price-checks/run', (req, res) => {
  res.json(runAll(null));
});

// Xem trước tác động của việc sửa bảng giá (chưa lưu): body { changes: { CODE: newCost, ... } }
router.post('/price-checks/simulate', (req, res) => {
  const changes = req.body?.changes || {};
  const overrides = {};
  Object.entries(changes).forEach(([code, v]) => { if (v !== null && v !== '' && !isNaN(Number(v))) overrides[code] = Number(v); });
  res.json(runAll(overrides));
});

router.post('/price-checks', (req, res) => {
  try {
    const { name, input, expected_cost, expected_price, tolerance_pct, note } = req.body || {};
    if (!name || !input || typeof input !== 'object') return res.status(400).json({ error: 'Thiếu tên hoặc dữ liệu đầu vào' });
    const r = calculatePrice(db, input); // đảm bảo input hợp lệ
    const expCost = (expected_cost === undefined || expected_cost === null || expected_cost === '') ? r.totalCost : Number(expected_cost);
    const expected = (expected_price === undefined || expected_price === null || expected_price === '') ? r.suggestedSellingPrice : Number(expected_price);
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO price_checks (id, name, input, expected_cost, expected_price, tolerance_pct, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, String(name).trim(), JSON.stringify(input), expCost, expected, tolerance_pct === undefined ? 2 : Number(tolerance_pct), note || '', req.user?.full_name || '');
    res.json({ success: true, id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

router.put('/price-checks/:id', (req, res) => {
  const { name, expected_cost, expected_price, tolerance_pct, note } = req.body || {};
  const r = db.prepare(`UPDATE price_checks SET name = COALESCE(?, name),
    expected_cost = COALESCE(?, expected_cost),
    expected_price = COALESCE(?, expected_price),
    tolerance_pct = COALESCE(?, tolerance_pct), note = COALESCE(?, note) WHERE id = ?`)
    .run(name ?? null,
      expected_cost === undefined || expected_cost === '' ? null : Number(expected_cost),
      expected_price === undefined || expected_price === '' ? null : Number(expected_price),
      tolerance_pct === undefined || tolerance_pct === '' ? null : Number(tolerance_pct), note ?? null, req.params.id);
  if (!r.changes) return res.status(404).json({ error: 'Không tìm thấy ca kiểm tra' });
  res.json({ success: true });
});

// Chấp nhận kết quả hiện tại của hệ thống làm giá chuẩn mới
router.post('/price-checks/:id/accept', (req, res) => {
  const c = db.prepare('SELECT * FROM price_checks WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Không tìm thấy ca kiểm tra' });
  const now = evalCheck(c, db);
  if (now.price === null || now.cost === null) return res.status(400).json({ error: now.error || 'Không tính được giá' });
  db.prepare('UPDATE price_checks SET expected_cost = ?, expected_price = ? WHERE id = ?').run(now.cost, now.price, c.id);
  res.json({ success: true, expected_cost: now.cost, expected_price: now.price });
});

router.delete('/price-checks/:id', (req, res) => {
  db.prepare('DELETE FROM price_checks WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// Kiểm tra kết nối Google Drive (Admin)
router.post('/gdrive/test', async (req, res) => {
  try {
    const gdrive = require('./gdrive');
    const result = await gdrive.testGoogleDriveConnection();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
