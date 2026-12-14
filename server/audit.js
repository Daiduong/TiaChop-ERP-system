// server/audit.js - Nhật ký kiểm toán (Audit Log) cho các thao tác nhạy cảm (xóa/hủy đơn, thu tiền, sửa giá vốn)
const express = require('express');
const router = express.Router();
const { db } = require('./db');

db.exec(`
  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    user_name TEXT,
    user_role TEXT,
    action TEXT NOT NULL,
    entity_type TEXT,
    entity_id TEXT,
    entity_code TEXT,
    summary TEXT,
    old_value TEXT,
    new_value TEXT,
    ip TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
`);

function logAudit(req, { action, entity_type = '', entity_id = '', entity_code = '', summary = '', old_value = null, new_value = null } = {}) {
  try {
    const id = `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const ip = req
      ? String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim()
      : 'system';
    const userId = req?.user?.id || 'system';
    const userName = req?.user?.full_name || req?.user?.username || 'Hệ thống';
    const userRole = req?.user?.role || 'SYSTEM';
    const oldStr = old_value !== null && old_value !== undefined
      ? (typeof old_value === 'string' ? old_value : JSON.stringify(old_value)).slice(0, 1000)
      : null;
    const newStr = new_value !== null && new_value !== undefined
      ? (typeof new_value === 'string' ? new_value : JSON.stringify(new_value)).slice(0, 1000)
      : null;

    db.prepare(`
      INSERT INTO audit_logs (id, user_id, user_name, user_role, action, entity_type, entity_id, entity_code, summary, old_value, new_value, ip)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, userName, userRole, String(action || 'UNKNOWN'), entity_type, entity_id, entity_code, String(summary || '').slice(0, 500), oldStr, newStr, ip);
    return id;
  } catch (err) {
    console.warn('⚠️ [AuditLog]:', err.message);
    return null;
  }
}

router.get('/audit-logs', (req, res) => {
  try {
    const limit = Math.min(300, Math.max(10, parseInt(req.query.limit, 10) || 80));
    const action = String(req.query.action || '').trim();
    const rows = action
      ? db.prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(action, limit)
      : db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC, rowid DESC LIMIT ?').all(limit);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = { router, logAudit };
