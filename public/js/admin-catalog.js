// public/js/admin-catalog.js - Quản trị Sản Phẩm Mẫu (Presets) & Danh Mục Loại Giấy (Papers)
Object.assign(Admin, {
  // ==========================================
  // QUẢN LÝ SẢN PHẨM MẪU (PRESETS)
  // ==========================================
  presets: [],
  presetFilterGroup: 'ALL',
  presetSearchQuery: '',

  async loadPresets() {
    try {
      const res = await fetch('/api/presets');
      if (!res.ok) throw new Error('Không thể tải danh sách sản phẩm mẫu');
      this.presets = await res.json();
      this.renderPresets();
    } catch (err) {
      console.error('Lỗi nạp presets:', err);
    }
  },

  filterPresetGroup(group) {
    this.presetFilterGroup = group;
    document.querySelectorAll('#preset-group-filters .filter-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.presetGroup === group);
    });
    this.renderPresets();
  },

  searchPresets(query) {
    this.presetSearchQuery = (query || '').toLowerCase().trim();
    this.renderPresets();
  },

  renderPresets() {
    const tbody = document.getElementById('admin-presets-tbody');
    if (!tbody) return;

    let list = this.presets || [];
    if (this.presetFilterGroup !== 'ALL') {
      list = list.filter(p => p.group_type === this.presetFilterGroup);
    }
    if (this.presetSearchQuery) {
      list = list.filter(p =>
        (p.name && p.name.toLowerCase().includes(this.presetSearchQuery)) ||
        (p.code && p.code.toLowerCase().includes(this.presetSearchQuery)) ||
        (p.description && p.description.toLowerCase().includes(this.presetSearchQuery))
      );
    }

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:30px; color:var(--text-muted);">Không có sản phẩm mẫu nào phù hợp.</td></tr>`;
      return;
    }

    const groupBadges = {
      DIGITAL: '<span class="badge" style="background:rgba(59,130,246,0.15); color:#60a5fa; border:1px solid rgba(59,130,246,0.3);">🖨️ KTS</span>',
      OFFSET: '<span class="badge" style="background:rgba(168,85,247,0.15); color:#c084fc; border:1px solid rgba(168,85,247,0.3);">🏭 Offset</span>',
      LARGE_FORMAT: '<span class="badge" style="background:rgba(234,179,8,0.15); color:#facc15; border:1px solid rgba(234,179,8,0.3);">🪧 Quảng Cáo</span>',
      DOCUMENT_SPIRAL: '<span class="badge" style="background:rgba(34,197,94,0.15); color:#4ade80; border:1px solid rgba(34,197,94,0.3);">📚 Lò Xo</span>'
    };

    tbody.innerHTML = list.map(p => {
      const sizeStr = (p.width && p.height) ? `${p.width} × ${p.height} mm` : (p.config?.size || 'Tiêu chuẩn');
      let specStr = '';
      const cfg = p.config || {};
      if (p.group_type === 'DIGITAL') {
        const parts = [];
        if (cfg.paper) parts.push(`Giấy: ${cfg.paper}`);
        if (cfg.printSides) parts.push(`In ${cfg.printSides} mặt`);
        if (cfg.lamination && cfg.lamination !== 'NONE') parts.push(`Màng: ${cfg.lamination}`);
        if (cfg.finishing && cfg.finishing.length) parts.push(`Gia công: ${cfg.finishing.join(', ')}`);
        specStr = parts.join(' • ');
      } else if (p.group_type === 'OFFSET') {
        if (cfg.table) {
          specStr = `Ghép bài: <b>${cfg.table}</b> (Biến thể: ${cfg.def || 'Chuẩn'})`;
        } else {
          specStr = `Khổ tờ: ${cfg.sheetSize || ''} • Giấy: ${cfg.paperType || ''} ${cfg.gsm || ''}gsm`;
        }
      } else if (p.group_type === 'LARGE_FORMAT') {
        specStr = `Vật liệu: <b>${cfg.material || 'HIFLEX'}</b>${cfg.finishing ? ' • ' + cfg.finishing.join(', ') : ''}`;
      } else if (p.group_type === 'DOCUMENT_SPIRAL') {
        specStr = `Khổ: ${cfg.size || 'A5'} • ${cfg.pages || 0} trang • ${cfg.ruotPrint || ''} • Gói: ${cfg.bindingPackage || ''}`;
      }

      const esc = (s) => (window.App?.escapeHtml ? window.App.escapeHtml(s) : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
      return `
        <tr>
          <td><code style="font-size:11px; font-weight:700; color:var(--text-primary);">${esc(p.code)}</code></td>
          <td>${groupBadges[p.group_type] || esc(p.group_type)}</td>
          <td>
            <div style="font-weight:600; color:var(--text-primary);">${esc(p.name)}</div>
            ${p.description ? `<div style="font-size:11px; color:var(--text-muted); margin-top:2px;">${esc(p.description)}</div>` : ''}
          </td>
          <td>${esc(sizeStr)}</td>
          <td><b>${(p.quantity || 1).toLocaleString('vi-VN')}</b></td>
          <td>${esc(p.unit || 'cái')}</td>
          <td style="font-size:12px; color:var(--text-secondary); max-width:260px;">${specStr}</td>
          <td style="text-align: center; white-space:nowrap;">
            <button class="btn btn-secondary btn-sm" style="padding:2px 8px; font-size:11px; margin-right:4px;" onclick="Admin.usePresetInPricing('${esc(p.id)}')" title="Đưa vào bộ tính giá">⚡ Tính Giá</button>
            <button class="btn btn-secondary btn-sm" style="padding:2px 6px; font-size:11px; margin-right:4px;" onclick="Admin.duplicatePreset('${esc(p.id)}')" title="Nhân bản (copy) sản phẩm mẫu">📋</button>
            <button class="btn btn-secondary btn-sm" style="padding:2px 6px; font-size:11px; margin-right:4px;" onclick="Admin.openPresetModal('${esc(p.id)}')" title="Chỉnh sửa">✏️</button>
            <button class="btn btn-danger btn-sm" style="padding:2px 6px; font-size:11px;" onclick="Admin.deletePreset('${esc(p.id)}')" title="Xóa">🗑️</button>
          </td>
        </tr>
      `;
    }).join('');
  },

  usePresetInPricing(presetId) {
    const p = this.presets.find(x => x.id === presetId);
    if (!p) return;
    // Chuyển sang tab Tính giá
    if (window.App && window.App.switchTab) {
      window.App.switchTab('pricing');
      if (window.App.state.pricingGroup !== p.group_type) {
        window.App.setPricingGroup(p.group_type);
      }
      setTimeout(() => {
        const sel = document.getElementById('calc-preset');
        if (sel) {
          sel.value = p.code;
          window.App.applyPricingPreset(p);
          window.App.triggerPricingCalculation();
        }
      }, 100);
    }
  },

  onPresetGroupChange(group) {
    document.querySelectorAll('.preset-tech-fields').forEach(el => el.style.display = 'none');
    const pcsGroup = document.getElementById('fg-preset-pcs');
    if (pcsGroup) pcsGroup.style.display = group === 'DIGITAL' ? '' : 'none';

    if (group === 'DIGITAL') document.getElementById('preset-tech-digital').style.display = '';
    else if (group === 'OFFSET') document.getElementById('preset-tech-offset').style.display = '';
    else if (group === 'LARGE_FORMAT') document.getElementById('preset-tech-large').style.display = '';
    else if (group === 'DOCUMENT_SPIRAL') document.getElementById('preset-tech-doc').style.display = '';
  },

  onOffsetPresetTableChange(val) {
    const fg = document.getElementById('fg-preset-off-variants');
    if (fg) fg.style.display = val ? '' : 'none';
  },

  openPresetModal(id = null) {
    const isEdit = !!id;
    document.getElementById('modal-preset-title').textContent = isEdit ? '✏️ Chỉnh Sửa Sản Phẩm Mẫu' : '+ Thêm Sản Phẩm Mẫu Mới';
    document.getElementById('preset-id').value = id || '';

    const groupEl = document.getElementById('preset-group');
    const codeEl = document.getElementById('preset-code');
    const nameEl = document.getElementById('preset-name');
    const descEl = document.getElementById('preset-desc');
    const wEl = document.getElementById('preset-width');
    const hEl = document.getElementById('preset-height');
    const qtyEl = document.getElementById('preset-quantity');
    const unitEl = document.getElementById('preset-unit');
    const pcsEl = document.getElementById('preset-pcs');
    const sortEl = document.getElementById('preset-sort');
    const activeEl = document.getElementById('preset-active');

    if (isEdit) {
      const p = this.presets.find(x => x.id === id);
      if (!p) return;
      groupEl.value = p.group_type;
      groupEl.disabled = true; // không đổi nhóm khi edit
      codeEl.value = p.code;
      codeEl.disabled = true;
      nameEl.value = p.name;
      descEl.value = p.description || '';
      wEl.value = p.width || 0;
      hEl.value = p.height || 0;
      qtyEl.value = p.quantity || 1;
      unitEl.value = p.unit || 'cái';
      pcsEl.value = p.pcs_per_unit || 1;
      sortEl.value = p.sort_order || 1;
      activeEl.value = p.is_active ? '1' : '0';

      this.onPresetGroupChange(p.group_type);

      const cfg = p.config || {};
      if (p.group_type === 'DIGITAL') {
        if (cfg.sheetSize) document.getElementById('preset-dig-sheet').value = cfg.sheetSize;
        if (cfg.paper) document.getElementById('preset-dig-paper').value = cfg.paper;
        if (cfg.printSides) document.getElementById('preset-dig-sides').value = cfg.printSides;
        if (cfg.lamination) document.getElementById('preset-dig-lam').value = cfg.lamination;
        document.querySelectorAll('#preset-dig-finishing input').forEach(cb => {
          cb.checked = (cfg.finishing || []).includes(cb.value);
        });
      } else if (p.group_type === 'OFFSET') {
        document.getElementById('preset-off-table').value = cfg.table || '';
        document.getElementById('preset-off-def').value = cfg.def || '';
        this.onOffsetPresetTableChange(cfg.table);
      } else if (p.group_type === 'LARGE_FORMAT') {
        if (cfg.material) document.getElementById('preset-lf-material').value = cfg.material;
        document.querySelectorAll('#preset-lf-finishing input').forEach(cb => {
          cb.checked = (cfg.finishing || []).includes(cb.value);
        });
      } else if (p.group_type === 'DOCUMENT_SPIRAL') {
        if (cfg.size) document.getElementById('preset-doc-size').value = cfg.size;
        if (cfg.pages) document.getElementById('preset-doc-pages').value = cfg.pages;
        if (cfg.ruotPrint) document.getElementById('preset-doc-ruot').value = cfg.ruotPrint;
        if (cfg.bindingPackage) document.getElementById('preset-doc-package').value = cfg.bindingPackage;
        if (cfg.frontPrint) document.getElementById('preset-doc-front').value = cfg.frontPrint;
        if (cfg.backPrint) document.getElementById('preset-doc-back').value = cfg.backPrint;
      }
    } else {
      groupEl.disabled = false;
      groupEl.value = this.presetFilterGroup !== 'ALL' ? this.presetFilterGroup : 'DIGITAL';
      codeEl.disabled = false;
      codeEl.value = `SPM_${Date.now().toString().slice(-6)}`;
      nameEl.value = '';
      descEl.value = '';
      wEl.value = 90;
      hEl.value = 54;
      qtyEl.value = 100;
      unitEl.value = 'cái';
      pcsEl.value = 1;
      sortEl.value = this.presets.length + 1;
      activeEl.value = '1';
      this.onPresetGroupChange(groupEl.value);
    }

    document.getElementById('modal-preset').classList.add('active');
  },

  duplicatePreset(id) {
    const p = this.presets.find(x => x.id === id);
    if (!p) return;
    this.openPresetModal(id);
    // Chuyển sang chế độ tạo mới (nhân bản)
    document.getElementById('modal-preset-title').textContent = `📋 Nhân Bản Từ [${p.code}] - Tạo Mẫu Mới`;
    document.getElementById('preset-id').value = '';
    const codeEl = document.getElementById('preset-code');
    codeEl.disabled = false;
    codeEl.value = `${p.code}_COPY`;
    document.getElementById('preset-name').value = `${p.name} (Bản sao)`;
    const groupEl = document.getElementById('preset-group');
    groupEl.disabled = false;
    document.getElementById('preset-sort').value = this.presets.length + 1;
    setTimeout(() => {
      codeEl.focus();
      codeEl.select();
    }, 100);
  },

  async savePreset() {
    const id = document.getElementById('preset-id').value;
    const isEdit = !!id;
    const group_type = document.getElementById('preset-group').value;
    const code = document.getElementById('preset-code').value.trim();
    const name = document.getElementById('preset-name').value.trim();
    const description = document.getElementById('preset-desc').value.trim();
    const width = parseFloat(document.getElementById('preset-width').value) || 0;
    const height = parseFloat(document.getElementById('preset-height').value) || 0;
    const quantity = parseInt(document.getElementById('preset-quantity').value) || 1;
    const unit = document.getElementById('preset-unit').value.trim() || 'cái';
    const pcs_per_unit = parseInt(document.getElementById('preset-pcs').value) || 1;
    const sort_order = parseInt(document.getElementById('preset-sort').value) || 1;
    const is_active = parseInt(document.getElementById('preset-active').value) || 1;

    if (!name) return alert('Vui lòng nhập tên sản phẩm mẫu!');

    const config = {};
    if (group_type === 'DIGITAL') {
      config.sheetSize = document.getElementById('preset-dig-sheet').value;
      config.paper = document.getElementById('preset-dig-paper').value;
      config.printSides = parseInt(document.getElementById('preset-dig-sides').value) || 2;
      config.lamination = document.getElementById('preset-dig-lam').value;
      config.finishing = [...document.querySelectorAll('#preset-dig-finishing input:checked')].map(cb => cb.value);
    } else if (group_type === 'OFFSET') {
      const tbl = document.getElementById('preset-off-table').value;
      if (tbl) {
        config.table = tbl;
        config.def = document.getElementById('preset-off-def').value.trim() || 'C150';
      }
    } else if (group_type === 'LARGE_FORMAT') {
      config.material = document.getElementById('preset-lf-material').value;
      config.finishing = [...document.querySelectorAll('#preset-lf-finishing input:checked')].map(cb => cb.value);
    } else if (group_type === 'DOCUMENT_SPIRAL') {
      config.size = document.getElementById('preset-doc-size').value;
      config.pages = parseInt(document.getElementById('preset-doc-pages').value) || 160;
      config.ruotPrint = document.getElementById('preset-doc-ruot').value;
      config.bindingPackage = document.getElementById('preset-doc-package').value;
      config.frontPrint = document.getElementById('preset-doc-front').value;
      config.backPrint = document.getElementById('preset-doc-back').value;
    }

    const payload = {
      group_type,
      code,
      name,
      description,
      width,
      height,
      quantity,
      unit,
      pcs_per_unit,
      config,
      sort_order,
      is_active
    };

    try {
      const url = isEdit ? `/api/presets/${id}` : '/api/presets';
      const method = isEdit ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi khi lưu sản phẩm mẫu');

      alert(isEdit ? '✅ Đã cập nhật sản phẩm mẫu thành công!' : '✅ Đã thêm mới sản phẩm mẫu thành công!');
      if (window.App && window.App.closeModals) window.App.closeModals();
      await this.loadPresets();
      // Đồng bộ lại danh sách presets ở tab tính giá nếu App đang mở
      if (window.App && window.App.loadPresetsFromApi) {
        await window.App.loadPresetsFromApi();
      }
    } catch (err) {
      alert('Lỗi: ' + err.message);
    }
  },

  async deletePreset(id, name) {
    const presetName = name || (this.presets.find(x => x.id === id)?.name) || id;
    if (!confirm(`Bạn có chắc muốn xóa sản phẩm mẫu "${presetName}" không?`)) return;
    try {
      const res = await fetch(`/api/presets/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi khi xóa');
      alert('✅ Đã xóa sản phẩm mẫu thành công!');
      await this.loadPresets();
      if (window.App && window.App.loadPresetsFromApi) {
        await window.App.loadPresetsFromApi();
      }
    } catch (err) {
      alert('Lỗi: ' + err.message);
    }
  },

  exportPresetsExcel() {
    window.location.href = '/api/excel/presets/export';
  },

  triggerImportPresets() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx, .xls';
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      if (!confirm(`Xác nhận nhập danh sách sản phẩm mẫu từ file [${file.name}]?`)) return;

      try {
        const buf = await file.arrayBuffer();
        const res = await fetch('/api/excel/presets/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
          body: buf
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Lỗi nhập dữ liệu');

        alert(`✅ ${data.message}`);
        await this.loadPresets();
        if (window.App && window.App.loadPresetsFromApi) {
          await window.App.loadPresetsFromApi();
        }
      } catch (err) {
        alert('Lỗi nhập Excel: ' + err.message);
      }
    };
    input.click();
  },

  // ================= QUẢN LÝ LOẠI GIẤY (PAPERS) =================
  async loadPapers() {
    try {
      this.papers = await this.api('/papers');
      this.renderPapers();
    } catch (err) {
      console.error('Lỗi khi tải danh sách loại giấy:', err);
    }
  },

  filterPaperType(type) {
    this.currentPaperTypeFilter = type;
    document.querySelectorAll('#paper-group-filters .filter-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.paperType === type);
    });
    this.renderPapers();
  },

  searchPapers(q) {
    this.paperSearchQuery = (q || '').trim().toLowerCase();
    this.renderPapers();
  },

  renderPapers() {
    const tbody = document.getElementById('admin-papers-tbody');
    if (!tbody) return;

    let filtered = (this.papers || []).slice();

    // Lọc theo nhóm giấy
    if (this.currentPaperTypeFilter && this.currentPaperTypeFilter !== 'ALL') {
      filtered = filtered.filter(p => p.paper_type === this.currentPaperTypeFilter);
    }

    // Lọc theo từ khoá tìm kiếm
    if (this.paperSearchQuery) {
      const q = this.paperSearchQuery;
      filtered = filtered.filter(p =>
        (p.name && p.name.toLowerCase().includes(q)) ||
        (p.code && p.code.toLowerCase().includes(q)) ||
        (p.paper_type && p.paper_type.toLowerCase().includes(q)) ||
        (p.notes && p.notes.toLowerCase().includes(q)) ||
        String(p.gsm).includes(q)
      );
    }

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding:24px; color:var(--text-muted);">Không tìm thấy loại giấy nào phù hợp.</td></tr>`;
      return;
    }

    const typeLabels = {
      COUCHE: '<span class="badge" style="background:rgba(59,130,246,0.15); color:#60a5fa; border:1px solid rgba(59,130,246,0.3);">Couche</span>',
      FORT: '<span class="badge" style="background:rgba(16,185,129,0.15); color:#34d399; border:1px solid rgba(16,185,129,0.3);">Fort/Ford</span>',
      IVORY: '<span class="badge" style="background:rgba(245,158,11,0.15); color:#fbbf24; border:1px solid rgba(245,158,11,0.3);">Ivory</span>',
      BRISTOL: '<span class="badge" style="background:rgba(168,85,247,0.15); color:#c084fc; border:1px solid rgba(168,85,247,0.3);">Bristol</span>',
      DECAL: '<span class="badge" style="background:rgba(236,72,153,0.15); color:#f472b6; border:1px solid rgba(236,72,153,0.3);">Decal</span>',
      KRAFT: '<span class="badge" style="background:rgba(217,119,6,0.15); color:#f59e0b; border:1px solid rgba(217,119,6,0.3);">Kraft</span>',
      ART: '<span class="badge" style="background:rgba(99,102,241,0.15); color:#818cf8; border:1px solid rgba(99,102,241,0.3);">Mỹ Thuật</span>',
      OTHER: '<span class="badge badge-draft">Khác</span>'
    };

    tbody.innerHTML = filtered.map(p => {
      const typeBadge = typeLabels[p.paper_type] || `<span class="badge badge-draft">${this.esc(p.paper_type)}</span>`;
      const costSheet = Number(p.cost_per_sheet) || 0;
      const costKg = Number(p.cost_per_kg) || 0;
      // Gợi ý giá bán margin 40% (cost / 0.6)
      const suggestedSheet = costSheet > 0 ? Math.round(costSheet / 0.6 / 50) * 50 : 0;
      const statusBadge = p.is_active
        ? '<span class="badge badge-paid">Sử dụng</span>'
        : '<span class="badge badge-unpaid">Ẩn</span>';

      return `
        <tr>
          <td><strong style="color:var(--primary-light); font-family:monospace; font-size:13px;">${this.esc(p.code)}</strong></td>
          <td>${typeBadge}</td>
          <td>
            <div style="font-weight:600; color:var(--text-main);">${this.esc(p.name)}</div>
            ${p.notes ? `<div style="font-size:11px; color:var(--text-dim); margin-top:2px;">${this.esc(p.notes)}</div>` : ''}
          </td>
          <td style="text-align:center;"><strong>${p.gsm || '-'}</strong> <span style="font-size:11px; color:var(--text-dim);">gsm</span></td>
          <td style="font-size:12px; color:var(--text-dim);">${this.esc(p.size_spec || '32x43')}</td>
          <td style="text-align:right; font-weight:700; color:var(--accent-amber);">${costSheet.toLocaleString('vi-VN')} đ</td>
          <td style="text-align:right; font-size:12px; color:var(--text-dim);">${costKg > 0 ? costKg.toLocaleString('vi-VN') + ' đ' : '-'}</td>
          <td style="text-align:right; font-weight:700; color:var(--accent-green);">${suggestedSheet > 0 ? suggestedSheet.toLocaleString('vi-VN') + ' đ' : '-'}</td>
          <td style="text-align:center;">${statusBadge}</td>
          <td style="text-align:center;">
            <div style="display:flex; gap:6px; justify-content:center;">
              <button class="btn btn-secondary btn-sm" onclick="Admin.duplicatePaper('${p.id}')" title="Nhân bản (copy) loại giấy này để tạo mới nhanh">📋 Nhân bản</button>
              <button class="btn btn-secondary btn-sm" onclick="Admin.openPaperModal('${p.id}')" title="Sửa thông tin giấy">✏️ Sửa</button>
              <button class="btn btn-secondary btn-sm" style="color:var(--accent-rose);" onclick="Admin.deletePaper('${p.id}', '${this.esc(p.name)}')" title="Xóa loại giấy">🗑️</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  },

  openPaperModal(id) {
    const p = id ? (this.papers || []).find(x => x.id === id) : null;
    const modal = document.getElementById('modal-paper');
    if (!modal) return;

    document.getElementById('modal-paper-title').textContent = p ? '✏️ Sửa Loại Giấy' : '+ Thêm Loại Giấy Mới';
    document.getElementById('paper-id').value = p ? p.id : '';
    document.getElementById('paper-code').value = p ? p.code : '';
    document.getElementById('paper-name').value = p ? p.name : '';
    document.getElementById('paper-type').value = p ? p.paper_type : 'COUCHE';
    document.getElementById('paper-gsm').value = p ? (p.gsm || 150) : 150;
    document.getElementById('paper-sizespec').value = p ? (p.size_spec || '32x43') : '32x43';
    document.getElementById('paper-unit').value = p ? (p.unit || 'tờ') : 'tờ';
    document.getElementById('paper-cost-sheet').value = p ? (p.cost_per_sheet || 0) : 0;
    document.getElementById('paper-cost-kg').value = p ? (p.cost_per_kg || 0) : 0;
    document.getElementById('paper-notes').value = p ? (p.notes || '') : '';
    document.getElementById('paper-active').value = (p && p.is_active === 0) ? '0' : '1';

    modal.classList.add('active');
  },

  duplicatePaper(id) {
    const p = (this.papers || []).find(x => x.id === id);
    if (!p) return;
    const modal = document.getElementById('modal-paper');
    if (!modal) return;

    // Sinh mã giấy mới gợi ý để không trùng mã cũ
    let newCode = p.code + '_COPY';
    let counter = 1;
    while (this.papers.some(x => x.code === newCode)) {
      counter++;
      newCode = `${p.code}_COPY${counter}`;
    }

    document.getElementById('modal-paper-title').textContent = `📋 Nhân Bản Từ [${p.code}] - Tạo Loại Giấy Mới`;
    document.getElementById('paper-id').value = ''; // Để trống để khi lưu sẽ tạo mới thay vì cập nhật
    document.getElementById('paper-code').value = newCode;
    document.getElementById('paper-name').value = `${p.name} (Bản sao)`;
    document.getElementById('paper-type').value = p.paper_type || 'COUCHE';
    document.getElementById('paper-gsm').value = p.gsm || 150;
    document.getElementById('paper-sizespec').value = p.size_spec || '32x43';
    document.getElementById('paper-unit').value = p.unit || 'tờ';
    document.getElementById('paper-cost-sheet').value = p.cost_per_sheet || 0;
    document.getElementById('paper-cost-kg').value = p.cost_per_kg || 0;
    document.getElementById('paper-notes').value = p.notes || '';
    document.getElementById('paper-active').value = '1';

    modal.classList.add('active');
    setTimeout(() => {
      const codeInput = document.getElementById('paper-code');
      if (codeInput) { codeInput.focus(); codeInput.select(); }
    }, 100);
  },

  async savePaper() {
    const id = document.getElementById('paper-id').value;
    const code = document.getElementById('paper-code').value.trim();
    const name = document.getElementById('paper-name').value.trim();
    const paper_type = document.getElementById('paper-type').value;
    const gsm = parseInt(document.getElementById('paper-gsm').value) || 150;
    const size_spec = document.getElementById('paper-sizespec').value.trim() || '32x43';
    const unit = document.getElementById('paper-unit').value.trim() || 'tờ';
    const cost_per_sheet = parseFloat(document.getElementById('paper-cost-sheet').value) || 0;
    const cost_per_kg = parseFloat(document.getElementById('paper-cost-kg').value) || 0;
    const notes = document.getElementById('paper-notes').value.trim();
    const is_active = parseInt(document.getElementById('paper-active').value) || 1;

    if (!name) {
      alert('Vui lòng nhập tên hiển thị của loại giấy!');
      return;
    }

    const payload = { code, name, paper_type, gsm, size_spec, unit, cost_per_sheet, cost_per_kg, notes, is_active };

    try {
      const url = id ? `/papers/${id}` : '/papers';
      const method = id ? 'PUT' : 'POST';
      await this.api(url, method, payload);

      alert(id ? '✅ Đã cập nhật loại giấy thành công!' : '✅ Đã thêm loại giấy mới thành công!');
      if (window.App && window.App.closeModals) window.App.closeModals();
      await this.loadPapers();
      // Tải lại bảng giá vật tư chung & cập nhật dropdown giấy tính giá nếu có
      this.loadPrices();
      if (window.App && window.App.refreshPaperDropdowns) {
        window.App.refreshPaperDropdowns();
      }
    } catch (err) {
      alert('Lỗi: ' + err.message);
    }
  },

  async deletePaper(id, name) {
    if (!confirm(`Bạn có chắc muốn xóa loại giấy "${name}" không?`)) return;
    try {
      await this.api(`/papers/${id}`, 'DELETE');
      alert('✅ Đã xóa loại giấy thành công!');
      await this.loadPapers();
      this.loadPrices();
      if (window.App && window.App.refreshPaperDropdowns) {
        window.App.refreshPaperDropdowns();
      }
    } catch (err) {
      alert('Lỗi: ' + err.message);
    }
  },

  exportPapersExcel() {
    window.location.href = '/api/excel/papers/export';
  },

  triggerImportPapers() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx, .xls';
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      if (!confirm(`Xác nhận nhập danh sách loại giấy từ file [${file.name}]?`)) return;

      try {
        const buf = await file.arrayBuffer();
        const res = await fetch('/api/excel/papers/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
          body: buf
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Lỗi nhập dữ liệu');

        alert(`✅ ${data.message}`);
        await this.loadPapers();
        this.loadPrices();
        if (window.App && window.App.refreshPaperDropdowns) {
          window.App.refreshPaperDropdowns();
        }
      } catch (err) {
        alert('Lỗi nhập Excel: ' + err.message);
      }
    };
    input.click();
  }

});
