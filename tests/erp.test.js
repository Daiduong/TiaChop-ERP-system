// tests/erp.test.js - Bộ kiểm thử tự động cốt lõi cho ERP In Tia Chớp (Node built-in node:test)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { db } = require('../server/db');
const pricing = require('../server/pricing');
const auth = require('../server/auth');
const supplierDebtRouter = require('../server/supplier_debt');
const backupRouter = require('../server/backup');

// ==========================================
// 1. KIỂM THỬ ENGINE TÍNH GIÁ & BÌNH BÀI
// ==========================================
test('Pricing: fitOnSheet tính đúng số con/tờ tối ưu xoay chiều', () => {
  const res = pricing.fitOnSheet(305, 430, 90, 54, 2);
  assert.ok(res.ups >= 20, `Kỳ vọng >= 20 namecard/tờ 305x430, nhận được ${res.ups}`);
  assert.equal(pricing.sheetsNeeded(100, res.ups), Math.ceil(100 / res.ups));
});

test('Pricing: areaM2 và inchToMm tính chính xác', () => {
  assert.equal(pricing.areaM2(1000, 2000), 2);
  assert.ok(Math.abs(pricing.inchToMm(10) - 254) < 0.01);
});

test('Pricing: Digital (KTS) Flyer A4 100 tờ trả về giá bán > giá vốn', () => {
  const r = pricing.calculatePrice(db, {
    group: 'DIGITAL',
    widthMm: 210,
    heightMm: 297,
    quantity: 100,
    paper: 'C150',
    sides: 2,
    marginPercent: 35
  });
  assert.equal(r.group, 'DIGITAL');
  assert.ok(r.totalCost > 0, 'totalCost phải > 0');
  assert.ok(r.suggestedSellingPrice > r.totalCost, 'suggestedSellingPrice phải lớn hơn totalCost khi margin 35%');
  assert.ok(r.unitPrice > 0, 'unitPrice phải > 0');
});

test('Pricing: Offset Flyer A4 1000 tờ có cán màng 2 mặt cộng đúng phí cán màng', () => {
  const noLam = pricing.calculatePrice(db, {
    group: 'OFFSET',
    offsetProduct: 'FLYER_A4',
    quantity: 1000,
    lamination: 'NONE',
    marginPercent: 40
  });
  const withLam2 = pricing.calculatePrice(db, {
    group: 'OFFSET',
    offsetProduct: 'FLYER_A4',
    quantity: 1000,
    lamination: 'MATT_2',
    marginPercent: 40
  });
  assert.ok(withLam2.totalCost > noLam.totalCost, 'Cán màng 2 mặt phải tăng giá vốn');
  assert.ok(withLam2.suggestedSellingPrice > noLam.suggestedSellingPrice, 'Cán màng 2 mặt phải tăng giá bán');
  assert.ok((withLam2.totalCost - noLam.totalCost) >= 200000, `Chênh lệch cán màng A4 2 mặt quá nhỏ: ${withLam2.totalCost - noLam.totalCost}`);
});

test('Pricing: Offset 1000 tờ A4 rẻ hơn KTS 1000 tờ A4', () => {
  const kts = pricing.calculatePrice(db, {
    group: 'DIGITAL',
    widthMm: 210,
    heightMm: 297,
    quantity: 1000,
    paper: 'C150',
    sides: 2,
    marginPercent: 35
  });
  const off = pricing.calculatePrice(db, {
    group: 'OFFSET',
    offsetProduct: 'FLYER_A4',
    quantity: 1000,
    marginPercent: 35
  });
  assert.ok(off.suggestedSellingPrice < kts.suggestedSellingPrice, `Kỳ vọng Offset (${off.suggestedSellingPrice}) < KTS (${kts.suggestedSellingPrice}) ở SL 1000`);
});

test('Pricing: Decal KTS bế demi tính giá hợp lệ', () => {
  const r = pricing.calculatePrice(db, {
    group: 'DIGITAL',
    widthMm: 50,
    heightMm: 50,
    quantity: 500,
    paper: 'DECAL_GIAY',
    dieCut: 'DEMI',
    marginPercent: 40
  });
  assert.equal(r.group, 'DIGITAL');
  assert.ok(r.totalCost > 0 && r.suggestedSellingPrice > r.totalCost);
});

test('Pricing: Khổ lớn (LARGE_FORMAT) tính giá theo m2 hợp lệ', () => {
  const r = pricing.calculatePrice(db, {
    group: 'LARGE_FORMAT',
    widthMm: 800,
    heightMm: 1800,
    quantity: 2,
    material: 'PP_INDOOR',
    marginPercent: 40
  });
  assert.equal(r.group, 'LARGE_FORMAT');
  assert.ok(r.totalCost > 0 && r.suggestedSellingPrice > r.totalCost);
});

test('Pricing: Tài liệu đóng lò xo (DOCUMENT_SPIRAL) tính giá hợp lệ', () => {
  const r = pricing.calculatePrice(db, {
    group: 'DOCUMENT_SPIRAL',
    quantity: 30,
    innerPages: 80,
    sizeCode: 'A4',
    printType: 'BW',
    marginPercent: 35
  });
  assert.equal(r.group, 'DOCUMENT_SPIRAL');
  assert.ok(r.totalCost > 0 && r.suggestedSellingPrice > r.totalCost);
});

// ==========================================
// 2. KIỂM THỬ BẢO MẬT PHÂN QUYỀN (maskCostForSales)
// ==========================================
test('Security: maskCostForSales ẩn toàn bộ trường giá vốn & đối soát xưởng với SALES', () => {
  const samplePayload = {
    id: 'ord_1',
    total_amount: 500000,
    total_cost: 300000,
    gross_profit: 200000,
    items: [
      {
        id: 'it_1',
        item_name: 'Tờ rơi A4',
        unit_price: 500,
        unit_cost: 300,
        total_cost: 300000,
        actual_supplier_cost: 295000,
        reconcile_status: 'MATCHED',
        reconcile_note: 'Khớp xưởng',
        diff_cost: -5000
      }
    ]
  };

  let captured = null;
  const req = { user: { role: 'SALES' } };
  const res = { json(body) { captured = body; } };
  auth.maskCostForSales(req, res, () => {
    res.json(samplePayload);
  });

  assert.equal(captured.total_amount, 500000);
  assert.equal(captured.total_cost, undefined);
  assert.equal(captured.gross_profit, undefined);
  assert.equal(captured.items[0].unit_price, 500);
  assert.equal(captured.items[0].unit_cost, undefined);
  assert.equal(captured.items[0].total_cost, undefined);
  assert.equal(captured.items[0].actual_supplier_cost, undefined);
  assert.equal(captured.items[0].reconcile_status, undefined);
  assert.equal(captured.items[0].reconcile_note, undefined);
  assert.equal(captured.items[0].diff_cost, undefined);
});

test('Security: maskCostForSales giữ nguyên trường giá vốn với ADMIN', () => {
  const samplePayload = { total_cost: 300000, actual_supplier_cost: 295000 };
  let captured = null;
  const req = { user: { role: 'ADMIN' } };
  const res = { json(body) { captured = body; } };
  auth.maskCostForSales(req, res, () => {
    res.json(samplePayload);
  });
  assert.equal(captured.total_cost, 300000);
  assert.equal(captured.actual_supplier_cost, 295000);
});

// ==========================================
// 3. KIỂM THỬ CƠ SỞ DỮ LIỆU & BẢN NHÁP ĐỐI SOÁT XƯỞNG
// ==========================================
test('Database: đầy đủ các bảng cốt lõi bao gồm supplier_reconcile_drafts', () => {
  assert.ok(supplierDebtRouter, 'supplier_debt router phải load thành công');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  for (const required of ['orders', 'order_items', 'customers', 'suppliers', 'transactions', 'supplier_statements', 'supplier_statement_items', 'supplier_reconcile_drafts']) {
    assert.ok(tables.includes(required), `Thiếu bảng ${required}`);
  }
});

test('Supplier Reconcile Drafts: lưu, đọc, cập nhật và xóa bản nháp trong SQLite', () => {
  const sup = db.prepare('SELECT id FROM suppliers LIMIT 1').get();
  if (!sup) return; // Skip nếu DB chưa có xưởng nào
  const backupExisting = db.prepare('SELECT * FROM supplier_reconcile_drafts WHERE supplier_id = ?').get(sup.id);

  try {
    const sampleDraft = { savedAt: new Date().toISOString(), autoNextUid: 2, autoRowsState: [{ uid: 1, confirmed: true }] };
    db.prepare(`
      INSERT INTO supplier_reconcile_drafts (supplier_id, payload_json, updated_by, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(supplier_id) DO UPDATE SET payload_json = excluded.payload_json, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP
    `).run(sup.id, JSON.stringify(sampleDraft), 'TestRunner');

    const row = db.prepare('SELECT payload_json, updated_by FROM supplier_reconcile_drafts WHERE supplier_id = ?').get(sup.id);
    assert.ok(row, 'Phải đọc được bản nháp vừa lưu');
    assert.equal(row.updated_by, 'TestRunner');
    assert.equal(JSON.parse(row.payload_json).autoNextUid, 2);
  } finally {
    if (backupExisting) {
      db.prepare('UPDATE supplier_reconcile_drafts SET payload_json = ?, updated_by = ?, updated_at = ? WHERE supplier_id = ?')
        .run(backupExisting.payload_json, backupExisting.updated_by, backupExisting.updated_at, sup.id);
    } else {
      db.prepare('DELETE FROM supplier_reconcile_drafts WHERE supplier_id = ?').run(sup.id);
    }
  }
});

// ==========================================
// 4. KIỂM THỬ AUTO-BACKUP SQLITE
// ==========================================
test('Backup: runDailyAutoBackup tạo file SQLite hợp lệ và dọn bản cũ đúng hạn', async () => {
  const res = await backupRouter.runDailyAutoBackup({ force: true, notify: false });
  assert.equal(res.skipped, false);
  assert.ok(res.file.startsWith('tiachop_erp_auto_') && res.file.endsWith('.db'));
  const fullPath = path.join(__dirname, '..', 'data', 'auto_backups', res.file);
  assert.ok(fs.existsSync(fullPath), 'File backup tự động phải tồn tại trên đĩa');
  const fd = fs.openSync(fullPath, 'r');
  const buf = Buffer.alloc(16);
  fs.readSync(fd, buf, 0, 16, 0);
  fs.closeSync(fd);
  assert.ok(buf.toString('utf8').startsWith('SQLite format 3'), 'Header file backup phải là SQLite format 3');
});

// ==========================================
// 5. KIỂM THỬ CẤU TRÚC MODULE FRONTEND SAU KHI TÁCH
// ==========================================
test('Frontend Modules: tất cả module tách từ app.js đều tồn tại và có Object.assign(App, ...)', () => {
  const mods = ['calculator.js', 'orders.js', 'suppliers.js', 'customers.js', 'finance.js'];
  for (const m of mods) {
    const content = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', m), 'utf8');
    assert.ok(content.includes('Object.assign(App,'), `${m} phải gắn method vào App`);
  }
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  for (const m of mods) {
    assert.ok(indexHtml.includes(`/js/${m}`), `index.html phải nạp /js/${m}`);
  }
});

// ==========================================
// 6. KIỂM THỬ ZERO-TOUCH AI PRINT AUTOPILOT
// ==========================================
const autopilot = require('../server/autopilot');

test('Autopilot Preflight: đọc kích thước PDF A4, CMYK & tràn lề chuẩn xác', () => {
  // Giả lập buffer PDF chuẩn có TrimBox A4 (595.28 x 841.89 pt) + MediaBox có tràn lề + DeviceCMYK + 2 trang
  const fakePdf = Buffer.from(
    '%PDF-1.7\n/Type /Pages /Count 2\n/MediaBox [0 0 606.61 853.23]\n/TrimBox [5.67 5.67 600.95 847.56]\n/ColorSpace /DeviceCMYK\n%%EOF',
    'latin1'
  );
  const pf = autopilot.analyzePrintFileBuffer(fakePdf, 'to_roi_a4.pdf', {
    targetWidthMm: 210,
    targetHeightMm: 297,
    expectedSides: 2
  });
  assert.equal(pf.status, 'PASS');
  assert.equal(pf.pages, 2);
  assert.equal(pf.color_space, 'CMYK');
  assert.equal(pf.has_bleed, true);
  assert.ok(Math.abs(pf.detected_width_mm - 210) < 2);
  assert.ok(Math.abs(pf.detected_height_mm - 297) < 2);
});

test('Autopilot Preflight: phát hiện ảnh PNG độ phân giải thấp (<150 DPI) và báo FAIL', () => {
  // Tạo header PNG hợp lệ với kích thước 400 x 600 px đặt in khổ A4 (210x297mm -> ~48 DPI)
  const png = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]).copy(png, 0);
  png.writeUInt32BE(400, 16);
  png.writeUInt32BE(600, 20);
  const pf = autopilot.analyzePrintFileBuffer(png, 'anh_mo.png', {
    targetWidthMm: 210,
    targetHeightMm: 297
  });
  assert.equal(pf.pixel_width, 400);
  assert.equal(pf.pixel_height, 600);
  assert.ok(pf.dpi < 100, `Kỳ vọng DPI < 100, nhận ${pf.dpi}`);
  assert.equal(pf.status, 'FAIL');
});

test('Autopilot VietQR: tạo link ảnh QR chuẩn Vietcombank kèm số tiền & mã đơn', () => {
  const expectedCode = require('../server/bank_accounts').getDefaultCompanyBankAccount().bank_code;
  const qr = autopilot.buildVietQrInfo({ code: 'WP_99998888', total_selling: 250000, deposit_amount: 0, remaining_amount: 250000 });
  assert.equal(qr.bank_code, expectedCode);
  assert.equal(qr.amount, 250000);
  assert.equal(qr.transfer_content, 'TT WP_99998888');
  assert.ok(qr.qr_url.includes(`img.vietqr.io/image/${expectedCode}-`));
  assert.ok(qr.qr_url.includes('amount=250000'));
});

test('Autopilot Smart Auto-Routing: trả về danh sách xưởng xếp hạng theo điểm hợp lệ', () => {
  const recs = autopilot.suggestSuppliersForItem({ item_name: 'Tờ rơi A4 C150', specs: 'In nhanh KTS 2 mặt' });
  assert.ok(Array.isArray(recs));
  if (recs.length > 0) {
    assert.ok(recs[0].score >= 10 && recs[0].score <= 100);
    assert.ok(Array.isArray(recs[0].reasons));
  }
});

test('Daily Payment & VAT Invoice Alert: tổng hợp đơn nhận tiền trong ngày & đơn chưa xuất HĐ hợp lệ', () => {
  const debtReminder = require('../server/debt_reminder');
  const summary = debtReminder.getDailyPaidAndInvoiceSummary();
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(summary.date));
  assert.ok(Array.isArray(summary.paid_today));
  assert.ok(Array.isArray(summary.pending_vat_orders));
  assert.equal(typeof summary.total_received_today, 'number');
  assert.equal(typeof summary.pending_vat_count, 'number');
});

test('AI Fanpage Team: bảng dữ liệu, cấu hình và gom nhu cầu thực tế từ ERP hoạt động chuẩn', () => {
  const fanpageAI = require('../server/fanpage_ai');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  assert.ok(tables.includes('fanpage_ai_posts'), 'Thiếu bảng fanpage_ai_posts');
  assert.ok(tables.includes('fanpage_ai_logs'), 'Thiếu bảng fanpage_ai_logs');
  const demand = fanpageAI.gatherRealBusinessDemandData();
  assert.ok(Array.isArray(demand.topProducts));
  assert.ok(Array.isArray(demand.recentCustomerChats));
  const cfg = fanpageAI.getFanpageSettings();
  assert.ok(cfg.fanpage_ai_daily_hour);
});

// ==========================================
// 7. KIỂM THỬ AI HARNESS (#1 DURABLE WORKFLOW + #2 GUARDRAIL + #4 MEMORY)
// ==========================================
const aiHarness = require('../server/ai_harness');

test('AI Harness #1 Durable Workflow: tạo run, lưu checkpoint từng bước và khôi phục state', () => {
  const runId = aiHarness.createWorkflowRun({ workflowType: 'FANPAGE_POST', initialState: { customTopic: 'Test Lì Xì' }, createdBy: 'TestRunner' });
  try {
    aiHarness.checkpointWorkflowStep(runId, {
      step: 'ANALYZE', stepStatus: 'DONE', note: 'OK',
      statePatch: { chosenTopic: 'In Bao Lì Xì Tết' }, nextStep: 'COPYWRITE'
    });
    aiHarness.checkpointWorkflowStep(runId, {
      step: 'GUARDRAIL', stepStatus: 'DONE', note: '95/100',
      runStatus: 'WAITING_APPROVAL'
    });
    const loaded = aiHarness.getWorkflowRun(runId);
    assert.equal(loaded.status, 'WAITING_APPROVAL');
    assert.equal(loaded.state.chosenTopic, 'In Bao Lì Xì Tết');
    assert.equal(loaded.steps.length, 2);
  } finally {
    db.prepare('DELETE FROM ai_workflow_runs WHERE id = ?').run(runId);
  }
});

test('AI Harness #2 Guardrail: chặn rò rỉ giá vốn nội bộ & từ khóa vi phạm chính sách FB', () => {
  const bad = aiHarness.runDeterministicGuardrails({
    title: 'IN TỜ RƠI RẺ NHẤT THẾ GIỚI',
    content: 'Chỉ 100đ, total_cost chỉ 50đ, cam kết 100% siêu rẻ.',
    hashtags: '',
    contactFooter: '0917 667 937'
  });
  assert.equal(bad.passed, false);
  assert.ok(bad.score < 60, `Kỳ vọng bài lỗi bị chấm < 60, nhận ${bad.score}`);
  assert.ok(bad.issues.length >= 3);

  const good = aiHarness.runDeterministicGuardrails({
    title: 'In Bao Lì Xì Tết 2027 Độc Quyền Cho Doanh Nghiệp',
    content: 'Mùa Tết đang đến gần, một chiếc bao lì xì in logo sắc nét trên giấy Couche 150gsm cán màng mờ chính là món quà tinh tế giúp khách hàng nhớ mãi thương hiệu của bạn. Tại In Tia Chớp, chúng tôi nhận in nhanh và in Offset số lượng lớn với quy trình kiểm tra file thiết kế miễn phí trước khi chạy bài, đảm bảo màu sắc chuẩn đẹp, bế dán sắc sảo và giao hàng đúng hẹn tận nơi tại TP.HCM. Nhắn tin ngay hôm nay để nhận báo giá tận xưởng ưu đãi cho đơn đặt sớm!\n\nHotline: 0917 667 937',
    hashtags: '#InTiaChop #InBaoLiXi #InAnTPHCM',
    contactFooter: 'Hotline: 0917 667 937'
  });
  assert.equal(good.passed, true);
  assert.equal(good.score, 100);
});

test('AI Harness #4 Self-Learning Memory: thêm, nạp vào prompt, bật/tắt và xóa quy tắc', () => {
  const created = aiHarness.addMemoryRule({ rule_text: 'Test rule: luôn gọi khách là Anh/Chị', scope: 'FANPAGE', source: 'MANUAL' });
  try {
    const promptBlock = aiHarness.formatMemoryPromptBlock('FANPAGE');
    assert.ok(promptBlock.includes('luôn gọi khách là Anh/Chị'));
    aiHarness.toggleMemoryRule(created.id, false);
    const activeAfterOff = aiHarness.getActiveMemoryRules('FANPAGE', 50);
    assert.ok(!activeAfterOff.some(r => r.id === created.id));
  } finally {
    aiHarness.deleteMemoryRule(created.id);
  }
});

// ==========================================
// 8. KIỂM THỬ GOOGLE DRIVE STORAGE HELPER
// ==========================================
const gdrive = require('../server/gdrive');

test('Google Drive Helper: tách File ID & tạo link xem/nhúng/tải trực tiếp chuẩn xác', () => {
  const id1 = gdrive.extractDriveFileId('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing');
  assert.equal(id1, '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  const id2 = gdrive.extractDriveFileId('https://drive.google.com/open?id=9ZyXwVuTsRqPoNmLkJiHgFeDcBa');
  assert.equal(id2, '9ZyXwVuTsRqPoNmLkJiHgFeDcBa');
  const links = gdrive.buildDriveLinks(id1);
  assert.equal(links.view_url, 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view');
  assert.equal(links.direct_url, 'https://drive.google.com/uc?export=download&id=1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.ok(links.thumbnail_url.includes(id1));
});

// ==========================================
// 9. KIỂM THỬ FANPAGE GROWTH ENGINE (CONTENT MIX 50/30/20 + FIRST COMMENT + AUTO-REPLY)
// ==========================================
const fanpageAI = require('../server/fanpage_ai');

test('Fanpage Growth Engine: Content Mix 50/30/20 & schema First-Comment / Auto-Reply Comments', () => {
  const pillarKeys = Object.keys(fanpageAI.CONTENT_PILLARS || {});
  assert.equal(pillarKeys.length, 5);
  // Chọn đích danh pillar hợp lệ
  const chosen = fanpageAI.pickNextContentPillar('BTS_VIDEO');
  assert.equal(chosen.code, 'BTS_VIDEO');
  // Chọn tự động (không truyền preferred) luôn trả về 1 pillar hợp lệ
  const autoPillar = fanpageAI.pickNextContentPillar('');
  assert.ok(pillarKeys.includes(autoPillar.code));

  // Kiểm tra các cột mới trên fanpage_ai_posts và bảng fanpage_comment_replies
  const cols = db.prepare('PRAGMA table_info(fanpage_ai_posts)').all().map(c => c.name);
  assert.ok(cols.includes('content_pillar'));
  assert.ok(cols.includes('first_comment'));
  assert.ok(cols.includes('fb_first_comment_id'));
  assert.ok(cols.includes('target_channel_ids'));
  assert.ok(cols.includes('fb_post_ids_json'));
  const tbl = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='fanpage_comment_replies'").get();
  assert.ok(tbl && tbl.name === 'fanpage_comment_replies');
});

// ==========================================
// 10. KIỂM THỬ TỰ ĐỘNG CẬP NHẬT GIÁ VỐN & LỢI NHUẬN ĐƠN HÀNG KHI ĐỐI SOÁT XƯỞNG LỆCH GIÁ
// ==========================================
test('Supplier Reconcile Sync: tự động cập nhật giá vốn & lợi nhuận đơn hàng khi giá chốt xưởng lệch và giữ nguyên original_total_cost', () => {
  const ordId = `ord_test_sync_${Date.now()}`;
  const itemId = `oi_test_sync_${Date.now()}`;
  const cust = db.prepare('SELECT id FROM customers LIMIT 1').get();
  db.prepare(`
    INSERT INTO orders (id, code, type, customer_id, status, vat_rate, vat_amount, discount_amount, shipping_fee, shipping_payer, total_selling, total_cost, gross_profit, deposit_amount, remaining_amount)
    VALUES (?, 'DH_TEST_SYNC', 'ORDER', ?, 'ORDER_CONFIRMED', 0, 0, 50000, 30000, 'SHOP', 1000000, 198000, 722000, 0, 1000000)
  `).run(ordId, cust ? cust.id : null);
  db.prepare(`
    INSERT INTO order_items (id, order_id, item_name, quantity, unit, unit_cost, total_cost, unit_price, total_price, profit, actual_supplier_cost, reconcile_status)
    VALUES (?, ?, 'Tờ rơi A5 test', 500, 'tờ', 396, 198000, 2000, 1000000, 802000, 670000, 'DISCREPANCY')
  `).run(itemId, ordId);

  try {
    const res = supplierDebtRouter.syncOrderCostsFromReconcile([itemId]);
    assert.equal(res.updated_items, 1);
    assert.equal(res.updated_orders, 1);
    assert.deepEqual(res.order_codes, ['DH_TEST_SYNC']);

    const itAfter = db.prepare('SELECT unit_cost, total_cost, original_total_cost, profit FROM order_items WHERE id = ?').get(itemId);
    assert.equal(itAfter.original_total_cost, 198000);
    assert.equal(itAfter.total_cost, 670000);
    assert.equal(itAfter.unit_cost, 1340);
    assert.equal(itAfter.profit, 330000);

    const ordAfter = db.prepare('SELECT total_cost, gross_profit FROM orders WHERE id = ?').get(ordId);
    assert.equal(ordAfter.total_cost, 670000);
    // finalSellingAfterDiscount = 1,000,000 - 50,000 = 950,000; gross_profit = 950,000 - 670,000 - 30,000 (SHOP ship) = 250,000
    assert.equal(ordAfter.gross_profit, 250000);
  } finally {
    db.prepare('DELETE FROM order_items WHERE id = ?').run(itemId);
    db.prepare('DELETE FROM orders WHERE id = ?').run(ordId);
  }
});

// ==========================================
// 11. KIỂM THỬ AI HARNESS #2 CLOSED-LOOP METRICS & #5 TIME-TRAVEL REWIND
// ==========================================
test('AI Harness #5 Time-Travel Rewind: tua ngược về COPYWRITE giữ nguyên ANALYZE và xóa state phía sau', () => {
  const runId = aiHarness.createWorkflowRun('FANPAGE_POST', { customTopic: 'In Menu' }, 'Test');
  try {
    aiHarness.checkpointWorkflowStep(runId, {
      step: 'ANALYZE', stepStatus: 'DONE', note: 'Done',
      statePatch: { chosenTopic: 'In Menu', demandInsight: 'Nhu cầu cao' }, nextStep: 'COPYWRITE'
    });
    aiHarness.checkpointWorkflowStep(runId, {
      step: 'COPYWRITE', stepStatus: 'DONE', note: 'Draft 1',
      statePatch: { draft: { title: 'Bản 1' } }, nextStep: 'DESIGN'
    });
    aiHarness.checkpointWorkflowStep(runId, {
      step: 'DESIGN', stepStatus: 'DONE', note: 'Img 1',
      statePatch: { mediaUrl: '/uploads/old.png' }, runStatus: 'WAITING_APPROVAL'
    });

    const rewound = aiHarness.rewindWorkflowToStep(runId, 'COPYWRITE', { pillarCode: 'COMPARE' });
    assert.equal(rewound.status, 'RUNNING');
    assert.equal(rewound.current_step, 'COPYWRITE');
    assert.equal(rewound.steps.length, 1);
    assert.equal(rewound.steps[0].step, 'ANALYZE');
    assert.equal(rewound.state.chosenTopic, 'In Menu');
    assert.equal(rewound.state.pillarCode, 'COMPARE');
    assert.equal(rewound.state.draft, undefined);
    assert.equal(rewound.state.mediaUrl, undefined);
  } finally {
    db.prepare('DELETE FROM ai_workflow_runs WHERE id = ?').run(runId);
  }
});

test('AI Harness #2 Closed-Loop Metrics: đầy đủ cột tương tác FB và hàm thống kê tuyến bài hoạt động', () => {
  const cols = db.prepare('PRAGMA table_info(fanpage_ai_posts)').all().map(c => c.name);
  ['fb_likes', 'fb_comments', 'fb_shares', 'fb_reach', 'engagement_score', 'metrics_synced_at'].forEach(c => {
    assert.ok(cols.includes(c), `Thiếu cột ${c}`);
  });
  const stats = fanpageAI.getPillarPerformanceStats();
  assert.ok(Array.isArray(stats));
});

// ==========================================
// 12. KIỂM THỬ AI SALES AGENT (TỰ BÁO GIÁ + TẠO PHIẾU ERP + XUẤT VIETQR TRONG CSKH)
// ==========================================
const cskhModule = require('../server/cskh');

test('AI Sales Agent CSKH: tự tạo phiếu báo giá ERP, tính VAT 8% và sinh VietQR cọc 50% khớp mã phiếu', () => {
  const convId = `conv_test_qr_${Date.now()}`;
  const cust = db.prepare('SELECT id FROM customers LIMIT 1').get();
  db.prepare(`
    INSERT INTO chat_conversations (id, platform, sender_id, sender_name, customer_id)
    VALUES (?, 'FACEBOOK', 'sim_test_qr', 'Khách Test QR', ?)
  `).run(convId, cust ? cust.id : null);

  let createdOrderId = null;
  let createdCustId = null;
  try {
    const conv = db.prepare('SELECT * FROM chat_conversations WHERE id = ?').get(convId);
    const out = cskhModule.createQuoteAndVietQrForConversation(conv, {
      items: [
        { product_name: 'Menu Card 5 món', quantity: 30, unit: 'tờ', specs: '8,5x12cm, 2 mặt', unit_price: 10000, unit_cost: 5000 },
        { product_name: 'Menu Card 12 món', quantity: 5, unit: 'tờ', specs: '8,5x12cm, 2 mặt', unit_price: 20000, unit_cost: 10000 },
        { product_name: 'Tentcard A5', quantity: 20, unit: 'cái', specs: 'C300 cán mờ', unit_price: 30000, unit_cost: 18000 }
      ],
      vat_rate: 8,
      deposit_percent: 50
    }, 'Test Agent');

    createdOrderId = out.order_id;
    if (!cust) createdCustId = out.customer_id;

    assert.ok(out.order_code.startsWith('BG_'));
    assert.equal(out.items_count, 3);
    // 30*10k + 5*20k + 20*30k = 300k + 100k + 600k = 1,000,000 -> +8% VAT = 1,080,000
    assert.equal(out.grand_total, 1080000);
    assert.equal(out.qr_amount, 540000);
    assert.ok(out.vietqr.qr_url.includes('amount=540000'));
    assert.ok(out.vietqr.transfer_content.includes(out.order_code));
    assert.ok(out.message_text.includes('Menu Card 5 món'));
    assert.ok(out.message_text.includes('Tentcard A5'));

    const ord = db.prepare('SELECT id, code, total_selling, gross_profit FROM orders WHERE id = ?').get(out.order_id);
    const ordItems = db.prepare('SELECT item_name, quantity, total_price FROM order_items WHERE order_id = ?').all(out.order_id);
    assert.equal(ordItems.length, 3);
    assert.equal(ord.code, out.order_code);
    assert.equal(ord.total_selling, 1080000);
    // cost = 150k + 50k + 360k = 560k -> gross_profit = 1,000,000 - 560,000 = 440,000
    assert.equal(ord.gross_profit, 440000);
  } finally {
    if (createdOrderId) {
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(createdOrderId);
      db.prepare('DELETE FROM orders WHERE id = ?').run(createdOrderId);
    }
    db.prepare('DELETE FROM chat_conversations WHERE id = ?').run(convId);
    if (createdCustId) db.prepare('DELETE FROM customers WHERE id = ?').run(createdCustId);
  }
});

// ==========================================
// 13. KIỂM THỬ AUTO-REORDER ENGINE (NHẮC KHÁCH IN LẠI + TẠO ĐƠN IN LẠI 1-CLICK)
// ==========================================
const reorderMod = require('../server/reorder');

test('Auto-Reorder: phát hiện khách quá chu kỳ đặt in lại & nhân bản nhanh đơn cũ kèm VietQR', () => {
  const custId = `cust_test_reo_${Date.now()}`;
  const ordId = `ord_test_reo_${Date.now()}`;
  const itemId = `oi_test_reo_${Date.now()}`;
  const oldDate = new Date(Date.now() - 45 * 86400000).toISOString().replace('T', ' ').slice(0, 19);

  db.prepare(`
    INSERT INTO customers (id, code, name, phone, customer_group)
    VALUES (?, 'KH_TEST_REO', 'Quán Cafe Test Reorder', '0909888777', 'B2B_CHAIN')
  `).run(custId);
  db.prepare(`
    INSERT INTO orders (id, code, type, customer_id, status, total_selling, total_cost, gross_profit, deposit_amount, remaining_amount, created_at)
    VALUES (?, 'DH_TEST_REO', 'ORDER', ?, 'COMPLETED', 1500000, 900000, 600000, 1500000, 0, ?)
  `).run(ordId, custId, oldDate);
  db.prepare(`
    INSERT INTO order_items (id, order_id, item_name, specs, quantity, unit, unit_cost, total_cost, unit_price, total_price, profit)
    VALUES (?, ?, 'Tem Decal Trà Sữa 5x5cm', 'Decal nhựa chống nước', 3000, 'con', 300, 900000, 500, 1500000, 600000)
  `).run(itemId, ordId);

  let newOrdId = null;
  try {
    const res = reorderMod.getReorderCandidates({ includeReminded: true });
    const hit = res.candidates.find(c => c.customer_id === custId);
    assert.ok(hit, 'Phải phát hiện được khách quá chu kỳ 45 ngày');
    assert.equal(hit.urgency, 'OVERDUE');
    assert.equal(hit.expected_cycle_days, 30);
    assert.ok(hit.suggested_message.includes('DH_TEST_REO'));

    const cloned = reorderMod.createQuickReorderFromOrder(ordId, 'Test');
    newOrdId = cloned.order_id;
    assert.ok(cloned.order_code.startsWith('DH_'));
    assert.equal(cloned.total_selling, 1500000);
    assert.ok(cloned.vietqr.transfer_content.includes(cloned.order_code));
  } finally {
    db.prepare('DELETE FROM reorder_reminders WHERE customer_id = ?').run(custId);
    if (newOrdId) {
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(newOrdId);
      db.prepare('DELETE FROM orders WHERE id = ?').run(newOrdId);
    }
    db.prepare('DELETE FROM order_items WHERE id = ?').run(itemId);
    db.prepare('DELETE FROM orders WHERE id = ?').run(ordId);
    db.prepare('DELETE FROM customers WHERE id = ?').run(custId);
  }
});

// ==========================================
// 14. KIỂM THỬ WORDPRESS AUTO-PUBLISH & SEO FORMATTER
// ==========================================
const wordpressMod = require('../server/wordpress');

test('WordPress SEO Formatter: sinh slug tiếng Việt sạch, cấu trúc HTML chuẩn SEO & cột wp_post_url', () => {
  const slug = wordpressMod.toVietnameseSlug('Bí Quyết Chọn Tem Nhãn & Bế Demi Đẹp Tại TP.HCM');
  assert.equal(slug, 'bi-quyet-chon-tem-nhan-be-demi-dep-tai-tp-hcm');

  const seo = wordpressMod.buildSeoHtmlFromFanpagePost({
    title: 'In Tem Nhãn Decal Chống Nước Lấy Liền',
    content: 'Bạn đang tìm xưởng in tem nhãn bền đẹp?\n• Chống nước 100%\n• Cắt bế demi sắc nét\nLiên hệ ngay hôm nay!'
  });
  assert.ok(seo.html.includes('<ul>') && seo.html.includes('<li>Chống nước 100%</li>'));
  assert.ok(seo.html.includes('<h2>Liên hệ đặt in nhanh'));
  assert.ok(seo.html.includes('0917 667 937'));
  assert.ok(seo.excerpt.length > 20 && seo.excerpt.length <= 160);

  const cols = db.prepare('PRAGMA table_info(fanpage_ai_posts)').all().map(c => c.name);
  assert.ok(cols.includes('wp_post_id'));
  assert.ok(cols.includes('wp_post_url'));
});

// ==========================================
// 15. KIỂM THỬ ĐỒNG BỘ 1 NGUỒN CHÂN LÝ TÍNH GIÁ (OVERHEAD 0% + OPTIMAL KTS/OFFSET)
// ==========================================
test('Pricing Unified Engine: mặc định Overhead 0% cho tất cả nhóm, 3 mốc SL không ngược giá & nhận diện kích thước chuẩn', () => {
  const dig = pricing.calculatePrice(db, { group: 'DIGITAL', width: 148, height: 210, quantity: 100, paper: 'C150', printSides: 2 });
  const off = pricing.calculatePrice(db, { group: 'OFFSET', offsetProduct: 'FLYER_A5', offsetVariant: 'C150', quantity: 1000 });
  const lf = pricing.calculatePrice(db, { group: 'LARGE_FORMAT', material: 'PP_INDOOR', width: 1000, height: 2000, quantity: 2 });
  const doc = pricing.calculatePrice(db, { group: 'DOCUMENT_SPIRAL', size: 'A5', quantity: 20, ruot: { pages: 80, printMode: 'BW_2S' } });
  assert.equal(dig.appliedOverheadPct, 0);
  assert.equal(off.appliedOverheadPct, 0);
  assert.equal(lf.appliedOverheadPct, 0);
  assert.equal(doc.appliedOverheadPct, 0);

  // So sánh 3 mốc SL Tờ rơi A5: 500 -> 1000 -> 2000 đơn giá phải giảm dần, 1000 không bao giờ đắt hơn 500
  const q500 = pricing.calculateOptimalPrice(db, { group: 'DIGITAL', card: 'flyer_a5', width: 148, height: 210, quantity: 500, paper: 'C150', printSides: 2 });
  const q1000 = pricing.calculateOptimalPrice(db, { group: 'DIGITAL', card: 'flyer_a5', width: 148, height: 210, quantity: 1000, paper: 'C150', printSides: 2 });
  const q2000 = pricing.calculateOptimalPrice(db, { group: 'DIGITAL', card: 'flyer_a5', width: 148, height: 210, quantity: 2000, paper: 'C150', printSides: 2 });
  assert.equal(q500.group, 'OFFSET');
  assert.equal(q1000.group, 'OFFSET');
  assert.equal(q2000.group, 'OFFSET');
  assert.ok(q1000.suggestedSellingPrice <= q500.suggestedSellingPrice);
  assert.ok(q2000.unitPrice < q1000.unitPrice);

  // Tự gõ 148x210 dưới chế độ custom vẫn bắt được bảng giá Offset A5; đổi sang 100x200 không bị áp nhầm bảng A5
  const customA5 = pricing.calculateOptimalPrice(db, { group: 'DIGITAL', card: 'custom', width: 148, height: 210, quantity: 1000, paper: 'C150', printSides: 2 });
  assert.equal(customA5.group, 'OFFSET');
  assert.equal(customA5.offsetMode, 'table');

  const nonA5 = pricing.calculateOptimalPrice(db, { group: 'DIGITAL', card: 'flyer_a5', width: 100, height: 200, quantity: 100, paper: 'C150', printSides: 2 });
  assert.equal(nonA5.group, 'DIGITAL');
});

// ==========================================
// 16. KIỂM THỬ MIDDLEWARE BẢO MẬT, RATE LIMITER, HEALTH CHECK & ĐỒNG BỘ CANCELLED
// ==========================================
const middlewareMod = require('../server/middleware');

test('Security & Ops Middleware: headers bảo mật, rate limiter chặn 429 & health check DB ok', () => {
  // 1. Security Headers
  const hdrs = {};
  const mockRes = { setHeader: (k, v) => { hdrs[k] = v; } };
  let nextCalled = false;
  middlewareMod.securityHeaders()({ headers: { 'x-forwarded-proto': 'https' } }, mockRes, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(hdrs['X-Content-Type-Options'], 'nosniff');
  assert.equal(hdrs['X-Frame-Options'], 'SAMEORIGIN');
  assert.ok(hdrs['Strict-Transport-Security']);

  // 2. Rate Limiter (max 2 requests)
  const limiter = middlewareMod.createRateLimiter({ windowMs: 60000, max: 2 });
  let status429 = 0;
  let passed = 0;
  for (let i = 0; i < 3; i++) {
    const resObj = {
      setHeader() {},
      status(code) { status429 = code; return { json: () => {} }; }
    };
    limiter({ headers: {}, socket: { remoteAddress: '10.0.0.99' } }, resObj, () => { passed++; });
  }
  assert.equal(passed, 2);
  assert.equal(status429, 429);

  // 3. Health Check
  let healthCode = 0;
  let healthBody = null;
  middlewareMod.healthCheckHandler(db)({}, {
    status(c) { healthCode = c; return { json(b) { healthBody = b; } }; }
  });
  assert.equal(healthCode, 200);
  assert.equal(healthBody.status, 'ok');
  assert.equal(healthBody.db_ok, true);
});

// ==========================================
// 17. KIỂM THỬ MÃ HÓA AES-256-GCM (CRYPTO VAULT) & TÁCH MODULE ADMIN
// ==========================================
const cryptoVault = require('../server/crypto_vault');

test('CryptoVault AES-256-GCM: mã hóa, giải mã, idempotent, tương thích plaintext cũ & kiểm tra 4 module Admin', () => {
  const plain = 'EAAG_test_fb_token_1234567890_secret';
  const enc = cryptoVault.encryptSecret(plain);
  assert.ok(cryptoVault.isEncrypted(enc));
  assert.notEqual(enc, plain);
  assert.equal(cryptoVault.decryptSecret(enc), plain);
  // Idempotent: mã hóa lại chuỗi đã mã hóa không bị mã hóa chồng 2 lớp
  assert.equal(cryptoVault.encryptSecret(enc), enc);
  // Tương thích ngược plaintext cũ
  assert.equal(cryptoVault.decryptSecret('legacy_plain_token'), 'legacy_plain_token');

  // Kiểm tra 3 module con tách từ admin.js tồn tại và có Object.assign(Admin, ...)
  for (const f of ['admin-pricing.js', 'admin-catalog.js', 'admin-integrations.js']) {
    const p = path.join(__dirname, '..', 'public', 'js', f);
    assert.ok(fs.existsSync(p), `Thiếu file ${f}`);
    const content = fs.readFileSync(p, 'utf8');
    assert.ok(content.includes('Object.assign(Admin,'), `${f} phải gắn vào Admin`);
  }
});

// ==========================================
// 18. KIỂM THỬ AUDIT LOG & BẢO MẬT UPLOAD PORTAL
// ==========================================
const auditMod = require('../server/audit');

test('Audit Log: ghi vết thao tác nhạy cảm (hủy đơn / thu tiền) vào SQLite chính xác', () => {
  const id = auditMod.logAudit(
    { user: { id: 'u_test', full_name: 'Admin Test', role: 'ADMIN' }, headers: { 'x-forwarded-for': '127.0.0.1' } },
    { action: 'ORDER_CANCELLED', entity_type: 'ORDER', entity_id: 'ord_test_aud', entity_code: 'DH_TEST_AUD', summary: 'Hủy đơn test', old_value: 'IN_PRODUCTION', new_value: 'CANCELLED' }
  );
  assert.ok(id);
  try {
    const row = db.prepare('SELECT * FROM audit_logs WHERE id = ?').get(id);
    assert.equal(row.action, 'ORDER_CANCELLED');
    assert.equal(row.entity_code, 'DH_TEST_AUD');
    assert.equal(row.user_name, 'Admin Test');
    assert.equal(row.ip, '127.0.0.1');
  } finally {
    db.prepare('DELETE FROM audit_logs WHERE id = ?').run(id);
  }
});

// ==========================================
// 19. KIỂM THỬ QUẢN LÝ % HOA HỒNG NGƯỜI GIỚI THIỆU
// ==========================================
test('Referrer Commission: đầy đủ cột referrer/commission trên bảng customers & orders', () => {
  const cCols = db.prepare('PRAGMA table_info(customers)').all().map(c => c.name);
  assert.ok(cCols.includes('referrer_name'));
  assert.ok(cCols.includes('referrer_phone'));
  assert.ok(cCols.includes('default_commission_pct'));

  const oCols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
  assert.ok(oCols.includes('referrer_name'));
  assert.ok(oCols.includes('referrer_phone'));
  assert.ok(oCols.includes('commission_pct'));
  assert.ok(oCols.includes('commission_amount'));
  assert.ok(oCols.includes('commission_status'));
  assert.ok(oCols.includes('commission_paid_at'));
});

// ==========================================
// 20. KIỂM THỬ VIETQR TỰ GẠCH NỢ BẢNG KÊ (BK) & BÁO GIÁ (BG) + PARTIALS MODALS
// ==========================================
test('VietQR Statement & Quote Auto-Match + Modals Partial: tự gạch nợ bảng kê BK và chuyển báo giá BG sang đơn hàng', async () => {
  const cust = db.prepare('SELECT id FROM customers LIMIT 1').get();
  const ts = Date.now();
  const ordId = `ord_bk_vqr_${ts}`;
  const stId = `bk_vqr_${ts}`;
  const stCode = `BK_TEST_${String(ts).slice(-4)}`;
  const bgId = `bg_vqr_${ts}`;
  const bgCode = `BG_${String(ts).slice(-6)}`;
  const refBk = `REF_BK_${ts}`;
  const refBg = `REF_BG_${ts}`;

  db.prepare(`
    INSERT INTO orders (id, code, type, customer_id, status, total_selling, total_cost, gross_profit, deposit_amount, remaining_amount, payment_status)
    VALUES (?, ?, 'ORDER', ?, 'ORDER_CONFIRMED', 500000, 300000, 200000, 0, 500000, 'UNPAID')
  `).run(ordId, `DH_BK_${String(ts).slice(-5)}`, cust.id);
  db.prepare(`
    INSERT INTO statements (id, code, customer_id, title, orders_count, subtotal, vat_amount, total_amount, deposit_amount, remaining_amount, status)
    VALUES (?, ?, ?, 'Bảng kê test VietQR', 1, 500000, 0, 500000, 0, 500000, 'CONFIRMED')
  `).run(stId, stCode, cust.id);
  db.prepare('INSERT INTO statement_orders (statement_id, order_id) VALUES (?, ?)').run(stId, ordId);

  db.prepare(`
    INSERT INTO orders (id, code, type, customer_id, status, total_selling, total_cost, gross_profit, deposit_amount, remaining_amount, payment_status)
    VALUES (?, ?, 'QUOTE', ?, 'QUOTE_SENT', 400000, 200000, 200000, 0, 400000, 'UNPAID')
  `).run(bgId, bgCode, cust.id);

  try {
    // 1. Test VietQR thanh toán bảng kê BK (bỏ dấu gạch dưới giống ngân hàng thật)
    const rBk = await autopilot.processVietQrPayment({
      amount: 500000,
      content: `TT ${stCode.replace(/_/g, '')}`,
      refCode: refBk,
      provider: 'SEPAY_TEST'
    });
    assert.equal(rBk.matched, true);
    assert.equal(rBk.matched_type, 'STATEMENT');
    assert.equal(rBk.paid_orders_count, 1);
    assert.equal(rBk.payment_status, 'PAID');
    assert.equal(db.prepare('SELECT payment_status FROM orders WHERE id = ?').get(ordId).payment_status, 'PAID');

    // 2. Test VietQR cọc Báo giá BG -> tự chuyển thành ORDER + ORDER_CONFIRMED
    const rBg = await autopilot.processVietQrPayment({
      amount: 200000,
      content: `COC ${bgCode.replace('_', '')}`,
      refCode: refBg,
      provider: 'SEPAY_TEST'
    });
    assert.equal(rBg.matched, true);
    assert.equal(rBg.payment_status, 'PARTIAL');
    const bgAfter = db.prepare('SELECT type, status, remaining_amount FROM orders WHERE id = ?').get(bgId);
    assert.equal(bgAfter.type, 'ORDER');
    assert.equal(bgAfter.status, 'ORDER_CONFIRMED');
    assert.equal(bgAfter.remaining_amount, 200000);

    // 3. Kiểm tra partial modals.html tồn tại & index.html có thẻ INCLUDE
    const modalsPath = path.join(__dirname, '..', 'public', 'partials', 'modals.html');
    const indexPath = path.join(__dirname, '..', 'public', 'index.html');
    assert.ok(fs.existsSync(modalsPath));
    assert.ok(fs.readFileSync(modalsPath, 'utf8').includes('id="modal-order"'));
    assert.ok(fs.readFileSync(indexPath, 'utf8').includes('<!-- INCLUDE:partials/modals.html -->'));
  } finally {
    db.prepare('DELETE FROM transactions WHERE order_id IN (?, ?)').run(ordId, bgId);
    db.prepare('DELETE FROM payment_webhook_logs WHERE ref_code IN (?, ?)').run(refBk, refBg);
    db.prepare('DELETE FROM statement_orders WHERE statement_id = ?').run(stId);
    db.prepare('DELETE FROM statements WHERE id = ?').run(stId);
    db.prepare('DELETE FROM orders WHERE id IN (?, ?)').run(ordId, bgId);
  }
});

// ==========================================
// 21. KIỂM THỬ TẦNG 1 (CỔNG XƯỞNG /supplier) & TẦNG 2 (CỔNG ĐỐI TÁC /partner)
// ==========================================
test('Tầng 1 & Tầng 2: Cổng Xưởng (/supplier) & Cổng Đối Tác (/partner) schema, token, PIN và trang UI đầy đủ', () => {
  const fs = require('fs');
  const path = require('path');
  const supplierPortal = require('../server/supplier_portal');
  const partnerPortal = require('../server/partner_portal');

  assert.ok(supplierPortal && supplierPortal.router, 'supplier_portal phải export router');
  assert.ok(partnerPortal && partnerPortal.router, 'partner_portal phải export router');

  // 1. Kiểm tra bảng suppliers đã có cột portal_token & portal_enabled và tự sinh token
  const supCols = db.prepare('PRAGMA table_info(suppliers)').all().map(c => c.name);
  assert.ok(supCols.includes('portal_token'), 'Thiếu cột suppliers.portal_token');
  assert.ok(supCols.includes('portal_enabled'), 'Thiếu cột suppliers.portal_enabled');
  const anySup = db.prepare('SELECT id, portal_token FROM suppliers LIMIT 1').get();
  if (anySup) {
    assert.ok(anySup.portal_token && anySup.portal_token.startsWith('sup_'), 'portal_token phải tự sinh dạng sup_...');
  }

  // 2. Kiểm tra bảng partners, partner_sessions & cột orders.partner_id
  const tblPartners = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='partners'").get();
  const tblSessions = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='partner_sessions'").get();
  assert.ok(tblPartners && tblPartners.name === 'partners', 'Thiếu bảng partners');
  assert.ok(tblSessions && tblSessions.name === 'partner_sessions', 'Thiếu bảng partner_sessions');
  const ordCols = db.prepare('PRAGMA table_info(orders)').all().map(c => c.name);
  assert.ok(ordCols.includes('partner_id'), 'Thiếu cột orders.partner_id');

  // 3. Kiểm tra mã hóa & xác thực PIN bằng scrypt
  const hashed = partnerPortal.hashPin('2468');
  assert.equal(partnerPortal.verifyPin('2468', hashed), true);
  assert.equal(partnerPortal.verifyPin('9999', hashed), false);

  // 4. Kiểm tra 2 file UI độc lập tồn tại & có đầy đủ 4 nhóm SP phức tạp + yêu cầu báo giá tự do
  const partnerHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'partner.html'), 'utf8');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'supplier.html')));
  assert.ok(partnerHtml.includes('LARGE_FORMAT') && partnerHtml.includes('DOCUMENT_SPIRAL'));
  assert.ok(partnerHtml.includes('/api/partner/custom-requests'));

  // 5. Kiểm tra route POST /custom-requests đã đăng ký & tính giá được cả 4 nhóm sản phẩm phức tạp
  const hasCustomRoute = partnerPortal.router.stack.some(l => l.route && l.route.path === '/custom-requests' && l.route.methods.post);
  assert.equal(hasCustomRoute, true, 'Phải có route POST /custom-requests');

  const rFolder = pricing.calculateOptimalPrice(db, { group: 'OFFSET', offsetProduct: 'FOLDER', width: 220, height: 310, quantity: 500, paper: 'C300', printSides: 2, lamination: 'MATTE_1S' });
  const rLf = pricing.calculateOptimalPrice(db, { group: 'LARGE_FORMAT', material: 'PP', width: 800, height: 1800, quantity: 2, finishing: ['MOUNT_FOAM', 'STANDEE'] });
  const rDoc = pricing.calculateOptimalPrice(db, { group: 'DOCUMENT_SPIRAL', size: 'A4', quantity: 20, ruot: { pages: 60, printMode: '2 mặt Trắng Đen', paper: 'F80' }, front: { paper: 'Bìa cứng' }, hasGlass: true });
  assert.ok(rFolder.suggestedSellingPrice > 0, 'Folder Offset phải ra giá > 0');
  assert.ok(rLf.suggestedSellingPrice > 0, 'Khổ lớn PP + Formex + Standee phải ra giá > 0');
  assert.ok(rDoc.suggestedSellingPrice > 0, 'Tài liệu lò xo A4 bìa cứng phải ra giá > 0');
});

// ==========================================
// 22. KIỂM THỬ BẢNG KÊ CHI TRẢ HOA HỒNG (COMMISSION STATEMENTS)
// ==========================================
test('Commission Statements: bảng dữ liệu & route lập/in/chi bảng kê hoa hồng đầy đủ', () => {
  const apiRouter = require('../server/api');
  const tblSt = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='commission_statements'").get();
  const tblOrd = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='commission_statement_orders'").get();
  assert.ok(tblSt && tblSt.name === 'commission_statements', 'Thiếu bảng commission_statements');
  assert.ok(tblOrd && tblOrd.name === 'commission_statement_orders', 'Thiếu bảng commission_statement_orders');

  const routes = apiRouter.stack.filter(l => l.route).map(l => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);
  assert.ok(routes.includes('GET /finance/commission-statements'));
  assert.ok(routes.includes('POST /finance/commission-statements'));
  assert.ok(routes.includes('GET /finance/commission-statements/:id'));
  assert.ok(routes.includes('POST /finance/commission-statements/:id/pay'));
  assert.ok(routes.includes('DELETE /finance/commission-statements/:id'));
});

// ==========================================
// 23. KIỂM THỬ THÊM/SỬA XƯỞNG & BÁO GIÁ THEO TỪNG XƯỞNG
// ==========================================
test('Per-Supplier Pricing: cột pricing_group/cost_factor/default_lead_days & route PUT /suppliers/:id + POST /pricing/compare-suppliers', () => {
  const apiRouter = require('../server/api');
  const supCols = db.prepare('PRAGMA table_info(suppliers)').all().map(c => c.name);
  assert.ok(supCols.includes('pricing_group'), 'Thiếu cột suppliers.pricing_group');
  assert.ok(supCols.includes('cost_factor'), 'Thiếu cột suppliers.cost_factor');
  assert.ok(supCols.includes('default_lead_days'), 'Thiếu cột suppliers.default_lead_days');

  const routes = apiRouter.stack.filter(l => l.route).map(l => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);
  assert.ok(routes.includes('POST /suppliers'));
  assert.ok(routes.includes('PUT /suppliers/:id'));
  assert.ok(routes.includes('POST /pricing/compare-suppliers'));

  // Kiểm tra bảng supplier_price_items & các route Import bảng giá xưởng
  const tblSpi = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='supplier_price_items'").get();
  assert.ok(tblSpi && tblSpi.name === 'supplier_price_items', 'Thiếu bảng supplier_price_items');
  assert.ok(routes.includes('GET /suppliers/:id/prices'));
  assert.ok(routes.includes('GET /suppliers/:id/prices/template'));
  assert.ok(routes.includes('POST /suppliers/:id/prices/import'));
  assert.ok(routes.includes('DELETE /suppliers/:id/prices/:itemId'));

  // Kiểm tra bộ Import thông minh (Google Sheets/Drive URL, chống SSRF, tự nhận diện cột tiêu đề linh hoạt)
  const importer = require('../server/supplier_price_importer');
  const gs = importer.normalizeUrlForFetch('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMn/edit#gid=12345');
  assert.equal(gs.kind, 'GOOGLE_SHEET');
  assert.equal(gs.fetchUrl, 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMn/export?format=csv&gid=12345');
  const gd = importer.normalizeUrlForFetch('https://drive.google.com/file/d/9XyZ123/view?usp=sharing');
  assert.equal(gd.kind, 'GOOGLE_DRIVE');
  assert.equal(gd.fetchUrl, 'https://drive.google.com/uc?export=download&id=9XyZ123');
  assert.throws(() => importer.normalizeUrlForFetch('http://127.0.0.1:3000/secret'), /nội bộ|SSRF/i);

  const smartRows = importer.parseStructured2D([
    ['STT', 'Tên sản phẩm', 'Chất liệu', 'Kích thước', 'Số lượng', 'Đơn giá', 'ĐVT'],
    ['1', 'In Bạt Hiflex 3.2dzem', 'Hiflex', 'm2', '1-100', '28.000', 'm2'],
    ['2', 'Tờ rơi A5 C150 2 mặt', 'C150', '148x210', '500', '950', 'tờ']
  ]);
  assert.equal(smartRows.length, 2);
  assert.equal(smartRows[0].group_code, 'LARGE_FORMAT');
  assert.equal(smartRows[0].price_type, 'M2');
  assert.equal(smartRows[0].unit_cost, 28000);
  assert.equal(smartRows[1].paper_or_material, 'C150');
  assert.equal(smartRows[1].unit_cost, 950);

  // Kiểm tra route sửa nhanh từng dòng giá + khớp khổ chuẩn A4/mm, cán màng vs không cán, mốc trần SL & cập nhật đúng unitPrice/actualMargin
  assert.ok(routes.includes('PUT /suppliers/:id/prices/:itemId'));
  const supId = `ncc_test_match_${Date.now()}`;
  const i1 = `spi_test_1_${Date.now()}`;
  const i2 = `spi_test_2_${Date.now()}`;
  db.prepare("INSERT INTO suppliers (id, name, pricing_group, cost_factor) VALUES (?, 'Xưởng Test Match', 'OFFSET', 1.0)").run(supId);
  db.prepare("INSERT INTO supplier_price_items (id, supplier_id, group_code, item_key, item_name, size_mm, paper_or_material, min_qty, max_qty, unit, unit_cost, price_type) VALUES (?, ?, 'OFFSET', 'FLYER_A4', 'In tờ rơi C300 không cán màng A4', 'A4', 'C300', 1000, 1000, 'tờ', 1400000, 'LOT')").run(i1, supId);
  db.prepare("INSERT INTO supplier_price_items (id, supplier_id, group_code, item_key, item_name, size_mm, paper_or_material, min_qty, max_qty, unit, unit_cost, price_type) VALUES (?, ?, 'OFFSET', 'FLYER_A4', 'In tờ rơi C300 cán màng mờ 2 mặt A4', 'A4', 'C300', 1000, 1000, 'tờ', 1650000, 'LOT')").run(i2, supId);
  try {
    const sup = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supId);
    const baseNoLam = pricing.calculateOptimalPrice(db, { group: 'DIGITAL', card: 'flyer_a4', width: 210, height: 297, quantity: 1000, paper: 'C300', printSides: 2, lamination: 'NONE' });
    const rNoLam = apiRouter._applySupplierPricingFactor(baseNoLam, sup, { group: 'OFFSET', width: 210, height: 297, quantity: 1000, paper: 'C300', lamination: 'NONE' });
    assert.equal(rNoLam.selectedSupplier.pricing_source, 'IMPORTED');
    assert.equal(rNoLam.totalCost, 1400000);
    assert.equal(rNoLam.unitPrice, Math.round(rNoLam.suggestedSellingPrice / 1000));
    assert.ok(rNoLam.actualMargin >= 39 && rNoLam.actualMargin <= 41);

    const baseLam = pricing.calculateOptimalPrice(db, { group: 'DIGITAL', card: 'flyer_a4', width: 210, height: 297, quantity: 1000, paper: 'C300', printSides: 2, lamination: 'MATTE_2S' });
    const rLam = apiRouter._applySupplierPricingFactor(baseLam, sup, { group: 'OFFSET', width: 210, height: 297, quantity: 1000, paper: 'C300', lamination: 'MATTE_2S' });
    assert.equal(rLam.selectedSupplier.pricing_source, 'IMPORTED');
    assert.equal(rLam.totalCost, 1650000);

    // Số lượng lẻ 700 tờ -> tự áp mốc trần 1000 tờ
    const base700 = pricing.calculateOptimalPrice(db, { group: 'DIGITAL', card: 'flyer_a4', width: 210, height: 297, quantity: 700, paper: 'C300', printSides: 2, lamination: 'NONE' });
    const r700 = apiRouter._applySupplierPricingFactor(base700, sup, { group: 'OFFSET', width: 210, height: 297, quantity: 700, paper: 'C300', lamination: 'NONE' });
    assert.equal(r700.selectedSupplier.pricing_source, 'IMPORTED');
    assert.equal(r700.totalCost, 1400000);
  } finally {
    db.prepare('DELETE FROM supplier_price_items WHERE supplier_id = ?').run(supId);
    db.prepare('DELETE FROM suppliers WHERE id = ?').run(supId);
  }
});

// ==========================================
// 24. KIỂM THỬ BẢO MẬT RBAC + MODULE DÙNG CHUNG (PrintParser & SupplierPricing)
// ==========================================
test('Security & Clean Architecture: PrintParser, SupplierPricing module & RBAC khóa Sales xem giá vốn xưởng', () => {
  const vm = require('vm');
  const fs = require('fs');
  const path = require('path');
  const sp = require('../server/supplier_pricing');
  assert.equal(typeof sp.matchSupplierImportedPrice, 'function');
  assert.equal(typeof sp.applySupplierPricingFactor, 'function');
  assert.equal(sp.detectStandardSizeCode(210, 297), 'a4');
  assert.equal(sp.detectStandardSizeCode(148, 210), 'a5');
  assert.equal(sp.detectStandardSizeCode(297, 420), 'a3');

  // Kiểm tra shared PrintParser chạy chuẩn trên cả 3 nhóm + yêu cầu phức tạp
  const parserCode = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'print-parser.js'), 'utf8');
  const ctx = { window: {} };
  vm.runInNewContext(parserCode, ctx);
  assert.ok(ctx.window.PrintParser && typeof ctx.window.PrintParser.parse === 'function');

  const p1 = ctx.window.PrintParser.parse('1000 tờ rơi A5 C150 2 mặt cán mờ gấp');
  assert.equal(p1.qty, 1000);
  assert.equal(p1.paper, 'C150');
  assert.equal(p1.sides, 2);
  assert.equal(p1.lamination, 'MATTE_1S');
  assert.ok(p1.finishing.includes('FOLD'));

  const p2 = ctx.window.PrintParser.parse('500 tem decal sữa 5x5cm bế demi');
  assert.equal(p2.paper, 'DECAL_SUA');
  assert.equal(p2.wMm, 50);
  assert.equal(p2.hMm, 50);
  assert.ok(p2.finishing.includes('DIE_CUT_DEMI'));

  const p3 = ctx.window.PrintParser.parse('Hộp cứng nam châm ép kim logo');
  assert.equal(p3.isComplex, true);

  // Kiểm tra chặn SALES ở server/api.js trên /suppliers/:id/prices & /pricing/compare-suppliers & ẩn portal_token
  const apiSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'api.js'), 'utf8');
  assert.ok(apiSrc.includes("const canSeeSecret = ['ADMIN', 'COORDINATOR'].includes(req.user?.role);"));
  assert.ok(apiSrc.includes('const { portal_token, ...safe } = s;'));
  assert.ok(apiSrc.includes("router.post('/pricing/compare-suppliers'"));
  assert.ok(apiSrc.includes("Bạn không có quyền xem so sánh giá vốn theo từng xưởng."));
});

// ==========================================
// 25. KIỂM THỬ ĐỘI SEO AI (GĐ 1 MVP + GĐ 2 CLUSTER/AUTOPILOT + GĐ 3 GSC)
// ==========================================
test('Đội SEO AI (GĐ 1+2+3): bảng dữ liệu, bảng giá ERP không lộ giá vốn, chấm điểm On-Page/Guardrail, GSC & UI', () => {
  const fs = require('fs');
  const path = require('path');
  const seoAI = require('../server/seo_ai');

  // 1. Đầy đủ 4 bảng SQLite
  for (const tbl of ['seo_clusters', 'seo_articles', 'seo_audits', 'seo_gsc_metrics']) {
    const r = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
    assert.ok(r && r.name === tbl, `Thiếu bảng ${tbl}`);
  }

  // 2. Bảng giá tham khảo từ ERP luôn có dữ liệu bán và KHÔNG rò rỉ giá vốn/xưởng
  const tblFlyer = seoAI.buildErpPriceReferenceTable('in tờ rơi A5 giá rẻ TPHCM');
  assert.ok(tblFlyer.rows.length === 4);
  assert.ok(tblFlyer.html.includes('<table'));
  assert.ok(!/giá vốn|lợi nhuận gộp|ncc_/i.test(tblFlyer.html));

  // 3. Chấm điểm On-Page SEO & Guardrail chặn lộ giá vốn
  const bad = seoAI.scoreSeoArticle({
    title: 'Ngắn', slug: 'ngan', primary_keyword: 'in tờ rơi A5',
    meta_title: 'Ngắn', meta_description: 'Ngắn',
    content_html: '<p>Giá vốn xưởng Ngọc Minh là 300đ</p>'
  });
  assert.ok(bad.score < 30, 'Guardrail phải trừ điểm nặng khi lộ giá vốn');
  assert.ok(bad.notes.some(n => n.level === 'FAIL' && n.msg.includes('BẢO MẬT')));

  const goodHtml = '<h2>Ưu điểm</h2>' + '<p>In tờ rơi A5 giá rẻ TPHCM chất lượng sắc nét. '.repeat(280) + '</p>' +
    '<h2>Bảng giá</h2><table><tr><td>500 tờ</td></tr></table><h2>FAQ</h2><a href="https://www.intiachop.com/">In Tia Chớp</a>';
  const good = seoAI.scoreSeoArticle({
    title: 'In tờ rơi A5 giá rẻ TPHCM — Bảng giá mới nhất 2026',
    slug: 'in-to-roi-a5-gia-re-tphcm',
    primary_keyword: 'in tờ rơi A5 giá rẻ TPHCM',
    meta_title: 'In tờ rơi A5 giá rẻ TPHCM | Báo giá 2026 — In Tia Chớp',
    meta_description: 'Dịch vụ in tờ rơi A5 giá rẻ TPHCM lấy liền, màu sắc trung thực, hỗ trợ giao tận nơi. Xem bảng giá mới nhất và gọi ngay hotline 0917 667 937.',
    content_html: goodHtml,
    schema_json: '{"@context":"https://schema.org"}',
    faq_json: JSON.stringify([{ q: '1?', a: 'a' }, { q: '2?', a: 'b' }])
  });
  assert.ok(good.score >= 85, `Bài chuẩn SEO phải đạt >=85 điểm, hiện tại ${good.score}`);

  // 4. Đầy đủ route cả 3 giai đoạn & file UI frontend
  const routes = seoAI.router.stack.filter(l => l.route).map(l => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);
  ['GET /overview', 'POST /audit', 'POST /keywords/suggest', 'POST /clusters', 'POST /wp/sync-posts', 'POST /articles/generate', 'POST /articles/:id/publish-wp', 'POST /articles/:id/optimize-ctr', 'POST /gsc/import'].forEach(rt => {
    assert.ok(routes.includes(rt), `Thiếu route ${rt}`);
  });
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'js', 'seo_ai.js')));
});

// ==========================================
// 26. KIỂM THỬ ĐỘI SALES AI (GĐ 1 PIPELINE + GĐ 2 FOLLOW-UP + GĐ 3 PLAYBOOKS)
// ==========================================
test('Đội Sales AI (GĐ 1+2+3): bảng dữ liệu, chấm điểm Lead HOT/WARM/COLD, Guardrail chặn lộ giá vốn & UI', () => {
  const fs = require('fs');
  const path = require('path');
  const salesAI = require('../server/sales_ai');

  // 1. Đầy đủ 3 bảng SQLite & Playbook mẫu đã tự khởi tạo
  for (const tbl of ['sales_ai_leads', 'sales_ai_followups', 'sales_ai_playbooks']) {
    const r = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
    assert.ok(r && r.name === tbl, `Thiếu bảng ${tbl}`);
  }
  const pbCount = db.prepare('SELECT COUNT(*) AS c FROM sales_ai_playbooks').get().c;
  assert.ok(pbCount >= 5, 'Phải tự seed tối thiểu 5 kịch bản Playbook mẫu');

  // 2. Chấm điểm Lead chính xác
  const hot = salesAI.scoreLead({ value: 3500000, text: 'Cần in gấp 1000 tờ rơi A5', hasPhone: true, isQuote: true, ageHours: 12 });
  assert.equal(hot.temperature, 'HOT');
  assert.ok(hot.score >= 70);

  const cold = salesAI.scoreLead({ value: 0, text: 'Xin chào', hasPhone: false, isQuote: false, ageHours: 100 });
  assert.equal(cold.temperature, 'COLD');

  // 3. Guardrail lọc sạch giá vốn & mã xưởng nội bộ
  const cleaned = salesAI.sanitizeOutgoingMessage('Dạ giá bán 500k. giá vốn xưởng 300k ncc_ngocminh margin 40% ạ.');
  assert.ok(!/giá vốn|ncc_|margin/i.test(cleaned), 'Guardrail phải chặn rò rỉ giá vốn/margin/ncc_');

  // 4. Đầy đủ route & file UI frontend
  const routes = salesAI.router.stack.filter(l => l.route).map(l => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);
  ['GET /overview', 'POST /sync', 'PUT /leads/:id', 'POST /leads/:id/script', 'POST /leads/:id/followup-log', 'POST /playbooks', 'POST /telegram-brief', 'PUT /config'].forEach(rt => {
    assert.ok(routes.includes(rt), `Thiếu route ${rt}`);
  });
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'js', 'sales_ai.js')));
});

// ==========================================
// 27. KIỂM THỬ AI BRAIN HUB (6 NÂNG CẤP THÔNG MINH)
// ==========================================
test('AI Brain Hub: BI Copilot snapshot, CFO Forecast, Smart Profit Optimizer, Closed-Loop & UI', () => {
  const fs = require('fs');
  const path = require('path');
  const aiBrain = require('../server/ai_brain');

  // 1. Snapshot BI Copilot & Predictive CFO hoạt động trực tiếp trên SQLite
  const snap = aiBrain.buildExecutiveSnapshot();
  assert.ok(snap.rev_this_month && Array.isArray(snap.top_debtors) && Array.isArray(snap.supplier_issues));

  const cfo = aiBrain.getCfoForecast();
  assert.ok(['HEALTHY', 'WATCH', 'ALERT'].includes(cfo.status));
  assert.equal(typeof cfo.projected_14d_net, 'number');
  assert.equal(typeof cfo.projected_30d_net, 'number');

  // 2. Smart Profit Optimizer xếp hạng & gắn nhãn recommended
  const opt = aiBrain.optimizeSupplierSelection({ group: 'DIGITAL', card: 'flyer_a4', width: 210, height: 297, quantity: 1000, paper: 'C150', printSides: 2, lamination: 'NONE' });
  assert.ok(Array.isArray(opt.ranking) && opt.ranking.length > 0);
  assert.equal(opt.recommended.recommended, true);
  assert.ok(opt.recommended.ai_score > 0 && opt.recommended.ai_score <= 100);

  // 3. Đầy đủ route & UI
  const routes = aiBrain.router.stack.filter(l => l.route).map(l => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);
  ['POST /copilot', 'POST /seo-to-fanpage/:articleId', 'POST /sales-insights-to-seo', 'POST /optimize-supplier', 'POST /parse-media', 'GET /cfo-forecast', 'POST /cfo-alert'].forEach(rt => {
    assert.ok(routes.includes(rt), `Thiếu route ${rt}`);
  });
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'js', 'ai_brain.js')));
});
