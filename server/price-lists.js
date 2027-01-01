// server/price-lists.js - Quản lý Đa Bảng Giá, Sắp Xếp Danh Mục, Import/Export Excel & Gán Theo Khách Hàng
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { db } = require('./db');
const { requireRole } = require('./auth');
const { resolveDefaultVatRate } = require('./vat_policies');

// Thứ tự nhóm nghiệp vụ chuẩn
const CATEGORY_ORDER = [
  'PAPER',
  'DIGITAL',
  'PRINT_RUN',
  'BASE_SIZE',
  'DOCUMENT',
  'FINISHING',
  'OFFSET',
  'LARGE_FORMAT',
  'SHIPPING',
  'GENERAL'
];

const CATEGORY_META = {
  PAPER:        { label: '📄 Giấy In', group: 'PAPER' },
  DIGITAL:      { label: '🖨️ In Nhanh KTS (Thông số & Phí)', group: 'DIGITAL' },
  PRINT_RUN:    { label: '🖨️ Lượt In KTS', group: 'DIGITAL' },
  BASE_SIZE:    { label: '📐 Khổ In Chuẩn', group: 'DIGITAL' },
  DOCUMENT:     { label: '📚 Tài Liệu & Đóng Lò Xo', group: 'DOCUMENT' },
  FINISHING:    { label: '✂️ Gia Công Sau In', group: 'FINISHING' },
  OFFSET:       { label: '🏭 In Offset', group: 'OFFSET' },
  LARGE_FORMAT: { label: '🪧 In Quảng Cáo Khổ Lớn', group: 'LARGE_FORMAT' },
  SHIPPING:     { label: '🚚 Vận Chuyển & Giao Hàng', group: 'OTHER' },
  GENERAL:      { label: '⚙️ Chung & Phân Bổ', group: 'OTHER' }
};

function initPriceListTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS price_lists (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      default_margin_pct REAL,
      is_active INTEGER DEFAULT 1,
      created_by TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS price_list_items (
      price_list_id TEXT NOT NULL,
      config_code TEXT NOT NULL,
      base_cost REAL NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (price_list_id, config_code)
    );
    CREATE TABLE IF NOT EXISTS price_list_margins (
      price_list_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      margin_pct REAL NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (price_list_id, item_key)
    );
  `);
}
initPriceListTables();

// Danh sách hạng mục hỗ trợ chỉnh mức lợi nhuận (Margin %) riêng từng món
const MARGIN_ITEMS = [
  // Nhóm In Offset (12 bảng giá + Offset tùy chỉnh)
  { key: 'OFFSET_NAMECARD',     group: 'OFFSET',  label: 'Namecard C300 cán mờ 2 mặt (Offset)' },
  { key: 'OFFSET_FLYER_A5',     group: 'OFFSET',  label: 'Tờ rơi A5 in 2 mặt (Offset)' },
  { key: 'OFFSET_FLYER_A4',     group: 'OFFSET',  label: 'Tờ rơi A4 in 2 mặt (Offset)' },
  { key: 'OFFSET_FOLDER',       group: 'OFFSET',  label: 'Folder / Bìa hồ sơ C300 (Offset)' },
  { key: 'OFFSET_ENVELOPE_S',   group: 'OFFSET',  label: 'Bao thư nhỏ 12×22cm (Offset)' },
  { key: 'OFFSET_ENVELOPE_M',   group: 'OFFSET',  label: 'Bao thư trung 17×23cm (Offset)' },
  { key: 'OFFSET_ENVELOPE_L',   group: 'OFFSET',  label: 'Bao thư lớn A4 25×34cm (Offset)' },
  { key: 'OFFSET_LETTERHEAD',   group: 'OFFSET',  label: 'Tiêu đề thư A4 / Letterhead (Offset)' },
  { key: 'OFFSET_CATALOGUE',    group: 'OFFSET',  label: 'Catalogue A4 bìa C300 ruột C150 (Offset)' },
  { key: 'OFFSET_VOUCHER',      group: 'OFFSET',  label: 'Voucher / Phiếu quà tặng C300 (Offset)' },
  { key: 'OFFSET_TAG',          group: 'OFFSET',  label: 'Tag treo / Thẻ bài C300 (Offset)' },
  { key: 'OFFSET_RED_ENVELOPE', group: 'OFFSET',  label: 'Bao lì xì C150 (Offset)' },
  { key: 'OFFSET_CUSTOM',       group: 'OFFSET',  label: 'In Offset kích thước tùy chỉnh (Kẽm/Giấy)' },
  // Nhóm In Nhanh KTS, Tài liệu & Quảng cáo
  { key: 'DIGITAL_PAPER',       group: 'DIGITAL', label: 'In Nhanh KTS trên giấy (Tờ rơi, Namecard gấp, Menu...)' },
  { key: 'DIGITAL_DECAL',       group: 'DIGITAL', label: 'Tem / Sticker / Decal dạng tờ (KTS)' },
  { key: 'DIGITAL_BOOK',        group: 'DIGITAL', label: 'In Tài liệu giấy Fort & Ép keo nhiệt A4/A5 (KTS)' },
  { key: 'DIGITAL_AVITECH',     group: 'DIGITAL', label: 'In & Bế máy cắt mẫu AVITECH (KTS)' },
  { key: 'DOCUMENT_SPIRAL',     group: 'OTHER',   label: 'Tài liệu & Đóng lò xo (A4 / A5 / A3)' },
  { key: 'LARGE_FORMAT',        group: 'OTHER',   label: 'In Quảng Cáo khổ lớn (Bạt Hiflex, PP, Standee...)' }
];

function getMarginMapForPriceList(priceListId = 'DEFAULT', fallbackDefault = 40) {
  const plId = priceListId || 'DEFAULT';
  let defaultMargin = fallbackDefault;
  if (plId !== 'DEFAULT') {
    const pl = db.prepare('SELECT default_margin_pct FROM price_lists WHERE id = ?').get(plId);
    if (pl && pl.default_margin_pct !== null && pl.default_margin_pct !== undefined) {
      defaultMargin = Number(pl.default_margin_pct);
    }
  }
  const map = {};
  const ownOverrides = {};
  MARGIN_ITEMS.forEach(it => { map[it.key] = defaultMargin; });

  try {
    // 1. Áp dụng mức lời riêng của Bảng Giá Mặc Định trước
    db.prepare("SELECT item_key, margin_pct FROM price_list_margins WHERE price_list_id = 'DEFAULT'")
      .all()
      .forEach(r => {
        map[r.item_key] = Number(r.margin_pct);
        if (plId === 'DEFAULT') ownOverrides[r.item_key] = Number(r.margin_pct);
      });
    // 2. Nếu là Bảng Giá Riêng của khách -> ghi đè mức lời riêng của bảng đó
    if (plId !== 'DEFAULT') {
      db.prepare('SELECT item_key, margin_pct FROM price_list_margins WHERE price_list_id = ?')
        .all(plId)
        .forEach(r => {
          map[r.item_key] = Number(r.margin_pct);
          ownOverrides[r.item_key] = Number(r.margin_pct);
        });
    }
  } catch (e) { /* ignore */ }

  return { map, ownOverrides, defaultMargin };
}

function sortConfigs(rows) {
  const rank = cat => {
    const idx = CATEGORY_ORDER.indexOf(cat);
    return idx === -1 ? 99 : idx;
  };
  return [...rows].sort((a, b) => {
    const ra = rank(a.category), rb = rank(b.category);
    if (ra !== rb) return ra - rb;
    return String(a.name || '').localeCompare(String(b.name || ''), 'vi');
  });
}

function getPriceListItemsWithDefaults(priceListId) {
  const configs = sortConfigs(db.prepare('SELECT * FROM print_configs').all());
  if (!priceListId || priceListId === 'DEFAULT') {
    return configs.map(c => ({
      ...c,
      default_cost: Number(c.base_cost) || 0,
      override_cost: null,
      effective_cost: Number(c.base_cost) || 0,
      is_overridden: false,
      category_label: CATEGORY_META[c.category]?.label || c.category,
      category_group: CATEGORY_META[c.category]?.group || 'OTHER'
    }));
  }
  const overrides = {};
  db.prepare('SELECT config_code, base_cost FROM price_list_items WHERE price_list_id = ?')
    .all(priceListId)
    .forEach(r => { overrides[r.config_code] = Number(r.base_cost); });

  return configs.map(c => {
    const defCost = Number(c.base_cost) || 0;
    const hasOv = overrides[c.code] !== undefined;
    const ovCost = hasOv ? overrides[c.code] : null;
    return {
      ...c,
      default_cost: defCost,
      override_cost: ovCost,
      effective_cost: hasOv ? ovCost : defCost,
      is_overridden: hasOv,
      category_label: CATEGORY_META[c.category]?.label || c.category,
      category_group: CATEGORY_META[c.category]?.group || 'OTHER'
    };
  });
}

function resolveCustomerPriceList(database, { customer_id, price_list_id } = {}) {
  try {
    let targetId = price_list_id || null;
    if (!targetId && customer_id) {
      const cust = database.prepare('SELECT price_list_id FROM customers WHERE id = ?').get(customer_id);
      if (cust && cust.price_list_id) targetId = cust.price_list_id;
    }
    if (!targetId || targetId === 'DEFAULT') return null;
    const pl = database.prepare('SELECT id, code, name, default_margin_pct FROM price_lists WHERE id = ? AND is_active = 1').get(targetId);
    return pl || null;
  } catch (e) {
    return null;
  }
}

// ==========================================
// ADMIN API ROUTES (mounted at /api/admin)
// ==========================================
router.get('/price-lists', requireRole('ADMIN'), (req, res) => {
  try {
    const totalItems = db.prepare('SELECT COUNT(*) AS cnt FROM print_configs').get().cnt;
    const defaultCustCount = db.prepare("SELECT COUNT(*) AS cnt FROM customers WHERE COALESCE(price_list_id, '') = ''").get().cnt;
    const lists = db.prepare(`
      SELECT pl.*,
        (SELECT COUNT(*) FROM price_list_items pli WHERE pli.price_list_id = pl.id) AS override_count,
        (SELECT COUNT(*) FROM customers c WHERE c.price_list_id = pl.id) AS customers_count
      FROM price_lists pl
      ORDER BY pl.created_at DESC
    `).all();

    res.json({
      default_list: {
        id: 'DEFAULT',
        code: 'DEFAULT',
        name: 'Bảng Giá Mặc Định (Hệ Thống)',
        description: 'Áp dụng cho tất cả khách hàng chưa gán bảng giá riêng',
        total_items: totalItems,
        customers_count: defaultCustCount,
        is_default: true
      },
      price_lists: lists
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/price-lists', requireRole('ADMIN'), (req, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Vui lòng nhập tên bảng giá' });

    const rawCode = String(b.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const code = rawCode || `BG_${Date.now().toString().slice(-5)}`;
    if (code === 'DEFAULT' || db.prepare('SELECT 1 FROM price_lists WHERE code = ?').get(code)) {
      return res.status(400).json({ error: `Mã bảng giá "${code}" đã tồn tại` });
    }

    const id = `pl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const marginPct = (b.default_margin_pct !== undefined && b.default_margin_pct !== '' && b.default_margin_pct !== null)
      ? Math.min(85, Math.max(0, Number(b.default_margin_pct)))
      : null;
    const adjustPct = Number(b.adjust_pct) || 0;
    const copyFromId = b.copy_from_id || '';

    db.transaction(() => {
      db.prepare(`
        INSERT INTO price_lists (id, code, name, description, default_margin_pct, is_active, created_by)
        VALUES (?, ?, ?, ?, ?, 1, ?)
      `).run(id, code, name, String(b.description || '').trim(), marginPct, req.user?.full_name || req.user?.username || null);

      const insItem = db.prepare('INSERT OR REPLACE INTO price_list_items (price_list_id, config_code, base_cost) VALUES (?, ?, ?)');
      if (copyFromId && copyFromId !== 'DEFAULT') {
        const srcItems = db.prepare('SELECT config_code, base_cost FROM price_list_items WHERE price_list_id = ?').all(copyFromId);
        srcItems.forEach(it => {
          const val = adjustPct !== 0 ? Math.max(0, Math.round(Number(it.base_cost) * (1 + adjustPct / 100))) : Number(it.base_cost);
          insItem.run(id, it.config_code, val);
        });
      } else if (adjustPct !== 0) {
        // Điều chỉnh nhanh % trên toàn bộ hạng mục có đơn giá tiền (bỏ qua BASE_SIZE và đơn vị %, mm)
        const configs = db.prepare("SELECT code, base_cost, category, unit FROM print_configs WHERE category != 'BASE_SIZE' AND unit NOT IN ('%', 'mm') AND base_cost > 0").all();
        configs.forEach(c => {
          const val = Math.max(0, Math.round(Number(c.base_cost) * (1 + adjustPct / 100)));
          insItem.run(id, c.code, val);
        });
      }
    })();

    res.json({ success: true, id, code });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/price-lists/:id', requireRole('ADMIN'), (req, res) => {
  try {
    if (req.params.id === 'DEFAULT') return res.status(400).json({ error: 'Không thể đổi tên bảng giá mặc định' });
    const existing = db.prepare('SELECT * FROM price_lists WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy bảng giá' });

    const b = req.body || {};
    const name = b.name !== undefined ? String(b.name).trim() : existing.name;
    if (!name) return res.status(400).json({ error: 'Tên bảng giá không được để trống' });
    const description = b.description !== undefined ? String(b.description).trim() : existing.description;
    const marginPct = b.default_margin_pct !== undefined
      ? (b.default_margin_pct === '' || b.default_margin_pct === null ? null : Math.min(85, Math.max(0, Number(b.default_margin_pct))))
      : existing.default_margin_pct;
    const isActive = b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active;

    db.prepare(`
      UPDATE price_lists SET name = ?, description = ?, default_margin_pct = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(name, description, marginPct, isActive, existing.id);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/price-lists/:id', requireRole('ADMIN'), (req, res) => {
  try {
    if (req.params.id === 'DEFAULT') return res.status(400).json({ error: 'Không thể xóa bảng giá mặc định' });
    const existing = db.prepare('SELECT id FROM price_lists WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy bảng giá' });

    db.transaction(() => {
      // Khách hàng đang dùng bảng giá này tự động quay về Bảng Giá Mặc Định
      db.prepare('UPDATE customers SET price_list_id = NULL WHERE price_list_id = ?').run(existing.id);
      db.prepare('DELETE FROM price_list_items WHERE price_list_id = ?').run(existing.id);
      db.prepare('DELETE FROM price_lists WHERE id = ?').run(existing.id);
    })();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Lấy toàn bộ hạng mục bảng giá đã sắp xếp
router.get('/price-lists/:id/items', requireRole('ADMIN'), (req, res) => {
  try {
    const id = req.params.id || 'DEFAULT';
    if (id !== 'DEFAULT') {
      const pl = db.prepare('SELECT * FROM price_lists WHERE id = ?').get(id);
      if (!pl) return res.status(404).json({ error: 'Không tìm thấy bảng giá' });
    }
    const items = getPriceListItemsWithDefaults(id);
    res.json({ price_list_id: id, items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Lưu hàng loạt đơn giá cho bảng giá DEFAULT hoặc bảng giá riêng
router.put('/price-lists/:id/items', requireRole('ADMIN'), (req, res) => {
  try {
    const id = req.params.id || 'DEFAULT';
    const items = req.body?.items;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'Dữ liệu hạng mục không hợp lệ' });

    const changedBy = req.user?.full_name || req.user?.username || '';
    let updated = 0;

    if (id === 'DEFAULT') {
      const getById = db.prepare('SELECT * FROM print_configs WHERE id = ? OR code = ?');
      const upd = db.prepare('UPDATE print_configs SET name = COALESCE(?, name), base_cost = COALESCE(?, base_cost), unit = COALESCE(?, unit) WHERE id = ?');
      const logHist = db.prepare(`
        INSERT INTO price_history (id, config_id, code, name, old_cost, new_cost, old_unit, new_unit, changed_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      db.transaction(() => {
        for (const it of items) {
          const before = getById.get(it.id || '', it.code || '');
          if (!before) continue;
          const nextName = it.name !== undefined ? String(it.name) : before.name;
          const nextCost = it.base_cost !== undefined ? Number(it.base_cost) : before.base_cost;
          const nextUnit = it.unit !== undefined ? String(it.unit) : before.unit;
          if (nextName !== before.name || nextCost !== before.base_cost || nextUnit !== before.unit) {
            upd.run(nextName, nextCost, nextUnit, before.id);
            logHist.run(crypto.randomUUID(), before.id, before.code, nextName, before.base_cost, nextCost, before.unit, nextUnit, changedBy);
            updated++;
          }
        }
      })();
    } else {
      const pl = db.prepare('SELECT id FROM price_lists WHERE id = ?').get(id);
      if (!pl) return res.status(404).json({ error: 'Không tìm thấy bảng giá' });

      const upsert = db.prepare(`
        INSERT INTO price_list_items (price_list_id, config_code, base_cost, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(price_list_id, config_code) DO UPDATE SET base_cost = excluded.base_cost, updated_at = CURRENT_TIMESTAMP
      `);
      const del = db.prepare('DELETE FROM price_list_items WHERE price_list_id = ? AND config_code = ?');

      db.transaction(() => {
        for (const it of items) {
          const code = String(it.code || '').trim();
          if (!code) continue;
          if (it.override_cost === null || it.override_cost === '' || it.override_cost === undefined) {
            del.run(id, code);
            updated++;
          } else {
            const val = Number(it.override_cost);
            if (!Number.isNaN(val) && val >= 0) {
              upsert.run(id, code, val);
              updated++;
            }
          }
        }
        db.prepare('UPDATE price_lists SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(id);
      })();
    }

    res.json({ success: true, updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Export Bảng Giá ra Excel (.xlsx)
router.get('/price-lists/:id/export', requireRole('ADMIN'), async (req, res) => {
  try {
    const id = req.params.id || 'DEFAULT';
    let plName = 'BangGia_MacDinh';
    let plTitle = 'BẢNG GIÁ MẶC ĐỊNH HỆ THỐNG';
    if (id !== 'DEFAULT') {
      const pl = db.prepare('SELECT * FROM price_lists WHERE id = ?').get(id);
      if (!pl) return res.status(404).send('Không tìm thấy bảng giá');
      plName = `BangGia_${pl.code}`;
      plTitle = `BẢNG GIÁ RIÊNG: ${pl.name} (${pl.code})`;
    }

    const items = getPriceListItemsWithDefaults(id);
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('BangGia');

    ws.addRow([plTitle]).font = { bold: true, size: 14, color: { argb: 'FF0284C7' } };
    ws.addRow([`Xuất lúc: ${new Date().toLocaleString('vi-VN')} • Hướng dẫn: Sửa cột "Giá Áp Dụng (đ)" rồi Import lại file này vào hệ thống. Với bảng giá riêng, để trống cột "Giá Áp Dụng (đ)" để dùng lại giá mặc định.`]).font = { size: 10, italic: true, color: { argb: 'FF555555' } };
    ws.addRow([]);

    const headers = id === 'DEFAULT'
      ? ['Nhóm', 'Mã (Không sửa)', 'Tên Hạng Mục', 'Giá Áp Dụng (đ)', 'Đơn Vị', 'Giá Bán Gợi Ý (Margin 40%)']
      : ['Nhóm', 'Mã (Không sửa)', 'Tên Hạng Mục', 'Giá Mặc Định (đ)', 'Giá Áp Dụng (đ)', 'Đơn Vị', 'Trạng Thái'];
    const hdrRow = ws.addRow(headers);
    hdrRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    hdrRow.eachCell(c => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0284C7' } };
      c.alignment = { vertical: 'middle', horizontal: 'center' };
    });

    items.forEach(it => {
      const isNonMoney = it.category === 'BASE_SIZE' || it.unit === '%' || it.unit === 'mm';
      if (id === 'DEFAULT') {
        const suggested = isNonMoney || it.effective_cost <= 0 ? '' : Math.round(it.effective_cost / 0.6);
        const r = ws.addRow([it.category_label, it.code, it.name, it.effective_cost, it.unit, suggested]);
        r.getCell(4).numFmt = '#,##0';
        if (suggested !== '') r.getCell(6).numFmt = '#,##0';
      } else {
        const r = ws.addRow([
          it.category_label,
          it.code,
          it.name,
          it.default_cost,
          it.is_overridden ? it.override_cost : '',
          it.unit,
          it.is_overridden ? 'Giá riêng' : 'Theo mặc định'
        ]);
        r.getCell(4).numFmt = '#,##0';
        if (it.is_overridden) {
          r.getCell(5).numFmt = '#,##0';
          r.getCell(5).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
        }
      }
    });

    ws.columns = id === 'DEFAULT'
      ? [{ width: 30 }, { width: 26 }, { width: 42 }, { width: 18 }, { width: 14 }, { width: 24 }]
      : [{ width: 30 }, { width: 26 }, { width: 42 }, { width: 18 }, { width: 18 }, { width: 14 }, { width: 16 }];

    const buf = await wb.xlsx.writeBuffer();
    const safe = plName.replace(/[^a-zA-Z0-9_-]/g, '_');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${safe}_${new Date().toISOString().slice(0, 10)}.xlsx"`);
    res.send(buf);
  } catch (err) {
    res.status(500).send('Lỗi xuất Excel bảng giá: ' + err.message);
  }
});

// Import Bảng Giá từ file Excel (.xlsx) — raw binary stream (không cần multer)
router.post('/price-lists/:id/import', requireRole('ADMIN'), async (req, res) => {
  try {
    const id = req.params.id || 'DEFAULT';
    if (id !== 'DEFAULT') {
      const pl = db.prepare('SELECT id FROM price_lists WHERE id = ?').get(id);
      if (!pl) return res.status(404).json({ error: 'Không tìm thấy bảng giá' });
    }

    // Đọc binary buffer từ request stream (giới hạn 10MB)
    const chunks = [];
    let totalBytes = 0;
    await new Promise((resolve, reject) => {
      req.on('data', chunk => {
        totalBytes += chunk.length;
        if (totalBytes > 10 * 1024 * 1024) {
          reject(new Error('File Excel vượt quá 10MB'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', resolve);
      req.on('error', reject);
    });
    const buffer = Buffer.concat(chunks);
    if (!buffer.length) return res.status(400).json({ error: 'File Excel rỗng' });

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.worksheets[0];
    if (!ws) return res.status(400).json({ error: 'File Excel không có sheet dữ liệu' });

    // Tìm dòng header tự động (dòng chứa cột "Mã")
    let headerRowIdx = 0;
    let colCode = 0, colName = 0, colPrice = 0, colUnit = 0;
    ws.eachRow((row, rowNumber) => {
      if (headerRowIdx) return;
      const vals = [];
      row.eachCell((cell, colNumber) => {
        vals.push({ col: colNumber, text: String(cell.value ?? '').trim().toLowerCase() });
      });
      const foundCode = vals.find(v => v.text === 'mã' || v.text.startsWith('mã (') || v.text === 'code');
      const foundPrice = vals.find(v => v.text.includes('giá áp dụng') || v.text.includes('giá vốn') || v.text.includes('giá riêng') || v.text === 'base_cost');
      if (foundCode && foundPrice) {
        headerRowIdx = rowNumber;
        colCode = foundCode.col;
        colPrice = foundPrice.col;
        colName = vals.find(v => v.text.includes('tên hạng mục') || v.text === 'name')?.col || 0;
        colUnit = vals.find(v => v.text.includes('đơn vị') || v.text === 'unit')?.col || 0;
      }
    });

    if (!headerRowIdx || !colCode || !colPrice) {
      return res.status(400).json({ error: 'Không nhận diện được cột "Mã" và "Giá Áp Dụng (đ)" trong file Excel. Vui lòng xuất file mẫu từ nút Xuất Excel trước.' });
    }

    const configMap = {};
    db.prepare('SELECT * FROM print_configs').all().forEach(c => { configMap[c.code] = c; });

    let updated = 0, cleared = 0, unchanged = 0, skipped = 0;
    const changedBy = req.user?.full_name || req.user?.username || '';

    const updDefault = db.prepare('UPDATE print_configs SET name = ?, base_cost = ?, unit = ? WHERE id = ?');
    const logHist = db.prepare(`
      INSERT INTO price_history (id, config_id, code, name, old_cost, new_cost, old_unit, new_unit, changed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const upsertItem = db.prepare(`
      INSERT INTO price_list_items (price_list_id, config_code, base_cost, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(price_list_id, config_code) DO UPDATE SET base_cost = excluded.base_cost, updated_at = CURRENT_TIMESTAMP
    `);
    const delItem = db.prepare('DELETE FROM price_list_items WHERE price_list_id = ? AND config_code = ?');

    const parseNumeric = (val) => {
      if (val === null || val === undefined || val === '') return null;
      if (typeof val === 'object' && val.result !== undefined) val = val.result;
      if (typeof val === 'number') return Number.isFinite(val) ? val : null;
      const s = String(val).replace(/[.,\sđvnd]/gi, '').trim();
      if (!s) return null;
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    };

    db.transaction(() => {
      for (let r = headerRowIdx + 1; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        const code = String(row.getCell(colCode).value ?? '').trim();
        if (!code || !configMap[code]) {
          if (code) skipped++;
          continue;
        }
        const cfg = configMap[code];
        const priceVal = parseNumeric(row.getCell(colPrice).value);

        if (id === 'DEFAULT') {
          if (priceVal === null || priceVal < 0 || cfg.category === 'BASE_SIZE') {
            unchanged++;
            continue;
          }
          const nextName = colName ? (String(row.getCell(colName).value ?? '').trim() || cfg.name) : cfg.name;
          const nextUnit = colUnit ? (String(row.getCell(colUnit).value ?? '').trim() || cfg.unit) : cfg.unit;
          if (priceVal !== Number(cfg.base_cost) || nextName !== cfg.name || nextUnit !== cfg.unit) {
            updDefault.run(nextName, priceVal, nextUnit, cfg.id);
            logHist.run(crypto.randomUUID(), cfg.id, cfg.code, nextName, cfg.base_cost, priceVal, cfg.unit, nextUnit, `${changedBy} (Import Excel)`);
            updated++;
          } else {
            unchanged++;
          }
        } else {
          if (priceVal === null) {
            const dr = delItem.run(id, code);
            if (dr.changes > 0) cleared++;
            else unchanged++;
          } else if (priceVal >= 0) {
            if (priceVal === Number(cfg.base_cost)) {
              const dr = delItem.run(id, code);
              if (dr.changes > 0) cleared++;
              else unchanged++;
            } else {
              upsertItem.run(id, code, priceVal);
              updated++;
            }
          }
        }
      }
      if (id !== 'DEFAULT') {
        db.prepare('UPDATE price_lists SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(id);
      }
    })();

    res.json({ success: true, updated, cleared, unchanged, skipped });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ==========================================
// BẢNG GIÁ IN NHANH KTS 2026 (9 MỤC DỄ HIỂU + XUẤT MẪU PDF 9 TRANG)
// ==========================================
function getCompanySettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const s = {};
  rows.forEach(r => { s[r.key] = r.value; });
  return s;
}

function getEffectiveMarginAndFactor(priceListId, queryMode, queryMargin) {
  let pl = null;
  if (priceListId && priceListId !== 'DEFAULT') {
    pl = db.prepare('SELECT * FROM price_lists WHERE id = ?').get(priceListId) || null;
  }
  const mode = queryMode === 'cost' ? 'cost' : 'selling';
  const defaultMargin = (pl && pl.default_margin_pct !== null && pl.default_margin_pct !== undefined)
    ? Number(pl.default_margin_pct) : 40;
  const marginPct = (queryMargin !== undefined && queryMargin !== '' && !Number.isNaN(Number(queryMargin)))
    ? Math.min(85, Math.max(0, Number(queryMargin)))
    : defaultMargin;
  const div = mode === 'cost' ? 1 : Math.max(0.15, 1 - marginPct / 100);
  const priceFn = (v, roundStep = 50) => {
    if (v === null || v === undefined) return null;
    if (mode === 'cost') return Math.round(Number(v));
    const raw = Number(v) / div;
    return Math.round(raw / roundStep) * roundStep;
  };
  return { pl, mode, marginPct, priceFn };
}

router.get('/price-lists/:id/margins', requireRole('ADMIN'), (req, res) => {
  try {
    const plId = req.params.id || 'DEFAULT';
    const { map, ownOverrides, defaultMargin } = getMarginMapForPriceList(plId, 40);
    const items = MARGIN_ITEMS.map(it => ({
      ...it,
      margin_pct: map[it.key],
      is_custom: ownOverrides[it.key] !== undefined
    }));
    res.json({ price_list_id: plId, default_margin_pct: defaultMargin, items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/price-lists/:id/margins', requireRole('ADMIN'), (req, res) => {
  try {
    const plId = req.params.id || 'DEFAULT';
    const margins = req.body?.margins || {};
    const validKeys = new Set(MARGIN_ITEMS.map(i => i.key));

    const upsert = db.prepare(`
      INSERT INTO price_list_margins (price_list_id, item_key, margin_pct, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(price_list_id, item_key) DO UPDATE SET margin_pct = excluded.margin_pct, updated_at = CURRENT_TIMESTAMP
    `);
    const del = db.prepare('DELETE FROM price_list_margins WHERE price_list_id = ? AND item_key = ?');

    db.transaction(() => {
      Object.entries(margins).forEach(([k, v]) => {
        if (!validKeys.has(k)) return;
        if (v === null || v === undefined || v === '') {
          del.run(plId, k);
        } else {
          const num = Math.min(85, Math.max(0, Number(v)));
          if (!Number.isNaN(num)) upsert.run(plId, k, num);
        }
      });
    })();

    const updated = getMarginMapForPriceList(plId, 40);
    res.json({ success: true, default_margin_pct: updated.defaultMargin, margins: updated.map });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/price-lists/:id/kts-catalog', requireRole('ADMIN'), (req, res) => {
  try {
    const pricing = require('./pricing');
    const { pl, mode, marginPct } = getEffectiveMarginAndFactor(req.params.id, req.query.mode, req.query.margin);
    const hasQueryMargin = req.query.margin !== undefined && req.query.margin !== '' && !Number.isNaN(Number(req.query.margin));
    const { map: marginMap } = getMarginMapForPriceList(pl ? pl.id : 'DEFAULT', marginPct);
    const makePriceFn = (itemKey) => {
      const m = hasQueryMargin ? marginPct : (marginMap[itemKey] ?? marginPct);
      const div = mode === 'cost' ? 1 : Math.max(0.15, 1 - m / 100);
      return (v, roundStep = 50) => {
        if (v === null || v === undefined) return null;
        if (mode === 'cost') return Math.round(Number(v));
        return Math.round((Number(v) / div) / roundStep) * roundStep;
      };
    };
    const pBook = makePriceFn('DIGITAL_BOOK');
    const pDecal = makePriceFn('DIGITAL_DECAL');
    const pPaper = makePriceFn('DIGITAL_PAPER');
    const pAvitech = makePriceFn('DIGITAL_AVITECH');

    const mapArr = (arr, fn, step = 50) => arr.map(v => fn(v, step));
    const paperSheets = ['330x360', '325x430', '320x487', '325x650'].map(k => {
      const sh = pricing.DIGITAL_SHEETS[k];
      const paperPrices = {};
      Object.entries(sh.paper).forEach(([pk, pv]) => { paperPrices[pk] = pPaper(pv, 10); });
      return {
        key: k,
        label: sh.label,
        printArea: sh.printArea,
        tiers: pricing.DIG_TIER_LABELS.slice(0, 12),
        plain: mapArr(sh.print.plain.slice(0, 12), pPaper, 50),
        lam: mapArr(sh.print.lam.slice(0, 12), pPaper, 50),
        paper: paperPrices
      };
    });

    const decals = Object.entries(pricing.DECAL_TABLES).map(([key, d]) => ({
      key,
      title: d.title,
      subtitle: d.subtitle,
      code: d.code,
      specs: d.specs,
      tiers: pricing.DECAL_TIER_LABELS.slice(0, d.tierCount),
      demi: pricing.DECAL_DEMI_BY_TIER.slice(0, d.tierCount).map(v => v === null ? null : pDecal(v, 50)),
      sizes: d.sizes.map(sz => ({
        key: sz.key,
        label: sz.label,
        printArea: sz.printArea,
        plain: mapArr(sz.plain, pDecal, 50),
        lam: mapArr(sz.lam, pDecal, 50)
      }))
    }));

    const bookRates = pricing.BOOK_PRINT_RATES.map(r => ({ ...r, price: pBook(r.cost, 50) }));
    const glueA4 = pricing.GLUE_A4.map(([max, c], idx) => ({
      label: idx === 0 ? '1 cuốn' : (idx === 1 ? '2 cuốn' : (idx === 2 ? '3 - 10 cuốn' : (idx === 3 ? '11 - 50 cuốn' : (idx === 4 ? '51 - 100 cuốn' : 'Từ 101 cuốn trở lên')))),
      price: pBook(c, 500)
    }));
    const glueA5 = pricing.GLUE_A5.map(([max, c], idx) => ({
      label: idx === 0 ? '1 - 5 cuốn' : (idx === 1 ? '6 - 10 cuốn' : (idx === 2 ? '11 - 50 cuốn' : (idx === 3 ? '51 - 100 cuốn' : 'Từ 101 cuốn trở lên'))),
      price: pBook(c, 500)
    }));
    const avitech = {
      rows: pricing.AVITECH_TABLES.rows.map(r => ({
        ...r,
        p33x36: pAvitech(r.p33x36, r.isLot ? 1000 : 500),
        p32x43: pAvitech(r.p32x43, r.isLot ? 1000 : 500),
        p32x48: pAvitech(r.p32x48, r.isLot ? 1000 : 500)
      })),
      notes: pricing.AVITECH_TABLES.notes
    };

    res.json({
      price_list: pl ? { id: pl.id, code: pl.code, name: pl.name } : { id: 'DEFAULT', code: 'DEFAULT', name: 'Bảng Giá Mặc Định' },
      mode,
      margin_pct: marginPct,
      section_margins: {
        DIGITAL_BOOK: hasQueryMargin ? marginPct : (marginMap.DIGITAL_BOOK ?? marginPct),
        DIGITAL_DECAL: hasQueryMargin ? marginPct : (marginMap.DIGITAL_DECAL ?? marginPct),
        DIGITAL_PAPER: hasQueryMargin ? marginPct : (marginMap.DIGITAL_PAPER ?? marginPct),
        DIGITAL_AVITECH: hasQueryMargin ? marginPct : (marginMap.DIGITAL_AVITECH ?? marginPct)
      },
      bookRates,
      glueA4,
      glueA5,
      decals,
      paperSheets,
      avitech
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Xuất Bảng Giá KTS 9 trang đẹp chuẩn mẫu PDF (In / Lưu PDF)
router.get('/price-lists/:id/print', requireRole('ADMIN'), (req, res) => {
  try {
    const pricing = require('./pricing');
    const S = getCompanySettings();
    const { pl, mode, marginPct, priceFn } = getEffectiveMarginAndFactor(req.params.id, req.query.mode, req.query.margin);

    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = n => (n === null || n === undefined) ? '-' : Math.round(n).toLocaleString('en-US');

    const companyName = S.company_name || 'CÔNG TY TNHH TM DV IN TIA CHỚP';
    const companySlogan = S.company_slogan || 'Dịch Vụ & Thương Mại In Ấn Chuyên Nghiệp';
    const companyAddr = S.company_address || 'TP. Hồ Chí Minh';
    const companyHotline = S.company_hotline || '0917 667 937';
    const companyEmail = S.company_email || 'in@tiachop.com';
    const year = new Date().getFullYear();
    const plBadge = pl ? `${pl.name} (${pl.code})` : (mode === 'cost' ? 'GIÁ VỐN NỘI BỘ' : 'BẢNG GIÁ KHÁCH HÀNG');

    const pageHeader = (bigTitle, subTitle) => `
      <div class="pg-top">
        <div class="brand-box">
          <div class="brand-logo">⚡</div>
          <div>
            <div class="brand-name">${esc(companyName)}</div>
            <div class="brand-sub">${esc(companySlogan)}</div>
          </div>
        </div>
        <div class="year-badge">
          <div class="yb-title">BẢNG GIÁ ${year}</div>
          <div class="yb-pill">${esc(plBadge)}</div>
        </div>
      </div>
      <div class="hero-title">${bigTitle}</div>
      ${subTitle ? `<div class="hero-sub">${subTitle}</div>` : ''}
      <div class="hero-line"></div>
    `;

    const pageFooter = (pageNo) => `
      <div class="pg-footer">
        <div>
          <div style="font-weight:700; font-size:10.5pt; letter-spacing:0.3px;">${esc(companyName)}</div>
          <div style="font-size:8.5pt; opacity:0.9; margin-top:2px;">${esc(companyAddr)} • Hotline: ${esc(companyHotline)} • Email: ${esc(companyEmail)}</div>
        </div>
        <div class="pg-num">Trang ${pageNo}/9</div>
      </div>
    `;

    // ---- TRANG 1: BẢNG TÍNH IN SÁCH / FORT & ÉP KEO A4 / A5 ----
    const p1BookRows = pricing.BOOK_PRINT_RATES.map(r => `
      <tr>
        <td class="tc">${r.stt}</td>
        <td>${esc(r.name)}</td>
        <td class="tc">${esc(r.unit)}</td>
        <td class="tr fw">${fmt(priceFn(r.cost, 50))}</td>
        <td class="tc">${esc(r.note)}</td>
      </tr>
    `).join('');

    const glueA4Labels = ['1 cuốn', '2 cuốn', '3 - 10 cuốn', '11 - 50 cuốn', 'Từ 51 - 100 cuốn', 'Từ 101 cuốn trở lên'];
    const p1GlueA4 = pricing.GLUE_A4.map(([, c], i) => `
      <tr>
        <td class="tc">${i + 1}</td>
        <td>${glueA4Labels[i]}</td>
        <td class="tc">Cuốn</td>
        <td class="tr fw">${fmt(priceFn(c, 500))} đ</td>
      </tr>
    `).join('');

    const glueA5Labels = ['1 - 5 cuốn', '6 - 10 cuốn', '11 - 50 cuốn', '51 - 100 cuốn', '101 cuốn trở lên'];
    const p1GlueA5 = pricing.GLUE_A5.map(([, c], i) => `
      <tr>
        <td class="tc">${i + 1}</td>
        <td>${glueA5Labels[i]}</td>
        <td class="tc">Cuốn</td>
        <td class="tr fw">${fmt(priceFn(c, 500))} đ</td>
      </tr>
    `).join('');

    const page1 = `
      <div class="a4-page">
        <div class="pg-body">
          ${pageHeader('BẢNG GIÁ IN TÀI LIỆU &amp; ÉP KEO', `${esc(companyAddr)} • Tel: ${esc(companyHotline)}`)}
          <table class="ptable">
            <thead><tr><th style="width:45px;">STT</th><th>Nội dung</th><th style="width:120px;">Đơn vị tính</th><th style="width:110px;">Đơn giá (đ)</th><th style="width:140px;">Ghi chú</th></tr></thead>
            <tbody>${p1BookRows}</tbody>
          </table>

          <div class="p1-grid">
            <div>
              <div class="sec-pill">Ép keo nhiệt — Thành phẩm A4</div>
              <table class="ptable">
                <thead><tr><th style="width:42px;">STT</th><th>Số lượng</th><th style="width:70px;">ĐVT</th><th style="width:110px;">Đơn giá</th></tr></thead>
                <tbody>${p1GlueA4}</tbody>
              </table>

              <div class="sec-pill" style="margin-top:14px;">Ép keo nhiệt — Thành phẩm A5</div>
              <table class="ptable">
                <thead><tr><th style="width:42px;">STT</th><th>Số lượng</th><th style="width:70px;">ĐVT</th><th style="width:110px;">Đơn giá</th></tr></thead>
                <tbody>${p1GlueA5}</tbody>
              </table>
            </div>
            <div class="note-card">
              <div class="note-card-title">Lưu ý Ép keo nhiệt</div>
              <p>+ Cộng thêm <strong>${fmt(priceFn(40000, 1000))}đ</strong> (Phí mở máy) vào tổng đơn hàng rồi chia lại số cuốn (áp dụng đơn ≤ 20 cuốn).</p>
              <p>+ Với những cuốn nhiều file, giá tính theo khung số lượng của từng file tương ứng.</p>
              <p><em>Ví dụ: 2 file - Mỗi file 1 cuốn áp dụng khung 1 cuốn; 2 file - Mỗi file 2 cuốn áp dụng khung 2 cuốn.</em></p>
              <p>+ Đơn giá đã bao gồm <strong>in Bìa 1 mặt + Vô keo + Cắt thành phẩm</strong>.</p>
              <p>+ Bìa 2 mặt: cộng <strong>${fmt(priceFn(4000, 500))}đ/bìa (A4)</strong>; cộng <strong>${fmt(priceFn(2000, 500))}đ/bìa (A5)</strong>.</p>
            </div>
          </div>

          <div class="bottom-note">
            <div class="bn-title">LƯU Ý</div>
            <div class="bn-list">
              <div>✓ A5 - Trắng đen số lượng ít: <strong>${fmt(priceFn(200, 50))}đ / tờ</strong> (Fort 70/80).</div>
              <div>✓ Số lượng <strong>trên 20 cuốn</strong> — miễn phí phí mở máy ${fmt(priceFn(40000, 1000))}đ.</div>
              <div>✓ Đơn giá chưa bao gồm thuế VAT.</div>
            </div>
          </div>
        </div>
        ${pageFooter(1)}
      </div>
    `;

    // ---- TRANG 2 - 6: 5 TRANG BẢNG GIÁ DECAL DẠNG TỜ ----
    const decalKeys = ['DECAL_GIAY', 'DECAL_NHUA', 'DECAL_7MAU', 'DECAL_XIBAC', 'DECAL_VO'];
    const decalPages = decalKeys.map((dk, idx) => {
      const d = pricing.DECAL_TABLES[dk];
      const pageNo = idx + 2;
      const multiSize = d.sizes.length > 1;

      let theadHtml = '';
      if (multiSize) {
        theadHtml = `
          <thead>
            <tr>
              <th rowspan="2" style="width:105px;">Số lượng (tờ)</th>
              ${d.sizes.map(sz => `<th colspan="2">${esc(sz.label)}</th>`).join('')}
              <th rowspan="2" style="width:76px;">Bế demi<br>(đ/tờ)</th>
            </tr>
            <tr>
              ${d.sizes.map(() => '<th>In không cán</th><th>In + cán màng</th>').join('')}
            </tr>
          </thead>`;
      } else {
        theadHtml = `
          <thead>
            <tr>
              <th style="width:130px;">Số lượng (tờ)</th>
              <th>In không cán màng</th>
              <th>In và cán màng</th>
              <th style="width:120px;">Bế demi (đ/tờ)</th>
            </tr>
          </thead>`;
      }

      const bodyRows = [];
      for (let t = 0; t < d.tierCount; t++) {
        const demiRaw = pricing.DECAL_DEMI_BY_TIER[t];
        const demiTxt = demiRaw === null ? 'Liên hệ' : fmt(priceFn(demiRaw, 50));
        const cells = d.sizes.map(sz => `
          <td class="tc">${sz.plain[t] == null ? '-' : fmt(priceFn(sz.plain[t], 50))}</td>
          <td class="tc">${sz.lam[t] == null ? '-' : fmt(priceFn(sz.lam[t], 50))}</td>
        `).join('');
        bodyRows.push(`<tr><td class="tc fw">${pricing.DECAL_TIER_LABELS[t]}</td>${cells}<td class="tc fw">${demiTxt}</td></tr>`);
      }

      const areaRow = `
        <tr class="area-row">
          <td class="tc fw">Vùng in</td>
          ${d.sizes.map(sz => `<td colspan="2" class="tc fw">${esc(sz.printArea)}</td>`).join('')}
          <td class="tc">-</td>
        </tr>`;

      return `
        <div class="a4-page">
          <div class="pg-body">
            ${pageHeader(`BẢNG GIÁ IN NHANH<br>${esc(d.title)}`, `NĂM ${year}`)}
            <div class="sec-banner">
              <span class="sb-ico">❖</span>
              <div>
                <div class="sb-main">${esc(d.subtitle)}</div>
                <div class="sb-code">Mã decal: ${esc(d.code)}</div>
              </div>
            </div>
            <div class="spec-box">
              <div class="spec-title">ĐẶC ĐIỂM KỸ THUẬT</div>
              <div class="spec-cols">
                ${d.specs.map(sp => `<div class="spec-item"><span class="dot">●</span><span>${esc(sp)}</span></div>`).join('')}
              </div>
            </div>
            <div class="unit-line">ĐVT: VNĐ/tờ &nbsp;•&nbsp; Giá chưa bao gồm VAT &nbsp;•&nbsp; Phí bế demi tính riêng theo số tờ</div>
            <table class="ptable ${multiSize ? 'ptable-compact' : ''}">
              ${theadHtml}
              <tbody>${bodyRows.join('')}${areaRow}</tbody>
            </table>
            <div class="bottom-note">
              <div class="bn-title">LƯU Ý</div>
              <div class="bn-list">
                <div>✓ Giá in trên đã bao gồm tiền giấy decal và chưa bao gồm VAT. Phí bế demi cộng riêng theo cột Bế demi; trên 3.000 tờ vui lòng liên hệ xác nhận.</div>
                <div>✓ Vùng in cần chừa lề an toàn tối thiểu 5mm mỗi cạnh. File gửi in đã được bình sẵn hoàn chỉnh, định dạng PDF.</div>
              </div>
            </div>
          </div>
          ${pageFooter(pageNo)}
        </div>
      `;
    }).join('');

    // ---- TRANG 7 & 8: IN GIA CÔNG TRÊN GIẤY (4 KHỔ) ----
    const renderPaperSheetBlock = (sheetKey) => {
      const sh = pricing.DIGITAL_SHEETS[sheetKey];
      const tiers = pricing.DIG_TIER_LABELS.slice(0, 12);
      const paperLines = Object.entries(sh.paper)
        .map(([k, v]) => `${k.replace(/^C/, '')}gsm - ${fmt(priceFn(v, 10))}đ`)
        .join('<br>');

      const trs = tiers.map((lbl, i) => `
        <tr>
          ${i === 0 ? `<td rowspan="${tiers.length}" class="tc fw" style="background:#f8fafc;">${esc(sh.label.replace('Khổ ', ''))}</td>` : ''}
          <td class="tc">${lbl}</td>
          <td class="tc fw">${fmt(priceFn(sh.print.plain[i], 50))}</td>
          <td class="tc fw">${fmt(priceFn(sh.print.lam[i], 50))}</td>
          ${i === 0 ? `<td rowspan="${tiers.length}" class="tc" style="font-size:8.5pt; line-height:1.55; background:#f8fafc;"><strong>Couche / Fort cùng giá</strong><br>${paperLines}</td>` : ''}
        </tr>
      `).join('');

      return `
        <div class="sec-pill" style="margin-top:10px;">IN GIA CÔNG TRÊN GIẤY — ${esc(sh.label.toUpperCase())}</div>
        <table class="ptable ptable-compact">
          <thead>
            <tr>
              <th style="width:115px;">KÍCH THƯỚC</th>
              <th style="width:115px;">Số lượng (tờ)</th>
              <th>In không cán màng</th>
              <th>In và cán màng</th>
              <th style="width:165px;">Tiền giấy</th>
            </tr>
          </thead>
          <tbody>
            ${trs}
            <tr class="area-row">
              <td class="tc fw">Vùng in</td>
              <td colspan="3" class="tc fw">${esc(sh.printArea)}</td>
              <td class="tc">-</td>
            </tr>
          </tbody>
        </table>
      `;
    };

    const page7 = `
      <div class="a4-page">
        <div class="pg-body">
          ${pageHeader(`BẢNG GIÁ IN GIA CÔNG<br>TRÊN GIẤY - NĂM ${year}`, `Kính gửi Quý khách hàng bảng giá in nhanh kỹ thuật số dạng tờ:`)}
          ${renderPaperSheetBlock('330x360')}
          ${renderPaperSheetBlock('325x430')}
          <div class="note-strip"><strong>GHI CHÚ:</strong> • Đơn giá in 1 mặt. &nbsp;• Chi phí in chưa bao gồm giấy (cộng thêm cột Tiền giấy) và chưa gồm VAT.</div>
        </div>
        ${pageFooter(7)}
      </div>
    `;

    const page8 = `
      <div class="a4-page">
        <div class="pg-body">
          ${pageHeader(`BẢNG GIÁ IN GIA CÔNG<br>TRÊN GIẤY - NĂM ${year}`, '')}
          ${renderPaperSheetBlock('320x487')}
          ${renderPaperSheetBlock('325x650')}
          <div class="note-strip"><strong>GHI CHÚ:</strong> • Đơn giá in 1 mặt. &nbsp;• Chi phí in chưa bao gồm giấy (cộng thêm cột Tiền giấy) và chưa gồm VAT.</div>
        </div>
        ${pageFooter(8)}
      </div>
    `;

    // ---- TRANG 9: IN - BẾ MÁY CẮT MẪU AVITECH ----
    const aviRows = pricing.AVITECH_TABLES.rows.map(r => {
      const sfx = r.isLot ? 'đ/ lô' : 'đ / tờ';
      const pfx = r.isLot ? '' : '+ ';
      const step = r.isLot ? 1000 : 500;
      return `
        <tr>
          <td class="tc fw">${esc(r.label)}</td>
          <td class="tc">${pfx}${fmt(priceFn(r.p33x36, step))}${sfx}</td>
          <td class="tc">${pfx}${fmt(priceFn(r.p32x43, step))}${sfx}</td>
          <td class="tc">${pfx}${fmt(priceFn(r.p32x48, step))}${sfx}</td>
        </tr>`;
    }).join('');

    const page9 = `
      <div class="a4-page">
        <div class="pg-body">
          ${pageHeader('BẢNG GIÁ IN - BẾ<br>MÁY CẮT MẪU AVITECH', 'Đơn giá (In 1 mặt)')}
          <table class="ptable" style="margin-top:16px;">
            <thead>
              <tr>
                <th style="width:210px;">Số lượng</th>
                <th>33 x 36 cm</th>
                <th>32 x 43 cm</th>
                <th>32 x 48 cm</th>
              </tr>
            </thead>
            <tbody>${aviRows}</tbody>
          </table>

          <div class="bottom-note" style="margin-top:26px;">
            <div class="bn-title">GHI CHÚ</div>
            <div class="bn-list">
              <div>✓ In 2 mặt: Khổ 33x36 cộng thêm <strong>${fmt(priceFn(2000, 500))}đ/tờ</strong>; khổ 32x43cm / 33x48cm cộng thêm <strong>${fmt(priceFn(4000, 500))}đ/tờ</strong>.</div>
              <div>✓ Cán màng: Khổ 33x36 cộng thêm <strong>${fmt(priceFn(800, 100))}đ/tờ</strong>; khổ 32x43cm / 33x48cm cộng thêm <strong>${fmt(priceFn(1100, 100))}đ/tờ</strong>.</div>
              <div>✓ <strong>Công thức tính:</strong> VD 15 tờ = Giá 10 tờ × đơn giá + Giá lô 1-5 tờ. Trên 100 tờ không tính tiền lô.</div>
            </div>
          </div>
        </div>
        ${pageFooter(9)}
      </div>
    `;

    const plIdEnc = encodeURIComponent(req.params.id || 'DEFAULT');
    const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<title>Bảng Giá In Nhanh KTS ${year} — ${esc(companyName)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', Arial, sans-serif; background: #cbd5e1; color: #0f172a; }
  .toolbar { position: sticky; top: 0; z-index: 99; background: #0f172a; color: #f8fafc; padding: 10px 20px; display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; box-shadow: 0 2px 10px rgba(0,0,0,0.25); }
  .toolbar-group { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: 13px; }
  .tbtn { border: none; border-radius: 6px; padding: 7px 14px; font-weight: 600; cursor: pointer; font-size: 13px; }
  .tbtn-primary { background: #0284c7; color: #fff; }
  .tbtn-secondary { background: #334155; color: #f8fafc; }
  .tbtn-active { background: #16a34a; color: #fff; }
  .tinput { background: #1e293b; color: #fff; border: 1px solid #475569; border-radius: 6px; padding: 6px 8px; width: 70px; font-size: 13px; }
  .a4-page { width: 210mm; min-height: 297mm; margin: 14px auto; background: #fff; box-shadow: 0 6px 24px rgba(15,23,42,0.22); display: flex; flex-direction: column; justify-content: space-between; page-break-after: always; overflow: hidden; }
  .a4-page:last-child { page-break-after: auto; }
  .pg-body { padding: 10mm 12mm 6mm 12mm; flex: 1; }
  .pg-top { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 6px; }
  .brand-box { display: flex; align-items: center; gap: 10px; }
  .brand-logo { width: 42px; height: 42px; border-radius: 10px; background: linear-gradient(135deg, #0284c7, #0c4a6e); color: #facc15; display: flex; align-items: center; justify-content: center; font-size: 22px; font-weight: 800; }
  .brand-name { font-size: 13pt; font-weight: 800; color: #0c4a6e; }
  .brand-sub { font-size: 8.5pt; color: #475569; }
  .year-badge { background: #e0f2fe; border-radius: 10px; padding: 7px 14px; text-align: center; min-width: 145px; }
  .yb-title { font-size: 10.5pt; font-weight: 800; color: #0c4a6e; border-bottom: 2px solid #0c4a6e; padding-bottom: 3px; margin-bottom: 4px; }
  .yb-pill { background: #bae6fd; color: #0c4a6e; font-size: 7.5pt; font-weight: 700; padding: 2px 8px; border-radius: 6px; }
  .hero-title { font-size: 20pt; font-weight: 900; color: #0b4f8a; line-height: 1.15; margin-top: 4px; }
  .hero-sub { font-size: 10pt; color: #334155; margin-top: 3px; }
  .hero-line { height: 2.5px; width: 170px; background: #0b4f8a; margin: 7px 0 10px 0; }
  .sec-banner { background: #dbeafe; border-radius: 10px; padding: 8px 14px; display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
  .sb-ico { width: 32px; height: 32px; border-radius: 50%; background: #0b4f8a; color: #fff; display: flex; align-items: center; justify-content: center; font-size: 14pt; flex-shrink: 0; }
  .sb-main { font-size: 12.5pt; font-weight: 800; color: #0b4f8a; }
  .sb-code { font-size: 9pt; font-weight: 700; color: #1e40af; }
  .sec-pill { background: #dbeafe; color: #0b4f8a; font-weight: 800; font-size: 10.5pt; padding: 6px 14px; border-radius: 8px; margin-bottom: 6px; }
  .spec-box { background: #eff6ff; border-radius: 10px; padding: 8px 12px; margin-bottom: 7px; }
  .spec-title { font-size: 10.5pt; font-weight: 800; color: #0b4f8a; margin-bottom: 6px; }
  .spec-cols { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; font-size: 8.3pt; line-height: 1.4; color: #1e293b; }
  .spec-item { display: flex; gap: 6px; align-items: flex-start; }
  .spec-item .dot { color: #0b4f8a; font-size: 10pt; line-height: 1.1; }
  .unit-line { font-size: 8.5pt; font-weight: 700; color: #0b4f8a; margin-bottom: 5px; }
  .ptable { width: 100%; border-collapse: collapse; font-size: 9pt; }
  .ptable th { background: #0b4f8a; color: #fff; padding: 6px 5px; border: 1px solid #93c5fd; font-weight: 700; text-align: center; }
  .ptable td { padding: 4.5px 6px; border: 1px solid #bfdbfe; color: #0f172a; }
  .ptable tbody tr:nth-child(even) { background: #f0f9ff; }
  .ptable-compact { font-size: 8.2pt; }
  .ptable-compact th { padding: 4.5px 4px; }
  .ptable-compact td { padding: 3px 4px; }
  .area-row td { background: #dbeafe !important; color: #0b4f8a !important; }
  .tc { text-align: center; }
  .tr { text-align: right; }
  .fw { font-weight: 700; }
  .p1-grid { display: grid; grid-template-columns: 1.45fr 1fr; gap: 14px; margin-top: 12px; align-items: start; }
  .note-card { background: #eff6ff; border-radius: 10px; padding: 12px 14px; font-size: 8.7pt; line-height: 1.5; color: #1e293b; }
  .note-card-title { font-size: 12pt; font-weight: 800; color: #0b4f8a; margin-bottom: 8px; }
  .note-card p { margin-bottom: 7px; }
  .bottom-note { background: #e0f2fe; border-radius: 10px; padding: 10px 14px; margin-top: 10px; display: flex; gap: 14px; align-items: center; }
  .bn-title { font-size: 11.5pt; font-weight: 900; color: #0b4f8a; white-space: nowrap; border-right: 2px solid #0b4f8a; padding-right: 12px; }
  .bn-list { font-size: 8.3pt; line-height: 1.5; color: #0f172a; }
  .note-strip { background: #e0f2fe; border-radius: 6px; padding: 6px 12px; margin-top: 8px; font-size: 8.5pt; color: #0b4f8a; }
  .pg-footer { background: #0b4f8a; color: #fff; padding: 8px 12mm; display: flex; justify-content: space-between; align-items: center; }
  .pg-num { font-weight: 700; font-size: 9.5pt; border-left: 1.5px solid rgba(255,255,255,0.5); padding-left: 12px; }
  @media print {
    body { background: #fff; }
    .toolbar { display: none !important; }
    .a4-page { margin: 0; box-shadow: none; width: 100%; min-height: 295mm; }
    @page { size: A4 portrait; margin: 0; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <div class="toolbar-group">
      <strong>📑 Bảng Giá KTS ${year} (${esc(pl ? pl.name : 'Mặc Định')})</strong>
      <button class="tbtn ${mode === 'selling' ? 'tbtn-active' : 'tbtn-secondary'}" onclick="reloadBook('selling')">💰 Giá Bán Cho Khách</button>
      <button class="tbtn ${mode === 'cost' ? 'tbtn-active' : 'tbtn-secondary'}" onclick="reloadBook('cost')">🏭 Giá Vốn Nội Bộ</button>
      ${mode === 'selling' ? `
        <span>Margin (%):</span>
        <input type="number" id="tb-margin" class="tinput" value="${marginPct}" min="0" max="85" step="1">
        <button class="tbtn tbtn-secondary" onclick="reloadBook('selling')">Áp dụng</button>
      ` : ''}
    </div>
    <div class="toolbar-group">
      <button class="tbtn tbtn-primary" onclick="window.print()">🖨️ In / Lưu File PDF (9 Trang)</button>
    </div>
  </div>
  ${page1}
  ${decalPages}
  ${page7}
  ${page8}
  ${page9}
  <script>
    function reloadBook(m) {
      const mg = document.getElementById('tb-margin') ? document.getElementById('tb-margin').value : '${marginPct}';
      window.location.href = '/api/admin/price-lists/${plIdEnc}/print?mode=' + m + '&margin=' + encodeURIComponent(mg);
    }
  </script>
</body>
</html>`;

    res.type('html').send(html);
  } catch (err) {
    res.status(500).send('Lỗi xuất bảng giá mẫu: ' + err.message);
  }
});

// ==========================================================
// BẢNG GIÁ IN OFFSET (12 BẢNG CHUẨN FORMAT INTHÀNH DANH) — JSON + XUẤT PDF
// ==========================================================
function buildOffsetCatalogPayload(priceListId, queryMode, queryMargin) {
  const pricing = require('./pricing');
  const { pl, mode, marginPct } = getEffectiveMarginAndFactor(priceListId, queryMode, queryMargin);
  const hasQueryMargin = queryMargin !== undefined && queryMargin !== '' && !Number.isNaN(Number(queryMargin));
  const { map: marginMap } = getMarginMapForPriceList(pl ? pl.id : 'DEFAULT', marginPct);

  const makeOffPrice = (itemKey) => {
    const m = hasQueryMargin ? marginPct : (marginMap[itemKey] ?? marginPct);
    const div = mode === 'cost' ? 1 : Math.max(0.15, 1 - m / 100);
    return (v) => {
      if (v === null || v === undefined) return null;
      if (mode === 'cost') return Math.round(Number(v));
      return Math.ceil((Number(v) / div) / 1000) * 1000;
    };
  };
  const offPrice = makeOffPrice('OFFSET_FLYER_A4');

  // Lấy đơn giá cán màng 2 mặt / 1.000 tờ A4 từ bảng giá
  let lamCostA4_2S = 240000;
  try {
    const row = db.prepare("SELECT base_cost FROM print_configs WHERE code = 'OFF_LAM_A4_2S_1000'").get();
    if (row && row.base_cost) lamCostA4_2S = Number(row.base_cost);
    if (pl) {
      const ov = db.prepare("SELECT base_cost FROM price_list_items WHERE price_list_id = ? AND config_code = 'OFF_LAM_A4_2S_1000'").get(pl.id);
      if (ov && ov.base_cost) lamCostA4_2S = Number(ov.base_cost);
    }
  } catch (e) { /* fallback 240000 */ }

  const buildMatrix = (tblKey, title, subtitle, variantLabels = {}, extraNote = '') => {
    const tbl = pricing.OFFSET_PRICE_TABLES[tblKey];
    const mKey = `OFFSET_${tblKey}`;
    const itemMargin = hasQueryMargin ? marginPct : (marginMap[mKey] ?? marginPct);
    const tblPriceFn = makeOffPrice(mKey);
    const variantKeys = Object.keys(tbl.variants);
    const qtySet = new Set();
    variantKeys.forEach(vk => tbl.variants[vk].forEach(([q]) => qtySet.add(q)));
    const qtys = [...qtySet].sort((a, b) => a - b);

    const rows = qtys.map(q => {
      const cells = {};
      variantKeys.forEach(vk => {
        const hit = tbl.variants[vk].find(p => p[0] === q);
        cells[vk] = hit ? tblPriceFn(hit[1]) : null;
      });
      return { qty: q, cells };
    });

    return {
      key: tblKey,
      margin_key: mKey,
      margin_pct: itemMargin,
      title,
      subtitle,
      unit: tbl.unit,
      extraNote,
      variants: variantKeys.map(vk => ({ key: vk, label: variantLabels[vk] || vk })),
      rows
    };
  };

  const lamA4_2S_price = offPrice(lamCostA4_2S);
  const lamA4_1S_price = offPrice(lamCostA4_2S / 2);

  const tables = [
    buildMatrix('NAMECARD', '1. Bảng Giá In Namecard (Danh Thiếp)', 'Giấy Couche 300gsm • In Offset 2 mặt • Cán màng mờ 2 mặt • Kích thước 90 × 54 mm (Hộp 100 cái)', { C300: 'Thành tiền (VNĐ)' }, 'Đã bao gồm hộp nhựa mica đựng namecard & cán mờ 2 mặt.'),
    buildMatrix('FLYER_A5', '2. Bảng Giá In Tờ Rơi A5', 'Kích thước 14.8 × 20.5 cm • In Offset 4 màu 2 mặt • Cắt thành phẩm', { C100: 'Couche 100gsm', C150: 'Couche 150gsm', C200: 'Couche 200gsm', C300: 'Couche 300gsm' }, `Cán màng bổ sung (mờ/bóng): +${Math.round(lamA4_2S_price / 2).toLocaleString('vi-VN')}đ / 1.000 tờ A5 (2 mặt).`),
    buildMatrix('FLYER_A4', '3. Bảng Giá In Tờ Rơi A4', 'Kích thước 20.5 × 29.3 cm • In Offset 4 màu 2 mặt • Cắt thành phẩm', { C100: 'Couche 100gsm', C150: 'Couche 150gsm', C200: 'Couche 200gsm', C300: 'Couche 300gsm' }, `Cán màng bổ sung (mờ/bóng): +${lamA4_2S_price.toLocaleString('vi-VN')}đ / 1.000 tờ A4 (2 mặt) • +${lamA4_1S_price.toLocaleString('vi-VN')}đ / 1.000 tờ (1 mặt).`),
    buildMatrix('FOLDER', '4. Bảng Giá In Folder (Bìa Hồ Sơ)', 'Giấy Couche 300gsm • Kích thước 22 × 31 × 7 cm • Cán mờ 1 mặt • Bế dán tay gấp thành phẩm', { C300: 'Thành tiền (VNĐ)' }, 'Tay gấp 7cm có khe cắm Namecard chuẩn văn phòng.'),
    buildMatrix('ENVELOPE_S', '5. Bảng Giá In Bao Thư Nhỏ (12 × 22 cm)', 'Giấy Fort trắng • In Offset 1 mặt • Bế dán thành phẩm (chưa keo nắp)', { F100: 'Fort 100gsm', F120: 'Fort 120gsm' }, `Băng keo nắp bao thư: +${offPrice(120 * 1000).toLocaleString('vi-VN')}đ / 1.000 cái.`),
    buildMatrix('ENVELOPE_M', '6. Bảng Giá In Bao Thư Trung (17 × 23 cm)', 'Giấy Fort trắng • In Offset 1 mặt • Bế dán thành phẩm (chưa keo nắp)', { F100: 'Fort 100gsm', F120: 'Fort 120gsm' }, `Băng keo nắp bao thư: +${offPrice(120 * 1000).toLocaleString('vi-VN')}đ / 1.000 cái.`),
    buildMatrix('ENVELOPE_L', '7. Bảng Giá In Bao Thư Lớn A4 (25 × 34 cm)', 'Giấy Fort trắng • In Offset 1 mặt • Bế dán thành phẩm (chưa keo nắp)', { F100: 'Fort 100gsm', F120: 'Fort 120gsm' }, `Băng keo nắp bao thư A4: +${offPrice(150 * 1000).toLocaleString('vi-VN')}đ / 1.000 cái.`),
    buildMatrix('LETTERHEAD', '8. Bảng Giá In Tiêu Đề Thư A4 (Letterhead)', 'Kích thước 21 × 29.7 cm • Giấy Fort trắng • In Offset 1 mặt sắc nét', { F100: 'Fort 100gsm', F120: 'Fort 120gsm' }, 'Phù hợp in hợp đồng, báo giá, công văn doanh nghiệp.'),
    buildMatrix('CATALOGUE', '9. Bảng Giá In Catalogue A4', 'Bìa Couche 300gsm cán mờ 1 mặt • Ruột Couche 150gsm • Bấm 2 kim giữa thành phẩm', {
      P8: '8 trang', P12: '12 trang', P16: '16 trang', P20: '20 trang', P24: '24 trang', P28: '28 trang',
      P32: '32 trang', P36: '36 trang', P40: '40 trang', P44: '44 trang', P48: '48 trang', P52: '52 trang'
    }, 'Số trang đã tính cả 4 trang bìa (chia hết cho 4).'),
    buildMatrix('VOUCHER', '10. Bảng Giá In Voucher / Phiếu Quà Tặng', 'Giấy Couche 300gsm • In Offset 2 mặt • Cán màng mờ 2 mặt • Cắt thành phẩm', { '5.4x18.2cm': '5.4 × 18.2 cm', '7x16cm': '7 × 16 cm', '9x20cm': '9 × 20 cm' }, 'Hỗ trợ đóng số nhảy / cấn răng cưa theo yêu cầu.'),
    buildMatrix('TAG', '11. Bảng Giá In Tag Treo / Thẻ Bài Sản Phẩm', 'Giấy Couche 300gsm • In 2 mặt • Cán mờ 2 mặt • Đục 1 lỗ chuẩn', { '45x45mm': '45 × 45 mm', '27x90mm': '27 × 90 mm', '54x90mm': '54 × 90 mm' }, 'Kiểu vuông / chữ nhật tiêu chuẩn, nhận bế hình theo khuôn riêng.'),
    buildMatrix('RED_ENVELOPE', '12. Bảng Giá In Bao Lì Xì (8 × 16 cm)', 'Giấy Couche 150gsm • Nắp 2.5 cm • In Offset sắc nét • Bế dán thành phẩm', { NO_LAM: 'Không cán màng', LAM: 'Có cán màng mờ' }, 'Đóng gói sẵn 10 cái / bao bóng kiếng theo yêu cầu.')
  ];

  return {
    price_list: pl ? { id: pl.id, code: pl.code, name: pl.name } : { id: 'DEFAULT', code: 'DEFAULT', name: 'Bảng Giá Mặc Định' },
    mode,
    margin_pct: marginPct,
    lam_a4_2s_price: lamA4_2S_price,
    tables
  };
}

router.get('/price-lists/:id/offset-catalog', requireRole('ADMIN'), (req, res) => {
  try {
    res.json(buildOffsetCatalogPayload(req.params.id, req.query.mode, req.query.margin));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Xuất Bảng Giá In Offset 4 trang chuẩn format inthanhdanh.com/bang-bao-gia-in-an/ (In / Lưu PDF)
router.get('/price-lists/:id/print-offset', requireRole('ADMIN'), (req, res) => {
  try {
    const { getPortalDeliveryConfig } = require('./tiers');
    const S = getCompanySettings();
    const payload = buildOffsetCatalogPayload(req.params.id, req.query.mode, req.query.margin);
    const { mode, margin_pct: marginPct, tables } = payload;
    const pl = payload.price_list;
    const pdCfg = getPortalDeliveryConfig();

    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = n => (n === null || n === undefined) ? '—' : Math.round(n).toLocaleString('vi-VN');

    const companyName = S.company_name || 'CÔNG TY TNHH TM DV IN TIA CHỚP';
    const companySlogan = S.company_slogan || 'Dịch Vụ & Thương Mại In Ấn Chuyên Nghiệp';
    const companyAddr = S.company_address || 'TP. Hồ Chí Minh';
    const companyHotline = S.company_hotline || '0917 667 937';
    const companyEmail = S.company_email || 'in@tiachop.com';
    const year = new Date().getFullYear();
    const plBadge = pl.id !== 'DEFAULT' ? `${pl.name} (${pl.code})` : (mode === 'cost' ? 'GIÁ VỐN NỘI BỘ' : 'BẢNG BÁO GIÁ IN OFFSET');
    const byKey = {};
    tables.forEach(t => { byKey[t.key] = t; });

    const pageHeader = (sectionTitle, sectionSub) => `
      <div class="pg-top">
        <div class="brand-box">
          <div class="brand-logo">⚡</div>
          <div>
            <div class="brand-name">${esc(companyName)}</div>
            <div class="brand-sub">${esc(companySlogan)}</div>
          </div>
        </div>
        <div class="year-badge">
          <div class="yb-title">BẢNG GIÁ OFFSET ${year}</div>
          <div class="yb-pill">${esc(plBadge)}</div>
        </div>
      </div>
      <div class="hero-bar">
        <div class="hero-title">${esc(sectionTitle)}</div>
        <div class="hero-sub">${esc(sectionSub)}</div>
      </div>
    `;

    const pageFooter = (pageNo, totalPages = 4) => `
      <div class="pg-footer">
        <div>
          <div style="font-weight:700; font-size:9.5pt;">${esc(companyName)}</div>
          <div style="font-size:8pt; opacity:0.9; margin-top:1px;">${esc(companyAddr)} • Hotline: ${esc(companyHotline)} • Email: ${esc(companyEmail)}</div>
        </div>
        <div class="pg-num">Trang ${pageNo}/${totalPages}</div>
      </div>
    `;

    // Render 1 bảng chuẩn format In Thành Danh (cột đầu là Số lượng, các cột sau là biến thể giấy/kích thước)
    const renderStandardTable = (t, showUnitPrice = false) => {
      const colHeaders = showUnitPrice
        ? `<th>Số lượng (${esc(t.unit)})</th><th class="tr">Đơn giá / ${esc(t.unit)}</th><th class="tr">${esc(t.variants[0].label)}</th>`
        : `<th>Số lượng (${esc(t.unit)})</th>${t.variants.map(v => `<th class="tr">${esc(v.label)}</th>`).join('')}`;

      const bodyRows = t.rows.map(r => {
        if (showUnitPrice) {
          const val = r.cells[t.variants[0].key];
          const unitVal = val ? Math.round(val / r.qty) : null;
          return `<tr>
            <td class="tc fw">${r.qty.toLocaleString('vi-VN')} ${esc(t.unit)}</td>
            <td class="tr muted">${fmt(unitVal)} đ</td>
            <td class="tr fw hl">${fmt(val)} đ</td>
          </tr>`;
        }
        return `<tr>
          <td class="tc fw">${r.qty.toLocaleString('vi-VN')} ${esc(t.unit)}</td>
          ${t.variants.map(v => `<td class="tr ${r.cells[v.key] ? 'fw' : 'muted'}">${r.cells[v.key] ? fmt(r.cells[v.key]) + ' đ' : '—'}</td>`).join('')}
        </tr>`;
      }).join('');

      return `
        <div class="tbl-block">
          <div class="tbl-head-bar">
            <span class="tbl-title">${esc(t.title)}</span>
          </div>
          <div class="tbl-sub">${esc(t.subtitle)}</div>
          <table>
            <thead><tr>${colHeaders}</tr></thead>
            <tbody>${bodyRows}</tbody>
          </table>
          ${t.extraNote ? `<div class="tbl-note">💡 ${esc(t.extraNote)}</div>` : ''}
        </div>
      `;
    };

    // Render bảng Catalogue xoay trục: Hàng = Số trang (8 -> 52), Cột = Số lượng (300 -> 3.000 cuốn) — đúng format In Thành Danh!
    const renderCatalogueMatrix = (t) => {
      const qtys = t.rows.map(r => r.qty);
      const thead = `<tr><th>Số trang (Cả bìa)</th>${qtys.map(q => `<th class="tr">${q.toLocaleString('vi-VN')} cuốn</th>`).join('')}</tr>`;
      const tbody = t.variants.map(v => {
        const cols = t.rows.map(r => {
          const val = r.cells[v.key];
          return `<td class="tr fw">${val ? fmt(val) + ' đ' : '—'}</td>`;
        }).join('');
        return `<tr><td class="tc fw hl-bg">${esc(v.label)}</td>${cols}</tr>`;
      }).join('');
      return `
        <div class="tbl-block">
          <div class="tbl-head-bar"><span class="tbl-title">${esc(t.title)}</span></div>
          <div class="tbl-sub">${esc(t.subtitle)}</div>
          <table class="cat-tbl">
            <thead>${thead}</thead>
            <tbody>${tbody}</tbody>
          </table>
          ${t.extraNote ? `<div class="tbl-note">💡 ${esc(t.extraNote)}</div>` : ''}
        </div>
      `;
    };

    const page1 = `
      <div class="a4-page">
        <div class="pg-body">
          ${pageHeader('BẢNG BÁO GIÁ IN OFFSET CÔNG NGHIỆP', 'Áp dụng cho Namecard • Tờ Rơi A5 / A4 • Chất lượng in Offset 4 màu sắc nét, giao hàng đúng hẹn')}
          ${renderStandardTable(byKey.NAMECARD, true)}
          ${renderStandardTable(byKey.FLYER_A5, false)}
          ${renderStandardTable(byKey.FLYER_A4, false)}
        </div>
        ${pageFooter(1, 4)}
      </div>
    `;

    const page2 = `
      <div class="a4-page">
        <div class="pg-body">
          ${pageHeader('BẢNG GIÁ ẤN PHẨM VĂN PHÒNG (OFFSET)', 'Folder Bìa Hồ Sơ • Bao Thư Nhỏ / Trung / Lớn A4 • Tiêu Đề Thư (Letterhead)')}
          ${renderStandardTable(byKey.FOLDER, true)}
          <div class="grid-2">
            ${renderStandardTable(byKey.ENVELOPE_S, false)}
            ${renderStandardTable(byKey.ENVELOPE_M, false)}
          </div>
          <div class="grid-2">
            ${renderStandardTable(byKey.ENVELOPE_L, false)}
            ${renderStandardTable(byKey.LETTERHEAD, false)}
          </div>
        </div>
        ${pageFooter(2, 4)}
      </div>
    `;

    const page3 = `
      <div class="a4-page">
        <div class="pg-body">
          ${pageHeader('BẢNG GIÁ IN CATALOGUE A4 (OFFSET)', 'Bìa Couche 300gsm cán mờ 1 mặt • Ruột Couche 150gsm • Thành phẩm bấm 2 kim giữa')}
          ${renderCatalogueMatrix(byKey.CATALOGUE)}
          <div class="info-box">
            <div class="ib-title">📌 THÔNG SỐ KỸ THUẬT CATALOGUE TIÊU CHUẨN</div>
            <div class="ib-grid">
              <div>• <strong>Kích thước thành phẩm:</strong> A4 đứng (20.5 × 29.3 cm) hoặc A4 ngang theo yêu cầu.</div>
              <div>• <strong>Chất liệu bìa:</strong> Couche 300gsm, in 4 màu 2 mặt, cán màng mờ mặt ngoài.</div>
              <div>• <strong>Chất liệu ruột:</strong> Couche 150gsm, in 4 màu 2 mặt sắc nét.</div>
              <div>• <strong>Gia công đóng cuốn:</strong> Bấm 2 kim giữa (dưới 40 trang) hoặc đóng keo gáy (từ 40 trang trở lên).</div>
              <div>• <strong>Lưu ý số lượng:</strong> Số lượng khác hoặc quy cách giấy riêng (C200/C250/Fort), vui lòng liên hệ báo giá tốt nhất.</div>
              <div>• <strong>Thời gian sản xuất:</strong> ${esc(pdCfg.standard_text)} kể từ lúc duyệt file &amp; đặt cọc.</div>
            </div>
          </div>
        </div>
        ${pageFooter(3, 4)}
      </div>
    `;

    const page4 = `
      <div class="a4-page">
        <div class="pg-body">
          ${pageHeader('BẢNG GIÁ VOUCHER • TAG TREO • BAO LÌ XÌ', 'In Offset ghép bài chất lượng cao • Màu sắc chuẩn hệ CMYK • Gia công hoàn thiện')}
          ${renderStandardTable(byKey.VOUCHER, false)}
          ${renderStandardTable(byKey.TAG, false)}
          ${renderStandardTable(byKey.RED_ENVELOPE, false)}
          <div class="info-box" style="margin-top:8px;">
            <div class="ib-title">📋 QUY ĐỊNH CHUNG &amp; THÔNG TIN ĐẶT IN</div>
            <div class="ib-grid">
              <div>• <strong>Thuế VAT:</strong> Đơn giá trên <strong>${(() => { const r = resolveDefaultVatRate().vat_rate; return r > 0 ? `chưa bao gồm ${r}% thuế GTGT (VAT)` : 'áp dụng thuế GTGT (VAT 0%)'; })()}</strong> và phí thiết kế (nếu chưa có file in).</div>
              <div>• <strong>Thời gian giao hàng:</strong> Tiêu chuẩn <strong>${esc(pdCfg.standard_text)}</strong> (có hỗ trợ In Nhanh KTS <strong>${esc(pdCfg.rush_text)}</strong> cho đơn gấp).</div>
              <div>• <strong>Định dạng file in:</strong> Nhận file PDF, AI, Corel (CDR), PSD hệ màu CMYK, đã convert font chữ và chừa tràn lề 2–3mm.</div>
              <div>• <strong>Hỗ trợ đặt hàng nhanh:</strong> Hotline / Zalo <strong>${esc(companyHotline)}</strong> • Email: <strong>${esc(companyEmail)}</strong>.</div>
            </div>
          </div>
        </div>
        ${pageFooter(4, 4)}
      </div>
    `;

    const plIdEnc = encodeURIComponent(req.params.id);
    const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<title>Bảng Giá In Offset ${year} — ${esc(companyName)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', Arial, Helvetica, sans-serif; background: #cbd5e1; color: #0f172a; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .toolbar {
    position: sticky; top: 0; z-index: 999; background: #0f172a; color: #fff;
    padding: 10px 18px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between;
    box-shadow: 0 2px 10px rgba(0,0,0,0.3); font-size: 13px;
  }
  .toolbar-group { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .tbtn { border: none; border-radius: 6px; padding: 7px 14px; font-weight: 700; cursor: pointer; font-size: 12.5px; }
  .tbtn-primary { background: #0284c7; color: #fff; }
  .tbtn-secondary { background: #334155; color: #e2e8f0; }
  .tbtn-active { background: #16a34a; color: #fff; }
  .tinput { background: #1e293b; color: #fff; border: 1px solid #475569; border-radius: 6px; padding: 5px 8px; width: 68px; text-align: center; font-weight: 700; }

  .a4-page {
    width: 210mm; min-height: 296mm; margin: 14px auto; background: #fff;
    box-shadow: 0 4px 20px rgba(0,0,0,0.22); display: flex; flex-direction: column; justify-content: space-between;
    page-break-after: always; break-after: page; overflow: hidden;
  }
  .a4-page:last-of-type { page-break-after: auto; break-after: auto; }
  .pg-body { padding: 8mm 10mm 5mm; flex: 1; }
  .pg-top { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0b4f8a; padding-bottom: 6px; margin-bottom: 8px; }
  .brand-box { display: flex; align-items: center; gap: 8px; }
  .brand-logo { width: 34px; height: 34px; border-radius: 8px; background: linear-gradient(135deg, #0b4f8a, #0284c7); color: #fff; display: flex; align-items: center; justify-content: center; font-size: 18px; font-weight: 900; }
  .brand-name { font-size: 11.5pt; font-weight: 900; color: #0b4f8a; letter-spacing: 0.2px; }
  .brand-sub { font-size: 7.5pt; color: #475569; }
  .year-badge { text-align: right; }
  .yb-title { font-size: 11pt; font-weight: 900; color: #0b4f8a; }
  .yb-pill { display: inline-block; background: #0284c7; color: #fff; font-size: 7.2pt; font-weight: 700; padding: 2px 9px; border-radius: 999px; margin-top: 2px; }

  .hero-bar { background: linear-gradient(90deg, #0b4f8a, #0284c7); color: #fff; border-radius: 8px; padding: 7px 12px; margin-bottom: 9px; }
  .hero-title { font-size: 12.5pt; font-weight: 900; letter-spacing: 0.3px; }
  .hero-sub { font-size: 7.8pt; opacity: 0.92; margin-top: 2px; }

  .tbl-block { margin-bottom: 9px; }
  .tbl-head-bar { display: flex; align-items: center; justify-content: space-between; background: #e0f2fe; border-left: 4px solid #0284c7; padding: 4px 9px; border-radius: 0 5px 5px 0; }
  .tbl-title { font-size: 9.5pt; font-weight: 800; color: #0c4a6e; }
  .tbl-sub { font-size: 7.4pt; color: #475569; margin: 3px 0 4px 2px; }
  .tbl-note { font-size: 7.3pt; color: #0369a1; background: #f0f9ff; padding: 3px 8px; border-radius: 0 0 5px 5px; border: 1px solid #bae6fd; border-top: none; }

  table { width: 100%; border-collapse: collapse; font-size: 8.2pt; }
  th { background: #0b4f8a; color: #fff; font-weight: 700; padding: 4.5px 6px; border: 1px solid #083b68; font-size: 7.9pt; }
  td { padding: 3.8px 6px; border: 1px solid #cbd5e1; color: #0f172a; }
  tbody tr:nth-child(even) { background: #f8fafc; }
  .cat-tbl td, .cat-tbl th { padding: 5.5px 7px; font-size: 8.5pt; }
  .tc { text-align: center; }
  .tr { text-align: right; }
  .fw { font-weight: 700; }
  .hl { color: #0b4f8a; }
  .hl-bg { background: #e0f2fe !important; color: #0c4a6e; }
  .muted { color: #64748b; }

  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }
  .info-box { background: #f0f9ff; border: 1px solid #7dd3fc; border-radius: 8px; padding: 8px 11px; margin-top: 10px; }
  .ib-title { font-size: 8.8pt; font-weight: 800; color: #0b4f8a; margin-bottom: 5px; }
  .ib-grid { font-size: 7.8pt; line-height: 1.55; color: #1e293b; display: grid; grid-template-columns: 1fr; gap: 2px; }

  .pg-footer { background: #0b4f8a; color: #fff; padding: 7px 10mm; display: flex; justify-content: space-between; align-items: center; }
  .pg-num { font-weight: 700; font-size: 9pt; border-left: 1.5px solid rgba(255,255,255,0.5); padding-left: 10px; }

  @media print {
    body { background: #fff; }
    .toolbar { display: none !important; }
    .a4-page { margin: 0; box-shadow: none; width: 100%; min-height: 295mm; }
    @page { size: A4 portrait; margin: 0; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <div class="toolbar-group">
      <strong>🏭 Bảng Giá In Offset ${year} (${esc(pl.name)})</strong>
      <button class="tbtn ${mode === 'selling' ? 'tbtn-active' : 'tbtn-secondary'}" onclick="reloadOffsetBook('selling')">💰 Giá Bán Cho Khách</button>
      <button class="tbtn ${mode === 'cost' ? 'tbtn-active' : 'tbtn-secondary'}" onclick="reloadOffsetBook('cost')">🏭 Giá Vốn Nội Bộ</button>
      ${mode === 'selling' ? `
        <span>Margin (%):</span>
        <input type="number" id="tb-margin" class="tinput" value="${marginPct}" min="0" max="85" step="1">
        <button class="tbtn tbtn-secondary" onclick="reloadOffsetBook('selling')">Áp dụng</button>
      ` : ''}
    </div>
    <div class="toolbar-group">
      <button class="tbtn tbtn-primary" onclick="window.print()">🖨️ In / Lưu File PDF (4 Trang)</button>
    </div>
  </div>
  ${page1}
  ${page2}
  ${page3}
  ${page4}
  <script>
    function reloadOffsetBook(m) {
      const mg = document.getElementById('tb-margin') ? document.getElementById('tb-margin').value : '${marginPct}';
      window.location.href = '/api/admin/price-lists/${plIdEnc}/print-offset?mode=' + m + '&margin=' + encodeURIComponent(mg);
    }
  </script>
</body>
</html>`;

    res.type('html').send(html);
  } catch (err) {
    res.status(500).send('Lỗi xuất bảng giá Offset PDF: ' + err.message);
  }
});

// ==========================================================
// BẢNG GIÁ IN QUẢNG CÁO KHỔ LỚN (4 MỤC — JSON + XUẤT PDF 2 TRANG A4)
// ==========================================================
function buildLargeFormatCatalogPayload(priceListId, queryMode, queryMargin) {
  const pricing = require('./pricing');
  const { pl, mode, marginPct } = getEffectiveMarginAndFactor(priceListId, queryMode, queryMargin);
  const hasQueryMargin = queryMargin !== undefined && queryMargin !== '' && !Number.isNaN(Number(queryMargin));
  const { map: marginMap } = getMarginMapForPriceList(pl ? pl.id : 'DEFAULT', marginPct);
  const effectiveMargin = hasQueryMargin ? marginPct : (marginMap.LARGE_FORMAT ?? marginPct);
  const div = mode === 'cost' ? 1 : Math.max(0.15, 1 - effectiveMargin / 100);

  // Đọc đơn giá vật tư từ bảng giá đang chọn (mặc định + ghi đè theo bảng giá riêng)
  const cfgMap = {};
  db.prepare('SELECT code, base_cost FROM print_configs').all().forEach(r => { cfgMap[r.code] = Number(r.base_cost); });
  if (pl) {
    db.prepare('SELECT config_code, base_cost FROM price_list_items WHERE price_list_id = ?')
      .all(pl.id)
      .forEach(r => { cfgMap[r.config_code] = Number(r.base_cost); });
  }
  const P = (code, fb) => (cfgMap[code] !== undefined && cfgMap[code] !== null ? cfgMap[code] : fb);
  // Giá mua trọn gói từ xưởng quảng cáo không cộng trùng 10% Overhead
  const sellFn = (cost, step = 1000) => {
    if (mode === 'cost') return Math.round(Number(cost) || 0);
    return Math.ceil((Number(cost) / div) / step) * step;
  };

  const lamM2Cost = P('LF_LAMINATE_M2', 10000);
  const mountM2Cost = P('LF_MOUNT_M2', 120000);
  const hiflexFinCost = P('LF_HIFLEX_FIN_M2', 5000);

  // 24 dòng chuẩn bảng giá xưởng in quảng cáo
  const workshop_rows = pricing.LF_WORKSHOP_TABLE.map(r => ({
    stt: r.stt,
    name: r.name,
    group: r.group,
    cost: r.cost,
    price: sellFn(r.cost, 1000),
    note: r.note || '',
    extraNote: r.stt === 1
      ? `Có gia công: đóng khoen, dán biên, dán xỏ cây cộng thêm ${sellFn(hiflexFinCost, 1000).toLocaleString('vi-VN')}đ/m²`
      : ''
  }));

  const finishings = [
    { code: 'LF_HIFLEX_FIN_M2', name: 'Gia công Bạt Hiflex (đóng khoen, dán biên, dán xỏ cây)', unit: 'm²', price: sellFn(hiflexFinCost, 1000), note: 'Áp dụng cho Bạt Hiflex 3.2dzem & Hiflex Đế Xám' },
    { code: 'LF_LAMINATE_M2', name: 'Cán màng bảo vệ (bóng / mờ) cho Decal', unit: 'm²', price: sellFn(lamM2Cost, 1000), note: 'PP đã bao gồm cán màng bóng/mờ trong đơn giá' },
    { code: 'LF_MOUNT_M2', name: 'Bồi Format / Fomex (3mm – 5mm)', unit: 'm²', price: sellFn(mountM2Cost, 1000), note: 'Làm bảng chỉ dẫn, bảng menu, standee mô hình' },
    { code: 'LF_CUT_PER_M', name: 'Cắt bế theo viền / hình dáng', unit: 'm dài', price: sellFn(P('LF_CUT_PER_M', 3000), 500), note: 'Tối thiểu 30.000đ/đơn (giá vốn)' },
    { code: 'LF_STANDEE_FRAME', name: 'Chân Standee (chữ X / cuốn nhôm)', unit: 'bộ', price: sellFn(P('LF_STANDEE_FRAME', 120000), 1000), note: 'Kích thước chuẩn 0.6×1.6m hoặc 0.8×1.8m' },
    { code: 'LF_FRAME_PER_M', name: 'Gia công khung sắt / khung nhôm', unit: 'm dài', price: sellFn(P('LF_FRAME_PER_M', 80000), 1000), note: 'Căng bạt bảng hiệu, backdrop sự kiện' },
    { code: 'LF_LIGHTBOX_M2', name: 'Thi công hộp đèn hoàn thiện', unit: 'm²', price: sellFn(P('LF_LIGHTBOX_M2', 1200000), 5000), note: 'Khung nhôm + đèn LED + mặt Backlit/Hiflex' },
    { code: 'LF_INSTALL_M2', name: 'Vận chuyển & thi công lắp đặt', unit: 'm²', price: sellFn(P('LF_INSTALL_M2', 50000), 1000), note: `Tối thiểu ${sellFn(P('LF_INSTALL_MIN', 300000), 5000).toLocaleString('vi-VN')}đ/lượt` }
  ];

  // Bảng giá tham khảo trọn gói các ấn phẩm Quảng cáo phổ biến (tính động bằng đúng công thức hệ thống)
  const sampleSpecs = [
    { name: 'Băng rôn Bạt Hiflex 3.2dzem (0.8 × 5 m)', desc: 'Dán biên + Đóng khoen (+gia công Hiflex)', unit: 'tấm', input: { material: 'HIFLEX', width: 5000, height: 800, finishing: ['HEM', 'EYELET'] }, qtys: [1, 5, 10] },
    { name: 'Bạt Hiflex Đế Xám Pano (3 × 6 m)', desc: 'Chống xuyên sáng • Dán biên + Đóng khoen', unit: 'tấm', input: { material: 'HIFLEX_GRAY', width: 6000, height: 3000, finishing: ['HEM', 'EYELET'] }, qtys: [1, 2, 5] },
    { name: 'Standee PP Trong Nhà Trọn Bộ (0.6 × 1.6 m)', desc: 'PP cán bóng/mờ + Chân Standee', unit: 'bộ', input: { material: 'PP', width: 600, height: 1600, finishing: ['STANDEE'] }, qtys: [1, 5, 10] },
    { name: 'Standee PP Ngoài Trời Trọn Bộ (0.8 × 1.8 m)', desc: 'PP ngoài trời cán màng + Chân Standee', unit: 'bộ', input: { material: 'PP_OUTDOOR', width: 800, height: 1800, finishing: ['STANDEE'] }, qtys: [1, 5, 10] },
    { name: 'Decal Sữa / Trong Dán Kính (1.2 × 2 m)', desc: 'In Decal + Cán bóng/mờ bảo vệ', unit: 'tấm', input: { material: 'DECAL', width: 1200, height: 2000, finishing: ['LAMINATE'] }, qtys: [1, 3, 5] },
    { name: 'Tranh Canvas Mực Dầu Khung Gỗ (0.4 × 0.6 m)', desc: 'Canvas in mực dầu + Căng khung', unit: 'tấm', input: { material: 'CANVAS', width: 400, height: 600, finishing: ['FRAME'] }, qtys: [1, 3, 5] },
    { name: 'Hộp Đèn Backlit Ngoài Trời (0.6 × 0.9 m)', desc: 'Backlit ngoài trời + Hộp đèn hoàn thiện', unit: 'hộp', input: { material: 'BACKLIT_OUT', width: 600, height: 900, finishing: ['LIGHTBOX'] }, qtys: [1, 2, 5] }
  ];

  const samples = sampleSpecs.map(sp => {
    const prices = sp.qtys.map(q => {
      const calc = pricing.calculatePrice(db, {
        group: 'LARGE_FORMAT',
        price_list_id: pl ? pl.id : 'DEFAULT',
        marginPercent: effectiveMargin,
        quantity: q,
        unit: sp.unit,
        ...sp.input
      });
      const val = mode === 'cost' ? Math.round(calc.totalCost) : Math.round(calc.suggestedSellingPrice);
      return { qty: q, total: val, unit_price: Math.round(val / q) };
    });
    return { name: sp.name, desc: sp.desc, unit: sp.unit, prices };
  });

  return {
    price_list: pl ? { id: pl.id, code: pl.code, name: pl.name } : { id: 'DEFAULT', code: 'DEFAULT', name: 'Bảng Giá Mặc Định' },
    mode,
    margin_pct: effectiveMargin,
    min_m2_per_pcs: P('LF_MIN_M2_PER_PCS', 0.5),
    min_order_price: sellFn(P('LF_MIN_ORDER', 100000), 1000),
    hiflex_fin_m2_price: sellFn(hiflexFinCost, 1000),
    workshop_rows,
    finishings,
    samples
  };
}

router.get('/price-lists/:id/large-format-catalog', requireRole('ADMIN'), (req, res) => {
  try {
    res.json(buildLargeFormatCatalogPayload(req.params.id, req.query.mode, req.query.margin));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Xuất Bảng Giá In Quảng Cáo 2 trang A4 chuẩn mẫu PDF (In / Lưu PDF)
router.get('/price-lists/:id/print-large-format', requireRole('ADMIN'), (req, res) => {
  try {
    const { getPortalDeliveryConfig } = require('./tiers');
    const S = getCompanySettings();
    const payload = buildLargeFormatCatalogPayload(req.params.id, req.query.mode, req.query.margin);
    const { mode, margin_pct: marginPct, workshop_rows, finishings, samples, min_m2_per_pcs, min_order_price, hiflex_fin_m2_price } = payload;
    const pl = payload.price_list;
    const pdCfg = getPortalDeliveryConfig();

    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = n => (n === null || n === undefined) ? '—' : Math.round(n).toLocaleString('vi-VN');

    const companyName = S.company_name || 'CÔNG TY TNHH TM DV IN TIA CHỚP';
    const companySlogan = S.company_slogan || 'Dịch Vụ & Thương Mại In Ấn Chuyên Nghiệp';
    const companyAddr = S.company_address || 'TP. Hồ Chí Minh';
    const companyHotline = S.company_hotline || '0917 667 937';
    const companyEmail = S.company_email || 'in@tiachop.com';
    const year = new Date().getFullYear();
    const plBadge = pl.id !== 'DEFAULT' ? `${pl.name} (${pl.code})` : (mode === 'cost' ? 'GIÁ VỐN NỘI BỘ' : 'BẢNG GIÁ IN QUẢNG CÁO');

    const pageHeader = (sectionTitle, sectionSub) => `
      <div class="pg-top">
        <div class="brand-box">
          <div class="brand-logo">⚡</div>
          <div>
            <div class="brand-name">${esc(companyName)}</div>
            <div class="brand-sub">${esc(companySlogan)}</div>
          </div>
        </div>
        <div class="year-badge">
          <div class="yb-title">BẢNG GIÁ QUẢNG CÁO ${year}</div>
          <div class="yb-pill">${esc(plBadge)}</div>
        </div>
      </div>
      <div class="hero-bar">
        <div class="hero-title">${esc(sectionTitle)}</div>
        <div class="hero-sub">${esc(sectionSub)}</div>
      </div>
    `;

    const pageFooter = (pageNo, totalPages = 2) => `
      <div class="pg-footer">
        <div>
          <div style="font-weight:700; font-size:9.5pt;">${esc(companyName)}</div>
          <div style="font-size:8pt; opacity:0.9; margin-top:1px;">${esc(companyAddr)} • Hotline: ${esc(companyHotline)} • Email: ${esc(companyEmail)}</div>
        </div>
        <div class="pg-num">Trang ${pageNo}/${totalPages}</div>
      </div>
    `;

    const wsRows = workshop_rows.map((r, i) => {
      const bg = [1, 2, 5, 6, 9, 10, 11, 12, 13, 14, 17, 18, 19, 20, 23, 24].includes(r.stt) ? '#fff7ed' : '#eff6ff';
      return `
        <tr style="background:${bg};">
          <td class="tc">${r.stt}</td>
          <td class="fw">${esc(r.name)}</td>
          <td class="tr fw hl">${fmt(r.price)} đ</td>
          <td class="tc">${esc(r.note)}</td>
          ${i === 0 ? `<td rowspan="4" class="tc" style="background:#fff; color:#b91c1c; font-weight:700; font-size:7.6pt; line-height:1.45;">Có gia công: đóng khoen, dán biên, dán xỏ cây cộng thêm ${fmt(hiflex_fin_m2_price)}đ/m²</td>` : (i >= 4 ? `<td style="background:#fff;"></td>` : '')}
        </tr>`;
    }).join('');

    const finRows = finishings.map((f, i) => `
      <tr>
        <td class="tc">${i + 1}</td>
        <td class="fw">${esc(f.name)}</td>
        <td class="tc">${esc(f.unit)}</td>
        <td class="tr fw hl">${fmt(f.price)} đ</td>
        <td class="muted">${esc(f.note)}</td>
      </tr>
    `).join('');

    const sampleRows = samples.map((sp, i) => `
      <tr>
        <td class="tc">${i + 1}</td>
        <td>
          <div class="fw">${esc(sp.name)}</div>
          <div style="font-size:7.4pt; color:#64748b;">${esc(sp.desc)}</div>
        </td>
        ${sp.prices.map(p => `
          <td class="tr">
            <div class="fw hl">${fmt(p.total)} đ</div>
            <div style="font-size:7.1pt; color:#64748b;">SL ${p.qty} ${esc(sp.unit)} (${fmt(p.unit_price)}đ/${esc(sp.unit)})</div>
          </td>
        `).join('')}
      </tr>
    `).join('');

    const page1 = `
      <div class="a4-page">
        <div class="pg-body">
          ${pageHeader('BẢNG GIÁ IN QUẢNG CÁO KHỔ LỚN', 'Bạt Hiflex 3.2dzem / Đế Xám • Decal Sữa / Trong / 3M • PP Trong Nhà / Ngoài Trời • Backlit Film • Canvas • Vải Silk')}
          <div class="tbl-block">
            <div class="tbl-head-bar"><span class="tbl-title">1. Bảng Đơn Giá In Vật Liệu Quảng Cáo (VNĐ / m²)</span></div>
            <div class="tbl-sub">Đơn giá tính theo m² thành phẩm • Diện tích tối thiểu ${min_m2_per_pcs} m²/tấm • Chiết khấu tự động theo bậc diện tích 100m² &amp; 200m²</div>
            <table class="ws-tbl">
              <thead>
                <tr>
                  <th style="width:30px;">STT</th>
                  <th>Vật Liệu In</th>
                  <th class="tr" style="width:92px;">Đơn Giá (/m²)</th>
                  <th style="width:130px;">Phân Loại / Bậc SL</th>
                  <th style="width:140px;">Ghi Chú Gia Công</th>
                </tr>
              </thead>
              <tbody>${wsRows}</tbody>
            </table>
          </div>
        </div>
        ${pageFooter(1, 2)}
      </div>
    `;

    const page2 = `
      <div class="a4-page">
        <div class="pg-body">
          ${pageHeader('GIA CÔNG SAU IN &amp; GIÁ TRỌN GÓI ẤN PHẨM QUẢNG CÁO', 'Gia công hoàn thiện trọn gói tại xưởng — giao hàng nhanh khu vực TP.HCM')}
          <div class="tbl-block">
            <div class="tbl-head-bar"><span class="tbl-title">2. Bảng Giá Gia Công Sau In, Khung &amp; Thi Công Lắp Đặt</span></div>
            <table>
              <thead>
                <tr>
                  <th style="width:30px;">STT</th>
                  <th>Hạng Mục Gia Công / Phụ Kiện</th>
                  <th style="width:62px;">ĐVT</th>
                  <th class="tr" style="width:92px;">Đơn Giá</th>
                  <th>Ghi Chú Kỹ Thuật</th>
                </tr>
              </thead>
              <tbody>${finRows}</tbody>
            </table>
          </div>

          <div class="tbl-block" style="margin-top:10px;">
            <div class="tbl-head-bar"><span class="tbl-title">3. Bảng Giá Trọn Gói Một Số Quy Cách Thường Đặt</span></div>
            <table>
              <thead>
                <tr>
                  <th style="width:30px;">STT</th>
                  <th>Sản Phẩm &amp; Quy Cách Hoàn Thiện</th>
                  <th class="tr" style="width:112px;">Mức SL 1</th>
                  <th class="tr" style="width:112px;">Mức SL 2</th>
                  <th class="tr" style="width:112px;">Mức SL 3</th>
                </tr>
              </thead>
              <tbody>${sampleRows}</tbody>
            </table>
          </div>

          <div class="info-box" style="margin-top:10px;">
            <div class="ib-title">📋 4. QUY ĐỊNH CHUNG &amp; LƯU Ý ĐẶT IN QUẢNG CÁO</div>
            <div class="ib-grid">
              <div>• <strong>Thuế VAT:</strong> Đơn giá trên <strong>${(() => { const r = resolveDefaultVatRate().vat_rate; return r > 0 ? `chưa bao gồm ${r}% thuế GTGT (VAT)` : 'áp dụng thuế GTGT (VAT 0%)'; })()}</strong> và phí thiết kế (nếu chưa có file in).</div>
              <div>• <strong>Giá trị đơn tối thiểu:</strong> Diện tích tính tiền tối thiểu <strong>${min_m2_per_pcs} m² / tấm</strong>, đơn tối thiểu <strong>${fmt(min_order_price)} đ / đơn</strong>.</div>
              <div>• <strong>Thời gian giao hàng:</strong> Đơn in quảng cáo thông thường giao <strong>${esc(pdCfg.rush_text)}</strong> đến 2 ngày làm việc (tùy khối lượng thi công).</div>
              <div>• <strong>Liên hệ báo giá dự án / số lượng lớn:</strong> Hotline / Zalo <strong>${esc(companyHotline)}</strong> • Email: <strong>${esc(companyEmail)}</strong>.</div>
            </div>
          </div>
        </div>
        ${pageFooter(2, 2)}
      </div>
    `;

    const plIdEnc = encodeURIComponent(req.params.id);
    const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<title>Bảng Giá In Quảng Cáo ${year} — ${esc(companyName)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', Arial, Helvetica, sans-serif; background: #cbd5e1; color: #0f172a; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .toolbar {
    position: sticky; top: 0; z-index: 999; background: #0f172a; color: #fff;
    padding: 10px 18px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between;
    box-shadow: 0 2px 10px rgba(0,0,0,0.3); font-size: 13px;
  }
  .toolbar-group { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .tbtn { border: none; border-radius: 6px; padding: 7px 14px; font-weight: 700; cursor: pointer; font-size: 12.5px; }
  .tbtn-primary { background: #0284c7; color: #fff; }
  .tbtn-secondary { background: #334155; color: #e2e8f0; }
  .tbtn-active { background: #16a34a; color: #fff; }
  .tinput { background: #1e293b; color: #fff; border: 1px solid #475569; border-radius: 6px; padding: 5px 8px; width: 68px; text-align: center; font-weight: 700; }

  .a4-page {
    width: 210mm; min-height: 296mm; margin: 14px auto; background: #fff;
    box-shadow: 0 4px 20px rgba(0,0,0,0.22); display: flex; flex-direction: column; justify-content: space-between;
    page-break-after: always; break-after: page; overflow: hidden;
  }
  .a4-page:last-of-type { page-break-after: auto; break-after: auto; }
  .pg-body { padding: 8mm 10mm 5mm; flex: 1; }
  .pg-top { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0b4f8a; padding-bottom: 6px; margin-bottom: 8px; }
  .brand-box { display: flex; align-items: center; gap: 8px; }
  .brand-logo { width: 34px; height: 34px; border-radius: 8px; background: linear-gradient(135deg, #0b4f8a, #0284c7); color: #fff; display: flex; align-items: center; justify-content: center; font-size: 18px; font-weight: 900; }
  .brand-name { font-size: 11.5pt; font-weight: 900; color: #0b4f8a; }
  .brand-sub { font-size: 7.5pt; color: #475569; }
  .year-badge { text-align: right; }
  .yb-title { font-size: 11pt; font-weight: 900; color: #0b4f8a; }
  .yb-pill { display: inline-block; background: #0284c7; color: #fff; font-size: 7.2pt; font-weight: 700; padding: 2px 9px; border-radius: 999px; margin-top: 2px; }

  .hero-bar { background: linear-gradient(90deg, #0b4f8a, #0284c7); color: #fff; border-radius: 8px; padding: 8px 12px; margin-bottom: 10px; }
  .hero-title { font-size: 12.5pt; font-weight: 900; }
  .hero-sub { font-size: 7.8pt; opacity: 0.92; margin-top: 2px; }

  .tbl-block { margin-bottom: 10px; }
  .tbl-head-bar { background: #e0f2fe; border-left: 4px solid #0284c7; padding: 5px 9px; border-radius: 0 5px 5px 0; }
  .tbl-title { font-size: 9.8pt; font-weight: 800; color: #0c4a6e; }
  .tbl-sub { font-size: 7.6pt; color: #475569; margin: 4px 0 5px 2px; }

  table { width: 100%; border-collapse: collapse; font-size: 8.3pt; }
  th { background: #0b4f8a; color: #fff; font-weight: 700; padding: 5.5px 6px; border: 1px solid #083b68; font-size: 8pt; }
  td { padding: 5px 6px; border: 1px solid #cbd5e1; color: #0f172a; vertical-align: middle; }
  tbody tr:nth-child(even) { background: #f8fafc; }
  .tc { text-align: center; }
  .tr { text-align: right; }
  .fw { font-weight: 700; }
  .hl { color: #0b4f8a; }
  .muted { color: #64748b; }

  .info-box { background: #f0f9ff; border: 1px solid #7dd3fc; border-radius: 8px; padding: 10px 12px; }
  .ib-title { font-size: 9pt; font-weight: 800; color: #0b4f8a; margin-bottom: 6px; }
  .ib-grid { font-size: 8pt; line-height: 1.6; color: #1e293b; display: grid; gap: 3px; }

  .pg-footer { background: #0b4f8a; color: #fff; padding: 7px 10mm; display: flex; justify-content: space-between; align-items: center; }
  .pg-num { font-weight: 700; font-size: 9pt; border-left: 1.5px solid rgba(255,255,255,0.5); padding-left: 10px; }

  @media print {
    body { background: #fff; }
    .toolbar { display: none !important; }
    .a4-page { margin: 0; box-shadow: none; width: 100%; min-height: 295mm; }
    @page { size: A4 portrait; margin: 0; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <div class="toolbar-group">
      <strong>🪧 Bảng Giá In Quảng Cáo ${year} (${esc(pl.name)})</strong>
      <button class="tbtn ${mode === 'selling' ? 'tbtn-active' : 'tbtn-secondary'}" onclick="reloadLfBook('selling')">💰 Giá Bán Cho Khách</button>
      <button class="tbtn ${mode === 'cost' ? 'tbtn-active' : 'tbtn-secondary'}" onclick="reloadLfBook('cost')">🏭 Giá Vốn Nội Bộ</button>
      ${mode === 'selling' ? `
        <span>Margin (%):</span>
        <input type="number" id="tb-margin" class="tinput" value="${marginPct}" min="0" max="85" step="1">
        <button class="tbtn tbtn-secondary" onclick="reloadLfBook('selling')">Áp dụng</button>
      ` : ''}
    </div>
    <div class="toolbar-group">
      <button class="tbtn tbtn-primary" onclick="window.print()">🖨️ In / Lưu File PDF (2 Trang)</button>
    </div>
  </div>
  ${page1}
  ${page2}
  <script>
    function reloadLfBook(m) {
      const mg = document.getElementById('tb-margin') ? document.getElementById('tb-margin').value : '${marginPct}';
      window.location.href = '/api/admin/price-lists/${plIdEnc}/print-large-format?mode=' + m + '&margin=' + encodeURIComponent(mg);
    }
  </script>
</body>
</html>`;

    res.type('html').send(html);
  } catch (err) {
    res.status(500).send('Lỗi xuất bảng giá Quảng cáo PDF: ' + err.message);
  }
});

module.exports = {
  router,
  CATEGORY_ORDER,
  CATEGORY_META,
  MARGIN_ITEMS,
  getMarginMapForPriceList,
  getPriceListItemsWithDefaults,
  resolveCustomerPriceList
};

