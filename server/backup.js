/**
 * MODULE BACKUP & RESTORE DỮ LIỆU TOÀN DIỆN (SQLITE DB)
 * Dành riêng cho vai trò ADMIN:
 * - Backup: Xuất file .db chuẩn của hệ thống để lưu trữ an toàn hoặc chuyển server.
 * - Restore: Nạp file .db backup lên hệ thống, kiểm tra tính toàn vẹn và khôi phục database.
 */

const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { db } = require('./db');
const { decryptSecret } = require('./crypto_vault');
const gdrive = require('./gdrive');

const DB_PATH = path.join(__dirname, '..', 'data', 'tiachop_erp.db');
const AUTO_BACKUP_DIR = path.join(__dirname, '..', 'data', 'auto_backups');
const AUTO_BACKUP_KEEP_DAYS = 14;

async function notifyBackupTelegram(text) {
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
  } catch (e) {
    console.warn('⚠️ [AutoBackup] Không gửi được thông báo Telegram:', e.message);
  }
}

async function runDailyAutoBackup({ force = false, notify = true } = {}) {
  if (!fs.existsSync(AUTO_BACKUP_DIR)) {
    fs.mkdirSync(AUTO_BACKUP_DIR, { recursive: true });
  }
  const vnNow = new Date(Date.now() + 7 * 3600000);
  const dateStr = vnNow.toISOString().slice(0, 10);
  const fileName = `tiachop_erp_auto_${dateStr}.db`;
  const destPath = path.join(AUTO_BACKUP_DIR, fileName);

  if (!force && fs.existsSync(destPath)) {
    return { skipped: true, file: fileName };
  }

  await db.backup(destPath);
  const stats = fs.statSync(destPath);
  const sizeMb = (stats.size / (1024 * 1024)).toFixed(2);

  // Dọn bản backup cũ, giữ tối đa AUTO_BACKUP_KEEP_DAYS bản gần nhất
  const files = fs.readdirSync(AUTO_BACKUP_DIR)
    .filter(f => f.startsWith('tiachop_erp_auto_') && f.endsWith('.db'))
    .sort()
    .reverse();
  const pruned = [];
  for (const oldFile of files.slice(AUTO_BACKUP_KEEP_DAYS)) {
    try {
      fs.unlinkSync(path.join(AUTO_BACKUP_DIR, oldFile));
      pruned.push(oldFile);
    } catch (_) {}
  }

  // Đẩy bản sao lưu .db lên Google Drive (Off-site Backup) nếu Admin đã cấu hình Google Drive
  let driveUrl = null;
  let driveError = null;
  try {
    if (gdrive.getGDriveConfig().is_configured) {
      const buf = fs.readFileSync(destPath);
      const drv = await gdrive.uploadBufferToGoogleDrive({
        buffer: buf,
        fileName: `[ERP-Backup] ${fileName}`,
        mimeType: 'application/x-sqlite3'
      });
      if (drv && drv.view_url) {
        driveUrl = drv.view_url;
        console.log(`☁️ [AutoBackup] Đã đẩy off-site backup lên Google Drive: ${driveUrl}`);
      }
    }
  } catch (e) {
    driveError = e.message;
    console.warn('⚠️ [AutoBackup] Không đẩy được backup lên Google Drive:', e.message);
  }

  if (notify) {
    const ordersCount = db.prepare('SELECT count(*) AS c FROM orders').get().c;
    const customersCount = db.prepare('SELECT count(*) AS c FROM customers').get().c;
    const driveLine = driveUrl
      ? `\n☁️ Google Drive: <a href="${driveUrl}">Đã đồng bộ Off-site</a>`
      : (driveError ? `\n⚠️ Google Drive: Lỗi (${driveError})` : '');
    await notifyBackupTelegram(
      `💾 <b>Sao lưu dữ liệu tự động thành công</b>\n` +
      `📁 File: <code>${fileName}</code> (${sizeMb} MB)\n` +
      `📊 Dữ liệu: <b>${ordersCount}</b> đơn hàng • <b>${customersCount}</b> khách hàng\n` +
      `🗂️ Đang lưu giữ: ${Math.min(files.length, AUTO_BACKUP_KEEP_DAYS)} bản gần nhất${driveLine}`
    );
  }

  console.log(`💾 [AutoBackup] Đã sao lưu ${fileName} (${sizeMb} MB)`);
  return { skipped: false, file: fileName, size_mb: sizeMb, kept: Math.min(files.length, AUTO_BACKUP_KEEP_DAYS), pruned, drive_url: driveUrl };
}

let autoBackupTimer = null;
function startDailyBackupScheduler() {
  if (autoBackupTimer) return;
  const tick = async () => {
    try {
      const vnNow = new Date(Date.now() + 7 * 3600000);
      const hour = vnNow.getUTCHours();
      // Chạy lúc 23h VN hàng ngày (hoặc chạy bù nếu ngày hôm nay chưa có bản sao lưu)
      if (hour >= 23) {
        await runDailyAutoBackup({ force: false, notify: true });
      }
    } catch (e) {
      console.error('❌ [AutoBackup] Lỗi sao lưu tự động:', e.message);
    }
  };
  autoBackupTimer = setInterval(tick, 15 * 60 * 1000);
  // Tạo ngay bản backup đầu tiên trong ngày nếu chưa có (im lặng, không spam Telegram khi restart)
  setTimeout(() => {
    runDailyAutoBackup({ force: false, notify: false }).catch(e => console.warn('⚠️ [AutoBackup]:', e.message));
  }, 5000);
}

// Tải file backup SQLite database
router.get('/download', async (req, res) => {
  try {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupFileName = `tiachop_erp_backup_${timestamp}.db`;
    const tempBackupPath = path.join(__dirname, '..', 'data', `temp_${Date.now()}.db`);

    // Dùng cơ chế online backup an toàn của better-sqlite3
    await db.backup(tempBackupPath);

    res.download(tempBackupPath, backupFileName, (err) => {
      // Dọn dẹp file tạm sau khi gửi xong
      if (fs.existsSync(tempBackupPath)) {
        fs.unlinkSync(tempBackupPath);
      }
      if (err && !res.headersSent) {
        res.status(500).json({ error: 'Lỗi tải file backup: ' + err.message });
      }
    });
  } catch (err) {
    res.status(500).json({ error: 'Lỗi tạo bản sao lưu: ' + err.message });
  }
});

// Khôi phục (Restore) từ file backup .db
// Nhận octet-stream hoặc binary buffer từ request
router.post('/restore', express.raw({ type: ['application/octet-stream', 'application/x-sqlite3', '*/*'], limit: '150mb' }), async (req, res) => {
  let tempUploadedPath = null;
  let preBackupPath = null;
  try {
    const fileBuffer = req.body;
    if (!fileBuffer || !Buffer.isBuffer(fileBuffer) || fileBuffer.length < 100) {
      return res.status(400).json({ error: 'File tải lên không hợp lệ hoặc rỗng' });
    }

    // Kiểm tra SQLite header chuẩn: "SQLite format 3\0"
    const header = fileBuffer.slice(0, 16).toString('utf8');
    if (!header.startsWith('SQLite format 3')) {
      return res.status(400).json({ error: 'File không phải là định dạng SQLite database hợp lệ' });
    }

    tempUploadedPath = path.join(__dirname, '..', 'data', `restore_verify_${Date.now()}.db`);
    fs.writeFileSync(tempUploadedPath, fileBuffer);

    // Kiểm tra các bảng cốt lõi trong file backup
    let testDb = null;
    let tableNames = [];
    try {
      testDb = new Database(tempUploadedPath, { readonly: true });
      const rows = testDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
      tableNames = rows.map(r => r.name);
    } catch (testErr) {
      return res.status(400).json({ error: 'Không thể đọc dữ liệu từ file backup: ' + testErr.message });
    } finally {
      if (testDb) testDb.close();
    }

    const requiredTables = ['orders', 'customers', 'suppliers'];
    const missingTables = requiredTables.filter(t => !tableNames.includes(t));
    if (missingTables.length > 0) {
      return res.status(400).json({ error: `File database thiếu các bảng bắt buộc: ${missingTables.join(', ')}` });
    }

    // Tạo bản backup an toàn trước khi restore phòng rủi ro
    preBackupPath = path.join(__dirname, '..', 'data', `pre_restore_backup_${Date.now()}.db`);
    await db.backup(preBackupPath);

    // Tiến hành restore: nạp dữ liệu từ tempUploadedPath vào db hiện tại
    const sourceDb = new Database(tempUploadedPath);
    // Khôi phục dữ liệu trực tiếp vào db đang chạy bằng online backup API
    await sourceDb.backup(DB_PATH);
    sourceDb.close();

    // Dọn dẹp
    if (fs.existsSync(tempUploadedPath)) fs.unlinkSync(tempUploadedPath);

    res.json({
      success: true,
      message: 'Khôi phục dữ liệu (Restore) thành công!',
      table_count: tableNames.length,
      pre_backup: path.basename(preBackupPath)
    });
  } catch (err) {
    if (tempUploadedPath && fs.existsSync(tempUploadedPath)) fs.unlinkSync(tempUploadedPath);
    res.status(500).json({ error: 'Lỗi khôi phục cơ sở dữ liệu: ' + err.message });
  }
});

// Lấy thông tin trạng thái database hiện tại
router.get('/info', (req, res) => {
  try {
    const stats = fs.statSync(DB_PATH);
    const tableCounts = {
      orders: db.prepare('SELECT count(*) as c FROM orders').get().c,
      customers: db.prepare('SELECT count(*) as c FROM customers').get().c,
      suppliers: db.prepare('SELECT count(*) as c FROM suppliers').get().c,
      users: db.prepare('SELECT count(*) as c FROM users').get().c,
      transactions: db.prepare('SELECT count(*) as c FROM transactions').get().c
    };

    res.json({
      database_size_bytes: stats.size,
      database_size_mb: (stats.size / (1024 * 1024)).toFixed(2),
      last_modified: stats.mtime,
      table_counts: tableCounts,
      gdrive_configured: gdrive.getGDriveConfig().is_configured,
      gdrive_folder_id: gdrive.getGDriveConfig().folder_id || ''
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Danh sách các bản backup tự động hàng ngày
router.get('/auto-list', (req, res) => {
  try {
    if (!fs.existsSync(AUTO_BACKUP_DIR)) return res.json([]);
    const list = fs.readdirSync(AUTO_BACKUP_DIR)
      .filter(f => f.startsWith('tiachop_erp_auto_') && f.endsWith('.db'))
      .sort()
      .reverse()
      .map(f => {
        const st = fs.statSync(path.join(AUTO_BACKUP_DIR, f));
        return { file: f, size_mb: (st.size / (1024 * 1024)).toFixed(2), created_at: st.mtime };
      });
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Chạy backup tự động ngay lập tức + gửi báo cáo Telegram
router.post('/auto-run', async (req, res) => {
  try {
    const result = await runDailyAutoBackup({ force: true, notify: true });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.runDailyAutoBackup = runDailyAutoBackup;
router.startDailyBackupScheduler = startDailyBackupScheduler;
module.exports = router;

