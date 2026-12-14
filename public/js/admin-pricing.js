// public/js/admin-pricing.js - Quản trị Đa Bảng Giá, Biên Lợi Nhuận, Bảng Giá KTS/Offset/Khổ Lớn & Kiểm Tra Giá
Object.assign(Admin, {
  // ================= BẢNG GIÁ (ĐA BẢNG GIÁ • SẮP XẾP • IMPORT/EXPORT EXCEL) =================
  priceLists: [],
  defaultPriceListInfo: null,
  activePriceListId: 'DEFAULT',
  priceCatFilter: 'ALL',

  async loadPrices() {
    try {
      const plRes = await this.api('/price-lists');
      this.defaultPriceListInfo = plRes.default_list;
      this.priceLists = plRes.price_lists || [];
      this.renderPriceListSelector();
    } catch (e) {
      console.error('loadPriceLists error:', e);
    }
    await this.loadActivePriceListItems();
    if (this.activePriceView === 'kts') await this.loadKtsCatalogView();
  },

  renderPriceListSelector() {
    const sel = document.getElementById('admin-pl-select');
    if (!sel) return;
    const def = this.defaultPriceListInfo || { total_items: 0, customers_count: 0 };
    const opts = [
      `<option value="DEFAULT">⭐ Bảng Giá Mặc Định (Hệ Thống) — ${def.customers_count || 0} KH</option>`,
      ...this.priceLists.map(pl =>
        `<option value="${this.esc(pl.id)}">💲 ${this.esc(pl.name)} (${this.esc(pl.code)}) — ${pl.override_count || 0} giá riêng • ${pl.customers_count || 0} KH</option>`
      )
    ];
    sel.innerHTML = opts.join('');
    if (this.activePriceListId !== 'DEFAULT' && !this.priceLists.some(p => p.id === this.activePriceListId)) {
      this.activePriceListId = 'DEFAULT';
    }
    sel.value = this.activePriceListId;

    const isDefault = this.activePriceListId === 'DEFAULT';
    const pl = this.priceLists.find(p => p.id === this.activePriceListId);
    const metaEl = document.getElementById('admin-pl-meta');
    if (metaEl) {
      if (isDefault) {
        metaEl.textContent = `Áp dụng cho ${def.customers_count || 0} khách hàng chưa gán bảng giá riêng`;
      } else if (pl) {
        const marginTxt = (pl.default_margin_pct !== null && pl.default_margin_pct !== undefined) ? ` • Margin: ${pl.default_margin_pct}%` : '';
        metaEl.textContent = `${pl.description ? pl.description + ' • ' : ''}${pl.override_count || 0} mục giá riêng • ${pl.customers_count || 0} KH${marginTxt}`;
      }
    }
    const btnEdit = document.getElementById('btn-pl-edit-meta');
    const btnDel = document.getElementById('btn-pl-delete');
    const btnPrev = document.getElementById('btn-pl-preview-impact');
    const ovWrap = document.getElementById('admin-pl-only-ov-wrap');
    if (btnEdit) btnEdit.style.display = isDefault ? 'none' : '';
    if (btnDel) btnDel.style.display = isDefault ? 'none' : '';
    if (btnPrev) btnPrev.style.display = isDefault ? '' : 'none';
    if (ovWrap) ovWrap.style.display = isDefault ? 'none' : 'flex';
  },

  async selectPriceList(id) {
    this.activePriceListId = id || 'DEFAULT';
    this.renderPriceListSelector();
    await this.loadActivePriceListItems();
    if (this.activePriceView === 'kts') await this.loadKtsCatalogView();
    if (this.activePriceView === 'offset') await this.loadOffsetCatalogView();
    if (this.activePriceView === 'lf') await this.loadLargeFormatCatalogView();
    if (this.activePriceView === 'margins') await this.loadItemMarginsView();
  },

  activePriceView: 'kts',

  switchPriceView(view) {
    this.activePriceView = ['kts', 'offset', 'lf', 'margins', 'items'].includes(view) ? view : 'kts';
    document.getElementById('btn-pv-kts')?.classList.toggle('active', this.activePriceView === 'kts');
    document.getElementById('btn-pv-offset')?.classList.toggle('active', this.activePriceView === 'offset');
    document.getElementById('btn-pv-lf')?.classList.toggle('active', this.activePriceView === 'lf');
    document.getElementById('btn-pv-margins')?.classList.toggle('active', this.activePriceView === 'margins');
    document.getElementById('btn-pv-items')?.classList.toggle('active', this.activePriceView === 'items');
    const ktsEl = document.getElementById('admin-prices-kts-view');
    const offEl = document.getElementById('admin-prices-offset-view');
    const lfEl = document.getElementById('admin-prices-lf-view');
    const mrgEl = document.getElementById('admin-prices-margins-view');
    const itemsEl = document.getElementById('admin-prices-items-view');
    const modeBar = document.getElementById('admin-kts-mode-bar');
    if (ktsEl) ktsEl.style.display = this.activePriceView === 'kts' ? '' : 'none';
    if (offEl) offEl.style.display = this.activePriceView === 'offset' ? '' : 'none';
    if (lfEl) lfEl.style.display = this.activePriceView === 'lf' ? '' : 'none';
    if (mrgEl) mrgEl.style.display = this.activePriceView === 'margins' ? '' : 'none';
    if (itemsEl) itemsEl.style.display = this.activePriceView === 'items' ? '' : 'none';
    if (modeBar) modeBar.style.display = ['kts', 'offset', 'lf'].includes(this.activePriceView) ? 'flex' : 'none';
    if (this.activePriceView === 'kts') this.loadKtsCatalogView();
    if (this.activePriceView === 'offset') this.loadOffsetCatalogView();
    if (this.activePriceView === 'lf') this.loadLargeFormatCatalogView();
    if (this.activePriceView === 'margins') this.loadItemMarginsView();
  },

  async loadItemMarginsView() {
    const el = document.getElementById('admin-margins-container');
    if (!el) return;
    try {
      const plId = encodeURIComponent(this.activePriceListId || 'DEFAULT');
      const data = await this.api(`/price-lists/${plId}/margins`);
      const groups = [
        { code: 'OFFSET', title: '🏭 Nhóm In Offset (12 Bảng Giá + Tùy Chỉnh)' },
        { code: 'DIGITAL', title: '🖨️ Nhóm In Nhanh KTS (Giấy, Decal, Sách Fort, Avitech)' },
        { code: 'OTHER', title: '📚 Tài Liệu Lò Xo & 🪧 In Quảng Cáo Khổ Lớn' }
      ];
      el.innerHTML = groups.map(g => {
        const rows = (data.items || []).filter(i => i.group === g.code);
        return `
          <div style="margin-bottom:16px; background:rgba(15,23,42,0.45); border:1px solid var(--border-subtle); border-radius:10px; padding:12px 14px;">
            <div style="font-weight:700; font-size:13.5px; color:var(--primary-light); margin-bottom:10px;">${g.title}</div>
            <div class="table-responsive">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Hạng Mục Sản Phẩm</th>
                    <th style="width:160px; text-align:center;">Mức Lời (Margin %)</th>
                    <th style="width:180px; text-align:center;">Hệ Số Nhân Giá Bán</th>
                    <th style="width:150px; text-align:center;">Trạng Thái</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map(r => {
                    const mult = (1 / Math.max(0.15, 1 - Number(r.margin_pct) / 100)).toFixed(2);
                    return `
                      <tr>
                        <td><strong>${this.esc(r.label)}</strong></td>
                        <td style="text-align:center;">
                          <div style="display:inline-flex; align-items:center; gap:5px;">
                            <input type="number" class="form-control form-control-sm admin-item-margin-inp" data-mkey="${r.key}"
                              value="${r.margin_pct}" min="0" max="85" step="1"
                              style="width:76px; text-align:center; font-weight:700;"
                              oninput="this.closest('tr').querySelector('.m-mult').textContent = '× ' + (1 / Math.max(0.15, 1 - (Number(this.value)||0)/100)).toFixed(2)">
                            <span style="font-weight:700;">%</span>
                          </div>
                        </td>
                        <td style="text-align:center; color:var(--accent-green); font-weight:700;" class="m-mult">× ${mult}</td>
                        <td style="text-align:center;">
                          ${r.is_custom
                            ? '<span class="badge badge-paid">✏️ Đã tùy chỉnh</span>'
                            : '<span class="badge badge-draft">⭐ Theo mặc định</span>'}
                        </td>
                      </tr>`;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>`;
      }).join('');
    } catch (e) {
      el.innerHTML = `<div style="color:var(--accent-rose); padding:16px;">❌ Lỗi tải mức lời: ${this.esc(e.message)}</div>`;
    }
  },

  async saveAllItemMargins() {
    try {
      const margins = {};
      document.querySelectorAll('.admin-item-margin-inp').forEach(inp => {
        margins[inp.dataset.mkey] = Number(inp.value);
      });
      const plId = encodeURIComponent(this.activePriceListId || 'DEFAULT');
      await this.api(`/price-lists/${plId}/margins`, 'PUT', { margins });
      alert('✅ Đã lưu mức lời từng hạng mục! Hệ thống ERP Tính Giá, /portal và PDF Bảng Giá sẽ áp dụng ngay.');
      this.loadItemMarginsView();
    } catch (e) {
      alert('❌ Lỗi lưu mức lời: ' + e.message);
    }
  },

  async saveSingleItemMargin(mKey, inputId) {
    try {
      const val = Number(document.getElementById(inputId)?.value);
      if (Number.isNaN(val) || val < 0 || val > 85) {
        alert('Mức lời hợp lệ từ 0% đến 85%.');
        return;
      }
      const plId = encodeURIComponent(this.activePriceListId || 'DEFAULT');
      await this.api(`/price-lists/${plId}/margins`, 'PUT', { margins: { [mKey]: val } });
      this.reloadActiveCatalogView();
    } catch (e) {
      alert('❌ Lỗi lưu mức lời: ' + e.message);
    }
  },

  async resetAllItemMargins() {
    if (!confirm('Đặt lại toàn bộ mức lời các hạng mục về mặc định (40%)?')) return;
    try {
      const margins = {};
      document.querySelectorAll('.admin-item-margin-inp').forEach(inp => {
        margins[inp.dataset.mkey] = null;
      });
      const plId = encodeURIComponent(this.activePriceListId || 'DEFAULT');
      await this.api(`/price-lists/${plId}/margins`, 'PUT', { margins });
      this.loadItemMarginsView();
    } catch (e) {
      alert('❌ Lỗi đặt lại mức lời: ' + e.message);
    }
  },

  reloadActiveCatalogView() {
    if (this.activePriceView === 'offset') this.loadOffsetCatalogView();
    else if (this.activePriceView === 'lf') this.loadLargeFormatCatalogView();
    else this.loadKtsCatalogView();
  },

  printActiveCatalogPDF() {
    const mode = document.getElementById('admin-kts-mode')?.value || 'selling';
    if (this.activePriceView === 'offset') this.printOffsetPriceBookPDF(mode);
    else if (this.activePriceView === 'lf') this.printLargeFormatPriceBookPDF(mode);
    else this.printPriceBookPDF(mode);
  },

  printPriceBookPDF(mode = 'selling') {
    const id = encodeURIComponent(this.activePriceListId || 'DEFAULT');
    window.open(`/api/admin/price-lists/${id}/print?mode=${encodeURIComponent(mode)}`, '_blank');
  },

  printOffsetPriceBookPDF(mode = 'selling') {
    const id = encodeURIComponent(this.activePriceListId || 'DEFAULT');
    window.open(`/api/admin/price-lists/${id}/print-offset?mode=${encodeURIComponent(mode)}`, '_blank');
  },

  printLargeFormatPriceBookPDF(mode = 'selling') {
    const id = encodeURIComponent(this.activePriceListId || 'DEFAULT');
    window.open(`/api/admin/price-lists/${id}/print-large-format?mode=${encodeURIComponent(mode)}`, '_blank');
  },

  async loadLargeFormatCatalogView() {
    const container = document.getElementById('admin-lf-sections');
    if (!container) return;
    const mode = document.getElementById('admin-kts-mode')?.value || 'selling';
    try {
      const data = await this.api(`/price-lists/${encodeURIComponent(this.activePriceListId || 'DEFAULT')}/large-format-catalog?mode=${mode}`);
      const fmt = n => (n === null || n === undefined) ? '—' : Math.round(n).toLocaleString('vi-VN') + ' đ';
      const inlineMargin = data.mode === 'cost'
        ? '<span class="badge badge-unpaid">🏭 Giá Vốn Nội Bộ</span>'
        : `<span onclick="event.stopPropagation()" style="display:inline-flex; align-items:center; gap:5px; font-size:12px;">
             <span style="color:var(--text-muted); font-weight:500;">Lời:</span>
             <input type="number" id="lf-m-input" value="${data.margin_pct}" min="0" max="85" step="1"
               class="form-control form-control-sm" style="width:58px; padding:2px 5px; text-align:center; font-weight:700;"
               onkeydown="if(event.key==='Enter'){event.preventDefault(); Admin.saveSingleItemMargin('LARGE_FORMAT', 'lf-m-input');}">
             <span style="color:var(--accent-green); font-weight:700;">%</span>
             <button type="button" class="btn btn-secondary btn-sm" style="padding:2px 7px; font-size:11px;"
               onclick="Admin.saveSingleItemMargin('LARGE_FORMAT', 'lf-m-input')">💾</button>
           </span>`;

      container.innerHTML = `
        <details open style="background:rgba(15,23,42,0.45); border:1px solid var(--border-subtle); border-radius:10px; padding:12px 14px;">
          <summary style="cursor:pointer; font-weight:700; font-size:14px; color:var(--primary-light); display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <span>🪧 Mục 1: Bảng Đơn Giá In Vật Liệu Quảng Cáo (24 Dòng Chuẩn Xưởng — VNĐ/m²)</span>
            ${inlineMargin}
          </summary>
          <div style="font-size:11.5px; color:var(--text-muted); margin:6px 0 10px;">
            Diện tích tính tối thiểu: <strong>${data.min_m2_per_pcs} m²/tấm</strong> • Giá trị đơn tối thiểu: <strong>${fmt(data.min_order_price)}</strong> •
            <span style="color:var(--accent-amber);">Gia công Bạt Hiflex (đóng khoen, dán biên, xỏ cây): <strong>+${fmt(data.hiflex_fin_m2_price)}/m²</strong></span>
          </div>
          <div class="table-responsive">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:48px; text-align:center;">STT</th>
                  <th>Vật Liệu In</th>
                  <th style="text-align:right; width:140px;">Đơn Giá (VNĐ/m²)</th>
                  <th>Phân Loại / Bậc Diện Tích</th>
                </tr>
              </thead>
              <tbody>
                ${(data.workshop_rows || []).map(r => `
                  <tr>
                    <td style="text-align:center; color:var(--text-muted);">${r.stt}</td>
                    <td><strong>${this.esc(r.name)}</strong></td>
                    <td style="text-align:right; color:var(--primary-light); font-weight:700;">${fmt(r.price)}</td>
                    <td style="color:var(--text-muted); font-size:12px;">${this.esc(r.note)}${r.extraNote ? ` <span style="color:var(--accent-amber);">(${this.esc(r.extraNote)})</span>` : ''}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </details>

        <details open style="background:rgba(15,23,42,0.45); border:1px solid var(--border-subtle); border-radius:10px; padding:12px 14px;">
          <summary style="cursor:pointer; font-weight:700; font-size:14px; color:var(--primary-light); display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <span>✂️ Mục 2: Gia Công Sau In, Khung Standee &amp; Thi Công Lắp Đặt</span>
            <span class="badge badge-draft">${(data.finishings || []).length} hạng mục</span>
          </summary>
          <div class="table-responsive" style="margin-top:10px;">
            <table class="data-table">
              <thead><tr><th>Hạng Mục Gia Công</th><th>ĐVT</th><th style="text-align:right;">Đơn Giá</th><th>Ghi Chú</th></tr></thead>
              <tbody>
                ${(data.finishings || []).map(f => `
                  <tr>
                    <td><strong>${this.esc(f.name)}</strong></td>
                    <td>${this.esc(f.unit)}</td>
                    <td style="text-align:right; color:var(--accent-green); font-weight:700;">${fmt(f.price)}</td>
                    <td style="color:var(--text-muted); font-size:12px;">${this.esc(f.note)}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </details>

        <details open style="background:rgba(15,23,42,0.45); border:1px solid var(--border-subtle); border-radius:10px; padding:12px 14px;">
          <summary style="cursor:pointer; font-weight:700; font-size:14px; color:var(--primary-light); display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <span>🎯 Mục 3: Bảng Giá Trọn Gói Ấn Phẩm Quảng Cáo Phổ Biến</span>
            <span class="badge badge-paid">Tự động theo công thức ERP</span>
          </summary>
          <div class="table-responsive" style="margin-top:10px;">
            <table class="data-table">
              <thead><tr><th>Sản Phẩm &amp; Quy Cách</th><th style="text-align:right;">Mức SL 1</th><th style="text-align:right;">Mức SL 2</th><th style="text-align:right;">Mức SL 3</th></tr></thead>
              <tbody>
                ${(data.samples || []).map(sp => `
                  <tr>
                    <td><strong>${this.esc(sp.name)}</strong><div style="font-size:11px; color:var(--text-muted);">${this.esc(sp.desc)}</div></td>
                    ${sp.prices.map(p => `<td style="text-align:right;"><strong style="color:var(--primary-light);">${fmt(p.total)}</strong><div style="font-size:10.5px; color:var(--text-muted);">SL ${p.qty} ${this.esc(sp.unit)} (${fmt(p.unit_price)}/${this.esc(sp.unit)})</div></td>`).join('')}
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </details>
      `;
    } catch (e) {
      container.innerHTML = `<div style="color:var(--accent-rose); padding:16px;">❌ Lỗi tải bảng giá Quảng cáo: ${this.esc(e.message)}</div>`;
    }
  },

  async loadOffsetCatalogView() {
    const container = document.getElementById('admin-offset-sections');
    if (!container) return;
    const mode = document.getElementById('admin-kts-mode')?.value || 'selling';
    try {
      const data = await this.api(`/price-lists/${encodeURIComponent(this.activePriceListId || 'DEFAULT')}/offset-catalog?mode=${mode}`);
      const fmt = n => (n === null || n === undefined) ? '—' : Math.round(n).toLocaleString('vi-VN') + ' đ';
      const modeBadge = data.mode === 'cost'
        ? '<span class="badge badge-unpaid">🏭 Giá Vốn Nội Bộ</span>'
        : `<span class="badge badge-paid">💰 Giá Bán Cho Khách (Margin ${data.margin_pct}%)</span>`;

      container.innerHTML = (data.tables || []).map((t, idx) => {
        let tableHtml = '';
        if (t.key === 'CATALOGUE') {
          const thead = `<thead><tr><th>Số trang</th>${t.rows.map(r => `<th style="text-align:right;">${r.qty.toLocaleString('vi-VN')} cuốn</th>`).join('')}</tr></thead>`;
          const tbody = t.variants.map(v => `<tr><td><strong>${this.esc(v.label)}</strong></td>${t.rows.map(r => `<td style="text-align:right; font-weight:600;">${fmt(r.cells[v.key])}</td>`).join('')}</tr>`).join('');
          tableHtml = `<table class="data-table">${thead}<tbody>${tbody}</tbody></table>`;
        } else {
          const singleVar = t.variants.length === 1;
          const thead = singleVar
            ? `<thead><tr><th>Số lượng (${this.esc(t.unit)})</th><th style="text-align:right;">Đơn giá / ${this.esc(t.unit)}</th><th style="text-align:right;">${this.esc(t.variants[0].label)}</th></tr></thead>`
            : `<thead><tr><th>Số lượng (${this.esc(t.unit)})</th>${t.variants.map(v => `<th style="text-align:right;">${this.esc(v.label)}</th>`).join('')}</tr></thead>`;
          const tbody = t.rows.map(r => {
            if (singleVar) {
              const val = r.cells[t.variants[0].key];
              const uVal = val ? Math.round(val / r.qty) : null;
              return `<tr><td><strong>${r.qty.toLocaleString('vi-VN')} ${this.esc(t.unit)}</strong></td><td style="text-align:right; color:var(--text-muted);">${fmt(uVal)}</td><td style="text-align:right; color:var(--primary-light); font-weight:700;">${fmt(val)}</td></tr>`;
            }
            return `<tr><td><strong>${r.qty.toLocaleString('vi-VN')} ${this.esc(t.unit)}</strong></td>${t.variants.map(v => `<td style="text-align:right; font-weight:600;">${fmt(r.cells[v.key])}</td>`).join('')}</tr>`;
          }).join('');
          tableHtml = `<table class="data-table">${thead}<tbody>${tbody}</tbody></table>`;
        }
        const inlineMarginCtrl = data.mode === 'cost'
          ? '<span class="badge badge-unpaid">🏭 Giá Vốn Nội Bộ</span>'
          : `<span onclick="event.stopPropagation()" style="display:inline-flex; align-items:center; gap:5px; font-size:12px;">
               <span style="color:var(--text-muted); font-weight:500;">Lời:</span>
               <input type="number" id="off-m-${t.key}" value="${t.margin_pct}" min="0" max="85" step="1"
                 class="form-control form-control-sm" style="width:58px; padding:2px 5px; text-align:center; font-weight:700;"
                 onkeydown="if(event.key==='Enter'){event.preventDefault(); Admin.saveSingleItemMargin('${t.margin_key}', 'off-m-${t.key}');}">
               <span style="color:var(--accent-green); font-weight:700;">%</span>
               <button type="button" class="btn btn-secondary btn-sm" style="padding:2px 7px; font-size:11px;"
                 onclick="Admin.saveSingleItemMargin('${t.margin_key}', 'off-m-${t.key}')">💾</button>
             </span>`;
        return `
          <details ${idx < 3 ? 'open' : ''} style="background:rgba(15,23,42,0.45); border:1px solid var(--border-subtle); border-radius:10px; padding:12px 14px;">
            <summary style="cursor:pointer; font-weight:700; font-size:14px; color:var(--primary-light); display:flex; justify-content:space-between; align-items:center; gap:8px;">
              <span>🏭 ${this.esc(t.title)}</span>
              ${inlineMarginCtrl}
            </summary>
            <div style="font-size:11.5px; color:var(--text-muted); margin:6px 0 10px;">${this.esc(t.subtitle)}</div>
            <div class="table-responsive">${tableHtml}</div>
            ${t.extraNote ? `<div style="font-size:11.5px; color:var(--accent-amber); margin-top:8px;">💡 ${this.esc(t.extraNote)}</div>` : ''}
          </details>`;
      }).join('');
    } catch (e) {
      container.innerHTML = `<div style="color:var(--accent-rose); padding:16px;">❌ Lỗi tải bảng giá Offset: ${this.esc(e.message)}</div>`;
    }
  },

  async loadKtsCatalogView() {
    const container = document.getElementById('admin-kts-sections');
    if (!container) return;
    const mode = document.getElementById('admin-kts-mode')?.value || 'selling';
    try {
      const data = await this.api(`/price-lists/${encodeURIComponent(this.activePriceListId || 'DEFAULT')}/kts-catalog?mode=${mode}`);
      const fmt = n => (n === null || n === undefined) ? '-' : Math.round(n).toLocaleString('vi-VN');
      const modeBadge = data.mode === 'cost'
        ? '<span class="badge badge-unpaid">🏭 Giá Vốn Nội Bộ</span>'
        : `<span class="badge badge-paid">💰 Giá Bán Cho Khách (Margin ${data.margin_pct}%)</span>`;

      const sections = [];

      // 1. In Tài Liệu & Ép Keo A4 / A5
      sections.push(`
        <details open style="background:rgba(15,23,42,0.45); border:1px solid var(--border-subtle); border-radius:10px; padding:12px 14px;">
          <summary style="cursor:pointer; font-weight:700; font-size:14px; color:var(--primary-light); display:flex; justify-content:space-between; align-items:center;">
            <span>📚 Mục 1: In Tài Liệu Giấy Fort &amp; Ép Keo Nhiệt A4 / A5</span>
            ${modeBadge}
          </summary>
          <div style="margin-top:12px; display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:12px;">
            <div class="table-responsive">
              <div style="font-size:12px; font-weight:700; margin-bottom:6px;">In tài liệu Fort 70/80</div>
              <table class="data-table">
                <thead><tr><th>Nội dung</th><th>ĐVT</th><th style="text-align:right;">Đơn giá</th></tr></thead>
                <tbody>${data.bookRates.map(r => `<tr><td>${this.esc(r.name)}</td><td>${this.esc(r.unit)}</td><td style="text-align:right; font-weight:700;">${fmt(r.price)} đ</td></tr>`).join('')}</tbody>
              </table>
            </div>
            <div class="table-responsive">
              <div style="font-size:12px; font-weight:700; margin-bottom:6px;">Ép keo nhiệt A4 (Bìa 1 mặt + keo + cắt)</div>
              <table class="data-table">
                <thead><tr><th>Số lượng</th><th style="text-align:right;">Đơn giá / cuốn</th></tr></thead>
                <tbody>${data.glueA4.map(r => `<tr><td>${this.esc(r.label)}</td><td style="text-align:right; font-weight:700;">${fmt(r.price)} đ</td></tr>`).join('')}</tbody>
              </table>
            </div>
            <div class="table-responsive">
              <div style="font-size:12px; font-weight:700; margin-bottom:6px;">Ép keo nhiệt A5 (Bìa 1 mặt + keo + cắt)</div>
              <table class="data-table">
                <thead><tr><th>Số lượng</th><th style="text-align:right;">Đơn giá / cuốn</th></tr></thead>
                <tbody>${data.glueA5.map(r => `<tr><td>${this.esc(r.label)}</td><td style="text-align:right; font-weight:700;">${fmt(r.price)} đ</td></tr>`).join('')}</tbody>
              </table>
            </div>
          </div>
        </details>
      `);

      // 2-6. 5 Bảng giá Decal Dạng Tờ
      data.decals.forEach((d, idx) => {
        const thead = d.sizes.length > 1
          ? `<thead>
              <tr><th rowspan="2">Số lượng (tờ)</th>${d.sizes.map(sz => `<th colspan="2" style="text-align:center;">${this.esc(sz.label)}</th>`).join('')}<th rowspan="2" style="text-align:right;">Bế demi</th></tr>
              <tr>${d.sizes.map(() => '<th style="text-align:right;">Không cán</th><th style="text-align:right;">+ Cán màng</th>').join('')}</tr>
            </thead>`
          : `<thead><tr><th>Số lượng (tờ)</th><th style="text-align:right;">In không cán</th><th style="text-align:right;">In + cán màng</th><th style="text-align:right;">Bế demi</th></tr></thead>`;

        const rows = d.tiers.map((tLbl, ti) => `
          <tr>
            <td><strong>${this.esc(tLbl)}</strong></td>
            ${d.sizes.map(sz => `<td style="text-align:right;">${fmt(sz.plain[ti])}</td><td style="text-align:right; color:var(--primary-light); font-weight:600;">${fmt(sz.lam[ti])}</td>`).join('')}
            <td style="text-align:right; color:var(--accent-amber);">${d.demi[ti] == null ? 'Liên hệ' : fmt(d.demi[ti])}</td>
          </tr>`).join('');

        sections.push(`
          <details ${idx === 0 ? 'open' : ''} style="background:rgba(15,23,42,0.45); border:1px solid var(--border-subtle); border-radius:10px; padding:12px 14px;">
            <summary style="cursor:pointer; font-weight:700; font-size:14px; color:var(--primary-light); display:flex; justify-content:space-between; align-items:center;">
              <span>🏷️ Mục ${idx + 2}: ${this.esc(d.subtitle)} (${this.esc(d.code)}) — Đã gồm tiền giấy</span>
              <span style="font-size:11.5px; color:var(--text-muted);">${d.sizes.map(s => s.label).join(' • ')}</span>
            </summary>
            <div style="font-size:11.5px; color:var(--text-muted); margin:8px 0;">${d.specs.map(s => `• ${this.esc(s)}`).join(' &nbsp; ')}</div>
            <div class="table-responsive"><table class="data-table">${thead}<tbody>${rows}</tbody></table></div>
          </details>
        `);
      });

      // 7-8. In Gia Công Trên Giấy (4 khổ)
      const sheetCards = data.paperSheets.map(sh => {
        const paperSummary = Object.entries(sh.paper).map(([k, v]) => `${k}: <strong>${fmt(v)}đ</strong>`).join(' • ');
        const rows = sh.tiers.map((tLbl, i) => `
          <tr>
            <td><strong>${this.esc(tLbl)}</strong></td>
            <td style="text-align:right;">${fmt(sh.plain[i])} đ</td>
            <td style="text-align:right; color:var(--primary-light); font-weight:600;">${fmt(sh.lam[i])} đ</td>
          </tr>`).join('');
        return `
          <div style="border:1px solid var(--border-subtle); border-radius:8px; padding:10px; background:rgba(0,0,0,0.18);">
            <div style="font-weight:700; font-size:13px; color:#38bdf8; margin-bottom:4px;">📄 ${this.esc(sh.label)} <span style="font-size:11px; color:var(--text-dim); font-weight:400;">(Vùng in: ${this.esc(sh.printArea)})</span></div>
            <div style="font-size:11px; color:var(--text-muted); margin-bottom:8px;">Tiền giấy/tờ: ${paperSummary}</div>
            <div class="table-responsive"><table class="data-table"><thead><tr><th>SL (tờ)</th><th style="text-align:right;">Không cán</th><th style="text-align:right;">+ Cán màng</th></tr></thead><tbody>${rows}</tbody></table></div>
          </div>`;
      }).join('');

      sections.push(`
        <details open style="background:rgba(15,23,42,0.45); border:1px solid var(--border-subtle); border-radius:10px; padding:12px 14px;">
          <summary style="cursor:pointer; font-weight:700; font-size:14px; color:var(--primary-light); display:flex; justify-content:space-between; align-items:center;">
            <span>🖨️ Mục 7 &amp; 8: In Gia Công Trên Giấy — Đủ 4 Khổ Chuẩn (Đơn giá 1 mặt, cộng thêm tiền giấy)</span>
            ${modeBadge}
          </summary>
          <div style="margin-top:12px; display:grid; grid-template-columns:repeat(auto-fit, minmax(320px, 1fr)); gap:12px;">
            ${sheetCards}
          </div>
        </details>
      `);

      // 9. In - Bế Máy Cắt Mẫu Avitech
      sections.push(`
        <details style="background:rgba(15,23,42,0.45); border:1px solid var(--border-subtle); border-radius:10px; padding:12px 14px;">
          <summary style="cursor:pointer; font-weight:700; font-size:14px; color:var(--primary-light); display:flex; justify-content:space-between; align-items:center;">
            <span>✂️ Mục 9: Bảng Giá In - Bế Máy Cắt Mẫu AVITECH (3 Khổ)</span>
            ${modeBadge}
          </summary>
          <div class="table-responsive" style="margin-top:10px;">
            <table class="data-table">
              <thead><tr><th>Số lượng</th><th style="text-align:right;">33 x 36 cm</th><th style="text-align:right;">32 x 43 cm</th><th style="text-align:right;">32 x 48 cm</th></tr></thead>
              <tbody>
                ${data.avitech.rows.map(r => {
                  const pfx = r.isLot ? '' : '+ ';
                  const sfx = r.isLot ? ' đ/lô' : ' đ/tờ';
                  return `<tr><td><strong>${this.esc(r.label)}</strong></td><td style="text-align:right;">${pfx}${fmt(r.p33x36)}${sfx}</td><td style="text-align:right;">${pfx}${fmt(r.p32x43)}${sfx}</td><td style="text-align:right;">${pfx}${fmt(r.p32x48)}${sfx}</td></tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
          <div style="font-size:11.5px; color:var(--text-muted); margin-top:8px;">${data.avitech.notes.map(n => `<div>• ${this.esc(n)}</div>`).join('')}</div>
        </details>
      `);

      container.innerHTML = sections.join('');
    } catch (e) {
      container.innerHTML = `<div style="color:var(--accent-rose); padding:16px;">❌ Lỗi tải bảng giá KTS: ${this.esc(e.message)}</div>`;
    }
  },

  async loadActivePriceListItems() {
    const data = await this.api(`/price-lists/${encodeURIComponent(this.activePriceListId)}/items`);
    this.prices = data.items || [];
    this.renderPricesTable();
  },

  setPriceCatFilter(cat) {
    this.priceCatFilter = cat || 'ALL';
    document.querySelectorAll('#admin-prices-cat-tabs .filter-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.pcat === this.priceCatFilter);
    });
    this.renderPricesTable();
  },

  renderPricesTable() {
    const thead = document.getElementById('admin-prices-thead');
    const tbody = document.getElementById('admin-prices-tbody');
    if (!tbody || !thead) return;

    const isDefault = this.activePriceListId === 'DEFAULT';
    const pl = this.priceLists.find(p => p.id === this.activePriceListId);
    const marginPct = (!isDefault && pl && pl.default_margin_pct !== null && pl.default_margin_pct !== undefined)
      ? Number(pl.default_margin_pct) : 40;
    const marginDiv = Math.max(0.1, 1 - marginPct / 100);

    if (isDefault) {
      thead.innerHTML = `<tr>
        <th style="width:155px;">Nhóm</th>
        <th style="width:160px;">Mã</th>
        <th>Tên Hạng Mục</th>
        <th style="width:145px;">Giá Vốn NCC (đ)</th>
        <th style="width:115px;">Đơn Vị</th>
        <th style="color:var(--accent-green); text-align:right; width:155px;">Giá Bán Gợi Ý (Margin ${marginPct}%)</th>
      </tr>`;
    } else {
      thead.innerHTML = `<tr>
        <th style="width:155px;">Nhóm</th>
        <th style="width:150px;">Mã</th>
        <th>Tên Hạng Mục</th>
        <th style="text-align:right; width:125px;">Giá Mặc Định</th>
        <th style="width:185px;">Giá Riêng (Trống = Mặc định)</th>
        <th style="width:95px;">Đơn Vị</th>
        <th style="color:var(--accent-green); text-align:right; width:145px;">Giá Bán (Margin ${marginPct}%)</th>
      </tr>`;
    }

    const q = (document.getElementById('admin-prices-search')?.value || '').trim().toLowerCase();
    const onlyOv = !isDefault && !!document.getElementById('admin-pl-only-ov')?.checked;

    const filtered = this.prices.filter(p => {
      if (this.priceCatFilter !== 'ALL' && p.category_group !== this.priceCatFilter) return false;
      if (onlyOv && !p.is_overridden) return false;
      if (q && !(String(p.code || '').toLowerCase().includes(q) || String(p.name || '').toLowerCase().includes(q))) return false;
      return true;
    });

    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="${isDefault ? 6 : 7}" style="text-align:center; color:var(--text-dim); padding:24px;">Không tìm thấy hạng mục nào phù hợp.</td></tr>`;
      return;
    }

    let lastCat = null;
    const rowsHtml = [];
    for (const p of filtered) {
      if (p.category !== lastCat) {
        lastCat = p.category;
        rowsHtml.push(`
          <tr style="background:rgba(56,189,248,0.08);">
            <td colspan="${isDefault ? 6 : 7}" style="font-weight:700; font-size:12.5px; color:var(--primary-light); padding:8px 12px;">
              ${this.esc(p.category_label || this.CATEGORY_LABEL[p.category] || p.category)}
            </td>
          </tr>
        `);
      }

      const isNonMoney = p.category === 'BASE_SIZE' || p.unit === '%' || p.unit === 'mm';
      const effCost = Number(p.effective_cost) || 0;
      const sellingSuggested = isNonMoney || effCost <= 0 ? '—' : Math.round(effCost / marginDiv).toLocaleString('vi-VN') + ' đ';

      if (isDefault) {
        rowsHtml.push(`
          <tr data-id="${p.id}" data-code="${this.esc(p.code)}">
            <td><span class="badge ${p.category === 'DOCUMENT' ? 'badge-producing' : 'badge-draft'}">${this.esc(this.CATEGORY_LABEL[p.category] || p.category)}</span></td>
            <td><code style="font-size:11px; color:var(--text-dim);">${this.esc(p.code)}</code></td>
            <td><input class="form-control price-name" value="${this.esc(p.name)}" style="min-width:220px;"></td>
            <td><input type="number" min="0" step="50" class="form-control price-cost" value="${p.base_cost}" style="width:130px;" ${p.category === 'BASE_SIZE' ? 'disabled' : ''} oninput="Admin.updateRowSellingPrice(this, ${marginDiv})"></td>
            <td><input class="form-control price-unit" value="${this.esc(p.unit)}" style="width:105px;"></td>
            <td style="text-align:right; font-weight:600; color:var(--accent-green);" class="row-selling-price">${sellingSuggested}</td>
          </tr>
        `);
      } else {
        const ovVal = p.is_overridden ? p.override_cost : '';
        rowsHtml.push(`
          <tr data-id="${p.id}" data-code="${this.esc(p.code)}" style="${p.is_overridden ? 'background:rgba(245,158,11,0.07);' : ''}">
            <td><span class="badge ${p.is_overridden ? 'badge-partial' : 'badge-draft'}">${p.is_overridden ? '★ Giá riêng' : 'Mặc định'}</span></td>
            <td><code style="font-size:11px; color:var(--text-dim);">${this.esc(p.code)}</code></td>
            <td style="font-size:13px; font-weight:500;">${this.esc(p.name)}</td>
            <td style="text-align:right; color:var(--text-muted); font-size:12.5px;">${Number(p.default_cost).toLocaleString('vi-VN')}</td>
            <td>
              <div style="display:flex; gap:4px; align-items:center;">
                <input type="number" min="0" step="50" class="form-control form-control-sm price-override"
                  value="${ovVal}" placeholder="${p.default_cost}" style="width:125px;"
                  ${p.category === 'BASE_SIZE' ? 'disabled' : ''}
                  oninput="Admin.updateRowSellingPrice(this, ${marginDiv}, ${p.default_cost})">
                ${p.category === 'BASE_SIZE' ? '' : `<button type="button" class="btn btn-secondary btn-sm" style="padding:3px 7px;" title="Xóa giá riêng (về mặc định)" onclick="Admin.resetRowOverride(this, ${marginDiv}, ${p.default_cost})">↺</button>`}
              </div>
            </td>
            <td style="font-size:12px; color:var(--text-muted);">${this.esc(p.unit)}</td>
            <td style="text-align:right; font-weight:600; color:var(--accent-green);" class="row-selling-price">${sellingSuggested}</td>
          </tr>
        `);
      }
    }
    tbody.innerHTML = rowsHtml.join('');
  },

  updateRowSellingPrice(inputEl, marginDiv = 0.6, fallbackCost = 0) {
    const tr = inputEl.closest('tr');
    if (!tr) return;
    const raw = inputEl.value.trim();
    const cost = raw === '' ? Number(fallbackCost) || 0 : (Number(raw) || 0);
    const targetTd = tr.querySelector('.row-selling-price');
    if (targetTd) {
      targetTd.textContent = cost > 0 ? Math.round(cost / (marginDiv || 0.6)).toLocaleString('vi-VN') + ' đ' : '—';
    }
  },

  resetRowOverride(btnEl, marginDiv, defaultCost) {
    const tr = btnEl.closest('tr');
    const inp = tr?.querySelector('.price-override');
    if (inp) {
      inp.value = '';
      this.updateRowSellingPrice(inp, marginDiv, defaultCost);
    }
  },

  openPriceListModal(editId = null) {
    const isEdit = !!editId && editId !== 'DEFAULT';
    const pl = isEdit ? this.priceLists.find(p => p.id === editId) : null;
    document.getElementById('modal-pl-title').textContent = isEdit ? `✏️ Sửa Bảng Giá [${pl?.code || ''}]` : '💲 Tạo Bảng Giá Riêng Mới';
    document.getElementById('pl-id').value = isEdit ? pl.id : '';
    document.getElementById('pl-name').value = isEdit ? (pl.name || '') : '';
    document.getElementById('pl-code').value = isEdit ? (pl.code || '') : '';
    document.getElementById('pl-code').disabled = isEdit;
    document.getElementById('pl-desc').value = isEdit ? (pl.description || '') : '';
    document.getElementById('pl-margin').value = (isEdit && pl.default_margin_pct !== null && pl.default_margin_pct !== undefined) ? pl.default_margin_pct : '';
    document.getElementById('pl-adjust').value = '0';
    const adjWrap = document.getElementById('pl-adjust-wrap');
    if (adjWrap) adjWrap.style.display = isEdit ? 'none' : '';
    document.getElementById('modal-price-list').classList.add('active');
  },

  async savePriceListMeta() {
    const id = document.getElementById('pl-id').value;
    const name = document.getElementById('pl-name').value.trim();
    const code = document.getElementById('pl-code').value.trim();
    const description = document.getElementById('pl-desc').value.trim();
    const marginVal = document.getElementById('pl-margin').value.trim();
    const adjustPct = Number(document.getElementById('pl-adjust').value) || 0;
    if (!name) { alert('Vui lòng nhập tên bảng giá!'); return; }

    try {
      if (id) {
        await this.api(`/price-lists/${id}`, 'PUT', {
          name, description,
          default_margin_pct: marginVal === '' ? null : Number(marginVal)
        });
      } else {
        const created = await this.api('/price-lists', 'POST', {
          name, code, description,
          default_margin_pct: marginVal === '' ? null : Number(marginVal),
          adjust_pct: adjustPct
        });
        this.activePriceListId = created.id;
      }
      if (window.App && App.closeModals) App.closeModals();
      await this.loadPrices();
      if (window.App && App.loadPriceListOptions) App.loadPriceListOptions();
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async deleteActivePriceList() {
    if (this.activePriceListId === 'DEFAULT') return;
    const pl = this.priceLists.find(p => p.id === this.activePriceListId);
    if (!confirm(`Xóa bảng giá "${pl?.name || ''}"?\nCác khách hàng đang gán bảng giá này sẽ tự động chuyển về Bảng Giá Mặc Định.`)) return;
    try {
      await this.api(`/price-lists/${this.activePriceListId}`, 'DELETE');
      this.activePriceListId = 'DEFAULT';
      await this.loadPrices();
      if (window.App && App.loadPriceListOptions) App.loadPriceListOptions();
      if (window.App && App.loadCustomers) App.loadCustomers();
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  exportPriceListExcel() {
    window.location.href = `/api/admin/price-lists/${encodeURIComponent(this.activePriceListId)}/export`;
  },

  triggerImportPriceListExcel() {
    const inp = document.getElementById('admin-pl-import-file');
    if (inp) { inp.value = ''; inp.click(); }
  },

  async handleImportPriceListExcel(inputEl) {
    const file = inputEl?.files?.[0];
    if (!file) return;
    const plName = this.activePriceListId === 'DEFAULT'
      ? 'Bảng Giá Mặc Định (Hệ Thống)'
      : (this.priceLists.find(p => p.id === this.activePriceListId)?.name || 'Bảng giá riêng');
    if (!confirm(`Nhập đơn giá từ file "${file.name}" vào "${plName}"?`)) return;
    try {
      const res = await fetch(`/api/admin/price-lists/${encodeURIComponent(this.activePriceListId)}/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Import thất bại');
      await this.loadPrices();
      if (this.activePriceListId === 'DEFAULT') await this.runChecks(true);
      alert(`✅ Nhập Excel bảng giá thành công!\n• Đã cập nhật: ${data.updated} mục\n• Đưa về mặc định: ${data.cleared || 0} mục\n• Không đổi: ${data.unchanged} mục\n• Bỏ qua (mã không khớp): ${data.skipped} mục`);
    } catch (err) {
      alert('❌ Lỗi Import Excel: ' + err.message);
    }
  },

  // Gom các đơn giá đang sửa trên bảng (chưa lưu): { CODE: giá mới }
  collectChanges() {
    const changes = {};
    document.querySelectorAll('#admin-prices-tbody tr').forEach(r => {
      const orig = this.prices.find(p => p.id === r.dataset.id);
      const input = r.querySelector('.price-cost');
      if (!orig || input.disabled) return;
      const v = Number(input.value) || 0;
      if (v !== orig.base_cost) changes[orig.code] = v;
    });
    return changes;
  },

  statusBadge(s) {
    const m = {
      OK: ['badge-paid', '✅ ĐÚNG'],
      LECH: ['badge-unpaid', '⚠️ LỆCH'],
      LOI: ['badge-unpaid', '❌ LỖI'],
      CHUA_CHUAN: ['badge-draft', '❓ CHƯA CÓ CHUẨN']
    }[s] || ['badge-draft', s];
    return `<span class="badge ${m[0]}">${m[1]}</span>`;
  },

  fmtMoney(n) { return n === null || n === undefined ? '—' : Math.round(n).toLocaleString('vi-VN'); },
  fmtDiff(n, pct) {
    if (n === null || n === undefined) return '—';
    const color = n === 0 ? 'var(--text-dim)' : (n > 0 ? 'var(--accent-amber)' : 'var(--accent-rose)');
    return `<span style="color:${color};">${n > 0 ? '+' : ''}${this.fmtMoney(n)}${pct !== null && pct !== undefined ? ` (${n > 0 ? '+' : ''}${pct}%)` : ''}</span>`;
  },

  // Xem trước tác động của các thay đổi chưa lưu lên các ca kiểm tra
  async previewImpact() {
    const changes = this.collectChanges();
    const panel = document.getElementById('admin-sub-prices-impact');
    const box = document.getElementById('admin-price-impact');
    if (!Object.keys(changes).length) {
      panel.style.display = '';
      box.innerHTML = '<p style="color:var(--text-muted); font-size:13px;">Chưa có đơn giá nào được thay đổi.</p>';
      return null;
    }
    try {
      const rows = await this.api('/price-checks/simulate', 'POST', { changes });
      const changedList = Object.entries(changes).map(([code, v]) => {
        const p = this.prices.find(x => x.code === code);
        return `<div>• <strong>${this.esc(p?.name || code)}</strong>: ${this.fmtMoney(p?.base_cost)} → <strong>${this.fmtMoney(v)}</strong></div>`;
      }).join('');
      const newlyBad = rows.filter(r => r.status === 'OK' && r.sim_status !== 'OK');
      box.innerHTML = `
        <div style="font-size:12px; margin-bottom:10px;">${changedList}</div>
        ${rows.length ? `<div class="table-responsive"><table class="data-table">
          <thead><tr><th>Ca kiểm tra</th><th>Giá chuẩn</th><th>Giá hiện tại</th><th>Giá sau khi đổi</th><th>Thay đổi</th><th>Kết quả sau đổi</th></tr></thead>
          <tbody>${rows.map(r => `<tr>
            <td>${this.esc(r.name)}</td>
            <td>${this.fmtMoney(r.expected)}</td>
            <td>${this.fmtMoney(r.price)}</td>
            <td><strong>${this.fmtMoney(r.sim_price)}</strong>${r.sim_error ? `<div style="color:var(--accent-rose); font-size:11px;">${this.esc(r.sim_error)}</div>` : ''}</td>
            <td>${this.fmtDiff(r.sim_change, r.sim_change_pct)}</td>
            <td>${this.statusBadge(r.sim_status)}</td>
          </tr>`).join('')}</tbody></table></div>`
          : '<p style="color:var(--text-muted); font-size:13px;">Chưa có ca kiểm tra nào để đối chiếu.</p>'}
        ${newlyBad.length ? `<p style="margin-top:10px; color:var(--accent-rose); font-weight:600;">⚠️ ${newlyBad.length} ca sẽ lệch khỏi giá chuẩn nếu lưu thay đổi này.</p>` : ''}`;
      panel.style.display = '';
      return { rows, newlyBad };
    } catch (e) { alert(e.message); return null; }
  },

  async savePrices() {
    const rows = document.querySelectorAll('#admin-prices-tbody tr[data-code]');
    try {
      if (this.activePriceListId === 'DEFAULT') {
        const impact = Object.keys(this.collectChanges()).length ? await this.previewImpact() : null;
        if (impact && impact.newlyBad.length &&
            !confirm(`${impact.newlyBad.length} ca kiểm tra sẽ bị LỆCH khỏi giá chuẩn:\n- ${impact.newlyBad.map(r => r.name).join('\n- ')}\n\nVẫn lưu bảng giá?`)) return;
        const items = [];
        for (const r of rows) {
          const orig = this.prices.find(p => p.id === r.dataset.id);
          if (!orig) continue;
          const body = {
            id: orig.id,
            code: orig.code,
            name: r.querySelector('.price-name')?.value ?? orig.name,
            base_cost: Number(r.querySelector('.price-cost')?.value) || 0,
            unit: r.querySelector('.price-unit')?.value ?? orig.unit
          };
          if (body.name !== orig.name || body.base_cost !== Number(orig.base_cost) || body.unit !== orig.unit) {
            items.push(body);
          }
        }
        if (items.length) {
          await this.api('/price-lists/DEFAULT/items', 'PUT', { items });
        }
        await this.loadPrices();
        await this.runChecks(true);
        alert('✅ Đã lưu Bảng Giá Mặc Định! Bộ Tính Giá sẽ áp dụng đơn giá mới ngay.');
      } else {
        const items = [];
        for (const r of rows) {
          const code = r.dataset.code;
          const inp = r.querySelector('.price-override');
          if (!code || !inp || inp.disabled) continue;
          const raw = inp.value.trim();
          items.push({ code, override_cost: raw === '' ? null : Number(raw) });
        }
        await this.api(`/price-lists/${encodeURIComponent(this.activePriceListId)}/items`, 'PUT', { items });
        await this.loadPrices();
        alert('✅ Đã lưu Bảng Giá Riêng thành công! Các khách hàng được gán bảng giá này sẽ tự động áp dụng ngay.');
      }
    } catch (e) { alert('❌ ' + e.message); }
  },

  // ================= KIỂM TRA & LỊCH SỬ GIÁ =================
  async runChecks(silent) {
    try {
      const rows = await this.api('/price-checks/run');
      this.checks = rows;
      const bad = rows.filter(r => r.status === 'LECH' || r.status === 'LOI');
      const unset = rows.filter(r => r.status === 'CHUA_CHUAN');
      document.getElementById('admin-check-summary').innerHTML = rows.length
        ? `<strong>${rows.length - bad.length - unset.length}/${rows.length}</strong> ca đúng giá mua NCC` +
          (bad.length ? ` · <span style="color:var(--accent-rose); font-weight:700;">${bad.length} ca lệch giá vốn NCC — cần kiểm tra lại đơn giá vật tư hoặc cập nhật lại giá chuẩn</span>` : ' · <span style="color:var(--accent-green);">toàn bộ khớp giá mua NCC chuẩn ✅</span>') +
          (unset.length ? ` · ${unset.length} ca chưa có giá chuẩn` : '')
        : 'Chưa có ca kiểm tra nào.';
      document.getElementById('admin-checks-tbody').innerHTML = rows.map(r => {
        const hasExpectedCost = (r.expected_cost !== null && r.expected_cost !== undefined);
        const targetExpected = hasExpectedCost ? r.expected_cost : r.expected;
        const diffVal = hasExpectedCost ? r.cost_diff : r.diff;
        const diffPct = hasExpectedCost ? r.cost_diff_pct : r.diff_pct;

        return `
        <tr data-id="${r.id}">
          <td><strong>${this.esc(r.name)}</strong>${r.note ? `<div style="font-size:11px; color:var(--text-dim);">${this.esc(r.note)}</div>` : ''}</td>
          <td style="font-size:12px;">${this.esc(r.group || '')}</td>
          <td>
            <input type="number" class="form-control chk-expected-cost" value="${targetExpected ?? ''}" style="width:130px; font-weight:600; color:var(--accent-amber);" title="Giá vốn / giá mua từ xưởng">
          </td>
          <td><input type="number" step="0.5" min="0" class="form-control chk-tol" value="${r.tolerance_pct ?? 2}" style="width:65px;"></td>
          <td>${r.error ? `<span style="color:var(--accent-rose); font-size:12px;">${this.esc(r.error)}</span>` : `<strong style="color:var(--text-main);">${this.fmtMoney(r.cost)}</strong>`}</td>
          <td>${this.fmtDiff(diffVal, diffPct)}</td>
          <td style="color:var(--primary-light); font-weight:600;">${this.fmtMoney(r.price)}</td>
          <td>${this.statusBadge(r.status)}</td>
          <td><div style="display:flex; gap:6px; flex-wrap:wrap;">
            <button class="btn btn-secondary btn-sm" onclick="Admin.saveCheck('${r.id}')" title="Lưu giá mua NCC chuẩn">💾 Lưu</button>
            <button class="btn btn-secondary btn-sm" onclick="Admin.acceptCheck('${r.id}')" title="Nhận giá vốn hệ thống làm giá mua chuẩn mới">✔ Nhận vốn HT</button>
            <button class="btn btn-secondary btn-sm" style="color:var(--accent-rose);" onclick="Admin.deleteCheck('${r.id}')">🗑️</button>
          </div></td>
        </tr>`;
      }).join('');
      if (!silent && bad.length) alert(`⚠️ ${bad.length} ca kiểm tra lệch giá mua từ Nhà Cung Cấp!`);
    } catch (e) { alert(e.message); }
  },

  async saveCheck(id) {
    const tr = document.querySelector(`#admin-checks-tbody tr[data-id="${id}"]`);
    try {
      const costVal = tr.querySelector('.chk-expected-cost').value;
      await this.api(`/price-checks/${id}`, 'PUT', {
        expected_cost: costVal,
        expected_price: costVal ? Math.round(Number(costVal) / 0.6) : null,
        tolerance_pct: tr.querySelector('.chk-tol').value
      });
      await this.runChecks(true);
      alert('Đã cập nhật giá mua NCC chuẩn cho ca kiểm tra!');
    } catch (e) { alert(e.message); }
  },

  async acceptCheck(id) {
    if (!confirm('Đặt giá vốn xưởng hệ thống hiện tại làm giá mua NCC chuẩn mới? Chỉ làm khi bạn đã đối chiếu hóa đơn/báo giá xưởng thực tế.')) return;
    try {
      await this.api(`/price-checks/${id}/accept`, 'POST');
      await this.runChecks(true);
      alert('Đã nhận giá vốn hệ thống làm giá mua chuẩn!');
    } catch (e) { alert(e.message); }
  },

  async deleteCheck(id) {
    if (!confirm('Xoá ca kiểm tra này?')) return;
    try { await this.api(`/price-checks/${id}`, 'DELETE'); await this.runChecks(true); }
    catch (e) { alert(e.message); }
  },

  // Lưu cấu hình đang tính ở tab Tính Giá thành một ca kiểm tra
  async saveCheckFromPricing() {
    const input = App.collectPricingInput();
    const calc = App.state.currentPricingCalc;
    if (!calc) return alert('Chưa có kết quả tính giá hợp lệ để lưu.');
    const name = prompt('Tên ca kiểm tra:', `${input.productName} - SL ${input.quantity}`);
    if (!name) return;
    const raw = prompt(`Giá mua / Giá vốn xưởng CHUẨN từ NCC (đ):\nĐể trống = dùng giá vốn hệ thống hiện tại (${this.fmtMoney(calc.totalCost)}):`, '');
    if (raw === null) return;
    const expectedCost = raw.replace(/[^\d]/g, '');
    try {
      await this.api('/price-checks', 'POST', {
        name,
        input,
        expected_cost: expectedCost === '' ? calc.totalCost : Number(expectedCost),
        expected_price: calc.suggestedSellingPrice
      });
      alert('Đã thêm ca kiểm tra so sánh giá mua NCC! Xem tại Quản Trị → Kiểm Tra & Lịch Sử Giá.');
    } catch (e) { alert(e.message); }
  },

  async loadPriceHistory() {
    try {
      const rows = await this.api('/price-history?limit=100');
      document.getElementById('admin-price-history-tbody').innerHTML = rows.length ? rows.map(h => {
        const d = (h.new_cost ?? 0) - (h.old_cost ?? 0);
        const unitChanged = h.old_unit !== h.new_unit;
        return `<tr>
          <td style="font-size:12px;">${new Date(h.changed_at + 'Z').toLocaleString('vi-VN')}</td>
          <td>${this.esc(h.changed_by)}</td>
          <td>${this.esc(h.name)}<div><code style="font-size:11px; color:var(--text-dim);">${this.esc(h.code)}</code></div></td>
          <td>${this.fmtMoney(h.old_cost)}${unitChanged ? ` <small>${this.esc(h.old_unit)}</small>` : ''}</td>
          <td><strong>${this.fmtMoney(h.new_cost)}</strong>${unitChanged ? ` <small>${this.esc(h.new_unit)}</small>` : ''}</td>
          <td>${this.fmtDiff(d, h.old_cost ? Math.round(d / h.old_cost * 1000) / 10 : null)}</td>
        </tr>`;
      }).join('') : '<tr><td colspan="6" style="color:var(--text-muted);">Chưa có thay đổi nào.</td></tr>';
    } catch (e) { alert(e.message); }
  }

});
