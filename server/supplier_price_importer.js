// server/supplier_price_importer.js - Bộ Import Bảng Giá Xưởng Thông Minh (Excel/CSV linh hoạt + Đọc từ Link Web / Google Sheets / Drive + AI Gemini)
const ExcelJS = require('exceljs');
const { GoogleGenAI } = require('@google/genai');
const { db } = require('./db');
const { decryptSecret } = require('./crypto_vault');

function parseNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  let s = String(v || '').trim();
  if (!s) return 0;
  // Xử lý định dạng VN: 120.000 hoặc 120,000 hoặc 520k / 1.2tr
  const lower = s.toLowerCase();
  let mult = 1;
  if (/\d\s*k\b/.test(lower)) mult = 1000;
  else if (/\d\s*(tr|triệu)\b/.test(lower)) mult = 1000000;
  // Nếu có dạng 120.000 (dấu chấm ngăn cách hàng nghìn)
  if (/^\d{1,3}(\.\d{3})+$/.test(s.replace(/[^\d.]/g, ''))) {
    s = s.replace(/\./g, '');
  } else if (/^\d{1,3}(,\d{3})+$/.test(s.replace(/[^\d,]/g, ''))) {
    s = s.replace(/,/g, '');
  }
  const m = s.match(/[\d]+(?:[.,]\d+)?/);
  if (!m) return 0;
  const n = parseFloat(m[0].replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * mult) : 0;
}

function normStr(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .trim();
}

function inferGroupCode(text, rawGroup) {
  const g = String(rawGroup || '').trim().toUpperCase();
  if (['ALL', 'DIGITAL', 'OFFSET', 'LARGE_FORMAT', 'DOCUMENT_SPIRAL'].includes(g)) return g;
  const s = normStr(`${rawGroup || ''} ${text || ''}`);
  if (/hiflex|bat|pp|standee|backlit|canvas|silk|kho lon|m2|format|formex/.test(s)) return 'LARGE_FORMAT';
  if (/lo xo|dong cuon|tai lieu/.test(s)) return 'DOCUMENT_SPIRAL';
  if (/offset|folder|bao thu|li xi|catalogue|catalog/.test(s)) return 'OFFSET';
  if (/kts|nhanh|decal|tem|sticker|namecard|to roi/.test(s)) return 'DIGITAL';
  return 'ALL';
}

function inferMaterial(text, rawMat) {
  const m = String(rawMat || '').trim().toUpperCase();
  if (m && m.length <= 24) return m;
  const s = normStr(`${rawMat || ''} ${text || ''}`);
  if (/decal sua|decal nhua/.test(s)) return 'DECAL_SUA';
  if (/decal trong/.test(s)) return 'DECAL_TRONG';
  if (/xi bac/.test(s)) return 'DECAL_XIBAC';
  if (/7 mau|hologram/.test(s)) return 'DECAL_7MAU';
  if (/decal vo|bao hanh/.test(s)) return 'DECAL_VO';
  if (/decal|sticker|tem/.test(s)) return 'DECAL_GIAY';
  if (/hiflex.*xam/.test(s)) return 'HIFLEX_GRAY';
  if (/hiflex|bat/.test(s)) return 'HIFLEX';
  if (/pp.*ngoai troi/.test(s)) return 'PP_OUTDOOR';
  if (/\bpp\b|standee/.test(s)) return 'PP';
  if (/backlit/.test(s)) return 'BACKLIT';
  if (/canvas/.test(s)) return 'CANVAS';
  const cm = s.match(/\b(c\s*100|c\s*115|c\s*150|c\s*200|c\s*250|c\s*300|f\s*80|f\s*100|f\s*120|i\s*300|b\s*300)\b/);
  if (cm) return cm[1].replace(/\s+/g, '').toUpperCase();
  return '';
}

function inferPriceType(rawType, unit, name, notes) {
  const t = String(rawType || '').trim().toUpperCase();
  if (['UNIT', 'LOT', 'M2'].includes(t)) return t;
  const u = normStr(unit);
  if (u === 'm2' || u === 'm²' || /\/m2|theo m2/.test(normStr(`${name} ${notes}`))) return 'M2';
  if (/lo\b|tron goi|tron lo|goi\b/.test(normStr(`${t} ${unit} ${name} ${notes}`))) return 'LOT';
  return 'UNIT';
}

// Chống SSRF & tự chuyển đổi link Google Sheets / Google Drive thành link tải trực tiếp
function normalizeUrlForFetch(rawUrl) {
  const s = String(rawUrl || '').trim();
  let parsed;
  try {
    parsed = new URL(s);
  } catch (_) {
    throw new Error('Link URL không hợp lệ. Vui lòng nhập link bắt đầu bằng https:// hoặc http://');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Chỉ hỗ trợ link HTTP/HTTPS');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new Error('Không được phép truy cập địa chỉ nội bộ (SSRF protection)');
  }

  // Google Sheets -> export CSV trực tiếp
  const gsMatch = s.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (gsMatch) {
    const gidMatch = s.match(/[?&#]gid=(\d+)/);
    const gidParam = gidMatch ? `&gid=${gidMatch[1]}` : '';
    return {
      fetchUrl: `https://docs.google.com/spreadsheets/d/${gsMatch[1]}/export?format=csv${gidParam}`,
      kind: 'GOOGLE_SHEET'
    };
  }

  // Google Drive file -> direct download
  const gdMatch = s.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/) || s.match(/drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/);
  if (gdMatch) {
    return {
      fetchUrl: `https://drive.google.com/uc?export=download&id=${gdMatch[1]}`,
      kind: 'GOOGLE_DRIVE'
    };
  }

  return { fetchUrl: s, kind: 'WEB_OR_FILE' };
}

function parseCsvTo2D(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const sep = (lines[0].split(';').length > lines[0].split(',').length) ? ';' : ',';
  return lines.map(line => {
    const out = [];
    let cur = '', inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = !inQ;
      } else if (ch === sep && !inQ) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  });
}

async function parseExcelTo2D(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const allRows = [];
  const sheets = wb.worksheets.slice(0, 5);
  for (const ws of sheets) {
    const sheetRows = [];
    ws.eachRow((row) => {
      const vals = [];
      const maxCol = Math.min(20, row.cellCount || 15);
      for (let c = 1; c <= maxCol; c++) {
        const val = row.getCell(c).value;
        if (val && typeof val === 'object') vals.push(String(val.result ?? val.text ?? '').trim());
        else vals.push(String(val ?? '').trim());
      }
      if (vals.some(Boolean)) sheetRows.push(vals);
    });
    if (sheetRows.length) allRows.push({ sheetName: ws.name, rows: sheetRows });
  }
  return allRows;
}

// Tự nhận diện cột theo tên tiêu đề linh hoạt (không phụ thuộc thứ tự cột cố định)
function parseStructured2D(rows2D) {
  if (!Array.isArray(rows2D) || rows2D.length < 2) return [];

  let headerIdx = -1;
  let colMap = {};

  for (let i = 0; i < Math.min(10, rows2D.length); i++) {
    const row = rows2D[i].map(normStr);
    const map = {};
    row.forEach((h, idx) => {
      if (!h) return;
      if (map.group === undefined && /^nhom|cong nghe|group/.test(h)) map.group = idx;
      else if (map.key === undefined && /^ma\b|ma sp|code|key/.test(h)) map.key = idx;
      else if (map.name === undefined && /ten|san pham|hang muc|an pham|noi dung|dich vu|loai|product|item/.test(h)) map.name = idx;
      else if (map.size === undefined && /kich thuoc|kho\b|size/.test(h)) map.size = idx;
      else if (map.mat === undefined && /giay|vat lieu|chat lieu|material|paper/.test(h)) map.mat = idx;
      else if (map.minQty === undefined && /sl tu|so luong tu|min_qty|tu sl|so luong|sl\b/.test(h)) map.minQty = idx;
      else if (map.maxQty === undefined && /sl den|so luong den|max_qty|den sl/.test(h)) map.maxQty = idx;
      else if (map.unit === undefined && /dvt|don vi/.test(h)) map.unit = idx;
      else if (map.cost === undefined && /gia von|don gia|gia\b|thanh tien|cost|price/.test(h)) map.cost = idx;
      else if (map.priceType === undefined && /kieu tinh|price_type|cach tinh/.test(h)) map.priceType = idx;
      else if (map.notes === undefined && /ghi chu|note|mo ta/.test(h)) map.notes = idx;
    });
    if (map.cost !== undefined && (map.name !== undefined || map.mat !== undefined)) {
      headerIdx = i;
      colMap = map;
      break;
    }
  }

  if (headerIdx < 0) return [];
  const items = [];
  for (let i = headerIdx + 1; i < rows2D.length; i++) {
    const r = rows2D[i];
    const name = String((colMap.name !== undefined ? r[colMap.name] : '') || (colMap.mat !== undefined ? r[colMap.mat] : '') || '').trim();
    const cost = parseNum(colMap.cost !== undefined ? r[colMap.cost] : 0);
    if (!name || cost <= 0) continue;

    // Nếu cột SL ghi dạng "100-500" hoặc "100 - 500"
    let minQty = 1, maxQty = 999999999;
    const rawMin = colMap.minQty !== undefined ? String(r[colMap.minQty] || '') : '';
    const rawMax = colMap.maxQty !== undefined ? String(r[colMap.maxQty] || '') : '';
    const rangeM = rawMin.match(/(\d[\d.,]*)\s*[-–~]\s*(\d[\d.,]*)/);
    if (rangeM) {
      minQty = Math.max(1, parseNum(rangeM[1]));
      maxQty = Math.max(minQty, parseNum(rangeM[2]));
    } else {
      minQty = Math.max(1, parseNum(rawMin) || 1);
      maxQty = parseNum(rawMax) || (rawMin && !rawMax && parseNum(rawMin) >= 50 ? parseNum(rawMin) : 999999999);
    }

    const rawGroup = colMap.group !== undefined ? r[colMap.group] : '';
    const rawMat = colMap.mat !== undefined ? r[colMap.mat] : '';
    const rawUnit = colMap.unit !== undefined ? r[colMap.unit] : '';
    const rawType = colMap.priceType !== undefined ? r[colMap.priceType] : '';
    const notes = colMap.notes !== undefined ? String(r[colMap.notes] || '').trim() : '';
    const sizeMm = colMap.size !== undefined ? String(r[colMap.size] || '').trim() : '';
    const itemKey = colMap.key !== undefined ? String(r[colMap.key] || '').trim().toUpperCase() : '';
    const unit = String(rawUnit || '').trim() || (normStr(sizeMm) === 'm2' ? 'm2' : 'tờ');

    items.push({
      group_code: inferGroupCode(`${name} ${rawMat} ${notes}`, rawGroup),
      item_key: itemKey,
      item_name: name,
      size_mm: sizeMm,
      paper_or_material: inferMaterial(`${name} ${notes}`, rawMat),
      min_qty: minQty,
      max_qty: maxQty,
      unit,
      unit_cost: cost,
      price_type: inferPriceType(rawType, unit, name, notes),
      notes
    });
  }
  return items;
}

function stripHtmlToReadableText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<\/(p|div|li|h[1-6]|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function extractSimpleHtmlTables(html) {
  const items = [];
  const tableMatches = String(html || '').match(/<table[\s\S]*?<\/table>/gi) || [];
  for (const tbl of tableMatches) {
    const trMatches = tbl.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    const rows2D = trMatches.map(tr => {
      const cells = tr.match(/<(td|th)[^>]*>[\s\S]*?<\/(td|th)>/gi) || [];
      return cells.map(c => c.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim());
    }).filter(r => r.some(Boolean));
    const parsed = parseStructured2D(rows2D);
    if (parsed.length) items.push(...parsed);
  }
  return items;
}

function getGeminiConfig() {
  try {
    const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('gemini_api_key', 'gemini_model')").all();
    const cfg = { apiKey: '', model: 'gemini-2.5-flash' };
    rows.forEach(r => {
      if (r.key === 'gemini_api_key') cfg.apiKey = decryptSecret(r.value);
      if (r.key === 'gemini_model' && r.value) cfg.model = r.value;
    });
    return cfg;
  } catch (_) {
    return { apiKey: '', model: 'gemini-2.5-flash' };
  }
}

async function extractItemsWithAI(rawText, supplierName = '', sourceLabel = '') {
  const cfg = getGeminiConfig();
  if (!cfg.apiKey) {
    throw new Error('Chưa cấu hình Gemini API Key trong Admin → Trợ Lý AI nên chưa thể dùng AI đọc bảng giá tự do.');
  }
  const ai = new GoogleGenAI({ apiKey: cfg.apiKey });
  const snippet = String(rawText || '').slice(0, 32000);
  const prompt = `Bạn là chuyên gia bóc tách bảng giá xưởng in ấn tại Việt Nam.
Hãy đọc nội dung bảng giá từ nguồn "${sourceLabel}" của xưởng "${supplierName}" dưới đây và trích xuất thành danh sách JSON chuẩn.

QUY TẮC BẮT BUỘC:
- Trả về DUY NHẤT một JSON array hợp lệ (không bọc markdown, không giải thích).
- Mỗi phần tử có cấu trúc:
  {
    "group_code": "DIGITAL" | "OFFSET" | "LARGE_FORMAT" | "DOCUMENT_SPIRAL" | "ALL",
    "item_key": "mã ngắn nếu nhận diện được như FLYER_A5, FLYER_A4, NAMECARD, FOLDER, CATALOGUE, HIFLEX, PP, DECAL_SUA, DOC_A4 hoặc rỗng",
    "item_name": "Tên sản phẩm / hạng mục rõ ràng bằng tiếng Việt",
    "size_mm": "VD: 148x210, 90x54, 50x50, A4, m2 hoặc rỗng",
    "paper_or_material": "VD: C150, C300, F80, DECAL_GIAY, DECAL_SUA, HIFLEX, PP, BACKLIT, CANVAS hoặc rỗng",
    "min_qty": số nguyên >= 1,
    "max_qty": số nguyên >= min_qty (nếu không giới hạn trên dùng 999999999),
    "unit": "tờ" | "hộp" | "con" | "cái" | "cuốn" | "m2" | "tấm",
    "unit_cost": số tiền VNĐ (số nguyên > 0, VD: 520000),
    "price_type": "UNIT" (đơn giá x SL) | "LOT" (giá trọn gói cả lô cho bậc SL đó) | "M2" (đơn giá theo m2),
    "notes": "ghi chú ngắn (cán màng, số mặt, bế demi...)"
  }
- Nếu bảng giá dạng ma trận (nhiều cột số lượng 100 / 500 / 1000 / 2000), tách mỗi bậc số lượng thành 1 dòng riêng với min_qty/max_qty và price_type = "LOT" (nếu là tổng tiền lô) hoặc "UNIT" (nếu là đơn giá/cái).
- Bỏ qua các dòng tiêu đề, dòng ghi chú không có giá. Tối đa 120 dòng quan trọng nhất.

NỘI DUNG BẢNG GIÁ:
${snippet}`;

  const primaryModel = cfg.model || 'gemini-2.5-flash';
  const fallbackModels = [...new Set([primaryModel, 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'])];
  let resp = null;
  let lastErr = null;

  for (const model of fallbackModels) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        resp = await ai.models.generateContent({ model, contents: prompt });
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || err || '');
        const isTransient = /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|temporarily/i.test(msg);
        if (isTransient && attempt === 0) {
          await new Promise(r => setTimeout(r, 1200));
          continue;
        }
        if (isTransient) break; // chuyển sang model dự phòng kế tiếp
        throw err;
      }
    }
    if (resp) break;
  }
  if (!resp) {
    const rawMsg = String(lastErr?.message || '');
    if (/503|UNAVAILABLE|high demand|overloaded/i.test(rawMsg)) {
      throw new Error('Máy chủ AI Gemini đang tạm quá tải (503). Hệ thống đã tự thử chuyển model dự phòng nhưng chưa phản hồi — vui lòng bấm thử lại sau 5–10 giây nhé!');
    }
    throw lastErr || new Error('Không gọi được AI Gemini');
  }
  let txt = (resp.text || '').trim();
  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) txt = fenced[1].trim();
  const start = txt.indexOf('[');
  const end = txt.lastIndexOf(']');
  if (start < 0 || end <= start) {
    throw new Error('AI không tìm thấy dòng bảng giá hợp lệ nào trong nội dung này.');
  }
  const arr = JSON.parse(txt.slice(start, end + 1));
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(x => x && String(x.item_name || '').trim() && parseNum(x.unit_cost) > 0)
    .map(x => ({
      group_code: inferGroupCode(`${x.item_name} ${x.paper_or_material}`, x.group_code),
      item_key: String(x.item_key || '').trim().toUpperCase(),
      item_name: String(x.item_name).trim(),
      size_mm: String(x.size_mm || '').trim(),
      paper_or_material: inferMaterial(`${x.item_name} ${x.notes}`, x.paper_or_material),
      min_qty: Math.max(1, parseNum(x.min_qty) || 1),
      max_qty: Math.max(1, parseNum(x.max_qty) || 999999999),
      unit: String(x.unit || 'tờ').trim() || 'tờ',
      unit_cost: parseNum(x.unit_cost),
      price_type: inferPriceType(x.price_type, x.unit, x.item_name, x.notes),
      notes: String(x.notes || '').trim()
    }));
}

async function smartParsePriceSource({ file_base64, filename = '', url = '', use_ai = false, supplierName = '' }) {
  const warnings = [];
  let items = [];
  let method = 'STRUCTURED';
  let sourceType = 'FILE';
  let rawTextForAI = '';

  if (url && String(url).trim()) {
    sourceType = 'URL';
    const { fetchUrl, kind } = normalizeUrlForFetch(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let res;
    try {
      res = await fetch(fetchUrl, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TiaChopERP/1.0)' }
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      throw new Error(`Không tải được link (HTTP ${res.status}). Nếu là Google Sheets/Drive, hãy bật quyền "Bất kỳ ai có đường liên kết đều xem được".`);
    }
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    const arrBuf = await res.arrayBuffer();
    const buf = Buffer.from(arrBuf);

    const looksXlsx = contentType.includes('spreadsheetml') || /\.xlsx(\?|$)/i.test(fetchUrl) || (buf[0] === 0x50 && buf[1] === 0x4b);
    const looksCsv = kind === 'GOOGLE_SHEET' || contentType.includes('text/csv') || /\.csv(\?|$)/i.test(fetchUrl);

    if (looksXlsx) {
      const sheets = await parseExcelTo2D(buf);
      for (const sh of sheets) {
        const p = parseStructured2D(sh.rows);
        if (p.length) items.push(...p);
      }
      rawTextForAI = sheets.map(sh => `=== Sheet: ${sh.sheetName} ===\n` + sh.rows.map(r => r.join(' | ')).join('\n')).join('\n\n');
    } else if (looksCsv) {
      const text = buf.toString('utf8');
      if (text.trim().startsWith('<!DOCTYPE') || text.trim().startsWith('<html')) {
        throw new Error('Link Google Sheets/Drive đang ở chế độ riêng tư. Hãy mở Chia sẻ → "Bất kỳ ai có đường liên kết" (Người xem) rồi thử lại.');
      }
      const rows2D = parseCsvTo2D(text);
      items = parseStructured2D(rows2D);
      rawTextForAI = rows2D.map(r => r.join(' | ')).join('\n');
    } else {
      // Trang web HTML bảng giá xưởng
      const html = buf.toString('utf8');
      items = extractSimpleHtmlTables(html);
      rawTextForAI = stripHtmlToReadableText(html);
    }

    if ((use_ai || items.length === 0) && rawTextForAI.trim()) {
      try {
        const aiItems = await extractItemsWithAI(rawTextForAI, supplierName, url);
        if (aiItems.length > 0) {
          items = aiItems;
          method = 'AI_SMART';
        }
      } catch (aiErr) {
        if (!items.length) throw aiErr;
        warnings.push(aiErr.message);
      }
    }
  } else if (file_base64) {
    sourceType = 'FILE';
    const b64 = String(file_base64).includes(',') ? String(file_base64).split(',').pop() : String(file_base64);
    const buf = Buffer.from(b64, 'base64');
    const isCsv = String(filename).toLowerCase().endsWith('.csv');

    if (isCsv) {
      const rows2D = parseCsvTo2D(buf.toString('utf8'));
      items = parseStructured2D(rows2D);
      rawTextForAI = rows2D.map(r => r.join(' | ')).join('\n');
    } else {
      const sheets = await parseExcelTo2D(buf);
      for (const sh of sheets) {
        const p = parseStructured2D(sh.rows);
        if (p.length) items.push(...p);
      }
      rawTextForAI = sheets.map(sh => `=== Sheet: ${sh.sheetName} ===\n` + sh.rows.map(r => r.join(' | ')).join('\n')).join('\n\n');
    }

    if ((use_ai || items.length === 0) && rawTextForAI.trim()) {
      try {
        const aiItems = await extractItemsWithAI(rawTextForAI, supplierName, filename || 'Excel');
        if (aiItems.length > 0) {
          items = aiItems;
          method = 'AI_SMART';
        }
      } catch (aiErr) {
        if (!items.length) throw aiErr;
        warnings.push(aiErr.message);
      }
    }
  } else {
    throw new Error('Vui lòng chọn file Excel/CSV hoặc dán Link bảng giá (Web / Google Sheets / Google Drive).');
  }

  return { items, source_type: sourceType, method, warnings };
}

module.exports = {
  normalizeUrlForFetch,
  parseStructured2D,
  parseCsvTo2D,
  smartParsePriceSource
};
