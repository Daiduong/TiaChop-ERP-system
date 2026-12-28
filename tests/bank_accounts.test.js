// tests/bank_accounts.test.js - Acceptance & Regression Tests for Multi-Company Bank Accounts & Per-Customer Assignment (Milestone 4)
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const express = require('express');
const ExcelJS = require('exceljs');

const { db } = require('../server/db');
db.pragma('busy_timeout = 10000');
const adminRouter = require('../server/admin');
const auth = require('../server/auth');
const apiRouter = require('../server/api');
const reportsRouter = require('../server/reports');
const portal = require('../server/portal');
const partnerPortal = require('../server/partner_portal');
const autopilot = require('../server/autopilot');
const zaloPersonal = require('../server/zalo-personal');
zaloPersonal.initAutoReconnect = () => {};
const cskhRouter = require('../server/cskh');
const reorder = require('../server/reorder');
const salesAI = require('../server/sales_ai');
const bankAccounts = require('../server/bank_accounts');

function uid(prefix = 'tba') {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

function createAuthSession(role = 'ADMIN') {
  const userId = uid(`u_${role.toLowerCase()}`);
  const username = uid(`user_${role.toLowerCase()}`);
  const token = crypto.randomBytes(24).toString('hex');
  const salt = crypto.randomBytes(8).toString('hex');
  const hash = crypto.scryptSync('TestPass123!', salt, 64).toString('hex');
  db.prepare(`
    INSERT INTO users (id, username, full_name, email, phone, role, password_hash, is_active)
    VALUES (?, ?, ?, '', '', ?, ?, 1)
  `).run(userId, username, `Test ${role}`, role, `${salt}:${hash}`);
  db.prepare(`
    INSERT INTO sessions (token, user_id, expires_at)
    VALUES (?, ?, ?)
  `).run(token, userId, Date.now() + 3600 * 1000);
  return { userId, username, role, token, cookie: `tc_session=${token}` };
}

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api/portal', portal.router);
  app.use('/api/partner', partnerPortal.router);
  app.use('/api/autopilot', auth.requireAuth, auth.requireRole('ADMIN', 'COORDINATOR', 'ACCOUNTANT'), autopilot.apiRouter);
  app.use('/api/sales-ai', auth.requireAuth, auth.requireRole('ADMIN', 'SALES', 'COORDINATOR', 'ACCOUNTANT'), salesAI.router);
  app.use('/api/reorder', auth.requireAuth, auth.requireRole('ADMIN', 'SALES', 'COORDINATOR', 'ACCOUNTANT'), reorder.router);
  app.use('/api/cskh', auth.requireAuth, cskhRouter);
  app.use('/api/admin', auth.requireAuth, auth.requireRole('ADMIN'), adminRouter);
  app.use('/api/reports', auth.requireAuth, auth.requireRole('ADMIN', 'ACCOUNTANT'), reportsRouter);
  app.use('/api', auth.requireAuth, auth.maskCostForSales, apiRouter);
  app.use('/api', (req, res) => res.status(404).json({ error: `Not Found: ${req.method} ${req.originalUrl}` }));

  const request = (urlPath, opts = {}) => new Promise((resolve, reject) => {
    const method = String(opts.method || 'GET').toUpperCase();
    const headers = {};
    for (const [k, v] of Object.entries(opts.headers || {})) {
      headers[k.toLowerCase()] = String(v);
    }
    let bodyBuf = null;
    if (opts.body !== undefined && opts.body !== null) {
      const raw = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
      bodyBuf = Buffer.from(raw, 'utf8');
      if (!headers['content-length']) headers['content-length'] = String(bodyBuf.length);
      if (!headers['content-type']) headers['content-type'] = 'application/json';
    }

    const reqSocket = new PassThrough();
    reqSocket.remoteAddress = '127.0.0.1';
    const req = new http.IncomingMessage(reqSocket);
    req.method = method;
    req.url = urlPath;
    req.headers = { host: '127.0.0.1', ...headers };
    if (bodyBuf !== null) req.push(bodyBuf);
    req.push(null);

    const res = new http.ServerResponse(req);
    const chunks = [];
    let settled = false;
    res.write = (chunk, enc, cb) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === 'string' ? enc : 'utf8'));
      if (typeof enc === 'function') enc();
      else if (typeof cb === 'function') cb();
      return true;
    };
    res.end = (chunk, enc, cb) => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === 'string' ? enc : 'utf8'));
      }
      if (typeof chunk === 'function') chunk();
      else if (typeof enc === 'function') enc();
      else if (typeof cb === 'function') cb();
      if (!settled) {
        settled = true;
        const buf = Buffer.concat(chunks);
        const text = buf.toString('utf8');
        resolve({
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          headers: res.getHeaders(),
          buffer: async () => buf,
          text: async () => text,
          json: async () => JSON.parse(text)
        });
      }
      return res;
    };

    try {
      app(req, res, (err) => {
        if (err && !settled) {
          settled = true;
          reject(err);
        } else if (!settled) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'Not Found' }));
        }
      });
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });

  return { request };
}

function createSnapshotAndScope() {
  const bankAccountsSnapshot = db.prepare('SELECT * FROM company_bank_accounts').all();
  const settingsSnapshot = db.prepare("SELECT key, value FROM settings WHERE key IN ('bank_name', 'bank_account', 'bank_holder')").all();
  const defaultReportTemplateSnapshot = db.prepare("SELECT config, updated_at FROM report_templates WHERE customer_id = 'DEFAULT'").get() || null;

  const tracked = {
    bankAccountIds: new Set(bankAccountsSnapshot.map(r => r.id)),
    customerIds: [],
    orderIds: [],
    statementIds: [],
    vatInvoiceIds: [],
    userIds: [],
    sessionTokens: [],
    portalTokens: [],
    partnerIds: [],
    partnerTokens: [],
    conversationIds: [],
    leadIds: [],
    reorderIds: []
  };

  return {
    snapshot: { bankAccountsSnapshot, settingsSnapshot, defaultReportTemplateSnapshot },
    tracked,
    createSession(role = 'ADMIN') {
      const s = createAuthSession(role);
      tracked.userIds.push(s.userId);
      tracked.sessionTokens.push(s.token);
      return s;
    },
    trackCustomer(id) {
      if (id && !tracked.customerIds.includes(id)) tracked.customerIds.push(id);
      return id;
    },
    trackOrder(id) {
      if (id && !tracked.orderIds.includes(id)) tracked.orderIds.push(id);
      return id;
    },
    trackStatement(id) {
      if (id && !tracked.statementIds.includes(id)) tracked.statementIds.push(id);
      return id;
    },
    trackVatInvoice(id) {
      if (id && !tracked.vatInvoiceIds.includes(id)) tracked.vatInvoiceIds.push(id);
      return id;
    },
    trackPortalToken(tok) {
      if (tok && !tracked.portalTokens.includes(tok)) tracked.portalTokens.push(tok);
      return tok;
    },
    trackPartner(id) {
      if (id && !tracked.partnerIds.includes(id)) tracked.partnerIds.push(id);
      return id;
    },
    trackPartnerToken(tok) {
      if (tok && !tracked.partnerTokens.includes(tok)) tracked.partnerTokens.push(tok);
      return tok;
    },
    trackConversation(id) {
      if (id && !tracked.conversationIds.includes(id)) tracked.conversationIds.push(id);
      return id;
    },
    trackLead(id) {
      if (id && !tracked.leadIds.includes(id)) tracked.leadIds.push(id);
      return id;
    },
    trackReorder(id) {
      if (id && !tracked.reorderIds.includes(id)) tracked.reorderIds.push(id);
      return id;
    },
    restoreAll() {
      // Thu thập thêm mọi bản ghi phát sinh qua API gắn với customers/orders đã tạo trong test
      if (tracked.customerIds.length) {
        const ph = tracked.customerIds.map(() => '?').join(',');
        db.prepare(`SELECT id FROM orders WHERE customer_id IN (${ph})`).all(...tracked.customerIds)
          .forEach(r => this.trackOrder(r.id));
        db.prepare(`SELECT id FROM statements WHERE customer_id IN (${ph})`).all(...tracked.customerIds)
          .forEach(r => this.trackStatement(r.id));
        db.prepare(`SELECT id FROM vat_invoices WHERE customer_id IN (${ph})`).all(...tracked.customerIds)
          .forEach(r => this.trackVatInvoice(r.id));
        db.prepare(`SELECT id FROM chat_conversations WHERE customer_id IN (${ph})`).all(...tracked.customerIds)
          .forEach(r => this.trackConversation(r.id));
        db.prepare(`SELECT id FROM sales_ai_leads WHERE customer_id IN (${ph})`).all(...tracked.customerIds)
          .forEach(r => this.trackLead(r.id));
        db.prepare(`SELECT id FROM reorder_reminders WHERE customer_id IN (${ph})`).all(...tracked.customerIds)
          .forEach(r => this.trackReorder(r.id));
      }
      if (tracked.orderIds.length) {
        const ph = tracked.orderIds.map(() => '?').join(',');
        db.prepare(`SELECT id FROM reorder_reminders WHERE source_order_id IN (${ph}) OR new_order_id IN (${ph})`).all(...tracked.orderIds, ...tracked.orderIds)
          .forEach(r => this.trackReorder(r.id));
        db.prepare(`SELECT id FROM sales_ai_leads WHERE source_id IN (${ph})`).all(...tracked.orderIds)
          .forEach(r => this.trackLead(r.id));
      }

      const allCurrentBankIds = db.prepare('SELECT id FROM company_bank_accounts').all().map(r => r.id);
      const testCreatedBankIds = allCurrentBankIds.filter(id => !tracked.bankAccountIds.has(id));

      db.transaction(() => {
        if (tracked.conversationIds.length) {
          const ph = tracked.conversationIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM chat_messages WHERE conversation_id IN (${ph})`).run(...tracked.conversationIds);
          db.prepare(`DELETE FROM chat_conversations WHERE id IN (${ph})`).run(...tracked.conversationIds);
        }
        if (tracked.leadIds.length) {
          const ph = tracked.leadIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM sales_ai_followups WHERE lead_id IN (${ph})`).run(...tracked.leadIds);
          db.prepare(`DELETE FROM sales_ai_leads WHERE id IN (${ph})`).run(...tracked.leadIds);
        }
        if (tracked.reorderIds.length) {
          const ph = tracked.reorderIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM reorder_reminders WHERE id IN (${ph})`).run(...tracked.reorderIds);
        }
        if (tracked.orderIds.length) {
          const ph = tracked.orderIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM job_tickets WHERE order_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM transactions WHERE order_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM order_items WHERE order_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM statement_orders WHERE order_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM audit_logs WHERE entity_id IN (${ph})`).run(...tracked.orderIds);
        }
        if (tracked.statementIds.length) {
          const ph = tracked.statementIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM statement_orders WHERE statement_id IN (${ph})`).run(...tracked.statementIds);
          db.prepare(`DELETE FROM audit_logs WHERE entity_id IN (${ph})`).run(...tracked.statementIds);
          db.prepare(`DELETE FROM statements WHERE id IN (${ph})`).run(...tracked.statementIds);
        }
        if (tracked.vatInvoiceIds.length) {
          const ph = tracked.vatInvoiceIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM audit_logs WHERE entity_id IN (${ph})`).run(...tracked.vatInvoiceIds);
          db.prepare(`DELETE FROM vat_invoices WHERE id IN (${ph})`).run(...tracked.vatInvoiceIds);
        }
        if (tracked.orderIds.length) {
          const ph = tracked.orderIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM orders WHERE id IN (${ph})`).run(...tracked.orderIds);
        }
        if (tracked.portalTokens.length) {
          const ph = tracked.portalTokens.map(() => '?').join(',');
          db.prepare(`DELETE FROM portal_sessions WHERE token IN (${ph})`).run(...tracked.portalTokens);
        }
        if (tracked.partnerTokens.length) {
          const ph = tracked.partnerTokens.map(() => '?').join(',');
          db.prepare(`DELETE FROM partner_sessions WHERE token IN (${ph})`).run(...tracked.partnerTokens);
        }
        if (tracked.partnerIds.length) {
          const ph = tracked.partnerIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM partner_sessions WHERE partner_id IN (${ph})`).run(...tracked.partnerIds);
          db.prepare(`DELETE FROM partners WHERE id IN (${ph})`).run(...tracked.partnerIds);
        }
        if (tracked.customerIds.length) {
          const ph = tracked.customerIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM customer_contacts WHERE customer_id IN (${ph})`).run(...tracked.customerIds);
          db.prepare(`DELETE FROM portal_sessions WHERE customer_id IN (${ph})`).run(...tracked.customerIds);
          db.prepare(`DELETE FROM report_templates WHERE customer_id IN (${ph})`).run(...tracked.customerIds);
          db.prepare(`DELETE FROM customers WHERE id IN (${ph})`).run(...tracked.customerIds);
        }
        if (testCreatedBankIds.length) {
          const ph = testCreatedBankIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM audit_logs WHERE entity_type = 'BANK_ACCOUNT' AND entity_id IN (${ph})`).run(...testCreatedBankIds);
        }
        if (tracked.userIds.length) {
          const ph = tracked.userIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM audit_logs WHERE user_id IN (${ph})`).run(...tracked.userIds);
          db.prepare(`DELETE FROM sessions WHERE user_id IN (${ph})`).run(...tracked.userIds);
          db.prepare(`DELETE FROM users WHERE id IN (${ph})`).run(...tracked.userIds);
        }
        if (tracked.sessionTokens.length) {
          const ph = tracked.sessionTokens.map(() => '?').join(',');
          db.prepare(`DELETE FROM sessions WHERE token IN (${ph})`).run(...tracked.sessionTokens);
        }

        // Khôi phục chính xác trạng thái ban đầu của company_bank_accounts
        db.prepare('DELETE FROM company_bank_accounts').run();
        const insBank = db.prepare(`
          INSERT INTO company_bank_accounts (
            id, bank_name, bank_code, account_no, account_holder,
            branch, label, note, is_default, is_active, sort_order, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const r of bankAccountsSnapshot) {
          insBank.run(
            r.id, r.bank_name, r.bank_code, r.account_no, r.account_holder,
            r.branch, r.label, r.note, r.is_default, r.is_active, r.sort_order, r.created_at, r.updated_at
          );
        }

        // Khôi phục chính xác settings.bank_*
        db.prepare("DELETE FROM settings WHERE key IN ('bank_name', 'bank_account', 'bank_holder')").run();
        const insSet = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
        for (const s of settingsSnapshot) {
          insSet.run(s.key, s.value);
        }

        // Khôi phục report_templates DEFAULT nếu bị thay đổi
        if (defaultReportTemplateSnapshot) {
          db.prepare(`
            INSERT INTO report_templates (customer_id, config, updated_at) VALUES ('DEFAULT', ?, ?)
            ON CONFLICT(customer_id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at
          `).run(defaultReportTemplateSnapshot.config, defaultReportTemplateSnapshot.updated_at);
        } else {
          db.prepare("DELETE FROM report_templates WHERE customer_id = 'DEFAULT'").run();
        }
      })();
    }
  };
}

function createOrderRow(scope, customerId, opts = {}) {
  const id = scope.trackOrder(uid('ord_ba'));
  const code = opts.code || `DHBA_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const total = opts.total_selling ?? 1080000;
  const vatRate = opts.vat_rate ?? 8;
  const vatAmount = opts.vat_amount ?? Math.round(total - total / (1 + vatRate / 100));
  const remaining = opts.remaining_amount ?? total;
  db.prepare(`
    INSERT INTO orders (
      id, code, type, customer_id, status, vat_rate, vat_amount,
      total_selling, total_cost, gross_profit, deposit_amount, remaining_amount,
      payment_status, notes, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'TestRunner')
  `).run(
    id, code, opts.type || 'ORDER', customerId, opts.status || 'ORDER_CONFIRMED',
    vatRate, vatAmount, total, Math.round(total * 0.6), Math.round(total * 0.4),
    Math.max(0, total - remaining), remaining,
    remaining <= 0 ? 'PAID' : 'UNPAID', opts.notes || 'Test bank account order'
  );
  db.prepare(`
    INSERT INTO order_items (
      id, order_id, item_name, specs, quantity, unit, unit_cost, total_cost, unit_price, total_price, profit
    ) VALUES (?, ?, 'Tờ rơi A4 C150', 'In 2 mặt', 1000, 'tờ', 600, 600000, 1000, 1000000, 400000)
  `).run(uid('oi_ba'), id);
  return { id, code, customer_id: customerId, total_selling: total, vat_amount: vatAmount, remaining_amount: remaining };
}

async function parseXlsxText(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const lines = [];
  wb.eachSheet((ws) => {
    ws.eachRow((row) => {
      lines.push(row.values.filter(v => v !== null && v !== undefined).map(v => String(v)).join(' | '));
    });
  });
  return lines.join('\n');
}

// ============================================================================
// BỘ KIỂM THỬ TOÀN DIỆN MULTI-BANK ACCOUNTS (MILESTONE 4)
// ============================================================================
test('Bank Accounts E2E: Schema, Legacy Sync, Admin CRUD/RBAC, Multi-Surface Resolution & Fallback', async (t) => {
  const scope = createSnapshotAndScope();
  const { request } = createTestServer();
  const adminSession = scope.createSession('ADMIN');
  const salesSession = scope.createSession('SALES');
  const acctSession = scope.createSession('ACCOUNTANT');
  const coordSession = scope.createSession('COORDINATOR');

  t.after(() => {
    scope.restoreAll();
  });

  // --------------------------------------------------------------------------
  // 1. SCHEMA & LEGACY MIGRATION + BIDIRECTIONAL PUT /api/admin/settings SYNC
  // --------------------------------------------------------------------------
  await t.test('1. Schema, legacy migration seeding & bidirectional sync with PUT /api/admin/settings', async () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
    assert.ok(tables.includes('company_bank_accounts'), 'Thiếu bảng company_bank_accounts');
    const custCols = db.prepare('PRAGMA table_info(customers)').all().map(c => c.name);
    assert.ok(custCols.includes('bank_account_id'), 'Thiếu cột customers.bank_account_id');

    const seededRows = db.prepare('SELECT * FROM company_bank_accounts').all();
    assert.ok(seededRows.length >= 1, 'Phải có ít nhất 1 tài khoản được seed từ settings.bank_*');
    const defRow = seededRows.find(r => Number(r.is_default) === 1 && Number(r.is_active) === 1);
    assert.ok(defRow, 'Phải có đúng 1 tài khoản mặc định đang hoạt động');

    const settingsRes = await request('/api/admin/settings', { headers: { Cookie: adminSession.cookie } });
    assert.equal(settingsRes.status, 200);
    const settingsJson = await settingsRes.json();
    assert.equal(settingsJson.default_bank_account.account_no, defRow.account_no);
    assert.equal(settingsJson.bank_account, defRow.account_no);
    assert.equal(settingsJson.bank_name, defRow.bank_name);

    const publicSettingsRes = await request('/api/settings', { headers: { Cookie: salesSession.cookie } });
    assert.equal(publicSettingsRes.status, 200);
    const pubSettingsJson = await publicSettingsRes.json();
    assert.equal(pubSettingsJson.default_bank_account.account_no, defRow.account_no);

    // Tạo thêm 1 tài khoản phụ Techcombank để kiểm tra collision khi PUT /api/admin/settings
    const secRes = await request('/api/admin/bank-accounts', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        bank_name: 'Techcombank',
        account_no: '1903888777666',
        account_holder: 'CONG TY IN TIA CHOP',
        label: 'TK Techcombank Test'
      }
    });
    assert.equal(secRes.status, 201);
    const secAcct = (await secRes.json()).account;
    assert.equal(secAcct.bank_code, 'TCB');

    // Collision với tài khoản đang active khác -> 400 và không mutate settings hay default account
    const collisionRes = await request('/api/admin/settings', {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: {
        bank_name: 'Techcombank',
        bank_account: '1903 8887 77666',
        bank_holder: 'CONG TY IN TIA CHOP'
      }
    });
    assert.equal(collisionRes.status, 400);

    // Invalid account_no hoặc empty bank_name -> 400
    const badAccRes = await request('/api/admin/settings', {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { bank_name: 'Vietcombank', bank_account: '12', bank_holder: 'ABC' }
    });
    assert.equal(badAccRes.status, 400);

    const emptyBankRes = await request('/api/admin/settings', {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { bank_name: '   ', bank_account: '0123456789', bank_holder: 'ABC' }
    });
    assert.equal(emptyBankRes.status, 400);

    // Cập nhật hợp lệ qua PUT /api/admin/settings -> đồng bộ ngược vào default company_bank_accounts
    const validSyncRes = await request('/api/admin/settings', {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: {
        bank_name: 'BIDV',
        bank_account: '3141 0009 99888',
        bank_holder: 'CONG TY TNHH IN TIA CHOP TEST'
      }
    });
    assert.equal(validSyncRes.status, 200);

    const afterSyncList = await (await request('/api/admin/bank-accounts', { headers: { Cookie: adminSession.cookie } })).json();
    const updatedDefault = afterSyncList.accounts.find(a => a.is_default);
    assert.equal(updatedDefault.bank_name, 'BIDV');
    assert.equal(updatedDefault.bank_code, 'BIDV');
    assert.equal(updatedDefault.account_no, '3141000999888');
    assert.equal(updatedDefault.account_holder, 'CONG TY TNHH IN TIA CHOP TEST');

    // Xóa tài khoản phụ TCB vừa tạo cho test mục 1
    const delSec = await request(`/api/admin/bank-accounts/${secAcct.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(delSec.status, 200);
  });

  // --------------------------------------------------------------------------
  // 2. ADMIN CRUD, INVARIANTS & RBAC
  // --------------------------------------------------------------------------
  let acctDefault = null;
  let acctAcb = null;
  let acctMb = null;

  await t.test('2. Admin CRUD, VietQR bank_code auto-resolution, invariants & RBAC', async () => {
    // RBAC: non-ADMIN bị chặn 403 trên /api/admin/bank-accounts*, được phép 200 trên /api/bank-accounts/options
    for (const s of [salesSession, acctSession, coordSession]) {
      const rGet = await request('/api/admin/bank-accounts', { headers: { Cookie: s.cookie } });
      assert.equal(rGet.status, 403, `${s.role} phải bị 403 khi GET /api/admin/bank-accounts`);
      const rPost = await request('/api/admin/bank-accounts', {
        method: 'POST',
        headers: { Cookie: s.cookie },
        body: { bank_name: 'ACB', account_no: '99887766', account_holder: 'TEST' }
      });
      assert.equal(rPost.status, 403, `${s.role} phải bị 403 khi POST /api/admin/bank-accounts`);
      const rOpt = await request('/api/bank-accounts/options', { headers: { Cookie: s.cookie } });
      assert.equal(rOpt.status, 200, `${s.role} phải được 200 khi GET /api/bank-accounts/options`);
    }

    // Tạo nhiều tài khoản mới & kiểm tra auto-resolve bank_code
    const createAcb = await request('/api/admin/bank-accounts', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        bank_name: 'Ngân hàng Á Châu (ACB)',
        account_no: '8888 6666 1111',
        account_holder: 'CONG TY IN TIA CHOP - ACB',
        branch: 'CN Bình Thạnh',
        label: 'TK Khách VIP ACB'
      }
    });
    assert.equal(createAcb.status, 201);
    acctAcb = (await createAcb.json()).account;
    assert.equal(acctAcb.bank_code, 'ACB');
    assert.equal(acctAcb.account_no, '888866661111');
    assert.equal(acctAcb.is_default, false);
    assert.equal(acctAcb.is_active, true);

    const createMb = await request('/api/admin/bank-accounts', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        bank_name: 'MBBank Quân Đội',
        account_no: '0909888999000',
        account_holder: 'CONG TY IN TIA CHOP - MB',
        label: 'TK Dự phòng MB'
      }
    });
    assert.equal(createMb.status, 201);
    acctMb = (await createMb.json()).account;
    assert.equal(acctMb.bank_code, 'MB');

    // Kiểm tra thêm resolveVietQrBankCode cho các ngân hàng mới
    assert.equal(bankAccounts.resolveVietQrBankCode('VietinBank'), 'ICB');
    assert.equal(bankAccounts.resolveVietQrBankCode('Eximbank'), 'EIB');
    assert.equal(bankAccounts.resolveVietQrBankCode('Cake by VPBank'), 'CAKE');

    // Trùng (bank_code, account_no) đang hoạt động -> 400
    const dupRes = await request('/api/admin/bank-accounts', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        bank_name: 'ACB',
        account_no: '888866661111',
        account_holder: 'DUP TEST'
      }
    });
    assert.equal(dupRes.status, 400);

    // Tạo default=true với is_active=false -> 400
    const inactiveDefRes = await request('/api/admin/bank-accounts', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        bank_name: 'VPBank',
        account_no: '4455667788',
        account_holder: 'TEST',
        is_default: true,
        is_active: false
      }
    });
    assert.equal(inactiveDefRes.status, 400);

    // Tạo 1 tài khoản VCB mới và đặt làm mặc định qua POST /set-default
    const createVcb = await request('/api/admin/bank-accounts', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        bank_name: 'Vietcombank',
        account_no: '0071000999111',
        account_holder: 'CONG TY IN TIA CHOP - VCB DEFAULT',
        branch: 'CN TP.HCM',
        label: 'TK Mặc định Test'
      }
    });
    assert.equal(createVcb.status, 201);
    acctDefault = (await createVcb.json()).account;
    assert.equal(acctDefault.bank_code, 'VCB');

    const setDefRes = await request(`/api/admin/bank-accounts/${acctDefault.id}/set-default`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(setDefRes.status, 200);
    acctDefault = (await setDefRes.json()).account;
    assert.equal(acctDefault.is_default, true);

    // Kiểm tra chỉ có đúng 1 default & settings.bank_* được đồng bộ
    const listAfterSetDef = await (await request('/api/admin/bank-accounts', { headers: { Cookie: adminSession.cookie } })).json();
    const defaults = listAfterSetDef.accounts.filter(a => a.is_default);
    assert.equal(defaults.length, 1);
    assert.equal(defaults[0].id, acctDefault.id);
    const settingsNow = await (await request('/api/admin/settings', { headers: { Cookie: adminSession.cookie } })).json();
    assert.equal(settingsNow.bank_account, acctDefault.account_no);
    assert.equal(settingsNow.bank_name, acctDefault.bank_name);
    assert.equal(settingsNow.bank_holder, acctDefault.account_holder);

    // Invariants: không thể xóa / tạm ngưng / bỏ default tài khoản mặc định hiện tại
    const delDefRes = await request(`/api/admin/bank-accounts/${acctDefault.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(delDefRes.status, 400);

    const deactDefRes = await request(`/api/admin/bank-accounts/${acctDefault.id}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { is_active: false }
    });
    assert.equal(deactDefRes.status, 400);

    const unsetDefRes = await request(`/api/admin/bank-accounts/${acctDefault.id}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { is_default: false }
    });
    assert.equal(unsetDefRes.status, 400);

    // Tạo tài khoản tạm ngưng rồi thử set-default -> 400; xong xóa
    const inactCreate = await request('/api/admin/bank-accounts', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        bank_name: 'TPBank',
        account_no: '1234567890',
        account_holder: 'INACTIVE TEST',
        is_active: false
      }
    });
    assert.equal(inactCreate.status, 201);
    const inactAcct = (await inactCreate.json()).account;

    const setInactDef = await request(`/api/admin/bank-accounts/${inactAcct.id}/set-default`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(setInactDef.status, 400);

    // Đảm bảo /api/bank-accounts/options không trả tài khoản ngừng sử dụng
    const optsRes = await (await request('/api/bank-accounts/options', { headers: { Cookie: salesSession.cookie } })).json();
    assert.ok(!optsRes.accounts.some(a => a.id === inactAcct.id), 'Options chỉ được trả tài khoản đang hoạt động');

    // Gán tài khoản không phải mặc định cho 1 khách hàng rồi xóa tài khoản -> khách hàng phải được gỡ (NULL) và fallback về mặc định
    const tempCustRes = await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        name: 'Khách Test Xóa TK',
        phone: '0901112233',
        bank_account_id: acctMb.id
      }
    });
    assert.equal(tempCustRes.status, 200);
    const tempCustId = scope.trackCustomer((await tempCustRes.json()).id);

    // Tạo 1 tài khoản disposable để gán rồi xóa (giữ acctMb cho các test sau)
    const dispCreate = await request('/api/admin/bank-accounts', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { bank_name: 'Sacombank', account_no: '060099988877', account_holder: 'DISPOSABLE' }
    });
    const dispAcct = (await dispCreate.json()).account;
    await request(`/api/customers/${tempCustId}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { bank_account_id: dispAcct.id }
    });
    const delDisp = await request(`/api/admin/bank-accounts/${dispAcct.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(delDisp.status, 200);
    const delDispJson = await delDisp.json();
    assert.equal(delDispJson.unassigned_customers_count, 1);

    const custRowAfterDel = db.prepare('SELECT bank_account_id FROM customers WHERE id = ?').get(tempCustId);
    assert.equal(custRowAfterDel.bank_account_id, null);
    assert.equal(bankAccounts.resolveCustomerBankAccount(tempCustId).id, acctDefault.id);

    // Dọn inactAcct
    await request(`/api/admin/bank-accounts/${inactAcct.id}`, { method: 'DELETE', headers: { Cookie: adminSession.cookie } });
  });

  // --------------------------------------------------------------------------
  // 3. CUSTOMER SELECTION & FALLBACK ACROSS ALL SURFACES
  // --------------------------------------------------------------------------
  let custDedicatedId = null;
  let custDefaultId = null;
  let ordDedicated = null;
  let ordDefault = null;
  let stDedicatedId = null;
  let stDefaultId = null;
  let viDedicatedId = null;
  let viDefaultId = null;
  let convDedicatedId = null;
  let convDefaultId = null;
  let leadDedicatedId = null;
  let leadDefaultId = null;
  let portalCookieDedicated = null;
  let portalCookieDefault = null;

  await t.test('3. Customer-specific vs default fallback across ALL ERP, Reports, Portal, Partner, CSKH, Reorder & Sales AI surfaces', async () => {
    // Ghi đè DEFAULT report_template.bank_info để chứng minh không bao giờ che khuất default company_bank_accounts
    db.prepare(`
      INSERT INTO report_templates (customer_id, config, updated_at) VALUES ('DEFAULT', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(customer_id) DO UPDATE SET config = excluded.config, updated_at = CURRENT_TIMESTAMP
    `).run(JSON.stringify({ bank_info: 'SHADOW_OLD_BANK_999999' }));

    // Tạo 2 khách hàng: 1 khách chọn riêng acctAcb, 1 khách không chọn (NULL)
    const phoneDed = `091${String(Date.now()).slice(-7)}`;
    const phoneDef = `092${String(Date.now()).slice(-7)}`;

    const rCustDed = await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        code: uid('KHDED').slice(0, 12).toUpperCase(),
        name: 'Công Ty Riêng ACB',
        phone: phoneDed,
        customer_group: 'CORPORATE',
        portal_pin: '1234',
        bank_account_id: acctAcb.id
      }
    });
    assert.equal(rCustDed.status, 200);
    custDedicatedId = scope.trackCustomer((await rCustDed.json()).id);

    const rCustDef = await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        code: uid('KHDEF').slice(0, 12).toUpperCase(),
        name: 'Công Ty Mặc Định',
        phone: phoneDef,
        customer_group: 'CORPORATE',
        portal_pin: '1234',
        bank_account_id: null
      }
    });
    assert.equal(rCustDef.status, 200);
    custDefaultId = scope.trackCustomer((await rCustDef.json()).id);

    // 3a. GET /api/customers
    const custsList = await (await request('/api/customers', { headers: { Cookie: adminSession.cookie } })).json();
    const cDed = custsList.find(c => c.id === custDedicatedId);
    const cDef = custsList.find(c => c.id === custDefaultId);
    assert.equal(cDed.selected_bank_account.id, acctAcb.id);
    assert.equal(cDed.resolved_bank_account.id, acctAcb.id);
    assert.equal(cDed.resolved_bank_account.is_customer_specific, true);
    assert.equal(cDef.selected_bank_account, null);
    assert.equal(cDef.resolved_bank_account.id, acctDefault.id);
    assert.equal(cDef.resolved_bank_account.is_customer_specific, false);

    // Tạo đơn hàng, bảng kê, hóa đơn VAT cho cả 2 khách
    ordDedicated = createOrderRow(scope, custDedicatedId);
    ordDefault = createOrderRow(scope, custDefaultId);

    // 3b. GET /api/orders & GET /api/orders/:id
    const ordersList = await (await request('/api/orders?limit=200', { headers: { Cookie: adminSession.cookie } })).json();
    const listOrdDed = ordersList.find(o => o.id === ordDedicated.id);
    const listOrdDef = ordersList.find(o => o.id === ordDefault.id);
    assert.equal(listOrdDed.resolved_bank_account.account_no, acctAcb.account_no);
    assert.equal(listOrdDef.resolved_bank_account.account_no, acctDefault.account_no);

    const detOrdDed = await (await request(`/api/orders/${ordDedicated.id}`, { headers: { Cookie: adminSession.cookie } })).json();
    const detOrdDef = await (await request(`/api/orders/${ordDefault.id}`, { headers: { Cookie: adminSession.cookie } })).json();
    assert.equal(detOrdDed.resolved_bank_account.account_no, acctAcb.account_no);
    assert.equal(detOrdDef.resolved_bank_account.account_no, acctDefault.account_no);

    // 3c. buildVietQrInfo & GET /api/autopilot/config
    const qrDed = autopilot.buildVietQrInfo(ordDedicated);
    const qrDef = autopilot.buildVietQrInfo(ordDefault);
    assert.equal(qrDed.bank_code, 'ACB');
    assert.equal(qrDed.account_no, acctAcb.account_no);
    assert.equal(qrDed.is_customer_specific, true);
    assert.ok(qrDed.qr_url.includes(`ACB-${acctAcb.account_no}`));

    assert.equal(qrDef.bank_code, 'VCB');
    assert.equal(qrDef.account_no, acctDefault.account_no);
    assert.equal(qrDef.is_customer_specific, false);
    assert.ok(qrDef.qr_url.includes(`VCB-${acctDefault.account_no}`));

    const apCfg = await (await request('/api/autopilot/config', { headers: { Cookie: adminSession.cookie } })).json();
    assert.equal(apCfg.bank_account, acctDefault.account_no);
    assert.equal(apCfg.bank_code, 'VCB');

    // 3d. Web-to-Print Portal (/catalog, /auth/me, POST /orders, GET /orders/:id/vietqr)
    const anonCatalog = await (await request('/api/portal/catalog')).json();
    assert.equal(anonCatalog.company.bank_account, acctDefault.account_no);
    assert.equal(anonCatalog.company.bank_code, 'VCB');

    const loginDed = await request('/api/portal/auth/login', {
      method: 'POST',
      body: { phone: phoneDed, pin: '1234' }
    });
    assert.equal(loginDed.status, 200);
    portalCookieDedicated = String(loginDed.headers['set-cookie']).split(';')[0];
    scope.trackPortalToken(portalCookieDedicated.split('=')[1]);

    const loginDef = await request('/api/portal/auth/login', {
      method: 'POST',
      body: { phone: phoneDef, pin: '1234' }
    });
    assert.equal(loginDef.status, 200);
    portalCookieDefault = String(loginDef.headers['set-cookie']).split(';')[0];
    scope.trackPortalToken(portalCookieDefault.split('=')[1]);

    const catDed = await (await request('/api/portal/catalog', { headers: { Cookie: portalCookieDedicated } })).json();
    assert.equal(catDed.company.bank_account, acctAcb.account_no);
    assert.equal(catDed.company.bank_code, 'ACB');

    const catDef = await (await request('/api/portal/catalog', { headers: { Cookie: portalCookieDefault } })).json();
    assert.equal(catDef.company.bank_account, acctDefault.account_no);
    assert.equal(catDef.company.bank_code, 'VCB');

    const meDed = await (await request('/api/portal/auth/me', { headers: { Cookie: portalCookieDedicated } })).json();
    assert.equal(meDed.customer.effective_bank_account.account_no, acctAcb.account_no);
    assert.equal(meDed.customer.effective_bank_account.note, undefined);

    const meDef = await (await request('/api/portal/auth/me', { headers: { Cookie: portalCookieDefault } })).json();
    assert.equal(meDef.customer.effective_bank_account.account_no, acctDefault.account_no);

    const pOrdDedRes = await request('/api/portal/orders', {
      method: 'POST',
      headers: { Cookie: portalCookieDedicated },
      body: { group: 'DIGITAL', widthMm: 210, heightMm: 297, quantity: 100, paper: 'C150', sides: 2 }
    });
    assert.equal(pOrdDedRes.status, 200);
    const pOrdDed = await pOrdDedRes.json();
    scope.trackOrder(pOrdDed.order_id);
    assert.equal(pOrdDed.vietqr.account_no, acctAcb.account_no);
    assert.equal(pOrdDed.vietqr.bank_code, 'ACB');

    const pQrDed = await (await request(`/api/portal/orders/${pOrdDed.order_id}/vietqr`, { headers: { Cookie: portalCookieDedicated } })).json();
    assert.equal(pQrDed.vietqr.account_no, acctAcb.account_no);

    const pOrdDefRes = await request('/api/portal/orders', {
      method: 'POST',
      headers: { Cookie: portalCookieDefault },
      body: { group: 'DIGITAL', widthMm: 210, heightMm: 297, quantity: 100, paper: 'C150', sides: 2 }
    });
    assert.equal(pOrdDefRes.status, 200);
    const pOrdDef = await pOrdDefRes.json();
    scope.trackOrder(pOrdDef.order_id);
    assert.equal(pOrdDef.vietqr.account_no, acctDefault.account_no);
    assert.equal(pOrdDef.vietqr.bank_code, 'VCB');

    const pQrDef = await (await request(`/api/portal/orders/${pOrdDef.order_id}/vietqr`, { headers: { Cookie: portalCookieDefault } })).json();
    assert.equal(pQrDef.vietqr.account_no, acctDefault.account_no);

    // 3e. Partner Portal (POST /api/partner/orders)
    const ptPhone = `093${String(Date.now()).slice(-7)}`;
    const ptRegRes = await request('/api/partner/auth/register', {
      method: 'POST',
      body: { name: 'Đối Tác Test Bank', phone: ptPhone, pin: '1234' }
    });
    assert.equal(ptRegRes.status, 200);
    const ptReg = await ptRegRes.json();
    scope.trackPartner(ptReg.partner.id);
    const ptCookie = String(ptRegRes.headers['set-cookie']).split(';')[0];
    scope.trackPartnerToken(ptCookie.split('=')[1]);

    // Đặt đơn cho khách có tài khoản riêng (match by phoneDed) vs khách mặc định (match by phoneDef)
    const ptOrdDedRes = await request('/api/partner/orders', {
      method: 'POST',
      headers: { Cookie: ptCookie },
      body: { client_name: 'KH Riêng Partner', client_phone: phoneDed, group: 'DIGITAL', widthMm: 210, heightMm: 297, quantity: 100, paper: 'C150', sides: 2 }
    });
    assert.equal(ptOrdDedRes.status, 201);
    const ptOrdDed = await ptOrdDedRes.json();
    scope.trackOrder(ptOrdDed.order_id);
    assert.equal(ptOrdDed.vietqr.account_no, acctAcb.account_no);
    assert.equal(ptOrdDed.vietqr.bank_code, 'ACB');

    const ptOrdDefRes = await request('/api/partner/orders', {
      method: 'POST',
      headers: { Cookie: ptCookie },
      body: { client_name: 'KH Mặc Định Partner', client_phone: phoneDef, group: 'DIGITAL', widthMm: 210, heightMm: 297, quantity: 100, paper: 'C150', sides: 2 }
    });
    assert.equal(ptOrdDefRes.status, 201);
    const ptOrdDef = await ptOrdDefRes.json();
    scope.trackOrder(ptOrdDef.order_id);
    assert.equal(ptOrdDef.vietqr.account_no, acctDefault.account_no);
    assert.equal(ptOrdDef.vietqr.bank_code, 'VCB');

    // 3f. Reports: /debt (json, html, xlsx), /payment-request, /statements/:id/export (html, xlsx), /vat-invoices/:id/print
    const debtJsonDed = await (await request(`/api/reports/debt?customer_id=${custDedicatedId}&format=json`, { headers: { Cookie: adminSession.cookie } })).json();
    const debtJsonDef = await (await request(`/api/reports/debt?customer_id=${custDefaultId}&format=json`, { headers: { Cookie: adminSession.cookie } })).json();
    assert.equal(debtJsonDed.resolved_bank_account.account_no, acctAcb.account_no);
    assert.equal(debtJsonDef.resolved_bank_account.account_no, acctDefault.account_no);

    const debtHtmlDed = await (await request(`/api/reports/debt?customer_id=${custDedicatedId}&format=html`, { headers: { Cookie: adminSession.cookie } })).text();
    const debtHtmlDef = await (await request(`/api/reports/debt?customer_id=${custDefaultId}&format=html`, { headers: { Cookie: adminSession.cookie } })).text();
    assert.ok(debtHtmlDed.includes(acctAcb.account_no) && debtHtmlDed.includes(`ACB-${acctAcb.account_no}`), 'Debt HTML phải render TK riêng + VietQR');
    assert.ok(debtHtmlDef.includes(acctDefault.account_no) && debtHtmlDef.includes(`VCB-${acctDefault.account_no}`), 'Debt HTML phải render TK mặc định + VietQR');
    assert.equal(debtHtmlDef.includes('SHADOW_OLD_BANK_999999'), false, 'DEFAULT report_templates.bank_info không được che khuất TK mặc định');

    const debtXlsxDedBuf = await (await request(`/api/reports/debt?customer_id=${custDedicatedId}&format=xlsx`, { headers: { Cookie: adminSession.cookie } })).buffer();
    const debtXlsxDefBuf = await (await request(`/api/reports/debt?customer_id=${custDefaultId}&format=xlsx`, { headers: { Cookie: adminSession.cookie } })).buffer();
    const debtXlsxDedTxt = await parseXlsxText(debtXlsxDedBuf);
    const debtXlsxDefTxt = await parseXlsxText(debtXlsxDefBuf);
    assert.ok(debtXlsxDedTxt.includes(acctAcb.account_no));
    assert.ok(debtXlsxDefTxt.includes(acctDefault.account_no));
    assert.equal(debtXlsxDefTxt.includes('SHADOW_OLD_BANK_999999'), false);

    const prDed = await (await request(`/api/reports/payment-request?customer_id=${custDedicatedId}`, { headers: { Cookie: adminSession.cookie } })).text();
    const prDef = await (await request(`/api/reports/payment-request?customer_id=${custDefaultId}`, { headers: { Cookie: adminSession.cookie } })).text();
    assert.ok(prDed.includes(acctAcb.account_no) && prDed.includes(`ACB-${acctAcb.account_no}`));
    assert.ok(prDef.includes(acctDefault.account_no) && prDef.includes(`VCB-${acctDefault.account_no}`));
    assert.equal(prDef.includes('SHADOW_OLD_BANK_999999'), false);

    // Tạo bảng kê & xuất HTML + XLSX
    stDedicatedId = scope.trackStatement(uid('st_ded'));
    stDefaultId = scope.trackStatement(uid('st_def'));
    db.prepare(`
      INSERT INTO statements (id, code, title, customer_id, orders_count, subtotal, vat_amount, total_amount, deposit_amount, remaining_amount, status, created_by)
      VALUES (?, ?, 'Bảng kê Test Riêng', ?, 1, 1000000, 80000, 1080000, 0, 1080000, 'DRAFT', 'TestRunner')
    `).run(stDedicatedId, `BK_DED_${Date.now().toString().slice(-5)}`, custDedicatedId);
    db.prepare('INSERT INTO statement_orders (statement_id, order_id) VALUES (?, ?)').run(stDedicatedId, ordDedicated.id);

    db.prepare(`
      INSERT INTO statements (id, code, title, customer_id, orders_count, subtotal, vat_amount, total_amount, deposit_amount, remaining_amount, status, created_by)
      VALUES (?, ?, 'Bảng kê Test Mặc Định', ?, 1, 1000000, 80000, 1080000, 0, 1080000, 'DRAFT', 'TestRunner')
    `).run(stDefaultId, `BK_DEF_${Date.now().toString().slice(-5)}`, custDefaultId);
    db.prepare('INSERT INTO statement_orders (statement_id, order_id) VALUES (?, ?)').run(stDefaultId, ordDefault.id);

    const stHtmlDed = await (await request(`/api/reports/statements/${stDedicatedId}/export?format=html`, { headers: { Cookie: adminSession.cookie } })).text();
    const stHtmlDef = await (await request(`/api/reports/statements/${stDefaultId}/export?format=html`, { headers: { Cookie: adminSession.cookie } })).text();
    assert.ok(stHtmlDed.includes(acctAcb.account_no) && stHtmlDed.includes(`ACB-${acctAcb.account_no}`));
    assert.ok(stHtmlDef.includes(acctDefault.account_no) && stHtmlDef.includes(`VCB-${acctDefault.account_no}`));

    const stXlsxDed = await parseXlsxText(await (await request(`/api/reports/statements/${stDedicatedId}/export?format=xlsx`, { headers: { Cookie: adminSession.cookie } })).buffer());
    const stXlsxDef = await parseXlsxText(await (await request(`/api/reports/statements/${stDefaultId}/export?format=xlsx`, { headers: { Cookie: adminSession.cookie } })).buffer());
    assert.ok(stXlsxDed.includes(acctAcb.account_no));
    assert.ok(stXlsxDef.includes(acctDefault.account_no));

    // Tạo hóa đơn VAT & kiểm tra /vat-invoices/:id/print
    viDedicatedId = scope.trackVatInvoice(uid('vi_ded'));
    viDefaultId = scope.trackVatInvoice(uid('vi_def'));
    const invNoDed = `HD_DED_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const invNoDef = `HD_DEF_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    db.prepare(`
      INSERT INTO vat_invoices (id, invoice_no, invoice_date, mode, customer_id, subtotal, vat_amount, total, status, payment_status, paid_amount)
      VALUES (?, ?, '2026-12-28', 'ORDER', ?, 1000000, 80000, 1080000, 'ACTIVE', 'UNPAID', 0)
    `).run(viDedicatedId, invNoDed, custDedicatedId);
    db.prepare('UPDATE orders SET vat_invoice_id = ?, vat_invoice_no = ?, vat_invoiced_at = ? WHERE id = ?')
      .run(viDedicatedId, invNoDed, '2026-12-28', ordDedicated.id);

    db.prepare(`
      INSERT INTO vat_invoices (id, invoice_no, invoice_date, mode, customer_id, subtotal, vat_amount, total, status, payment_status, paid_amount)
      VALUES (?, ?, '2026-12-28', 'ORDER', ?, 1000000, 80000, 1080000, 'ACTIVE', 'UNPAID', 0)
    `).run(viDefaultId, invNoDef, custDefaultId);
    db.prepare('UPDATE orders SET vat_invoice_id = ?, vat_invoice_no = ?, vat_invoiced_at = ? WHERE id = ?')
      .run(viDefaultId, invNoDef, '2026-12-28', ordDefault.id);

    const viPrintDed = await (await request(`/api/reports/vat-invoices/${viDedicatedId}/print`, { headers: { Cookie: adminSession.cookie } })).text();
    const viPrintDef = await (await request(`/api/reports/vat-invoices/${viDefaultId}/print`, { headers: { Cookie: adminSession.cookie } })).text();
    assert.ok(viPrintDed.includes(acctAcb.account_no) && viPrintDed.includes(`ACB-${acctAcb.account_no}`));
    assert.ok(viPrintDef.includes(acctDefault.account_no) && viPrintDef.includes(`VCB-${acctDefault.account_no}`));

    // 3g. CSKH: createQuoteAndVietQrForConversation & GET /api/cskh/conversations/:id/customer-summary
    convDedicatedId = scope.trackConversation(uid('conv_ded'));
    convDefaultId = scope.trackConversation(uid('conv_def'));
    db.prepare(`
      INSERT INTO chat_conversations (id, channel_id, platform, sender_id, sender_name, sender_phone, customer_id, status)
      VALUES (?, 'channel_fb_main', 'FACEBOOK', ?, 'Khách CSKH Riêng', ?, ?, 'OPEN')
    `).run(convDedicatedId, uid('psid_ded'), phoneDed, custDedicatedId);
    db.prepare(`
      INSERT INTO chat_conversations (id, channel_id, platform, sender_id, sender_name, sender_phone, customer_id, status)
      VALUES (?, 'channel_fb_main', 'FACEBOOK', ?, 'Khách CSKH Mặc Định', ?, ?, 'OPEN')
    `).run(convDefaultId, uid('psid_def'), phoneDef, custDefaultId);

    const sumDed = await (await request(`/api/cskh/conversations/${convDedicatedId}/customer-summary`, { headers: { Cookie: adminSession.cookie } })).json();
    const sumDef = await (await request(`/api/cskh/conversations/${convDefaultId}/customer-summary`, { headers: { Cookie: adminSession.cookie } })).json();
    assert.equal(sumDed.resolved_bank_account.account_no, acctAcb.account_no);
    assert.equal(sumDef.resolved_bank_account.account_no, acctDefault.account_no);

    const convDedRow = db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(convDedicatedId);
    const convDefRow = db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(convDefaultId);
    const cskhQuoteDed = cskhRouter.createQuoteAndVietQrForConversation(convDedRow, {
      items: [{ item_name: 'Namecard C300', quantity: 5, unit: 'hộp', unit_price: 50000 }],
      deposit_percent: 50
    }, 'TestRunner');
    scope.trackOrder(cskhQuoteDed.order_id);
    assert.equal(cskhQuoteDed.vietqr.account_no, acctAcb.account_no);
    assert.equal(cskhQuoteDed.vietqr.bank_code, 'ACB');
    assert.ok(cskhQuoteDed.message_text.includes(acctAcb.account_no));

    const cskhQuoteDef = cskhRouter.createQuoteAndVietQrForConversation(convDefRow, {
      items: [{ item_name: 'Namecard C300', quantity: 5, unit: 'hộp', unit_price: 50000 }],
      deposit_percent: 50
    }, 'TestRunner');
    scope.trackOrder(cskhQuoteDef.order_id);
    assert.equal(cskhQuoteDef.vietqr.account_no, acctDefault.account_no);
    assert.equal(cskhQuoteDef.vietqr.bank_code, 'VCB');
    assert.ok(cskhQuoteDef.message_text.includes(acctDefault.account_no));

    // 3h. Reorder: createQuickReorderFromOrder
    const reDed = reorder.createQuickReorderFromOrder(ordDedicated.id, 'TestRunner');
    scope.trackOrder(reDed.order_id);
    assert.equal(reDed.vietqr.account_no, acctAcb.account_no);
    assert.equal(reDed.vietqr.bank_code, 'ACB');

    const reDef = reorder.createQuickReorderFromOrder(ordDefault.id, 'TestRunner');
    scope.trackOrder(reDef.order_id);
    assert.equal(reDef.vietqr.account_no, acctDefault.account_no);
    assert.equal(reDef.vietqr.bank_code, 'VCB');

    // 3i. Sales AI: POST /api/sales-ai/leads/:id/script (generateClosingScript)
    leadDedicatedId = scope.trackLead(uid('lead_ded'));
    leadDefaultId = scope.trackLead(uid('lead_def'));
    db.prepare(`
      INSERT INTO sales_ai_leads (id, source_type, source_id, customer_id, customer_name, title, estimated_value, stage)
      VALUES (?, 'QUOTE', ?, ?, 'Lead Riêng ACB', 'Báo giá test riêng', 1080000, 'QUOTED')
    `).run(leadDedicatedId, ordDedicated.id, custDedicatedId);
    db.prepare(`
      INSERT INTO sales_ai_leads (id, source_type, source_id, customer_id, customer_name, title, estimated_value, stage)
      VALUES (?, 'QUOTE', ?, ?, 'Lead Mặc Định', 'Báo giá test mặc định', 1080000, 'QUOTED')
    `).run(leadDefaultId, ordDefault.id, custDefaultId);

    const saDed = await (await request(`/api/sales-ai/leads/${leadDedicatedId}/script`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { scenario: 'DEPOSIT' }
    })).json();
    assert.equal(saDed.vietqr.account_no, acctAcb.account_no);
    assert.equal(saDed.vietqr.qr_url, saDed.vietqr.qrUrl);

    const saDef = await (await request(`/api/sales-ai/leads/${leadDefaultId}/script`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { scenario: 'DEPOSIT' }
    })).json();
    assert.equal(saDef.vietqr.account_no, acctDefault.account_no);
    assert.equal(saDef.vietqr.qr_url, saDef.vietqr.qrUrl);
  });

  // --------------------------------------------------------------------------
  // 4. DYNAMIC DEFAULT SWITCHING, DEACTIVATION FALLBACK & VALIDATION
  // --------------------------------------------------------------------------
  await t.test('4. Switching default updates fallback customers; deactivating assigned account falls back immediately; validation rejects bad IDs', async () => {
    // Đổi tài khoản mặc định sang acctMb (MBBank)
    const switchRes = await request(`/api/admin/bank-accounts/${acctMb.id}/set-default`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(switchRes.status, 200);

    // Khách mặc định tự động cập nhật sang acctMb trên mọi surface, khách riêng vẫn giữ acctAcb
    const custsAfterSwitch = await (await request('/api/customers', { headers: { Cookie: adminSession.cookie } })).json();
    const cDef1 = custsAfterSwitch.find(c => c.id === custDefaultId);
    const cDed1 = custsAfterSwitch.find(c => c.id === custDedicatedId);
    assert.equal(cDef1.resolved_bank_account.account_no, acctMb.account_no);
    assert.equal(cDef1.resolved_bank_account.bank_code, 'MB');
    assert.equal(cDed1.resolved_bank_account.account_no, acctAcb.account_no);

    assert.equal(autopilot.buildVietQrInfo(ordDefault).account_no, acctMb.account_no);
    assert.equal(autopilot.buildVietQrInfo(ordDedicated).account_no, acctAcb.account_no);

    const debtDefAfterSwitch = await (await request(`/api/reports/debt?customer_id=${custDefaultId}&format=html`, { headers: { Cookie: adminSession.cookie } })).text();
    assert.ok(debtDefAfterSwitch.includes(acctMb.account_no) && debtDefAfterSwitch.includes(`MB-${acctMb.account_no}`));

    const catDefAfterSwitch = await (await request('/api/portal/catalog', { headers: { Cookie: portalCookieDefault } })).json();
    assert.equal(catDefAfterSwitch.company.bank_account, acctMb.account_no);

    // Tạm ngưng acctAcb (tài khoản riêng không phải mặc định của custDedicatedId)
    const deactAcb = await request(`/api/admin/bank-accounts/${acctAcb.id}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { is_active: false }
    });
    assert.equal(deactAcb.status, 200);

    // Kiểm tra: selected_bank_account giữ nguyên is_active === false để Admin nhìn thấy, còn resolved_bank_account fallback ngay sang acctMb
    const custsAfterDeact = await (await request('/api/customers', { headers: { Cookie: adminSession.cookie } })).json();
    const cDed2 = custsAfterDeact.find(c => c.id === custDedicatedId);
    assert.equal(cDed2.selected_bank_account.id, acctAcb.id);
    assert.equal(cDed2.selected_bank_account.is_active, false);
    assert.equal(cDed2.resolved_bank_account.id, acctMb.id);
    assert.equal(cDed2.resolved_bank_account.account_no, acctMb.account_no);
    assert.equal(cDed2.resolved_bank_account.is_customer_specific, false);

    // Các surface của custDedicatedId cũng fallback ngay sang acctMb
    assert.equal(autopilot.buildVietQrInfo(ordDedicated).account_no, acctMb.account_no);
    const detOrdDed2 = await (await request(`/api/orders/${ordDedicated.id}`, { headers: { Cookie: adminSession.cookie } })).json();
    assert.equal(detOrdDed2.resolved_bank_account.account_no, acctMb.account_no);
    const prDed2 = await (await request(`/api/reports/payment-request?customer_id=${custDedicatedId}`, { headers: { Cookie: adminSession.cookie } })).text();
    assert.ok(prDed2.includes(acctMb.account_no));
    const stDed2 = await (await request(`/api/reports/statements/${stDedicatedId}/export?format=html`, { headers: { Cookie: adminSession.cookie } })).text();
    assert.ok(stDed2.includes(acctMb.account_no));
    const viDed2 = await (await request(`/api/reports/vat-invoices/${viDedicatedId}/print`, { headers: { Cookie: adminSession.cookie } })).text();
    assert.ok(viDed2.includes(acctMb.account_no));
    const pQrDed2 = await (await request(`/api/portal/orders/${ordDedicated.id}/vietqr`, { headers: { Cookie: portalCookieDedicated } })).json();
    if (pQrDed2.vietqr) assert.equal(pQrDed2.vietqr.account_no, acctMb.account_no);

    // Validation: gán bank_account_id không tồn tại hoặc đang inactive -> 400
    const badPostNonexist = await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { name: 'Bad Bank KH', phone: '0900001122', bank_account_id: 'cba_nonexistent_999' }
    });
    assert.equal(badPostNonexist.status, 400);

    const badPostInact = await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { name: 'Bad Inactive Bank KH', phone: '0900001133', bank_account_id: acctAcb.id }
    });
    assert.equal(badPostInact.status, 400);

    const badPutInact = await request(`/api/customers/${custDefaultId}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { bank_account_id: acctAcb.id }
    });
    assert.equal(badPutInact.status, 400);

    // Gỡ bank_account_id về null trên custDedicatedId -> thành công
    const clearCustBank = await request(`/api/customers/${custDedicatedId}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { bank_account_id: null }
    });
    assert.equal(clearCustBank.status, 200);
    assert.equal(db.prepare('SELECT bank_account_id FROM customers WHERE id = ?').get(custDedicatedId).bank_account_id, null);
  });

  // --------------------------------------------------------------------------
  // 5. FRONTEND UI CONTRACT & orders.js VM CHECKS
  // --------------------------------------------------------------------------
  await t.test('5. Frontend UI DOM contracts & orders.js resolveOrderBankAccount / XSS escaping via node:vm', async () => {
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const modalsHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'partials', 'modals.html'), 'utf8');
    const customersJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'customers.js'), 'utf8');
    const adminJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');
    const ordersJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'orders.js'), 'utf8');

    // Kiểm tra DOM IDs bắt buộc
    assert.ok(indexHtml.includes('id="admin-sub-bank-accounts"'));
    assert.ok(indexHtml.includes('data-admin-sub="bank-accounts"'));
    assert.ok(indexHtml.includes('id="admin-bank-accounts-table"'));
    assert.ok(indexHtml.includes('id="admin-template-default-bank-box"'));
    assert.ok(modalsHtml.includes('id="modal-bank-account"'));
    assert.ok(modalsHtml.includes('id="cust-bank-account-id"'));
    assert.ok(modalsHtml.includes('id="pay-bank-info-box"'));

    // Không còn editable bank_name / bank_account / bank_holder trong #admin-settings-form
    const formMatch = indexHtml.match(/<form[^>]*id="admin-settings-form"[\s\S]*?<\/form>/);
    assert.ok(formMatch, 'Phải tìm thấy #admin-settings-form');
    for (const forbidden of ['name="bank_name"', 'name="bank_account"', 'name="bank_holder"']) {
      assert.equal(formMatch[0].includes(forbidden), false, `#admin-settings-form không được chứa input ${forbidden}`);
    }

    // Kiểm tra colspan parity trên #customers-main-table (12 cột) & #admin-bank-accounts-table (6 cột)
    const custTableMatch = indexHtml.match(/<table[^>]*id="customers-main-table"[\s\S]*?<\/table>/);
    assert.ok(custTableMatch);
    const custThCount = (custTableMatch[0].match(/<th\b/g) || []).length;
    assert.equal(custThCount, 12, '#customers-main-table phải có đúng 12 cột <th>');
    assert.ok(customersJs.includes('colspan="12"'), 'customers.js empty state phải dùng colspan="12"');

    const bankTableMatch = indexHtml.match(/<table[^>]*id="admin-bank-accounts-table"[\s\S]*?<\/table>/);
    assert.ok(bankTableMatch);
    const bankThCount = (bankTableMatch[0].match(/<th\b/g) || []).length;
    assert.equal(bankThCount, 6, '#admin-bank-accounts-table phải có đúng 6 cột <th>');
    assert.ok(indexHtml.includes('colspan="6"') && adminJs.includes('colspan="6"'));

    // VM test cho orders.js: resolveOrderBankAccount precedence & XSS escaping
    const els = new Map();
    const makeEl = (id) => {
      if (!els.has(id)) {
        els.set(id, {
          id,
          complete: true,
          innerHTML: '',
          textContent: '',
          value: '',
          style: {},
          classList: { add() {}, remove() {}, contains() { return false; } }
        });
      }
      return els.get(id);
    };

    const sandbox = {
      console,
      Math,
      Number,
      String,
      Array,
      Object,
      Date,
      Set,
      Map,
      JSON,
      Promise,
      encodeURIComponent,
      setTimeout: (fn) => { if (typeof fn === 'function') queueMicrotask(fn); return 0; },
      clearTimeout: () => {},
      alert: () => {},
      confirm: () => true,
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      window: { print: () => {}, Admin: null },
      document: {
        getElementById: (id) => makeEl(id),
        querySelector: () => null,
        querySelectorAll: () => []
      },
      App: {
        state: {
          customers: [
            {
              id: 'c_xss',
              resolved_bank_account: {
                id: 'b_cust',
                bank_name: 'ACB<img src=x onerror=alert(1)>',
                bank_code: 'ACB',
                account_no: '99887766<script>1</script>',
                account_holder: 'CONG TY "XSS" & <TEST>',
                is_customer_specific: true
              }
            }
          ],
          orders: [
            {
              id: 'ord_cust',
              code: 'DH_CUST_1',
              customer_id: 'c_xss',
              customer_name: 'Khách XSS',
              created_at: '2026-12-28T00:00:00Z',
              total_selling: 500000,
              remaining_amount: 500000,
              payment_status: 'UNPAID',
              status: 'ORDER_CONFIRMED',
              items: [{ item_name: 'Sticker', specs: '', quantity: 100, unit: 'con', unit_price: 5000, total_price: 500000 }],
              resolved_bank_account: {
                id: 'b_stale_order',
                bank_name: 'Techcombank',
                bank_code: 'TCB',
                account_no: '0000000000',
                account_holder: 'STALE ORDER BANK',
                is_customer_specific: false
              }
            },
            {
              id: 'ord_order_only',
              code: 'DH_ORD_2',
              customer_id: 'c_not_in_state',
              customer_name: 'Khách 2',
              created_at: '2026-12-28T00:00:00Z',
              total_selling: 500000,
              remaining_amount: 500000,
              payment_status: 'UNPAID',
              status: 'ORDER_CONFIRMED',
              items: [{ item_name: 'Sticker', specs: '', quantity: 100, unit: 'con', unit_price: 5000, total_price: 500000 }],
              resolved_bank_account: {
                id: 'b_order',
                bank_name: 'MBBank',
                bank_code: 'MB',
                account_no: '555566667777',
                account_holder: 'ORDER BANK',
                is_customer_specific: true
              }
            },
            {
              id: 'ord_fallback',
              code: 'DH_FB_3',
              customer_id: 'c_none',
              customer_name: 'Khách 3',
              created_at: '2026-12-28T00:00:00Z',
              total_selling: 500000,
              remaining_amount: 500000,
              payment_status: 'UNPAID',
              status: 'ORDER_CONFIRMED',
              items: [{ item_name: 'Sticker', specs: '', quantity: 100, unit: 'con', unit_price: 5000, total_price: 500000 }]
            }
          ],
          settings: {
            company_name: 'IN TIA CHỚP',
            default_bank_account: {
              id: 'b_def',
              bank_name: 'Vietcombank',
              bank_code: 'VCB',
              account_no: '0721000556346',
              account_holder: 'DEFAULT HOLDER',
              is_customer_specific: false
            }
          }
        },
        escapeHtml(s) {
          return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        },
        formatNumber(n) { return String(Math.round(Number(n) || 0)); },
        formatCurrency(n) { return String(Math.round(Number(n) || 0)) + ' đ'; },
        cleanSpecsForCustomer(s) { return s || ''; },
        async getPrintSettings() { return this.state.settings; }
      }
    };
    sandbox.window.App = sandbox.App;

    vm.runInNewContext(ordersJs, sandbox, { filename: 'orders.js' });
    const App = sandbox.App;

    // 1. Precedence: fresh state.customers > order.resolved_bank_account > settings.default_bank_account > legacy
    const r1 = App.resolveOrderBankAccount(App.state.orders[0], App.state.settings);
    assert.equal(r1.id, 'b_cust', 'Phải ưu tiên state.customers[id].resolved_bank_account hơn order.resolved_bank_account');

    const r2 = App.resolveOrderBankAccount(App.state.orders[1], App.state.settings);
    assert.equal(r2.id, 'b_order', 'Khi chưa có customer trong state, dùng order.resolved_bank_account');

    const r3 = App.resolveOrderBankAccount(App.state.orders[2], App.state.settings);
    assert.equal(r3.id, 'b_def', 'Khi order không có resolved_bank_account, fallback sang settings.default_bank_account');

    const r4 = App.resolveOrderBankAccount({}, { bank_name: 'Eximbank', bank_account: '11223344', bank_holder: 'LEGACY HOLDER' });
    assert.equal(r4.bank_code, 'EIB');
    assert.equal(r4.account_no, '11223344');
    assert.equal(r4.source, 'LEGACY_SETTINGS');

    // Stale DEFAULT snapshot trên order phải nhường ưu tiên cho settings.default_bank_account
    const r5 = App.resolveOrderBankAccount({
      customer_id: 'c_missing',
      resolved_bank_account: {
        id: 'b_stale_default',
        bank_name: 'Techcombank',
        bank_code: 'TCB',
        account_no: '111122223333',
        account_holder: 'STALE DEFAULT',
        source: 'DEFAULT',
        is_customer_specific: false
      }
    }, App.state.settings);
    assert.equal(r5.id, 'b_def', 'settings.default_bank_account phải thắng stale order snapshot có source=DEFAULT, is_customer_specific=false');

    // Bỏ qua entry có is_active: false ở pickValid (cả customer cache lẫn order snapshot)
    App.state.customers.push({
      id: 'c_inactive_bank',
      resolved_bank_account: {
        id: 'b_cust_inactive',
        bank_name: 'TPBank',
        bank_code: 'TPB',
        account_no: '444455556666',
        account_holder: 'INACTIVE CUST BANK',
        is_active: false,
        is_customer_specific: true
      }
    });
    const r6 = App.resolveOrderBankAccount({
      customer_id: 'c_inactive_bank',
      resolved_bank_account: {
        id: 'b_order_inactive',
        bank_name: 'Sacombank',
        bank_code: 'STB',
        account_no: '777788889999',
        account_holder: 'INACTIVE ORDER BANK',
        is_active: false,
        is_customer_specific: true
      }
    }, App.state.settings);
    assert.equal(r6.id, 'b_def', 'pickValid phải bỏ qua các tài khoản có is_active: false và fallback sang settings.default_bank_account');

    // 2. XSS escaping trong openPaymentModal, printQuote & printDeliveryNote
    App.openPaymentModal('ord_cust', 'DH_CUST_1', 'Khách XSS', 500000);
    const payHtml = makeEl('pay-bank-info-box').innerHTML;
    assert.equal(payHtml.includes('<img src=x'), false, 'openPaymentModal phải escape bank_name');
    assert.equal(payHtml.includes('<script>'), false, 'openPaymentModal phải escape account_no');
    assert.ok(payHtml.includes('&lt;img src=x') && payHtml.includes('Riêng KH'));

    await App.printQuote('ord_cust', true);
    const quoteHtml = makeEl('printable-area').innerHTML;
    assert.equal(quoteHtml.includes('<img src=x'), false, 'printQuote phải escape bank_name');
    assert.equal(quoteHtml.includes('<script>'), false, 'printQuote phải escape account_no');
    assert.ok(quoteHtml.includes('&lt;TEST&gt;'), 'printQuote phải escape account_holder');

    await App.printDeliveryNote('ord_cust');
    const delivHtml = makeEl('printable-area').innerHTML;
    assert.equal(delivHtml.includes('<img src=x'), false, 'printDeliveryNote phải escape bank_name');
    assert.equal(delivHtml.includes('<script>'), false, 'printDeliveryNote phải escape account_no');
  });
});
