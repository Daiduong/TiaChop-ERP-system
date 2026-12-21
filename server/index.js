const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const apiRoutes = require('./api');
const { db, initDatabase } = require('./db');
const { gzipCompression, securityHeaders, createRateLimiter, healthCheckHandler, pruneOldLogs } = require('./middleware');

const app = express();
const PORT = process.env.PORT || 4000;
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security headers & Nén Gzip tự động (giảm 75-80% băng thông HTML/JS/CSS/JSON)
app.use(securityHeaders());
app.use(gzipCompression(1024));

// Middleware (hỗ trợ giới hạn CORS_ORIGINS qua biến môi trường khi chạy production)
const allowedOrigins = String(process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
app.use(allowedOrigins.length ? cors({ origin: allowedOrigins, credentials: true }) : cors());
// Giữ raw body để xác thực chữ ký X-Hub-Signature-256 của Meta (tăng limit 15mb để hỗ trợ upload Excel/PDF/Ảnh đối soát)
app.use(express.json({ limit: '15mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true }));

// Server-Side Include (SSI) cho public/index.html + public/partials/modals.html (tự nhận thay đổi theo mtime, không thêm request phía trình duyệt)
const INDEX_HTML_PATH = path.join(__dirname, '..', 'public', 'index.html');
const MODALS_HTML_PATH = path.join(__dirname, '..', 'public', 'partials', 'modals.html');
let indexHtmlCache = { mtimeKey: '', html: '' };
function renderIndexHtml() {
  const s1 = fs.statSync(INDEX_HTML_PATH).mtimeMs;
  const s2 = fs.existsSync(MODALS_HTML_PATH) ? fs.statSync(MODALS_HTML_PATH).mtimeMs : 0;
  const key = `${s1}_${s2}`;
  if (indexHtmlCache.mtimeKey === key && indexHtmlCache.html) return indexHtmlCache.html;
  let html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  if (html.includes('<!-- INCLUDE:partials/modals.html -->') && fs.existsSync(MODALS_HTML_PATH)) {
    const modals = fs.readFileSync(MODALS_HTML_PATH, 'utf8');
    html = html.replace('<!-- INCLUDE:partials/modals.html -->', modals);
  }
  indexHtmlCache = { mtimeKey: key, html };
  return html;
}
function sendRenderedIndex(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.send(renderIndexHtml());
}

// Serve static frontend (cache ảnh/assets 7 ngày; luôn xác thực lại ETag cho .html/.js/.css để nhận bản cập nhật mới ngay khi deploy VPS)
app.get(['/', '/index.html'], sendRenderedIndex);
app.use('/assets', express.static(path.join(__dirname, '..', 'public', 'assets'), { maxAge: '7d', etag: true }));
app.use(express.static(path.join(__dirname, '..', 'public'), {
  etag: true,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
  }
}));
// Khóa truy cập công khai vào /uploads/portal (không phục vụ file thiết kế khách trực tiếp từ ổ cứng VPS)
app.use('/uploads/portal', (req, res) => {
  res.status(403).json({ error: 'File thiết kế được lưu trữ an toàn trên Google Drive, không truy cập trực tiếp qua máy chủ.' });
});
app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads'), { maxAge: '7d', etag: true }));

// Health check công khai (giám sát uptime / RAM / SQLite)
app.get('/api/health', healthCheckHandler(db));

// Rate limit chống brute-force trên các endpoint đăng nhập (tối đa 15 lần / 15 phút / IP)
const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Bạn đã thử đăng nhập quá nhiều lần. Vui lòng chờ 15 phút rồi thử lại.'
});
app.use('/api/auth/login', loginRateLimiter);
app.use('/api/portal/auth/login', loginRateLimiter);
app.use('/api/partner/auth/login', loginRateLimiter);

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
const seoAI = require('./seo_ai');
const salesAI = require('./sales_ai');
const aiBrain = require('./ai_brain');
const reorder = require('./reorder');
const supplierPortal = require('./supplier_portal');
const partnerPortal = require('./partner_portal');

// Cổng Web-to-Print cho khách hàng (sử dụng cookie phiên riêng tc_portal_session)
app.use('/api/portal', portal.router);
app.get(['/portal', '/portal/'], (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'portal.html'));
});

// Tầng 1: Cổng Xưởng Đối Tác (/supplier?token=...) — 1-click nhận bài & báo xong
app.use('/api/supplier-portal', supplierPortal.router);
app.get(['/supplier', '/supplier/'], (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'supplier.html'));
});

// Tầng 2: Cổng Đối Tác / Designer / Agency (/partner) — Báo giá White-Label & Hoa hồng
app.use('/api/partner', partnerPortal.router);
app.get(['/partner', '/partner/'], (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'partner.html'));
});

// Webhook thanh toán VietQR (SePay / Casso) - xác thực bằng vietqr_webhook_secret
app.use('/api/webhooks', autopilot.webhookRouter);

// API Zero-Touch AI Print Autopilot (chỉ nội bộ đã đăng nhập)
app.use('/api/autopilot', auth.requireAuth, auth.requireRole('ADMIN', 'COORDINATOR', 'ACCOUNTANT'), autopilot.apiRouter);
app.use('/api/fanpage-ai', auth.requireAuth, auth.requireRole('ADMIN', 'SALES', 'COORDINATOR'), fanpageAI.router);
app.use('/api/seo-ai', auth.requireAuth, auth.requireRole('ADMIN', 'SALES', 'COORDINATOR'), seoAI.router);
app.use('/api/sales-ai', auth.requireAuth, auth.requireRole('ADMIN', 'SALES', 'COORDINATOR', 'ACCOUNTANT'), salesAI.router);
app.use('/api/ai-brain', auth.requireAuth, aiBrain.router);
app.use('/api/reorder', auth.requireAuth, auth.requireRole('ADMIN', 'SALES', 'COORDINATOR', 'ACCOUNTANT'), reorder.router);

// Chỉ webhook của Meta là công khai (có xác thực verify token + chữ ký). Mọi API CSKH khác bắt buộc đăng nhập.
app.use('/api/cskh/webhook', cskhRoutes.webhook);
app.use('/api/cskh', auth.requireAuth, cskhRoutes);

app.use('/api/auth', auth.router);
app.use('/api/admin', auth.requireAuth, auth.requireRole('ADMIN'), adminRoutes);
app.use('/api/admin', auth.requireAuth, auth.requireRole('ADMIN'), require('./audit').router);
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

// Đảm bảo mọi index cho các bảng được tạo sau db.js (auth, reports, supplier_debt, AI modules)
(function ensureAllIndexes() {
  const idxSqls = [
    'CREATE INDEX IF NOT EXISTS idx_orders_vat_invoice ON orders(vat_invoice_id)',
    'CREATE INDEX IF NOT EXISTS idx_orders_created_by_user ON orders(created_by_user_id)',
    'CREATE INDEX IF NOT EXISTS idx_statements_customer ON statements(customer_id)',
    'CREATE INDEX IF NOT EXISTS idx_statement_orders_order ON statement_orders(order_id)',
    'CREATE INDEX IF NOT EXISTS idx_supplier_statements_sup ON supplier_statements(supplier_id)',
    'CREATE INDEX IF NOT EXISTS idx_supplier_statement_items_oi ON supplier_statement_items(order_item_id)',
    'CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)',
    'CREATE INDEX IF NOT EXISTS idx_job_tickets_lookup ON job_tickets(order_id, supplier_id, status)',
    'CREATE INDEX IF NOT EXISTS idx_customer_contacts_cust ON customer_contacts(customer_id)',
    'CREATE INDEX IF NOT EXISTS idx_chat_conv_channel_ext ON chat_conversations(channel_id, external_user_id)',
    'CREATE INDEX IF NOT EXISTS idx_chat_conv_cust ON chat_conversations(customer_id)',
    'CREATE INDEX IF NOT EXISTS idx_seo_articles_cluster ON seo_articles(cluster_id)',
    'CREATE INDEX IF NOT EXISTS idx_seo_audits_created ON seo_audits(created_at DESC)'
  ];
  for (const sql of idxSqls) {
    try { db.exec(sql); } catch (_) {}
  }
})();

// Đảm bảo mọi route /api/* không tồn tại trả về JSON 404 thay vì HTML index.html
app.use('/api', (req, res) => {
  res.status(404).json({ error: `API không tồn tại: ${req.method} ${req.originalUrl}` });
});

// Fallback to rendered index.html for SPA
app.use((req, res) => {
  sendRenderedIndex(req, res);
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
  if (typeof seoAI.startSeoAiScheduler === 'function') {
    seoAI.startSeoAiScheduler();
  }
  if (typeof salesAI.startSalesAiScheduler === 'function') {
    salesAI.startSalesAiScheduler();
  }
  if (typeof reorder.startAutoReorderScheduler === 'function') {
    reorder.startAutoReorderScheduler();
  }
  // Tự mã hóa mọi token/API key plaintext còn sót lại trong SQLite (AES-256-GCM)
  try {
    const { migrateExistingSecrets } = require('./crypto_vault');
    const encCount = migrateExistingSecrets(db);
    if (encCount > 0) console.log(`🔐 [CryptoVault] Đã mã hóa AES-256-GCM cho ${encCount} secret trong SQLite.`);
  } catch (e) { console.warn('⚠️ [CryptoVault] Migration warning:', e.message); }
  // Tự dọn log AI quá 90 ngày mỗi 24h giữ SQLite gọn nhẹ
  pruneOldLogs(db, 90);
  const pruneTimer = setInterval(() => pruneOldLogs(db, 90), 24 * 3600 * 1000);
  if (pruneTimer.unref) pruneTimer.unref();
});

process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [UnhandledRejection]:', reason && reason.message ? reason.message : reason);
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
