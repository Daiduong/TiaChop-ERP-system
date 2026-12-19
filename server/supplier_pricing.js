// server/supplier_pricing.js - Logic ánh xạ & tính giá vốn theo từng xưởng (import Excel/URL + hệ số %)
function normKey(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function detectStandardSizeCode(w, h) {
  const a = Math.min(Number(w) || 0, Number(h) || 0);
  const b = Math.max(Number(w) || 0, Number(h) || 0);
  const near = (x, y, tx, ty, tol = 8) => Math.abs(x - tx) <= tol && Math.abs(y - ty) <= tol;
  if (near(a, b, 297, 420)) return 'a3';
  if (near(a, b, 210, 297)) return 'a4';
  if (near(a, b, 148, 210)) return 'a5';
  if (near(a, b, 105, 148)) return 'a6';
  if (near(a, b, 54, 90, 4)) return 'namecard';
  return '';
}

function matchSupplierImportedPrice(db, supplierId, calc, input = {}) {
  try {
    const rows = db.prepare('SELECT * FROM supplier_price_items WHERE supplier_id = ?').all(supplierId);
    if (!rows.length) return null;
    const grp = String(calc.group || input.group || 'DIGITAL').toUpperCase();
    const qty = Math.max(1, Number(calc.quantity || input.quantity) || 1);
    const paper = String(input.paper || input.material || '').toUpperCase().trim();
    const w = Math.round(Number(input.width) || 0);
    const h = Math.round(Number(input.height) || 0);
    const sizeA = w && h ? `${w}x${h}` : '';
    const sizeB = w && h ? `${h}x${w}` : '';
    const stdSize = grp === 'DOCUMENT_SPIRAL' && input.size
      ? String(input.size).toLowerCase()
      : detectStandardSizeCode(w, h);
    const prodNorm = normKey(calc.productName || input.offsetProduct || input.card || '');
    const wantLam = !!(input.lamination && String(input.lamination).toUpperCase() !== 'NONE');

    const specMatched = [];
    for (const r of rows) {
      const rg = String(r.group_code || 'ALL').toUpperCase();
      if (rg !== 'ALL' && rg !== grp) continue;

      let score = 0;
      const rMat = String(r.paper_or_material || '').toUpperCase().trim();
      const rKey = String(r.item_key || '').toUpperCase().trim();
      const rSize = String(r.size_mm || '').toLowerCase().replace(/\s+/g, '');
      const rName = normKey(r.item_name);
      const rFullNorm = normKey(`${r.item_name || ''} ${r.notes || ''}`);

      if (rMat) {
        if (paper && (paper === rMat || paper.includes(rMat) || rMat.includes(paper))) score += 40;
        else continue;
      }

      if (rSize && rSize !== 'm2') {
        const sizeMatchesMm = sizeA && (rSize.includes(sizeA) || rSize.includes(sizeB));
        const sizeMatchesStd = stdSize && (rSize === stdSize || new RegExp(`\\b${stdSize}\\b`).test(rSize));
        if (sizeMatchesMm || sizeMatchesStd) score += 35;
        else continue;
      }

      const rowExplicitNoLam = /khong can|ko can|chua can/.test(rFullNorm);
      const rowExplicitLam = !rowExplicitNoLam && /can mang|can mo|can bong/.test(rFullNorm);
      if (wantLam && rowExplicitNoLam) continue;
      if (!wantLam && rowExplicitLam) continue;
      if ((wantLam && rowExplicitLam) || (!wantLam && rowExplicitNoLam)) score += 25;

      if (rKey) {
        const offProd = String(input.offsetProduct || input.card || '').toUpperCase();
        if (rKey === paper || (offProd && rKey === offProd) || (stdSize && rKey.endsWith('_' + stdSize.toUpperCase()))) score += 30;
      }
      if (rName && prodNorm && (prodNorm.includes(rName) || rName.includes(prodNorm))) score += 15;
      if (rg === grp) score += 10;

      if (score >= 20) specMatched.push({ row: r, score });
    }

    if (!specMatched.length) return null;

    const exactQty = specMatched
      .filter(({ row: r }) => qty >= (Number(r.min_qty) || 0) && qty <= (Number(r.max_qty) || 999999999))
      .sort((a, b) => b.score - a.score || (Number(a.row.max_qty) - Number(a.row.min_qty)) - (Number(b.row.max_qty) - Number(b.row.min_qty)));
    if (exactQty.length) return { row: exactQty[0].row, qtyMode: 'EXACT' };

    const ceiling = specMatched
      .filter(({ row: r }) => (Number(r.min_qty) || 1) >= qty)
      .sort((a, b) => (Number(a.row.min_qty) - qty) - (Number(b.row.min_qty) - qty) || b.score - a.score);
    if (ceiling.length) return { row: ceiling[0].row, qtyMode: 'CEILING' };

    return null;
  } catch (err) {
    console.warn('[SupplierPricing] matchSupplierImportedPrice error:', err.message);
    return null;
  }
}

function applySupplierPricingFactor(db, calc, supplier, input = {}) {
  if (!calc || !supplier) return calc;
  const out = { ...calc };
  const qty = Math.max(1, Number(out.quantity) || 1);
  const oldCost = Math.max(0, Number(out.totalCost) || 0);
  const oldSell = Math.max(0, Number(out.suggestedSellingPrice) || 0);
  const ratio = oldCost > 0 ? (oldSell / oldCost) : 1.4;

  const matchRes = matchSupplierImportedPrice(db, supplier.id, out, input);
  const matched = matchRes ? matchRes.row : null;
  if (matched && Number(matched.unit_cost) > 0) {
    let newCost = 0;
    const pType = String(matched.price_type || 'UNIT').toUpperCase();
    if (pType === 'LOT') {
      newCost = Math.round(Number(matched.unit_cost));
    } else if (pType === 'M2') {
      const areaM2 = Math.max(0.01, ((Number(input.width) || 1000) * (Number(input.height) || 1000)) / 1000000);
      newCost = Math.round(areaM2 * qty * Number(matched.unit_cost));
    } else {
      newCost = Math.round(qty * Number(matched.unit_cost));
    }
    const marginPct = (out.appliedMarginPct !== undefined && out.appliedMarginPct !== null && Number(out.appliedMarginPct) > 0 && Number(out.appliedMarginPct) < 95)
      ? Number(out.appliedMarginPct) : null;
    const newSell = marginPct !== null
      ? Math.round((newCost / (1 - marginPct / 100)) / 1000) * 1000
      : Math.round((newCost * ratio) / 1000) * 1000;
    const newUnitPrice = Math.round(newSell / qty);
    const newActualMargin = newSell > 0 ? Math.round(((newSell - newCost) / newSell) * 100) : 0;

    out.totalCost = newCost;
    out.unitCost = Math.round(newCost / qty);
    out.directCost = newCost;
    out.overheadCost = 0;
    out.suggestedSellingPrice = newSell;
    out.unitPrice = newUnitPrice;
    out.unitSellingPrice = newUnitPrice;
    out.grossProfit = newSell - newCost;
    out.actualMargin = newActualMargin;
    const tierNote = matchRes.qtyMode === 'CEILING' ? ` • áp mốc ${Number(matched.min_qty).toLocaleString('vi-VN')} ${matched.unit || out.baseUnit}` : '';
    out.lines = [
      {
        group: 'Bảng giá xưởng (Import)',
        name: `${supplier.name}: ${matched.item_name} (${pType === 'LOT' ? 'Trọn lô' : pType === 'M2' ? 'Theo m²' : `${qty} ${matched.unit || out.baseUnit} × ${Math.round(matched.unit_cost).toLocaleString('vi-VN')} đ`}${tierNote})`,
        cost: newCost
      }
    ];
    out.selectedSupplier = {
      id: supplier.id,
      name: supplier.name,
      cost_factor: Number(supplier.cost_factor) || 1.0,
      default_lead_days: Number(supplier.default_lead_days) || 2,
      pricing_group: supplier.pricing_group || 'ALL',
      pricing_source: 'IMPORTED',
      matched_item_name: matched.item_name
    };
    return out;
  }

  const factor = Number(supplier.cost_factor);
  const safeFactor = (!Number.isNaN(factor) && factor > 0.2 && factor <= 5) ? factor : 1.0;
  if (Math.abs(safeFactor - 1.0) > 0.0001) {
    const newCost = Math.round(oldCost * safeFactor);
    const newSell = Math.round((newCost * ratio) / 1000) * 1000;
    const newUnitPrice = Math.round(newSell / qty);
    const newActualMargin = newSell > 0 ? Math.round(((newSell - newCost) / newSell) * 100) : 0;
    out.totalCost = newCost;
    out.unitCost = Math.round(newCost / qty);
    if (out.directCost !== undefined) out.directCost = Math.round((Number(out.directCost) || 0) * safeFactor);
    out.suggestedSellingPrice = newSell;
    out.unitPrice = newUnitPrice;
    out.unitSellingPrice = newUnitPrice;
    out.grossProfit = newSell - newCost;
    out.actualMargin = newActualMargin;
    if (Array.isArray(out.lines)) {
      const pctDiff = Math.round((safeFactor - 1) * 1000) / 10;
      out.lines = [
        ...out.lines,
        {
          group: 'Xưởng gia công',
          name: `Hệ số giá vốn xưởng ${supplier.name} (${pctDiff >= 0 ? '+' : ''}${pctDiff}%)`,
          cost: newCost - oldCost
        }
      ];
    }
  }
  out.selectedSupplier = {
    id: supplier.id,
    name: supplier.name,
    cost_factor: safeFactor,
    default_lead_days: Number(supplier.default_lead_days) || 2,
    pricing_group: supplier.pricing_group || 'ALL',
    pricing_source: 'FACTOR'
  };
  return out;
}

module.exports = {
  normKey,
  detectStandardSizeCode,
  matchSupplierImportedPrice,
  applySupplierPricingFactor
};
