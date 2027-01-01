// tests/vat_policies.test.js - Acceptance & Regression Tests for Policy & Datetime-Based Default VAT % (Milestone 4)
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

const vatPolicies = require('../server/vat_policies');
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
const aiAssistant = require('../server/ai_assistant');

function uid(prefix = 'tvp') {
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

  const INDEX_HTML_PATH = path.join(__dirname, '..', 'public', 'index.html');
  const MODALS_HTML_PATH = path.join(__dirname, '..', 'public', 'partials', 'modals.html');
  app.get(['/', '/index.html'], (req, res) => {
    let html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
    if (html.includes('<!-- INCLUDE:partials/modals.html -->') && fs.existsSync(MODALS_HTML_PATH)) {
      html = html.replace('<!-- INCLUDE:partials/modals.html -->', fs.readFileSync(MODALS_HTML_PATH, 'utf8'));
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });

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
  vatPolicies.ensureVatPoliciesSeeded();
  const policiesSnapshot = db.prepare('SELECT * FROM vat_policies').all();
  const rulesSnapshot = db.prepare('SELECT * FROM vat_policy_rules').all();
  const settingsSnapshot = db.prepare("SELECT key, value FROM settings WHERE key IN ('default_vat_rate')").all();
  const existingPolicyIds = new Set(policiesSnapshot.map(r => r.id));
  const existingRuleIds = new Set(rulesSnapshot.map(r => r.id));

  const tracked = {
    customerIds: [],
    orderIds: [],
    userIds: [],
    sessionTokens: [],
    portalTokens: [],
    partnerIds: [],
    partnerTokens: [],
    conversationIds: [],
    reorderIds: []
  };

  return {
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
    trackReorder(id) {
      if (id && !tracked.reorderIds.includes(id)) tracked.reorderIds.push(id);
      return id;
    },
    restoreAll() {
      if (tracked.customerIds.length) {
        const ph = tracked.customerIds.map(() => '?').join(',');
        db.prepare(`SELECT id FROM orders WHERE customer_id IN (${ph})`).all(...tracked.customerIds)
          .forEach(r => this.trackOrder(r.id));
        db.prepare(`SELECT id FROM chat_conversations WHERE customer_id IN (${ph})`).all(...tracked.customerIds)
          .forEach(r => this.trackConversation(r.id));
        db.prepare(`SELECT id FROM reorder_reminders WHERE customer_id IN (${ph})`).all(...tracked.customerIds)
          .forEach(r => this.trackReorder(r.id));
      }
      if (tracked.partnerIds.length) {
        const ph = tracked.partnerIds.map(() => '?').join(',');
        db.prepare(`SELECT id FROM orders WHERE partner_id IN (${ph})`).all(...tracked.partnerIds)
          .forEach(r => this.trackOrder(r.id));
      }
      if (tracked.orderIds.length) {
        const ph = tracked.orderIds.map(() => '?').join(',');
        db.prepare(`SELECT id FROM reorder_reminders WHERE source_order_id IN (${ph}) OR new_order_id IN (${ph})`).all(...tracked.orderIds, ...tracked.orderIds)
          .forEach(r => this.trackReorder(r.id));
      }

      const testCreatedPolicyIds = db.prepare('SELECT id FROM vat_policies').all().map(r => r.id).filter(id => !existingPolicyIds.has(id));
      const testCreatedRuleIds = db.prepare('SELECT id FROM vat_policy_rules').all().map(r => r.id).filter(id => !existingRuleIds.has(id));

      db.transaction(() => {
        if (tracked.conversationIds.length) {
          const ph = tracked.conversationIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM chat_messages WHERE conversation_id IN (${ph})`).run(...tracked.conversationIds);
          db.prepare(`DELETE FROM chat_conversations WHERE id IN (${ph})`).run(...tracked.conversationIds);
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
          db.prepare(`DELETE FROM customers WHERE id IN (${ph})`).run(...tracked.customerIds);
        }
        if (testCreatedPolicyIds.length) {
          const ph = testCreatedPolicyIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM audit_logs WHERE entity_type = 'VAT_POLICY' AND entity_id IN (${ph})`).run(...testCreatedPolicyIds);
        }
        if (testCreatedRuleIds.length) {
          const ph = testCreatedRuleIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM audit_logs WHERE entity_type = 'VAT_POLICY_RULE' AND entity_id IN (${ph})`).run(...testCreatedRuleIds);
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

        // Khôi phục nguyên trạng vat_policy_rules & vat_policies & settings.default_vat_rate
        db.prepare('DELETE FROM vat_policy_rules').run();
        db.prepare('DELETE FROM vat_policies').run();

        const insPol = db.prepare(`
          INSERT INTO vat_policies (
            id, code, name, description, fallback_rate, is_default, is_active, sort_order, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const p of policiesSnapshot) {
          insPol.run(
            p.id, p.code, p.name, p.description, p.fallback_rate,
            p.is_default, p.is_active, p.sort_order, p.created_at, p.updated_at
          );
        }

        const insRule = db.prepare(`
          INSERT INTO vat_policy_rules (
            id, policy_id, name, vat_rate, effective_from, effective_to,
            effective_from_ms, effective_to_ms, priority, is_active, note, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const r of rulesSnapshot) {
          insRule.run(
            r.id, r.policy_id, r.name, r.vat_rate, r.effective_from, r.effective_to,
            r.effective_from_ms, r.effective_to_ms, r.priority, r.is_active, r.note, r.created_at, r.updated_at
          );
        }

        db.prepare("DELETE FROM settings WHERE key IN ('default_vat_rate')").run();
        const insSet = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
        for (const s of settingsSnapshot) {
          insSet.run(s.key, s.value);
        }
      })();
    }
  };
}

function createOrderItemPayload(price = 1000000, cost = 600000, qty = 1) {
  return [{
    item_name: 'Tờ rơi A4 C150',
    quantity: qty,
    unit: 'lô',
    unit_cost: cost,
    unit_price: price,
    specs: 'In 2 mặt'
  }];
}

function createCustomerDirect(scope, opts = {}) {
  const id = scope.trackCustomer(uid('kh_vp'));
  const code = opts.code || `KHVP${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const phone = opts.phone || `09${Math.floor(10000000 + Math.random() * 89999999)}`;
  const pinHash = opts.pin ? portal.hashPin(opts.pin) : null;
  db.prepare(`
    INSERT INTO customers (
      id, code, name, phone, address, customer_group, default_discount,
      default_show_cod, vat_policy_id, portal_pin_hash, portal_disabled
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0)
  `).run(
    id, code, opts.name || `Khách VAT ${code}`, phone, opts.address || 'TP.HCM',
    opts.customer_group || 'RETAIL', opts.default_discount || 0,
    opts.vat_policy_id || null, pinHash
  );
  return { id, code, phone, name: opts.name || `Khách VAT ${code}` };
}

function createPartnerDirect(scope, opts = {}) {
  const id = scope.trackPartner(uid('pt_vp'));
  const code = `PTVP${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const phone = opts.phone || `09${Math.floor(10000000 + Math.random() * 89999999)}`;
  const salt = crypto.randomBytes(8).toString('hex');
  const hash = crypto.scryptSync('1234', salt, 32).toString('hex');
  db.prepare(`
    INSERT INTO partners (id, code, name, phone, company_name, bank_info, commission_pct, pin_hash, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, code, opts.name || `Partner ${code}`, phone,
    opts.company_name || 'Agency Test', 'VCB 0123456', opts.commission_pct ?? 8,
    `${salt}:${hash}`, opts.status || 'ACTIVE'
  );
  const tok = scope.trackPartnerToken(crypto.randomBytes(16).toString('hex'));
  db.prepare('INSERT INTO partner_sessions (token, partner_id, expires_at) VALUES (?, ?, ?)').run(tok, id, Date.now() + 3600 * 1000);
  return { id, code, phone, token: tok, cookie: `tc_partner_session=${tok}` };
}

function createPortalSessionDirect(scope, customerId) {
  const tok = scope.trackPortalToken(crypto.randomBytes(16).toString('hex'));
  db.prepare('INSERT INTO portal_sessions (token, customer_id, expires_at) VALUES (?, ?, ?)').run(tok, customerId, Date.now() + 3600 * 1000);
  return { token: tok, cookie: `tc_portal_session=${tok}` };
}

// ============================================================================
// TEST SUITE: POLICY & DATETIME-BASED DEFAULT VAT % (MILESTONE 4)
// ============================================================================
test('VAT Policies E2E: Datetime Boundaries, Admin CRUD/RBAC, Business Flows & Frontend VM', async (t) => {
  const scope = createSnapshotAndScope();
  const { request } = createTestServer();
  const adminSession = scope.createSession('ADMIN');
  const salesSession = scope.createSession('SALES');
  const acctSession = scope.createSession('ACCOUNTANT');
  const coordSession = scope.createSession('COORDINATOR');

  t.after(() => {
    aiAssistant.resetGeminiClientFactory();
    scope.restoreAll();
  });

  // --------------------------------------------------------------------------
  // 1. DATETIME & BOUNDARY PRECISION
  // --------------------------------------------------------------------------
  await t.test('1. Datetime [effective_from, effective_to) boundaries, TZ equivalence, rollover rejection, priority & fallback', async () => {
    const code = `VP_BOUND_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const createRes = await request('/api/admin/vat-policies', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        code,
        name: 'Chính sách kiểm thử mốc giờ',
        fallback_rate: 5,
        rules: [
          {
            name: 'Đợt 1 (8%)',
            vat_rate: 8,
            effective_from: '2027-01-01T00:00:00+07:00',
            effective_to: '2027-02-01T00:00:00+07:00',
            priority: 0
          },
          {
            name: 'Đợt 2 (10%)',
            vat_rate: 10,
            effective_from: '2027-02-01T00:00:00+07:00',
            effective_to: '2027-03-01T00:00:00+07:00',
            priority: 0
          }
        ]
      }
    });
    assert.equal(createRes.status, 201);
    const pol = (await createRes.json()).policy;
    assert.equal(pol.rules.length, 2);

    // Kiểm tra nửa mở [start, end) ở các điểm ranh giới exact millisecond
    const boundaryCases = [
      { ts: '2026-12-31T23:59:59.999+07:00', expectedRate: 5, expectedType: 'POLICY_FALLBACK', desc: 'start - 1ms -> fallback' },
      { ts: '2027-01-01T00:00:00.000+07:00', expectedRate: 8, expectedType: 'RULE', desc: 'start -> matches Rule 1 (8%)' },
      { ts: '2027-01-15T12:00:00+07:00', expectedRate: 8, expectedType: 'RULE', desc: 'midpoint -> matches Rule 1 (8%)' },
      { ts: '2027-01-31T23:59:59.999+07:00', expectedRate: 8, expectedType: 'RULE', desc: 'endA - 1ms -> matches Rule 1 (8%)' },
      { ts: '2027-02-01T00:00:00.000+07:00', expectedRate: 10, expectedType: 'RULE', desc: 'endA === startB -> seamless handoff to Rule 2 (10%)' },
      { ts: '2027-02-28T23:59:59.999+07:00', expectedRate: 10, expectedType: 'RULE', desc: 'endB - 1ms -> matches Rule 2 (10%)' },
      { ts: '2027-03-01T00:00:00.000+07:00', expectedRate: 5, expectedType: 'POLICY_FALLBACK', desc: 'endB -> fallback (5%)' }
    ];

    for (const bc of boundaryCases) {
      const r = await request(`/api/vat-policies/resolve?policy_id=${encodeURIComponent(pol.id)}&effective_at=${encodeURIComponent(bc.ts)}`, {
        headers: { Cookie: salesSession.cookie }
      });
      assert.equal(r.status, 200, bc.desc);
      const body = await r.json();
      assert.equal(body.vat_rate, bc.expectedRate, `${bc.desc}: expected ${bc.expectedRate}%`);
      assert.equal(body.match_type, bc.expectedType, `${bc.desc}: expected ${bc.expectedType}`);
    }

    // Kiểm tra tương đương múi giờ (+07:00 vs Z vs naive YYYY-MM-DD HH:mm / YYYY-MM-DDTHH:mm vs date-only YYYY-MM-DD)
    const tzVariants = [
      '2027-02-01T00:00:00+07:00',
      '2027-01-31T17:00:00Z',
      '2027-02-01 00:00',
      '2027-02-01T00:00',
      '2027-02-01'
    ];
    const expectedBoundaryMs = Date.UTC(2027, 0, 31, 17, 0, 0, 0);
    for (const tv of tzVariants) {
      const res = await request(`/api/vat-policies/resolve?policy_id=${encodeURIComponent(pol.id)}&effective_at=${encodeURIComponent(tv)}`, {
        headers: { Cookie: adminSession.cookie }
      });
      assert.equal(res.status, 200, `TZ variant ${tv}`);
      const d = await res.json();
      assert.equal(d.effective_at_ms, expectedBoundaryMs, `TZ variant ${tv} phải khớp exact ms`);
      assert.equal(d.vat_rate, 10, `TZ variant ${tv} phải vào Rule 2 (10%)`);
    }
    const utcBefore = await (await request(`/api/vat-policies/resolve?policy_id=${encodeURIComponent(pol.id)}&effective_at=${encodeURIComponent('2027-01-31T16:59:59.999Z')}`, {
      headers: { Cookie: adminSession.cookie }
    })).json();
    assert.equal(utcBefore.vat_rate, 8, '1ms trước 17:00Z phải vẫn thuộc Rule 1 (8%)');

    // Numeric epoch string effective_at (10–16 digits -> 200; ambiguous short/8-digit numeric strings -> 400)
    const epochStartRes = await request(`/api/vat-policies/resolve?policy_id=${encodeURIComponent(pol.id)}&effective_at=${expectedBoundaryMs}`, {
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(epochStartRes.status, 200);
    const epochStart = await epochStartRes.json();
    assert.equal(epochStart.effective_at_ms, expectedBoundaryMs);
    assert.equal(epochStart.vat_rate, 10);

    const epochBeforeRes = await request(`/api/vat-policies/resolve?policy_id=${encodeURIComponent(pol.id)}&effective_at=${expectedBoundaryMs - 1}`, {
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(epochBeforeRes.status, 200);
    assert.equal((await epochBeforeRes.json()).vat_rate, 8);

    for (const badNum of ['20270229', '123', '999999999']) {
      const rBadNum = await request(`/api/vat-policies/resolve?policy_id=${encodeURIComponent(pol.id)}&effective_at=${encodeURIComponent(badNum)}`, {
        headers: { Cookie: adminSession.cookie }
      });
      assert.equal(rBadNum.status, 400, `Chuỗi số mơ hồ "${badNum}" phải bị từ chối với 400`);
    }

    // Kiểm tra chặn ngày lịch không tồn tại trước khi chuyển múi giờ (tránh JS Date rollover)
    const invalidDates = [
      '2027-02-29T00:00:00+07:00',
      '2027-02-30',
      '2027-04-31T10:00:00Z',
      '2027-13-01T00:00:00+07:00',
      'not-a-date'
    ];
    for (const bad of invalidDates) {
      const badRes = await request(`/api/vat-policies/resolve?policy_id=${encodeURIComponent(pol.id)}&effective_at=${encodeURIComponent(bad)}`, {
        headers: { Cookie: adminSession.cookie }
      });
      assert.equal(badRes.status, 400, `Ngày không hợp lệ "${bad}" phải bị từ chối với 400`);
    }
    const validLeap = await request(`/api/vat-policies/resolve?policy_id=${encodeURIComponent(pol.id)}&effective_at=${encodeURIComponent('2024-02-29T00:00:00+07:00')}`, {
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(validLeap.status, 200, '2024 là năm nhuận nên 2024-02-29 hợp lệ');

    // Open-ended bounds (effective_from = null hoặc effective_to = null) + Priority & Specificity tie-breaking
    const openPolRes = await request('/api/admin/vat-policies', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        code: `VP_OPEN_${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        name: 'Open bounds & Priority policy',
        fallback_rate: 12,
        rules: [
          { name: 'Unbounded past (7%)', vat_rate: 7, effective_from: null, effective_to: '2027-01-01T00:00:00+07:00', priority: 0 },
          { name: 'Unbounded future (9%)', vat_rate: 9, effective_from: '2027-01-01T00:00:00+07:00', effective_to: null, priority: 0 },
          { name: 'Narrower bounded future (6%)', vat_rate: 6, effective_from: '2027-01-01T00:00:00+07:00', effective_to: '2027-06-01T00:00:00+07:00', priority: 0 },
          { name: 'Promo override (0%)', vat_rate: 0, effective_from: '2027-02-01T00:00:00+07:00', effective_to: '2027-02-10T00:00:00+07:00', priority: 10 }
        ]
      }
    });
    assert.equal(openPolRes.status, 201);
    const openPol = (await openPolRes.json()).policy;

    assert.equal(vatPolicies.resolveDefaultVatRate({ policyId: openPol.id, effectiveAt: '2020-05-01T00:00:00+07:00' }).vat_rate, 7);
    assert.equal(vatPolicies.resolveDefaultVatRate({ policyId: openPol.id, effectiveAt: '2035-05-01T00:00:00+07:00' }).vat_rate, 9);
    // Bounded wins over unbounded when same priority & same effective_from
    assert.equal(vatPolicies.resolveDefaultVatRate({ policyId: openPol.id, effectiveAt: '2027-03-01T00:00:00+07:00' }).vat_rate, 6);
    // Higher priority wins over narrower/newer rules
    assert.equal(vatPolicies.resolveDefaultVatRate({ policyId: openPol.id, effectiveAt: '2027-02-05T12:00:00+07:00' }).vat_rate, 0);

    // Reject reversed or equal bounds on rule creation
    const reversedRuleRes = await request(`/api/admin/vat-policies/${openPol.id}/rules`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        name: 'Bad reversed rule',
        vat_rate: 8,
        effective_from: '2027-05-01T00:00:00+07:00',
        effective_to: '2027-05-01T00:00:00+07:00'
      }
    });
    assert.equal(reversedRuleRes.status, 400);
  });

  // --------------------------------------------------------------------------
  // 2. POLICY CRUD, INVARIANTS & RBAC
  // --------------------------------------------------------------------------
  await t.test('2. Policy CRUD, invariants, RBAC, rule ownership & default protection', async () => {
    // Active default & seeded schema check (independent of which policy is currently default in DB)
    const optInit = await (await request('/api/vat-policies/options', { headers: { Cookie: adminSession.cookie } })).json();
    const initialDefault = optInit.policies.find(p => p.is_default && p.is_active);
    assert.ok(initialDefault, 'Phải có đúng 1 chính sách VAT mặc định đang hoạt động');
    assert.equal(optInit.default_policy_id, initialDefault.id);
    assert.equal(optInit.resolved_default.policy_id, initialDefault.id);

    // RBAC checks
    assert.equal((await request('/api/vat-policies/options')).status, 401);
    assert.equal((await request('/api/vat-policies/resolve')).status, 401);

    for (const s of [salesSession, acctSession, coordSession]) {
      assert.equal((await request('/api/admin/vat-policies', { headers: { Cookie: s.cookie } })).status, 403);
      assert.equal((await request('/api/admin/vat-policies', { method: 'POST', headers: { Cookie: s.cookie }, body: { code: 'NOPE', name: 'Nope', fallback_rate: 8 } })).status, 403);
      assert.equal((await request('/api/vat-policies/options', { headers: { Cookie: s.cookie } })).status, 200);
      assert.equal((await request('/api/vat-policies/resolve', { headers: { Cookie: s.cookie } })).status, 200);
    }

    // Transactional rollback on invalid inline rule
    const badCode = `VP_ROLLBACK_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const rollbackRes = await request('/api/admin/vat-policies', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        code: badCode,
        name: 'Should rollback',
        fallback_rate: 8,
        rules: [
          { name: 'Valid first', vat_rate: 8 },
          { name: 'Invalid second', vat_rate: 8, effective_from: '2027-06-01T00:00:00+07:00', effective_to: '2027-05-01T00:00:00+07:00' }
        ]
      }
    });
    assert.equal(rollbackRes.status, 400);
    assert.equal(db.prepare('SELECT id FROM vat_policies WHERE code = ?').get(badCode), undefined, 'Policy không được tồn tại nếu inline rule bị lỗi');

    // Create two valid policies to test CRUD, duplicate code, rule ownership, set-default & delete
    const p1Code = `VP_CRUD1_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const p2Code = `VP_CRUD2_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const p1Res = await request('/api/admin/vat-policies', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { code: p1Code, name: 'Policy One', fallback_rate: 5 }
    });
    assert.equal(p1Res.status, 201);
    const p1 = (await p1Res.json()).policy;

    const p2Res = await request('/api/admin/vat-policies', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { code: p2Code, name: 'Policy Two', fallback_rate: 10, is_active: false }
    });
    assert.equal(p2Res.status, 201);
    const p2 = (await p2Res.json()).policy;

    // Duplicate code rejected
    const dupRes = await request('/api/admin/vat-policies', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { code: p1Code.toLowerCase(), name: 'Dup', fallback_rate: 8 }
    });
    assert.equal(dupRes.status, 400);

    // Rule CRUD & ownership check (scheduled in 2028 so current 2027 fallback 5% remains active)
    const r1Res = await request(`/api/admin/vat-policies/${p1.id}/rules`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        name: 'Rule 1',
        vat_rate: 6,
        effective_from: '2028-01-01T00:00:00+07:00',
        effective_to: '2028-06-01T00:00:00+07:00'
      }
    });
    assert.equal(r1Res.status, 201);
    const r1 = (await r1Res.json()).rule;

    // Mismatched policyId/ruleId returns 404
    const mismatchPut = await request(`/api/admin/vat-policies/${p2.id}/rules/${r1.id}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { vat_rate: 7 }
    });
    assert.equal(mismatchPut.status, 404);
    const mismatchDel = await request(`/api/admin/vat-policies/${p2.id}/rules/${r1.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(mismatchDel.status, 404);

    // Partial rule update enforces merged effective_from_ms < effective_to_ms
    const badPartialRule = await request(`/api/admin/vat-policies/${p1.id}/rules/${r1.id}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { effective_from: '2028-07-01T00:00:00+07:00' } // > existing effective_to (2028-06-01)
    });
    assert.equal(badPartialRule.status, 400);

    const goodPartialRule = await request(`/api/admin/vat-policies/${p1.id}/rules/${r1.id}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { vat_rate: 6.5 }
    });
    assert.equal(goodPartialRule.status, 200);
    assert.equal((await goodPartialRule.json()).rule.vat_rate, 6.5);

    const delRuleRes = await request(`/api/admin/vat-policies/${p1.id}/rules/${r1.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(delRuleRes.status, 200);
    assert.equal((await delRuleRes.json()).policy.rules.length, 0);

    // Cannot set inactive p2 as default
    assert.equal((await request(`/api/admin/vat-policies/${p2.id}/set-default`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie }
    })).status, 400);

    // Set p1 as default -> test default policy protections
    assert.equal((await request(`/api/admin/vat-policies/${p1.id}/set-default`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie }
    })).status, 200);

    assert.equal((await request(`/api/admin/vat-policies/${p1.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminSession.cookie }
    })).status, 400, 'Không được xóa chính sách mặc định');
    assert.equal((await request(`/api/admin/vat-policies/${p1.id}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { is_active: false }
    })).status, 400, 'Không được tắt chính sách mặc định');
    assert.equal((await request(`/api/admin/vat-policies/${p1.id}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { is_default: false }
    })).status, 400, 'Không được bỏ is_default trực tiếp');

    // Restore initialDefault as default so p1 becomes non-default and can be deleted cleanly
    assert.equal((await request(`/api/admin/vat-policies/${initialDefault.id}/set-default`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie }
    })).status, 200);

    // Assign customer + historical order to p1, then delete p1 -> customer unassigned, order vat_rate preserved!
    const custOnP1 = createCustomerDirect(scope, { vat_policy_id: p1.id });
    const ordRes = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custOnP1.id,
        items: createOrderItemPayload(1000000)
      }
    });
    assert.equal(ordRes.status, 200);
    const ordId = scope.trackOrder((await ordRes.json()).id);
    const ordBefore = db.prepare('SELECT vat_rate, vat_amount, vat_policy_id FROM orders WHERE id = ?').get(ordId);
    assert.equal(ordBefore.vat_rate, 5);
    assert.equal(ordBefore.vat_policy_id, p1.id);

    const delP1 = await request(`/api/admin/vat-policies/${p1.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminSession.cookie }
    });
    assert.equal(delP1.status, 200);
    const delP1Json = await delP1.json();
    assert.equal(delP1Json.unassigned_customers_count, 1);

    assert.equal(db.prepare('SELECT vat_policy_id FROM customers WHERE id = ?').get(custOnP1.id).vat_policy_id, null);
    const ordAfter = db.prepare('SELECT vat_rate, vat_amount, vat_policy_id FROM orders WHERE id = ?').get(ordId);
    assert.equal(ordAfter.vat_rate, 5, 'Phải giữ nguyên vat_rate lịch sử trên đơn hàng khi xóa policy');
    assert.equal(ordAfter.vat_amount, 50000);
    assert.equal(ordAfter.vat_policy_id, null);
  });

  // --------------------------------------------------------------------------
  // 3. END-TO-END BUSINESS FLOWS
  // --------------------------------------------------------------------------
  await t.test('3a. Settings, Customer assignment + deactivation fallback, Orders POST/PUT', async () => {
    const curDefault = vatPolicies.resolveDefaultVatRate();

    // Settings metadata
    const s1 = await (await request('/api/settings', { headers: { Cookie: salesSession.cookie } })).json();
    const sAdm = await (await request('/api/admin/settings', { headers: { Cookie: adminSession.cookie } })).json();
    assert.equal(s1.default_vat_rate, curDefault.vat_rate);
    assert.equal(s1.default_vat_policy.policy_code, curDefault.policy_code);
    assert.equal(sAdm.default_vat_rate, curDefault.vat_rate);
    assert.equal(sAdm.default_vat_policy.policy_code, curDefault.policy_code);

    // Create scheduled policy for customer
    const polCode = `VP_CUST_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const pol = (await (await request('/api/admin/vat-policies', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        code: polCode,
        name: 'Chính sách riêng KH 5%/10%',
        fallback_rate: 10,
        rules: [
          {
            name: 'Giai đoạn 5%',
            vat_rate: 5,
            effective_from: '2026-01-01T00:00:00+07:00',
            effective_to: '2027-01-01T00:00:00+07:00'
          }
        ]
      }
    })).json()).policy;

    // Customer validation & assignment
    assert.equal((await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { name: 'Bad Policy KH', vat_policy_id: 'vp_nonexistent' }
    })).status, 400);

    const custRes = await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { name: 'Khách VAT Riêng', phone: `09${Math.floor(10000000 + Math.random() * 89999999)}`, vat_policy_id: pol.id }
    });
    assert.equal(custRes.status, 200);
    const custId = scope.trackCustomer((await custRes.json()).id);

    const custDefault = createCustomerDirect(scope, { vat_policy_id: null });

    const custList = await (await request('/api/customers', { headers: { Cookie: adminSession.cookie } })).json();
    const custRow = custList.find(c => c.id === custId);
    assert.equal(custRow.vat_policy_id, pol.id);
    assert.equal(custRow.selected_vat_policy.id, pol.id);
    assert.equal(custRow.resolved_vat.policy_source, 'CUSTOMER');

    // POST /api/orders omitting vat_rate resolves using (customer.vat_policy_id, vat_effective_at)
    const ordIn5 = await (await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custId,
        vat_effective_at: '2026-06-15T10:00:00+07:00',
        items: createOrderItemPayload(1000000)
      }
    })).json();
    scope.trackOrder(ordIn5.id);
    const ordIn5Db = db.prepare('SELECT vat_rate, vat_amount, vat_policy_id, vat_effective_at, total_selling FROM orders WHERE id = ?').get(ordIn5.id);
    assert.equal(ordIn5Db.vat_rate, 5);
    assert.equal(ordIn5Db.vat_amount, 50000);
    assert.equal(ordIn5Db.total_selling, 1050000);
    assert.equal(ordIn5Db.vat_policy_id, pol.id);

    const ordIn10 = await (await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custId,
        vat_effective_at: '2027-01-01T00:00:00+07:00',
        items: createOrderItemPayload(1000000)
      }
    })).json();
    scope.trackOrder(ordIn10.id);
    const ordIn10Db = db.prepare('SELECT vat_rate, vat_amount, total_selling FROM orders WHERE id = ?').get(ordIn10.id);
    assert.equal(ordIn10Db.vat_rate, 10);
    assert.equal(ordIn10Db.vat_amount, 100000);
    assert.equal(ordIn10Db.total_selling, 1100000);

    // Explicit vat_rate override works
    const ordExplicit = await (await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custDefault.id,
        vat_rate: 0,
        items: createOrderItemPayload(1000000)
      }
    })).json();
    scope.trackOrder(ordExplicit.id);
    assert.equal(db.prepare('SELECT vat_rate, vat_amount FROM orders WHERE id = ?').get(ordExplicit.id).vat_rate, 0);

    // Invalid explicit vat_rate on POST returns 400 (never coerces to 0)
    for (const badVat of ['abc', -1, 101, 'NaN']) {
      const r = await request('/api/orders', {
        method: 'POST',
        headers: { Cookie: adminSession.cookie },
        body: { customer_id: custDefault.id, vat_rate: badVat, items: createOrderItemPayload(100000) }
      });
      assert.equal(r.status, 400, `POST /orders vat_rate=${String(badVat)} phải trả 400`);
    }

    // PUT /api/orders/:id preserves historical vat_rate when omitted, and rejects null/""/invalid
    const putPreserve = await request(`/api/orders/${ordIn5.id}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custId,
        notes: 'Updated notes only',
        items: createOrderItemPayload(2000000)
      }
    });
    assert.equal(putPreserve.status, 200);
    const putPreserveDb = db.prepare('SELECT vat_rate, vat_amount, total_selling FROM orders WHERE id = ?').get(ordIn5.id);
    assert.equal(putPreserveDb.vat_rate, 5, 'PUT bỏ qua vat_rate phải giữ nguyên vat_rate cũ (5%)');
    assert.equal(putPreserveDb.vat_amount, 100000);
    assert.equal(putPreserveDb.total_selling, 2100000);

    for (const badPutVat of [null, '', 'abc', -1, 101]) {
      const r = await request(`/api/orders/${ordIn5.id}`, {
        method: 'PUT',
        headers: { Cookie: adminSession.cookie },
        body: { customer_id: custId, vat_rate: badPutVat, items: createOrderItemPayload(2000000) }
      });
      assert.equal(r.status, 400, `PUT /orders vat_rate=${String(badPutVat)} phải trả 400`);
    }

    // Deactivating customer's assigned policy falls back to system default immediately
    const deactRes = await request(`/api/admin/vat-policies/${pol.id}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { is_active: false }
    });
    assert.equal(deactRes.status, 200);

    const custAfterDeact = (await (await request('/api/customers', { headers: { Cookie: adminSession.cookie } })).json()).find(c => c.id === custId);
    assert.equal(custAfterDeact.selected_vat_policy.is_active, false);
    assert.equal(custAfterDeact.resolved_vat.vat_rate, curDefault.vat_rate);
    assert.equal(custAfterDeact.resolved_vat.policy_source, 'DEFAULT');

    const ordAfterDeact = await (await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { customer_id: custId, items: createOrderItemPayload(1000000) }
    })).json();
    scope.trackOrder(ordAfterDeact.id);
    assert.equal(db.prepare('SELECT vat_rate FROM orders WHERE id = ?').get(ordAfterDeact.id).vat_rate, curDefault.vat_rate);
  });

  await t.test('3b. Portal & Partner Portal (customer policy resolution + anti-backdate/bypass security)', async () => {
    // Create explicit 0% & 10% policies via Admin API so test is independent of optional pre-existing DB rows
    const pol0 = (await (await request('/api/admin/vat-policies', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { code: `VP_ZERO_${crypto.randomBytes(2).toString('hex').toUpperCase()}`, name: 'Miễn VAT 0%', fallback_rate: 0 }
    })).json()).policy;
    const pol10 = (await (await request('/api/admin/vat-policies', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { code: `VP_TEN_${crypto.randomBytes(2).toString('hex').toUpperCase()}`, name: 'Chuẩn VAT 10%', fallback_rate: 10 }
    })).json()).policy;

    // Customer assigned pol10 (10%)
    const portalCust10 = createCustomerDirect(scope, { vat_policy_id: pol10.id, pin: '1234' });
    const portalSess10 = createPortalSessionDirect(scope, portalCust10.id);

    const pricingInput = {
      group: 'DIGITAL',
      productName: 'Tờ rơi A4 C150',
      quantity: 100,
      width: 210,
      height: 297,
      paper: 'C150',
      printSides: 2
    };

    // GET /api/portal/auth/me includes resolved_vat
    const meJson = await (await request('/api/portal/auth/me', { headers: { Cookie: portalSess10.cookie } })).json();
    assert.equal(meJson.customer.resolved_vat.vat_rate, 10);

    // POST /api/portal/quote ignores client-supplied effective_at & vat_policy_id (cannot bypass VAT to 0%)
    const pQuoteRes = await request('/api/portal/quote', {
      method: 'POST',
      headers: { Cookie: portalSess10.cookie },
      body: {
        ...pricingInput,
        vat_policy_id: pol0.id,
        effective_at: '2020-01-01T00:00:00+07:00'
      }
    });
    assert.equal(pQuoteRes.status, 200);
    const pQuote = await pQuoteRes.json();
    assert.equal(pQuote.vat_rate, 10);
    assert.equal(pQuote.vat_amount, Math.round(pQuote.subtotal * 10 / 100));
    assert.equal(pQuote.vat_policy.code, pol10.code);

    // POST /api/portal/orders ignores client-supplied vat_policy_id / effective_at / vat_rate
    const pOrdRes = await request('/api/portal/orders', {
      method: 'POST',
      headers: { Cookie: portalSess10.cookie },
      body: {
        pricing_input: pricingInput,
        vat_policy_id: pol0.id,
        effective_at: '2020-01-01T00:00:00+07:00',
        vat_rate: 0
      }
    });
    assert.equal(pOrdRes.status, 200);
    const pOrd = await pOrdRes.json();
    scope.trackOrder(pOrd.order_id);
    assert.equal(pOrd.vat_rate, 10);
    const pOrdDb = db.prepare('SELECT vat_rate, vat_amount, vat_policy_id, vat_effective_at FROM orders WHERE id = ?').get(pOrd.order_id);
    assert.equal(pOrdDb.vat_rate, 10);
    assert.equal(pOrdDb.vat_policy_id, pol10.id);
    assert.ok(pOrdDb.vat_effective_at);

    // Partner Portal: /quote ignores client effective_at/vat_policy_id, /orders resolves existing customer's VAT policy BEFORE calculating total
    const expectedPartnerDefault = vatPolicies.resolveDefaultVatRate().vat_rate;
    const partner = createPartnerDirect(scope);
    const ptQuoteRes = await request('/api/partner/quote', {
      method: 'POST',
      headers: { Cookie: partner.cookie },
      body: {
        ...pricingInput,
        vat_policy_id: pol0.id,
        effective_at: '2020-01-01T00:00:00+07:00'
      }
    });
    assert.equal(ptQuoteRes.status, 200);
    const ptQuote = await ptQuoteRes.json();
    assert.equal(ptQuote.vat_rate, expectedPartnerDefault, 'Partner quote phải dùng chính sách mặc định hiện tại, bỏ qua param giả mạo');
    assert.equal(ptQuote.vat_amount, Math.round(ptQuote.subtotal * expectedPartnerDefault / 100));

    // Partner order for existing customer with pol0 (0%) vs pol10 (10%)
    const ptCust0 = createCustomerDirect(scope, { vat_policy_id: pol0.id });
    const ptOrd0Res = await request('/api/partner/orders', {
      method: 'POST',
      headers: { Cookie: partner.cookie },
      body: {
        client_name: ptCust0.name,
        client_phone: ptCust0.phone,
        pricing_input: pricingInput,
        vat_policy_id: pol10.id,
        effective_at: '2020-01-01T00:00:00+07:00'
      }
    });
    assert.equal(ptOrd0Res.status, 201);
    const ptOrd0 = await ptOrd0Res.json();
    scope.trackOrder(ptOrd0.order_id);
    assert.equal(ptOrd0.vat_rate, 0, 'Partner order phải áp dụng VAT_0 của khách đã tồn tại trước khi tính tổng');
    assert.equal(ptOrd0.vat_amount, 0);

    const ptOrd10Res = await request('/api/partner/orders', {
      method: 'POST',
      headers: { Cookie: partner.cookie },
      body: {
        client_name: portalCust10.name,
        client_phone: portalCust10.phone,
        pricing_input: pricingInput
      }
    });
    assert.equal(ptOrd10Res.status, 201);
    const ptOrd10 = await ptOrd10Res.json();
    scope.trackOrder(ptOrd10.order_id);
    assert.equal(ptOrd10.vat_rate, 10, 'Partner order phải áp dụng VAT_10 của khách đã tồn tại');
    assert.equal(ptOrd10.vat_amount, Math.round(ptQuote.subtotal * 10 / 100));
    assert.equal(ptOrd10.grand_total, ptQuote.subtotal + ptOrd10.vat_amount);

    // Gate 2 Regression: spaced phone matching ('0988 293 853' vs '0988293853') without creating duplicate customer + /custom-requests
    const spacedPhone = `0988 ${Math.floor(100 + Math.random() * 899)} ${Math.floor(100 + Math.random() * 899)}`;
    const compactPhone = spacedPhone.replace(/\s+/g, '');
    const spacedCust = createCustomerDirect(scope, { phone: spacedPhone, vat_policy_id: pol10.id });
    const countBeforeSpaced = db.prepare("SELECT COUNT(*) AS c FROM customers WHERE REPLACE(phone, ' ', '') = ?").get(compactPhone).c;
    assert.equal(countBeforeSpaced, 1);

    const ptSpacedOrdRes = await request('/api/partner/orders', {
      method: 'POST',
      headers: { Cookie: partner.cookie },
      body: {
        client_name: 'Khách Spaced Phone',
        client_phone: compactPhone,
        pricing_input: pricingInput
      }
    });
    assert.equal(ptSpacedOrdRes.status, 201);
    const ptSpacedOrd = await ptSpacedOrdRes.json();
    scope.trackOrder(ptSpacedOrd.order_id);
    assert.equal(ptSpacedOrd.vat_rate, 10, 'Spaced phone lookup phải khớp khách cũ dùng VAT 10%');
    assert.equal(db.prepare('SELECT customer_id FROM orders WHERE id = ?').get(ptSpacedOrd.order_id).customer_id, spacedCust.id);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM customers WHERE REPLACE(phone, ' ', '') = ?").get(compactPhone).c, 1, 'Không được tạo trùng khách hàng');

    const ptCustomRes = await request('/api/partner/custom-requests', {
      method: 'POST',
      headers: { Cookie: partner.cookie },
      body: {
        title: 'In hộp cứng ép kim',
        description: 'Cần in 500 hộp giấy mỹ thuật ép kim logo nổi',
        quantity: 500,
        unit: 'hộp',
        deadline: '2027-03-15',
        client_name: 'Khách Custom Req',
        client_phone: compactPhone
      }
    });
    assert.equal(ptCustomRes.status, 201);
    const ptCustom = await ptCustomRes.json();
    scope.trackOrder(ptCustom.request_id);
    const ptCustomDb = db.prepare('SELECT customer_id, delivery_deadline, vat_rate, vat_policy_id FROM orders WHERE id = ?').get(ptCustom.request_id);
    assert.equal(ptCustomDb.customer_id, spacedCust.id);
    assert.equal(ptCustomDb.delivery_deadline, '2027-03-15');
    assert.equal(ptCustomDb.vat_rate, 10);
    assert.equal(ptCustomDb.vat_policy_id, pol10.id);
  });

  await t.test('3c. CSKH, AI Assistant (computeAutoPrice + analyzeConversationWithGemini) & Reorder', async () => {
    const pol0 = (await (await request('/api/admin/vat-policies', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { code: `VP_C0_${crypto.randomBytes(2).toString('hex').toUpperCase()}`, name: 'Miễn VAT 0%', fallback_rate: 0 }
    })).json()).policy;
    const pol10 = (await (await request('/api/admin/vat-policies', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { code: `VP_C10_${crypto.randomBytes(2).toString('hex').toUpperCase()}`, name: 'Chuẩn VAT 10%', fallback_rate: 10 }
    })).json()).policy;

    const cust10 = createCustomerDirect(scope, { vat_policy_id: pol10.id });
    const cust0 = createCustomerDirect(scope, { vat_policy_id: pol0.id });

    // CSKH conversation linked to cust10
    const convId = scope.trackConversation(uid('conv_vp'));
    db.prepare(`
      INSERT INTO chat_conversations (id, channel_id, platform, sender_id, sender_name, sender_phone, customer_id, status)
      VALUES (?, 'channel_fb_main', 'FACEBOOK', ?, 'Khách CSKH VAT', ?, ?, 'OPEN')
    `).run(convId, `sim_${uid('psid')}`, cust10.phone, cust10.id);

    // 1. Omitted vat_rate resolves from customer's VAT policy (10%)
    const qOmittedRes = await request(`/api/cskh/conversations/${convId}/ai-quote-vietqr`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        items: [{ item_name: 'Namecard C300', quantity: 5, unit: 'hộp', unit_price: 50000 }],
        deposit_percent: 50,
        send_to_customer: false
      }
    });
    assert.equal(qOmittedRes.status, 200);
    const qOmitted = await qOmittedRes.json();
    scope.trackOrder(qOmitted.order_id);
    assert.equal(qOmitted.vat_rate, 10);
    assert.equal(qOmitted.vat_amount, 25000);
    assert.equal(qOmitted.grand_total, 275000);

    // 2. Explicit 5% and 0% accepted
    const q5Res = await request(`/api/cskh/conversations/${convId}/ai-quote-vietqr`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        items: [{ item_name: 'Namecard C300', quantity: 5, unit: 'hộp', unit_price: 50000 }],
        vat_rate: 5,
        deposit_percent: 100,
        send_to_customer: false
      }
    });
    assert.equal(q5Res.status, 200);
    const q5 = await q5Res.json();
    scope.trackOrder(q5.order_id);
    assert.equal(q5.vat_rate, 5);
    assert.equal(q5.vat_amount, 12500);

    const q0Res = await request(`/api/cskh/conversations/${convId}/ai-quote-vietqr`, {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        items: [{ item_name: 'Namecard C300', quantity: 5, unit: 'hộp', unit_price: 50000 }],
        vat_rate: 0,
        send_to_customer: false
      }
    });
    assert.equal(q0Res.status, 200);
    const q0 = await q0Res.json();
    scope.trackOrder(q0.order_id);
    assert.equal(q0.vat_rate, 0);
    assert.equal(q0.vat_amount, 0);

    // 3. Invalid rates rejected with 400
    for (const badCskhRate of [-5, 150, 'bad']) {
      const rBad = await request(`/api/cskh/conversations/${convId}/ai-quote-vietqr`, {
        method: 'POST',
        headers: { Cookie: adminSession.cookie },
        body: {
          items: [{ item_name: 'Namecard C300', quantity: 5, unit: 'hộp', unit_price: 50000 }],
          vat_rate: badCskhRate,
          send_to_customer: false
        }
      });
      assert.equal(rBad.status, 400, `CSKH vat_rate=${String(badCskhRate)} phải trả 400`);
    }

    // AI Assistant: analyzeConversationWithGemini + computeAutoPrice with mocked Gemini client
    try {
      aiAssistant.setGeminiClientFactory(() => ({
        interactions: {
          create: async () => ({
            output_text: JSON.stringify({
              detected: true,
              product_name: 'Tờ rơi A4',
              width_mm: 210,
              height_mm: 297,
              quantity: 200,
              unit: 'tờ',
              paper_code: 'C150',
              sides: 2,
              lamination: 'NONE',
              die_cut: false,
              is_rush: false,
              specs: 'Giấy C150, in 2 mặt',
              missing_info: [],
              reply_draft: 'Dạ chào anh/chị, shop gửi báo giá ạ:'
            })
          })
        }
      }));

      const msgs = [{ sender_type: 'CUSTOMER', message_text: 'Báo giá in 200 tờ rơi A4 C150 2 mặt' }];
      const aiRes10 = await aiAssistant.analyzeConversationWithGemini(msgs, () => ({}), { customerId: cust10.id });
      assert.equal(aiRes10.source, 'GEMINI');
      assert.equal(aiRes10.data.vat_rate, 10);
      assert.equal(aiRes10.data.vat_policy_id, pol10.id);
      assert.ok(aiRes10.data.vat_policy_name);
      assert.equal(aiRes10.data.estimated_vat, Math.round((aiRes10.data.estimated_total * 10) / 100));
      assert.ok(aiRes10.data.reply_draft.includes('Thuế VAT (10%)'), 'reply_draft phải render động VAT 10%');

      const aiRes0 = await aiAssistant.analyzeConversationWithGemini(msgs, () => ({}), { customerId: cust0.id });
      assert.equal(aiRes0.data.vat_rate, 0);
      assert.equal(aiRes0.data.vat_policy_id, pol0.id);
      assert.equal(aiRes0.data.estimated_vat, 0);
      assert.ok(aiRes0.data.reply_draft.includes('0%'), 'reply_draft phải hiển thị 0% khi chính sách 0%');
      assert.equal(aiRes0.data.reply_draft.includes('VAT (8%)'), false);
    } finally {
      aiAssistant.resetGeminiClientFactory();
    }

    // Reorder: pre-VAT taxable subtotal excluding shipping + preserve 0% on non-VAT orders
    const custReorder = createCustomerDirect(scope, { vat_policy_id: 'vp_default' });
    const srcVatOrd = await (await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custReorder.id,
        discount_amount: 100000,
        shipping_fee: 50000,
        shipping_payer: 'CUSTOMER',
        items: createOrderItemPayload(1100000, 500000, 1) // pre-VAT subtotal = 1,100,000 - 100,000 = 1,000,000
      }
    })).json();
    scope.trackOrder(srcVatOrd.id);
    // Switch customer's policy to VAT_10 (10%) before quick-reorder
    await request(`/api/customers/${custReorder.id}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: { vat_policy_id: 'vp_standard_10' }
    });
    const reVatRes = await request('/api/reorder/quick-reorder', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { order_id: srcVatOrd.id }
    });
    assert.equal(reVatRes.status, 200);
    const reVat = await reVatRes.json();
    scope.trackOrder(reVat.order_id);
    assert.equal(reVat.vat_rate, 10);
    assert.equal(reVat.vat_amount, 100000, 'VAT tính trên pre-VAT subtotal (1,000,000), KHÔNG tính trên phí ship (50,000)');
    assert.equal(reVat.total_selling, 1150000, 'Tổng đơn = 1,000,000 + 100,000 VAT + 50,000 ship');

    // Non-VAT order preserves 0%
    const srcNoVatOrd = await (await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custReorder.id,
        vat_rate: 0,
        shipping_fee: 30000,
        shipping_payer: 'CUSTOMER',
        items: createOrderItemPayload(500000, 250000, 1)
      }
    })).json();
    scope.trackOrder(srcNoVatOrd.id);
    const reNoVat = reorder.createQuickReorderFromOrder(srcNoVatOrd.id, 'TestRunner');
    scope.trackOrder(reNoVat.order_id);
    assert.equal(reNoVat.vat_rate, 0);
    assert.equal(reNoVat.vat_amount, 0);
    assert.equal(reNoVat.total_selling, 530000);
  });

  await t.test('3d. Gate 2 Regression: same-millisecond orders.code uniqueness under frozen Date.now()', async () => {
    const burstCust = createCustomerDirect(scope, { vat_policy_id: 'vp_default', pin: '1234' });
    const burstPortalSess = createPortalSessionDirect(scope, burstCust.id);
    const burstPartner = createPartnerDirect(scope);
    const burstConvId = scope.trackConversation(uid('conv_burst'));
    db.prepare(`
      INSERT INTO chat_conversations (id, channel_id, platform, sender_id, sender_name, sender_phone, customer_id, status)
      VALUES (?, 'channel_fb_main', 'FACEBOOK', ?, 'Burst CSKH', ?, ?, 'OPEN')
    `).run(burstConvId, `sim_${uid('psid_b')}`, burstCust.phone, burstCust.id);

    // Source order for reorder burst
    const srcOrd = await (await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { customer_id: burstCust.id, items: createOrderItemPayload(100000) }
    })).json();
    scope.trackOrder(srcOrd.id);

    const pricingInput = {
      group: 'DIGITAL',
      productName: 'Tờ rơi A4 C150',
      quantity: 100,
      width: 210,
      height: 297,
      paper: 'C150',
      printSides: 2
    };

    const generatedCodes = [];
    const origDateNow = Date.now;
    const frozenMs = origDateNow();
    Date.now = () => frozenMs;
    try {
      // 10x POST /api/orders
      for (let i = 0; i < 10; i++) {
        const r = await request('/api/orders', {
          method: 'POST',
          headers: { Cookie: adminSession.cookie },
          body: { customer_id: burstCust.id, items: createOrderItemPayload(100000) }
        });
        assert.equal(r.status, 200, `POST /api/orders burst #${i}`);
        const d = await r.json();
        scope.trackOrder(d.id);
        generatedCodes.push(d.code);
      }

      // 6x CSKH createQuoteAndVietQrForConversation
      const convRow = db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(burstConvId);
      for (let i = 0; i < 6; i++) {
        const q = cskhRouter.createQuoteAndVietQrForConversation(convRow, {
          items: [{ item_name: 'Sticker', quantity: 100, unit: 'con', unit_price: 2000 }],
          deposit_percent: 50
        }, 'BurstRunner');
        scope.trackOrder(q.order_id);
        generatedCodes.push(q.order_code);
      }

      // 5x POST /api/partner/orders
      for (let i = 0; i < 5; i++) {
        const r = await request('/api/partner/orders', {
          method: 'POST',
          headers: { Cookie: burstPartner.cookie },
          body: {
            client_name: burstCust.name,
            client_phone: burstCust.phone,
            pricing_input: pricingInput
          }
        });
        assert.equal(r.status, 201, `POST /api/partner/orders burst #${i}`);
        const d = await r.json();
        scope.trackOrder(d.order_id);
        generatedCodes.push(d.order_code);
      }

      // 5x POST /api/portal/orders
      for (let i = 0; i < 5; i++) {
        const r = await request('/api/portal/orders', {
          method: 'POST',
          headers: { Cookie: burstPortalSess.cookie },
          body: { pricing_input: pricingInput }
        });
        assert.equal(r.status, 200, `POST /api/portal/orders burst #${i}`);
        const d = await r.json();
        scope.trackOrder(d.order_id);
        generatedCodes.push(d.code);
      }

      // 5x reorder.createQuickReorderFromOrder
      for (let i = 0; i < 5; i++) {
        const re = reorder.createQuickReorderFromOrder(srcOrd.id, 'BurstRunner');
        scope.trackOrder(re.order_id);
        generatedCodes.push(re.order_code);
      }
    } finally {
      Date.now = origDateNow;
    }

    assert.equal(generatedCodes.length, 31);
    assert.equal(new Set(generatedCodes).size, 31, 'Toàn bộ 31 mã đơn hàng sinh cùng 1 millisecond phải duy nhất');
  });

  // --------------------------------------------------------------------------
  // 4. FRONTEND INTEGRITY & NODE:VM BEHAVIORAL TESTS
  // --------------------------------------------------------------------------
  await t.test('4. Live SSI HTML integrity, 12-col CRM table, preserved DOM IDs & node:vm UI flows', async () => {
    const indexRes = await request('/');
    assert.equal(indexRes.status, 200);
    const liveHtml = await indexRes.text();

    // 4a. Duplicate ID check on live SSI HTML
    const idMatches = [...liveHtml.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]);
    const seen = new Map();
    const dups = [];
    for (const id of idMatches) {
      const cnt = (seen.get(id) || 0) + 1;
      seen.set(id, cnt);
      if (cnt === 2) dups.push(id);
    }
    assert.deepEqual(dups, [], `Live SSI HTML không được có duplicate IDs: ${dups.join(', ')}`);

    // 4b. #customers-main-table exact 12 <th> columns
    const custTableMatch = liveHtml.match(/<table[^>]*id="customers-main-table"[\s\S]*?<\/table>/);
    assert.ok(custTableMatch, 'Phải có #customers-main-table');
    assert.equal((custTableMatch[0].match(/<th\b/g) || []).length, 12, '#customers-main-table phải giữ đúng 12 cột <th>');

    // 4c. Preserved Referrer Picker, new VAT policy & portal/partner DOM IDs
    // + Follow-up 2027-01-01T08:32:29Z: #form-order-vat-policy & #form-order-vat-effective-at must NOT be in #modal-order
    const modalOrderMatch = liveHtml.match(/<div[^>]*id="modal-order"[\s\S]*?(?=<div class="modal-overlay"|$)/);
    assert.ok(modalOrderMatch, 'Phải có #modal-order trong live SSI HTML');
    assert.equal(modalOrderMatch[0].includes('id="form-order-vat-policy"'), false, '#modal-order không được hiển thị #form-order-vat-policy');
    assert.equal(modalOrderMatch[0].includes('id="form-order-vat-effective-at"'), false, '#modal-order không được hiển thị #form-order-vat-effective-at');

    const requiredIds = [
      'form-order-referrer-name', 'form-order-referrer-phone',
      'form-order-commission-pct', 'form-order-commission-amount', 'order-calc-commission-row',
      'admin-sub-vat-policies', 'admin-vat-policies-list',
      'vat-preview-policy-id', 'vat-preview-customer-id', 'vat-preview-effective-at', 'vat-preview-result',
      'modal-vat-policy', 'vp-id', 'vp-code', 'vp-name', 'vp-fallback-rate', 'vp-is-default', 'vp-is-active',
      'modal-vat-rule', 'vpr-policy-id', 'vpr-id', 'vpr-vat-rate', 'vpr-effective-from', 'vpr-effective-to', 'vpr-priority',
      'cust-vat-policy-id', 'cust-vat-policy-hint',
      'form-order-vat-rate', 'form-order-vat-hint',
      'res-vat-total', 'cskh-qr-vat-chk', 'cskh-qr-vat-label'
    ];
    for (const id of requiredIds) {
      assert.ok(liveHtml.includes(`id="${id}"`), `Live SSI HTML thiếu DOM ID #${id}`);
    }

    const portalHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'portal.html'), 'utf8');
    assert.ok(portalHtml.includes('id="wp-vat-label"'), 'portal.html phải có #wp-vat-label');
    assert.ok(portalHtml.includes('id="wp-vat-amt"'), 'portal.html phải có #wp-vat-amt');

    const partnerHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'partner.html'), 'utf8');
    assert.ok(partnerHtml.includes('id="r-vat-rate"'), 'partner.html phải có #r-vat-rate');

    // 4d. node:vm harness loading app.js, orders.js, customers.js, calculator.js, cskh.js, admin.js
    const els = new Map();
    const makeEl = (id, tag = 'div') => {
      if (!els.has(id)) {
        const el = {
          id,
          tagName: tag.toUpperCase(),
          value: '',
          checked: false,
          disabled: false,
          textContent: '',
          innerHTML: '',
          style: {},
          dataset: {},
          options: [],
          children: [],
          _attrs: {},
          setAttribute(k, v) { el._attrs[k] = String(v); if (k === 'class') el.className = String(v); },
          getAttribute(k) { return el._attrs[k] ?? null; },
          removeAttribute(k) { delete el._attrs[k]; },
          classList: {
            _s: new Set(),
            add(...a) { a.forEach(x => this._s.add(x)); },
            remove(...a) { a.forEach(x => this._s.delete(x)); },
            contains(x) { return this._s.has(x); }
          },
          appendChild(child) {
            child.parentNode = el;
            el.children.push(child);
            if (el.tagName === 'SELECT' && child.tagName === 'OPTION') el.options.push(child);
            return child;
          },
          removeChild(child) {
            el.children = el.children.filter(c => c !== child);
            el.options = el.options.filter(c => c !== child);
          },
          querySelector(sel) {
            if (sel === '.btn-primary') return makeEl(`${id}__btn_primary`, 'button');
            return null;
          },
          querySelectorAll() { return []; },
          addEventListener() {},
          reset() {}
        };
        if (tag.toUpperCase() === 'SELECT') {
          let _inner = '';
          Object.defineProperty(el, 'innerHTML', {
            get() { return _inner; },
            set(html) {
              _inner = String(html || '');
              el.options = [];
              for (const m of _inner.matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)) {
                const attrs = m[1] || '';
                const valMatch = /value\s*=\s*["']([^"']*)["']/i.exec(attrs);
                const opt = {
                  tagName: 'OPTION',
                  value: valMatch ? valMatch[1] : m[2].trim(),
                  textContent: m[2].replace(/<[^>]+>/g, ''),
                  dataset: {},
                  parentNode: el
                };
                el.options.push(opt);
              }
            }
          });
        }
        els.set(id, el);
      }
      return els.get(id);
    };

    // Pre-seed select elements that use <option>
    const vatRateSel = makeEl('form-order-vat-rate', 'select');
    vatRateSel.innerHTML = '<option value="0">0%</option><option value="5">5%</option><option value="8">8%</option><option value="10">10%</option>';
    vatRateSel.value = '8';
    makeEl('form-order-customer', 'select');
    makeEl('form-order-contact', 'select');
    makeEl('cust-vat-policy-id', 'select');
    makeEl('vat-preview-policy-id', 'select');
    makeEl('vat-preview-customer-id', 'select');
    makeEl('calc-customer-select', 'select');
    makeEl('calc-pricing-supplier', 'select');
    makeEl('calc-preset', 'select').value = 'flyer_a4';

    let itemRows = [];
    const itemsContainer = makeEl('order-items-container');
    Object.defineProperty(itemsContainer, 'innerHTML', {
      get() { return ''; },
      set(v) { if (v === '') itemRows = []; }
    });
    const pushItemRow = (it) => {
      const qty = String(it.quantity ?? 1);
      const cost = String(it.unit_cost ?? 0);
      const price = String(it.unit_price ?? 0);
      itemRows.push({
        querySelector(sel) {
          if (sel === '.item-qty') return { value: qty };
          if (sel === '.item-cost') return { value: cost };
          if (sel === '.item-price') return { value: price };
          if (sel === '.item-name') return { value: it.item_name || 'In ấn' };
          if (sel === '.item-unit') return { value: it.unit || 'cái' };
          if (sel === '.item-specs') return { value: it.specs || '' };
          if (sel === '.item-delivery-time') return { value: '' };
          if (sel === '.item-imposition') return { value: '' };
          if (sel === '.item-supplier') return { value: '' };
          if (sel === '.item-file') return { value: '' };
          return { value: '' };
        }
      });
    };

    const fetchLog = [];
    let nextMockFetch = null;
    const mockOrdersById = {
      ord_hist_5: {
        id: 'ord_hist_5',
        code: 'DH_HIST_5',
        type: 'ORDER',
        customer_id: 'c_10',
        status: 'ORDER_CONFIRMED',
        vat_rate: 5,
        vat_policy_id: null,
        vat_effective_at: '2026-06-01T10:00:00.000+07:00',
        discount_amount: 0,
        shipping_fee: 0,
        shipping_payer: 'CUSTOMER',
        items: [{ item_name: 'Poster', quantity: 1, unit: 'tờ', unit_cost: 500, unit_price: 1005 }]
      },
      ord_src_8: {
        id: 'ord_src_8',
        code: 'DH_SRC_8',
        type: 'ORDER',
        customer_id: 'c_10',
        status: 'ORDER_CONFIRMED',
        vat_rate: 8,
        discount_amount: 0,
        shipping_fee: 0,
        shipping_payer: 'CUSTOMER',
        items: [{ item_name: 'Tờ rơi', quantity: 1, unit: 'tờ', unit_cost: 500, unit_price: 1000 }]
      }
    };

    const vatPoliciesSample = [
      {
        id: 'vp_def',
        code: 'VAT_DEFAULT',
        name: 'Mặc định 8%',
        fallback_rate: 8,
        is_default: true,
        is_active: true,
        rules: [
          {
            id: 'r_a',
            name: 'Rule 8%',
            vat_rate: 8,
            effective_from: '2027-01-01T00:00:00+07:00',
            effective_to: '2027-02-01T00:00:00+07:00',
            priority: 0,
            is_active: true
          },
          {
            id: 'r_b',
            name: 'Rule 10%',
            vat_rate: 10,
            effective_from: '2027-02-01T00:00:00+07:00',
            effective_to: null,
            priority: 0,
            is_active: true
          }
        ]
      },
      {
        id: 'vp_10',
        code: 'VAT_10',
        name: 'Chuẩn 10%',
        fallback_rate: 10,
        is_default: false,
        is_active: true,
        rules: []
      },
      {
        id: 'vp_0',
        code: 'VAT_0',
        name: 'Miễn VAT 0%',
        fallback_rate: 0,
        is_default: false,
        is_active: true,
        rules: []
      }
    ];

    const storageMap = new Map();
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
      URLSearchParams,
      encodeURIComponent,
      decodeURIComponent,
      isFinite,
      isNaN,
      parseFloat,
      parseInt,
      localStorage: {
        getItem: (k) => storageMap.get(k) ?? null,
        setItem: (k, v) => storageMap.set(k, String(v))
      },
      setTimeout: (fn, ms) => { if (typeof fn === 'function') queueMicrotask(fn); return 0; },
      clearTimeout: () => {},
      alert: () => {},
      confirm: () => true,
      fetch: async (url, opts = {}) => {
        fetchLog.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
        if (typeof nextMockFetch === 'function') {
          const custom = await nextMockFetch(url, opts);
          if (custom) return custom;
        }
        if (url === '/api/vat-policies/options') {
          return { ok: true, json: async () => ({ default_policy_id: 'vp_def', resolved_default: { vat_rate: 8, policy_id: 'vp_def', policy_name: 'Mặc định 8%' }, policies: vatPoliciesSample }) };
        }
        if (url.startsWith('/api/orders/')) {
          const id = url.split('/').pop();
          return { ok: true, json: async () => mockOrdersById[id] || {} };
        }
        if (url === '/api/pricing/calculate') {
          return {
            ok: true,
            json: async () => ({
              group: 'DIGITAL',
              groupLabel: 'In Nhanh KTS',
              baseUnit: 'tờ',
              suggestedSellingPrice: 1000000,
              unitPrice: 10000,
              totalCost: 600000,
              unitCost: 6000,
              grossProfit: 400000,
              actualMargin: 40,
              lines: [],
              metrics: [],
              impositionNote: ''
            })
          };
        }
        if (url === '/api/admin/vat-policies') {
          return { ok: true, json: async () => ({ policies: vatPoliciesSample, default_policy_id: 'vp_def' }) };
        }
        if (url.includes('/api/cskh/conversations/') && url.endsWith('/messages')) {
          return { ok: true, json: async () => ([]) };
        }
        if (url.startsWith('/api/cskh/conversations?')) {
          return { ok: true, json: async () => (sandbox.window.App?.stateCSKH?.conversations || []) };
        }
        return { ok: true, json: async () => ({ success: true, id: 'mock_id', code: 'DH_MOCK' }) };
      },
      window: { innerWidth: 1200, print: () => {}, alert: () => {}, confirm: () => true },
      document: {
        readyState: 'loading',
        activeElement: null,
        body: makeEl('__body', 'body'),
        head: makeEl('__head', 'head'),
        addEventListener() {},
        getElementById: (id) => makeEl(id),
        createElement: (tag) => makeEl(`__dyn_${Math.random().toString(36).slice(2)}`, tag),
        querySelector: () => null,
        querySelectorAll: (sel) => {
          if (sel === '.order-item-row') return itemRows;
          return [];
        }
      }
    };
    sandbox.window.document = sandbox.document;
    sandbox.window.localStorage = sandbox.localStorage;
    sandbox.window.fetch = sandbox.fetch;

    const loadScript = (relPath) => {
      const code = fs.readFileSync(path.join(__dirname, '..', relPath), 'utf8');
      vm.runInNewContext(code, sandbox, { filename: relPath });
    };

    loadScript('public/js/app.js');
    vm.runInNewContext('window.App = App;', sandbox);
    loadScript('public/js/orders.js');
    loadScript('public/js/customers.js');
    loadScript('public/js/calculator.js');
    loadScript('public/js/cskh.js');
    loadScript('public/js/admin.js');

    const App = sandbox.window.App;
    const Admin = sandbox.window.Admin;
    sandbox.Admin = Admin;

    // Seed App state
    App.state.vatPolicies = vatPoliciesSample;
    App.state.defaultVatPolicyId = 'vp_def';
    App.state.customers = [
      { id: 'c_10', name: 'Khách 10%', code: 'KH10', vat_policy_id: 'vp_10', contacts: [] },
      { id: 'c_0', name: 'Khách 0%', code: 'KH0', vat_policy_id: 'vp_0', contacts: [] },
      { id: 'c_def', name: 'Khách Mặc Định', code: 'KHDEF', vat_policy_id: null, contacts: [] }
    ];
    App.state.pricingGroup = 'DIGITAL';
    // Stub non-VAT UI methods on App used during modal lifecycle
    App.initOrderReferrerPicker = () => {};
    App.loadReferrers = async () => {};
    App.loadOrders = async () => {};
    App.loadCustomers = async () => {};
    App.loadSettings = async () => {};
    App.loadDashboard = async () => {};
    App.populateCustomerSelect = () => {};
    App.addOrderItemRow = (it = {}) => { pushItemRow(it); App.calculateOrderTotals(); };
    App.renderImpositionSvg = () => {};
    App.renderTierCompare = () => {};
    App.renderSupplierCompare = () => {};
    App.populatePricingSupplierSelect = () => {};
    App.collectPricingInput = () => ({ group: 'DIGITAL', quantity: 100, paper: 'C150' });
    App.closeModals = () => {};
    App.showToast = () => {};

    // 1. App.resolveVatLocal boundary & TZ parity + setOrderVatRateSelect
    assert.equal(App.resolveVatLocal({ policyId: 'vp_def', effectiveAt: '2026-12-31T23:59:59.999+07:00' }).vat_rate, 8);
    assert.equal(App.resolveVatLocal({ policyId: 'vp_def', effectiveAt: '2027-01-31T23:59:59.999+07:00' }).vat_rate, 8);
    assert.equal(App.resolveVatLocal({ policyId: 'vp_def', effectiveAt: '2027-02-01T00:00:00+07:00' }).vat_rate, 10);
    assert.equal(App.resolveVatLocal({ policyId: 'vp_def', effectiveAt: '2027-01-31T17:00:00Z' }).vat_rate, 10);
    assert.equal(App.resolveVatLocal({ policyId: 'vp_def', effectiveAt: '2027-02-01 00:00' }).vat_rate, 10);

    App.setOrderVatRateSelect(7.5);
    assert.equal(vatRateSel.value, '7.5');
    App.setOrderVatRateSelect(10);
    assert.equal(vatRateSel.value, '10');

    // 2. orders.js: openNewOrderModal, onCustomerSelected, behind-the-scenes App.state.orderVatPolicyId/EffectiveAt, _orderVatManual, Math.round parity, editOrder, copyOrder, saveOrder
    App.openNewOrderModal({ customer_id: 'c_10' });
    makeEl('form-order-customer').value = 'c_10';
    App.onCustomerSelected('c_10');
    assert.equal(vatRateSel.value, '10');
    assert.equal(App.state.orderVatPolicyId, 'vp_10');
    assert.ok(String(App.state.orderVatEffectiveAt).endsWith('+07:00'));

    // Switching to c_0 while !_orderVatManual updates VAT to 0 & App.state.orderVatPolicyId to vp_0
    makeEl('form-order-customer').value = 'c_0';
    App.onCustomerSelected('c_0');
    assert.equal(vatRateSel.value, '0');
    assert.equal(App.state.orderVatPolicyId, 'vp_0');

    // Manual override sets _orderVatManual = true and prevents onCustomerSelected from overwriting
    vatRateSel.value = '5';
    App.onOrderVatRateManualChange();
    assert.equal(App._orderVatManual, true);
    makeEl('form-order-customer').value = 'c_10';
    App.onCustomerSelected('c_10');
    assert.equal(vatRateSel.value, '5', '_orderVatManual=true phải bảo vệ lựa chọn thủ công khi đổi KH');

    // Math.round parity: subtotal 1005 * 8% = 80.4 -> 80
    itemRows = [];
    pushItemRow({ quantity: 1, unit_cost: 500, unit_price: 1005 });
    vatRateSel.value = '8';
    App.calculateOrderTotals();
    assert.equal(makeEl('order-calc-vat').textContent, '80 đ');
    assert.equal(makeEl('order-calc-grand-total').textContent, '1.085 đ');

    // editOrder sets _orderVatManual = true before onCustomerSelected and preserves historical 5% & historical orderVatPolicyId/EffectiveAt
    await App.editOrder('ord_hist_5');
    assert.equal(App._orderVatManual, true);
    assert.equal(vatRateSel.value, '5', 'editOrder phải giữ nguyên VAT lịch sử 5% của đơn');
    assert.equal(App.state.orderVatPolicyId, null);
    assert.equal(App.state.orderVatEffectiveAt, '2026-06-01T10:00:00.000+07:00');

    // saveOrder on EDIT sends vat_rate, vat_policy_id, vat_effective_at from App.state (+07:00 ISO)
    fetchLog.length = 0;
    await App.saveOrder();
    const putCall = fetchLog.find(c => c.method === 'PUT' && c.url === '/api/orders/ord_hist_5');
    assert.ok(putCall, 'saveOrder EDIT phải gọi PUT /api/orders/:id');
    assert.equal(putCall.body.vat_rate, 5);
    assert.equal(putCall.body.vat_policy_id, null);
    assert.equal(putCall.body.vat_effective_at, '2026-06-01T10:00:00.000+07:00');

    // copyOrder resolves customer's current VAT policy (10%) & sets diff hint AFTER addOrderItemRow() calls
    await App.copyOrder('ord_src_8');
    assert.equal(App.state.orderModalMode, 'CREATE');
    assert.equal(vatRateSel.value, '10', 'copyOrder phải lấy % VAT hiện tại của KH (10%) thay vì 8% của đơn gốc');
    assert.equal(App.state.orderVatPolicyId, 'vp_10');
    assert.ok(makeEl('form-order-vat-hint').innerHTML.includes('Đơn gốc DH_SRC_8 dùng VAT 8%'), 'Hint copyOrder phải giữ nguyên sau addOrderItemRow()');
    // Adding an extra item row afterwards preserves _copyVatHintPrefix
    App.addOrderItemRow({ item_name: 'Extra', quantity: 2, unit_cost: 100, unit_price: 200 });
    App.applyResolvedOrderVat({ effectiveAt: App.state.orderVatEffectiveAt });
    assert.ok(makeEl('form-order-vat-hint').innerHTML.includes('Đơn gốc DH_SRC_8 dùng VAT 8%'));

    fetchLog.length = 0;
    await App.saveOrder();
    const postCall = fetchLog.find(c => c.method === 'POST' && c.url === '/api/orders');
    assert.ok(postCall);
    assert.equal(postCall.body.vat_rate, 10);
    assert.equal(postCall.body.vat_policy_id, 'vp_10');
    assert.ok(String(postCall.body.vat_effective_at).endsWith('+07:00'));

    // 3. calculator.js dynamic VAT total rendering
    makeEl('calc-customer-select').value = 'c_10';
    await App.triggerPricingCalculation();
    assert.ok(makeEl('res-vat-total').textContent.includes('Gồm VAT 10%'));
    makeEl('calc-customer-select').value = 'c_0';
    await App.triggerPricingCalculation();
    assert.ok(makeEl('res-vat-total').textContent.includes('VAT 0% (Không tính VAT)'));

    // 4. cskh.js conversation switch refresh + applyAIResultToUI + sendAIQuoteWithVietQR
    App.stateCSKH.conversations = [
      { id: 'cv_10', platform: 'FACEBOOK', sender_name: 'Khách 10', customer_id: 'c_10' },
      { id: 'cv_0', platform: 'ZALO', sender_name: 'Khách 0', customer_id: 'c_0' },
      { id: 'cv_def', platform: 'FACEBOOK', sender_name: 'Khách Mặc Định', customer_id: '' }
    ];
    App.renderCSKHConversations = () => {};
    App.loadCSKHConversations = async () => {};
    App.updateCSKHAIPauseButton = () => {};
    App.renderCSKHCustomerProfile = () => {};
    App.renderCSKHQuoteRequestsPanel = () => {};
    App.renderActiveCSKHQuotePanel = () => {};
    App.renderCSKHMessages = () => {};

    await App.selectCSKHConversation('cv_10');
    assert.equal(makeEl('cskh-qr-vat-label').textContent, 'VAT 10%');
    assert.equal(makeEl('cskh-qr-vat-chk').checked, true);

    await App.selectCSKHConversation('cv_0');
    assert.equal(makeEl('cskh-qr-vat-label').textContent, 'VAT 0%');
    assert.equal(makeEl('cskh-qr-vat-chk').checked, false);

    await App.selectCSKHConversation('cv_def');
    assert.equal(makeEl('cskh-qr-vat-label').textContent, 'VAT 8%');
    assert.equal(makeEl('cskh-qr-vat-chk').checked, true);

    // applyAIResultToUI uses data.vat_rate & sendAIQuoteWithVietQR sends resolved vat_rate & vat_policy_id
    App.applyAIResultToUI({
      source: 'GEMINI',
      data: {
        detected: true,
        product_name: 'Sticker',
        quantity: 100,
        unit: 'con',
        estimated_total: 200000,
        estimated_unit_price: 2000,
        vat_rate: 10,
        vat_policy_id: 'vp_10'
      }
    });
    assert.equal(makeEl('cskh-qr-vat-label').textContent, 'VAT 10%');
    assert.ok(makeEl('cskh-ai-analysis-text').innerHTML.includes('Tổng gồm VAT (10%)'));

    fetchLog.length = 0;
    await App.sendAIQuoteWithVietQR();
    const cskhPost = fetchLog.find(c => c.url.includes('/ai-quote-vietqr'));
    assert.ok(cskhPost);
    assert.equal(cskhPost.body.vat_rate, 10);
    assert.equal(cskhPost.body.vat_policy_id, 'vp_10');

    // 5. customers.js: populateCustomerVatPolicySelect & saveCustomer
    App.populateCustomerVatPolicySelect('vp_10');
    assert.ok(makeEl('cust-vat-policy-hint').innerHTML.includes('10%'));
    App.populateCustomerVatPolicySelect('vp_old_inactive', { id: 'vp_old_inactive', name: 'Old', code: 'OLD', is_active: false });
    assert.ok(makeEl('cust-vat-policy-hint').innerHTML.includes('ngừng áp dụng'));

    makeEl('cust-id').value = '';
    makeEl('cust-name').value = 'Khách VM';
    makeEl('cust-vat-policy-id').value = 'vp_10';
    fetchLog.length = 0;
    await App.saveCustomer();
    const custPost = fetchLog.find(c => c.method === 'POST' && c.url === '/api/customers');
    assert.ok(custPost);
    assert.equal(custPost.body.vat_policy_id, 'vp_10');

    // 6. admin.js: loadVatPolicies, saveVatPolicy, setDefaultVatPolicy, saveVatPolicyRule, runVatPolicyPreview & App.loadVatPolicyOptions refresh
    fetchLog.length = 0;
    await Admin.loadVatPolicies();
    assert.equal(Admin.vatPolicies.length, 3);
    assert.ok(makeEl('admin-vat-policies-list').innerHTML.includes('VAT_DEFAULT'));

    makeEl('vp-id').value = '';
    makeEl('vp-code').value = 'VAT_TEST';
    makeEl('vp-name').value = 'Test VAT';
    makeEl('vp-fallback-rate').value = '5';
    fetchLog.length = 0;
    await Admin.saveVatPolicy();
    assert.ok(fetchLog.some(c => c.url === '/api/admin/vat-policies' && c.method === 'POST'));
    assert.ok(fetchLog.some(c => c.url === '/api/vat-policies/options'), 'Admin mutation phải làm mới App.loadVatPolicyOptions()');

    fetchLog.length = 0;
    await Admin.setDefaultVatPolicy('vp_10');
    assert.ok(fetchLog.some(c => c.url === '/api/admin/vat-policies/vp_10/set-default' && c.method === 'POST'));
    assert.ok(fetchLog.some(c => c.url === '/api/vat-policies/options'), 'setDefaultVatPolicy phải làm mới App.loadVatPolicyOptions()');

    makeEl('vpr-policy-id').value = 'vp_def';
    makeEl('vpr-id').value = '';
    makeEl('vpr-name').value = 'Rule Test';
    makeEl('vpr-vat-rate').value = '10';
    makeEl('vpr-effective-from').value = '2027-02-01T00:00';
    makeEl('vpr-effective-to').value = '';
    fetchLog.length = 0;
    await Admin.saveVatPolicyRule();
    const rulePost = fetchLog.find(c => c.url === '/api/admin/vat-policies/vp_def/rules' && c.method === 'POST');
    assert.ok(rulePost);
    assert.equal(rulePost.body.effective_from, '2027-02-01T00:00:00.000+07:00');
    assert.ok(fetchLog.some(c => c.url === '/api/vat-policies/options'));

    nextMockFetch = async (url) => {
      if (url.startsWith('/api/vat-policies/resolve')) {
        return {
          ok: true,
          json: async () => ({
            vat_rate: 10,
            policy_name: 'Mặc định 8%',
            policy_code: 'VAT_DEFAULT',
            policy_source: 'DEFAULT',
            effective_at: '2027-02-01T00:00:00.000+07:00',
            matched_rule: { id: 'r_b', name: 'Rule 10%', effective_from: '2027-02-01T00:00:00.000+07:00', effective_to: null, priority: 0 }
          })
        };
      }
      return null;
    };
    makeEl('vat-preview-policy-id').value = 'vp_def';
    makeEl('vat-preview-effective-at').value = '2027-02-01T00:00';
    await Admin.runVatPolicyPreview();
    nextMockFetch = null;
    assert.ok(makeEl('vat-preview-result').innerHTML.includes('10%'));
  });
});
