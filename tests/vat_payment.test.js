// tests/vat_payment.test.js - Acceptance & Regression Tests for VAT & Statement Payment Confirmation (M3)
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const express = require('express');

const { db } = require('../server/db');
db.pragma('busy_timeout = 10000');
require('../server/admin'); // Đảm bảo bảng users & settings tồn tại
const auth = require('../server/auth');
const reportsRouter = require('../server/reports');
const apiRouter = require('../server/api');
const autopilot = require('../server/autopilot');

function uid(prefix = 't') {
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
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          headers: res.getHeaders(),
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

function createFixtureScope() {
  const tracked = {
    customerIds: [],
    orderIds: [],
    statementIds: [],
    vatInvoiceIds: [],
    userIds: [],
    sessionTokens: [],
    webhookRefs: [],
    invoiceNos: []
  };

  return {
    createSession(role = 'ADMIN') {
      const s = createAuthSession(role);
      tracked.userIds.push(s.userId);
      tracked.sessionTokens.push(s.token);
      return s;
    },
    createCustomer(nameSuffix = '') {
      const id = uid('cust_vp');
      const code = `KH_${uid('vp').slice(-8).toUpperCase()}`;
      db.prepare(`
        INSERT INTO customers (id, code, name, phone, customer_group)
        VALUES (?, ?, ?, '0909000111', 'CORPORATE')
      `).run(id, code, `Khách Test VAT ${nameSuffix || code}`);
      tracked.customerIds.push(id);
      return { id, code };
    },
    createOrder(customerId, opts = {}) {
      const id = uid('ord_vp');
      const code = opts.code || `DH_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const total = opts.total_selling ?? 1100000;
      const vatRate = opts.vat_rate ?? 10;
      const vatAmount = opts.vat_amount ?? (vatRate > 0 ? Math.round(total - total / (1 + vatRate / 100)) : 0);
      const deposit = opts.deposit_amount ?? 0;
      const remaining = opts.remaining_amount ?? Math.max(0, total - deposit);
      const payStatus = opts.payment_status || (remaining <= 0 ? 'PAID' : (deposit > 0 ? 'PARTIAL' : 'UNPAID'));
      db.prepare(`
        INSERT INTO orders (
          id, code, type, customer_id, status, vat_rate, vat_amount,
          total_selling, total_cost, gross_profit, deposit_amount, remaining_amount,
          payment_status, vat_invoice_id, vat_invoice_no, vat_invoiced_at, created_at
        ) VALUES (?, ?, 'ORDER', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
      `).run(
        id, code, customerId, opts.status || 'ORDER_CONFIRMED', vatRate, vatAmount,
        total, Math.round(total * 0.6), Math.round(total * 0.4), deposit, remaining,
        payStatus, opts.vat_invoice_id || null, opts.vat_invoice_no || null, opts.vat_invoiced_at || null,
        opts.created_at || null
      );
      tracked.orderIds.push(id);
      return { id, code, total_selling: total, vat_amount: vatAmount, vat_rate: vatRate, remaining_amount: remaining };
    },
    createStatement(customerId, orders, opts = {}) {
      const id = uid('bk_vp');
      const code = opts.code || `BK_VP_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const total = orders.reduce((s, o) => s + Number(o.total_selling || 0), 0);
      const vat = orders.reduce((s, o) => s + Number(o.vat_amount || 0), 0);
      const rem = orders.reduce((s, o) => s + Number(o.remaining_amount || 0), 0);
      const dep = Math.max(0, total - rem);
      db.prepare(`
        INSERT INTO statements (
          id, code, title, customer_id, orders_count, subtotal, vat_amount,
          total_amount, deposit_amount, remaining_amount, status, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'TestRunner')
      `).run(
        id, code, opts.title || `Bảng kê ${code}`, customerId, orders.length,
        total - vat, vat, total, dep, rem, opts.status || 'DRAFT'
      );
      const ins = db.prepare('INSERT OR IGNORE INTO statement_orders (statement_id, order_id) VALUES (?, ?)');
      for (const o of orders) ins.run(id, o.id);
      tracked.statementIds.push(id);
      return { id, code, total_amount: total, remaining_amount: rem };
    },
    trackVatInvoiceId(id) {
      if (id && !tracked.vatInvoiceIds.includes(id)) tracked.vatInvoiceIds.push(id);
      return id;
    },
    trackInvoiceNo(no) {
      if (no && !tracked.invoiceNos.includes(no)) tracked.invoiceNos.push(no);
      return no;
    },
    trackWebhookRef(ref) {
      if (ref && !tracked.webhookRefs.includes(ref)) tracked.webhookRefs.push(ref);
      return ref;
    },
    createVatInvoiceRow(customerId, orders, opts = {}) {
      const id = uid('vi_vp');
      const invoiceNo = opts.invoice_no || `HD${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const invoiceDate = opts.invoice_date || '2026-12-28';
      const total = orders.reduce((s, o) => s + Number(o.total_selling || 0), 0);
      const vat = orders.reduce((s, o) => s + Number(o.vat_amount || 0), 0);
      const status = opts.status || 'ACTIVE';
      db.prepare(`
        INSERT INTO vat_invoices (id, invoice_no, invoice_date, mode, customer_id, subtotal, vat_amount, total, status, payment_status, paid_amount)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, invoiceNo, invoiceDate, opts.mode || (orders.length > 1 ? 'STATEMENT' : 'ORDER'), customerId, total - vat, vat, total, status, opts.payment_status || 'UNPAID', opts.paid_amount ?? 0);
      if (status === 'ACTIVE' && opts.linkOrders !== false) {
        const up = db.prepare('UPDATE orders SET vat_invoice_id = ?, vat_invoice_no = ?, vat_invoiced_at = ? WHERE id = ?');
        for (const o of orders) up.run(id, invoiceNo, invoiceDate, o.id);
      }
      tracked.vatInvoiceIds.push(id);
      tracked.invoiceNos.push(invoiceNo);
      return { id, invoice_no: invoiceNo, invoice_date: invoiceDate, total };
    },
    cleanup() {
      // Thu thập thêm vat_invoices hoặc statements được tạo qua API gắn với orders/customers test
      if (tracked.orderIds.length) {
        const ph = tracked.orderIds.map(() => '?').join(',');
        const linkedVi = db.prepare(`SELECT DISTINCT vat_invoice_id FROM orders WHERE id IN (${ph}) AND vat_invoice_id IS NOT NULL`).all(...tracked.orderIds);
        for (const r of linkedVi) this.trackVatInvoiceId(r.vat_invoice_id);
        const linkedSt = db.prepare(`SELECT DISTINCT statement_id FROM statement_orders WHERE order_id IN (${ph})`).all(...tracked.orderIds);
        for (const r of linkedSt) {
          if (!tracked.statementIds.includes(r.statement_id)) tracked.statementIds.push(r.statement_id);
        }
      }
      if (tracked.customerIds.length) {
        const ph = tracked.customerIds.map(() => '?').join(',');
        const custVi = db.prepare(`SELECT id FROM vat_invoices WHERE customer_id IN (${ph})`).all(...tracked.customerIds);
        for (const r of custVi) this.trackVatInvoiceId(r.id);
        const custSt = db.prepare(`SELECT id FROM statements WHERE customer_id IN (${ph})`).all(...tracked.customerIds);
        for (const r of custSt) {
          if (!tracked.statementIds.includes(r.id)) tracked.statementIds.push(r.id);
        }
      }

      db.transaction(() => {
        if (tracked.orderIds.length) {
          const ph = tracked.orderIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM transactions WHERE order_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM payment_webhook_logs WHERE order_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM statement_orders WHERE order_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM audit_logs WHERE entity_id IN (${ph})`).run(...tracked.orderIds);
        }
        if (tracked.webhookRefs.length) {
          const ph = tracked.webhookRefs.map(() => '?').join(',');
          db.prepare(`DELETE FROM payment_webhook_logs WHERE ref_code IN (${ph})`).run(...tracked.webhookRefs);
        }
        if (tracked.statementIds.length) {
          const ph = tracked.statementIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM statement_orders WHERE statement_id IN (${ph})`).run(...tracked.statementIds);
          db.prepare(`DELETE FROM payment_webhook_logs WHERE order_id IN (${ph})`).run(...tracked.statementIds);
          db.prepare(`DELETE FROM audit_logs WHERE entity_id IN (${ph})`).run(...tracked.statementIds);
          db.prepare(`DELETE FROM statements WHERE id IN (${ph})`).run(...tracked.statementIds);
        }
        if (tracked.vatInvoiceIds.length) {
          const ph = tracked.vatInvoiceIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM audit_logs WHERE entity_id IN (${ph})`).run(...tracked.vatInvoiceIds);
        }
        if (tracked.invoiceNos.length) {
          const ph = tracked.invoiceNos.map(() => '?').join(',');
          db.prepare(`DELETE FROM audit_logs WHERE entity_code IN (${ph})`).run(...tracked.invoiceNos);
        }
        if (tracked.orderIds.length) {
          const ph = tracked.orderIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM orders WHERE id IN (${ph})`).run(...tracked.orderIds);
        }
        if (tracked.vatInvoiceIds.length) {
          const ph = tracked.vatInvoiceIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM vat_invoices WHERE id IN (${ph})`).run(...tracked.vatInvoiceIds);
        }
        if (tracked.customerIds.length) {
          const ph = tracked.customerIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM customers WHERE id IN (${ph})`).run(...tracked.customerIds);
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
      })();
    }
  };
}

// ============================================================================
// 1. SCHEMA MIGRATION
// ============================================================================
test('VAT Payment Schema: vat_invoices có đầy đủ các cột theo dõi thu tiền', () => {
  const cols = db.prepare('PRAGMA table_info(vat_invoices)').all().map(c => c.name);
  for (const col of ['payment_status', 'paid_amount', 'paid_at', 'payment_method', 'payment_ref', 'payment_notes', 'paid_by']) {
    assert.ok(cols.includes(col), `Thiếu cột vat_invoices.${col}`);
  }
});

// ============================================================================
// 2. XÁC NHẬN THU TIỀN THEO BẢNG KÊ (STATEMENTS) & TẢI LẠI BỀN VỮNG
// ============================================================================
test('Per-Statement VAT Payment: xác nhận thu đủ tiền cho bảng kê DRAFT đã xuất HĐ VAT, sync DB & reload persistence', async () => {
  const srv = createTestServer();
  const fx = createFixtureScope();
  try {
    const admin = fx.createSession('ADMIN');
    const cust = fx.createCustomer('BK_DRAFT');
    const o1 = fx.createOrder(cust.id, { total_selling: 550000, vat_rate: 10, vat_amount: 50000 });
    const o2 = fx.createOrder(cust.id, { total_selling: 880000, vat_rate: 10, vat_amount: 80000 });
    const st = fx.createStatement(cust.id, [o1, o2], { status: 'DRAFT' });
    const invNo = fx.trackInvoiceNo(`HD_BK_${Date.now()}`);
    const vi = fx.createVatInvoiceRow(cust.id, [o1, o2], { mode: 'STATEMENT', invoice_no: invNo });

    // Compatibility: endpoint cũ /statements/:id/collect-payment vẫn giữ ràng buộc CONFIRMED
    const oldRes = await srv.request(`/api/reports/statements/${st.id}/collect-payment`, {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { payment_method: 'BANK_TRANSFER' }
    });
    assert.equal(oldRes.status, 400, '/statements/:id/collect-payment vẫn phải yêu cầu CONFIRMED');

    // Trước khi thu: GET /api/reports/vat phải hiển thị UNPAID
    const vatBeforeRes = await srv.request(`/api/reports/vat?status=invoiced&customer_id=${cust.id}`, {
      headers: { Cookie: admin.cookie }
    });
    assert.equal(vatBeforeRes.status, 200);
    const vatBefore = await vatBeforeRes.json();
    const rowBefore = vatBefore.rows.find(r => r.row_type === 'STATEMENT' && r.statement_id === st.id);
    assert.ok(rowBefore, 'Phải có dòng STATEMENT trên GET /api/reports/vat');
    assert.equal(rowBefore.payment_status, 'UNPAID');
    assert.equal(rowBefore.paid_amount, 0);
    assert.equal(rowBefore.remaining_amount, 1430000);
    assert.deepEqual(rowBefore.invoice_nos, [invNo]);
    assert.deepEqual(rowBefore.invoice_ids, [vi.id]);

    // Xác nhận thu đủ qua endpoint mới (không truyền amount -> mặc định thu hết remaining)
    const collectRes = await srv.request(`/api/reports/vat/collect-statement/${st.id}`, {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: {
        amount: '',
        payment_method: 'BANK_TRANSFER',
        ref_code: `REF_ST_${Date.now()}`,
        transaction_date: '2026-12-28',
        notes: 'Thu đủ theo bảng kê VAT'
      }
    });
    assert.equal(collectRes.status, 200);
    const collectData = await collectRes.json();
    assert.equal(collectData.success, true);
    assert.equal(collectData.statement_id, st.id);
    assert.equal(collectData.statement_code, st.code);
    assert.equal(collectData.collected_amount, 1430000);
    assert.equal(collectData.paid_orders_count, 2);
    assert.equal(collectData.statement_status, 'PAID');
    assert.equal(collectData.payment_status, 'PAID');
    assert.equal(collectData.remaining_amount, 0);

    // Kiểm tra DB: transactions, orders, statements, vat_invoices, audit_logs
    const txs = db.prepare('SELECT * FROM transactions WHERE order_id IN (?, ?)').all(o1.id, o2.id);
    assert.equal(txs.length, 2);
    assert.ok(txs.every(t => t.type === 'INCOME_PAYMENT'));
    assert.equal(txs.reduce((s, t) => s + t.amount, 0), 1430000);

    const o1After = db.prepare('SELECT deposit_amount, remaining_amount, payment_status FROM orders WHERE id = ?').get(o1.id);
    const o2After = db.prepare('SELECT deposit_amount, remaining_amount, payment_status FROM orders WHERE id = ?').get(o2.id);
    assert.equal(o1After.payment_status, 'PAID');
    assert.equal(o1After.remaining_amount, 0);
    assert.equal(o1After.deposit_amount, 550000);
    assert.equal(o2After.payment_status, 'PAID');
    assert.equal(o2After.remaining_amount, 0);
    assert.equal(o2After.deposit_amount, 880000);

    const stAfter = db.prepare('SELECT status, deposit_amount, remaining_amount FROM statements WHERE id = ?').get(st.id);
    assert.equal(stAfter.status, 'PAID');
    assert.equal(stAfter.deposit_amount, 1430000);
    assert.equal(stAfter.remaining_amount, 0);

    const viAfter = db.prepare('SELECT payment_status, paid_amount, paid_at, payment_method, payment_ref, payment_notes FROM vat_invoices WHERE id = ?').get(vi.id);
    assert.equal(viAfter.payment_status, 'PAID');
    assert.equal(viAfter.paid_amount, 1430000);
    assert.ok(viAfter.paid_at);
    assert.equal(viAfter.payment_method, 'BANK_TRANSFER');

    const aud = db.prepare("SELECT * FROM audit_logs WHERE action = 'VAT_STATEMENT_PAYMENT' AND entity_id = ?").get(st.id);
    assert.ok(aud, 'Phải ghi audit log VAT_STATEMENT_PAYMENT');
    assert.equal(aud.entity_type, 'STATEMENT');

    // Reload persistence: GET /api/reports/vat & GET /api/reports/statements
    const vatReloadRes = await srv.request(`/api/reports/vat?status=invoiced&payment_status=PAID&customer_id=${cust.id}`, {
      headers: { Cookie: admin.cookie }
    });
    assert.equal(vatReloadRes.status, 200);
    const vatReload = await vatReloadRes.json();
    const rowAfter = vatReload.rows.find(r => r.statement_id === st.id);
    assert.ok(rowAfter);
    assert.equal(rowAfter.payment_status, 'PAID');
    assert.equal(rowAfter.paid_amount, 1430000);
    assert.equal(rowAfter.remaining_amount, 0);
    assert.ok(rowAfter.paid_at);

    const stListRes = await srv.request(`/api/reports/statements?customer_id=${cust.id}`, {
      headers: { Cookie: admin.cookie }
    });
    const stList = await stListRes.json();
    const stListRow = stList.find(s => s.id === st.id);
    assert.equal(stListRow.status, 'PAID');
    assert.equal(Number(stListRow.live_remaining_amount), 0);
  } finally {
    fx.cleanup();
  }
});

test('Mixed VAT + Non-VAT Statement & Partial -> Full Payment: tổng BK, thu một phần rồi thu nốt phần còn lại', async () => {
  const srv = createTestServer();
  const fx = createFixtureScope();
  try {
    const acc = fx.createSession('ACCOUNTANT');
    const cust = fx.createCustomer('MIXED_PARTIAL');
    // 1 đơn có VAT đã xuất HĐ (created_at sớm hơn để phân bổ trước) + 1 đơn không VAT (vat_rate = 0) trong cùng 1 bảng kê SENT
    const vatOrder = fx.createOrder(cust.id, { total_selling: 1100000, vat_rate: 10, vat_amount: 100000, created_at: '2026-12-01 10:00:00' });
    const nonVatOrder = fx.createOrder(cust.id, { total_selling: 400000, vat_rate: 0, vat_amount: 0, created_at: '2026-12-01 10:01:00' });
    const st = fx.createStatement(cust.id, [vatOrder, nonVatOrder], { status: 'SENT' });
    const invNo = fx.trackInvoiceNo(`HD_MIX_${Date.now()}`);
    const vi = fx.createVatInvoiceRow(cust.id, [vatOrder], { mode: 'ORDER', invoice_no: invNo });

    // Kiểm tra statement_total_amount = 1,500,000 trong khi total_selling (đơn VAT) = 1,100,000
    const r0 = await (await srv.request(`/api/reports/vat?status=all&customer_id=${cust.id}`, {
      headers: { Cookie: acc.cookie }
    })).json();
    const row0 = r0.rows.find(r => r.statement_id === st.id);
    assert.ok(row0);
    assert.equal(row0.total_selling, 1100000);
    assert.equal(row0.vat_amount, 100000);
    assert.equal(row0.statement_total_amount, 1500000);
    assert.equal(row0.paid_amount + row0.remaining_amount, row0.statement_total_amount);

    // Thu đợt 1: 600,000 -> PARTIAL
    const p1Res = await srv.request(`/api/reports/vat/collect-statement/${st.id}`, {
      method: 'POST',
      headers: { Cookie: acc.cookie },
      body: { amount: 600000, payment_method: 'CASH', notes: 'Đợt 1' }
    });
    assert.equal(p1Res.status, 200);
    const p1 = await p1Res.json();
    assert.equal(p1.collected_amount, 600000);
    assert.equal(p1.payment_status, 'PARTIAL');
    assert.equal(p1.remaining_amount, 900000);
    assert.notEqual(p1.statement_status, 'PAID');

    const viMid = db.prepare('SELECT payment_status, paid_amount FROM vat_invoices WHERE id = ?').get(vi.id);
    assert.equal(viMid.payment_status, 'PARTIAL');
    assert.equal(viMid.paid_amount, 600000);
    const stMid = db.prepare('SELECT deposit_amount, remaining_amount FROM statements WHERE id = ?').get(st.id);
    assert.equal(stMid.deposit_amount, 600000);
    assert.equal(stMid.remaining_amount, 900000);

    // Filter payment_status=PARTIAL phải trả về đúng bảng kê này
    const rPart = await (await srv.request(`/api/reports/vat?status=invoiced&payment_status=PARTIAL&customer_id=${cust.id}`, {
      headers: { Cookie: acc.cookie }
    })).json();
    assert.equal(rPart.rows.length, 1);
    assert.equal(rPart.rows[0].payment_status, 'PARTIAL');
    assert.equal(rPart.rows[0].paid_amount, 600000);
    assert.equal(rPart.rows[0].remaining_amount, 900000);

    // Thu đợt 2: bỏ trống amount -> thu đủ 900,000 còn lại (kể cả phần của đơn non-VAT)
    const p2Res = await srv.request(`/api/reports/vat/collect-statement/${st.id}`, {
      method: 'POST',
      headers: { Cookie: acc.cookie },
      body: { payment_method: 'BANK_TRANSFER', notes: 'Đợt 2 tất toán' }
    });
    assert.equal(p2Res.status, 200);
    const p2 = await p2Res.json();
    assert.equal(p2.collected_amount, 900000);
    assert.equal(p2.payment_status, 'PAID');
    assert.equal(p2.statement_status, 'PAID');
    assert.equal(p2.remaining_amount, 0);

    const viEnd = db.prepare('SELECT payment_status, paid_amount FROM vat_invoices WHERE id = ?').get(vi.id);
    assert.equal(viEnd.payment_status, 'PAID');
    assert.equal(viEnd.paid_amount, 1100000);
    const nonVatAfter = db.prepare('SELECT payment_status, remaining_amount FROM orders WHERE id = ?').get(nonVatOrder.id);
    assert.equal(nonVatAfter.payment_status, 'PAID');
    assert.equal(nonVatAfter.remaining_amount, 0);
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// 3. XÁC NHẬN THU TIỀN THEO SỐ HÓA ĐƠN VAT (SINGLE ORDER, LOOKUP, LEGACY, COLLISION ISOLATION)
// ============================================================================
test('Per-VAT Invoice Payment: xuất HĐ đơn lẻ, tra cứu theo số HĐ VAT, thu tiền & sync bảng kê', async () => {
  const srv = createTestServer();
  const fx = createFixtureScope();
  try {
    const admin = fx.createSession('ADMIN');
    const cust = fx.createCustomer('SINGLE_INV');
    const ord1 = fx.createOrder(cust.id, { total_selling: 770000, vat_rate: 10, vat_amount: 70000 });
    const invNo1 = fx.trackInvoiceNo(`HD_S_${Date.now()}`);

    // Xuất HĐ qua API chuẩn POST /api/reports/vat-invoices
    const createRes = await srv.request('/api/reports/vat-invoices', {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { mode: 'ORDER', customer_id: cust.id, order_ids: [ord1.id], invoice_no: invNo1, invoice_date: '2026-12-28' }
    });
    assert.equal(createRes.status, 200);
    const created = await createRes.json();
    fx.trackVatInvoiceId(created.id);

    // Tra cứu theo số HĐ VAT
    const lookupRes = await srv.request(`/api/reports/vat-invoices/lookup?invoice_no=${encodeURIComponent(`  ${invNo1}  `)}`, {
      headers: { Cookie: admin.cookie }
    });
    assert.equal(lookupRes.status, 200);
    const lookup = await lookupRes.json();
    assert.equal(lookup.is_legacy, false);
    assert.equal(lookup.invoice.id, created.id);
    assert.equal(lookup.orders.length, 1);
    assert.equal(lookup.summary.total, 770000);
    assert.equal(lookup.summary.remaining_amount, 770000);
    assert.equal(lookup.summary.payment_status, 'UNPAID');

    // Danh sách vat-invoices?status=ACTIVE&payment_status=UNPAID,PARTIAL phải chứa hóa đơn này
    const listRes = await srv.request(`/api/reports/vat-invoices?status=ACTIVE&payment_status=UNPAID,PARTIAL&q=${encodeURIComponent(invNo1)}`, {
      headers: { Cookie: admin.cookie }
    });
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    assert.ok(list.some(v => v.id === created.id && v.live_payment_status === 'UNPAID'));

    // Xác nhận thu tiền theo số HĐ VAT (invoice_no)
    const payRes = await srv.request('/api/reports/vat-invoices/collect-payment', {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { invoice_no: invNo1, payment_method: 'BANK_TRANSFER', ref_code: `REF_INV_${Date.now()}` }
    });
    assert.equal(payRes.status, 200);
    const pay = await payRes.json();
    assert.equal(pay.success, true);
    assert.equal(pay.invoice_id, created.id);
    assert.equal(pay.invoice_no, invNo1);
    assert.equal(pay.collected_amount, 770000);
    assert.equal(pay.payment_status, 'PAID');
    assert.equal(pay.remaining_amount, 0);

    // Kiểm tra reload persistence trên GET /api/reports/vat & audit_logs
    const vatAfter = await (await srv.request(`/api/reports/vat?status=invoiced&customer_id=${cust.id}`, {
      headers: { Cookie: admin.cookie }
    })).json();
    const ordRow = vatAfter.rows.find(r => r.row_type === 'ORDER' && r.id === ord1.id);
    assert.ok(ordRow);
    assert.equal(ordRow.is_invoiced, true);
    assert.equal(ordRow.payment_status, 'PAID');
    assert.equal(ordRow.paid_amount, 770000);
    assert.equal(ordRow.remaining_amount, 0);

    const aud = db.prepare("SELECT * FROM audit_logs WHERE action = 'VAT_INVOICE_PAYMENT' AND entity_id = ?").get(created.id);
    assert.ok(aud);
    assert.equal(aud.entity_type, 'VAT_INVOICE');

    // Trường hợp 2: Xuất HĐ gộp nhiều đơn (tự sync sang bảng kê) rồi thu qua /:id/collect-payment -> sync cả statement
    const ordA = fx.createOrder(cust.id, { total_selling: 330000, vat_rate: 10, vat_amount: 30000 });
    const ordB = fx.createOrder(cust.id, { total_selling: 440000, vat_rate: 10, vat_amount: 40000 });
    const invNo2 = fx.trackInvoiceNo(`HD_MULTI_${Date.now()}`);
    const multiRes = await (await srv.request('/api/reports/vat-invoices', {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { mode: 'STATEMENT', customer_id: cust.id, order_ids: [ordA.id, ordB.id], invoice_no: invNo2 }
    })).json();
    fx.trackVatInvoiceId(multiRes.id);
    assert.ok(multiRes.statement_id, 'Xuất HĐ nhiều đơn phải tự sync tạo statement');

    const payByIdRes = await srv.request(`/api/reports/vat-invoices/${multiRes.id}/collect-payment`, {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { payment_method: 'CASH' }
    });
    assert.equal(payByIdRes.status, 200);
    const payById = await payByIdRes.json();
    assert.equal(payById.collected_amount, 770000);
    assert.equal(payById.payment_status, 'PAID');
    assert.ok(Array.isArray(payById.synced_statement_ids) && payById.synced_statement_ids.includes(multiRes.statement_id));

    const stSynced = db.prepare('SELECT status, deposit_amount, remaining_amount FROM statements WHERE id = ?').get(multiRes.statement_id);
    assert.equal(stSynced.status, 'PAID');
    assert.equal(stSynced.deposit_amount, 770000);
    assert.equal(stSynced.remaining_amount, 0);
  } finally {
    fx.cleanup();
  }
});

test('Legacy PATCH /vat/:orderId & Invoice-Number Collision Isolation', async () => {
  const srv = createTestServer();
  const fx = createFixtureScope();
  try {
    const admin = fx.createSession('ADMIN');
    const cust = fx.createCustomer('LEGACY_COLLISION');

    // 1) Legacy order xuất bằng PATCH /api/reports/vat/:orderId (vat_invoice_id IS NULL)
    const legacyNo = fx.trackInvoiceNo(`LEG_${Date.now()}`);
    const legOrd = fx.createOrder(cust.id, { total_selling: 500000, vat_rate: 10, vat_amount: 45455 });
    const patchRes = await srv.request(`/api/reports/vat/${legOrd.id}`, {
      method: 'PATCH',
      headers: { Cookie: admin.cookie },
      body: { vat_invoice_no: legacyNo, vat_invoiced_at: '2026-12-28' }
    });
    assert.equal(patchRes.status, 200);

    // Omitted include_legacy không trả dòng legacy; include_legacy=1 phải trả
    const noLegList = await (await srv.request(`/api/reports/vat-invoices?q=${encodeURIComponent(legacyNo)}`, {
      headers: { Cookie: admin.cookie }
    })).json();
    assert.equal(noLegList.some(r => r.invoice_no === legacyNo), false);

    const withLegList = await (await srv.request(`/api/reports/vat-invoices?include_legacy=1&q=${encodeURIComponent(legacyNo)}`, {
      headers: { Cookie: admin.cookie }
    })).json();
    const legItem = withLegList.find(r => r.invoice_no === legacyNo);
    assert.ok(legItem);
    assert.equal(legItem.is_legacy, true);
    assert.equal(legItem.id, null);

    // Lookup + Collect payment cho legacy invoice_no
    const legLookup = await (await srv.request(`/api/reports/vat-invoices/lookup?invoice_no=${encodeURIComponent(legacyNo)}`, {
      headers: { Cookie: admin.cookie }
    })).json();
    assert.equal(legLookup.is_legacy, true);
    assert.ok(legLookup.invoice && legLookup.invoice.id === null);
    assert.equal(legLookup.orders.length, 1);

    const legPayRes = await srv.request('/api/reports/vat-invoices/collect-payment', {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { invoice_no: legacyNo, payment_method: 'CASH' }
    });
    assert.equal(legPayRes.status, 200);
    const legPay = await legPayRes.json();
    assert.equal(legPay.invoice_id, null);
    assert.equal(legPay.collected_amount, 500000);
    assert.equal(legPay.payment_status, 'PAID');
    const legOrdAfter = db.prepare('SELECT payment_status, remaining_amount FROM orders WHERE id = ?').get(legOrd.id);
    assert.equal(legOrdAfter.payment_status, 'PAID');
    assert.equal(legOrdAfter.remaining_amount, 0);

    // 2) Collision Isolation: cùng invoice_no nhưng có 1 CANCELLED vat_invoices + 1 legacy order (vat_invoice_id IS NULL) + 1 ACTIVE vat_invoices
    const sharedNo = fx.trackInvoiceNo(`COL_${Date.now()}`);
    const cancelledOrd = fx.createOrder(cust.id, { total_selling: 200000, vat_rate: 10, vat_amount: 18182 });
    fx.createVatInvoiceRow(cust.id, [cancelledOrd], { invoice_no: sharedNo, status: 'CANCELLED', linkOrders: false });
    const strayLegacyOrd = fx.createOrder(cust.id, {
      total_selling: 300000, vat_rate: 10, vat_amount: 27273,
      vat_invoice_id: null, vat_invoice_no: sharedNo, vat_invoiced_at: '2026-12-27'
    });
    const activeOrd = fx.createOrder(cust.id, { total_selling: 990000, vat_rate: 10, vat_amount: 90000 });
    const activeInv = fx.createVatInvoiceRow(cust.id, [activeOrd], { invoice_no: sharedNo, status: 'ACTIVE' });

    // Lookup phải chỉ trả về activeOrd (990k), KHÔNG trộn strayLegacyOrd (300k)
    const colLookupRes = await srv.request(`/api/reports/vat-invoices/lookup?invoice_no=${encodeURIComponent(sharedNo)}`, {
      headers: { Cookie: admin.cookie }
    });
    assert.equal(colLookupRes.status, 200);
    const colLookup = await colLookupRes.json();
    assert.equal(colLookup.is_legacy, false);
    assert.equal(colLookup.invoice.id, activeInv.id);
    assert.deepEqual(colLookup.orders.map(o => o.id), [activeOrd.id]);
    assert.equal(colLookup.summary.total, 990000);

    // Collect payment phải chỉ gạch nợ activeOrd (990k), KHÔNG động vào strayLegacyOrd
    const colPayRes = await srv.request('/api/reports/vat-invoices/collect-payment', {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { invoice_no: sharedNo }
    });
    assert.equal(colPayRes.status, 200);
    const colPay = await colPayRes.json();
    assert.equal(colPay.invoice_id, activeInv.id);
    assert.equal(colPay.collected_amount, 990000);
    assert.equal(db.prepare('SELECT payment_status FROM orders WHERE id = ?').get(activeOrd.id).payment_status, 'PAID');
    assert.equal(db.prepare('SELECT payment_status FROM orders WHERE id = ?').get(strayLegacyOrd.id).payment_status, 'UNPAID');
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// 4. CROSS-FLOW SYNC (orders/:id/transactions, VietQR, pre-paid invoice creation)
// ============================================================================
test('Cross-Flow Sync: orders/:id/transactions, processVietQrPayment & pre-paid POST /vat-invoices đều đồng bộ vat_invoices + statements', async () => {
  const srv = createTestServer();
  const fx = createFixtureScope();
  try {
    const admin = fx.createSession('ADMIN');
    const cust = fx.createCustomer('CROSS_SYNC');

    // A) Pre-paid order before invoicing -> POST /vat-invoices tự khởi tạo PAID
    const prePaidOrd = fx.createOrder(cust.id, { total_selling: 550000, vat_rate: 10, vat_amount: 50000 });
    const preTxRes = await srv.request(`/api/orders/${prePaidOrd.id}/transactions`, {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { amount: 550000, payment_method: 'BANK_TRANSFER' }
    });
    assert.equal(preTxRes.status, 200);
    const preInvNo = fx.trackInvoiceNo(`HD_PRE_${Date.now()}`);
    const preCreateRes = await (await srv.request('/api/reports/vat-invoices', {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { mode: 'ORDER', customer_id: cust.id, order_ids: [prePaidOrd.id], invoice_no: preInvNo }
    })).json();
    fx.trackVatInvoiceId(preCreateRes.id);
    const preVi = db.prepare('SELECT payment_status, paid_amount FROM vat_invoices WHERE id = ?').get(preCreateRes.id);
    assert.equal(preVi.payment_status, 'PAID');
    assert.equal(preVi.paid_amount, 550000);

    // B) POST /api/orders/:id/transactions sau khi đã xuất HĐ & có bảng kê -> sync cả vat_invoices & statements
    const oTx = fx.createOrder(cust.id, { total_selling: 800000, vat_rate: 10, vat_amount: 72727 });
    const stTx = fx.createStatement(cust.id, [oTx], { status: 'CONFIRMED' });
    const viTx = fx.createVatInvoiceRow(cust.id, [oTx], { invoice_no: fx.trackInvoiceNo(`HD_TX_${Date.now()}`) });

    await srv.request(`/api/orders/${oTx.id}/transactions`, {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { amount: 300000, payment_method: 'CASH' }
    });
    assert.equal(db.prepare('SELECT payment_status, paid_amount FROM vat_invoices WHERE id = ?').get(viTx.id).payment_status, 'PARTIAL');
    assert.equal(db.prepare('SELECT paid_amount FROM vat_invoices WHERE id = ?').get(viTx.id).paid_amount, 300000);
    assert.equal(db.prepare('SELECT remaining_amount FROM statements WHERE id = ?').get(stTx.id).remaining_amount, 500000);

    await srv.request(`/api/orders/${oTx.id}/transactions`, {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { amount: 500000, payment_method: 'BANK_TRANSFER' }
    });
    const viTxEnd = db.prepare('SELECT payment_status, paid_amount FROM vat_invoices WHERE id = ?').get(viTx.id);
    assert.equal(viTxEnd.payment_status, 'PAID');
    assert.equal(viTxEnd.paid_amount, 800000);
    const stTxEnd = db.prepare('SELECT status, deposit_amount, remaining_amount FROM statements WHERE id = ?').get(stTx.id);
    assert.equal(stTxEnd.status, 'PAID');
    assert.equal(stTxEnd.deposit_amount, 800000);
    assert.equal(stTxEnd.remaining_amount, 0);

    // C) Single-order processVietQrPayment() -> sync cả vat_invoices & statements
    const vqrCode = `DH${Date.now().toString().slice(-7)}`;
    const oVqr = fx.createOrder(cust.id, { code: vqrCode, total_selling: 660000, vat_rate: 10, vat_amount: 60000 });
    const stVqr = fx.createStatement(cust.id, [oVqr], { status: 'CONFIRMED' });
    const viVqr = fx.createVatInvoiceRow(cust.id, [oVqr], { invoice_no: fx.trackInvoiceNo(`HD_VQR_${Date.now()}`) });

    const ref1 = fx.trackWebhookRef(`VQR_PART_${Date.now()}`);
    const r1 = await autopilot.processVietQrPayment({
      amount: 260000,
      content: `TT ${vqrCode}`,
      refCode: ref1,
      provider: 'SEPAY_TEST'
    });
    assert.equal(r1.matched, true);
    assert.equal(r1.payment_status, 'PARTIAL');
    assert.equal(db.prepare('SELECT payment_status, paid_amount FROM vat_invoices WHERE id = ?').get(viVqr.id).payment_status, 'PARTIAL');
    assert.equal(db.prepare('SELECT paid_amount FROM vat_invoices WHERE id = ?').get(viVqr.id).paid_amount, 260000);
    assert.equal(db.prepare('SELECT remaining_amount FROM statements WHERE id = ?').get(stVqr.id).remaining_amount, 400000);

    const ref2 = fx.trackWebhookRef(`VQR_FULL_${Date.now()}`);
    const r2 = await autopilot.processVietQrPayment({
      amount: 400000,
      content: `TT ${vqrCode}`,
      refCode: ref2,
      provider: 'SEPAY_TEST'
    });
    assert.equal(r2.matched, true);
    assert.equal(r2.payment_status, 'PAID');
    assert.equal(db.prepare('SELECT payment_status, paid_amount FROM vat_invoices WHERE id = ?').get(viVqr.id).payment_status, 'PAID');
    assert.equal(db.prepare('SELECT paid_amount FROM vat_invoices WHERE id = ?').get(viVqr.id).paid_amount, 660000);
    const stVqrEnd = db.prepare('SELECT status, remaining_amount FROM statements WHERE id = ?').get(stVqr.id);
    assert.equal(stVqrEnd.status, 'PAID');
    assert.equal(stVqrEnd.remaining_amount, 0);
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// 5. EDGE CASES, VALIDATION, CONCURRENCY RACE, CANCELLATION & RBAC
// ============================================================================
test('Edge Cases: duplicate guard, concurrent race guard, uninvoiced/cancelled rejection, invalid amount, DELETE preserve & RBAC', async () => {
  const srv = createTestServer();
  const fx = createFixtureScope();
  try {
    const admin = fx.createSession('ADMIN');
    const acc = fx.createSession('ACCOUNTANT');
    const sales = fx.createSession('SALES');
    const cust = fx.createCustomer('EDGE');

    // 1) Un-invoiced statement rejection
    const oUninv = fx.createOrder(cust.id, { total_selling: 500000, vat_rate: 10, vat_amount: 45455 });
    const stUninv = fx.createStatement(cust.id, [oUninv], { status: 'DRAFT' });
    const uninvRes = await srv.request(`/api/reports/vat/collect-statement/${stUninv.id}`, {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: {}
    });
    assert.equal(uninvRes.status, 400);
    const uninvBody = await uninvRes.json();
    assert.equal(uninvBody.uninvoiced_count, 1);
    assert.ok(Array.isArray(uninvBody.uninvoiced_codes) && uninvBody.uninvoiced_codes.includes(oUninv.code));

    // 2) Cancelled / Empty / Missing statement & invoice
    const stCancelled = fx.createStatement(cust.id, [oUninv], { status: 'CANCELLED' });
    assert.equal((await srv.request(`/api/reports/vat/collect-statement/${stCancelled.id}`, { method: 'POST', headers: { Cookie: admin.cookie }, body: {} })).status, 400);
    assert.equal((await srv.request('/api/reports/vat/collect-statement/nonexistent_st_id', { method: 'POST', headers: { Cookie: admin.cookie }, body: {} })).status, 404);

    const oForCancel = fx.createOrder(cust.id, { total_selling: 300000, vat_rate: 10, vat_amount: 27273 });
    const cancelNo = fx.trackInvoiceNo(`HD_CANC_${Date.now()}`);
    const viCanc = fx.createVatInvoiceRow(cust.id, [oForCancel], { invoice_no: cancelNo, status: 'CANCELLED', linkOrders: false });
    assert.equal((await srv.request(`/api/reports/vat-invoices/lookup?invoice_no=${encodeURIComponent(cancelNo)}`, { headers: { Cookie: admin.cookie } })).status, 400);
    assert.equal((await srv.request(`/api/reports/vat-invoices/${viCanc.id}/collect-payment`, { method: 'POST', headers: { Cookie: admin.cookie }, body: {} })).status, 400);
    assert.equal((await srv.request(`/api/reports/vat-invoices/collect-payment`, { method: 'POST', headers: { Cookie: admin.cookie }, body: { invoice_no: cancelNo } })).status, 400);
    assert.equal((await srv.request(`/api/reports/vat-invoices/collect-payment`, { method: 'POST', headers: { Cookie: admin.cookie }, body: { invoice_no: 'NOPE_123' } })).status, 404);
    assert.equal((await srv.request(`/api/reports/vat-invoices/lookup?invoice_no=KHONG_TON_TAI_${Date.now()}`, { headers: { Cookie: admin.cookie } })).status, 404);
    assert.equal((await srv.request(`/api/reports/vat-invoices/lookup?invoice_no=`, { headers: { Cookie: admin.cookie } })).status, 400);

    // 2b) Trimmed duplicate invoice_no check trên POST /api/reports/vat-invoices
    const wsNo = fx.trackInvoiceNo(`HD_WS_99_${Date.now()}`);
    const oWs1 = fx.createOrder(cust.id, { total_selling: 220000, vat_rate: 10, vat_amount: 20000 });
    const oWs2 = fx.createOrder(cust.id, { total_selling: 330000, vat_rate: 10, vat_amount: 30000 });
    const wsRes1 = await srv.request('/api/reports/vat-invoices', {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { mode: 'ORDER', customer_id: cust.id, order_ids: [oWs1.id], invoice_no: `  ${wsNo}  `, invoice_date: '2026-12-28' }
    });
    assert.equal(wsRes1.status, 200);
    const wsBody1 = await wsRes1.json();
    fx.trackVatInvoiceId(wsBody1.id);
    const wsRes2 = await srv.request('/api/reports/vat-invoices', {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { mode: 'ORDER', customer_id: cust.id, order_ids: [oWs2.id], invoice_no: wsNo, invoice_date: '2026-12-28' }
    });
    assert.equal(wsRes2.status, 400, 'POST /vat-invoices phải chặn trùng invoice_no kể cả khi có khoảng trắng đầu/cuối');

    // 3) Invalid amount validation
    const oVal = fx.createOrder(cust.id, { total_selling: 440000, vat_rate: 10, vat_amount: 40000 });
    const stVal = fx.createStatement(cust.id, [oVal], { status: 'DRAFT' });
    const viVal = fx.createVatInvoiceRow(cust.id, [oVal], { invoice_no: fx.trackInvoiceNo(`HD_VAL_${Date.now()}`) });
    for (const badAmt of ['abc', 0, -500]) {
      const rSt = await srv.request(`/api/reports/vat/collect-statement/${stVal.id}`, {
        method: 'POST',
        headers: { Cookie: admin.cookie },
        body: { amount: badAmt }
      });
      assert.equal(rSt.status, 400, `amount=${badAmt} phải bị reject 400 ở collect-statement`);
      const rVi = await srv.request(`/api/reports/vat-invoices/${viVal.id}/collect-payment`, {
        method: 'POST',
        headers: { Cookie: admin.cookie },
        body: { amount: badAmt }
      });
      assert.equal(rVi.status, 400, `amount=${badAmt} phải bị reject 400 ở vat-invoices/collect-payment`);
    }

    // 4) Concurrent race double-confirm guard trên cùng bảng kê
    const [race1, race2] = await Promise.all([
      srv.request(`/api/reports/vat/collect-statement/${stVal.id}`, { method: 'POST', headers: { Cookie: admin.cookie }, body: {} }),
      srv.request(`/api/reports/vat/collect-statement/${stVal.id}`, { method: 'POST', headers: { Cookie: acc.cookie }, body: {} })
    ]);
    const statuses = [race1.status, race2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 400], 'Concurrent double-confirm phải có đúng 1 request 200 và 1 request 400');
    const txsVal = db.prepare('SELECT amount FROM transactions WHERE order_id = ?').all(oVal.id);
    assert.equal(txsVal.reduce((s, t) => s + t.amount, 0), 440000, 'Không được tạo trùng giao dịch thu tiền');

    // Duplicate confirmation trên invoice đã PAID
    const dupInvRes = await srv.request(`/api/reports/vat-invoices/${viVal.id}/collect-payment`, {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: {}
    });
    assert.equal(dupInvRes.status, 400, 'Thu tiền trùng trên HĐ đã PAID phải trả 400');

    // 5) DELETE /vat-invoices/:id trên HĐ đã PAID phải giữ nguyên transactions & trạng thái thu tiền trên orders, và re-invoice kế thừa PAID
    const delRes = await srv.request(`/api/reports/vat-invoices/${viVal.id}`, {
      method: 'DELETE',
      headers: { Cookie: admin.cookie }
    });
    assert.equal(delRes.status, 200);
    const oValAfterDel = db.prepare('SELECT vat_invoice_id, vat_invoice_no, deposit_amount, remaining_amount, payment_status FROM orders WHERE id = ?').get(oVal.id);
    assert.equal(oValAfterDel.vat_invoice_id, null);
    assert.equal(oValAfterDel.vat_invoice_no, null);
    assert.equal(oValAfterDel.deposit_amount, 440000);
    assert.equal(oValAfterDel.remaining_amount, 0);
    assert.equal(oValAfterDel.payment_status, 'PAID');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM transactions WHERE order_id = ?').get(oVal.id).c, 1);

    // Re-invoice lại đơn đó -> tự kế thừa PAID
    const reInvRes = await (await srv.request('/api/reports/vat-invoices', {
      method: 'POST',
      headers: { Cookie: admin.cookie },
      body: { mode: 'ORDER', customer_id: cust.id, order_ids: [oVal.id], invoice_no: fx.trackInvoiceNo(`HD_RE_${Date.now()}`) }
    })).json();
    fx.trackVatInvoiceId(reInvRes.id);
    const reVi = db.prepare('SELECT payment_status, paid_amount FROM vat_invoices WHERE id = ?').get(reInvRes.id);
    assert.equal(reVi.payment_status, 'PAID');
    assert.equal(reVi.paid_amount, 440000);

    // 6) GET /api/reports/vat summary & filter (q, payment_status)
    const vatSummaryCheck = await (await srv.request(`/api/reports/vat?status=all&payment_status=UNPAID&customer_id=${cust.id}`, {
      headers: { Cookie: admin.cookie }
    })).json();
    assert.ok(vatSummaryCheck.summary.paid >= 1, 'summary phải tính trước khi lọc payment_status=UNPAID');
    assert.ok(vatSummaryCheck.rows.every(r => r.payment_status === 'UNPAID'));

    const qRes = await (await srv.request(`/api/reports/vat?status=all&q=${encodeURIComponent(oUninv.code)}&customer_id=${cust.id}`, {
      headers: { Cookie: admin.cookie }
    })).json();
    assert.equal(qRes.rows.length, 1);
    assert.equal(qRes.rows[0].statement_id, stUninv.id);

    // 7) RBAC: SALES phải bị chặn 403 trên mọi route /api/reports/*
    assert.equal((await srv.request('/api/reports/vat', { headers: { Cookie: sales.cookie } })).status, 403);
    assert.equal((await srv.request(`/api/reports/vat/collect-statement/${stVal.id}`, { method: 'POST', headers: { Cookie: sales.cookie }, body: {} })).status, 403);
    assert.equal((await srv.request('/api/reports/vat-invoices/collect-payment', { method: 'POST', headers: { Cookie: sales.cookie }, body: { invoice_no: '123' } })).status, 403);
  } finally {
    fx.cleanup();
  }
});

// ============================================================================
// 6. FRONTEND UI CONTRACT & VM TESTS (public/index.html, modals.html, reports.js)
// ============================================================================
test('Frontend UI Contract & Reports VM: kiểm tra DOM IDs, badges, colspan=8, quote-safe onclick, lookup modal & nút cũ', async () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const modalsHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'partials', 'modals.html'), 'utf8');
  const reportsCode = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'reports.js'), 'utf8');

  // 1) HTML contract checks (index.html + SSI + modals.html)
  assert.ok(indexHtml.includes('<!-- INCLUDE:partials/modals.html -->'));
  for (const id of ['vat-panel', 'vat-customer', 'vat-filter', 'vat-search', 'vat-payment-filter', 'vat-btn-statement', 'vat-btn-collect-invoice', 'vat-summary', 'vat-table']) {
    assert.ok(indexHtml.includes(`id="${id}"`), `public/index.html thiếu #${id}`);
  }
  const vatTableSection = indexHtml.slice(indexHtml.indexOf('id="vat-table"'), indexHtml.indexOf('</table>', indexHtml.indexOf('id="vat-table"')));
  const thCount = (vatTableSection.match(/<th[\s>]/g) || []).length;
  assert.equal(thCount, 8, '#vat-table phải có đúng 8 cột');
  assert.ok(vatTableSection.includes('Thu Tiền'), '#vat-table phải có cột Thu Tiền');

  for (const modalId of ['modal-vat-payment', 'vp-lookup-box', 'vp-invoice-select', 'vp-invoice-no-input', 'vp-amount', 'vp-date', 'vp-method', 'vp-ref', 'vp-notes', 'btn-confirm-vat-pay']) {
    assert.ok(modalsHtml.includes(`id="${modalId}"`), `public/partials/modals.html thiếu #${modalId}`);
  }

  // 2) Execute public/js/reports.js in VM
  const elements = new Map();
  const makeEl = (id) => ({
    id, value: '', checked: false, textContent: '', innerHTML: '',
    style: { display: '' }, disabled: false, className: '', title: '', dataset: {},
    selectedOptions: [{ textContent: '' }],
    _listeners: {},
    addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); },
    dispatchEvent(evt) { (this._listeners[evt.type] || []).forEach(fn => fn.call(this, evt)); },
    querySelectorAll: () => [],
    querySelector: () => null,
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); }
    }
  });
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };
  const vatTbody = makeEl('vat-tbody');
  getEl('vat-filter').value = 'all';
  getEl('vat-payment-filter').value = 'ALL';

  const fetchCalls = [];
  const confirmCalls = [];
  const mockRows = [
    {
      row_type: 'STATEMENT', id: 'st_paid', statement_id: 'st_paid', code: 'BK_PAID', title: 'Bảng kê đã thu',
      customer_id: 'c1', customer_name: 'Công ty A', orders_count: 2, order_codes: ['DH1', 'DH2'],
      vat_rate: 10, vat_amount: 100000, total_selling: 1100000, statement_total_amount: 1500000,
      vat_invoice_no: '0001', vat_invoice_id: 'vi_1', vat_invoiced_at: '2026-12-28',
      is_invoiced: true, paid_amount: 1500000, remaining_amount: 0, payment_status: 'PAID', paid_at: '2026-12-28'
    },
    {
      row_type: 'STATEMENT', id: 'st_part', statement_id: 'st_part', code: 'BK_PART', title: 'Bảng kê thu 1 phần',
      customer_id: 'c1', customer_name: 'Công ty A', orders_count: 1, order_codes: ['DH3'],
      vat_rate: 10, vat_amount: 50000, total_selling: 550000, statement_total_amount: 550000,
      vat_invoice_no: '0002', vat_invoice_id: 'vi_2', vat_invoiced_at: '2026-12-28',
      is_invoiced: true, paid_amount: 200000, remaining_amount: 350000, payment_status: 'PARTIAL', paid_at: ''
    },
    {
      row_type: 'STATEMENT', id: 'st_pending', statement_id: 'st_pending', code: 'BK_PEND', title: 'Bảng kê chưa xuất HĐ',
      customer_id: 'c1', customer_name: 'Công ty A', orders_count: 1, order_codes: ['DH4'],
      pending_order_ids: ['ord_4'], vat_rate: 10, vat_amount: 30000, total_selling: 330000, statement_total_amount: 330000,
      vat_invoice_no: '', vat_invoice_id: null, vat_invoiced_at: '',
      is_invoiced: false, paid_amount: 0, remaining_amount: 330000, payment_status: 'UNPAID', paid_at: ''
    },
    {
      row_type: 'ORDER', id: 'ord_unpaid_quote', code: 'DH_Q', customer_id: 'c2', customer_name: 'Công ty B',
      vat_rate: 8, vat_amount: 40000, total_selling: 540000,
      vat_invoice_no: "HD'003<img src=x onerror=alert(1)>", vat_invoice_id: 'vi_3', vat_invoiced_at: '2026-12-28',
      is_invoiced: true, paid_amount: 0, remaining_amount: 540000, payment_status: 'UNPAID', paid_at: ''
    },
    {
      row_type: 'ORDER', id: 'ord_pending', code: 'DH_PEND', customer_id: 'c2', customer_name: 'Công ty B',
      vat_rate: 8, vat_amount: 20000, total_selling: 270000,
      vat_invoice_no: '', vat_invoice_id: null, vat_invoiced_at: '',
      is_invoiced: false, paid_amount: 0, remaining_amount: 270000, payment_status: 'UNPAID', paid_at: ''
    }
  ];

  let nextVatRows = mockRows;
  let vatFetchOverride = null;
  let postFetchOverride = null;
  const sandbox = {
    console,
    Intl, Math, Number, String, Array, Object, Date, JSON, RegExp, Promise, Error, Set, Map, URLSearchParams,
    encodeURIComponent,
    alert: () => {},
    prompt: () => '',
    confirm: (msg) => { confirmCalls.push(msg); return true; },
    window: { open: () => {}, location: { href: '' }, App: null },
    document: {
      getElementById: getEl,
      querySelector: (sel) => (sel === '#vat-table tbody' ? vatTbody : null),
      querySelectorAll: () => []
    },
    App: {
      closeModals: () => { getEl('modal-vat-payment').classList.remove('active'); },
      loadDashboard: () => {},
      loadFinance: () => {},
      loadOrders: () => {}
    },
    fetch: async (url, opts = {}) => {
      fetchCalls.push({ url, opts });
      if (url.startsWith('/api/reports/vat?')) {
        if (vatFetchOverride) return vatFetchOverride(url, opts);
        return {
          ok: true, status: 200,
          json: async () => ({ rows: nextVatRows, summary: { invoiced: 3, pending: 1, paid: 1, partial: 1, unpaid: 2 } })
        };
      }
      if (url.startsWith('/api/reports/vat-invoices?')) {
        return {
          ok: true, status: 200,
          json: async () => ([
            { id: 'vi_3', invoice_no: 'HD_003', customer_name: 'Công ty B', live_remaining_amount: 540000, live_payment_status: 'UNPAID', is_legacy: false }
          ])
        };
      }
      if (url.startsWith('/api/reports/vat-invoices/lookup?')) {
        return {
          ok: true, status: 200,
          json: async () => ({
            invoice: { id: 'vi_3', invoice_no: 'HD_003' },
            is_legacy: false,
            orders: [{ id: 'ord_unpaid_quote', code: 'DH_Q' }],
            statement: null,
            summary: { total: 540000, paid_amount: 0, remaining_amount: 540000, payment_status: 'UNPAID' }
          })
        };
      }
      if (postFetchOverride && String(opts.method || '').toUpperCase() === 'POST') {
        return postFetchOverride(url, opts);
      }
      return { ok: true, status: 200, json: async () => ({ success: true, collected_amount: 350000, paid_orders_count: 1 }) };
    }
  };
  sandbox.window.App = sandbox.App;
  sandbox.window.Reports = null;

  vm.runInNewContext(reportsCode, sandbox, { filename: 'reports.js' });
  const Reports = sandbox.window.Reports;
  sandbox.Reports = Reports;
  assert.ok(Reports && typeof Reports.loadVat === 'function');

  await Reports.loadVat();
  const html = vatTbody.innerHTML;

  // Kiểm tra 3 badge trạng thái thu tiền & thông tin mixed statement
  assert.ok(html.includes('badge-paid') && html.includes('Đã thu tiền'));
  assert.ok(html.includes('badge-partial') && html.includes('Thu 1 phần'));
  assert.ok(html.includes('badge-unpaid') && html.includes('Chưa thu tiền'));
  assert.ok(html.includes('1.500.000'), 'Mixed statement phải hiển thị tổng bảng kê 1.500.000');

  // Kiểm tra các nút cũ còn nguyên
  assert.ok(html.includes('Xem BK'));
  assert.ok(html.includes('Bảng kê'));
  assert.ok(html.includes('Hủy HĐ'));
  assert.ok(html.includes('Xuất HĐ Bảng Kê'));
  assert.ok(html.includes('Xuất HĐ theo đơn'));

  // Kiểm tra quote-safe onclick & XSS escaping: không chèn trực tiếp vat_invoice_no có dấu ' vào onclick
  assert.equal(html.includes('<img src=x'), false, 'Phải escape XSS trong số HĐ VAT');
  assert.equal(html.includes("openVatRowPaymentModal('HD'003"), false, 'Không được nội suy vat_invoice_no chứa dấu nháy đơn vào onclick');
  assert.ok(html.includes("openVatRowPaymentModal('ord_unpaid_quote')"), 'Nút thu tiền HĐ phải truyền r.id an toàn');
  assert.ok(html.includes("openVatStatementPaymentModal('st_part')"), 'Nút thu tiền BK phải truyền statement_id');
  assert.equal(html.includes("openVatStatementPaymentModal('st_paid')"), false, 'Không hiện nút thu tiền cho dòng đã PAID');
  assert.equal(html.includes("openVatStatementPaymentModal('st_pending')"), false, 'Không hiện nút thu tiền cho bảng kê chưa xuất HĐ');
  assert.equal(html.includes("openVatRowPaymentModal('ord_pending')"), false, 'Không hiện nút thu tiền cho dòng chưa xuất HĐ');

  // Kiểm tra openVatStatementPaymentModal -> submitVatPayment gọi đúng endpoint
  Reports.openVatStatementPaymentModal('st_part');
  assert.ok(getEl('modal-vat-payment').classList.contains('active'));
  assert.equal(Number(getEl('vp-amount').value), 350000);
  fetchCalls.length = 0;
  await Reports.submitVatPayment();
  const stPayCall = fetchCalls.find(c => c.url === '/api/reports/vat/collect-statement/st_part' && c.opts.method === 'POST');
  assert.ok(stPayCall, 'submitVatPayment phải gọi POST /api/reports/vat/collect-statement/:id');

  // Kiểm tra openVatRowPaymentModal với dòng có vat_invoice_no chứa dấu nháy đơn -> submitVatPayment
  Reports.openVatRowPaymentModal('ord_unpaid_quote');
  assert.equal(Number(getEl('vp-amount').value), 540000);
  fetchCalls.length = 0;
  await Reports.submitVatPayment();
  const invPayCall = fetchCalls.find(c => c.url === '/api/reports/vat-invoices/collect-payment' && c.opts.method === 'POST');
  assert.ok(invPayCall, 'submitVatPayment phải gọi POST /api/reports/vat-invoices/collect-payment');
  const invPayBody = JSON.parse(invPayCall.opts.body);
  assert.equal(invPayBody.invoice_id, 'vi_3');
  assert.equal(invPayBody.invoice_no, "HD'003<img src=x onerror=alert(1)>");

  // Kiểm tra openVatInvoiceLookupModal nạp danh sách HĐ chưa thu từ API
  fetchCalls.length = 0;
  await Reports.openVatInvoiceLookupModal();
  assert.ok(fetchCalls.some(c => c.url.includes('/api/reports/vat-invoices') && c.url.includes('include_legacy=1')));
  assert.ok(getEl('vp-invoice-select').innerHTML.includes('HD_003'));

  // Regression: chọn HĐ từ dropdown rồi sửa #vp-invoice-no-input phải xóa/bỏ qua stale invoice_id và gửi đúng invoice_no mới
  getEl('vp-invoice-select').value = '0';
  await Reports.onVatInvoiceSelectChange();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(getEl('vp-invoice-id').value, 'vi_3');
  assert.equal(getEl('vp-invoice-no').value, 'HD_003');
  const noInputEl = getEl('vp-invoice-no-input');
  noInputEl.value = 'HD_NEW_999';
  const noInputTag = (modalsHtml.match(/<input[^>]*id="vp-invoice-no-input"[^>]*>/) || [''])[0];
  const oninputAttr = (noInputTag.match(/oninput="([^"]+)"/) || [null, null])[1];
  if (oninputAttr) vm.runInContext(oninputAttr, sandbox);
  noInputEl.dispatchEvent({ type: 'input', target: noInputEl });
  getEl('vp-amount').value = '540000';
  fetchCalls.length = 0;
  await Reports.submitVatPayment();
  const editedPayCall = fetchCalls.find(c => c.url === '/api/reports/vat-invoices/collect-payment' && c.opts.method === 'POST');
  assert.ok(editedPayCall, 'submitVatPayment sau khi sửa #vp-invoice-no-input phải gọi collect-payment');
  const editedPayBody = JSON.parse(editedPayCall.opts.body);
  assert.equal(editedPayBody.invoice_no, 'HD_NEW_999');
  assert.equal(Boolean(editedPayBody.invoice_id), false, 'Không được gửi stale invoice_id khi người dùng đã sửa #vp-invoice-no-input');

  // Regression: reset #vp-invoice-select về "" phải mở lại #btn-confirm-vat-pay
  getEl('btn-confirm-vat-pay').disabled = true;
  getEl('vp-invoice-select').value = '';
  Reports.onVatInvoiceSelectChange();
  assert.equal(getEl('btn-confirm-vat-pay').disabled, false, 'Reset #vp-invoice-select về rỗng phải enable lại #btn-confirm-vat-pay');

  // Regression: submitVatPayment() in-flight guard chặn gửi 2 request POST song song
  Reports.openVatStatementPaymentModal('st_part');
  let resolvePost = null;
  postFetchOverride = () => new Promise(resolve => {
    resolvePost = () => resolve({ ok: true, status: 200, json: async () => ({ success: true, collected_amount: 350000, paid_orders_count: 1 }) });
  });
  fetchCalls.length = 0;
  const inflight1 = Reports.submitVatPayment();
  const inflight2 = Reports.submitVatPayment();
  const postCount = fetchCalls.filter(c => c.opts?.method === 'POST').length;
  assert.equal(postCount, 1, 'In-flight guard phải chặn request submitVatPayment trùng lặp khi đang gửi');
  resolvePost();
  await Promise.all([inflight1, inflight2]);
  postFetchOverride = null;

  // Regression: Reports.loadVat() out-of-order fetch sequence guard (response chậm cũ không ghi đè response mới)
  let resolveSlowVat = null;
  let vatReqIdx = 0;
  const slowRow = { ...mockRows[0], id: 'ord_stale', code: 'STALE_OLD_ROW', row_type: 'ORDER', vat_invoice_no: 'OLD_1' };
  const freshRow = { ...mockRows[0], id: 'ord_fresh', code: 'FRESH_NEW_ROW', row_type: 'ORDER', vat_invoice_no: 'NEW_2' };
  vatFetchOverride = () => {
    vatReqIdx += 1;
    if (vatReqIdx === 1) {
      return new Promise(resolve => {
        resolveSlowVat = () => resolve({
          ok: true, status: 200,
          json: async () => ({ rows: [slowRow], summary: { invoiced: 1, pending: 0 } })
        });
      });
    }
    return Promise.resolve({
      ok: true, status: 200,
      json: async () => ({ rows: [freshRow], summary: { invoiced: 1, pending: 0 } })
    });
  };
  const slowLoad = Reports.loadVat();
  const fastLoad = Reports.loadVat();
  await fastLoad;
  assert.equal(Reports.vatRows[0]?.code, 'FRESH_NEW_ROW');
  resolveSlowVat();
  await slowLoad;
  vatFetchOverride = null;
  assert.equal(Reports.vatRows.length, 1);
  assert.equal(Reports.vatRows[0]?.code, 'FRESH_NEW_ROW', 'Response cũ đến sau không được ghi đè vatRows mới');
  assert.ok(vatTbody.innerHTML.includes('FRESH_NEW_ROW') && !vatTbody.innerHTML.includes('STALE_OLD_ROW'));

  // Kiểm tra cancelInvoice cảnh báo giữ giao dịch thu tiền khi hủy HĐ đã thu / thu 1 phần
  confirmCalls.length = 0;
  await Reports.cancelInvoice('vi_1');
  assert.equal(confirmCalls.length, 1);
  assert.ok(/thu|giao dịch|tiền/i.test(confirmCalls[0]), 'cancelInvoice trên HĐ đã thu tiền phải cảnh báo giữ nguyên giao dịch thu tiền');

  // Kiểm tra colspan="8" khi danh sách rỗng
  nextVatRows = [];
  await Reports.loadVat();
  assert.ok(vatTbody.innerHTML.includes('colspan="8"'), 'Empty row trên #vat-table phải dùng colspan="8"');
});
