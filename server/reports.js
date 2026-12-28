/**
 * BÁO CÁO CÔNG NỢ KHÁCH HÀNG • GIẤY ĐỀ NGHỊ THANH TOÁN • THEO DÕI HÓA ĐƠN VAT
 * Mount tại /api/reports (chỉ ADMIN / ACCOUNTANT).
 */
const express = require('express');
const router = express.Router();
const { db } = require('./db');
const { resolveCustomerBankAccount, resolveVietQrBankCode } = require('./bank_accounts');
const { logAudit } = require('./audit');

function buildStatementVietQrBlock(bankOrSettings, { transferContent, amount, primary }) {
  const payAmt = Math.max(0, Math.round(Number(amount) || 0));
  const src = bankOrSettings || {};
  const bankAcc = String(src.account_no ?? src.bank_account ?? '').replace(/\s+/g, '');
  if (payAmt <= 0 || !bankAcc) return '';
  const bankName = src.bank_name || 'Vietcombank';
  const bankCode = src.bank_code || resolveVietQrBankCode(bankName);
  const bankHolder = src.account_holder ?? src.bank_holder ?? src.company_name ?? 'CÔNG TY TNHH TM DV IN TIA CHỚP';
  const qrUrl = `https://img.vietqr.io/image/${encodeURIComponent(bankCode)}-${encodeURIComponent(bankAcc)}-compact2.png?amount=${payAmt}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(bankHolder)}`;
  return `
    <div style="width:150px;flex-shrink:0;text-align:center;border:1px solid #cbd5e1;border-radius:8px;padding:6px;background:#fff;">
      <img src="${esc(qrUrl)}" alt="VietQR" style="width:134px;height:auto;display:block;margin:0 auto;">
      <div style="font-size:8pt;font-weight:700;color:${esc(primary || '#0284c7')};margin-top:3px;">QUÉT MÃ VIETQR</div>
      <div style="font-size:7.5pt;color:#475569;">${esc(transferContent)}</div>
    </div>
  `;
}

// ---------- Schema ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS report_templates (
    customer_id TEXT PRIMARY KEY, -- 'DEFAULT' hoặc id khách hàng
    config TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);
if (!db.prepare('PRAGMA table_info(orders)').all().some(c => c.name === 'vat_invoice_no')) {
  db.exec('ALTER TABLE orders ADD COLUMN vat_invoice_no TEXT');
}

// ---------- Template ----------
const COLUMN_DEFS = {
  stt:        { label: 'STT', align: 'center' },
  code:       { label: 'Mã đơn', align: 'left' },
  date:       { label: 'Ngày đặt', align: 'center' },
  orderer:    { label: 'Người đặt', align: 'left' },
  description:{ label: 'Nội dung', align: 'left' },
  total:      { label: 'Tổng tiền', align: 'right', money: true },
  vat:        { label: 'Trong đó VAT', align: 'right', money: true },
  paid:       { label: 'Đã thanh toán', align: 'right', money: true },
  remaining:  { label: 'Còn nợ', align: 'right', money: true },
  vat_invoice:{ label: 'Số HĐ VAT', align: 'center' },
};

const ITEM_COLUMN_DEFS = {
  stt:         { label: 'STT', align: 'center' },
  code:        { label: 'Mã đơn', align: 'left' },
  date:        { label: 'Ngày đặt', align: 'center' },
  orderer:     { label: 'Người đặt', align: 'left' },
  item_name:   { label: 'Tên hàng / Quy cách', align: 'left' },
  unit:        { label: 'ĐVT', align: 'center' },
  quantity:    { label: 'SL', align: 'right', number: true },
  unit_price:  { label: 'Đơn giá', align: 'right', money: true },
  item_total:  { label: 'Thành tiền', align: 'right', money: true },
  vat_invoice: { label: 'Số HĐ VAT', align: 'center' },
};
const ITEM_COLUMNS = ['stt', 'code', 'date', 'orderer', 'item_name', 'unit', 'quantity', 'unit_price', 'item_total', 'vat_invoice'];
const ITEM_SHARED_OPTIONAL = new Set(['stt', 'code', 'date', 'orderer', 'vat_invoice']);
function resolveItemColumns(tpl) {
  const allowed = new Set(Array.isArray(tpl?.columns) ? tpl.columns : DEFAULT_TEMPLATE.columns);
  return ITEM_COLUMNS.filter(c => !ITEM_SHARED_OPTIONAL.has(c) || allowed.has(c));
}

const DEFAULT_TEMPLATE = {
  title: 'BẢNG ĐỐI CHIẾU CÔNG NỢ',
  note: '',
  columns: ['stt', 'code', 'date', 'orderer', 'description', 'total', 'paid', 'remaining', 'vat_invoice'],
  include_paid: false,
  show_signature: true,
  signature_left: 'Đại diện khách hàng',
  signature_right: 'Đại diện công ty',
  bank_info: '',
  footer_note: '',
  pr_intro: 'Căn cứ vào các đơn hàng đã giao, chúng tôi trân trọng đề nghị Quý khách hàng thanh toán khoản công nợ sau:',
  pr_deadline_days: 7,
};

function getTemplate(customerId) {
  const base = { ...DEFAULT_TEMPLATE };
  const def = db.prepare("SELECT config FROM report_templates WHERE customer_id = 'DEFAULT'").get();
  if (def) Object.assign(base, safeJson(def.config));
  let custom = false;
  if (customerId && customerId !== 'DEFAULT') {
    const row = db.prepare('SELECT config FROM report_templates WHERE customer_id = ?').get(customerId);
    if (row) { Object.assign(base, safeJson(row.config)); custom = true; }
  }
  base.columns = (base.columns || []).filter(c => COLUMN_DEFS[c]);
  if (!base.columns.length) base.columns = DEFAULT_TEMPLATE.columns;
  return { tpl: base, custom };
}
function safeJson(s) { try { return JSON.parse(s) || {}; } catch { return {}; } }

router.get('/template/:customerId', (req, res) => {
  const { tpl, custom } = getTemplate(req.params.customerId);
  res.json({ tpl, custom, columnDefs: COLUMN_DEFS });
});

router.put('/template/:customerId', (req, res) => {
  const b = req.body || {};
  const cfg = {};
  Object.keys(DEFAULT_TEMPLATE).forEach(k => { if (b[k] !== undefined) cfg[k] = b[k]; });
  if (Array.isArray(cfg.columns)) cfg.columns = cfg.columns.filter(c => COLUMN_DEFS[c]);
  db.prepare(`INSERT INTO report_templates (customer_id, config, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(customer_id) DO UPDATE SET config = excluded.config, updated_at = CURRENT_TIMESTAMP`)
    .run(req.params.customerId, JSON.stringify(cfg));
  res.json({ ok: true });
});

router.delete('/template/:customerId', (req, res) => {
  if (req.params.customerId === 'DEFAULT') return res.status(400).json({ error: 'Không thể xóa template mặc định' });
  db.prepare('DELETE FROM report_templates WHERE customer_id = ?').run(req.params.customerId);
  res.json({ ok: true });
});

// ---------- Dữ liệu công nợ ----------
function loadDebt(customerId, from, to, includePaid, itemDetail = false) {
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) return null;
  let sql = `SELECT o.*, ct.name AS contact_name, ct.phone AS contact_phone
    FROM orders o
    LEFT JOIN customer_contacts ct ON o.contact_id = ct.id
    WHERE o.customer_id = ? AND o.type = 'ORDER' AND o.status != 'CANCELLED'`;
  const params = [customerId];
  // Bảng công nợ & Giấy đề nghị thanh toán chỉ lấy các đơn chưa thanh toán (còn nợ > 0)
  sql += " AND o.payment_status != 'PAID' AND COALESCE(o.remaining_amount, 0) > 0";
  if (from) { sql += ' AND date(o.created_at) >= date(?)'; params.push(from); }
  if (to) { sql += ' AND date(o.created_at) <= date(?)'; params.push(to); }
  sql += ' ORDER BY o.created_at ASC';
  const orders = db.prepare(sql).all(...params);
  const itemStmt = db.prepare('SELECT item_name, size, specs, quantity, unit, unit_price, total_price FROM order_items WHERE order_id = ?');

  const formatOrderer = o => {
    const n = o.contact_name || o.recipient_name || '';
    const p = o.contact_phone || o.recipient_phone || '';
    return n ? (p ? `${n} (${p})` : n) : '—';
  };

  if (itemDetail) {
    const rows = [];
    let stt = 0;
    const totals = { total: 0, vat: 0, paid: 0, remaining: 0, items_total: 0 };
    for (const o of orders) {
      const items = itemStmt.all(o.id);
      const oTotal = o.total_selling || 0;
      const oRemaining = o.remaining_amount || 0;
      totals.total += oTotal;
      totals.vat += o.vat_amount || 0;
      totals.paid += Math.max(0, oTotal - oRemaining);
      totals.remaining += oRemaining;

      const orderer = formatOrderer(o);
      const vatInv = o.vat_rate > 0 ? (o.vat_invoice_no || 'Chưa xuất') : '—';
      if (items.length === 0) {
        rows.push({
          stt: ++stt, id: o.id, code: o.code, date: o.created_at, orderer,
          item_name: o.notes || 'Đơn hàng in ấn', unit: 'đơn', quantity: 1,
          unit_price: oTotal, item_total: oTotal, vat_invoice: vatInv
        });
        totals.items_total += oTotal;
      } else {
        for (const it of items) {
          const detailParts = [it.item_name];
          if (it.size && !String(it.item_name || '').includes(it.size)) detailParts.push(it.size);
          if (it.specs) detailParts.push(it.specs);
          const lineTotal = Number(it.total_price) || 0;
          totals.items_total += lineTotal;
          rows.push({
            stt: ++stt, id: o.id, code: o.code, date: o.created_at, orderer,
            item_name: detailParts.join(' — '),
            unit: it.unit || 'cái',
            quantity: Number(it.quantity) || 0,
            unit_price: Number(it.unit_price) || 0,
            item_total: lineTotal,
            vat_invoice: vatInv
          });
        }
      }
    }
    return { customer, rows, totals, order_count: orders.length, item_detail: true };
  }

  const rows = orders.map((o, i) => {
    const items = itemStmt.all(o.id);
    const total = o.total_selling || 0;
    const remaining = o.remaining_amount || 0;
    return {
      stt: i + 1, id: o.id, code: o.code, date: o.created_at, orderer: formatOrderer(o),
      description: items.map(it => `${it.item_name} (${it.quantity} ${it.unit || ''})`.replace(' )', ')')).join('; '),
      total, vat: o.vat_amount || 0, paid: Math.max(0, total - remaining), remaining,
      vat_invoice: o.vat_rate > 0 ? (o.vat_invoice_no || 'Chưa xuất') : '—',
    };
  });
  const totals = rows.reduce((a, r) => ({
    total: a.total + r.total, vat: a.vat + r.vat, paid: a.paid + r.paid, remaining: a.remaining + r.remaining,
  }), { total: 0, vat: 0, paid: 0, remaining: 0 });
  return { customer, rows, totals, order_count: orders.length, item_detail: false };
}

// ---------- Render helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = n => new Intl.NumberFormat('vi-VN').format(Math.round(n || 0));
const fmtDate = d => { if (!d) return ''; const x = new Date(String(d).replace(' ', 'T') + (String(d).length <= 10 ? '' : 'Z')); return isNaN(x) ? String(d) : x.toLocaleDateString('vi-VN'); };
const nl2br = s => esc(s).replace(/\n/g, '<br>');

function getSettings() {
  const o = {};
  db.prepare('SELECT key, value FROM settings').all().forEach(r => { o[r.key] = r.value; });
  return o;
}

function companyHeader(S) {
  const C = S.primary_color || '#0284c7';
  return `<div class="hd" style="border-bottom:2px solid ${C}">
    <img src="/assets/logo.png" style="height:55px">
    <div><div style="font-size:16pt;font-weight:700;color:${C}">${esc(S.company_name || 'CÔNG TY IN TIA CHỚP')}</div>
    <div style="font-weight:700;font-size:9pt">${esc(S.company_slogan || '')}</div>
    <div style="font-size:9pt;color:#555">Hotline: ${esc(S.company_hotline || '')} • Email: ${esc(S.company_email || '')}</div>
    ${S.company_address ? `<div style="font-size:9pt;color:#555">Địa chỉ: ${esc(S.company_address)}${S.company_tax_code ? ' • MST: ' + esc(S.company_tax_code) : ''}</div>` : ''}</div></div>`;
}

function tableHtml(data, tpl, S) {
  const C = S.primary_color || '#0284c7';
  const defs = data.item_detail ? ITEM_COLUMN_DEFS : COLUMN_DEFS;
  const cols = data.item_detail ? resolveItemColumns(tpl) : tpl.columns;
  const head = cols.map(c => `<th style="text-align:${defs[c].align}">${defs[c].label}</th>`).join('');
  const body = data.rows.map(r => '<tr>' + cols.map(c => {
    const v = c === 'date' ? fmtDate(r.date) : (defs[c].money || defs[c].number) ? money(r[c]) : esc(r[c]);
    const ws = (c === 'description' || c === 'item_name') ? ';white-space:pre-line' : '';
    return `<td style="text-align:${defs[c].align}${ws}">${v}</td>`;
  }).join('') + '</tr>').join('');
  const sumCols = data.item_detail ? ['item_total'] : ['total', 'vat', 'paid', 'remaining'];
  const first = cols.findIndex(c => sumCols.includes(c));
  const foot = first < 0 ? '' : `<tr style="font-weight:700;background:#f1f5f9"><td colspan="${first}" style="text-align:right">TỔNG CỘNG</td>` +
    cols.slice(first).map(c => `<td style="text-align:right">${sumCols.includes(c) ? money(c === 'item_total' ? data.totals.items_total : data.totals[c]) : ''}</td>`).join('') + '</tr>';
  return `<table class="tb"><thead><tr style="background:${C};color:#fff">${head}</tr></thead><tbody>${body}${foot}</tbody></table>`;
}

function signatures(tpl) {
  if (!tpl.show_signature) return '';
  const S = getSettings();
  const sigImg = S.sign_company_image
    ? `<div style="margin:6px 0 2px; height:64px; display:flex; align-items:center; justify-content:center;"><img src="${esc(S.sign_company_image)}" alt="Chữ ký" style="max-height:62px; max-width:170px; object-fit:contain;"></div>`
    : `<div style="height:64px;"></div>`;
  const sigName = S.sign_company_name ? `<div style="font-weight:700; margin-top:2px;">${esc(S.sign_company_name)}</div>` : '';
  return `<div class="sig"><div><b>${esc(tpl.signature_left)}</b><br><i>(Ký, ghi rõ họ tên)</i><div style="height:64px;"></div></div>
    <div><b>${esc(tpl.signature_right)}</b><br><i>(Ký, ghi rõ họ tên, đóng dấu)</i>${sigImg}${sigName}</div></div>`;
}

const PAGE_CSS = `
  body{font-family:'Times New Roman',serif;color:#111;margin:24px;font-size:11pt}
  .hd{display:flex;gap:14px;align-items:center;padding-bottom:10px;margin-bottom:14px}
  h1{text-align:center;font-size:16pt;margin:10px 0 4px}
  .tb{width:100%;border-collapse:collapse;margin:10px 0;font-size:10pt}
  .tb th,.tb td{border:1px solid #444;padding:5px 6px;vertical-align:top}
  .sig{display:flex;justify-content:space-around;text-align:center;margin-top:36px;min-height:110px}
  @media print{body{margin:10mm}}`;

function wrapHtml(title, inner, autoPrint) {
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><title>${esc(title)}</title>
  <style>${PAGE_CSS}</style></head><body>${inner}${autoPrint ? '<script>window.onload=()=>setTimeout(()=>window.print(),400)</script>' : ''}</body></html>`;
}

function customerBlock(c) {
  return `<div style="margin:8px 0"><div><b>Khách hàng:</b> ${esc(c.name)} ${c.code ? `(${esc(c.code)})` : ''}</div>
    ${c.tax_company ? `<div><b>Đơn vị:</b> ${esc(c.tax_company)}${c.tax_code ? ' • MST: ' + esc(c.tax_code) : ''}</div>` : ''}
    ${c.address ? `<div><b>Địa chỉ:</b> ${esc(c.address)}</div>` : ''}</div>`;
}

function periodText(from, to) {
  if (!from && !to) return 'Tính đến ngày ' + new Date().toLocaleDateString('vi-VN');
  return `Kỳ: ${from ? fmtDate(from) : '...'} - ${to ? fmtDate(to) : '...'}`;
}

function parseQuery(req) {
  const { customer_id, from, to } = req.query;
  const { tpl, custom } = getTemplate(customer_id);
  const includePaid = false;
  const itemDetail = req.query.item_detail === '1';
  return { customer_id, from, to, tpl, custom, includePaid, itemDetail };
}

function formatBankDetailsHtml(bank) {
  if (!bank || !bank.account_no) return '';
  return `Ngân hàng: <b>${esc(bank.bank_name)}</b> • Số TK: <b>${esc(bank.account_no)}</b> • Chủ TK: <b>${esc(bank.account_holder)}</b>${bank.branch ? ` • Chi nhánh: ${esc(bank.branch)}` : ''}`;
}

function formatBankDetailsText(bank) {
  if (!bank || !bank.account_no) return '';
  return `Ngân hàng: ${bank.bank_name} • Số TK: ${bank.account_no} • Chủ TK: ${bank.account_holder}${bank.branch ? ` • Chi nhánh: ${bank.branch}` : ''}`;
}

function debtReportHtml(data, q, S) {
  const { tpl } = q;
  const bank = resolveCustomerBankAccount(data.customer);
  const useCustomBankInfo = !bank.is_customer_specific && q.custom === true && String(tpl.bank_info || '').trim();
  const bankDetailsHtml = useCustomBankInfo ? nl2br(tpl.bank_info) : formatBankDetailsHtml(bank);
  const transferContent = 'TT ' + (data.customer.code || 'CONGNO');
  const qrBlock = (data.totals.remaining > 0 && bank.account_no)
    ? buildStatementVietQrBlock(bank, { transferContent, amount: data.totals.remaining, primary: S.primary_color || '#0284c7' })
    : '';
  const summaryLines = data.item_detail ? `
    <div style="margin-bottom:6px;font-size:10.5pt;">
      <span>Tổng tiền hàng: <b>${money(data.totals.items_total)} đồng</b></span>
      ${data.totals.vat > 0 ? ` • <span>Thuế VAT: <b>${money(data.totals.vat)} đồng</b></span>` : ''}
      • <span>Tổng giá trị đơn: <b>${money(data.totals.total)} đồng</b></span>
      ${data.totals.paid > 0 ? ` • <span>Đã thanh toán: <b>${money(data.totals.paid)} đồng</b></span>` : ''}
    </div>` : '';
  return companyHeader(S) + `<h1>${esc(tpl.title)}${data.item_detail ? ' (CHI TIẾT MÓN HÀNG)' : ''}</h1>
    <div style="text-align:center;font-size:10pt">${esc(periodText(q.from, q.to))}</div>
    ${customerBlock(data.customer)}
    ${tpl.note ? `<div style="margin:6px 0">${nl2br(tpl.note)}</div>` : ''}
    ${tableHtml(data, tpl, S)}
    ${summaryLines}
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-top:8px;page-break-inside:avoid;">
      <div style="flex:1;min-width:0;">
        <div><b>Tổng công nợ còn phải thanh toán: ${money(data.totals.remaining)} đồng</b><br><i>Bằng chữ: ${moneyToWords(data.totals.remaining)}</i></div>
        ${bankDetailsHtml ? `<div style="margin-top:8px"><b>Thông tin thanh toán:</b><br>${bankDetailsHtml}</div>` : ''}
        ${tpl.footer_note ? `<div style="margin-top:8px;font-size:10pt">${nl2br(tpl.footer_note)}</div>` : ''}
      </div>
      ${qrBlock}
    </div>
    ${signatures(tpl)}`;
}

// ---------- Báo cáo công nợ: json | xls | html(in/PDF) ----------
router.get('/debt', async (req, res) => {
  const q = parseQuery(req);
  if (!q.customer_id) return res.status(400).json({ error: 'Thiếu customer_id' });
  const data = loadDebt(q.customer_id, q.from, q.to, q.includePaid, q.itemDetail);
  if (!data) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
  const S = getSettings();
  const fmt = req.query.format || 'json';
  if (fmt === 'json') {
    const outTpl = q.itemDetail ? { ...q.tpl, columns: resolveItemColumns(q.tpl) } : q.tpl;
    const outDefs = q.itemDetail ? ITEM_COLUMN_DEFS : COLUMN_DEFS;
    const resolved_bank_account = resolveCustomerBankAccount(data.customer);
    return res.json({ ...data, tpl: outTpl, custom: q.custom, columnDefs: outDefs, resolved_bank_account });
  }
  if (fmt === 'xlsx' || fmt === 'xls') {
    try {
      const buf = await buildXlsx(data, q, S);
      const safe = (data.customer.code || data.customer.name).replace(/[^\w-]+/g, '_');
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="CongNo_${q.itemDetail ? 'ChiTiet_' : ''}${safe}_${new Date().toISOString().slice(0, 10)}.xlsx"`);
      return res.send(Buffer.from(buf));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }
  res.type('html').send(wrapHtml(q.tpl.title, debtReportHtml(data, q, S), true)); // PDF: chọn "Lưu dạng PDF" trong hộp thoại in
});

async function buildXlsx(data, q, S) {
  const ExcelJS = require('exceljs');
  const { tpl } = q;
  const defs = data.item_detail ? ITEM_COLUMN_DEFS : COLUMN_DEFS;
  const cols = data.item_detail ? resolveItemColumns(tpl) : tpl.columns;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(data.item_detail ? 'Công nợ chi tiết' : 'Công nợ');
  const n = cols.length;
  const C = (S.primary_color || '#0284c7').replace('#', '').toUpperCase().padStart(6, '0');
  const widths = { stt: 6, code: 18, date: 12, orderer: 22, description: 45, item_name: 40, unit: 10, quantity: 10, unit_price: 14, item_total: 16, total: 16, vat: 16, paid: 16, remaining: 16, vat_invoice: 14 };
  ws.columns = cols.map(c => ({ width: widths[c] || 14 }));
  const merged = (text, font, height) => {
    const r = ws.addRow([text]);
    ws.mergeCells(r.number, 1, r.number, n);
    r.getCell(1).font = font;
    r.getCell(1).alignment = { wrapText: true, vertical: 'middle', horizontal: font.center ? 'center' : 'left' };
    if (height) r.height = height;
    return r;
  };
  merged(S.company_name || 'CÔNG TY IN TIA CHỚP', { bold: true, size: 14, color: { argb: 'FF' + C } });
  if (S.company_slogan) merged(S.company_slogan, { bold: true, size: 10 });
  const contact = [S.company_address, S.company_tax_code && 'MST: ' + S.company_tax_code, S.company_hotline && 'Hotline: ' + S.company_hotline].filter(Boolean).join(' • ');
  if (contact) merged(contact, { size: 9, color: { argb: 'FF555555' } });
  ws.addRow([]);
  merged(tpl.title, { bold: true, size: 16, center: true }, 26);
  merged(periodText(q.from, q.to), { italic: true, size: 10, center: true });
  const c = data.customer;
  merged(`Khách hàng: ${c.name}${c.code ? ' (' + c.code + ')' : ''}${c.tax_code ? ' • MST: ' + c.tax_code : ''}`, { bold: true });
  if (c.address) merged('Địa chỉ: ' + c.address, {});
  if (tpl.note) merged(tpl.note, {}, Math.max(18, tpl.note.split('\n').length * 15));
  ws.addRow([]);

  const border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
  const head = ws.addRow(cols.map(k => defs[k].label));
  head.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + C } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = border;
  });
  const fmtMoney = '#,##0';
  data.rows.forEach(r => {
    const row = ws.addRow(cols.map(k => k === 'date' ? fmtDate(r.date) : ((defs[k].money || defs[k].number) ? Number(r[k]) : r[k])));
    row.eachCell((cell, i) => {
      const def = defs[cols[i - 1]];
      cell.border = border;
      cell.alignment = { horizontal: def.align, vertical: 'top', wrapText: true };
      if (def.money || def.number) cell.numFmt = fmtMoney;
    });
  });
  const sumCols = data.item_detail ? ['item_total'] : ['total', 'vat', 'paid', 'remaining'];
  const first = cols.findIndex(k => sumCols.includes(k));
  if (first >= 0) {
    const row = ws.addRow(cols.map((k, i) => i === 0 ? 'TỔNG CỘNG' : (sumCols.includes(k) ? (k === 'item_total' ? data.totals.items_total : data.totals[k]) : '')));
    if (first > 0) ws.mergeCells(row.number, 1, row.number, first);
    row.eachCell((cell, i) => {
      cell.font = { bold: true };
      cell.border = border;
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      if (i > first) { cell.numFmt = fmtMoney; cell.alignment = { horizontal: 'right' }; }
      else cell.alignment = { horizontal: 'right' };
    });
  }
  ws.addRow([]);
  if (data.item_detail) {
    merged(`Tổng tiền hàng: ${money(data.totals.items_total)} đồng | Thuế VAT: ${money(data.totals.vat)} đồng | Tổng đơn: ${money(data.totals.total)} đồng | Đã thanh toán: ${money(data.totals.paid)} đồng`, {});
  }
  merged(`Tổng công nợ còn phải thanh toán: ${money(data.totals.remaining)} đồng`, { bold: true });
  merged('Bằng chữ: ' + moneyToWords(data.totals.remaining), { italic: true });
  const bank = resolveCustomerBankAccount(data.customer);
  const useCustomBankInfo = !bank.is_customer_specific && q.custom === true && String(tpl.bank_info || '').trim();
  const bankText = useCustomBankInfo ? String(tpl.bank_info).trim() : formatBankDetailsText(bank);
  if (bankText) merged('Thông tin thanh toán:\n' + bankText, {}, Math.max(18, (bankText.split('\n').length + 1) * 15));
  if (tpl.footer_note) merged(tpl.footer_note, { size: 10 }, Math.max(18, tpl.footer_note.split('\n').length * 15));
  if (tpl.show_signature) {
    ws.addRow([]);
    const r = ws.addRow([]);
    const mid = Math.max(1, Math.floor(n / 2));
    r.getCell(1).value = tpl.signature_left;
    r.getCell(mid + 1 > n ? n : mid + 1).value = tpl.signature_right;
    r.eachCell(cell => { cell.font = { bold: true }; cell.alignment = { horizontal: 'left' }; });
  }
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  return wb.xlsx.writeBuffer();
}

// ---------- Giấy đề nghị thanh toán ----------
router.get('/payment-request', (req, res) => {
  const q = parseQuery(req);
  if (!q.customer_id) return res.status(400).json({ error: 'Thiếu customer_id' });
  const data = loadDebt(q.customer_id, q.from, q.to, false);
  if (!data) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
  const S = getSettings();
  const { tpl } = q;
  const bank = resolveCustomerBankAccount(data.customer);
  const useCustomBankInfo = !bank.is_customer_specific && q.custom === true && String(tpl.bank_info || '').trim();
  const bankDetailsHtml = useCustomBankInfo ? nl2br(tpl.bank_info) : formatBankDetailsHtml(bank);
  const transferContent = 'TT ' + (data.customer.code || 'CONGNO');
  const qrBlock = (data.totals.remaining > 0 && bank.account_no)
    ? buildStatementVietQrBlock(bank, { transferContent, amount: data.totals.remaining, primary: S.primary_color || '#0284c7' })
    : '';
  const today = new Date();
  const due = new Date(today.getTime() + (Number(tpl.pr_deadline_days) || 0) * 86400000);
  const prCols = ['stt', 'code', 'date', 'orderer', 'vat_invoice', 'remaining'];
  const inner = companyHeader(S) + `
    <h1>GIẤY ĐỀ NGHỊ THANH TOÁN</h1>
    <div style="text-align:center;font-size:10pt">Ngày ${today.getDate()} tháng ${today.getMonth() + 1} năm ${today.getFullYear()}</div>
    <div style="margin:10px 0"><b>Kính gửi:</b> ${esc(data.customer.tax_company || data.customer.name)}</div>
    ${customerBlock(data.customer)}
    <p>${nl2br(tpl.pr_intro)}</p>
    ${tableHtml(data, { ...tpl, columns: prCols }, S)}
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-top:8px;page-break-inside:avoid;">
      <div style="flex:1;min-width:0;">
        <div><b>Tổng số tiền đề nghị thanh toán: ${money(data.totals.remaining)} đồng</b><br><i>Bằng chữ: ${moneyToWords(data.totals.remaining)}</i></div>
        ${tpl.pr_deadline_days ? `<p>Thời hạn thanh toán: trước ngày <b>${due.toLocaleDateString('vi-VN')}</b>.</p>` : ''}
        ${bankDetailsHtml ? `<div><b>Thông tin chuyển khoản:</b><br>${bankDetailsHtml}</div>` : ''}
        ${tpl.footer_note ? `<p style="font-size:10pt">${nl2br(tpl.footer_note)}</p>` : ''}
        <p>Trân trọng cảm ơn!</p>
      </div>
      ${qrBlock}
    </div>
    ${signatures({ ...tpl, show_signature: true })}`;
  res.type('html').send(wrapHtml('Giấy đề nghị thanh toán', inner, true));
});

// ---------- Theo dõi hóa đơn VAT ----------
// Nếu đơn hàng đã thuộc một Bảng Kê (chưa hủy), gom hiển thị 1 dòng theo Bảng Kê và ẩn các đơn lẻ bên trong
const roundMoney = val => Math.max(0, Math.round(Number(val) || 0));

function computeOrderLivePaid(o) {
  const total = roundMoney(o.total_selling);
  const rem = o.payment_status === 'PAID' ? 0 : roundMoney(o.remaining_amount);
  const paid = Math.max(0, total - rem);
  return { total, rem, paid };
}

function resolveOrdersPaidAt(ordersList) {
  const viDates = ordersList.map(o => String(o.vi_paid_at || '').trim()).filter(Boolean);
  if (viDates.length) return viDates.sort().pop();
  const txDates = ordersList.map(o => String(o.latest_tx_date || '').trim()).filter(Boolean);
  if (txDates.length) return txDates.sort().pop();
  return '';
}

router.get('/vat', (req, res) => {
  const { status = 'all', customer_id, payment_status = 'ALL', q = '' } = req.query;

  // 1. Lấy tất cả đơn hàng có VAT (kèm thông tin bảng kê active mới nhất nếu có)
  let sql = `
    SELECT o.id, o.code, o.customer_id, o.vat_invoice_id, o.created_at, o.vat_rate,
      o.vat_amount, o.total_selling, o.deposit_amount, o.remaining_amount, o.payment_status,
      o.vat_invoice_no, o.vat_invoiced_at,
      c.name AS customer_name,
      (SELECT s.id FROM statement_orders so
       JOIN statements s ON s.id = so.statement_id
       WHERE so.order_id = o.id AND s.status != 'CANCELLED'
       ORDER BY s.created_at DESC LIMIT 1) AS statement_id,
      (SELECT vi.paid_at FROM vat_invoices vi
       WHERE vi.id = o.vat_invoice_id AND vi.status = 'ACTIVE'
       LIMIT 1) AS vi_paid_at,
      (SELECT MAX(t.transaction_date) FROM transactions t
       WHERE t.order_id = o.id AND t.type LIKE 'INCOME%') AS latest_tx_date
    FROM orders o
    JOIN customers c ON c.id = o.customer_id
    WHERE o.type = 'ORDER' AND o.vat_rate > 0 AND o.status != 'CANCELLED'
  `;
  const params = [];
  if (customer_id) { sql += ' AND o.customer_id = ?'; params.push(customer_id); }
  sql += ' ORDER BY o.created_at DESC LIMIT 500';
  const allOrders = db.prepare(sql).all(...params);

  // 2. Tách đơn lẻ (chưa vào bảng kê) và đơn đã vào bảng kê
  const standaloneOrders = [];
  const byStatement = new Map();

  for (const o of allOrders) {
    if (o.statement_id) {
      if (!byStatement.has(o.statement_id)) byStatement.set(o.statement_id, []);
      byStatement.get(o.statement_id).push(o);
    } else {
      const { paid, rem } = computeOrderLivePaid(o);
      const paySt = rem <= 0 ? 'PAID' : (paid > 0 ? 'PARTIAL' : 'UNPAID');
      const paidAt = (paySt === 'PAID' || paySt === 'PARTIAL') ? resolveOrdersPaidAt([o]) : '';
      standaloneOrders.push({
        row_type: 'ORDER',
        ...o,
        paid_amount: paid,
        remaining_amount: rem,
        payment_status: paySt,
        paid_at: paidAt,
        is_invoiced: !!o.vat_invoice_no
      });
    }
  }

  // 3. Tạo dòng đại diện cho mỗi Bảng Kê có chứa ít nhất 1 đơn VAT
  const statementRows = [];
  if (byStatement.size > 0) {
    const stStmt = db.prepare(`
      SELECT s.id, s.code, s.title, s.status, s.customer_id, s.created_at, c.name AS customer_name
      FROM statements s
      JOIN customers c ON c.id = s.customer_id
      WHERE s.id = ?
    `);
    const stAllOrdersStmt = db.prepare(`
      SELECT o.id, o.total_selling, o.deposit_amount, o.remaining_amount, o.payment_status, o.vat_invoice_id,
        (SELECT vi.paid_at FROM vat_invoices vi WHERE vi.id = o.vat_invoice_id AND vi.status = 'ACTIVE' LIMIT 1) AS vi_paid_at,
        (SELECT MAX(t.transaction_date) FROM transactions t WHERE t.order_id = o.id AND t.type LIKE 'INCOME%') AS latest_tx_date
      FROM statement_orders so
      JOIN orders o ON o.id = so.order_id
      WHERE so.statement_id = ? AND COALESCE(o.status, '') != 'CANCELLED'
    `);
    for (const [stId, orders] of byStatement.entries()) {
      const st = stStmt.get(stId);
      if (!st) continue;
      const pendingOrders = orders.filter(o => !o.vat_invoice_no);
      const invoicedOrders = orders.filter(o => !!o.vat_invoice_no);
      const allInvoiced = pendingOrders.length === 0 && invoicedOrders.length > 0;
      const invoiceNos = [...new Set(invoicedOrders.map(o => String(o.vat_invoice_no || '').trim()).filter(Boolean))];
      const invoiceIds = [...new Set(invoicedOrders.map(o => o.vat_invoice_id).filter(Boolean))];
      const firstInv = invoicedOrders[0];
      const vatTotal = roundMoney(orders.reduce((a, o) => a + (Number(o.vat_amount) || 0), 0));
      const sellingTotal = roundMoney(orders.reduce((a, o) => a + (Number(o.total_selling) || 0), 0));
      const rates = [...new Set(orders.map(o => o.vat_rate).filter(Boolean))];

      const allStOrders = stAllOrdersStmt.all(st.id);
      const statementTotalAmount = allStOrders.reduce((a, o) => a + roundMoney(o.total_selling), 0);
      const stRemainingAmount = allStOrders.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : roundMoney(o.remaining_amount)), 0);
      const stPaidAmount = Math.max(0, statementTotalAmount - stRemainingAmount);
      const stPayStatus = (allStOrders.length > 0 && stRemainingAmount <= 0)
        ? 'PAID'
        : (stPaidAmount > 0 && stRemainingAmount > 0 ? 'PARTIAL' : 'UNPAID');
      const stPaidAt = (stPayStatus === 'PAID' || stPayStatus === 'PARTIAL') ? resolveOrdersPaidAt(allStOrders) : '';

      statementRows.push({
        row_type: 'STATEMENT',
        id: st.id,
        statement_id: st.id,
        statement_status: st.status,
        code: st.code,
        title: st.title,
        customer_id: st.customer_id,
        customer_name: st.customer_name,
        created_at: st.created_at,
        orders_count: orders.length,
        order_codes: orders.map(o => o.code),
        pending_order_ids: pendingOrders.map(o => o.id),
        vat_rate: rates.length === 1 ? rates[0] : rates.join('/'),
        vat_amount: vatTotal,
        total_selling: sellingTotal,
        statement_total_amount: statementTotalAmount,
        paid_amount: stPaidAmount,
        remaining_amount: stRemainingAmount,
        payment_status: stPayStatus,
        paid_at: stPaidAt,
        vat_invoice_no: allInvoiced ? invoiceNos.join(', ') : (invoicedOrders.length > 0 ? `Một phần (${invoicedOrders.length}/${orders.length})` : ''),
        vat_invoice_id: allInvoiced ? (firstInv?.vat_invoice_id || null) : null,
        vat_invoiced_at: allInvoiced ? (firstInv?.vat_invoiced_at || '') : '',
        invoice_nos: invoiceNos,
        invoice_ids: invoiceIds,
        is_invoiced: allInvoiced
      });
    }
  }

  // 4. Gộp và sắp xếp theo ngày tạo giảm dần
  const combined = [...statementRows, ...standaloneOrders].sort((a, b) =>
    String(b.created_at || '').localeCompare(String(a.created_at || ''))
  );

  const isRowInvoiced = r => r.row_type === 'STATEMENT' ? !!r.is_invoiced : !!r.vat_invoice_no;
  const summary = {
    invoiced: combined.filter(isRowInvoiced).length,
    pending: combined.filter(r => !isRowInvoiced(r)).length,
    paid: combined.filter(r => r.payment_status === 'PAID').length,
    partial: combined.filter(r => r.payment_status === 'PARTIAL').length,
    unpaid: combined.filter(r => r.payment_status === 'UNPAID').length,
    invoiced_unpaid: combined.filter(r => isRowInvoiced(r) && r.payment_status !== 'PAID').length
  };

  let rows = combined;
  if (status === 'invoiced') rows = rows.filter(isRowInvoiced);
  else if (status === 'pending') rows = rows.filter(r => !isRowInvoiced(r));

  const payFilter = String(payment_status || 'ALL').trim().toUpperCase();
  if (payFilter && payFilter !== 'ALL') {
    const allowedPay = new Set(payFilter.split(',').map(s => s.trim()).filter(Boolean));
    rows = rows.filter(r => allowedPay.has(r.payment_status));
  }

  const qStr = String(q || '').trim().toLowerCase();
  if (qStr) {
    rows = rows.filter(r => {
      const haystack = [
        r.code,
        r.title,
        r.customer_name,
        r.vat_invoice_no,
        ...(Array.isArray(r.invoice_nos) ? r.invoice_nos : []),
        ...(Array.isArray(r.order_codes) ? r.order_codes : [])
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(qStr);
    });
  }

  res.json({ rows: rows.slice(0, 300), summary });
});

router.patch('/vat/:orderId', (req, res) => {
  const no = String(req.body?.vat_invoice_no || '').trim();
  const date = no ? (req.body?.vat_invoiced_at || new Date().toISOString().slice(0, 10)) : null;
  const r = db.prepare('UPDATE orders SET vat_invoice_no = ?, vat_invoiced_at = ? WHERE id = ?')
    .run(no || null, date, req.params.orderId);
  if (!r.changes) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
  res.json({ ok: true });
});

// ---------- Quản lý xuất hóa đơn VAT (theo đơn hàng / theo bảng kê công nợ) ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS vat_invoices (
    id TEXT PRIMARY KEY,
    invoice_no TEXT NOT NULL,
    invoice_date DATE,
    mode TEXT NOT NULL DEFAULT 'ORDER', -- ORDER | STATEMENT
    customer_id TEXT NOT NULL,
    subtotal REAL DEFAULT 0,
    vat_amount REAL DEFAULT 0,
    total REAL DEFAULT 0,
    notes TEXT,
    status TEXT DEFAULT 'ACTIVE', -- ACTIVE | CANCELLED
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);
if (!db.prepare('PRAGMA table_info(orders)').all().some(c => c.name === 'vat_invoice_id')) {
  db.exec('ALTER TABLE orders ADD COLUMN vat_invoice_id TEXT');
}
{
  const viCols = new Set(db.prepare('PRAGMA table_info(vat_invoices)').all().map(c => c.name));
  const viMigrations = [
    ['payment_status', "TEXT DEFAULT 'UNPAID'"],
    ['paid_amount', 'REAL DEFAULT 0'],
    ['paid_at', 'DATETIME'],
    ['payment_method', 'TEXT'],
    ['payment_ref', 'TEXT'],
    ['payment_notes', 'TEXT'],
    ['paid_by', 'TEXT']
  ];
  for (const [col, def] of viMigrations) {
    if (!viCols.has(col)) {
      db.exec(`ALTER TABLE vat_invoices ADD COLUMN ${col} ${def}`);
    }
  }
}

function syncVatInvoiceFromOrders(vatInvoiceId, meta = {}) {
  if (!vatInvoiceId) return null;
  const inv = db.prepare("SELECT * FROM vat_invoices WHERE id = ? AND status = 'ACTIVE'").get(vatInvoiceId);
  if (!inv) return null;
  const invOrders = db.prepare(`
    SELECT id, total_selling, deposit_amount, remaining_amount, payment_status
    FROM orders
    WHERE vat_invoice_id = ? AND COALESCE(status, '') != 'CANCELLED'
  `).all(inv.id);
  if (!invOrders.length) return null;

  const invTotal = invOrders.reduce((a, o) => a + roundMoney(o.total_selling), 0);
  const invRem = invOrders.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : roundMoney(o.remaining_amount)), 0);
  const invPaid = Math.max(0, invTotal - invRem);
  const invPayStatus = invRem <= 0 ? 'PAID' : (invPaid > 0 ? 'PARTIAL' : 'UNPAID');

  let txDateFallback = null;
  if (invPayStatus !== 'UNPAID' && !meta.paidAtDate && !inv.paid_at) {
    const placeholders = invOrders.map(() => '?').join(',');
    txDateFallback = db.prepare(`SELECT MAX(transaction_date) AS dt FROM transactions WHERE order_id IN (${placeholders}) AND type LIKE 'INCOME%'`).get(...invOrders.map(o => o.id))?.dt || null;
  }

  const nextPaidAt = invPayStatus === 'PAID'
    ? (meta.paidAtDate || inv.paid_at || txDateFallback || new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' '))
    : (invPayStatus === 'PARTIAL' ? (meta.paidAtDate || inv.paid_at || txDateFallback || null) : null);

  const nextMethod = meta.paymentMethod !== undefined ? (meta.paymentMethod || inv.payment_method || null) : (inv.payment_method || null);
  const nextRef = meta.refCode !== undefined ? (meta.refCode || inv.payment_ref || null) : (inv.payment_ref || null);
  const nextNotes = meta.notes !== undefined ? (meta.notes || inv.payment_notes || null) : (inv.payment_notes || null);
  const nextPaidBy = meta.paidBy !== undefined ? (meta.paidBy || inv.paid_by || null) : (inv.paid_by || null);

  db.prepare(`
    UPDATE vat_invoices
    SET payment_status = ?, paid_amount = ?, paid_at = ?, payment_method = ?, payment_ref = ?, payment_notes = ?, paid_by = ?
    WHERE id = ?
  `).run(invPayStatus, invPaid, nextPaidAt, nextMethod, nextRef, nextNotes, nextPaidBy, inv.id);

  return { id: inv.id, invoice_no: inv.invoice_no, payment_status: invPayStatus, paid_amount: invPaid, remaining_amount: invRem, paid_at: nextPaidAt };
}

try {
  const activeViIds = db.prepare("SELECT id FROM vat_invoices WHERE status = 'ACTIVE'").all().map(r => r.id);
  for (const viId of activeViIds) {
    syncVatInvoiceFromOrders(viId);
  }
} catch (_) {}

function enrichVatInvoiceRow(v) {
  const linkedOrders = db.prepare(`
    SELECT o.id, o.code, o.total_selling, o.deposit_amount, o.remaining_amount, o.payment_status,
      (SELECT s.id FROM statement_orders so JOIN statements s ON s.id = so.statement_id WHERE so.order_id = o.id AND COALESCE(s.status, '') != 'CANCELLED' ORDER BY s.created_at DESC LIMIT 1) AS statement_id,
      (SELECT s.code FROM statement_orders so JOIN statements s ON s.id = so.statement_id WHERE so.order_id = o.id AND COALESCE(s.status, '') != 'CANCELLED' ORDER BY s.created_at DESC LIMIT 1) AS statement_code
    FROM orders o
    WHERE o.vat_invoice_id = ? AND COALESCE(o.status, '') != 'CANCELLED'
    ORDER BY o.created_at ASC
  `).all(v.id);

  let liveTotal = roundMoney(v.total);
  let livePaid = roundMoney(v.paid_amount);
  let liveRem = Math.max(0, liveTotal - livePaid);
  let livePayStatus = String(v.payment_status || 'UNPAID');

  if (v.status === 'ACTIVE' && linkedOrders.length > 0) {
    liveTotal = linkedOrders.reduce((a, o) => a + roundMoney(o.total_selling), 0);
    liveRem = linkedOrders.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : roundMoney(o.remaining_amount)), 0);
    livePaid = Math.max(0, liveTotal - liveRem);
    livePayStatus = liveRem <= 0 ? 'PAID' : (livePaid > 0 ? 'PARTIAL' : 'UNPAID');
  }

  return {
    ...v,
    payment_status: v.status === 'ACTIVE' && linkedOrders.length > 0 ? livePayStatus : (v.payment_status || 'UNPAID'),
    paid_amount: v.status === 'ACTIVE' && linkedOrders.length > 0 ? livePaid : roundMoney(v.paid_amount),
    live_paid_amount: livePaid,
    live_remaining_amount: liveRem,
    live_payment_status: livePayStatus,
    order_codes: linkedOrders.map(o => o.code),
    statement_id: linkedOrders.find(o => o.statement_id)?.statement_id || null,
    statement_code: linkedOrders.find(o => o.statement_code)?.statement_code || null,
    is_legacy: false
  };
}

router.get('/vat-invoices', (req, res) => {
  const { status = 'ALL', payment_status = 'ALL', q = '', include_legacy = '0' } = req.query || {};
  const statusFilter = String(status || 'ALL').trim().toUpperCase();
  const where = [];
  const params = [];
  if (statusFilter === 'ACTIVE' || statusFilter === 'CANCELLED') {
    where.push('v.status = ?');
    params.push(statusFilter);
  }

  const rawRows = db.prepare(`SELECT v.*, c.name AS customer_name,
      (SELECT COUNT(*) FROM orders o WHERE o.vat_invoice_id = v.id) AS orders_count
    FROM vat_invoices v JOIN customers c ON c.id = v.customer_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY v.created_at DESC`).all(...params);

  let rows = rawRows.map(enrichVatInvoiceRow);

  if (String(include_legacy) === '1' && statusFilter !== 'CANCELLED') {
    const legacyOrders = db.prepare(`
      SELECT o.*, c.name AS customer_name,
        (SELECT s.id FROM statement_orders so JOIN statements s ON s.id = so.statement_id WHERE so.order_id = o.id AND COALESCE(s.status, '') != 'CANCELLED' ORDER BY s.created_at DESC LIMIT 1) AS statement_id,
        (SELECT s.code FROM statement_orders so JOIN statements s ON s.id = so.statement_id WHERE so.order_id = o.id AND COALESCE(s.status, '') != 'CANCELLED' ORDER BY s.created_at DESC LIMIT 1) AS statement_code
      FROM orders o
      JOIN customers c ON c.id = o.customer_id
      WHERE o.vat_invoice_id IS NULL
        AND TRIM(COALESCE(o.vat_invoice_no, '')) != ''
        AND COALESCE(o.status, '') != 'CANCELLED'
      ORDER BY o.created_at DESC
    `).all();

    const byLegacyNo = new Map();
    for (const o of legacyOrders) {
      const no = String(o.vat_invoice_no || '').trim();
      if (!no) continue;
      if (!byLegacyNo.has(no)) byLegacyNo.set(no, []);
      byLegacyNo.get(no).push(o);
    }

    for (const [no, group] of byLegacyNo.entries()) {
      const total = group.reduce((a, o) => a + roundMoney(o.total_selling), 0);
      const vat = group.reduce((a, o) => a + roundMoney(o.vat_amount), 0);
      const rem = group.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : roundMoney(o.remaining_amount)), 0);
      const paid = Math.max(0, total - rem);
      const paySt = rem <= 0 ? 'PAID' : (paid > 0 ? 'PARTIAL' : 'UNPAID');
      const first = group[0];
      rows.push({
        id: null,
        is_legacy: true,
        invoice_no: no,
        invoice_date: first.vat_invoiced_at || '',
        mode: 'ORDER',
        customer_id: first.customer_id,
        customer_name: first.customer_name,
        subtotal: Math.max(0, total - vat),
        vat_amount: vat,
        total,
        notes: null,
        status: 'ACTIVE',
        created_by: first.created_by || null,
        created_at: first.created_at,
        orders_count: group.length,
        payment_status: paySt,
        paid_amount: paid,
        paid_at: null,
        payment_method: null,
        payment_ref: null,
        payment_notes: null,
        paid_by: null,
        live_paid_amount: paid,
        live_remaining_amount: rem,
        live_payment_status: paySt,
        order_codes: group.map(o => o.code),
        statement_id: group.find(o => o.statement_id)?.statement_id || null,
        statement_code: group.find(o => o.statement_code)?.statement_code || null
      });
    }
  }

  const payFilter = String(payment_status || 'ALL').trim().toUpperCase();
  if (payFilter && payFilter !== 'ALL') {
    const allowedPay = new Set(payFilter.split(',').map(s => s.trim()).filter(Boolean));
    rows = rows.filter(r => allowedPay.has(r.live_payment_status));
  }

  const qStr = String(q || '').trim().toLowerCase();
  if (qStr) {
    rows = rows.filter(r => {
      const haystack = [
        r.invoice_no,
        r.customer_name,
        r.statement_code,
        r.notes,
        ...(Array.isArray(r.order_codes) ? r.order_codes : [])
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(qStr);
    });
  }

  res.json(rows.slice(0, 200));
});

router.get('/vat-invoices/lookup', (req, res) => {
  const invoiceNo = String(req.query?.invoice_no || '').trim();
  if (!invoiceNo) return res.status(400).json({ error: 'Vui lòng nhập số hóa đơn VAT' });

  const inv = db.prepare(`
    SELECT v.*, c.name AS customer_name
    FROM vat_invoices v
    JOIN customers c ON c.id = v.customer_id
    WHERE TRIM(v.invoice_no) = TRIM(?) AND v.status = 'ACTIVE'
    ORDER BY v.created_at DESC LIMIT 1
  `).get(invoiceNo);

  if (inv) {
    const orders = db.prepare(`
      SELECT o.*, c.name AS customer_name
      FROM orders o
      JOIN customers c ON c.id = o.customer_id
      WHERE o.vat_invoice_id = ? AND COALESCE(o.status, '') != 'CANCELLED'
      ORDER BY o.created_at ASC
    `).all(inv.id);

    const total = orders.length > 0
      ? orders.reduce((a, o) => a + roundMoney(o.total_selling), 0)
      : roundMoney(inv.total);
    const remainingAmount = orders.length > 0
      ? orders.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : roundMoney(o.remaining_amount)), 0)
      : Math.max(0, total - roundMoney(inv.paid_amount));
    const paidAmount = Math.max(0, total - remainingAmount);
    const paymentStatus = orders.length > 0
      ? (remainingAmount <= 0 ? 'PAID' : (paidAmount > 0 ? 'PARTIAL' : 'UNPAID'))
      : (inv.payment_status || 'UNPAID');

    let statement = null;
    if (orders.length > 0) {
      const ph = orders.map(() => '?').join(',');
      statement = db.prepare(`
        SELECT s.id, s.code, s.title, s.status
        FROM statement_orders so
        JOIN statements s ON s.id = so.statement_id
        WHERE so.order_id IN (${ph}) AND COALESCE(s.status, '') != 'CANCELLED'
        ORDER BY s.created_at DESC LIMIT 1
      `).get(...orders.map(o => o.id)) || null;
    }

    const outInvoice = {
      ...inv,
      payment_status: paymentStatus,
      paid_amount: paidAmount
    };
    return res.json({
      invoice: outInvoice,
      is_legacy: false,
      orders,
      statement,
      summary: {
        total,
        paid_amount: paidAmount,
        remaining_amount: remainingAmount,
        payment_status: paymentStatus
      }
    });
  }

  // Fallback legacy: chỉ khi KHÔNG có bản ghi ACTIVE nào trong vat_invoices
  const legacyOrders = db.prepare(`
    SELECT o.*, c.name AS customer_name
    FROM orders o
    JOIN customers c ON c.id = o.customer_id
    WHERE o.vat_invoice_id IS NULL
      AND TRIM(COALESCE(o.vat_invoice_no, '')) = TRIM(?)
      AND COALESCE(o.status, '') != 'CANCELLED'
    ORDER BY o.created_at ASC
  `).all(invoiceNo);

  if (legacyOrders.length > 0) {
    const total = legacyOrders.reduce((a, o) => a + roundMoney(o.total_selling), 0);
    const vatAmount = legacyOrders.reduce((a, o) => a + roundMoney(o.vat_amount), 0);
    const remainingAmount = legacyOrders.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : roundMoney(o.remaining_amount)), 0);
    const paidAmount = Math.max(0, total - remainingAmount);
    const paymentStatus = remainingAmount <= 0 ? 'PAID' : (paidAmount > 0 ? 'PARTIAL' : 'UNPAID');
    const first = legacyOrders[0];

    const ph = legacyOrders.map(() => '?').join(',');
    const statement = db.prepare(`
      SELECT s.id, s.code, s.title, s.status
      FROM statement_orders so
      JOIN statements s ON s.id = so.statement_id
      WHERE so.order_id IN (${ph}) AND COALESCE(s.status, '') != 'CANCELLED'
      ORDER BY s.created_at DESC LIMIT 1
    `).get(...legacyOrders.map(o => o.id)) || null;

    return res.json({
      invoice: {
        id: null,
        is_legacy: true,
        invoice_no: invoiceNo,
        invoice_date: first.vat_invoiced_at || '',
        mode: 'ORDER',
        customer_id: first.customer_id,
        customer_name: first.customer_name,
        subtotal: Math.max(0, total - vatAmount),
        vat_amount: vatAmount,
        total,
        status: 'ACTIVE',
        payment_status: paymentStatus,
        paid_amount: paidAmount
      },
      is_legacy: true,
      orders: legacyOrders,
      statement,
      summary: {
        total,
        paid_amount: paidAmount,
        remaining_amount: remainingAmount,
        payment_status: paymentStatus
      }
    });
  }

  const cancelled = db.prepare("SELECT id, invoice_no FROM vat_invoices WHERE TRIM(invoice_no) = TRIM(?) AND status = 'CANCELLED' LIMIT 1").get(invoiceNo);
  if (cancelled) {
    return res.status(400).json({ error: `Hóa đơn VAT số ${invoiceNo} đã bị hủy` });
  }
  return res.status(404).json({ error: `Không tìm thấy hóa đơn VAT số ${invoiceNo}` });
});

router.post('/vat-invoices', (req, res) => {
  const { mode = 'ORDER', customer_id, order_ids, invoice_no, invoice_date, notes } = req.body || {};
  const no = String(invoice_no || '').trim();
  if (!no) return res.status(400).json({ error: 'Vui lòng nhập số hóa đơn' });
  if (!Array.isArray(order_ids) || !order_ids.length) return res.status(400).json({ error: 'Chưa chọn đơn hàng' });
  if (mode === 'ORDER' && order_ids.length !== 1) return res.status(400).json({ error: 'Xuất theo đơn hàng chỉ gồm 1 đơn' });
  if (db.prepare("SELECT 1 FROM vat_invoices WHERE TRIM(invoice_no) = TRIM(?) AND status = 'ACTIVE'").get(no)) {
    return res.status(400).json({ error: 'Số hóa đơn đã tồn tại' });
  }
  const uniqOrderIds = [...new Set(order_ids.filter(Boolean))];
  const orderMap = new Map();
  for (let i = 0; i < uniqOrderIds.length; i += 400) {
    const chunk = uniqOrderIds.slice(i, i + 400);
    const rows = db.prepare(`SELECT * FROM orders WHERE id IN (${chunk.map(() => '?').join(',')})`).all(...chunk);
    rows.forEach(r => orderMap.set(r.id, r));
  }
  const orders = order_ids.map(id => orderMap.get(id));
  if (orders.some(o => !o)) return res.status(404).json({ error: 'Có đơn hàng không tồn tại' });
  const custId = customer_id || orders[0].customer_id;
  if (orders.some(o => o.customer_id !== custId)) return res.status(400).json({ error: 'Các đơn phải cùng một khách hàng' });
  const bad = orders.find(o => !(o.vat_rate > 0) || o.vat_invoice_id || o.vat_invoice_no);
  if (bad) return res.status(400).json({ error: `Đơn ${bad.code} không có VAT hoặc đã xuất hóa đơn` });
  const total = orders.reduce((a, o) => a + (o.total_selling || 0), 0);
  const vat = orders.reduce((a, o) => a + (o.vat_amount || 0), 0);
  const initTotal = orders.reduce((a, o) => a + roundMoney(o.total_selling), 0);
  const initRemaining = orders.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : roundMoney(o.remaining_amount)), 0);
  const initPaidAmount = Math.max(0, initTotal - initRemaining);
  const initPayStatus = (orders.length > 0 && initRemaining <= 0) ? 'PAID' : (initPaidAmount > 0 ? 'PARTIAL' : 'UNPAID');
  let initPaidAt = null;
  if (initPaidAmount > 0 || initPayStatus === 'PAID') {
    const ph = uniqOrderIds.map(() => '?').join(',');
    const txDt = db.prepare(`SELECT MAX(transaction_date) AS dt FROM transactions WHERE order_id IN (${ph}) AND type LIKE 'INCOME%'`).get(...uniqOrderIds)?.dt || null;
    initPaidAt = txDt || (initPayStatus === 'PAID' ? new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ') : null);
  }
  const id = `vi_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const date = invoice_date || new Date().toISOString().slice(0, 10);
  db.transaction(() => {
    db.prepare(`INSERT INTO vat_invoices (id, invoice_no, invoice_date, mode, customer_id, subtotal, vat_amount, total, notes, created_by, payment_status, paid_amount, paid_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, no, date, mode === 'STATEMENT' ? 'STATEMENT' : 'ORDER', custId, total - vat, vat, total, notes || null,
      req.user?.full_name || null, initPayStatus, initPaidAmount, initPaidAt
    );
    const up = db.prepare('UPDATE orders SET vat_invoice_id = ?, vat_invoice_no = ?, vat_invoiced_at = ? WHERE id = ?');
    orders.forEach(o => up.run(id, no, date, o.id));
  })();
  // Tự động đồng bộ sang Quản lý Bảng kê công nợ nếu xuất HĐ theo bảng kê (hoặc gộp nhiều đơn)
  let syncedStatementId = null;
  if (mode === 'STATEMENT' || orders.length > 1) {
    try {
      const synced = syncStatementFromVatInvoice(id, req.user?.full_name || 'Hệ thống');
      if (synced && synced.created) syncedStatementId = synced.statement_id;
    } catch (e) {
      console.warn('⚠️ [Sync Statement from VAT]:', e.message);
    }
  }
  res.json({ ok: true, id, statement_id: syncedStatementId });
});

function parseCollectAmountInput(rawAmount) {
  const hasNonEmptyAmount = rawAmount !== undefined && rawAmount !== null && String(rawAmount).trim() !== '';
  if (!hasNonEmptyAmount) return { provided: false, amount: null };
  const n = Number(rawAmount);
  if (!Number.isFinite(n) || n <= 0) {
    return { error: 'Số tiền thu phải là số dương hợp lệ' };
  }
  const rounded = Math.round(n);
  if (rounded <= 0) {
    return { error: 'Số tiền thu phải lớn hơn 0' };
  }
  return { provided: true, amount: rounded };
}

function makeHttpError(statusCode, payloadOrMsg) {
  const msg = typeof payloadOrMsg === 'string' ? payloadOrMsg : (payloadOrMsg?.error || 'Lỗi xử lý');
  const err = new Error(msg);
  err.statusCode = statusCode;
  err.payload = typeof payloadOrMsg === 'string' ? { error: payloadOrMsg } : payloadOrMsg;
  return err;
}

function applyPaymentToOrders(ordersList, payAmount, { paymentMethod, refCode, category, buildNote, buildRefCode, txDate }) {
  const unpaidOrders = ordersList.filter(o => o.payment_status !== 'PAID' && roundMoney(o.remaining_amount) > 0);
  let leftToAllocate = payAmount;
  const updatedOrderCodes = [];
  const updatedOrderIds = [];

  for (const o of unpaidOrders) {
    if (leftToAllocate <= 0) break;
    const oRem = roundMoney(o.remaining_amount);
    if (oRem <= 0) continue;
    const alloc = Math.min(leftToAllocate, oRem);
    const txId = `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const noteText = buildNote(o);
    const effectiveRef = refCode || buildRefCode(o);

    db.prepare(`
      INSERT INTO transactions (id, type, order_id, amount, payment_method, ref_code, category, notes, transaction_date)
      VALUES (?, 'INCOME_PAYMENT', ?, ?, ?, ?, ?, ?, ?)
    `).run(txId, o.id, alloc, paymentMethod, effectiveRef, category, noteText, txDate);

    const txSum = roundMoney(db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE order_id = ? AND type LIKE 'INCOME%'").get(o.id).s);
    const ordTotal = roundMoney(o.total_selling);
    const newRem = Math.max(0, oRem - alloc);
    const newPaid = Math.max(txSum, Math.max(0, ordTotal - newRem));
    const newPayStatus = newRem <= 0 ? 'PAID' : (newPaid > 0 ? 'PARTIAL' : 'UNPAID');

    db.prepare(`
      UPDATE orders SET deposit_amount = ?, remaining_amount = ?, payment_status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newPaid, newRem, newPayStatus, o.id);

    leftToAllocate -= alloc;
    updatedOrderCodes.push(o.code);
    updatedOrderIds.push(o.id);
  }

  return { updatedOrderCodes, updatedOrderIds };
}

function syncStatementsContainingOrders(orderIds, skipStatementId = null) {
  if (!orderIds.length) return [];
  const ph = orderIds.map(() => '?').join(',');
  const stRows = db.prepare(`
    SELECT DISTINCT s.id, s.status
    FROM statement_orders so
    JOIN statements s ON s.id = so.statement_id
    WHERE so.order_id IN (${ph}) AND COALESCE(s.status, '') != 'CANCELLED'
  `).all(...orderIds);

  const syncedIds = [];
  for (const st of stRows) {
    if (skipStatementId && st.id === skipStatementId) continue;
    const allStOrders = db.prepare(`
      SELECT o.total_selling, o.remaining_amount, o.payment_status
      FROM statement_orders so
      JOIN orders o ON o.id = so.order_id
      WHERE so.statement_id = ? AND COALESCE(o.status, '') != 'CANCELLED'
    `).all(st.id);
    if (!allStOrders.length) continue;
    const stTotalAmt = allStOrders.reduce((a, o) => a + roundMoney(o.total_selling), 0);
    const newStRem = allStOrders.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : roundMoney(o.remaining_amount)), 0);
    const newStDep = Math.max(0, stTotalAmt - newStRem);
    const newStStatus = newStRem <= 0 ? 'PAID' : st.status;
    db.prepare(`
      UPDATE statements
      SET deposit_amount = ?, remaining_amount = ?, status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(newStDep, newStRem, newStStatus, st.id);
    syncedIds.push(st.id);
  }
  return syncedIds;
}

// Xác nhận thu tiền theo Bảng kê từ màn hình Theo dõi xuất HĐ VAT (chấp nhận DRAFT / SENT / CONFIRMED đã xuất đủ HĐ VAT)
router.post('/vat/collect-statement/:statementId', (req, res) => {
  try {
    const body = req.body || {};
    const amtCheck = parseCollectAmountInput(body.amount);
    if (amtCheck.error) return res.status(400).json({ error: amtCheck.error });

    const paymentMethod = String(body.payment_method || 'BANK_TRANSFER').trim() || 'BANK_TRANSFER';
    const refCode = String(body.ref_code || '').trim();
    const txDate = String(body.transaction_date || new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)).trim();
    const extraNote = String(body.notes || '').trim();
    const paidBy = req.user?.full_name || req.user?.username || null;

    let result = null;
    db.transaction(() => {
      const st = db.prepare(`
        SELECT s.*, c.name AS customer_name
        FROM statements s
        JOIN customers c ON c.id = s.customer_id
        WHERE s.id = ?
      `).get(req.params.statementId);
      if (!st) throw makeHttpError(404, 'Không tìm thấy bảng kê');
      if (st.status === 'CANCELLED') throw makeHttpError(400, 'Bảng kê đã bị hủy, không thể thu tiền');

      const orders = db.prepare(`
        SELECT o.*
        FROM statement_orders so
        JOIN orders o ON o.id = so.order_id
        WHERE so.statement_id = ? AND COALESCE(o.status, '') != 'CANCELLED'
        ORDER BY o.created_at ASC
      `).all(st.id);
      if (!orders.length) throw makeHttpError(400, 'Bảng kê không có đơn hàng hợp lệ nào để thu tiền');

      const vatOrders = orders.filter(o => (Number(o.vat_rate) || 0) > 0);
      const invoicedVatOrders = vatOrders.filter(o => !!String(o.vat_invoice_no || '').trim());
      const uninvoicedVatOrders = vatOrders.filter(o => !String(o.vat_invoice_no || '').trim());
      if (uninvoicedVatOrders.length > 0 || invoicedVatOrders.length === 0) {
        throw makeHttpError(400, {
          error: 'Bảng kê chưa xuất đủ hóa đơn VAT, không thể xác nhận thu tiền!',
          uninvoiced_count: uninvoicedVatOrders.length,
          uninvoiced_codes: uninvoicedVatOrders.map(o => o.code)
        });
      }

      const unpaidOrders = orders.filter(o => o.payment_status !== 'PAID' && roundMoney(o.remaining_amount) > 0);
      const totalRemaining = unpaidOrders.reduce((s, o) => s + roundMoney(o.remaining_amount), 0);
      if (totalRemaining <= 0) {
        throw makeHttpError(400, 'Bảng kê này đã được xác nhận thu đủ tiền trước đó');
      }

      const payAmount = amtCheck.provided ? Math.min(amtCheck.amount, totalRemaining) : totalRemaining;
      const vatNos = [...new Set(invoicedVatOrders.map(o => String(o.vat_invoice_no || '').trim()).filter(Boolean))].join(', ');

      const { updatedOrderCodes } = applyPaymentToOrders(unpaidOrders, payAmount, {
        paymentMethod,
        refCode,
        category: 'Thu tiền theo bảng kê VAT',
        buildNote: () => `Thu tiền theo bảng kê ${st.code}${vatNos ? ` (HĐ VAT: ${vatNos})` : ''}${extraNote ? ` — ${extraNote}` : ''}`,
        buildRefCode: o => `${st.code}_${o.code}`,
        txDate
      });

      const allStOrdersAfter = db.prepare(`
        SELECT o.id, o.total_selling, o.remaining_amount, o.payment_status, o.vat_invoice_id
        FROM statement_orders so
        JOIN orders o ON o.id = so.order_id
        WHERE so.statement_id = ? AND COALESCE(o.status, '') != 'CANCELLED'
      `).all(st.id);
      const stTotalAmt = allStOrdersAfter.reduce((a, o) => a + roundMoney(o.total_selling), 0);
      const newStRem = allStOrdersAfter.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : roundMoney(o.remaining_amount)), 0);
      const newStDep = Math.max(0, stTotalAmt - newStRem);
      const newStStatus = newStRem <= 0 ? 'PAID' : st.status;

      db.prepare(`
        UPDATE statements
        SET deposit_amount = ?, remaining_amount = ?, status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(newStDep, newStRem, newStStatus, st.id);

      const viIds = [...new Set(allStOrdersAfter.map(o => o.vat_invoice_id).filter(Boolean))];
      for (const viId of viIds) {
        syncVatInvoiceFromOrders(viId, {
          paymentMethod,
          refCode: refCode || null,
          notes: extraNote || null,
          paidBy,
          paidAtDate: txDate
        });
      }

      result = {
        st,
        vatNos,
        totalRemaining,
        payAmount,
        updatedOrderCodes,
        newStStatus,
        newStRem
      };
    }).immediate();

    logAudit(req, {
      action: 'VAT_STATEMENT_PAYMENT',
      entity_type: 'STATEMENT',
      entity_id: result.st.id,
      entity_code: result.st.code,
      summary: `Thu ${Math.round(result.payAmount).toLocaleString('vi-VN')} đ (${paymentMethod}) theo bảng kê ${result.st.code} (${result.st.customer_name}) — gạch nợ ${result.updatedOrderCodes.length} đơn${result.vatNos ? ` • HĐ VAT: ${result.vatNos}` : ''}`,
      old_value: { status: result.st.status, remaining_amount: result.totalRemaining },
      new_value: { status: result.newStStatus, remaining_amount: result.newStRem, collected: result.payAmount, orders: result.updatedOrderCodes }
    });

    res.json({
      success: true,
      statement_id: result.st.id,
      statement_code: result.st.code,
      collected_amount: result.payAmount,
      paid_orders_count: result.updatedOrderCodes.length,
      paid_orders: result.updatedOrderCodes,
      statement_status: result.newStStatus,
      payment_status: result.newStRem <= 0 ? 'PAID' : 'PARTIAL',
      remaining_amount: result.newStRem
    });
  } catch (err) {
    const code = err.statusCode || 500;
    res.status(code).json(err.payload || { error: err.message });
  }
});

function handleCollectVatInvoicePayment(req, res, forcedInvoiceId = null) {
  try {
    const body = req.body || {};
    const invoiceId = String(forcedInvoiceId || body.invoice_id || '').trim();
    const invoiceNoInput = String(body.invoice_no || '').trim();
    if (!invoiceId && !invoiceNoInput) {
      return res.status(400).json({ error: 'Vui lòng cung cấp invoice_id hoặc số hóa đơn VAT' });
    }

    const amtCheck = parseCollectAmountInput(body.amount);
    if (amtCheck.error) return res.status(400).json({ error: amtCheck.error });

    const paymentMethod = String(body.payment_method || 'BANK_TRANSFER').trim() || 'BANK_TRANSFER';
    const refCode = String(body.ref_code || '').trim();
    const txDate = String(body.transaction_date || new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)).trim();
    const extraNote = String(body.notes || '').trim();
    const paidBy = req.user?.full_name || req.user?.username || null;

    let result = null;
    db.transaction(() => {
      let inv = null;
      if (invoiceId) {
        inv = db.prepare(`
          SELECT v.*, c.name AS customer_name
          FROM vat_invoices v
          LEFT JOIN customers c ON c.id = v.customer_id
          WHERE v.id = ?
        `).get(invoiceId) || null;
        if (!inv) throw makeHttpError(404, 'Không tìm thấy hóa đơn VAT');
        if (inv.status === 'CANCELLED') throw makeHttpError(400, 'Hóa đơn VAT đã bị hủy, không thể xác nhận thu tiền');
      } else {
        inv = db.prepare(`
          SELECT v.*, c.name AS customer_name
          FROM vat_invoices v
          LEFT JOIN customers c ON c.id = v.customer_id
          WHERE TRIM(v.invoice_no) = TRIM(?) AND v.status = 'ACTIVE'
          ORDER BY v.created_at DESC LIMIT 1
        `).get(invoiceNoInput) || null;
      }

      let orders = [];
      let resolvedInvoiceNo = '';
      if (inv) {
        orders = db.prepare(`
          SELECT * FROM orders
          WHERE vat_invoice_id = ? AND COALESCE(status, '') != 'CANCELLED'
          ORDER BY created_at ASC
        `).all(inv.id);
        resolvedInvoiceNo = inv.invoice_no;
      } else {
        orders = db.prepare(`
          SELECT * FROM orders
          WHERE vat_invoice_id IS NULL
            AND TRIM(COALESCE(vat_invoice_no, '')) = TRIM(?)
            AND COALESCE(status, '') != 'CANCELLED'
          ORDER BY created_at ASC
        `).all(invoiceNoInput);
        resolvedInvoiceNo = invoiceNoInput;
        if (!orders.length) {
          const cancelled = db.prepare("SELECT id FROM vat_invoices WHERE TRIM(invoice_no) = TRIM(?) AND status = 'CANCELLED' LIMIT 1").get(invoiceNoInput);
          if (cancelled) throw makeHttpError(400, 'Hóa đơn VAT đã bị hủy, không thể xác nhận thu tiền');
          throw makeHttpError(404, `Không tìm thấy hóa đơn VAT số ${invoiceNoInput}`);
        }
      }

      if (!orders.length) throw makeHttpError(400, 'Hóa đơn VAT không có đơn hàng hợp lệ nào để thu tiền');

      const unpaidOrders = orders.filter(o => o.payment_status !== 'PAID' && roundMoney(o.remaining_amount) > 0);
      const totalRemaining = unpaidOrders.reduce((s, o) => s + roundMoney(o.remaining_amount), 0);
      if ((inv && inv.payment_status === 'PAID') || totalRemaining <= 0) {
        throw makeHttpError(400, 'Hóa đơn VAT này đã được xác nhận thu đủ tiền trước đó');
      }

      const payAmount = amtCheck.provided ? Math.min(amtCheck.amount, totalRemaining) : totalRemaining;

      const { updatedOrderCodes, updatedOrderIds } = applyPaymentToOrders(unpaidOrders, payAmount, {
        paymentMethod,
        refCode,
        category: 'Thu tiền theo HĐ VAT',
        buildNote: () => `Thu tiền theo HĐ VAT ${resolvedInvoiceNo}${extraNote ? ` — ${extraNote}` : ''}`,
        buildRefCode: o => `HDVAT_${resolvedInvoiceNo}_${o.code}`,
        txDate
      });

      let finalPayStatus = 'UNPAID';
      let finalRemaining = 0;
      if (inv) {
        const syncedInv = syncVatInvoiceFromOrders(inv.id, {
          paymentMethod,
          refCode: refCode || null,
          notes: extraNote || null,
          paidBy,
          paidAtDate: txDate
        });
        finalPayStatus = syncedInv ? syncedInv.payment_status : 'UNPAID';
        finalRemaining = syncedInv ? syncedInv.remaining_amount : 0;
      } else {
        const afterLegacy = db.prepare(`
          SELECT total_selling, remaining_amount, payment_status
          FROM orders
          WHERE vat_invoice_id IS NULL
            AND TRIM(COALESCE(vat_invoice_no, '')) = TRIM(?)
            AND COALESCE(status, '') != 'CANCELLED'
        `).all(resolvedInvoiceNo);
        const legTotal = afterLegacy.reduce((a, o) => a + roundMoney(o.total_selling), 0);
        finalRemaining = afterLegacy.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : roundMoney(o.remaining_amount)), 0);
        const legPaid = Math.max(0, legTotal - finalRemaining);
        finalPayStatus = finalRemaining <= 0 ? 'PAID' : (legPaid > 0 ? 'PARTIAL' : 'UNPAID');
      }

      const syncedStatementIds = syncStatementsContainingOrders(updatedOrderIds);

      result = {
        inv,
        resolvedInvoiceNo,
        totalRemaining,
        payAmount,
        updatedOrderCodes,
        finalPayStatus,
        finalRemaining,
        syncedStatementIds
      };
    }).immediate();

    logAudit(req, {
      action: 'VAT_INVOICE_PAYMENT',
      entity_type: result.inv ? 'VAT_INVOICE' : 'VAT_INVOICE_NO',
      entity_id: result.inv ? result.inv.id : null,
      entity_code: result.resolvedInvoiceNo,
      summary: `Thu ${Math.round(result.payAmount).toLocaleString('vi-VN')} đ (${paymentMethod}) theo HĐ VAT ${result.resolvedInvoiceNo} — gạch nợ ${result.updatedOrderCodes.length} đơn`,
      old_value: { payment_status: result.inv?.payment_status || 'UNPAID', remaining_amount: result.totalRemaining },
      new_value: { payment_status: result.finalPayStatus, remaining_amount: result.finalRemaining, collected: result.payAmount, orders: result.updatedOrderCodes }
    });

    res.json({
      success: true,
      invoice_id: result.inv ? result.inv.id : null,
      invoice_no: result.resolvedInvoiceNo,
      collected_amount: result.payAmount,
      paid_orders_count: result.updatedOrderCodes.length,
      paid_orders: result.updatedOrderCodes,
      payment_status: result.finalPayStatus,
      remaining_amount: result.finalRemaining,
      synced_statement_ids: result.syncedStatementIds
    });
  } catch (err) {
    const code = err.statusCode || 500;
    res.status(code).json(err.payload || { error: err.message });
  }
}

router.post('/vat-invoices/collect-payment', (req, res) => handleCollectVatInvoicePayment(req, res, null));
router.post('/vat-invoices/:id/collect-payment', (req, res) => handleCollectVatInvoicePayment(req, res, req.params.id));

router.delete('/vat-invoices/:id', (req, res) => {
  const inv = db.prepare('SELECT * FROM vat_invoices WHERE id = ?').get(req.params.id);
  if (!inv) return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });
  db.transaction(() => {
    db.prepare("UPDATE vat_invoices SET status = 'CANCELLED' WHERE id = ?").run(inv.id);
    db.prepare('UPDATE orders SET vat_invoice_id = NULL, vat_invoice_no = NULL, vat_invoiced_at = NULL WHERE vat_invoice_id = ?').run(inv.id);
  })();
  res.json({ ok: true });
});

// Bảng kê kèm hóa đơn (in / PDF)
router.get('/vat-invoices/:id/print', (req, res) => {
  const inv = db.prepare('SELECT v.*, c.name AS cname FROM vat_invoices v JOIN customers c ON c.id = v.customer_id WHERE v.id = ?').get(req.params.id);
  if (!inv) return res.status(404).send('Không tìm thấy');
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(inv.customer_id);
  const S = getSettings();
  const orders = db.prepare('SELECT * FROM orders WHERE vat_invoice_id = ? ORDER BY created_at').all(inv.id);
  const itemStmt = db.prepare('SELECT item_name, quantity, unit FROM order_items WHERE order_id = ?');
  const body = orders.map((o, i) => {
    let itemsText = itemStmt.all(o.id).map(it => `${it.item_name} (${it.quantity} ${it.unit || ''})`).join('; ');
    if (o.shipping_fee > 0) {
      if (o.shipping_payer === 'ADVANCE_COLLECT') {
        itemsText += ` + Cước giao hàng ứng trước gom thu: ${money(o.shipping_fee)} đ`;
      } else if (o.shipping_payer === 'CUSTOMER') {
        itemsText += ` + Phí giao hàng: ${money(o.shipping_fee)} đ`;
      }
    }
    return `<tr><td style="text-align:center">${i + 1}</td><td>${esc(o.code)}</td><td style="text-align:center">${fmtDate(o.created_at)}</td>
    <td>${esc(itemsText)}</td>
    <td style="text-align:right">${money(o.total_selling - o.vat_amount)}</td><td style="text-align:center">${o.vat_rate}%</td>
    <td style="text-align:right">${money(o.vat_amount)}</td><td style="text-align:right">${money(o.total_selling)}</td></tr>`;
  }).join('');
  const invRemaining = orders.reduce((s, o) => s + Math.max(0, Math.round(Number(o.remaining_amount) || 0)), 0);
  const invTransfer = `TT HD ${inv.invoice_no}`;
  const bank = resolveCustomerBankAccount(customer || inv.customer_id);
  const invQrBlock = (inv.status !== 'CANCELLED' && invRemaining > 0 && bank.account_no)
    ? buildStatementVietQrBlock(bank, { transferContent: invTransfer, amount: invRemaining, primary: S.primary_color || '#0284c7' })
    : '';
  const inner = companyHeader(S) + `<h1>BẢNG KÊ KÈM HÓA ĐƠN GTGT</h1>
    <div style="text-align:center;font-size:10pt">Số hóa đơn: <b>${esc(inv.invoice_no)}</b> • Ngày: ${fmtDate(inv.invoice_date)} ${inv.status === 'CANCELLED' ? '• (ĐÃ HỦY)' : ''}</div>
    ${customerBlock(customer)}
    <table class="tb"><thead><tr style="background:${S.primary_color || '#0284c7'};color:#fff"><th>STT</th><th>Mã đơn</th><th>Ngày</th><th>Nội dung</th><th>Chưa VAT</th><th>Thuế</th><th>Tiền VAT</th><th>Cộng</th></tr></thead>
    <tbody>${body}<tr style="font-weight:700;background:#f1f5f9"><td colspan="4" style="text-align:right">TỔNG CỘNG</td><td style="text-align:right">${money(inv.subtotal)}</td><td></td><td style="text-align:right">${money(inv.vat_amount)}</td><td style="text-align:right">${money(inv.total)}</td></tr></tbody></table>
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-top:10px;">
      <div style="flex:1;min-width:0;">
        <div><b>Tổng thanh toán: ${money(inv.total)} đồng</b>${invRemaining > 0 && invRemaining !== Math.round(inv.total) ? ` • <b style="color:#b91c1c">Còn phải thanh toán: ${money(invRemaining)} đồng</b>` : ''}<br><i>Bằng chữ: ${moneyToWords(invRemaining > 0 ? invRemaining : inv.total)}</i></div>
        ${invQrBlock ? `<div style="margin-top:6px;font-size:9.2pt;">• Tài khoản nhận: <b>${esc(bank.bank_name || 'Vietcombank')} ${esc(bank.account_no || '')} - ${esc(bank.account_holder || '')}${bank.branch ? ' (' + esc(bank.branch) + ')' : ''}</b><br>• Nội dung chuyển khoản: <b style="color:#b91c1c">${esc(invTransfer)}</b></div>` : ''}
        ${inv.notes ? `<p style="margin-top:6px;">Ghi chú: ${nl2br(inv.notes)}</p>` : ''}
      </div>
      ${invQrBlock}
    </div>
    ${signatures({ show_signature: true, signature_left: 'Người mua hàng', signature_right: 'Người bán hàng' })}`;
  res.type('html').send(wrapHtml('Bảng kê hóa đơn ' + inv.invoice_no, inner, true));
});

// ============================================================================
// TẠO & QUẢN LÝ BẢNG KÊ ĐÃ TẠO (STATEMENTS)
// ============================================================================
db.exec(`
  CREATE TABLE IF NOT EXISTS statements (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    date_from DATE,
    date_to DATE,
    item_detail INTEGER DEFAULT 0,
    orders_count INTEGER DEFAULT 0,
    subtotal REAL DEFAULT 0,
    vat_amount REAL DEFAULT 0,
    total_amount REAL DEFAULT 0,
    deposit_amount REAL DEFAULT 0,
    remaining_amount REAL DEFAULT 0,
    status TEXT DEFAULT 'DRAFT', -- DRAFT | SENT | CONFIRMED | PAID | CANCELLED
    notes TEXT,
    created_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS statement_orders (
    statement_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    PRIMARY KEY (statement_id, order_id)
  );
`);

function generateStatementCode() {
  const vn = new Date(Date.now() + 7 * 3600000);
  const ym = vn.toISOString().slice(2, 4) + vn.toISOString().slice(5, 7); // YYMM
  const prefix = `BK${ym}_`;
  const existing = db.prepare('SELECT code FROM statements WHERE code LIKE ? ORDER BY code DESC LIMIT 1').get(`${prefix}%`);
  let seq = 1;
  if (existing && existing.code) {
    const m = existing.code.match(/_(\d+)$/);
    if (m) seq = Number(m[1]) + 1;
  }
  for (let i = 0; i < 50; i++) {
    const code = `${prefix}${String(seq + i).padStart(3, '0')}`;
    if (!db.prepare('SELECT 1 FROM statements WHERE code = ?').get(code)) return code;
  }
  return `BK_${Date.now().toString().slice(-6)}`;
}

// Tự động đồng bộ 1 Hóa đơn VAT (theo bảng kê / nhiều đơn) -> Bảng Kê Công Nợ (statements)
function syncStatementFromVatInvoice(vatInvoiceId, createdBy = 'Hệ thống') {
  const inv = db.prepare("SELECT * FROM vat_invoices WHERE id = ? AND status = 'ACTIVE'").get(vatInvoiceId);
  if (!inv) return { created: false, reason: 'not_found' };

  const orders = db.prepare(`
    SELECT * FROM orders
    WHERE vat_invoice_id = ? AND COALESCE(status, '') != 'CANCELLED'
    ORDER BY created_at ASC
  `).all(inv.id);
  if (!orders.length) return { created: false, reason: 'no_orders' };

  // Kiểm tra xem các đơn này đã nằm trong 1 bảng kê công nợ hợp lệ chưa
  const placeholders = orders.map(() => '?').join(',');
  const existingLink = db.prepare(`
    SELECT so.statement_id FROM statement_orders so
    JOIN statements s ON s.id = so.statement_id
    WHERE so.order_id IN (${placeholders}) AND COALESCE(s.status, '') != 'CANCELLED'
    LIMIT 1
  `).get(...orders.map(o => o.id));
  if (existingLink) return { created: false, statement_id: existingLink.statement_id, reason: 'already_exists' };

  const cleanNo = String(inv.invoice_no || '').replace(/[^\w-]/g, '');
  let code = cleanNo ? `BK_HD${cleanNo}` : generateStatementCode();
  if (db.prepare('SELECT 1 FROM statements WHERE code = ?').get(code)) {
    code = generateStatementCode();
  }

  const totalAmount = orders.reduce((a, o) => a + (Number(o.total_selling) || 0), 0);
  const vatAmount = orders.reduce((a, o) => a + (Number(o.vat_amount) || 0), 0);
  const subtotal = Math.max(0, totalAmount - vatAmount);
  const remainingAmount = orders.reduce((a, o) => a + (o.payment_status === 'PAID' ? 0 : Math.max(0, Number(o.remaining_amount) || 0)), 0);
  const depositAmount = Math.max(0, totalAmount - remainingAmount);
  const status = remainingAmount <= 0 ? 'PAID' : 'CONFIRMED';

  const dateFrom = orders[0]?.created_at ? String(orders[0].created_at).slice(0, 10) : (inv.invoice_date || null);
  const dateTo = orders[orders.length - 1]?.created_at ? String(orders[orders.length - 1].created_at).slice(0, 10) : (inv.invoice_date || null);
  const stId = `bk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const title = `Bảng kê kèm Hóa đơn VAT số ${inv.invoice_no}`;

  db.transaction(() => {
    db.prepare(`
      INSERT INTO statements (
        id, code, customer_id, title, date_from, date_to, item_detail,
        orders_count, subtotal, vat_amount, total_amount, deposit_amount, remaining_amount,
        status, notes, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      stId, code, inv.customer_id, title, dateFrom, dateTo,
      orders.length, subtotal, vatAmount, totalAmount, depositAmount, remainingAmount,
      status, inv.notes || `Đồng bộ tự động từ HĐ VAT số ${inv.invoice_no} (${inv.invoice_date || ''})`,
      createdBy || inv.created_by || 'Hệ thống'
    );
    const insItem = db.prepare('INSERT OR IGNORE INTO statement_orders (statement_id, order_id) VALUES (?, ?)');
    orders.forEach(o => insItem.run(stId, o.id));
  })();

  return { created: true, statement_id: stId, code };
}

function syncAllVatStatements(createdBy = 'Hệ thống') {
  const invs = db.prepare(`
    SELECT v.id, v.mode, (SELECT COUNT(*) FROM orders o WHERE o.vat_invoice_id = v.id AND COALESCE(o.status, '') != 'CANCELLED') AS cnt
    FROM vat_invoices v
    WHERE v.status = 'ACTIVE'
    ORDER BY v.created_at ASC
  `).all();
  let createdCount = 0;
  const createdCodes = [];
  for (const v of invs) {
    if (v.mode === 'STATEMENT' || v.cnt > 1) {
      const r = syncStatementFromVatInvoice(v.id, createdBy);
      if (r.created) {
        createdCount++;
        createdCodes.push(r.code);
      }
    }
  }
  return { created_count: createdCount, created_codes: createdCodes };
}

// Đồng bộ 1 lần khi khởi động (idempotent, không tạo trùng)
try { syncAllVatStatements('Hệ thống'); } catch (_) {}

// API đồng bộ thủ công các HĐ VAT theo bảng kê sang Quản lý Bảng kê công nợ
router.post('/statements/sync-from-vat', (req, res) => {
  try {
    const result = syncAllVatStatements(req.user?.full_name || 'Admin');
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Danh sách bảng kê đã tạo
router.get('/statements', (req, res) => {
  try {
    const { customer_id, status, q } = req.query || {};
    const where = [];
    const params = [];
    if (customer_id) { where.push('s.customer_id = ?'); params.push(customer_id); }
    if (status && status !== 'ALL') { where.push('s.status = ?'); params.push(status); }
    if (q && String(q).trim()) {
      const like = `%${String(q).trim()}%`;
      where.push('(s.code LIKE ? OR s.title LIKE ? OR c.name LIKE ? OR c.code LIKE ?)');
      params.push(like, like, like, like);
    }
    const sql = `
      SELECT s.*, c.name AS customer_name, c.code AS customer_code,
        (SELECT COUNT(*) FROM statement_orders so
         JOIN orders o ON o.id = so.order_id
         WHERE so.statement_id = s.id AND o.vat_invoice_no IS NOT NULL AND TRIM(o.vat_invoice_no) != '') AS invoiced_orders_count,
        (SELECT GROUP_CONCAT(DISTINCT o.vat_invoice_no) FROM statement_orders so
         JOIN orders o ON o.id = so.order_id
         WHERE so.statement_id = s.id AND o.vat_invoice_no IS NOT NULL AND TRIM(o.vat_invoice_no) != '') AS vat_invoice_nos,
        (SELECT COALESCE(SUM(CASE WHEN o.payment_status != 'PAID' THEN o.remaining_amount ELSE 0 END), 0)
         FROM statement_orders so
         JOIN orders o ON o.id = so.order_id
         WHERE so.statement_id = s.id AND COALESCE(o.status, '') != 'CANCELLED') AS live_remaining_amount
      FROM statements s
      JOIN customers c ON c.id = s.customer_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY s.created_at DESC
      LIMIT 300
    `;
    const rows = db.prepare(sql).all(...params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Lấy danh sách đơn hàng ứng viên để chọn đưa vào bảng kê
router.get('/statements/candidate-orders', (req, res) => {
  try {
    const { customer_id, from, to, include_paid, statement_id } = req.query || {};
    if (!customer_id) return res.status(400).json({ error: 'Vui lòng chọn khách hàng' });

    const where = ["o.customer_id = ?", "o.type = 'ORDER'", "o.status != 'CANCELLED'"];
    const params = [customer_id];
    if (from) { where.push("date(o.created_at, '+7 hours') >= ?"); params.push(from); }
    if (to) { where.push("date(o.created_at, '+7 hours') <= ?"); params.push(to); }
    where.push("((o.payment_status != 'PAID' AND COALESCE(o.remaining_amount, 0) > 0) OR o.id IN (SELECT order_id FROM statement_orders WHERE statement_id = ?))");
    params.push(statement_id || '');

    const orders = db.prepare(`
      SELECT o.*, cc.name AS contact_name,
        (SELECT s2.code FROM statement_orders so2
         JOIN statements s2 ON s2.id = so2.statement_id
         WHERE so2.order_id = o.id AND s2.status != 'CANCELLED' AND s2.id != ?
         ORDER BY s2.created_at DESC LIMIT 1) AS existing_statement_code
      FROM orders o
      LEFT JOIN customer_contacts cc ON o.contact_id = cc.id
      WHERE ${where.join(' AND ')}
      ORDER BY o.created_at DESC
      LIMIT 300
    `).all(statement_id || '', ...params);

    const itemStmt = db.prepare('SELECT item_name, quantity, unit FROM order_items WHERE order_id = ?');
    const enriched = orders.map(o => {
      const items = itemStmt.all(o.id);
      const summary = items.map(it => `${it.item_name} (${it.quantity} ${it.unit || ''})`).join('; ');
      return {
        id: o.id,
        code: o.code,
        created_at: o.created_at,
        contact_name: o.contact_name || '',
        summary,
        total_selling: Number(o.total_selling) || 0,
        vat_amount: Number(o.vat_amount) || 0,
        deposit_amount: Number(o.deposit_amount) || 0,
        remaining_amount: Number(o.remaining_amount) || 0,
        payment_status: o.payment_status,
        vat_invoice_no: o.vat_invoice_no || '',
        existing_statement_code: o.existing_statement_code || ''
      };
    });

    res.json(enriched);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Chi tiết 1 bảng kê
router.get('/statements/:id', (req, res) => {
  try {
    const st = db.prepare(`
      SELECT s.*, c.name AS customer_name, c.code AS customer_code
      FROM statements s
      JOIN customers c ON c.id = s.customer_id
      WHERE s.id = ?
    `).get(req.params.id);
    if (!st) return res.status(404).json({ error: 'Không tìm thấy bảng kê' });
    const orderIds = db.prepare('SELECT order_id FROM statement_orders WHERE statement_id = ?').all(st.id).map(r => r.order_id);
    res.json({ ...st, order_ids: orderIds });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tạo mới bảng kê
router.post('/statements', (req, res) => {
  try {
    const b = req.body || {};
    const customerId = String(b.customer_id || '').trim();
    const orderIds = Array.isArray(b.order_ids) ? [...new Set(b.order_ids.filter(Boolean))] : [];
    if (!customerId) return res.status(400).json({ error: 'Vui lòng chọn khách hàng' });
    if (!orderIds.length) return res.status(400).json({ error: 'Vui lòng chọn ít nhất 1 đơn hàng để lập bảng kê' });

    const orders = [];
    for (let i = 0; i < orderIds.length; i += 400) {
      const chunk = orderIds.slice(i, i + 400);
      orders.push(...db.prepare(`SELECT * FROM orders WHERE id IN (${chunk.map(() => '?').join(',')})`).all(...chunk));
    }
    if (!orders.length) return res.status(404).json({ error: 'Không tìm thấy đơn hàng hợp lệ' });
    if (orders.some(o => o.customer_id !== customerId)) {
      return res.status(400).json({ error: 'Tất cả đơn hàng trong bảng kê phải cùng một khách hàng' });
    }

    const code = String(b.code || '').trim() || generateStatementCode();
    if (db.prepare('SELECT 1 FROM statements WHERE code = ?').get(code)) {
      return res.status(400).json({ error: `Mã bảng kê "${code}" đã tồn tại` });
    }

    const title = String(b.title || '').trim() || 'BẢNG KÊ CHI TIẾT ĐƠN HÀNG & CÔNG NỢ';
    const validStatuses = ['DRAFT', 'SENT', 'CONFIRMED', 'PAID', 'CANCELLED'];
    const status = validStatuses.includes(b.status) ? b.status : 'DRAFT';
    const itemDetail = b.item_detail ? 1 : 0;

    const totalAmount = orders.reduce((a, o) => a + (Number(o.total_selling) || 0), 0);
    const vatAmount = orders.reduce((a, o) => a + (Number(o.vat_amount) || 0), 0);
    const depositAmount = orders.reduce((a, o) => a + (Number(o.deposit_amount) || 0), 0);
    const remainingAmount = orders.reduce((a, o) => a + (Number(o.remaining_amount) || 0), 0);
    const subtotal = totalAmount - vatAmount;

    const id = `bk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    db.transaction(() => {
      db.prepare(`
        INSERT INTO statements (
          id, code, title, customer_id, date_from, date_to, item_detail,
          orders_count, subtotal, vat_amount, total_amount, deposit_amount, remaining_amount,
          status, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, code, title, customerId, b.date_from || null, b.date_to || null, itemDetail,
        orders.length, subtotal, vatAmount, totalAmount, depositAmount, remainingAmount,
        status, b.notes || null, req.user?.full_name || req.user?.username || null
      );
      const insOrd = db.prepare('INSERT OR IGNORE INTO statement_orders (statement_id, order_id) VALUES (?, ?)');
      orders.forEach(o => insOrd.run(id, o.id));
    })();

    res.json({ success: true, id, code });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cập nhật bảng kê đã tạo
router.put('/statements/:id', (req, res) => {
  try {
    const existing = db.prepare('SELECT * FROM statements WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy bảng kê' });

    const b = req.body || {};
    const validStatuses = ['DRAFT', 'SENT', 'CONFIRMED', 'PAID', 'CANCELLED'];
    const nextStatus = (b.status && validStatuses.includes(b.status)) ? b.status : existing.status;
    const nextTitle = b.title !== undefined ? (String(b.title).trim() || existing.title) : existing.title;
    const nextCode = b.code !== undefined ? (String(b.code).trim() || existing.code) : existing.code;
    if (nextCode !== existing.code && db.prepare('SELECT 1 FROM statements WHERE code = ? AND id != ?').get(nextCode, existing.id)) {
      return res.status(400).json({ error: `Mã bảng kê "${nextCode}" đã tồn tại` });
    }
    const nextItemDetail = b.item_detail !== undefined ? (b.item_detail ? 1 : 0) : existing.item_detail;
    const nextNotes = b.notes !== undefined ? b.notes : existing.notes;
    const nextDateFrom = b.date_from !== undefined ? (b.date_from || null) : existing.date_from;
    const nextDateTo = b.date_to !== undefined ? (b.date_to || null) : existing.date_to;

    db.transaction(() => {
      let ordersCount = existing.orders_count;
      let subtotal = existing.subtotal;
      let vatAmount = existing.vat_amount;
      let totalAmount = existing.total_amount;
      let depositAmount = existing.deposit_amount;
      let remainingAmount = existing.remaining_amount;

      if (Array.isArray(b.order_ids)) {
        const uniq = [...new Set(b.order_ids.filter(Boolean))];
        if (!uniq.length) throw new Error('Bảng kê phải có ít nhất 1 đơn hàng');
        const orders = [];
        for (let i = 0; i < uniq.length; i += 400) {
          const chunk = uniq.slice(i, i + 400);
          orders.push(...db.prepare(`SELECT * FROM orders WHERE id IN (${chunk.map(() => '?').join(',')})`).all(...chunk));
        }
        if (orders.some(o => o.customer_id !== existing.customer_id)) {
          throw new Error('Các đơn hàng phải cùng một khách hàng');
        }
        ordersCount = orders.length;
        totalAmount = orders.reduce((a, o) => a + (Number(o.total_selling) || 0), 0);
        vatAmount = orders.reduce((a, o) => a + (Number(o.vat_amount) || 0), 0);
        depositAmount = orders.reduce((a, o) => a + (Number(o.deposit_amount) || 0), 0);
        remainingAmount = orders.reduce((a, o) => a + (Number(o.remaining_amount) || 0), 0);
        subtotal = totalAmount - vatAmount;

        db.prepare('DELETE FROM statement_orders WHERE statement_id = ?').run(existing.id);
        const insOrd = db.prepare('INSERT OR IGNORE INTO statement_orders (statement_id, order_id) VALUES (?, ?)');
        orders.forEach(o => insOrd.run(existing.id, o.id));
      }

      db.prepare(`
        UPDATE statements SET
          code = ?, title = ?, date_from = ?, date_to = ?, item_detail = ?,
          orders_count = ?, subtotal = ?, vat_amount = ?, total_amount = ?,
          deposit_amount = ?, remaining_amount = ?, status = ?, notes = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        nextCode, nextTitle, nextDateFrom, nextDateTo, nextItemDetail,
        ordersCount, subtotal, vatAmount, totalAmount,
        depositAmount, remainingAmount, nextStatus, nextNotes,
        existing.id
      );
    })();

    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Xác nhận thu tiền theo bảng kê đã duyệt & đã xuất hóa đơn VAT (gạch nợ hàng loạt các đơn trong bảng kê)
router.post('/statements/:id/collect-payment', (req, res) => {
  try {
    const st = db.prepare(`
      SELECT s.*, c.name AS customer_name
      FROM statements s
      JOIN customers c ON c.id = s.customer_id
      WHERE s.id = ?
    `).get(req.params.id);
    if (!st) return res.status(404).json({ error: 'Không tìm thấy bảng kê' });
    if (st.status === 'CANCELLED') return res.status(400).json({ error: 'Bảng kê đã bị hủy, không thể thu tiền' });
    if (st.status === 'PAID') return res.status(400).json({ error: 'Bảng kê này đã được thanh toán đủ trước đó' });
    if (st.status !== 'CONFIRMED') {
      return res.status(400).json({ error: 'Chỉ được xác nhận thu tiền cho bảng kê ở trạng thái "✅ Đã xác nhận (Đã duyệt)"!' });
    }

    const orders = db.prepare(`
      SELECT o.*
      FROM statement_orders so
      JOIN orders o ON o.id = so.order_id
      WHERE so.statement_id = ? AND COALESCE(o.status, '') != 'CANCELLED'
      ORDER BY o.created_at ASC
    `).all(st.id);

    if (!orders.length) return res.status(400).json({ error: 'Bảng kê không có đơn hàng hợp lệ nào để thu tiền' });

    const uninvoiced = orders.filter(o => !o.vat_invoice_no || !String(o.vat_invoice_no).trim());
    const allowWithoutVat = !!(req.body && req.body.allow_without_vat);
    if (uninvoiced.length > 0 && !allowWithoutVat) {
      return res.status(400).json({
        error: `Bảng kê còn ${uninvoiced.length}/${orders.length} đơn chưa xuất hóa đơn VAT (${uninvoiced.slice(0, 3).map(o => o.code).join(', ')}...). Vui lòng xuất HĐ VAT trước khi xác nhận thu tiền!`,
        uninvoiced_count: uninvoiced.length,
        uninvoiced_codes: uninvoiced.map(o => o.code)
      });
    }

    const unpaidOrders = orders.filter(o => o.payment_status !== 'PAID' && (Number(o.remaining_amount) || 0) > 0);
    const totalRemaining = unpaidOrders.reduce((s, o) => s + Math.max(0, Number(o.remaining_amount) || 0), 0);
    if (totalRemaining <= 0) {
      db.prepare("UPDATE statements SET status = 'PAID', remaining_amount = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(st.id);
      return res.json({ success: true, collected_amount: 0, paid_orders: 0, statement_status: 'PAID', remaining_amount: 0 });
    }

    const reqAmount = Number(req.body?.amount);
    const payAmount = (Number.isFinite(reqAmount) && reqAmount > 0) ? Math.min(reqAmount, totalRemaining) : totalRemaining;
    const paymentMethod = String(req.body?.payment_method || 'BANK_TRANSFER').trim();
    const refCode = String(req.body?.ref_code || '').trim();
    const txDate = String(req.body?.transaction_date || new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10)).trim();
    const extraNote = String(req.body?.notes || '').trim();
    const vatNos = [...new Set(orders.map(o => String(o.vat_invoice_no || '').trim()).filter(Boolean))].join(', ');

    let leftToAllocate = payAmount;
    const updatedOrderCodes = [];

    db.transaction(() => {
      for (const o of unpaidOrders) {
        if (leftToAllocate <= 0) break;
        const oRem = Math.max(0, Number(o.remaining_amount) || 0);
        if (oRem <= 0) continue;
        const alloc = Math.min(leftToAllocate, oRem);
        const txId = `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const noteText = `Thu tiền theo bảng kê ${st.code}${vatNos ? ` (HĐ VAT: ${vatNos})` : ''}${extraNote ? ` — ${extraNote}` : ''}`;

        db.prepare(`
          INSERT INTO transactions (id, type, order_id, amount, payment_method, ref_code, category, notes, transaction_date)
          VALUES (?, 'INCOME_PAYMENT', ?, ?, ?, ?, 'Thu tiền theo bảng kê công nợ', ?, ?)
        `).run(txId, o.id, alloc, paymentMethod, refCode || `${st.code}_${o.code}`, noteText, txDate);

        const totalPaid = db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM transactions WHERE order_id = ? AND type LIKE 'INCOME%'").get(o.id).s;
        const newRem = Math.max(0, (Number(o.total_selling) || 0) - totalPaid);
        const newPayStatus = newRem <= 0 ? 'PAID' : (totalPaid > 0 ? 'PARTIAL' : 'UNPAID');

        db.prepare(`
          UPDATE orders SET deposit_amount = ?, remaining_amount = ?, payment_status = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(totalPaid, newRem, newPayStatus, o.id);

        leftToAllocate -= alloc;
        updatedOrderCodes.push(o.code);
      }

      const newStRem = db.prepare(`
        SELECT COALESCE(SUM(CASE WHEN o.payment_status != 'PAID' THEN o.remaining_amount ELSE 0 END), 0) AS r
        FROM statement_orders so
        JOIN orders o ON o.id = so.order_id
        WHERE so.statement_id = ? AND COALESCE(o.status, '') != 'CANCELLED'
      `).get(st.id).r;
      const newStDeposit = Math.max(0, (Number(st.total_amount) || 0) - newStRem);
      const newStStatus = newStRem <= 0 ? 'PAID' : st.status;

      db.prepare(`
        UPDATE statements
        SET deposit_amount = ?, remaining_amount = ?, status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(newStDeposit, newStRem, newStStatus, st.id);

      const viIds = [...new Set(orders.map(o => o.vat_invoice_id).filter(Boolean))];
      const paidBy = req.user?.full_name || req.user?.username || null;
      for (const viId of viIds) {
        syncVatInvoiceFromOrders(viId, {
          paymentMethod,
          refCode: refCode || null,
          notes: extraNote || null,
          paidBy,
          paidAtDate: txDate
        });
      }
    }).immediate();

    const after = db.prepare('SELECT status, remaining_amount, deposit_amount FROM statements WHERE id = ?').get(st.id);
    logAudit(req, {
      action: 'STATEMENT_PAYMENT',
      entity_type: 'STATEMENT',
      entity_id: st.id,
      entity_code: st.code,
      summary: `Thu ${Math.round(payAmount).toLocaleString('vi-VN')} đ (${paymentMethod}) theo bảng kê ${st.code} (${st.customer_name}) — gạch nợ ${updatedOrderCodes.length} đơn${vatNos ? ` • HĐ VAT: ${vatNos}` : ''}`,
      old_value: { status: st.status, remaining_amount: totalRemaining },
      new_value: { status: after.status, remaining_amount: after.remaining_amount, collected: payAmount, orders: updatedOrderCodes }
    });

    res.json({
      success: true,
      statement_code: st.code,
      collected_amount: payAmount,
      paid_orders_count: updatedOrderCodes.length,
      paid_orders: updatedOrderCodes,
      statement_status: after.status,
      remaining_amount: after.remaining_amount
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Xóa bảng kê
router.delete('/statements/:id', (req, res) => {
  try {
    const existing = db.prepare('SELECT id FROM statements WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy bảng kê' });
    db.transaction(() => {
      db.prepare('DELETE FROM statement_orders WHERE statement_id = ?').run(existing.id);
      db.prepare('DELETE FROM statements WHERE id = ?').run(existing.id);
    })();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// In / Xuất PDF hoặc Excel cho Bảng Kê đã tạo
router.get('/statements/:id/export', async (req, res) => {
  try {
    const st = db.prepare('SELECT * FROM statements WHERE id = ?').get(req.params.id);
    if (!st) return res.status(404).send('Không tìm thấy bảng kê');
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(st.customer_id);
    const bank = resolveCustomerBankAccount(customer || st.customer_id);
    const S = getSettings();
    const format = req.query.format || 'html';

    const orders = db.prepare(`
      SELECT o.*, cc.name AS contact_name
      FROM statement_orders so
      JOIN orders o ON o.id = so.order_id
      LEFT JOIN customer_contacts cc ON o.contact_id = cc.id
      WHERE so.statement_id = ?
      ORDER BY o.created_at ASC
    `).all(st.id);

    const itemStmt = db.prepare('SELECT item_name, specs, quantity, unit, unit_price, total_price FROM order_items WHERE order_id = ?');
    const isItemDetail = Number(st.item_detail) === 1;
    const { tpl: stTpl } = getTemplate(st.customer_id);
    const showOrderer = (stTpl.columns || []).includes('orderer');

    const totalAmount = orders.reduce((a, o) => a + (Number(o.total_selling) || 0), 0);
    const vatAmount = orders.reduce((a, o) => a + (Number(o.vat_amount) || 0), 0);
    const depositAmount = orders.reduce((a, o) => a + (Number(o.deposit_amount) || 0), 0);
    const remainingAmount = orders.reduce((a, o) => a + (Number(o.remaining_amount) || 0), 0);

    if (format === 'xlsx') {
      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('BangKe');
      const primaryHex = (S.primary_color || '#0284c7').replace('#', '').toUpperCase();

      ws.addRow([S.company_name || 'CÔNG TY TNHH TM DV IN TIA CHỚP']).font = { bold: true, size: 13 };
      ws.addRow([`${S.company_address || ''} • Hotline: ${S.company_hotline || ''}`]).font = { size: 10, color: { argb: 'FF555555' } };
      ws.addRow([]);
      ws.addRow([st.title.toUpperCase()]).font = { bold: true, size: 14, color: { argb: 'FF' + primaryHex } };
      ws.addRow([`Mã bảng kê: ${st.code}`, `Kỳ: ${st.date_from || '...'} → ${st.date_to || '...'}`, `Ngày lập: ${fmtDate(st.created_at)}`]);
      ws.addRow([`Khách hàng: ${customer?.name || ''}`, `SĐT: ${customer?.phone || ''}`, `MST: ${customer?.tax_code || ''}`]);
      ws.addRow([]);

      if (isItemDetail) {
        const hdr = ws.addRow(showOrderer
          ? ['STT', 'Mã đơn', 'Ngày đặt', 'Người đặt', 'Tên hàng / Quy cách', 'ĐVT', 'SL', 'Đơn giá', 'Thành tiền', 'Số HĐ VAT']
          : ['STT', 'Mã đơn', 'Ngày đặt', 'Tên hàng / Quy cách', 'ĐVT', 'SL', 'Đơn giá', 'Thành tiền', 'Số HĐ VAT']);
        hdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        hdr.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + primaryHex } }; });
        let idx = 0;
        orders.forEach(o => {
          const items = itemStmt.all(o.id);
          items.forEach(it => {
            idx++;
            const rowVals = [idx, o.code, fmtDate(o.created_at)];
            if (showOrderer) rowVals.push(o.contact_name || '');
            rowVals.push(
              it.specs ? `${it.item_name} (${it.specs})` : it.item_name,
              it.unit || '', Number(it.quantity) || 0, Number(it.unit_price) || 0, Number(it.total_price) || 0,
              o.vat_invoice_no || ''
            );
            ws.addRow(rowVals);
          });
          if (o.shipping_fee > 0 && (o.shipping_payer === 'CUSTOMER' || o.shipping_payer === 'ADVANCE_COLLECT')) {
            idx++;
            const rowVals = [idx, o.code, fmtDate(o.created_at)];
            if (showOrderer) rowVals.push(o.contact_name || '');
            rowVals.push(
              o.shipping_payer === 'ADVANCE_COLLECT' ? 'Cước giao hàng ứng trước gom thu' : 'Phí giao hàng',
              'chuyến', 1, Number(o.shipping_fee) || 0, Number(o.shipping_fee) || 0, o.vat_invoice_no || ''
            );
            ws.addRow(rowVals);
          }
        });
        ws.addRow([]);
        const pad = showOrderer ? ['', '', '', ''] : ['', '', ''];
        ws.addRow([...pad, 'Tổng tiền VAT:', '', '', '', vatAmount, '']).font = { bold: true };
        ws.addRow([...pad, 'TỔNG CỘNG THANH TOÁN:', '', '', '', totalAmount, '']).font = { bold: true };
        ws.addRow([...pad, 'Đã thanh toán / Đã cọc:', '', '', '', depositAmount, '']);
        ws.addRow([...pad, 'CÒN PHẢI THANH TOÁN:', '', '', '', remainingAmount, '']).font = { bold: true, color: { argb: 'FFDC2626' } };
        if (bank && bank.account_no) {
          ws.addRow([]);
          ws.addRow([`Thông tin tài khoản nhận thanh toán: ${formatBankDetailsText(bank)}`]).font = { bold: true };
        }
        ws.columns = showOrderer
          ? [{ width: 6 }, { width: 15 }, { width: 12 }, { width: 18 }, { width: 42 }, { width: 8 }, { width: 8 }, { width: 14 }, { width: 16 }, { width: 14 }]
          : [{ width: 6 }, { width: 15 }, { width: 12 }, { width: 42 }, { width: 8 }, { width: 8 }, { width: 14 }, { width: 16 }, { width: 14 }];
      } else {
        const hdr = ws.addRow(showOrderer
          ? ['STT', 'Mã đơn', 'Ngày đặt', 'Người đặt', 'Nội dung đơn hàng', 'Tổng tiền', 'VAT', 'Đã thanh toán', 'Còn nợ', 'Số HĐ VAT']
          : ['STT', 'Mã đơn', 'Ngày đặt', 'Nội dung đơn hàng', 'Tổng tiền', 'VAT', 'Đã thanh toán', 'Còn nợ', 'Số HĐ VAT']);
        hdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        hdr.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + primaryHex } }; });
        orders.forEach((o, i) => {
          let desc = itemStmt.all(o.id).map(it => `${it.item_name} (${it.quantity} ${it.unit || ''})`).join('; ');
          if (o.shipping_fee > 0 && (o.shipping_payer === 'CUSTOMER' || o.shipping_payer === 'ADVANCE_COLLECT')) {
            desc += ` + Ship: ${money(o.shipping_fee)} đ`;
          }
          const rowVals = [i + 1, o.code, fmtDate(o.created_at)];
          if (showOrderer) rowVals.push(o.contact_name || '');
          rowVals.push(desc, Number(o.total_selling) || 0, Number(o.vat_amount) || 0, Number(o.deposit_amount) || 0, Number(o.remaining_amount) || 0, o.vat_invoice_no || '');
          ws.addRow(rowVals);
        });
        const pad = showOrderer ? ['', '', '', ''] : ['', '', ''];
        const totRow = ws.addRow([...pad, 'TỔNG CỘNG', totalAmount, vatAmount, depositAmount, remainingAmount, '']);
        totRow.font = { bold: true };
        if (bank && bank.account_no) {
          ws.addRow([]);
          ws.addRow([`Thông tin tài khoản nhận thanh toán: ${formatBankDetailsText(bank)}`]).font = { bold: true };
        }
        ws.columns = showOrderer
          ? [{ width: 6 }, { width: 15 }, { width: 12 }, { width: 18 }, { width: 44 }, { width: 15 }, { width: 13 }, { width: 15 }, { width: 15 }, { width: 14 }]
          : [{ width: 6 }, { width: 15 }, { width: 12 }, { width: 44 }, { width: 15 }, { width: 13 }, { width: 15 }, { width: 15 }, { width: 14 }];
      }

      const buf = await wb.xlsx.writeBuffer();
      const safe = st.code.replace(/[^a-zA-Z0-9_-]/g, '_');
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="BangKe_${safe}.xlsx"`);
      return res.send(buf);
    }

    // HTML / PDF Printable
    const primary = S.primary_color || '#0284c7';
    let tableHtml = '';
    if (isItemDetail) {
      let idx = 0;
      const trs = [];
      orders.forEach(o => {
        const items = itemStmt.all(o.id);
        items.forEach(it => {
          idx++;
          trs.push(`<tr>
            <td style="text-align:center">${idx}</td>
            <td>${esc(o.code)}</td>
            <td style="text-align:center">${fmtDate(o.created_at)}</td>
            ${showOrderer ? `<td>${esc(o.contact_name || '')}</td>` : ''}
            <td><strong>${esc(it.item_name)}</strong>${it.specs ? `<div style="font-size:8.5pt;color:#555">${nl2br(it.specs)}</div>` : ''}</td>
            <td style="text-align:center">${esc(it.unit || '')}</td>
            <td style="text-align:right">${money(it.quantity)}</td>
            <td style="text-align:right">${money(it.unit_price)}</td>
            <td style="text-align:right">${money(it.total_price)}</td>
          </tr>`);
        });
        if (o.shipping_fee > 0 && (o.shipping_payer === 'CUSTOMER' || o.shipping_payer === 'ADVANCE_COLLECT')) {
          idx++;
          trs.push(`<tr>
            <td style="text-align:center">${idx}</td>
            <td>${esc(o.code)}</td>
            <td style="text-align:center">${fmtDate(o.created_at)}</td>
            ${showOrderer ? `<td>${esc(o.contact_name || '')}</td>` : ''}
            <td>${o.shipping_payer === 'ADVANCE_COLLECT' ? 'Cước giao hàng ứng trước gom thu' : 'Phí giao hàng'}</td>
            <td style="text-align:center">chuyến</td>
            <td style="text-align:right">1</td>
            <td style="text-align:right">${money(o.shipping_fee)}</td>
            <td style="text-align:right">${money(o.shipping_fee)}</td>
          </tr>`);
        }
      });
      const cs = showOrderer ? 8 : 7;
      tableHtml = `<table class="tb">
        <thead><tr style="background:${primary};color:#fff">
          <th>STT</th><th>Mã đơn</th><th>Ngày</th>${showOrderer ? '<th>Người đặt</th>' : ''}<th>Tên hàng / Quy cách</th><th>ĐVT</th><th>SL</th><th>Đơn giá</th><th>Thành tiền</th>
        </tr></thead>
        <tbody>
          ${trs.join('')}
          ${vatAmount > 0 ? `<tr><td colspan="${cs}" style="text-align:right">Thuế GTGT (VAT)</td><td style="text-align:right">${money(vatAmount)}</td></tr>` : ''}
          <tr style="font-weight:700;background:#f1f5f9"><td colspan="${cs}" style="text-align:right">TỔNG CỘNG</td><td style="text-align:right">${money(totalAmount)}</td></tr>
          ${depositAmount > 0 ? `<tr><td colspan="${cs}" style="text-align:right">Đã thanh toán / Đã cọc</td><td style="text-align:right">${money(depositAmount)}</td></tr>` : ''}
          <tr style="font-weight:700;background:#fef2f2;color:#b91c1c"><td colspan="${cs}" style="text-align:right">CÒN PHẢI THANH TOÁN</td><td style="text-align:right">${money(remainingAmount)}</td></tr>
        </tbody>
      </table>`;
    } else {
      const trs = orders.map((o, i) => {
        let desc = itemStmt.all(o.id).map(it => `${it.item_name} (${it.quantity} ${it.unit || ''})`).join('; ');
        if (o.shipping_fee > 0 && (o.shipping_payer === 'CUSTOMER' || o.shipping_payer === 'ADVANCE_COLLECT')) {
          desc += ` + Ship: ${money(o.shipping_fee)} đ`;
        }
        return `<tr>
          <td style="text-align:center">${i + 1}</td>
          <td>${esc(o.code)}</td>
          <td style="text-align:center">${fmtDate(o.created_at)}</td>
          ${showOrderer ? `<td>${esc(o.contact_name || '')}</td>` : ''}
          <td>${esc(desc)}</td>
          <td style="text-align:right">${money(o.total_selling)}</td>
          <td style="text-align:right">${money(Math.max(0, Math.round((Number(o.total_selling) || 0) - (Number(o.remaining_amount) || 0))))}</td>
          <td style="text-align:right;font-weight:600">${money(o.remaining_amount)}</td>
          <td style="text-align:center">${esc(o.vat_invoice_no || '')}</td>
        </tr>`;
      }).join('');
      const cs = showOrderer ? 5 : 4;
      tableHtml = `<table class="tb">
        <thead><tr style="background:${primary};color:#fff">
          <th>STT</th><th>Mã đơn</th><th>Ngày</th>${showOrderer ? '<th>Người đặt</th>' : ''}<th>Nội dung</th><th>Tổng tiền</th><th>Đã TT</th><th>Còn nợ</th><th>Số HĐ VAT</th>
        </tr></thead>
        <tbody>
          ${trs}
          <tr style="font-weight:700;background:#f1f5f9">
            <td colspan="${cs}" style="text-align:right">TỔNG CỘNG (${orders.length} đơn)</td>
            <td style="text-align:right">${money(totalAmount)}</td>
            <td style="text-align:right">${money(depositAmount)}</td>
            <td style="text-align:right;color:#b91c1c">${money(remainingAmount)}</td>
            <td></td>
          </tr>
        </tbody>
      </table>`;
    }

    const periodText = (st.date_from || st.date_to) ? ` • Kỳ: ${st.date_from ? fmtDate(st.date_from) : '...'} → ${st.date_to ? fmtDate(st.date_to) : '...'}` : '';
    const stTransfer = `TT ${st.code}`;
    const showStQr = st.status !== 'PAID' && st.status !== 'CANCELLED' && remainingAmount > 0 && !!bank.account_no;
    const stQrBlock = showStQr
      ? buildStatementVietQrBlock(bank, { transferContent: stTransfer, amount: remainingAmount, primary })
      : '';
    const inner = companyHeader(S)
      + `<h1>${esc(st.title.toUpperCase())}</h1>`
      + `<div style="text-align:center;font-size:10pt;margin-bottom:8px;">Mã bảng kê: <b>${esc(st.code)}</b> • Ngày lập: ${fmtDate(st.created_at)}${periodText}</div>`
      + customerBlock(customer)
      + tableHtml
      + `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;margin-top:10px;page-break-inside:avoid;">`
      + `  <div style="flex:1;min-width:0;">`
      + `    <div><b>Tổng giá trị bảng kê: ${money(totalAmount)} đồng</b>${remainingAmount !== totalAmount ? ` • <b style="color:#b91c1c">Còn phải thanh toán: ${money(remainingAmount)} đồng</b>` : ''}<br><i>Bằng chữ (số tiền còn thanh toán): ${moneyToWords(remainingAmount > 0 ? remainingAmount : totalAmount)}</i></div>`
      + (bank.account_no ? `<div style="margin-top:6px;font-size:9.3pt;">• Thông tin tài khoản: <b>${esc(bank.bank_name || 'Vietcombank')} ${esc(bank.account_no || '')} - ${esc(bank.account_holder || '')}${bank.branch ? ' (' + esc(bank.branch) + ')' : ''}</b>${showStQr ? `<br>• Nội dung chuyển khoản: <b style="color:#b91c1c">${esc(stTransfer)}</b> (${money(remainingAmount)} đ)` : ''}</div>` : '')
      + (st.notes ? `<p style="margin-top:6px;"><b>Ghi chú:</b> ${nl2br(st.notes)}</p>` : '')
      + `  </div>`
      + stQrBlock
      + `</div>`
      + signatures({ show_signature: true, signature_left: 'Đại diện khách hàng', signature_right: 'Người lập bảng kê' });

    res.type('html').send(wrapHtml(`Bảng kê ${st.code}`, inner, true));
  } catch (err) {
    res.status(500).send('Lỗi xuất bảng kê: ' + err.message);
  }
});

// In Phiếu Giao Hàng gộp theo Bảng Kê (chuẩn mẫu giao nhận — có nút bật/tắt hiện tiền COD)
router.get('/statements/:id/delivery-note', (req, res) => {
  try {
    const st = db.prepare('SELECT * FROM statements WHERE id = ?').get(req.params.id);
    if (!st) return res.status(404).send('Không tìm thấy bảng kê');
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(st.customer_id);
    const S = getSettings();
    const C = S.primary_color || '#0284c7';

    const orders = db.prepare(`
      SELECT o.*, cc.name AS contact_name, cc.phone AS contact_phone
      FROM statement_orders so
      JOIN orders o ON o.id = so.order_id
      LEFT JOIN customer_contacts cc ON o.contact_id = cc.id
      WHERE so.statement_id = ?
      ORDER BY o.created_at ASC
    `).all(st.id);

    const itemStmt = db.prepare('SELECT item_name, specs, quantity, unit, unit_price, total_price FROM order_items WHERE order_id = ?');

    // Mặc định ẩn/hiện tiền theo cấu hình khách hàng (có thể bấm nút đổi ngay trên trang in)
    const showPriceParam = req.query.show_price;
    const showPrice = showPriceParam !== undefined
      ? (showPriceParam === '1' || showPriceParam === 'true')
      : (customer ? customer.default_show_cod !== 0 : true);

    const firstOrder = orders[0] || {};
    const recipientName = firstOrder.recipient_name || firstOrder.contact_name || customer?.name || 'Khách hàng';
    const recipientPhone = firstOrder.recipient_phone || firstOrder.contact_phone || customer?.phone || '';
    const deliveryAddress = firstOrder.shipping_address || customer?.address || 'Nhận tại văn phòng';
    const todayStr = new Date().toLocaleDateString('vi-VN');
    const periodText = (st.date_from || st.date_to)
      ? `${st.date_from ? fmtDate(st.date_from) : '...'} → ${st.date_to ? fmtDate(st.date_to) : '...'}`
      : 'Theo danh sách đơn';

    const cleanSpecs = (raw) => String(raw || '')
      .replace(/,?\s*NCC:[^,\n]*/gi, '')
      .replace(/,?\s*vốn[^,\n]*/gi, '')
      .trim();

    const totalAmount = orders.reduce((a, o) => a + (Number(o.total_selling) || 0), 0);
    const depositAmount = orders.reduce((a, o) => a + (Number(o.deposit_amount) || 0), 0);
    const remainingAmount = orders.reduce((a, o) => a + (Number(o.remaining_amount) || 0), 0);

    let stt = 0;
    const rowsHtml = [];
    orders.forEach(o => {
      const items = itemStmt.all(o.id);
      if (!items.length) {
        stt++;
        rowsHtml.push(`
          <tr>
            <td class="tc">${stt}</td>
            <td class="tc">
              <div style="font-weight:700; color:${C};">${esc(o.code)}</div>
              <div style="font-size:8pt; color:#64748b;">${fmtDate(o.created_at)}</div>
            </td>
            <td><strong>Đơn hàng ${esc(o.code)}</strong></td>
            <td class="tc fw">1</td>
            <td class="tc">đơn</td>
            ${showPrice ? `<td class="tr fw">${money(o.total_selling)} đ</td>` : ''}
            <td class="tc" style="font-size:8.5pt; color:#334155;">[ &nbsp; ] Đầy đủ, nguyên vẹn</td>
          </tr>
        `);
        return;
      }
      items.forEach(it => {
        stt++;
        const sp = cleanSpecs(it.specs);
        rowsHtml.push(`
          <tr>
            <td class="tc">${stt}</td>
            <td class="tc">
              <div style="font-weight:700; color:${C};">${esc(o.code)}</div>
              <div style="font-size:8pt; color:#64748b;">${fmtDate(o.created_at)}</div>
            </td>
            <td>
              <strong style="font-size:9.5pt; color:#0f172a;">${esc(it.item_name)}</strong>
              ${sp ? `<div style="font-size:8.5pt; color:#475569; margin-top:2px; line-height:1.35; white-space:pre-line;">${esc(sp)}</div>` : ''}
            </td>
            <td class="tc fw" style="font-size:10pt;">${money(it.quantity)}</td>
            <td class="tc">${esc(it.unit || 'cái')}</td>
            ${showPrice ? `<td class="tr fw">${money(it.total_price)} đ</td>` : ''}
            <td class="tc" style="font-size:8.5pt; color:#334155;">[ &nbsp; ] Đầy đủ, nguyên vẹn</td>
          </tr>
        `);
      });
    });

    const stIdEnc = encodeURIComponent(st.id);
    const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<title>Phiếu Giao Hàng — Bảng Kê ${esc(st.code)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', Arial, Helvetica, sans-serif; background: #cbd5e1; color: #0f172a; font-size: 9.5pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .toolbar {
    position: sticky; top: 0; z-index: 999; background: #0f172a; color: #fff;
    padding: 10px 18px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between;
    box-shadow: 0 2px 10px rgba(0,0,0,0.3); font-size: 13px;
  }
  .tbtn { border: none; border-radius: 6px; padding: 7px 14px; font-weight: 700; cursor: pointer; font-size: 12.5px; }
  .tbtn-primary { background: #0284c7; color: #fff; }
  .tbtn-secondary { background: #334155; color: #e2e8f0; }
  .tbtn-active { background: #16a34a; color: #fff; }

  .sheet {
    width: 210mm; min-height: 296mm; margin: 14px auto; background: #fff;
    padding: 12mm 14mm; box-shadow: 0 4px 20px rgba(0,0,0,0.2);
  }
  .hdr { display: flex; justify-content: space-between; align-items: flex-start; gap: 14px; border-bottom: 2.5px solid ${C}; padding-bottom: 10px; margin-bottom: 12px; }
  .brand { display: flex; gap: 10px; align-items: center; }
  .brand img { height: 48px; width: auto; object-fit: contain; }
  .brand h2 { font-size: 12.5pt; font-weight: 900; color: ${C}; margin-bottom: 2px; }
  .doc-meta { text-align: right; flex-shrink: 0; font-size: 9pt; line-height: 1.5; }
  .doc-title { font-size: 13.5pt; font-weight: 900; color: ${C}; text-transform: uppercase; letter-spacing: 0.3px; }
  .doc-sub { font-size: 8.5pt; font-weight: 700; color: #475569; margin-bottom: 3px; }

  .cust-box { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 14px; margin-bottom: 12px; display: grid; grid-template-columns: 1.25fr 1fr; gap: 14px; font-size: 9.2pt; line-height: 1.55; }
  table { width: 100%; border-collapse: collapse; margin-top: 4px; }
  th { background: ${C}; color: #fff; font-weight: 700; padding: 7px 6px; border: 1px solid ${C}; font-size: 8.8pt; }
  td { padding: 6.5px 6px; border: 1px solid #cbd5e1; vertical-align: top; }
  tbody tr:nth-child(even) { background: #f8fafc; }
  .tc { text-align: center; }
  .tr { text-align: right; }
  .fw { font-weight: 700; }

  .summary-box {
    margin-top: 12px; display: flex; justify-content: space-between; align-items: flex-start; gap: 16px;
    background: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 10px 14px; page-break-inside: avoid;
  }
  .note-col { font-size: 8.6pt; color: #9a3412; line-height: 1.5; flex: 1; }
  .cod-col { text-align: right; font-size: 9.3pt; line-height: 1.6; flex-shrink: 0; min-width: 220px; }
  .cod-total { font-size: 11.5pt; font-weight: 900; color: #dc2626; margin-top: 3px; padding-top: 4px; border-top: 1px dashed #fdba74; }

  .signs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 24px; text-align: center; page-break-inside: avoid; }
  .sign-title { font-weight: 800; font-size: 9.5pt; text-transform: uppercase; color: #0f172a; }
  .sign-sub { font-size: 8pt; color: #64748b; font-style: italic; margin-top: 2px; }
  .sign-space { height: 68px; }

  @media print {
    body { background: #fff; }
    .toolbar { display: none !important; }
    .sheet { margin: 0; box-shadow: none; width: 100%; min-height: auto; padding: 8mm 10mm; }
    @page { size: A4 portrait; margin: 0; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
      <strong>📦 Phiếu Giao Hàng Theo Bảng Kê: ${esc(st.code)} (${orders.length} đơn • ${stt} hạng mục)</strong>
      <button class="tbtn ${showPrice ? 'tbtn-active' : 'tbtn-secondary'}" onclick="window.location.href='/api/reports/statements/${stIdEnc}/delivery-note?show_price=1'">💵 Hiện Giá &amp; COD</button>
      <button class="tbtn ${!showPrice ? 'tbtn-active' : 'tbtn-secondary'}" onclick="window.location.href='/api/reports/statements/${stIdEnc}/delivery-note?show_price=0'">🙈 Ẩn Giá (Chỉ Giao Hàng)</button>
    </div>
    <button class="tbtn tbtn-primary" onclick="window.print()">🖨️ In / Lưu File PDF</button>
  </div>

  <div class="sheet">
    <div class="hdr">
      <div class="brand">
        <img src="/assets/logo.png" alt="Logo" onerror="this.style.display='none'">
        <div>
          <h2>${esc(S.company_name || 'CÔNG TY TNHH TM DV IN TIA CHỚP')}</h2>
          <div style="font-size:8.6pt; font-weight:700; color:#1e293b;">${esc(S.company_slogan || 'Dịch Vụ & Thương Mại In Ấn Chuyên Nghiệp')}</div>
          <div style="font-size:8.3pt; color:#475569;">Hotline giao nhận: <strong>${esc(S.company_hotline || '0917 667 937')}</strong>${S.company_email ? ` • Email: ${esc(S.company_email)}` : ''}</div>
          ${S.company_address ? `<div style="font-size:8.3pt; color:#475569;">Địa chỉ xuất kho: ${esc(S.company_address)}</div>` : ''}
        </div>
      </div>
      <div class="doc-meta">
        <div class="doc-title">PHIẾU GIAO HÀNG</div>
        <div class="doc-sub">(Gộp Theo Bảng Kê)</div>
        <div>Mã Bảng Kê: <strong>${esc(st.code)}</strong></div>
        <div>Ngày Giao: <strong>${todayStr}</strong></div>
        <div>Tổng Số Đơn: <strong>${orders.length} đơn</strong> (${stt} món)</div>
      </div>
    </div>

    <div class="cust-box">
      <div>
        <div><strong>Người nhận hàng:</strong> <span style="font-size:10pt; font-weight:700;">${esc(recipientName)}</span></div>
        <div><strong>Điện thoại:</strong> <span style="font-size:10pt; font-weight:800; color:${C};">${esc(recipientPhone)}</span></div>
        <div><strong>Địa chỉ giao:</strong> ${esc(deliveryAddress)}</div>
      </div>
      <div>
        <div><strong>Khách hàng / Đơn vị:</strong> <strong>${esc(customer?.name || '')}</strong>${customer?.code ? ` (${esc(customer.code)})` : ''}</div>
        <div><strong>Kỳ bảng kê:</strong> ${esc(periodText)}</div>
        ${st.notes ? `<div style="color:#b91c1c; font-weight:700;">Ghi chú: ${esc(st.notes)}</div>` : ''}
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width:34px;">STT</th>
          <th style="width:92px;">Mã Đơn</th>
          <th>Tên Ấn Phẩm Bàn Giao &amp; Quy Cách</th>
          <th style="width:68px;">SL</th>
          <th style="width:48px;">ĐVT</th>
          ${showPrice ? '<th style="width:96px; text-align:right;">Thành Tiền</th>' : ''}
          <th style="width:138px;">Tình Trạng Hàng</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml.join('')}
      </tbody>
    </table>

    <div class="summary-box">
      <div class="note-col">
        <div>• Quý khách vui lòng kiểm tra kỹ số lượng và tình trạng ấn phẩm theo từng mã đơn trước khi ký nhận.</div>
        <div>• Phiếu giao hàng này làm cơ sở đối chiếu bàn giao cho Bảng kê <strong>${esc(st.code)}</strong>.</div>
        <div>• Mọi thắc mắc xin vui lòng gọi hotline <strong>${esc(S.company_hotline || '0917 667 937')}</strong> để được hỗ trợ ngay.</div>
      </div>
      <div class="cod-col">
        ${showPrice ? `
          <div>Tổng giá trị bảng kê: <strong>${money(totalAmount)} đ</strong></div>
          ${depositAmount > 0 ? `<div>Đã cọc / thanh toán: <strong style="color:#16a34a;">-${money(depositAmount)} đ</strong></div>` : ''}
          ${remainingAmount > 0
            ? `<div class="cod-total">CÒN THU (COD): ${money(remainingAmount)} đ</div>`
            : `<div style="color:#16a34a; font-weight:800; margin-top:4px;">✅ ĐÃ THANH TOÁN ĐỦ (0 đ)</div>`}
        ` : `
          <div style="font-weight:800; color:#0b4f8a;">📋 GIAO HÀNG THEO CÔNG NỢ</div>
          <div style="font-size:8.5pt; color:#475569;">(Không thu tiền mặt khi giao hàng)</div>
        `}
      </div>
    </div>

    <div class="signs">
      <div>
        <div class="sign-title">Người Lập / Xuất Kho</div>
        <div class="sign-sub">(Ký, ghi rõ họ tên)</div>
        ${S.sign_company_image
          ? `<div style="height:68px; display:flex; align-items:center; justify-content:center; margin:2px 0;"><img src="${esc(S.sign_company_image)}" alt="Chữ ký" style="max-height:64px; max-width:160px; object-fit:contain;"></div>`
          : `<div class="sign-space"></div>`}
        ${S.sign_company_name ? `<div style="font-weight:700; font-size:9.5pt; color:#0f172a;">${esc(S.sign_company_name)}</div>` : ''}
      </div>
      <div>
        <div class="sign-title">Nhân Viên Giao Hàng</div>
        <div class="sign-sub">(Ký, ghi rõ họ tên)</div>
        <div class="sign-space"></div>
      </div>
      <div>
        <div class="sign-title">Người Nhận Hàng</div>
        <div class="sign-sub">(Ký, ghi rõ họ tên &amp; ngày nhận)</div>
        <div class="sign-space"></div>
      </div>
    </div>
  </div>
</body>
</html>`;

    res.type('html').send(html);
  } catch (err) {
    res.status(500).send('Lỗi in phiếu giao hàng theo bảng kê: ' + err.message);
  }
});

// ---------- Đọc số thành chữ (tiếng Việt) ----------
function moneyToWords(n) {
  n = Math.round(n || 0);
  if (n === 0) return 'Không đồng.';
  const d = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
  const three = (x, full) => {
    const h = Math.floor(x / 100), t = Math.floor((x % 100) / 10), u = x % 10;
    let s = '';
    if (h > 0 || full) s += d[h] + ' trăm';
    if (t > 1) { s += ' ' + d[t] + ' mươi'; if (u === 1) s += ' mốt'; else if (u === 5) s += ' lăm'; else if (u > 0) s += ' ' + d[u]; }
    else if (t === 1) { s += ' mười'; if (u === 5) s += ' lăm'; else if (u > 0) s += ' ' + d[u]; }
    else if (u > 0) { if (h > 0 || full) s += ' lẻ'; s += ' ' + d[u]; }
    return s.trim();
  };
  const units = ['', ' nghìn', ' triệu', ' tỷ'];
  const groups = [];
  let x = n;
  while (x > 0) { groups.push(x % 1000); x = Math.floor(x / 1000); }
  const parts = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    if (groups[i] === 0) continue;
    const full = i < groups.length - 1;
    parts.push(three(groups[i], full) + units[i % 4]);
  }
  const s = parts.join(' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1) + ' đồng.';
}

module.exports = router;
