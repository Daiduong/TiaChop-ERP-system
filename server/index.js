const express = require('express');
const cors = require('cors');
const path = require('path');
const apiRoutes = require('./api');
const { initDatabase } = require('./db');

const app = express();
const PORT = process.env.PORT || 4000;
app.disable('x-powered-by');

// Security headers nhẹ (không cần dependency ngoài)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Middleware (hỗ trợ giới hạn CORS_ORIGINS qua biến môi trường khi chạy production)
const allowedOrigins = String(process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
app.use(allowedOrigins.length ? cors({ origin: allowedOrigins, credentials: true }) : cors());
// Giữ raw body để xác thực chữ ký X-Hub-Signature-256 của Meta (tăng limit 15mb để hỗ trợ upload Excel/PDF/Ảnh đối soát)
app.use(express.json({ limit: '15mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true }));

// Serve static frontend (cache tài nguyên ảnh/assets 7 ngày; luôn không cache file .html để trình duyệt nhận bản cập nhật JS mới nhất ngay lập tức)
app.use('/assets', express.static(path.join(__dirname, '..', 'public', 'assets'), { maxAge: '7d', etag: true }));
app.use(express.static(path.join(__dirname, '..', 'public'), {
  etag: true,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }
  }
}));
app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads'), { maxAge: '7d', etag: true }));

// Mount API routes
const adminRoutes = require('./admin'); // tạo bảng users trước
const auth = require('./auth');
const backupRoutes = require('./backup');
const excelRoutes = require('./excel');
const cskhRoutes = require('./cskh');
const debtReminder = require('./debt_reminder');
const aiAssistant = require('./ai_assistant');
const tiers = require('./tiers');
const portal = require('./portal');
const autopilot = require('./autopilot');
const fanpageAI = require('./fanpage_ai');
const reorder = require('./reorder');

// Cổng Web-to-Print cho khách hàng (sử dụng cookie phiên riêng tc_portal_session)
app.use('/api/portal', portal.router);
app.get(['/portal', '/portal/'], (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'portal.html'));
});

// Webhook thanh toán VietQR (SePay / Casso) - xác thực bằng vietqr_webhook_secret
app.use('/api/webhooks', autopilot.webhookRouter);

// API Zero-Touch AI Print Autopilot (chỉ nội bộ đã đăng nhập)
app.use('/api/autopilot', auth.requireAuth, auth.requireRole('ADMIN', 'COORDINATOR', 'ACCOUNTANT'), autopilot.apiRouter);
app.use('/api/fanpage-ai', auth.requireAuth, auth.requireRole('ADMIN', 'SALES', 'COORDINATOR'), fanpageAI.router);
app.use('/api/reorder', auth.requireAuth, auth.requireRole('ADMIN', 'SALES', 'COORDINATOR', 'ACCOUNTANT'), reorder.router);

// Chỉ webhook của Meta là công khai (có xác thực verify token + chữ ký). Mọi API CSKH khác bắt buộc đăng nhập.
app.use('/api/cskh/webhook', cskhRoutes.webhook);
app.use('/api/cskh', auth.requireAuth, cskhRoutes);

app.use('/api/auth', auth.router);
app.use('/api/admin', auth.requireAuth, auth.requireRole('ADMIN'), adminRoutes);
app.use('/api/admin', auth.requireAuth, auth.requireRole('ADMIN'), debtReminder.router);
app.use('/api/admin', auth.requireAuth, auth.requireRole('ADMIN'), aiAssistant.router);
app.use('/api/admin', auth.requireAuth, auth.requireRole('ADMIN'), tiers.router);
app.use('/api/admin', auth.requireAuth, auth.requireRole('ADMIN'), require('./price-lists').router);
app.use('/api/admin/backup', auth.requireAuth, auth.requireRole('ADMIN'), backupRoutes);
app.use('/api/excel', auth.requireAuth, excelRoutes);
app.use('/api/finance', auth.requireAuth, auth.requireRole('ADMIN', 'ACCOUNTANT'));
app.use('/api/supplier-debt', auth.requireAuth, auth.requireRole('ADMIN', 'ACCOUNTANT', 'COORDINATOR'), require('./supplier_debt'));
app.use('/api/reports', auth.requireAuth, auth.requireRole('ADMIN', 'ACCOUNTANT'), require('./reports'));
app.use('/api/management-reports', auth.requireAuth, auth.requireRole('ADMIN', 'ACCOUNTANT'), require('./management_reports'));
app.post('/api/suppliers', auth.requireAuth, auth.requireRole('ADMIN', 'COORDINATOR'));
app.use('/api', auth.requireAuth, auth.maskCostForSales, apiRoutes);

// Đảm bảo mọi route /api/* không tồn tại trả về JSON 404 thay vì HTML index.html
app.use('/api', (req, res) => {
  res.status(404).json({ error: `API không tồn tại: ${req.method} ${req.originalUrl}` });
});

// Fallback to index.html for SPA
app.use((req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Global error handler: đảm bảo mọi lỗi bất ngờ trên /api/* đều trả JSON gọn, không lộ stack trace
app.use((err, req, res, next) => {
  console.error('❌ [Express Error]:', err.message);
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  if (req.originalUrl && req.originalUrl.startsWith('/api')) {
    return res.status(status).json({ error: err.message || 'Lỗi xử lý máy chủ' });
  }
  res.status(status).send('Đã xảy ra lỗi máy chủ.');
});

// Start server
const server = app.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`⚡ HỆ THỐNG ERP IN TIA CHỚP (ERP_TC) ĐÃ KHỞI CHẠY!`);
  console.log(`🌐 Truy cập ứng dụng: http://localhost:${PORT}`);
  console.log(`====================================================`);
  debtReminder.startDebtReminderScheduler();
  if (typeof backupRoutes.startDailyBackupScheduler === 'function') {
    backupRoutes.startDailyBackupScheduler();
  }
  if (typeof fanpageAI.startFanpageAIScheduler === 'function') {
    fanpageAI.startFanpageAIScheduler();
  }
  if (typeof reorder.startAutoReorderScheduler === 'function') {
    reorder.startAutoReorderScheduler();
  }
});

// Đóng kết nối SQLite an toàn khi tắt server (checkpoint WAL sạch sẽ)
function gracefulShutdown(signal) {
  console.log(`\n🛑 Nhận tín hiệu ${signal}, đang đóng máy chủ an toàn...`);
  server.close(() => {
    try { require('./db').db.close(); } catch (_) {}
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
