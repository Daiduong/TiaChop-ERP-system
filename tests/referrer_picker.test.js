// tests/referrer_picker.test.js - Acceptance & Regression Tests for Referrer Picker & Commission Entry (Milestone M3)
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

function uid(prefix = 'trp') {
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
  `).run(userId, username, `Test ${role} ${username.slice(-4)}`, role, `${salt}:${hash}`);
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
  app.use(express.static(path.join(__dirname, '..', 'public')));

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
  const settingsSnapshot = db.prepare(
    "SELECT key, value FROM settings WHERE key IN ('default_referrer_commission_pct', 'default_partner_commission_pct')"
  ).all();

  const tracked = {
    customerIds: [],
    orderIds: [],
    userIds: [],
    sessionTokens: [],
    partnerIds: [],
    partnerTokens: []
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
    trackPartner(id) {
      if (id && !tracked.partnerIds.includes(id)) tracked.partnerIds.push(id);
      return id;
    },
    insertPartner({ name, phone, company_name = '', bank_info = '', commission_pct = 8, status = 'ACTIVE' }) {
      const id = this.trackPartner(uid('pt'));
      const code = `CTV${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      db.prepare(`
        INSERT INTO partners (id, code, name, phone, company_name, bank_info, commission_pct, pin_hash, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'salt:hash', ?)
      `).run(id, code, name, phone, company_name, bank_info, commission_pct, status);
      return { id, code, name, phone, company_name, bank_info, commission_pct, status };
    },
    restoreAll() {
      if (tracked.customerIds.length) {
        const ph = tracked.customerIds.map(() => '?').join(',');
        db.prepare(`SELECT id FROM orders WHERE customer_id IN (${ph})`).all(...tracked.customerIds)
          .forEach(r => this.trackOrder(r.id));
      }
      if (tracked.userIds.length) {
        const ph = tracked.userIds.map(() => '?').join(',');
        db.prepare(`SELECT id FROM orders WHERE created_by_user_id IN (${ph})`).all(...tracked.userIds)
          .forEach(r => this.trackOrder(r.id));
        db.prepare(`SELECT id FROM customers WHERE created_by_user_id IN (${ph})`).all(...tracked.userIds)
          .forEach(r => this.trackCustomer(r.id));
      }

      db.transaction(() => {
        if (tracked.orderIds.length) {
          const ph = tracked.orderIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM job_tickets WHERE order_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM transactions WHERE order_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM order_items WHERE order_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM statement_orders WHERE order_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM audit_logs WHERE entity_id IN (${ph})`).run(...tracked.orderIds);
          db.prepare(`DELETE FROM orders WHERE id IN (${ph})`).run(...tracked.orderIds);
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

        db.prepare("DELETE FROM settings WHERE key IN ('default_referrer_commission_pct', 'default_partner_commission_pct')").run();
        const insSet = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
        for (const s of settingsSnapshot) {
          insSet.run(s.key, s.value);
        }
      })();
    }
  };
}

// ============================================================================
// MINI DOM HARNESS CHO NODE:VM FRONTEND TESTS
// ============================================================================
function createVmDomEnvironment() {
  const VOID_TAGS = new Set(['input', 'br', 'hr', 'img', 'meta', 'link', 'source']);
  const ATTR_DECODE = (s) => String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

  class MiniEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = init.bubbles !== undefined ? !!init.bubbles : !['focus', 'blur'].includes(type);
      this.cancelable = init.cancelable !== undefined ? !!init.cancelable : true;
      this.key = init.key || '';
      this.code = init.code || '';
      this.button = init.button ?? 0;
      this.target = init.target || null;
      this.currentTarget = null;
      this.defaultPrevented = false;
      this.propagationStopped = false;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.propagationStopped = true; }
  }

  class MiniClassList {
    constructor(el) {
      this.el = el;
      this._set = new Set();
    }
    _syncFromStr(cls) {
      this._set = new Set(String(cls || '').split(/\s+/).filter(Boolean));
    }
    _syncToEl() {
      this.el._className = Array.from(this._set).join(' ');
    }
    add(...names) {
      names.forEach(n => { if (n) this._set.add(n); });
      this._syncToEl();
    }
    remove(...names) {
      names.forEach(n => this._set.delete(n));
      this._syncToEl();
    }
    toggle(name, force) {
      if (force === true) { this._set.add(name); this._syncToEl(); return true; }
      if (force === false) { this._set.delete(name); this._syncToEl(); return false; }
      if (this._set.has(name)) { this._set.delete(name); this._syncToEl(); return false; }
      this._set.add(name); this._syncToEl(); return true;
    }
    contains(name) { return this._set.has(name); }
  }

  const docListeners = new Map();
  const winListeners = new Map();
  const observers = [];

  const doc = {
    activeElement: null,
    body: null,
    documentElement: null,
    createElement(tag) { return new MiniElement(tag); },
    getElementById(id) {
      if (!id) return null;
      const needle = String(id);
      const walk = (node) => {
        if (node.id === needle) return node;
        for (const ch of node.children) {
          const found = walk(ch);
          if (found) return found;
        }
        return null;
      };
      return walk(this.body);
    },
    querySelector(sel) { return this.body.querySelector(sel); },
    querySelectorAll(sel) { return this.body.querySelectorAll(sel); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      docListeners.set(type, list.filter(f => f !== fn));
    },
    dispatchEvent(evt) {
      const e = evt instanceof MiniEvent ? evt : new MiniEvent(evt?.type || 'event', evt);
      if (!e.target) e.target = this.body;
      e.currentTarget = this;
      for (const fn of (docListeners.get(e.type) || [])) {
        fn.call(this, e);
      }
      if (e.bubbles && !e.propagationStopped) {
        win.dispatchEvent(e);
      }
      return !e.defaultPrevented;
    }
  };

  function matchesSingleSelector(el, part) {
    let rem = part.trim();
    if (!rem) return false;

    const tagM = rem.match(/^[a-zA-Z0-9_-]+/);
    if (tagM) {
      if (el.tagName !== tagM[0].toUpperCase()) return false;
      rem = rem.slice(tagM[0].length);
    }
    while (rem.length > 0) {
      if (rem[0] === '#') {
        const m = rem.match(/^#([a-zA-Z0-9_-]+)/);
        if (!m || el.id !== m[1]) return false;
        rem = rem.slice(m[0].length);
      } else if (rem[0] === '.') {
        const m = rem.match(/^\.([a-zA-Z0-9_-]+)/);
        if (!m || !el.classList.contains(m[1])) return false;
        rem = rem.slice(m[0].length);
      } else if (rem[0] === '[') {
        const m = rem.match(/^\[([a-zA-Z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/);
        if (!m) return false;
        const attrName = m[1];
        const expected = m[2] ?? m[3] ?? m[4];
        const actual = el.getAttribute(attrName);
        if (actual === null || actual === undefined) return false;
        if (expected !== undefined && String(actual) !== expected) return false;
        rem = rem.slice(m[0].length);
      } else {
        return false;
      }
    }
    return true;
  }

  function matchesSelector(el, selector) {
    return String(selector).split(',').some(branch => {
      const tokens = branch.trim().split(/\s+/).filter(Boolean);
      if (!tokens.length) return false;
      if (!matchesSingleSelector(el, tokens[tokens.length - 1])) return false;
      let cur = el.parentNode;
      for (let i = tokens.length - 2; i >= 0; i--) {
        while (cur && !matchesSingleSelector(cur, tokens[i])) {
          cur = cur.parentNode;
        }
        if (!cur) return false;
        cur = cur.parentNode;
      }
      return true;
    });
  }

  class MiniElement {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.id = '';
      this._className = '';
      this.classList = new MiniClassList(this);
      this.style = {};
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this._innerHTML = '';
      this._textContent = '';
      this._value = '';
      this._defaultValue = '';
      this._checked = false;
      this._defaultChecked = false;
      this.disabled = false;
      this.type = '';
      this.placeholder = '';
      this.autocomplete = '';
      this.title = '';
      this.readOnly = false;
      this.listeners = new Map();
      this._rect = { top: 100, bottom: 136, left: 40, right: 340, width: 300, height: 36 };
      this.dataset = new Proxy({}, {
        get: (_, prop) => {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          return this.attributes.has(attr) ? this.attributes.get(attr) : undefined;
        },
        set: (_, prop, val) => {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          this.attributes.set(attr, String(val));
          return true;
        }
      });
    }

    get className() { return this._className; }
    set className(val) {
      this._className = String(val || '');
      this.classList._syncFromStr(this._className);
    }

    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.children.length ? this.parentNode.children[idx + 1] : null;
    }

    get value() {
      if (this.tagName === 'SELECT') {
        if (this._value !== '') return this._value;
        const selOpt = this.options.find(o => o.selected);
        return selOpt ? selOpt.value : (this.options[0]?.value ?? '');
      }
      return this._value;
    }
    set value(v) {
      const s = v === undefined || v === null ? '' : String(v);
      this._value = s;
      if (this.tagName === 'SELECT') {
        this.options.forEach(o => { o.selected = (o.value === s); });
      }
    }

    get checked() { return this._checked; }
    set checked(v) { this._checked = !!v; }

    get options() {
      return this.querySelectorAll('option');
    }
    get selectedOptions() {
      const val = this.value;
      const opts = this.options.filter(o => o.value === val || o.selected);
      return opts.length ? opts : (this.options[0] ? [this.options[0]] : []);
    }
    get selectedIndex() {
      const val = this.value;
      return this.options.findIndex(o => o.value === val);
    }
    set selectedIndex(idx) {
      const opts = this.options;
      if (opts[idx]) this.value = opts[idx].value;
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map(c => c.textContent).join('');
    }
    set textContent(v) {
      this.children = [];
      this._textContent = v === undefined || v === null ? '' : String(v);
      this._innerHTML = this._textContent;
    }

    get innerHTML() { return this._innerHTML; }
    set innerHTML(html) {
      this._innerHTML = String(html || '');
      this.children = [];
      this._textContent = '';
      if (this._innerHTML) {
        const nodes = parseHtmlFragment(this._innerHTML);
        nodes.forEach(n => {
          if (typeof n === 'string') this._textContent += n;
          else this.appendChild(n);
        });
      }
      notifyObservers(this);
    }

    insertAdjacentHTML(position, html) {
      if (position === 'beforeend') {
        this._innerHTML += String(html || '');
        const nodes = parseHtmlFragment(String(html || ''));
        nodes.forEach(n => {
          if (typeof n !== 'string') this.appendChild(n);
        });
        notifyObservers(this);
      }
    }

    setAttribute(name, val) {
      const k = String(name).toLowerCase();
      const v = String(val ?? '');
      this.attributes.set(k, v);
      if (k === 'id') this.id = v;
      else if (k === 'class') this.className = v;
      else if (k === 'type') this.type = v;
      else if (k === 'placeholder') this.placeholder = v;
      else if (k === 'value') { this._value = v; this._defaultValue = v; }
      else if (k === 'checked') { this._checked = true; this._defaultChecked = true; }
      else if (k === 'disabled') { this.disabled = true; }
    }
    getAttribute(name) {
      const k = String(name).toLowerCase();
      if (k === 'id') return this.id || null;
      if (k === 'class') return this._className || null;
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(name) {
      return this.getAttribute(name) !== null;
    }

    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      const idx = this.children.indexOf(refNode);
      newNode.parentNode = this;
      if (idx === -1) this.children.push(newNode);
      else this.children.splice(idx, 0, newNode);
      return newNode;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur instanceof MiniElement && matchesSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (matchesSelector(ch, selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      const list = this.querySelectorAll(selector);
      return list.length ? list[0] : null;
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(type, list.filter(f => f !== fn));
    }
    dispatchEvent(evt) {
      const e = evt instanceof MiniEvent ? evt : new MiniEvent(evt?.type || 'event', evt);
      if (!e.target) e.target = this;

      const invokeOnNode = (node) => {
        e.currentTarget = node;
        for (const fn of (node.listeners.get(e.type) || [])) {
          fn.call(node, e);
        }
        const inlineAttr = node.getAttribute('on' + e.type);
        if (inlineAttr && vmContext) {
          vmContext.event = e;
          vmContext.__inlineTarget = node;
          try {
            vm.runInContext(`(function(event){ ${inlineAttr} }).call(__inlineTarget, event)`, vmContext);
          } finally {
            delete vmContext.__inlineTarget;
          }
        }
      };

      invokeOnNode(this);
      let cur = this.parentNode;
      while (cur && e.bubbles && !e.propagationStopped) {
        invokeOnNode(cur);
        cur = cur.parentNode;
      }
      if (e.bubbles && !e.propagationStopped) {
        doc.dispatchEvent(e);
      }
      return !e.defaultPrevented;
    }

    focus() {
      if (doc.activeElement && doc.activeElement !== this) {
        doc.activeElement.blur();
      }
      doc.activeElement = this;
      this.dispatchEvent(new MiniEvent('focus', { bubbles: false, target: this }));
    }
    blur() {
      if (doc.activeElement === this) {
        doc.activeElement = doc.body;
      }
      this.dispatchEvent(new MiniEvent('blur', { bubbles: false, target: this }));
    }
    select() {}
    scrollIntoView() {}
    getBoundingClientRect() { return { ...this._rect }; }
    reset() {
      if (this.tagName !== 'FORM') return;
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch.tagName === 'INPUT') {
            if (ch.type === 'checkbox' || ch.type === 'radio') ch.checked = ch._defaultChecked;
            else ch.value = ch._defaultValue;
          } else if (ch.tagName === 'TEXTAREA') {
            ch.value = ch._defaultValue;
          } else if (ch.tagName === 'SELECT') {
            const defOpt = ch.options.find(o => o.hasAttribute('selected')) || ch.options[0];
            ch.value = defOpt ? defOpt.value : '';
          }
          walk(ch);
        }
      };
      walk(this);
    }
  }

  function parseHtmlFragment(html) {
    const cleanHtml = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
    const roots = [];
    const stack = [];
    const pushNode = (node) => {
      if (stack.length > 0) {
        const parent = stack[stack.length - 1];
        if (typeof node === 'string') {
          parent._textContent += node;
        } else {
          parent.appendChild(node);
        }
      } else {
        roots.push(node);
      }
    };

    const tagRe = /<\/?([a-zA-Z0-9_-]+)([^>]*)>/g;
    let lastIdx = 0;
    let match;
    while ((match = tagRe.exec(cleanHtml)) !== null) {
      if (match.index > lastIdx) {
        const txt = ATTR_DECODE(cleanHtml.slice(lastIdx, match.index));
        if (txt) pushNode(txt);
      }
      lastIdx = tagRe.lastIndex;
      const fullTag = match[0];
      const tagName = match[1].toLowerCase();
      const attrStr = match[2] || '';

      if (fullTag.startsWith('</')) {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].tagName === tagName.toUpperCase()) {
            const popped = stack.splice(i);
            const closedEl = popped[0];
            if (closedEl.tagName === 'TEXTAREA') {
              closedEl._value = closedEl._textContent;
              closedEl._defaultValue = closedEl._textContent;
            }
            if (closedEl.tagName === 'OPTION' && !closedEl.hasAttribute('value')) {
              closedEl._value = closedEl._textContent.trim();
            }
            break;
          }
        }
      } else {
        const el = new MiniElement(tagName);
        const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
        let am;
        while ((am = attrRe.exec(attrStr)) !== null) {
          const aName = am[1].toLowerCase();
          if (aName === '/') continue;
          const aVal = am[2] !== undefined ? ATTR_DECODE(am[2])
            : (am[3] !== undefined ? ATTR_DECODE(am[3])
            : (am[4] !== undefined ? ATTR_DECODE(am[4]) : ''));
          el.setAttribute(aName, aVal);
          if (aName === 'selected') el.selected = true;
        }
        pushNode(el);
        const selfClosing = attrStr.trim().endsWith('/') || VOID_TAGS.has(tagName);
        if (!selfClosing) {
          stack.push(el);
        }
      }
    }
    if (lastIdx < cleanHtml.length) {
      const tail = ATTR_DECODE(cleanHtml.slice(lastIdx));
      if (tail) pushNode(tail);
    }
    return roots;
  }

  function notifyObservers(target) {
    for (const obs of observers) {
      if (obs.target === target) {
        obs.callback([{ type: 'childList', target }], obs);
      }
    }
  }

  class MiniMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.target = null;
    }
    observe(target) {
      this.target = target;
      observers.push(this);
    }
    disconnect() {
      const idx = observers.indexOf(this);
      if (idx !== -1) observers.splice(idx, 1);
    }
  }

  doc.documentElement = new MiniElement('html');
  doc.body = new MiniElement('body');
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;

  const modalsHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'partials', 'modals.html'), 'utf8');
  const orderModalMatch = modalsHtml.match(/<div class="modal-overlay" id="modal-order">[\s\S]*?(?=<div class="modal-overlay" id="modal-payment">)/);
  const customerModalMatch = modalsHtml.match(/<div class="modal-overlay" id="modal-customer">[\s\S]*?(?=<div class="modal-overlay" id="modal-customer-portal">)/);
  assert.ok(orderModalMatch, 'Phải tìm thấy #modal-order trong modals.html');
  assert.ok(customerModalMatch, 'Phải tìm thấy #modal-customer trong modals.html');
  doc.body.innerHTML = orderModalMatch[0] + '\n' + customerModalMatch[0];
  doc.querySelectorAll('.modal-body').forEach(mb => {
    mb._rect = { top: 60, bottom: 780, left: 200, right: 1080, width: 880, height: 720 };
  });

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { origin: 'http://127.0.0.1:4000' },
    print: () => {},
    alert: () => {},
    confirm: () => true,
    prompt: () => '',
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      winListeners.set(type, list.filter(f => f !== fn));
    },
    dispatchEvent(evt) {
      const e = evt instanceof MiniEvent ? evt : new MiniEvent(evt?.type || 'event', evt);
      e.currentTarget = this;
      for (const fn of (winListeners.get(e.type) || [])) {
        fn.call(this, e);
      }
      return !e.defaultPrevented;
    },
    getComputedStyle() {
      return { overflowY: 'auto', maxHeight: '700px' };
    }
  };

  let mockFetchHandler = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' });
  const fetchCalls = [];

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
    Error,
    RegExp,
    Intl,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout: (fn) => { if (typeof fn === 'function') queueMicrotask(fn); return 1; },
    clearTimeout: () => {},
    localStorage: {
      _data: new Map(),
      getItem(k) { return this._data.has(k) ? this._data.get(k) : null; },
      setItem(k, v) { this._data.set(k, String(v)); }
    },
    Event: MiniEvent,
    KeyboardEvent: MiniEvent,
    MouseEvent: MiniEvent,
    MutationObserver: MiniMutationObserver,
    document: doc,
    window: win,
    alert: (m) => win.alert(m),
    confirm: (m) => win.confirm(m),
    fetch: async (url, opts = {}) => {
      fetchCalls.push({ url, opts });
      return mockFetchHandler(url, opts);
    }
  };
  win.document = doc;
  sandbox.self = win;
  const vmContext = vm.createContext(sandbox);

  const loadScript = (relPath) => {
    const code = fs.readFileSync(path.join(__dirname, '..', 'public', relPath), 'utf8');
    vm.runInContext(code, vmContext, { filename: relPath });
  };

  loadScript('js/app.js');
  vm.runInContext('window.App = App; this.App = App;', vmContext);
  loadScript('js/customer-picker.js');
  loadScript('js/referrer-picker.js');
  loadScript('js/orders.js');
  loadScript('js/customers.js');
  vm.runInContext('this.ReferrerPicker = window.ReferrerPicker; this.CustomerPicker = window.CustomerPicker;', vmContext);

  // Đồng bộ biến stub tối thiểu mà loadInitialData/switchTab có thể gọi
  vmContext.App.loadDashboard = async () => {};
  vmContext.App.loadSuppliers = async () => { vmContext.App.state.suppliers = [{ id: 'sup_1', name: 'Xưởng Test' }]; };
  vmContext.App.loadOrders = async () => {};
  vmContext.App.setupPricingListeners = () => {};
  vmContext.App.loadReorderCandidates = async () => {};
  vmContext.App.loadBankAccountOptions = async () => { vmContext.App.state.bankAccountOptions = []; };
  vmContext.App.loadPriceListOptions = async () => {};

  return {
    vmContext,
    doc,
    win,
    Event: MiniEvent,
    fetchCalls,
    setFetchHandler(fn) { mockFetchHandler = fn; }
  };
}

// ============================================================================
// BỘ KIỂM THỬ TOÀN DIỆN REFERRER PICKER & COMMISSION ENTRY (MILESTONE M3)
// ============================================================================
test('Referrer Picker E2E: API Contracts, RBAC, Order Lifecycle, HTML Integrity & UI VM Flows', async (t) => {
  const scope = createSnapshotAndScope();
  const { request } = createTestServer();
  const adminSession = scope.createSession('ADMIN');
  const acctSession = scope.createSession('ACCOUNTANT');
  const salesSessionA = scope.createSession('SALES');
  const salesSessionB = scope.createSession('SALES');

  t.after(() => {
    scope.restoreAll();
  });

  // Dữ liệu nền dùng chung cho các test API
  const partnerActive = scope.insertPartner({
    name: 'Đối Tác Minh Agency',
    phone: '0909111222',
    company_name: 'Minh Design Co',
    bank_info: 'VCB 0011223344',
    commission_pct: 10,
    status: 'ACTIVE'
  });
  const partnerZeroPct = scope.insertPartner({
    name: 'Đối Tác 0% Test',
    phone: '0909333444',
    company_name: 'Zero Co',
    bank_info: 'ACB 88990011',
    commission_pct: 0,
    status: 'ACTIVE'
  });
  const partnerDisabled = scope.insertPartner({
    name: 'Đối Tác Ngừng Hoạt Động',
    phone: '0909555666',
    company_name: 'Disabled Co',
    commission_pct: 12,
    status: 'DISABLED'
  });

  // Thiết lập settings mặc định để kiểm tra payload GET /api/referrers
  db.prepare(`
    INSERT INTO settings (key, value) VALUES ('default_referrer_commission_pct', '6')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run();
  db.prepare(`
    INSERT INTO settings (key, value) VALUES ('default_partner_commission_pct', '9')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run();

  // --------------------------------------------------------------------------
  // 1. GET /api/referrers: AUTH, AGGREGATION, DEDUPLICATION & SALES RBAC
  // --------------------------------------------------------------------------
  let custAdminId;
  let custSalesAId;
  let custSalesBId;

  await t.test('1. GET /api/referrers: 401 unauth, aggregation/dedup across partners/customers/orders & SALES RBAC', async () => {
    const unauthRes = await request('/api/referrers');
    assert.equal(unauthRes.status, 401, 'Unauthenticated GET /api/referrers phải trả về 401');

    // Tạo khách hàng cho ADMIN (1 trùng SĐT partner để test dedup ưu tiên PARTNER, 1 khách có NGT riêng)
    const cDupRes = await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        code: uid('KH_DUP'),
        name: 'KH Trùng Partner Phone',
        phone: '0911000111',
        referrer_name: 'Minh Agency Alias',
        referrer_phone: '0909 111 222', // trùng SĐT với partnerActive sau chuẩn hóa
        default_commission_pct: 5
      }
    });
    assert.equal(cDupRes.status, 200);
    scope.trackCustomer((await cDupRes.json()).id);

    const cAdminRes = await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        code: uid('KH_ADM'),
        name: 'KH Admin Ref',
        phone: '0911000222',
        referrer_name: 'Chị Hoa Freelancer',
        referrer_phone: '0988777666',
        default_commission_pct: 7
      }
    });
    assert.equal(cAdminRes.status, 200);
    custAdminId = scope.trackCustomer((await cAdminRes.json()).id);

    // Tạo khách & đơn cho Sales A và Sales B
    const cSalesARes = await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: salesSessionA.cookie },
      body: {
        code: uid('KH_SA'),
        name: 'KH Sales A',
        phone: '0922000111',
        referrer_name: 'NGT Của Sales A',
        referrer_phone: '0933111222',
        default_commission_pct: 5
      }
    });
    assert.equal(cSalesARes.status, 200);
    custSalesAId = scope.trackCustomer((await cSalesARes.json()).id);

    const cSalesBRes = await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: salesSessionB.cookie },
      body: {
        code: uid('KH_SB'),
        name: 'KH Sales B',
        phone: '0922000222',
        referrer_name: 'NGT Bí Mật Sales B',
        referrer_phone: '0933999888',
        default_commission_pct: 8
      }
    });
    assert.equal(cSalesBRes.status, 200);
    custSalesBId = scope.trackCustomer((await cSalesBRes.json()).id);

    // Tạo đơn cho Sales A, Sales B, và 1 đơn CANCELLED không được xuất hiện
    const oSalesARes = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: salesSessionA.cookie },
      body: {
        customer_id: custSalesAId,
        referrer_name: 'NGT Đơn Sales A',
        referrer_phone: '0944111222',
        commission_pct: 5,
        items: [{ item_name: 'Brochure', quantity: 100, unit: 'cuốn', unit_price: 5000, unit_cost: 3000 }]
      }
    });
    assert.equal(oSalesARes.status, 200);
    scope.trackOrder((await oSalesARes.json()).id);

    const oSalesBRes = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: salesSessionB.cookie },
      body: {
        customer_id: custSalesBId,
        referrer_name: 'NGT Đơn Bí Mật Sales B',
        referrer_phone: '0944999888',
        commission_pct: 6,
        items: [{ item_name: 'Flyer', quantity: 100, unit: 'tờ', unit_price: 2000, unit_cost: 1000 }]
      }
    });
    assert.equal(oSalesBRes.status, 200);
    scope.trackOrder((await oSalesBRes.json()).id);

    // Tạo 1 đơn CANCELLED có referrer riêng -> phải bị loại khỏi GET /api/referrers
    const oCancelRes = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custAdminId,
        referrer_name: 'NGT Đơn Đã Hủy Không Hiện',
        referrer_phone: '0955111000',
        commission_pct: 5,
        items: [{ item_name: 'Card', quantity: 10, unit: 'hộp', unit_price: 50000, unit_cost: 25000 }]
      }
    });
    assert.equal(oCancelRes.status, 200);
    const oCancelId = scope.trackOrder((await oCancelRes.json()).id);
    db.prepare("UPDATE orders SET status = 'CANCELLED' WHERE id = ?").run(oCancelId);

    // ADMIN fetch /api/referrers
    const adminRefRes = await request('/api/referrers', { headers: { Cookie: adminSession.cookie } });
    assert.equal(adminRefRes.status, 200);
    const adminRefData = await adminRefRes.json();

    assert.equal(Number(adminRefData.default_referrer_commission_pct), 6);
    assert.equal(Number(adminRefData.default_partner_commission_pct), 9);
    assert.ok(Array.isArray(adminRefData.referrers));

    const refs = adminRefData.referrers;
    // Active partners có mặt, disabled partner không có mặt
    const ptMatches = refs.filter(r => r.phone === partnerActive.phone || r.partner_id === partnerActive.id);
    assert.equal(ptMatches.length, 1, 'Phải gộp trùng (deduplicate) theo SĐT chuẩn hóa và ưu tiên PARTNER');
    assert.equal(ptMatches[0].source, 'PARTNER');
    assert.equal(ptMatches[0].partner_id, partnerActive.id);
    assert.equal(ptMatches[0].name, partnerActive.name);
    assert.equal(ptMatches[0].commission_pct, 10);
    assert.equal(ptMatches[0].bank_info, 'VCB 0011223344');

    assert.ok(refs.some(r => r.partner_id === partnerZeroPct.id && Number(r.commission_pct) === 0), 'Partner có 0% HH vẫn phải xuất hiện');
    assert.equal(refs.some(r => r.partner_id === partnerDisabled.id || r.name === partnerDisabled.name), false, 'Partner DISABLED không được xuất hiện');
    assert.ok(refs.some(r => r.name === 'Chị Hoa Freelancer' && r.source === 'CUSTOMER'));
    assert.ok(refs.some(r => r.name === 'NGT Đơn Sales A' && r.source === 'ORDER'));
    assert.equal(refs.some(r => r.name === 'NGT Đơn Đã Hủy Không Hiện'), false, 'Đơn CANCELLED không được xuất hiện trong /api/referrers');

    // SALES A fetch /api/referrers -> thấy active partners + của Sales A, KHÔNG thấy dữ liệu customer/order của Sales B
    const salesARefRes = await request('/api/referrers', { headers: { Cookie: salesSessionA.cookie } });
    assert.equal(salesARefRes.status, 200);
    const salesARefData = await salesARefRes.json();
    assert.equal(Number(salesARefData.default_referrer_commission_pct), 6);
    assert.ok(salesARefData.referrers.some(r => r.partner_id === partnerActive.id), 'SALES vẫn phải thấy active partners toàn công ty');
    assert.ok(salesARefData.referrers.some(r => r.name === 'NGT Của Sales A'));
    assert.ok(salesARefData.referrers.some(r => r.name === 'NGT Đơn Sales A'));
    assert.equal(salesARefData.referrers.some(r => r.name === 'NGT Bí Mật Sales B'), false, 'SALES A không được thấy NGT từ khách hàng của SALES B');
    assert.equal(salesARefData.referrers.some(r => r.name === 'NGT Đơn Bí Mật Sales B'), false, 'SALES A không được thấy NGT từ đơn hàng của SALES B');
  });

  // --------------------------------------------------------------------------
  // 2. GET /api/finance/commissions INCLUDES ACTIVE PARTNERS
  // --------------------------------------------------------------------------
  await t.test('2. GET /api/finance/commissions includes active partners in referrers list', async () => {
    const partnerBrandNew = scope.insertPartner({
      name: 'Đối Tác Chưa Có Đơn',
      phone: '0977888999',
      commission_pct: 11,
      status: 'ACTIVE'
    });

    const res = await request('/api/finance/commissions', { headers: { Cookie: acctSession.cookie } });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(Array.isArray(data.referrers));
    assert.ok(
      data.referrers.some(r => r.name === partnerBrandNew.name && r.phone === partnerBrandNew.phone),
      'GET /api/finance/commissions phải bao gồm active partner trong referrers'
    );
    assert.equal(
      data.referrers.some(r => r.name === partnerDisabled.name),
      false,
      'GET /api/finance/commissions không đưa partner DISABLED chưa có đơn vào referrers'
    );
  });

  // --------------------------------------------------------------------------
  // 3. POST /api/orders & PUT /api/orders/:id: PARTNER_ID LIFECYCLE & COMMISSIONS
  // --------------------------------------------------------------------------
  await t.test('3. POST & PUT /api/orders: partner_id validation/linking, disabled partner edit, fixed commission & clearing', async () => {
    const custNoRefRes = await request('/api/customers', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: { code: uid('KH_NOREF'), name: 'KH Không NGT', phone: '0912345678' }
    });
    assert.equal(custNoRefRes.status, 200);
    const custNoRefId = scope.trackCustomer((await custNoRefRes.json()).id);

    // 3a. POST với active partner_id -> lưu partner_id & tự tính commission_amount theo %
    const postPartnerRes = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custNoRefId,
        partner_id: partnerActive.id,
        referrer_name: partnerActive.name,
        referrer_phone: partnerActive.phone,
        commission_pct: 10,
        vat_rate: 8,
        discount_amount: 100000,
        items: [{ item_name: 'Catalogue', quantity: 100, unit: 'cuốn', unit_price: 11000, unit_cost: 6000 }]
      }
    });
    assert.equal(postPartnerRes.status, 200);
    const ordPartnerId = scope.trackOrder((await postPartnerRes.json()).id);
    const ordPartnerRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(ordPartnerId);
    assert.equal(ordPartnerRow.partner_id, partnerActive.id);
    assert.equal(ordPartnerRow.referrer_name, partnerActive.name);
    assert.equal(ordPartnerRow.commission_pct, 10);
    // Doanh thu trước VAT sau chiết khấu = 1,100,000 - 100,000 = 1,000,000 -> 10% = 100,000
    assert.equal(ordPartnerRow.commission_amount, 100000);

    // 3b. POST với partner_id không tồn tại hoặc DISABLED -> 400
    const badNonExist = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custNoRefId,
        partner_id: 'pt_nonexistent_999',
        referrer_name: 'Fake',
        items: [{ item_name: 'Test', quantity: 1, unit_price: 10000, unit_cost: 5000 }]
      }
    });
    assert.equal(badNonExist.status, 400);

    const badDisabled = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custNoRefId,
        partner_id: partnerDisabled.id,
        referrer_name: partnerDisabled.name,
        items: [{ item_name: 'Test', quantity: 1, unit_price: 10000, unit_cost: 5000 }]
      }
    });
    assert.equal(badDisabled.status, 400);

    // 3c. POST không truyền partner_id nhưng referrer_phone khớp active partner -> tự link partner_id
    const postPhoneMatchRes = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custNoRefId,
        referrer_name: 'Minh Agency',
        referrer_phone: '0909 111 222',
        commission_pct: 10,
        items: [{ item_name: 'Poster', quantity: 10, unit_price: 20000, unit_cost: 10000 }]
      }
    });
    assert.equal(postPhoneMatchRes.status, 200);
    const ordPhoneMatchId = scope.trackOrder((await postPhoneMatchRes.json()).id);
    assert.equal(db.prepare('SELECT partner_id FROM orders WHERE id = ?').get(ordPhoneMatchId).partner_id, partnerActive.id);

    // 3d. POST nhập tay NGT mới + hoa hồng cố định (commission_pct: 0, commission_amount: 150000)
    const postFixedRes = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custNoRefId,
        referrer_name: 'Anh Sơn Nhập Tay',
        referrer_phone: '0901234999',
        commission_pct: 0,
        commission_amount: 150000,
        items: [{ item_name: 'Standee', quantity: 2, unit_price: 500000, unit_cost: 250000 }]
      }
    });
    assert.equal(postFixedRes.status, 200);
    const ordFixedId = scope.trackOrder((await postFixedRes.json()).id);
    const ordFixedRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(ordFixedId);
    assert.equal(ordFixedRow.partner_id, null);
    assert.equal(ordFixedRow.referrer_name, 'Anh Sơn Nhập Tay');
    assert.equal(ordFixedRow.commission_pct, 0);
    assert.equal(ordFixedRow.commission_amount, 150000);

    // 3e. POST với khách hàng có NGT mặc định: bỏ qua referrer_name -> kế thừa; truyền "" -> xóa trắng
    const postInheritRes = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custAdminId,
        items: [{ item_name: 'Decal', quantity: 100, unit_price: 3000, unit_cost: 1500 }]
      }
    });
    assert.equal(postInheritRes.status, 200);
    const ordInheritId = scope.trackOrder((await postInheritRes.json()).id);
    assert.equal(db.prepare('SELECT referrer_name FROM orders WHERE id = ?').get(ordInheritId).referrer_name, 'Chị Hoa Freelancer');

    const postExplicitEmptyRes = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custAdminId,
        referrer_name: '',
        referrer_phone: '',
        commission_pct: 0,
        commission_amount: 0,
        items: [{ item_name: 'Decal', quantity: 100, unit_price: 3000, unit_cost: 1500 }]
      }
    });
    assert.equal(postExplicitEmptyRes.status, 200);
    const ordEmptyId = scope.trackOrder((await postExplicitEmptyRes.json()).id);
    assert.equal(db.prepare('SELECT referrer_name FROM orders WHERE id = ?').get(ordEmptyId).referrer_name, '');

    // 3f. PUT /api/orders/:id khi partner của đơn bị DISABLED sau đó -> sửa thông tin khác vẫn thành công!
    const partnerTemp = scope.insertPartner({
      name: 'Đối Tác Sắp Khóa',
      phone: '0966111222',
      commission_pct: 8,
      status: 'ACTIVE'
    });
    const postTempRes = await request('/api/orders', {
      method: 'POST',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custNoRefId,
        partner_id: partnerTemp.id,
        referrer_name: partnerTemp.name,
        referrer_phone: partnerTemp.phone,
        commission_pct: 8,
        items: [{ item_name: 'Menu', quantity: 10, unit_price: 50000, unit_cost: 25000 }]
      }
    });
    assert.equal(postTempRes.status, 200);
    const ordTempId = scope.trackOrder((await postTempRes.json()).id);

    // Chuyển partnerTemp thành DISABLED
    db.prepare("UPDATE partners SET status = 'DISABLED' WHERE id = ?").run(partnerTemp.id);

    // Sửa notes & items trong khi giữ nguyên partner_id -> phải trả 200
    const putKeepDisabledRes = await request(`/api/orders/${ordTempId}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custNoRefId,
        partner_id: partnerTemp.id,
        referrer_name: partnerTemp.name,
        referrer_phone: partnerTemp.phone,
        commission_pct: 8,
        notes: 'Cập nhật ghi chú sau khi partner bị khóa',
        items: [{ item_name: 'Menu', quantity: 20, unit_price: 50000, unit_cost: 25000 }]
      }
    });
    assert.equal(putKeepDisabledRes.status, 200, 'Phải cho phép PUT đơn hàng giữ nguyên partner_id đã DISABLED từ trước');
    const updatedTemp = db.prepare('SELECT partner_id, notes, commission_amount FROM orders WHERE id = ?').get(ordTempId);
    assert.equal(updatedTemp.partner_id, partnerTemp.id);
    assert.equal(updatedTemp.notes, 'Cập nhật ghi chú sau khi partner bị khóa');
    assert.equal(updatedTemp.commission_amount, 80000);

    // Thử đổi sang partner DISABLED khác (partnerDisabled) -> phải trả 400
    const putSwitchDisabledRes = await request(`/api/orders/${ordTempId}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custNoRefId,
        partner_id: partnerDisabled.id,
        referrer_name: partnerDisabled.name,
        items: [{ item_name: 'Menu', quantity: 20, unit_price: 50000, unit_cost: 25000 }]
      }
    });
    assert.equal(putSwitchDisabledRes.status, 400, 'Không được cho phép chuyển sang một partner DISABLED khác khi PUT');

    // Cập nhật sang hoa hồng cố định (0% + 180000) -> lưu đúng 180000
    const putFixedRes = await request(`/api/orders/${ordTempId}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custNoRefId,
        partner_id: null,
        referrer_name: 'NGT Sửa Cố Định',
        referrer_phone: '0909888777',
        commission_pct: 0,
        commission_amount: 180000,
        items: [{ item_name: 'Menu', quantity: 20, unit_price: 50000, unit_cost: 25000 }]
      }
    });
    assert.equal(putFixedRes.status, 200);
    const afterFixed = db.prepare('SELECT partner_id, referrer_name, commission_pct, commission_amount FROM orders WHERE id = ?').get(ordTempId);
    assert.equal(afterFixed.partner_id, null);
    assert.equal(afterFixed.referrer_name, 'NGT Sửa Cố Định');
    assert.equal(afterFixed.commission_pct, 0);
    assert.equal(afterFixed.commission_amount, 180000);

    // Xóa hoàn toàn người giới thiệu trên đơn hàng
    const putClearRes = await request(`/api/orders/${ordTempId}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custNoRefId,
        partner_id: null,
        referrer_name: '',
        referrer_phone: '',
        commission_pct: 0,
        commission_amount: 0,
        items: [{ item_name: 'Menu', quantity: 20, unit_price: 50000, unit_cost: 25000 }]
      }
    });
    assert.equal(putClearRes.status, 200);
    const afterClear = db.prepare('SELECT partner_id, referrer_name, referrer_phone, commission_pct, commission_amount FROM orders WHERE id = ?').get(ordTempId);
    assert.equal(afterClear.partner_id, null);
    assert.equal(afterClear.referrer_name, '');
    assert.equal(afterClear.referrer_phone, '');
    assert.equal(afterClear.commission_pct, 0);
    assert.equal(afterClear.commission_amount, 0);

    // Regression BUG-1: PUT /api/orders/:id với partner_id: null và SĐT có khoảng trắng khớp active partner -> tự link partner_id
    const putPhoneRelinkRes = await request(`/api/orders/${ordTempId}`, {
      method: 'PUT',
      headers: { Cookie: adminSession.cookie },
      body: {
        customer_id: custNoRefId,
        partner_id: null,
        referrer_name: partnerActive.name,
        referrer_phone: '0909 111 222',
        commission_pct: 10,
        items: [{ item_name: 'Menu', quantity: 20, unit_price: 50000, unit_cost: 25000 }]
      }
    });
    assert.equal(putPhoneRelinkRes.status, 200);
    const afterRelink = db.prepare('SELECT partner_id, commission_amount FROM orders WHERE id = ?').get(ordTempId);
    assert.equal(afterRelink.partner_id, partnerActive.id, 'PUT với partner_id: null và SĐT active partner có khoảng trắng phải tự link partner_id');
    assert.equal(afterRelink.commission_amount, 100000);
  });

  // --------------------------------------------------------------------------
  // 4. HTML INTEGRITY, DUPLICATE IDs, SCRIPT TAGS & LIVE HTTP SSI CHECK
  // --------------------------------------------------------------------------
  await t.test('4. HTML duplicate-ID check, script order, preserved DOM IDs & live SSI GET /', async () => {
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    const modalsHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'partials', 'modals.html'), 'utf8');
    const combinedHtml = indexHtml.includes('<!-- INCLUDE:partials/modals.html -->')
      ? indexHtml.replace('<!-- INCLUDE:partials/modals.html -->', modalsHtml)
      : indexHtml + '\n' + modalsHtml;

    // Kiểm tra zero duplicate IDs trên toàn bộ index.html + modals.html
    const idMatches = [...combinedHtml.matchAll(/\bid\s*=\s*"([^"]+)"/g)].map(m => m[1]);
    const counts = new Map();
    idMatches.forEach(id => counts.set(id, (counts.get(id) || 0) + 1));
    const dupIds = [...counts.entries()].filter(([, cnt]) => cnt > 1).map(([id]) => id);
    assert.deepEqual(dupIds, [], `Phát hiện duplicate DOM IDs: ${dupIds.join(', ')}`);

    // Kiểm tra bảo toàn toàn bộ DOM IDs bắt buộc trong SPEC Section 1
    for (const reqId of [
      'form-order-referrer-name',
      'form-order-referrer-phone',
      'form-order-commission-pct',
      'form-order-commission-amount',
      'order-calc-commission-row',
      'order-calc-commission',
      'cust-referrer-name',
      'cust-referrer-phone',
      'cust-commission-pct',
      'comm-filter-referrer'
    ]) {
      assert.ok(counts.has(reqId), `Thiếu DOM ID bắt buộc #${reqId}`);
    }

    // Kiểm tra index.html nạp /js/referrer-picker.js trước /js/orders.js và /js/customers.js
    const idxPicker = indexHtml.indexOf('/js/referrer-picker.js');
    const idxOrders = indexHtml.indexOf('/js/orders.js');
    const idxCustomers = indexHtml.indexOf('/js/customers.js');
    assert.ok(idxPicker > -1, 'public/index.html phải nạp /js/referrer-picker.js');
    assert.ok(idxPicker < idxOrders && idxPicker < idxCustomers, '/js/referrer-picker.js phải nạp trước orders.js và customers.js');

    // Live HTTP SSI check
    const ssiRes = await request('/');
    assert.equal(ssiRes.status, 200);
    const ssiHtml = await ssiRes.text();
    assert.ok(ssiHtml.includes('/js/referrer-picker.js'), 'GET / phải phục vụ HTML chứa /js/referrer-picker.js');
    assert.ok(ssiHtml.includes('id="form-order-referrer-name"'), 'GET / phải chứa #form-order-referrer-name sau SSI');

    const jsRes = await request('/js/referrer-picker.js');
    assert.equal(jsRes.status, 200, 'GET /js/referrer-picker.js phải trả về 200');
  });

  // --------------------------------------------------------------------------
  // 5. FRONTEND NODE:VM VERIFICATION (ReferrerPicker, orders.js, customers.js, app.js)
  // --------------------------------------------------------------------------
  await t.test('5. node:vm UI tests: selection, 0% partner rule, manual entry, edit/copy fixed amount, customer switch & keyboard', async () => {
    const env = createVmDomEnvironment();
    const { vmContext, doc, win, Event, fetchCalls, setFetchHandler } = env;
    const App = vmContext.App;
    const ReferrerPicker = vmContext.ReferrerPicker;
    assert.ok(ReferrerPicker, 'window.ReferrerPicker phải tồn tại');

    const mockReferrers = [
      {
        partner_id: 'pt_vm_1',
        name: 'Đối Tác Minh VM',
        phone: '0909111222',
        bank_info: 'VCB 123456',
        company_name: 'Minh Agency',
        commission_pct: 12,
        source: 'PARTNER'
      },
      {
        partner_id: 'pt_vm_zero',
        name: 'Đối Tác Zero Pct',
        phone: '',
        bank_info: 'ACB 99887766',
        company_name: 'Zero Co',
        commission_pct: 0,
        source: 'PARTNER'
      },
      {
        partner_id: null,
        name: 'Chị Lan Khách Cũ',
        phone: '0988111333',
        bank_info: '',
        company_name: '',
        commission_pct: 0,
        source: 'CUSTOMER'
      }
    ];

    const mockCustomers = [
      {
        id: 'c_no_ref',
        code: 'KH001',
        name: 'Công Ty Không NGT',
        phone: '0901000001',
        address: 'Q1, HCM',
        referrer_name: '',
        referrer_phone: '',
        default_commission_pct: 0,
        contacts: []
      },
      {
        id: 'c_with_ref',
        code: 'KH002',
        name: 'Công Ty Có NGT',
        phone: '0901000002',
        address: 'Q3, HCM',
        referrer_name: 'Anh Bảo Mặc Định',
        referrer_phone: '0912999888',
        default_commission_pct: 7,
        contacts: []
      }
    ];

    const mockFixedOrder = {
      id: 'ord_vm_fixed',
      code: 'DH_VM_001',
      type: 'ORDER',
      customer_id: 'c_no_ref',
      status: 'ORDER_CONFIRMED',
      vat_rate: 8,
      discount_amount: 0,
      shipping_fee: 200000,
      shipping_payer: 'CUSTOMER',
      total_selling: 1280000, // item subtotal 1,000,000 + VAT 80,000 + ship 200,000
      partner_id: 'pt_vm_1',
      referrer_name: 'Đối Tác Minh VM',
      referrer_phone: '0909111222',
      commission_pct: 5,
      commission_amount: 180000, // cố định khác 5% * 1,000,000 = 50,000
      items: [
        { item_name: 'In Catalogue', quantity: 100, unit: 'cuốn', unit_cost: 5000, unit_price: 10000, specs: 'C150' }
      ]
    };

    const mockZeroPctFixedOrder = {
      ...mockFixedOrder,
      id: 'ord_vm_zero_fixed',
      code: 'DH_VM_002',
      partner_id: null,
      referrer_name: 'Anh Cố Định 0%',
      referrer_phone: '0933444555',
      commission_pct: 0,
      commission_amount: 220000
    };

    setFetchHandler(async (url) => {
      if (url === '/api/settings') {
        return { ok: true, status: 200, json: async () => ({ company_name: 'IN TIA CHỚP', default_referrer_commission_pct: 6 }) };
      }
      if (url === '/api/customers') {
        return { ok: true, status: 200, json: async () => mockCustomers };
      }
      if (url === '/api/tier-policy-status') {
        return { ok: true, status: 200, json: async () => ({ enabled: false }) };
      }
      if (url === '/api/referrers') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            default_referrer_commission_pct: 6,
            default_partner_commission_pct: 8,
            referrers: mockReferrers
          })
        };
      }
      if (url === '/api/orders/ord_vm_fixed') {
        return { ok: true, status: 200, json: async () => mockFixedOrder };
      }
      if (url === '/api/orders/ord_vm_zero_fixed') {
        return { ok: true, status: 200, json: async () => mockZeroPctFixedOrder };
      }
      if (url === '/api/orders') {
        return { ok: true, status: 200, json: async () => ({ success: true, id: 'ord_created_vm', code: 'DH_NEW_VM' }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    App.bindEvents();
    App.setupShortcuts();
    await App.loadInitialData();
    assert.ok(Array.isArray(App.state.referrers) && App.state.referrers.length === 3, 'loadInitialData phải nạp App.state.referrers');

    // --- 5a. Mở Modal Tạo Đơn & chọn PARTNER có 12% HH ---
    App.openNewOrderModal();
    const orderModal = doc.getElementById('modal-order');
    const refNameEl = doc.getElementById('form-order-referrer-name');
    const refPhoneEl = doc.getElementById('form-order-referrer-phone');
    const commPctEl = doc.getElementById('form-order-commission-pct');
    const commAmtEl = doc.getElementById('form-order-commission-amount');
    const calcCommRow = doc.getElementById('order-calc-commission-row');
    const calcCommEl = doc.getElementById('order-calc-commission');

    // Thiết lập 1 dòng sản phẩm 100 x 10,000 = 1,000,000 đ
    const itemRow = doc.querySelector('.order-item-row');
    assert.ok(itemRow);
    itemRow.querySelector('.item-name').value = 'Tờ rơi A4';
    itemRow.querySelector('.item-qty').value = '100';
    itemRow.querySelector('.item-price').value = '10000';
    App.calculateOrderTotals();

    const getOrderPickerDropdown = () => {
      const wrap = refNameEl.closest('.rp-wrap') || refNameEl.parentNode?.parentNode;
      return wrap ? wrap.querySelector('.rp-dropdown') : doc.querySelector('.rp-dropdown');
    };

    // Focus mở dropdown của ReferrerPicker trong #modal-order
    refNameEl.focus();
    const dropdown = getOrderPickerDropdown();
    assert.ok(dropdown && dropdown.classList.contains('open'), 'Focus vào #form-order-referrer-name phải mở dropdown ReferrerPicker');

    const pickItemByText = (dd, substr) => {
      const items = dd.querySelectorAll('.rp-item, [data-idx]');
      const target = items.find(el => el.textContent.includes(substr) && !el.textContent.includes('Sử dụng tên mới'));
      assert.ok(target, `Phải tìm thấy item chứa "${substr}" trong dropdown`);
      target.dispatchEvent(new Event('mousedown', { bubbles: true, target }));
      if (dd.classList.contains('open')) {
        target.dispatchEvent(new Event('click', { bubbles: true, target }));
      }
    };

    // Chọn Đối Tác Minh VM (12%)
    pickItemByText(dropdown, 'Đối Tác Minh VM');
    assert.equal(refNameEl.value, 'Đối Tác Minh VM');
    assert.equal(refPhoneEl.value, '0909111222');
    assert.equal(Number(commPctEl.value), 12);
    assert.equal(App._selectedReferrerPartnerId, 'pt_vm_1');
    assert.equal(Number(commAmtEl.value), 120000);
    assert.equal(calcCommRow.style.display, 'flex');
    assert.ok(calcCommEl.textContent.includes('120.000'), 'Phải cập nhật #order-calc-commission');

    // Chọn Đối Tác Zero Pct (0% + fallback SĐT sang bank_info) -> KHÔNG được ghi đè 0% bằng default 6%!
    refNameEl.focus();
    pickItemByText(dropdown, 'Đối Tác Zero Pct');
    assert.equal(refNameEl.value, 'Đối Tác Zero Pct');
    assert.equal(refPhoneEl.value, 'ACB 99887766', 'Partner không có phone phải lấy bank_info');
    assert.equal(Number(commPctEl.value), 0, 'PARTNER có 0% HH phải giữ nguyên 0%, không thay bằng default_referrer_commission_pct');
    assert.equal(App._selectedReferrerPartnerId, 'pt_vm_zero');

    // Chọn non-partner (Chị Lan Khách Cũ, commission_pct: 0) -> fallback sang default_referrer_commission_pct (6%)
    refNameEl.focus();
    pickItemByText(dropdown, 'Chị Lan Khách Cũ');
    assert.equal(refNameEl.value, 'Chị Lan Khách Cũ');
    assert.equal(refPhoneEl.value, '0988111333');
    assert.equal(Number(commPctEl.value), 6, 'Non-partner có commission_pct <= 0 phải fallback sang default_referrer_commission_pct');
    assert.equal(App._selectedReferrerPartnerId, null);

    // --- 5b. Flip-up positioning khi nằm gần đáy viewport ---
    const refInputWrap = refNameEl.closest('.rp-input-wrap') || refNameEl;
    refInputWrap._rect = { top: 730, bottom: 766, left: 40, right: 340, width: 300, height: 36 };
    refNameEl.focus();
    const isFlippedUp = dropdown.classList.contains('open-up') || dropdown.style.position === 'fixed';
    assert.ok(isFlippedUp, 'Dropdown gần đáy viewport phải bật open-up hoặc position:fixed để không bị cắt');
    refInputWrap._rect = { top: 100, bottom: 136, left: 40, right: 340, width: 300, height: 36 };

    // --- 5c. Keyboard Escape, Tab, Blur, closeModals & Enter khi dropdown đang mở (Regression BUG-2) ---
    refNameEl.value = 'Tên Đang Gõ Dở';
    refNameEl.dispatchEvent(new Event('input', { bubbles: true, target: refNameEl }));
    assert.ok(dropdown.classList.contains('open'));

    const escEvt = new Event('keydown', { bubbles: true, key: 'Escape', target: refNameEl });
    refNameEl.dispatchEvent(escEvt);
    assert.equal(dropdown.classList.contains('open'), false, 'Escape phải đóng dropdown ReferrerPicker');
    assert.equal(refNameEl.value, 'Tên Đang Gõ Dở', 'Escape không được xóa chữ người dùng đã nhập');
    assert.equal(orderModal.classList.contains('active'), true, 'Escape khi dropdown đang mở KHÔNG được đóng #modal-order');

    // Escape lần 2 khi dropdown đã đóng -> đóng modal bình thường
    const escModalEvt = new Event('keydown', { bubbles: true, key: 'Escape', target: refNameEl });
    refNameEl.dispatchEvent(escModalEvt);
    assert.equal(orderModal.classList.contains('active'), false, 'Escape lần 2 sau khi dropdown đã đóng phải đóng #modal-order');
    orderModal.classList.add('active');

    // Tab đóng dropdown mà không xóa text đã nhập
    refNameEl.focus();
    refNameEl.value = 'Chị Mai Tab';
    refNameEl.dispatchEvent(new Event('input', { bubbles: true, target: refNameEl }));
    assert.equal(dropdown.classList.contains('open'), true);
    refNameEl.dispatchEvent(new Event('keydown', { bubbles: true, key: 'Tab', target: refNameEl }));
    assert.equal(dropdown.classList.contains('open'), false, 'Tab phải đóng dropdown ReferrerPicker');
    assert.equal(refNameEl.value, 'Chị Mai Tab', 'Tab không được xóa chữ đã nhập');

    // Blur (focus ra ngoài wrap) đóng dropdown mà không xóa text đã nhập
    refNameEl.focus();
    refNameEl.value = 'Chị Mai Blur';
    refNameEl.dispatchEvent(new Event('input', { bubbles: true, target: refNameEl }));
    assert.equal(dropdown.classList.contains('open'), true);
    refNameEl.blur();
    await new Promise(r => setTimeout(r, 5));
    assert.equal(dropdown.classList.contains('open'), false, 'Blur ra ngoài phải đóng dropdown ReferrerPicker');
    assert.equal(refNameEl.value, 'Chị Mai Blur', 'Blur không được xóa chữ đã nhập');

    // App.closeModals() đóng luôn dropdown đang mở
    refNameEl.focus();
    assert.equal(dropdown.classList.contains('open'), true);
    App.closeModals();
    assert.equal(dropdown.classList.contains('open'), false, 'App.closeModals() phải đóng dropdown ReferrerPicker');
    assert.equal(orderModal.classList.contains('active'), false);
    orderModal.classList.add('active');

    // Enter khi dropdown đang mở KHÔNG được submit form (defaultPrevented === true)
    let saveOrderCalled = false;
    const origSaveOrder = App.saveOrder;
    App.saveOrder = async () => { saveOrderCalled = true; };
    refNameEl.focus();
    refNameEl.value = 'Người Mới Chưa Có Trong List';
    refNameEl.dispatchEvent(new Event('input', { bubbles: true, target: refNameEl }));
    const enterEvt = new Event('keydown', { bubbles: true, key: 'Enter', target: refNameEl });
    refNameEl.dispatchEvent(enterEvt);
    assert.equal(enterEvt.defaultPrevented, true, 'Enter trong dropdown phải gọi preventDefault để không submit #order-form');
    assert.equal(saveOrderCalled, false);
    assert.equal(refNameEl.value, 'Người Mới Chưa Có Trong List');
    App.saveOrder = origSaveOrder;

    // --- 5d. Nhập tay tên/SĐT mới -> xóa _selectedReferrerPartnerId, giữ nguyên khi blur/click-outside & đổi KH ---
    refNameEl.focus();
    pickItemByText(dropdown, 'Đối Tác Minh VM');
    assert.equal(App._selectedReferrerPartnerId, 'pt_vm_1');

    // Sửa tay tên NGT -> phải xóa _selectedReferrerPartnerId
    refNameEl.value = 'Anh Hùng Nhập Tay';
    refNameEl.dispatchEvent(new Event('input', { bubbles: true, target: refNameEl }));
    assert.equal(App._selectedReferrerPartnerId, null, 'Sửa tay tên NGT phải reset _selectedReferrerPartnerId về null');

    // Blur & click ngoài dropdown -> KHÔNG được xóa chữ đã nhập
    refNameEl.blur();
    doc.dispatchEvent(new Event('mousedown', { bubbles: true, target: doc.body }));
    assert.equal(refNameEl.value, 'Anh Hùng Nhập Tay', 'Blur và click-outside không được xóa text tự nhập');

    // Chọn khách hàng KHÔNG có NGT mặc định -> KHÔNG được xóa NGT người dùng vừa nhập!
    refPhoneEl.value = '0905123456';
    refPhoneEl.dispatchEvent(new Event('input', { bubbles: true, target: refPhoneEl }));
    commPctEl.value = '8';
    commPctEl.dispatchEvent(new Event('input', { bubbles: true, target: commPctEl }));
    doc.getElementById('form-order-customer').value = 'c_no_ref';
    App.onCustomerSelected('c_no_ref');
    assert.equal(refNameEl.value, 'Anh Hùng Nhập Tay', 'onCustomerSelected() không được ghi đè xóa NGT đã nhập tay');
    assert.equal(refPhoneEl.value, '0905123456');
    assert.equal(Number(commPctEl.value), 8);

    // Khi mở đơn mới tinh (chưa đụng tay vào NGT), chọn khách hàng CÓ NGT mặc định -> tự điền từ khách
    App.openNewOrderModal();
    doc.getElementById('form-order-customer').value = 'c_with_ref';
    App.onCustomerSelected('c_with_ref');
    assert.equal(refNameEl.value, 'Anh Bảo Mặc Định');
    assert.equal(refPhoneEl.value, '0912999888');
    assert.equal(Number(commPctEl.value), 7);
    assert.equal(App._selectedReferrerPartnerId, null);

    // Regression BUG-3: Nhập tay commission_amount cố định khi tên/SĐT/% HH đều trống -> onCustomerSelected(c_with_ref) KHÔNG được ghi đè!
    App.openNewOrderModal();
    assert.equal(refNameEl.value, '');
    assert.equal(refPhoneEl.value, '');
    assert.equal(Number(commPctEl.value), 0);
    commAmtEl.value = '320000';
    commAmtEl.dispatchEvent(new Event('input', { bubbles: true, target: commAmtEl }));
    doc.getElementById('form-order-customer').value = 'c_with_ref';
    App.onCustomerSelected('c_with_ref');
    assert.equal(Number(commAmtEl.value), 320000, 'onCustomerSelected() không được ghi đè commission_amount cố định khi tên/SĐT/% HH đều trống');
    assert.equal(refNameEl.value, '', 'onCustomerSelected() không được tự điền NGT khách hàng đè lên trạng thái đã nhập commission_amount thủ công');

    // --- 5e. Nhập tay commission_amount cố định không bị calculateOrderTotals() ghi đè ---
    commPctEl.value = '0';
    commPctEl.dispatchEvent(new Event('input', { bubbles: true, target: commPctEl }));
    commAmtEl.value = '250000';
    commAmtEl.dispatchEvent(new Event('input', { bubbles: true, target: commAmtEl }));
    doc.activeElement = doc.body; // Focus không còn ở #form-order-commission-amount

    const rNew = doc.querySelector('.order-item-row');
    rNew.querySelector('.item-qty').value = '200';
    rNew.querySelector('.item-price').value = '15000';
    App.calculateOrderTotals();
    assert.equal(Number(commAmtEl.value), 250000, 'calculateOrderTotals() không được ghi đè commission_amount cố định đã nhập tay');
    assert.ok(calcCommEl.textContent.includes('250.000'));

    // --- 5f. saveOrder gửi đầy đủ partner_id & referrer fields và gọi loadReferrers() ---
    doc.getElementById('form-order-customer').value = 'c_no_ref';
    refNameEl.focus();
    pickItemByText(getOrderPickerDropdown(), 'Đối Tác Minh VM');
    doc.querySelector('.order-item-row').querySelector('.item-name').value = 'Sticker VM';
    fetchCalls.length = 0;
    await App.saveOrder();
    const postOrderCall = fetchCalls.find(c => c.url === '/api/orders' && c.opts?.method === 'POST');
    assert.ok(postOrderCall, 'saveOrder phải gọi POST /api/orders');
    const savedBody = JSON.parse(postOrderCall.opts.body);
    assert.equal(savedBody.partner_id, 'pt_vm_1');
    assert.equal(savedBody.referrer_name, 'Đối Tác Minh VM');
    assert.equal(savedBody.commission_pct, 12);
    assert.ok(fetchCalls.some(c => c.url === '/api/referrers'), 'saveOrder phải gọi loadReferrers() sau khi lưu');

    // --- 5g. editOrder() và copyOrder() bảo toàn fixed commission_amount (so sánh item subtotal - discount, KHÔNG dùng total_selling) ---
    await App.editOrder('ord_vm_fixed');
    assert.equal(Number(commAmtEl.value), 180000, 'editOrder() phải giữ nguyên commission_amount cố định (180000) khi khác % * afterDiscount');
    assert.equal(App._selectedReferrerPartnerId, 'pt_vm_1');
    assert.equal(calcCommRow.style.display, 'flex');

    await App.editOrder('ord_vm_zero_fixed');
    assert.equal(Number(commAmtEl.value), 220000, 'editOrder() phải giữ nguyên commission_amount cố định (220000) khi commission_pct = 0');

    await App.copyOrder('ord_vm_fixed');
    assert.equal(Number(commAmtEl.value), 180000, 'copyOrder() phải giữ nguyên commission_amount cố định (180000)');

    // --- 5h. ReferrerPicker.sync() cập nhật trạng thái clear button sau reset ---
    App.openNewOrderModal();
    const wrapAfterReset = refNameEl.closest('.rp-wrap') || refNameEl.parentNode?.parentNode;
    const clearBtn = wrapAfterReset?.querySelector('.rp-clear');
    if (clearBtn) {
      assert.equal(clearBtn.style.display, 'none', 'Sau reset form, ReferrerPicker.sync() phải ẩn nút clear');
    }

    // --- 5i. Modal Khách Hàng (#cust-referrer-name): chọn partner & nhập tay ---
    await App.openNewCustomerModal();
    const custModal = doc.getElementById('modal-customer');
    const custRefNameEl = doc.getElementById('cust-referrer-name');
    const custRefPhoneEl = doc.getElementById('cust-referrer-phone');
    const custCommPctEl = doc.getElementById('cust-commission-pct');

    custRefNameEl.focus();
    const custWrap = custRefNameEl.closest('.rp-wrap') || custRefNameEl.parentNode?.parentNode;
    const custDropdown = custWrap?.querySelector('.rp-dropdown');
    assert.ok(custDropdown && custDropdown.classList.contains('open'), 'Focus #cust-referrer-name phải mở dropdown ReferrerPicker');

    pickItemByText(custDropdown, 'Đối Tác Minh VM');
    assert.equal(custRefNameEl.value, 'Đối Tác Minh VM');
    assert.equal(custRefPhoneEl.value, '0909111222');
    assert.equal(Number(custCommPctEl.value), 12);

    // Chọn Đối Tác Zero Pct trong modal khách hàng -> giữ nguyên 0%
    custRefNameEl.focus();
    pickItemByText(custDropdown, 'Đối Tác Zero Pct');
    assert.equal(Number(custCommPctEl.value), 0, 'Modal KH: PARTNER có 0% phải giữ nguyên 0%');

    // Escape trong modal KH chỉ đóng dropdown, không đóng #modal-customer
    custRefNameEl.focus();
    custRefNameEl.dispatchEvent(new Event('keydown', { bubbles: true, key: 'Escape', target: custRefNameEl }));
    assert.equal(custDropdown.classList.contains('open'), false);
    assert.equal(custModal.classList.contains('active'), true);

    // openEditCustomerModal nạp lại dữ liệu NGT đúng và sync picker
    await App.openEditCustomerModal('c_with_ref');
    assert.equal(custRefNameEl.value, 'Anh Bảo Mặc Định');
    assert.equal(custRefPhoneEl.value, '0912999888');
    assert.equal(Number(custCommPctEl.value), 7);
  });
});
