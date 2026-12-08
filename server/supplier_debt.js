// server/supplier_debt.js - Quản Lý & Đối Soát Công Nợ Xưởng Gia Công (AP - Accounts Payable)
const express = require('express');
const router = express.Router();
const { db } = require('./db');

// ==========================================
// 1. KHỞI TẠO CỘT ĐỐI SOÁT TRÊN ORDER_ITEMS
// ==========================================
function initSupplierDebtColumns() {
  const cols = db.prepare('PRAGMA table_info(order_items)').all().map(c => c.name);
  if (!cols.includes('reconcile_status')) {
    db.exec("ALTER TABLE order_items ADD COLUMN reconcile_status TEXT DEFAULT 'UNRECONCILED'");
  }
  if (!cols.includes('actual_supplier_cost')) {
    db.exec('ALTER TABLE order_items ADD COLUMN actual_supplier_cost REAL');
  }
  if (!cols.includes('reconcile_note')) {
    db.exec("ALTER TABLE order_items ADD COLUMN reconcile_note TEXT DEFAULT ''");
  }
  if (!cols.includes('reconciled_at')) {
    db.exec('ALTER TABLE order_items ADD COLUMN reconciled_at DATETIME');
  }
  if (!cols.includes('reconciled_by')) {
    db.exec('ALTER TABLE order_items ADD COLUMN reconciled_by TEXT');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS supplier_statements (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      supplier_id TEXT NOT NULL,
      title TEXT NOT NULL,
      date_from TEXT,
      date_to TEXT,
      items_count INTEGER DEFAULT 0,
      erp_total REAL DEFAULT 0,
      actual_total REAL DEFAULT 0,
      diff_total REAL DEFAULT 0,
      paid_amount REAL DEFAULT 0,
      remaining_amount REAL DEFAULT 0,
      status TEXT DEFAULT 'DRAFT',
      notes TEXT DEFAULT '',
      created_by TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
    );
    CREATE TABLE IF NOT EXISTS supplier_statement_items (
      statement_id TEXT NOT NULL,
      order_item_id TEXT NOT NULL,
      PRIMARY KEY (statement_id, order_item_id)
    );
  `);
}
initSupplierDebtColumns();

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => Math.round(Number(n) || 0).toLocaleString('vi-VN');
const fmtDate = d => {
  if (!d) return '';
  const s = String(d).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.split('-').reverse().join('/') : s;
};

function getSettings() {
  const s = {};
  db.prepare('SELECT key, value FROM settings').all().forEach(r => { s[r.key] = r.value; });
  return s;
}

// ==========================================
// 2. TỔNG QUAN CÔNG NỢ PHẢI TRẢ THEO TỪNG XƯỞNG
// ==========================================
router.get('/summary', (req, res) => {
  try {
    const { from, to } = req.query || {};
    const suppliers = db.prepare('SELECT * FROM suppliers ORDER BY name ASC').all();

    const itemWhere = ["o.type = 'ORDER'", "o.status != 'CANCELLED'", "oi.supplier_id = ?"];
    const txWhere = ["type = 'EXPENSE_SUPPLIER'", "supplier_id = ?"];
    const dateParamsItem = [];
    const dateParamsTx = [];

    if (from) {
      itemWhere.push("date(o.created_at, '+7 hours') >= ?");
      dateParamsItem.push(from);
      txWhere.push("date(created_at, '+7 hours') >= ?");
      dateParamsTx.push(from);
    }
    if (to) {
      itemWhere.push("date(o.created_at, '+7 hours') <= ?");
      dateParamsItem.push(to);
      txWhere.push("date(created_at, '+7 hours') <= ?");
      dateParamsTx.push(to);
    }

    const itemAggStmt = db.prepare(`
      SELECT
        COUNT(oi.id) AS items_count,
        COALESCE(SUM(oi.total_cost), 0) AS erp_total,
        COALESCE(SUM(COALESCE(oi.actual_supplier_cost, oi.total_cost)), 0) AS effective_total,
        SUM(CASE WHEN COALESCE(oi.reconcile_status, 'UNRECONCILED') = 'UNRECONCILED'
                  AND NOT EXISTS (
                    SELECT 1 FROM supplier_statement_items ssi
                    JOIN supplier_statements ss ON ss.id = ssi.statement_id
                    WHERE ssi.order_item_id = oi.id AND ss.status != 'CANCELLED'
                  ) THEN 1 ELSE 0 END) AS unreconciled_count,
        SUM(CASE WHEN oi.reconcile_status = 'MATCHED' THEN 1 ELSE 0 END) AS matched_count,
        SUM(CASE WHEN oi.reconcile_status = 'DISCREPANCY' THEN 1 ELSE 0 END) AS discrepancy_count,
        SUM(CASE WHEN oi.status = 'PRINTING' THEN 1 ELSE 0 END) AS printing_count
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE ${itemWhere.join(' AND ')}
    `);

    const txAggStmt = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) AS paid_total, COUNT(id) AS payments_count
      FROM transactions
      WHERE ${txWhere.join(' AND ')}
    `);

    const rows = suppliers.map(s => {
      const ia = itemAggStmt.get(s.id, ...dateParamsItem) || {};
      const ta = txAggStmt.get(s.id, ...dateParamsTx) || {};
      const erpTotal = Math.round(Number(ia.erp_total) || 0);
      const effectiveTotal = Math.round(Number(ia.effective_total) || 0);
      const paidTotal = Math.round(Number(ta.paid_total) || 0);
      const remainingDebt = effectiveTotal - paidTotal;
      return {
        id: s.id,
        name: s.name,
        specialty: s.specialty || '',
        contact_name: s.contact_name || '',
        phone: s.phone || '',
        items_count: Number(ia.items_count) || 0,
        printing_count: Number(ia.printing_count) || 0,
        unreconciled_count: Number(ia.unreconciled_count) || 0,
        matched_count: Number(ia.matched_count) || 0,
        discrepancy_count: Number(ia.discrepancy_count) || 0,
        erp_total: erpTotal,
        effective_total: effectiveTotal,
        diff_total: effectiveTotal - erpTotal,
        paid_total: paidTotal,
        payments_count: Number(ta.payments_count) || 0,
        remaining_debt: remainingDebt
      };
    });

    // Sắp xếp xưởng còn nợ nhiều nhất lên đầu
    rows.sort((a, b) => b.remaining_debt - a.remaining_debt || b.items_count - a.items_count);

    const kpi = {
      total_payable: rows.reduce((a, r) => a + r.effective_total, 0),
      total_paid: rows.reduce((a, r) => a + r.paid_total, 0),
      total_remaining: rows.reduce((a, r) => a + Math.max(0, r.remaining_debt), 0),
      total_unreconciled: rows.reduce((a, r) => a + r.unreconciled_count, 0),
      total_discrepancy: rows.reduce((a, r) => a + r.discrepancy_count, 0)
    };

    res.json({ kpi, suppliers: rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 2B. QUẢN LÝ & TẠO BẢNG KÊ ĐỐI SOÁT XƯỞNG
// ==========================================
function generateSupplierStatementCode() {
  const ym = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7).replace('-', '');
  const prefix = `BKX_${ym}_`;
  const last = db.prepare('SELECT code FROM supplier_statements WHERE code LIKE ? ORDER BY code DESC LIMIT 1').get(`${prefix}%`);
  const nextNum = last ? (parseInt(String(last.code).slice(prefix.length), 10) || 0) + 1 : 1;
  return `${prefix}${String(nextNum).padStart(3, '0')}`;
}

router.get('/statements', (req, res) => {
  try {
    const { supplier_id, status, q } = req.query || {};
    const where = [];
    const params = [];
    if (supplier_id && supplier_id !== 'ALL') { where.push('ss.supplier_id = ?'); params.push(supplier_id); }
    if (status && status !== 'ALL') { where.push('ss.status = ?'); params.push(status); }
    if (q && String(q).trim()) {
      const like = `%${String(q).trim()}%`;
      where.push('(ss.code LIKE ? OR ss.title LIKE ? OR s.name LIKE ?)');
      params.push(like, like, like);
    }
    const rows = db.prepare(`
      SELECT ss.*, s.name AS supplier_name, s.phone AS supplier_phone
      FROM supplier_statements ss
      JOIN suppliers s ON s.id = ss.supplier_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY ss.created_at DESC
      LIMIT 300
    `).all(...params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/statements/candidate-items', (req, res) => {
  try {
    const { supplier_id, from, to, statement_id } = req.query || {};
    if (!supplier_id) return res.status(400).json({ error: 'Vui lòng chọn xưởng gia công' });

    const where = ["o.type = 'ORDER'", "o.status != 'CANCELLED'", "oi.supplier_id = ?"];
    const params = [supplier_id];
    if (from) { where.push("date(o.created_at, '+7 hours') >= ?"); params.push(from); }
    if (to) { where.push("date(o.created_at, '+7 hours') <= ?"); params.push(to); }
    // Ẩn các lệnh đã thuộc bảng kê đối soát khác (trừ bảng kê đang sửa)
    where.push(`NOT EXISTS (
      SELECT 1 FROM supplier_statement_items ssi_ex
      JOIN supplier_statements ss_ex ON ss_ex.id = ssi_ex.statement_id
      WHERE ssi_ex.order_item_id = oi.id AND ss_ex.status != 'CANCELLED' AND ss_ex.id != ?
    )`);
    params.push(statement_id || '');

    const items = db.prepare(`
      SELECT
        oi.id, oi.item_name, oi.quantity, oi.unit, oi.total_cost, oi.actual_supplier_cost,
        COALESCE(oi.reconcile_status, 'UNRECONCILED') AS reconcile_status,
        COALESCE(oi.reconcile_note, '') AS reconcile_note,
        o.code AS order_code, o.created_at AS order_date, c.name AS customer_name,
        (SELECT ss2.code FROM supplier_statement_items ssi2
         JOIN supplier_statements ss2 ON ss2.id = ssi2.statement_id
         WHERE ssi2.order_item_id = oi.id AND ss2.status != 'CANCELLED' AND ss2.id != ?
         ORDER BY ss2.created_at DESC LIMIT 1) AS existing_statement_code
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN customers c ON c.id = o.customer_id
      WHERE ${where.join(' AND ')}
      ORDER BY o.created_at DESC, oi.id ASC
      LIMIT 400
    `).all(statement_id || '', ...params).map(it => {
      const erpC = Math.round(Number(it.total_cost) || 0);
      const actC = (it.actual_supplier_cost !== null && it.actual_supplier_cost !== undefined)
        ? Math.round(Number(it.actual_supplier_cost)) : erpC;
      return { ...it, total_cost: erpC, effective_cost: actC, diff_cost: actC - erpC };
    });

    res.json(items);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/statements/:id', (req, res) => {
  try {
    const st = db.prepare(`
      SELECT ss.*, s.name AS supplier_name
      FROM supplier_statements ss
      JOIN suppliers s ON s.id = ss.supplier_id
      WHERE ss.id = ?
    `).get(req.params.id);
    if (!st) return res.status(404).json({ error: 'Không tìm thấy bảng kê đối soát xưởng' });
    const itemIds = db.prepare('SELECT order_item_id FROM supplier_statement_items WHERE statement_id = ?').all(st.id).map(r => r.order_item_id);
    res.json({ ...st, item_ids: itemIds });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/statements', (req, res) => {
  try {
    const { supplier_id, code, title, date_from, date_to, status, notes, item_ids } = req.body || {};
    if (!supplier_id) return res.status(400).json({ error: 'Vui lòng chọn xưởng gia công' });
    const uniq = [...new Set(Array.isArray(item_ids) ? item_ids.filter(Boolean) : [])];
    if (!uniq.length) return res.status(400).json({ error: 'Vui lòng chọn ít nhất 1 lệnh in đưa vào bảng kê đối soát' });

    const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplier_id);
    if (!supplier) return res.status(404).json({ error: 'Không tìm thấy xưởng gia công' });

    const rows = uniq.map(id => db.prepare('SELECT id, supplier_id, total_cost, actual_supplier_cost FROM order_items WHERE id = ?').get(id)).filter(Boolean);
    if (!rows.length) return res.status(400).json({ error: 'Các lệnh in đã chọn không hợp lệ' });

    const erpTotal = rows.reduce((a, r) => a + Math.round(Number(r.total_cost) || 0), 0);
    const actualTotal = rows.reduce((a, r) => a + Math.round(Number(r.actual_supplier_cost ?? r.total_cost) || 0), 0);
    const diffTotal = actualTotal - erpTotal;
    const finalCode = String(code || '').trim() || generateSupplierStatementCode();
    const finalTitle = String(title || '').trim() || `BẢNG KÊ ĐỐI SOÁT CÔNG NỢ — ${supplier.name.toUpperCase()}`;
    const validSt = ['DRAFT', 'SENT', 'CONFIRMED', 'PAID', 'CANCELLED'];
    const finalStatus = validSt.includes(status) ? status : 'DRAFT';
    const paidAmount = finalStatus === 'PAID' ? actualTotal : 0;
    const remainingAmount = Math.max(0, actualTotal - paidAmount);
    const id = `bkx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const actor = req.user?.full_name || req.user?.username || 'Admin';

    db.transaction(() => {
      db.prepare(`
        INSERT INTO supplier_statements (
          id, code, supplier_id, title, date_from, date_to, items_count,
          erp_total, actual_total, diff_total, paid_amount, remaining_amount,
          status, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, finalCode, supplier_id, finalTitle, date_from || '', date_to || '', rows.length,
        erpTotal, actualTotal, diffTotal, paidAmount, remainingAmount,
        finalStatus, String(notes || '').trim(), actor
      );
      const ins = db.prepare('INSERT OR IGNORE INTO supplier_statement_items (statement_id, order_item_id) VALUES (?, ?)');
      rows.forEach(r => ins.run(id, r.id));
    })();

    res.json({ success: true, id, code: finalCode });
  } catch (err) {
    res.status(400).json({ error: err.message.includes('UNIQUE') ? 'Mã bảng kê đối soát đã tồn tại' : err.message });
  }
});

router.put('/statements/:id', (req, res) => {
  try {
    const existing = db.prepare('SELECT * FROM supplier_statements WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy bảng kê đối soát' });

    const { code, title, date_from, date_to, status, notes, item_ids } = req.body || {};
    const validSt = ['DRAFT', 'SENT', 'CONFIRMED', 'PAID', 'CANCELLED'];
    const nextStatus = status && validSt.includes(status) ? status : existing.status;
    const nextCode = code !== undefined ? String(code).trim() || existing.code : existing.code;
    const nextTitle = title !== undefined ? String(title).trim() || existing.title : existing.title;
    const nextFrom = date_from !== undefined ? String(date_from || '') : existing.date_from;
    const nextTo = date_to !== undefined ? String(date_to || '') : existing.date_to;
    const nextNotes = notes !== undefined ? String(notes || '').trim() : existing.notes;

    let itemsCount = existing.items_count;
    let erpTotal = existing.erp_total;
    let actualTotal = existing.actual_total;
    let diffTotal = existing.diff_total;

    db.transaction(() => {
      if (Array.isArray(item_ids)) {
        const uniq = [...new Set(item_ids.filter(Boolean))];
        if (!uniq.length) throw new Error('Bảng kê phải có ít nhất 1 lệnh in');
        const rows = uniq.map(id => db.prepare('SELECT id, total_cost, actual_supplier_cost FROM order_items WHERE id = ?').get(id)).filter(Boolean);
        itemsCount = rows.length;
        erpTotal = rows.reduce((a, r) => a + Math.round(Number(r.total_cost) || 0), 0);
        actualTotal = rows.reduce((a, r) => a + Math.round(Number(r.actual_supplier_cost ?? r.total_cost) || 0), 0);
        diffTotal = actualTotal - erpTotal;
        db.prepare('DELETE FROM supplier_statement_items WHERE statement_id = ?').run(existing.id);
        const ins = db.prepare('INSERT OR IGNORE INTO supplier_statement_items (statement_id, order_item_id) VALUES (?, ?)');
        rows.forEach(r => ins.run(existing.id, r.id));
      }
      const paidAmount = nextStatus === 'PAID' ? actualTotal : (nextStatus === 'CANCELLED' ? 0 : (Number(existing.paid_amount) || 0));
      const remainingAmount = Math.max(0, actualTotal - paidAmount);

      db.prepare(`
        UPDATE supplier_statements SET
          code = ?, title = ?, date_from = ?, date_to = ?, items_count = ?,
          erp_total = ?, actual_total = ?, diff_total = ?, paid_amount = ?, remaining_amount = ?,
          status = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        nextCode, nextTitle, nextFrom, nextTo, itemsCount,
        erpTotal, actualTotal, diffTotal, paidAmount, remainingAmount,
        nextStatus, nextNotes, existing.id
      );
    })();

    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/statements/:id', (req, res) => {
  try {
    const existing = db.prepare('SELECT id FROM supplier_statements WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy bảng kê đối soát' });
    db.transaction(() => {
      db.prepare('DELETE FROM supplier_statement_items WHERE statement_id = ?').run(existing.id);
      db.prepare('DELETE FROM supplier_statements WHERE id = ?').run(existing.id);
    })();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/statements/:id/export', async (req, res) => {
  try {
    const st = db.prepare('SELECT * FROM supplier_statements WHERE id = ?').get(req.params.id);
    if (!st) return res.status(404).send('Không tìm thấy bảng kê đối soát xưởng');
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(st.supplier_id);
    const S = getSettings();
    const C = S.primary_color || '#0284c7';
    const format = req.query.format || 'html';

    const items = db.prepare(`
      SELECT oi.item_name, oi.quantity, oi.unit, oi.total_cost, oi.actual_supplier_cost,
             COALESCE(oi.reconcile_status, 'UNRECONCILED') AS reconcile_status,
             COALESCE(oi.reconcile_note, '') AS reconcile_note,
             o.code AS order_code, o.created_at AS order_date, c.name AS customer_name
      FROM supplier_statement_items ssi
      JOIN order_items oi ON oi.id = ssi.order_item_id
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN customers c ON c.id = o.customer_id
      WHERE ssi.statement_id = ?
      ORDER BY o.created_at ASC
    `).all(st.id);

    const erpTotal = items.reduce((a, i) => a + Math.round(Number(i.total_cost) || 0), 0);
    const actualTotal = items.reduce((a, i) => a + Math.round(Number(i.actual_supplier_cost ?? i.total_cost) || 0), 0);
    const diffTotal = actualTotal - erpTotal;
    const periodText = (st.date_from || st.date_to)
      ? `${st.date_from ? fmtDate(st.date_from) : '...'} → ${st.date_to ? fmtDate(st.date_to) : '...'}`
      : 'Theo danh sách lệnh chọn';

    if (format === 'xlsx') {
      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('BangKeXuong');
      const hex = C.replace('#', '').toUpperCase();

      ws.addRow([S.company_name || 'CÔNG TY TNHH TM DV IN TIA CHỚP']).font = { bold: true, size: 13 };
      ws.addRow([st.title.toUpperCase()]).font = { bold: true, size: 13, color: { argb: 'FF' + hex } };
      ws.addRow([`Mã bảng kê: ${st.code}`, `Xưởng: ${supplier?.name || ''}`, `Kỳ: ${periodText}`]);
      ws.addRow([]);

      const hdr = ws.addRow(['STT', 'Ngày đặt', 'Mã đơn', 'Tên ấn phẩm', 'SL', 'ĐVT', 'Giá ERP', 'Giá chốt xưởng', 'Chênh lệch', 'Ghi chú']);
      hdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      hdr.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + hex } }; });

      items.forEach((it, idx) => {
        const erpC = Math.round(Number(it.total_cost) || 0);
        const actC = Math.round(Number(it.actual_supplier_cost ?? it.total_cost) || 0);
        ws.addRow([idx + 1, fmtDate(it.order_date), it.order_code, it.item_name, it.quantity, it.unit || '', erpC, actC, actC - erpC, it.reconcile_note || '']);
      });

      ws.addRow([]);
      ws.addRow(['', '', '', 'TỔNG CỘNG BẢNG KÊ ĐỐI SOÁT', '', '', erpTotal, actualTotal, diffTotal]).font = { bold: true };
      ws.columns.forEach(col => { col.width = 16; });
      ws.getColumn(1).width = 6;
      ws.getColumn(4).width = 36;

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${st.code}.xlsx"`);
      await wb.xlsx.write(res);
      return res.end();
    }

    const rowsHtml = items.map((it, idx) => {
      const erpC = Math.round(Number(it.total_cost) || 0);
      const actC = Math.round(Number(it.actual_supplier_cost ?? it.total_cost) || 0);
      const diff = actC - erpC;
      return `
        <tr>
          <td class="tc">${idx + 1}</td>
          <td class="tc">${fmtDate(it.order_date)}</td>
          <td class="tc fw">${esc(it.order_code)}</td>
          <td><strong>${esc(it.item_name)}</strong>${it.reconcile_note ? `<div style="font-size:8pt; color:#b45309;">Ghi chú: ${esc(it.reconcile_note)}</div>` : ''}</td>
          <td class="tc">${money(it.quantity)} ${esc(it.unit || '')}</td>
          <td class="tr">${money(erpC)} đ</td>
          <td class="tr fw" style="color:${C};">${money(actC)} đ</td>
          <td class="tr" style="color:${diff > 0 ? '#dc2626' : (diff < 0 ? '#16a34a' : '#64748b')};">${diff === 0 ? '—' : (diff > 0 ? '+' : '') + money(diff) + ' đ'}</td>
        </tr>`;
    }).join('');

    const sigImg = S.sign_company_image
      ? `<div style="height:64px; display:flex; align-items:center; justify-content:center; margin:4px 0;"><img src="${esc(S.sign_company_image)}" alt="Chữ ký" style="max-height:60px; max-width:160px; object-fit:contain;"></div>`
      : `<div style="height:64px;"></div>`;

    const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<title>Bảng Kê Đối Soát ${esc(st.code)} — ${esc(supplier?.name || '')}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', Arial, sans-serif; background: #cbd5e1; color: #0f172a; font-size: 9.2pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .toolbar { position: sticky; top: 0; z-index: 99; background: #0f172a; color: #fff; padding: 10px 18px; display: flex; justify-content: space-between; align-items: center; }
  .tbtn { border: none; border-radius: 6px; padding: 7px 14px; font-weight: 700; cursor: pointer; background: #0284c7; color: #fff; }
  .sheet { width: 210mm; min-height: 296mm; margin: 14px auto; background: #fff; padding: 12mm 13mm; box-shadow: 0 4px 20px rgba(0,0,0,0.2); }
  .hdr { display: flex; justify-content: space-between; border-bottom: 2.5px solid ${C}; padding-bottom: 10px; margin-bottom: 12px; gap: 12px; }
  .brand { display: flex; gap: 10px; align-items: center; }
  .brand img { height: 46px; }
  .brand h2 { font-size: 12pt; font-weight: 900; color: ${C}; }
  h1 { text-align: center; font-size: 14pt; font-weight: 900; color: ${C}; margin: 6px 0 4px; text-transform: uppercase; }
  .sub { text-align: center; font-size: 9pt; color: #475569; margin-bottom: 10px; }
  .info { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 9px 12px; margin-bottom: 12px; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 9pt; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 8.7pt; }
  th { background: ${C}; color: #fff; padding: 6px 5px; border: 1px solid ${C}; }
  td { padding: 5px; border: 1px solid #cbd5e1; vertical-align: top; }
  tbody tr:nth-child(even) { background: #f8fafc; }
  .tc { text-align: center; } .tr { text-align: right; } .fw { font-weight: 700; }
  .summary { margin-top: 12px; margin-left: auto; width: 320px; background: #f0f9ff; border: 1px solid #7dd3fc; border-radius: 8px; padding: 10px 14px; font-size: 9.5pt; }
  .sum-row { display: flex; justify-content: space-between; margin-bottom: 4px; }
  .sum-total { border-top: 1px dashed #0284c7; padding-top: 6px; margin-top: 6px; font-size: 11pt; font-weight: 900; color: ${C}; }
  .signs { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 24px; text-align: center; page-break-inside: avoid; }
  @media print { body { background: #fff; } .toolbar { display: none !important; } .sheet { margin: 0; box-shadow: none; width: 100%; min-height: auto; padding: 8mm 10mm; } @page { size: A4 portrait; margin: 0; } }
</style>
</head>
<body>
  <div class="toolbar">
    <strong>📋 Bảng Kê Đối Soát Xưởng: ${esc(st.code)} — ${esc(supplier?.name || '')} (${items.length} lệnh)</strong>
    <button class="tbtn" onclick="window.print()">🖨️ In / Lưu PDF</button>
  </div>
  <div class="sheet">
    <div class="hdr">
      <div class="brand">
        <img src="/assets/logo.png" onerror="this.style.display='none'">
        <div>
          <h2>${esc(S.company_name || 'CÔNG TY TNHH TM DV IN TIA CHỚP')}</h2>
          <div style="font-size:8.3pt; color:#475569;">${esc(S.company_address || '')} • Hotline: ${esc(S.company_hotline || '')}</div>
        </div>
      </div>
      <div style="text-align:right; font-size:8.6pt;">
        <div>Mã bảng kê: <strong>${esc(st.code)}</strong></div>
        <div>Ngày lập: <strong>${fmtDate(st.created_at)}</strong></div>
        <div>Kỳ: <strong>${esc(periodText)}</strong></div>
      </div>
    </div>
    <h1>${esc(st.title)}</h1>
    <div class="sub">Chứng từ đối soát công nợ gia công giữa In Tia Chớp và Xưởng Gia Công</div>
    <div class="info">
      <div><strong>Xưởng gia công:</strong> ${esc(supplier?.name || '')}</div>
      <div><strong>SĐT / Liên hệ:</strong> ${esc(supplier?.phone || '—')} ${supplier?.contact_name ? `(${esc(supplier.contact_name)})` : ''}</div>
      <div><strong>Số lệnh in trong bảng kê:</strong> <strong>${items.length} hạng mục</strong></div>
      <div><strong>Ghi chú:</strong> ${esc(st.notes || 'Không có')}</div>
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:28px;">STT</th>
          <th style="width:68px;">Ngày</th>
          <th style="width:86px;">Mã Đơn</th>
          <th>Tên Ấn Phẩm</th>
          <th style="width:68px;">SL</th>
          <th class="tr" style="width:84px;">Giá ERP</th>
          <th class="tr" style="width:88px;">Giá Chốt</th>
          <th class="tr" style="width:76px;">Chênh Lệch</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="summary">
      <div class="sum-row"><span>Tổng giá dự kiến ERP:</span><strong>${money(erpTotal)} đ</strong></div>
      <div class="sum-row"><span>Chênh lệch đối soát:</span><strong>${diffTotal === 0 ? '0 đ' : (diffTotal > 0 ? '+' : '') + money(diffTotal) + ' đ'}</strong></div>
      <div class="sum-row sum-total"><span>TỔNG CHỐT THANH TOÁN:</span><span>${money(actualTotal)} đ</span></div>
    </div>
    <div class="signs">
      <div>
        <strong>ĐẠI DIỆN XƯỞNG GIA CÔNG</strong>
        <div style="font-size:8pt; color:#64748b; font-style:italic;">(Ký, ghi rõ họ tên xác nhận)</div>
        <div style="height:64px;"></div>
        <div style="font-weight:700;">${esc(supplier?.name || '')}</div>
      </div>
      <div>
        <strong>${esc(S.sign_company_label || 'ĐẠI DIỆN IN TIA CHỚP')}</strong>
        <div style="font-size:8pt; color:#64748b; font-style:italic;">(Ký, ghi rõ họ tên)</div>
        ${sigImg}
        <div style="font-weight:700;">${esc(S.sign_company_name || 'Dương Trần')}</div>
      </div>
    </div>
  </div>
</body>
</html>`;

    res.type('html').send(html);
  } catch (err) {
    res.status(500).send('Lỗi xuất bảng kê đối soát xưởng: ' + err.message);
  }
});

// ==========================================
// 3. CHI TIẾT LỆNH IN & LỊCH SỬ THANH TOÁN CỦA 1 XƯỞNG
// ==========================================
router.get('/:supplierId/detail', (req, res) => {
  try {
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(req.params.supplierId);
    if (!supplier) return res.status(404).json({ error: 'Không tìm thấy xưởng gia công' });

    const { from, to, reconcile_status } = req.query || {};
    const where = ["o.type = 'ORDER'", "o.status != 'CANCELLED'", "oi.supplier_id = ?"];
    const params = [supplier.id];
    const txWhere = ["type = 'EXPENSE_SUPPLIER'", "supplier_id = ?"];
    const txParams = [supplier.id];

    if (from) {
      where.push("date(o.created_at, '+7 hours') >= ?");
      params.push(from);
      txWhere.push("date(created_at, '+7 hours') >= ?");
      txParams.push(from);
    }
    if (to) {
      where.push("date(o.created_at, '+7 hours') <= ?");
      params.push(to);
      txWhere.push("date(created_at, '+7 hours') <= ?");
      txParams.push(to);
    }
    const notInStatementSql = `NOT EXISTS (
      SELECT 1 FROM supplier_statement_items ssi_f
      JOIN supplier_statements ss_f ON ss_f.id = ssi_f.statement_id
      WHERE ssi_f.order_item_id = oi.id AND ss_f.status != 'CANCELLED'
    )`;
    const inStatementSql = `EXISTS (
      SELECT 1 FROM supplier_statement_items ssi_f
      JOIN supplier_statements ss_f ON ss_f.id = ssi_f.statement_id
      WHERE ssi_f.order_item_id = oi.id AND ss_f.status != 'CANCELLED'
    )`;

    const filterMode = reconcile_status || 'NEED_RECONCILE';
    if (filterMode === 'NEED_RECONCILE') {
      where.push(notInStatementSql);
    } else if (filterMode === 'IN_STATEMENT') {
      where.push(inStatementSql);
    } else if (filterMode === 'UNRECONCILED' || filterMode === 'MATCHED') {
      where.push(notInStatementSql);
      where.push("COALESCE(oi.reconcile_status, 'UNRECONCILED') = ?");
      params.push(filterMode);
    } else if (filterMode === 'DISCREPANCY') {
      where.push("COALESCE(oi.reconcile_status, 'UNRECONCILED') = 'DISCREPANCY'");
    }

    const items = db.prepare(`
      SELECT
        oi.id, oi.order_id, oi.item_name, oi.size, oi.quantity, oi.unit, oi.specs, oi.status,
        oi.unit_cost, oi.total_cost, oi.actual_supplier_cost,
        COALESCE(oi.reconcile_status, 'UNRECONCILED') AS reconcile_status,
        COALESCE(oi.reconcile_note, '') AS reconcile_note,
        oi.reconciled_at, oi.reconciled_by,
        o.code AS order_code, o.created_at AS order_date, o.delivery_deadline, o.status AS order_status,
        c.name AS customer_name,
        (SELECT ss_c.code FROM supplier_statement_items ssi_c
         JOIN supplier_statements ss_c ON ss_c.id = ssi_c.statement_id
         WHERE ssi_c.order_item_id = oi.id AND ss_c.status != 'CANCELLED'
         ORDER BY ss_c.created_at DESC LIMIT 1) AS statement_code
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN customers c ON c.id = o.customer_id
      WHERE ${where.join(' AND ')}
      ORDER BY o.created_at DESC, oi.id ASC
      LIMIT 500
    `).all(...params).map(it => {
      const erpCost = Math.round(Number(it.total_cost) || 0);
      const actualCost = (it.actual_supplier_cost !== null && it.actual_supplier_cost !== undefined)
        ? Math.round(Number(it.actual_supplier_cost))
        : erpCost;
      return {
        ...it,
        total_cost: erpCost,
        effective_cost: actualCost,
        diff_cost: actualCost - erpCost
      };
    });

    const payments = db.prepare(`
      SELECT * FROM transactions
      WHERE ${txWhere.join(' AND ')}
      ORDER BY created_at DESC
      LIMIT 200
    `).all(...txParams);

    const erpTotal = items.reduce((a, i) => a + i.total_cost, 0);
    const effectiveTotal = items.reduce((a, i) => a + i.effective_cost, 0);
    const paidTotal = payments.reduce((a, p) => a + (Number(p.amount) || 0), 0);

    res.json({
      supplier,
      summary: {
        items_count: items.length,
        erp_total: erpTotal,
        effective_total: effectiveTotal,
        diff_total: effectiveTotal - erpTotal,
        paid_total: paidTotal,
        remaining_debt: effectiveTotal - paidTotal
      },
      items,
      payments
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 4. ĐỐI SOÁT LỆNH IN (TỪNG DÒNG HOẶC HÀNG LOẠT)
// ==========================================
router.put('/reconcile', (req, res) => {
  try {
    const list = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!list.length) return res.status(400).json({ error: 'Chưa chọn hạng mục để đối soát' });

    const validSt = new Set(['UNRECONCILED', 'MATCHED', 'DISCREPANCY']);
    const getItem = db.prepare('SELECT id, total_cost FROM order_items WHERE id = ?');
    const upd = db.prepare(`
      UPDATE order_items
      SET actual_supplier_cost = ?, reconcile_status = ?, reconcile_note = ?,
          reconciled_at = CASE WHEN ? = 'UNRECONCILED' THEN NULL ELSE CURRENT_TIMESTAMP END,
          reconciled_by = CASE WHEN ? = 'UNRECONCILED' THEN NULL ELSE ? END
      WHERE id = ?
    `);
    const actor = req.user?.full_name || req.user?.username || 'Admin';

    db.transaction(() => {
      for (const entry of list) {
        const row = getItem.get(entry.item_id);
        if (!row) continue;
        const erpCost = Math.round(Number(row.total_cost) || 0);
        const hasActual = entry.actual_supplier_cost !== undefined && entry.actual_supplier_cost !== null && entry.actual_supplier_cost !== '';
        const actualCost = hasActual ? Math.max(0, Math.round(Number(entry.actual_supplier_cost))) : null;
        let st = validSt.has(entry.reconcile_status) ? entry.reconcile_status : null;
        if (!st) {
          if (actualCost === null) st = 'MATCHED';
          else st = (actualCost === erpCost) ? 'MATCHED' : 'DISCREPANCY';
        }
        const finalActual = st === 'UNRECONCILED' ? null : (actualCost !== null ? actualCost : erpCost);
        const note = String(entry.reconcile_note ?? '').trim();
        upd.run(finalActual, st, note, st, st, actor, row.id);
      }
    })();

    res.json({ success: true, updated: list.length });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// 5. GHI NHẬN THANH TOÁN / TRẢ NỢ CHO XƯỞNG
// ==========================================
router.post('/:supplierId/pay', (req, res) => {
  try {
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(req.params.supplierId);
    if (!supplier) return res.status(404).json({ error: 'Không tìm thấy xưởng gia công' });

    const amount = Math.round(Number(req.body?.amount) || 0);
    if (amount <= 0) return res.status(400).json({ error: 'Số tiền thanh toán phải lớn hơn 0' });

    const payment_method = String(req.body?.payment_method || 'Chuyển khoản').trim();
    const ref_code = String(req.body?.reference_code || req.body?.ref_code || '').trim();
    const notes = String(req.body?.notes || `Thanh toán công nợ xưởng ${supplier.name}`).trim();
    const txId = `tx_sup_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    db.prepare(`
      INSERT INTO transactions (id, type, category, amount, payment_method, supplier_id, ref_code, notes, transaction_date)
      VALUES (?, 'EXPENSE_SUPPLIER', 'Thanh toán xưởng', ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `).run(txId, amount, payment_method, supplier.id, ref_code, notes);

    res.json({ success: true, id: txId });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/payments/:txId', (req, res) => {
  try {
    if (!['ADMIN', 'ACCOUNTANT'].includes(req.user?.role)) {
      return res.status(403).json({ error: 'Chỉ Admin hoặc Kế toán mới được xóa phiếu chi xưởng' });
    }
    const existing = db.prepare("SELECT id FROM transactions WHERE id = ? AND type = 'EXPENSE_SUPPLIER'").get(req.params.txId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phiếu chi xưởng' });
    db.prepare('DELETE FROM transactions WHERE id = ?').run(existing.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 6. XUẤT PHIẾU ĐỐI SOÁT CÔNG NỢ XƯỞNG (PDF / EXCEL)
// ==========================================
router.get('/:supplierId/export', async (req, res) => {
  try {
    const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(req.params.supplierId);
    if (!supplier) return res.status(404).send('Không tìm thấy xưởng gia công');
    const S = getSettings();
    const C = S.primary_color || '#0284c7';
    const format = req.query.format || 'html';
    const { from, to } = req.query || {};

    const where = ["o.type = 'ORDER'", "o.status != 'CANCELLED'", "oi.supplier_id = ?"];
    const params = [supplier.id];
    const txWhere = ["type = 'EXPENSE_SUPPLIER'", "supplier_id = ?"];
    const txParams = [supplier.id];

    if (from) {
      where.push("date(o.created_at, '+7 hours') >= ?"); params.push(from);
      txWhere.push("date(created_at, '+7 hours') >= ?"); txParams.push(from);
    }
    if (to) {
      where.push("date(o.created_at, '+7 hours') <= ?"); params.push(to);
      txWhere.push("date(created_at, '+7 hours') <= ?"); txParams.push(to);
    }

    const items = db.prepare(`
      SELECT oi.item_name, oi.quantity, oi.unit, oi.specs, oi.total_cost, oi.actual_supplier_cost,
             COALESCE(oi.reconcile_status, 'UNRECONCILED') AS reconcile_status,
             COALESCE(oi.reconcile_note, '') AS reconcile_note,
             o.code AS order_code, o.created_at AS order_date, c.name AS customer_name
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      LEFT JOIN customers c ON c.id = o.customer_id
      WHERE ${where.join(' AND ')}
      ORDER BY o.created_at ASC
    `).all(...params);

    const payments = db.prepare(`
      SELECT * FROM transactions WHERE ${txWhere.join(' AND ')} ORDER BY created_at ASC
    `).all(...txParams);

    const erpTotal = items.reduce((a, i) => a + Math.round(Number(i.total_cost) || 0), 0);
    const effectiveTotal = items.reduce((a, i) => a + Math.round(Number(i.actual_supplier_cost ?? i.total_cost) || 0), 0);
    const paidTotal = payments.reduce((a, p) => a + Math.round(Number(p.amount) || 0), 0);
    const remainingDebt = effectiveTotal - paidTotal;
    const periodText = (from || to) ? `${from ? fmtDate(from) : '...'} → ${to ? fmtDate(to) : '...'}` : 'Tất cả thời gian';

    if (format === 'xlsx') {
      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('DoiSoatXuong');
      const hex = C.replace('#', '').toUpperCase();

      ws.addRow([S.company_name || 'CÔNG TY TNHH TM DV IN TIA CHỚP']).font = { bold: true, size: 13 };
      ws.addRow([`BẢNG ĐỐI SOÁT CÔNG NỢ XƯỞNG GIA CÔNG — ${supplier.name.toUpperCase()}`]).font = { bold: true, size: 13, color: { argb: 'FF' + hex } };
      ws.addRow([`Kỳ đối soát: ${periodText}`, `SĐT Xưởng: ${supplier.phone || ''}`, `Ngày xuất: ${fmtDate(new Date().toISOString())}`]);
      ws.addRow([]);

      const hdr = ws.addRow(['STT', 'Ngày đặt', 'Mã đơn', 'Tên ấn phẩm & Quy cách', 'SL', 'ĐVT', 'Giá dự kiến ERP', 'Giá chốt xưởng', 'Chênh lệch', 'Trạng thái', 'Ghi chú']);
      hdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      hdr.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + hex } }; });

      const stLabel = { UNRECONCILED: 'Chưa đối soát', MATCHED: 'Đã khớp', DISCREPANCY: 'Có chênh lệch' };
      items.forEach((it, idx) => {
        const erpC = Math.round(Number(it.total_cost) || 0);
        const actC = Math.round(Number(it.actual_supplier_cost ?? it.total_cost) || 0);
        ws.addRow([idx + 1, fmtDate(it.order_date), it.order_code, it.item_name, it.quantity, it.unit || '', erpC, actC, actC - erpC, stLabel[it.reconcile_status] || '', it.reconcile_note || '']);
      });

      ws.addRow([]);
      ws.addRow(['', '', '', 'TỔNG CỘNG GIA CÔNG', '', '', erpTotal, effectiveTotal, effectiveTotal - erpTotal]).font = { bold: true };
      ws.addRow(['', '', '', 'ĐÃ THANH TOÁN XƯỞNG', '', '', '', paidTotal]).font = { bold: true };
      ws.addRow(['', '', '', 'CÒN PHẢI TRẢ XƯỞNG', '', '', '', remainingDebt]).font = { bold: true, color: { argb: 'FFDC2626' } };

      ws.columns.forEach(col => { col.width = 16; });
      ws.getColumn(1).width = 6;
      ws.getColumn(4).width = 36;

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="DoiSoat_${supplier.id}.xlsx"`);
      await wb.xlsx.write(res);
      return res.end();
    }

    const stLabelHtml = {
      UNRECONCILED: '<span style="color:#64748b;">Chưa đối soát</span>',
      MATCHED: '<span style="color:#16a34a; font-weight:700;">✓ Đã khớp</span>',
      DISCREPANCY: '<span style="color:#d97706; font-weight:700;">⚠ Chênh lệch</span>'
    };

    const rowsHtml = items.map((it, idx) => {
      const erpC = Math.round(Number(it.total_cost) || 0);
      const actC = Math.round(Number(it.actual_supplier_cost ?? it.total_cost) || 0);
      const diff = actC - erpC;
      return `
        <tr>
          <td class="tc">${idx + 1}</td>
          <td class="tc">${fmtDate(it.order_date)}</td>
          <td class="tc fw">${esc(it.order_code)}</td>
          <td><strong>${esc(it.item_name)}</strong>${it.reconcile_note ? `<div style="font-size:8pt; color:#b45309;">Ghi chú: ${esc(it.reconcile_note)}</div>` : ''}</td>
          <td class="tc">${money(it.quantity)} ${esc(it.unit || '')}</td>
          <td class="tr">${money(erpC)} đ</td>
          <td class="tr fw" style="color:${C};">${money(actC)} đ</td>
          <td class="tr" style="color:${diff > 0 ? '#dc2626' : (diff < 0 ? '#16a34a' : '#64748b')};">${diff === 0 ? '—' : (diff > 0 ? '+' : '') + money(diff) + ' đ'}</td>
          <td class="tc">${stLabelHtml[it.reconcile_status] || ''}</td>
        </tr>`;
    }).join('');

    const payRowsHtml = payments.map((p, idx) => `
      <tr>
        <td class="tc">${idx + 1}</td>
        <td class="tc">${fmtDate(p.created_at)}</td>
        <td>${esc(p.payment_method || 'Chuyển khoản')} ${p.ref_code ? `(${esc(p.ref_code)})` : ''}</td>
        <td>${esc(p.notes || '')}</td>
        <td class="tr fw" style="color:#16a34a;">${money(p.amount)} đ</td>
      </tr>
    `).join('');

    const sigImg = S.sign_company_image
      ? `<div style="height:64px; display:flex; align-items:center; justify-content:center; margin:4px 0;"><img src="${esc(S.sign_company_image)}" alt="Chữ ký" style="max-height:60px; max-width:160px; object-fit:contain;"></div>`
      : `<div style="height:64px;"></div>`;

    const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<title>Đối Soát Công Nợ Xưởng — ${esc(supplier.name)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', Arial, sans-serif; background: #cbd5e1; color: #0f172a; font-size: 9.2pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .toolbar { position: sticky; top: 0; z-index: 99; background: #0f172a; color: #fff; padding: 10px 18px; display: flex; justify-content: space-between; align-items: center; }
  .tbtn { border: none; border-radius: 6px; padding: 7px 14px; font-weight: 700; cursor: pointer; background: #0284c7; color: #fff; }
  .sheet { width: 210mm; min-height: 296mm; margin: 14px auto; background: #fff; padding: 12mm 13mm; box-shadow: 0 4px 20px rgba(0,0,0,0.2); }
  .hdr { display: flex; justify-content: space-between; border-bottom: 2.5px solid ${C}; padding-bottom: 10px; margin-bottom: 12px; gap: 12px; }
  .brand { display: flex; gap: 10px; align-items: center; }
  .brand img { height: 46px; }
  .brand h2 { font-size: 12pt; font-weight: 900; color: ${C}; }
  h1 { text-align: center; font-size: 14pt; font-weight: 900; color: ${C}; margin: 6px 0 4px; text-transform: uppercase; }
  .sub { text-align: center; font-size: 9pt; color: #475569; margin-bottom: 10px; }
  .info { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 9px 12px; margin-bottom: 12px; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 9pt; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 8.6pt; }
  th { background: ${C}; color: #fff; padding: 6px 5px; border: 1px solid ${C}; }
  td { padding: 5px; border: 1px solid #cbd5e1; vertical-align: top; }
  tbody tr:nth-child(even) { background: #f8fafc; }
  .tc { text-align: center; } .tr { text-align: right; } .fw { font-weight: 700; }
  .summary { margin-top: 12px; margin-left: auto; width: 320px; background: #f0f9ff; border: 1px solid #7dd3fc; border-radius: 8px; padding: 10px 14px; font-size: 9.5pt; }
  .sum-row { display: flex; justify-content: space-between; margin-bottom: 4px; }
  .sum-total { border-top: 1px dashed #0284c7; padding-top: 6px; margin-top: 6px; font-size: 11pt; font-weight: 900; color: #dc2626; }
  .signs { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 24px; text-align: center; page-break-inside: avoid; }
  @media print { body { background: #fff; } .toolbar { display: none !important; } .sheet { margin: 0; box-shadow: none; width: 100%; min-height: auto; padding: 8mm 10mm; } @page { size: A4 portrait; margin: 0; } }
</style>
</head>
<body>
  <div class="toolbar">
    <strong>🏭 Phiếu Đối Soát Công Nợ Xưởng: ${esc(supplier.name)} (${items.length} lệnh in)</strong>
    <button class="tbtn" onclick="window.print()">🖨️ In / Lưu PDF</button>
  </div>
  <div class="sheet">
    <div class="hdr">
      <div class="brand">
        <img src="/assets/logo.png" onerror="this.style.display='none'">
        <div>
          <h2>${esc(S.company_name || 'CÔNG TY TNHH TM DV IN TIA CHỚP')}</h2>
          <div style="font-size:8.3pt; color:#475569;">${esc(S.company_address || '')} • Hotline: ${esc(S.company_hotline || '')}</div>
        </div>
      </div>
      <div style="text-align:right; font-size:8.6pt;">
        <div>Ngày lập: <strong>${fmtDate(new Date().toISOString())}</strong></div>
        <div>Kỳ đối soát: <strong>${esc(periodText)}</strong></div>
      </div>
    </div>
    <h1>BẢNG ĐỐI SOÁT CÔNG NỢ XƯỞNG GIA CÔNG</h1>
    <div class="sub">Đối chiếu chi tiết lệnh in &amp; thanh toán giữa In Tia Chớp và Xưởng Gia Công</div>
    <div class="info">
      <div><strong>Xưởng gia công:</strong> ${esc(supplier.name)}</div>
      <div><strong>Chuyên môn:</strong> ${esc(supplier.specialty || 'Gia công in ấn')}</div>
      <div><strong>Liên hệ:</strong> ${esc(supplier.contact_name || '—')} • SĐT: <strong>${esc(supplier.phone || '—')}</strong></div>
      <div><strong>Tổng số lệnh in:</strong> <strong>${items.length} hạng mục</strong></div>
    </div>

    <div style="font-weight:800; font-size:9.5pt; color:${C}; margin-top:6px;">I. CHI TIẾT CÁC LỆNH IN GIA CÔNG</div>
    <table>
      <thead>
        <tr>
          <th style="width:28px;">STT</th>
          <th style="width:66px;">Ngày</th>
          <th style="width:82px;">Mã Đơn</th>
          <th>Tên Ấn Phẩm</th>
          <th style="width:65px;">SL</th>
          <th class="tr" style="width:80px;">Giá ERP</th>
          <th class="tr" style="width:84px;">Giá Chốt</th>
          <th class="tr" style="width:72px;">Chênh Lệch</th>
          <th style="width:76px;">Đối Soát</th>
        </tr>
      </thead>
      <tbody>${rowsHtml || '<tr><td colspan="9" class="tc">Chưa có lệnh in trong kỳ</td></tr>'}</tbody>
    </table>

    ${payments.length ? `
      <div style="font-weight:800; font-size:9.5pt; color:${C}; margin-top:14px;">II. LỊCH SỬ ĐÃ THANH TOÁN CHO XƯỞNG</div>
      <table>
        <thead><tr><th style="width:32px;">STT</th><th style="width:78px;">Ngày Trả</th><th style="width:150px;">Phương Thức</th><th>Ghi Chú</th><th class="tr" style="width:100px;">Số Tiền</th></tr></thead>
        <tbody>${payRowsHtml}</tbody>
      </table>
    ` : ''}

    <div class="summary">
      <div class="sum-row"><span>Tổng giá dự kiến ERP:</span><strong>${money(erpTotal)} đ</strong></div>
      <div class="sum-row"><span>Tổng giá chốt với xưởng:</span><strong style="color:${C};">${money(effectiveTotal)} đ</strong></div>
      <div class="sum-row"><span>Đã thanh toán xưởng:</span><strong style="color:#16a34a;">-${money(paidTotal)} đ</strong></div>
      <div class="sum-row sum-total"><span>CÒN PHẢI TRẢ XƯỞNG:</span><span>${money(remainingDebt)} đ</span></div>
    </div>

    <div class="signs">
      <div>
        <strong>ĐẠI DIỆN XƯỞNG GIA CÔNG</strong>
        <div style="font-size:8pt; color:#64748b; font-style:italic;">(Ký, ghi rõ họ tên xác nhận đối soát)</div>
        <div style="height:64px;"></div>
        <div style="font-weight:700;">${esc(supplier.name)}</div>
      </div>
      <div>
        <strong>${esc(S.sign_company_label || 'ĐẠI DIỆN IN TIA CHỚP')}</strong>
        <div style="font-size:8pt; color:#64748b; font-style:italic;">(Ký, ghi rõ họ tên)</div>
        ${sigImg}
        <div style="font-weight:700;">${esc(S.sign_company_name || 'Dương Trần')}</div>
      </div>
    </div>
  </div>
</body>
</html>`;

    res.type('html').send(html);
  } catch (err) {
    res.status(500).send('Lỗi xuất phiếu đối soát xưởng: ' + err.message);
  }
});

module.exports = router;

