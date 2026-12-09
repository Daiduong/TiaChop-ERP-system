const express = require('express');
const cors = require('cors');
const path = require('path');
const apiRoutes = require('./api');
const { initDatabase } = require('./db');

const app = express();
const PORT = process.env.PORT || 4000;

// Middleware (hỗ trợ giới hạn CORS_ORIGINS qua biến môi trường khi chạy production)
const allowedOrigins = String(process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
app.use(allowedOrigins.length ? cors({ origin: allowedOrigins, credentials: true }) : cors());
// Giữ raw body để xác thực chữ ký X-Hub-Signature-256 của Meta (tăng limit 15mb để hỗ trợ upload Excel/PDF/Ảnh đối soát)
app.use(express.json({ limit: '15mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true }));

// Serve static frontend
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads')));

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

// Cổng Web-to-Print cho khách hàng (sử dụng cookie phiên riêng tc_portal_session)
app.use('/api/portal', portal.router);
app.get(['/portal', '/portal/'], (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'portal.html'));
});

// Webhook thanh toán VietQR (SePay / Casso) - xác thực bằng vietqr_webhook_secret
app.use('/api/webhooks', autopilot.webhookRouter);

// API Zero-Touch AI Print Autopilot (chỉ nội bộ đã đăng nhập)
app.use('/api/autopilot', auth.requireAuth, auth.requireRole('ADMIN', 'COORDINATOR', 'ACCOUNTANT'), autopilot.apiRouter);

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

// Start server
app.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`⚡ HỆ THỐNG ERP IN TIA CHỚP (ERP_TC) ĐÃ KHỞI CHẠY!`);
  console.log(`🌐 Truy cập ứng dụng: http://localhost:${PORT}`);
  console.log(`====================================================`);
  debtReminder.startDebtReminderScheduler();
  if (typeof backupRoutes.startDailyBackupScheduler === 'function') {
    backupRoutes.startDailyBackupScheduler();
  }
});
