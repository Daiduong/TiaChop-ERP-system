// server/price-lists.js - Quản lý Đa Bảng Giá, Sắp Xếp Danh Mục, Import/Export Excel & Gán Theo Khách Hàng
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { db } = require('./db');
const { requireRole } = require('./auth');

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
  `);
}
initPriceListTables();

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

module.exports = {
  router,
  CATEGORY_ORDER,
  CATEGORY_META,
  getPriceListItemsWithDefaults,
  resolveCustomerPriceList
};

