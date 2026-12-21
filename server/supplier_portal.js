// server/supplier_portal.js - Tầng 1: Cổng Xưởng Đối Tác (/supplier) — Nhận lệnh in & cập nhật tiến độ 1-click
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { db } = require('./db');
const { requireAuth, requireRole } = require('./auth');
const { logAudit } = require('./audit');
const { decryptSecret } = require('./crypto_vault');

// Migration idempotent: thêm portal_token & portal_enabled cho bảng suppliers
(function ensureSupplierPortalCols() {
  try {
    const cols = db.prepare('PRAGMA table_info(suppliers)').all().map(c => c.name);
    if (!cols.includes('portal_token')) db.exec('ALTER TABLE suppliers ADD COLUMN portal_token TEXT');
    if (!cols.includes('portal_enabled')) db.exec('ALTER TABLE suppliers ADD COLUMN portal_enabled INTEGER DEFAULT 1');
    const missing = db.prepare("SELECT id FROM suppliers WHERE portal_token IS NULL OR TRIM(portal_token) = ''").all();
    const upd = db.prepare('UPDATE suppliers SET portal_token = ? WHERE id = ?');
    missing.forEach(s => upd.run('sup_' + crypto.randomBytes(12).toString('hex'), s.id));
  } catch (e) {
    console.warn('⚠️ [SupplierPortal] Init warning:', e.message);
  }
})();

function getSupplierByToken(req) {
  const token = String(req.query.token || req.headers['x-supplier-token'] || req.body?.token || '').trim();
  if (!token) return null;
  const sup = db.prepare('SELECT id, name, phone, specialties, portal_token, COALESCE(portal_enabled, 1) AS portal_enabled FROM suppliers WHERE portal_token = ?').get(token);
  if (!sup || Number(sup.portal_enabled) !== 1) return null;
  return sup;
}

async function notifySupplierUpdateTelegram(text) {
  try {
    const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('telegram_bot_token', 'telegram_chat_id')").all();
    const cfg = {};
    rows.forEach(r => { cfg[r.key] = r.key === 'telegram_bot_token' ? decryptSecret(r.value) : r.value; });
    if (!cfg.telegram_bot_token || !cfg.telegram_chat_id) return;
    await fetch(`https://api.telegram.org/bot${cfg.telegram_bot_token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.telegram_chat_id, text, parse_mode: 'HTML' })
    });
  } catch (_) {}
}

// ==========================================
// 1. PUBLIC TOKEN-AUTHENTICATED WORKSHOP API
// ==========================================
router.get('/jobs', (req, res) => {
  try {
    const sup = getSupplierByToken(req);
    if (!sup) return res.status(401).json({ error: 'Link Cổng Xưởng không hợp lệ hoặc đã bị khóa. Vui lòng liên hệ In Tia Chớp để nhận link mới.' });

    const statusFilter = String(req.query.status || 'ACTIVE').toUpperCase();
    let statusWhere = "oi.status IN ('PENDING', 'PRINTING', 'DONE')";
    if (statusFilter === 'PENDING') statusWhere = "oi.status = 'PENDING'";
    else if (statusFilter === 'PRINTING') statusWhere = "oi.status = 'PRINTING'";
    else if (statusFilter === 'DONE') statusWhere = "oi.status = 'DONE'";
    else if (statusFilter === 'ACTIVE') statusWhere = "oi.status IN ('PENDING', 'PRINTING')";

    // TUYỆT ĐỐI KHÔNG TRẢ GIÁ BÁN / TÊN KHÁCH / SĐT KHÁCH RA CỔNG XƯỞNG
    const jobs = db.prepare(`
      SELECT oi.id, oi.order_id, oi.item_name, oi.size, oi.quantity, oi.unit,
        oi.paper_gsm, oi.specs, oi.imposition_info, oi.file_url,
        oi.unit_cost, oi.total_cost, oi.status, oi.delivery_time,
        o.code AS order_code, o.delivery_deadline, o.created_at AS order_created_at, o.notes AS order_notes
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE oi.supplier_id = ?
        AND o.type = 'ORDER'
        AND COALESCE(o.status, '') != 'CANCELLED'
        AND ${statusWhere}
      ORDER BY
        CASE oi.status WHEN 'PENDING' THEN 1 WHEN 'PRINTING' THEN 2 ELSE 3 END ASC,
        o.created_at DESC
      LIMIT 150
    `).all(sup.id);

    const counts = db.prepare(`
      SELECT
        COUNT(CASE WHEN oi.status = 'PENDING' THEN 1 END) AS pending_count,
        COUNT(CASE WHEN oi.status = 'PRINTING' THEN 1 END) AS printing_count,
        COUNT(CASE WHEN oi.status = 'DONE' THEN 1 END) AS done_count
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE oi.supplier_id = ? AND o.type = 'ORDER' AND COALESCE(o.status, '') != 'CANCELLED'
    `).get(sup.id);

    res.json({
      supplier: { id: sup.id, name: sup.name, phone: sup.phone, specialties: sup.specialties },
      counts,
      jobs
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/jobs/:itemId/status', (req, res) => {
  try {
    const sup = getSupplierByToken(req);
    if (!sup) return res.status(401).json({ error: 'Link Cổng Xưởng không hợp lệ' });

    const nextStatus = String(req.body?.status || '').toUpperCase();
    if (!['PRINTING', 'DONE'].includes(nextStatus)) {
      return res.status(400).json({ error: 'Trạng thái hợp lệ chỉ gồm PRINTING hoặc DONE' });
    }

    const item = db.prepare(`
      SELECT oi.*, o.code AS order_code, o.status AS order_status
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE oi.id = ? AND oi.supplier_id = ?
    `).get(req.params.itemId, sup.id);
    if (!item) return res.status(404).json({ error: 'Không tìm thấy lệnh in thuộc xưởng của bạn' });
    if (['DELIVERING', 'COMPLETED', 'CANCELLED'].includes(item.order_status)) {
      return res.status(400).json({ error: 'Đơn hàng đã giao / hoàn thành / hủy, không thể đảo ngược trạng thái xưởng' });
    }

    let nextOrderStatus = item.order_status;
    db.transaction(() => {
      db.prepare('UPDATE order_items SET status = ? WHERE id = ?').run(nextStatus, item.id);

      const allItems = db.prepare("SELECT status FROM order_items WHERE order_id = ? AND status != 'CANCELLED'").all(item.order_id);
      if (nextStatus === 'PRINTING' && ['ORDER_CONFIRMED', 'PENDING_REVIEW'].includes(item.order_status)) {
        nextOrderStatus = 'IN_PRODUCTION';
        db.prepare('UPDATE orders SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(nextOrderStatus, item.order_id);
      } else if (nextStatus === 'DONE' && allItems.length > 0 && allItems.every(x => x.status === 'DONE')) {
        if (!['DELIVERING', 'COMPLETED', 'CANCELLED'].includes(item.order_status)) {
          nextOrderStatus = 'PRODUCED';
          db.prepare('UPDATE orders SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(nextOrderStatus, item.order_id);
        }
      }
    })();

    logAudit(null, {
      action: 'SUPPLIER_JOB_UPDATE',
      entity_type: 'ORDER_ITEM',
      entity_id: item.id,
      entity_code: item.order_code,
      summary: `Xưởng [${sup.name}] cập nhật "${item.item_name}" (${item.order_code}): ${item.status} → ${nextStatus}`,
      old_value: item.status,
      new_value: nextStatus
    });

    const icon = nextStatus === 'DONE' ? '✅' : '🖨️';
    const label = nextStatus === 'DONE' ? 'ĐÃ IN XONG (Chờ lấy hàng)' : 'ĐÃ NHẬN FILE & ĐANG IN';
    notifySupplierUpdateTelegram(
      `${icon} <b>Cập nhật từ Xưởng ${sup.name}</b>\n` +
      `📦 Đơn: <code>${item.order_code}</code> — ${item.item_name} (${item.quantity} ${item.unit || ''})\n` +
      `🔄 Trạng thái: <b>${label}</b>${nextOrderStatus === 'PRODUCED' ? '\n🎉 Toàn bộ đơn đã có hàng — sẵn sàng giao khách!' : ''}`
    ).catch(() => {});

    res.json({ success: true, item_id: item.id, status: nextStatus, order_status: nextOrderStatus });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 2. ADMIN API: LẤY & LÀM MỚI LINK CỔNG XƯỞNG
// ==========================================
router.get('/admin/links', requireAuth, requireRole('ADMIN', 'COORDINATOR'), (req, res) => {
  try {
    const rows = db.prepare('SELECT id, name, phone, portal_token, COALESCE(portal_enabled, 1) AS portal_enabled FROM suppliers ORDER BY name ASC').all();
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/admin/regenerate-token/:supplierId', requireAuth, requireRole('ADMIN', 'COORDINATOR'), (req, res) => {
  try {
    const newToken = 'sup_' + crypto.randomBytes(12).toString('hex');
    const r = db.prepare('UPDATE suppliers SET portal_token = ? WHERE id = ?').run(newToken, req.params.supplierId);
    if (r.changes === 0) return res.status(404).json({ error: 'Không tìm thấy xưởng' });
    res.json({ success: true, portal_token: newToken });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = { router };
