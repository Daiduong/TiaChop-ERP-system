// public/js/suppliers.js - Module Quản Lý Xưởng Gia Công (SRM)
Object.assign(App, {
  // ==========================================
  // 4. SUPPLIERS (SRM)
  // ==========================================
  async loadSuppliers() {
    try {
      const res = await fetch('/api/suppliers');
      const suppliers = await res.json();
      this.state.suppliers = suppliers;

      // Cập nhật dropdown lọc xưởng in nếu có
      const supFilter = document.getElementById('supplier-jobs-filter-sup');
      if (supFilter) {
        const currentVal = supFilter.value;
        supFilter.innerHTML = '<option value="ALL">-- Tất cả xưởng in --</option>' +
          suppliers.map(s => `<option value="${s.id}">${s.name}</option>`).join('');
        if (currentVal) supFilter.value = currentVal;
      }

      const container = document.getElementById('suppliers-cards-grid');
      const grpLabels = { ALL: 'Đa năng', DIGITAL: 'In Nhanh KTS', OFFSET: 'In Offset', LARGE_FORMAT: 'Khổ Lớn / QC', DOCUMENT_SPIRAL: 'Tài Liệu Lò Xo' };
      if (container) {
        container.innerHTML = suppliers.map(s => {
          const factor = Number(s.cost_factor ?? 1.0);
          const diffPct = Math.round((factor - 1) * 1000) / 10;
          const diffBadge = diffPct === 0
            ? '<span class="badge badge-draft" style="font-size:10.5px;">Giá chuẩn (0%)</span>'
            : (diffPct < 0
              ? `<span class="badge badge-paid" style="font-size:10.5px;">Giá vốn ${diffPct}%</span>`
              : `<span class="badge badge-partial" style="font-size:10.5px;">Giá vốn +${diffPct}%</span>`);
          return `
          <div class="card-panel" style="margin-bottom:0; display:flex; flex-direction:column; justify-content:space-between;">
            <div>
              <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:6px;">
                <h3 style="font-size:16px; font-weight:700; color:var(--primary-light);">${this.escapeHtml(s.name)}</h3>
                <span class="badge ${s.printing_count > 0 ? 'badge-producing' : 'badge-draft'}">
                  ${s.printing_count} job đang in
                </span>
              </div>
              <div style="display:flex; gap:6px; flex-wrap:wrap; margin:6px 0 8px;">
                <span class="badge badge-confirmed" style="font-size:10.5px;">🏭 ${grpLabels[s.pricing_group] || 'Đa năng'}</span>
                ${diffBadge}
                <span class="badge badge-draft" style="font-size:10.5px;">⏱️ ${Number(s.default_lead_days) || 2} ngày</span>
                ${Number(s.price_items_count) > 0 ? `<span class="badge badge-paid" style="font-size:10.5px;">📥 ${s.price_items_count} dòng giá riêng</span>` : ''}
              </div>
              <div style="font-size:12.5px; color:var(--text-muted); margin:6px 0;">
                <strong>🎯 Thế mạnh:</strong> ${this.escapeHtml(s.specialties || 'Đa dạng')}
              </div>
              <div style="font-size:12px; color:var(--text-dim); line-height:1.6;">
                <div>📞 <strong>SĐT:</strong> ${this.escapeHtml(s.phone || 'Chưa có')}</div>
                <div>📍 <strong>Địa chỉ:</strong> ${this.escapeHtml(s.address || 'TP.HCM')}</div>
                <div>🏦 <strong>TK Ngân Hàng:</strong> ${this.escapeHtml(s.bank_info || 'Chưa cập nhật')}</div>
                <div>🧾 <strong>Hóa đơn VAT:</strong> ${s.vat_supported ? 'Có hỗ trợ VAT' : 'Không có VAT'}</div>
              </div>
            </div>
            <div style="margin-top:14px; padding-top:12px; border-top:1px solid var(--border-subtle); display:flex; justify-content:space-between; align-items:center;">
              <span style="font-size:12px; color:var(--text-dim);">Tổng tiền đã làm:</span>
              <span style="font-weight:700; color:var(--accent-amber);">${this.formatCurrency(s.total_worked_amount)}</span>
            </div>
            <div style="margin-top:10px; display:flex; gap:6px; flex-wrap:wrap;">
              <button class="btn btn-sm btn-secondary" style="font-size:11.5px; color:var(--accent-amber);" onclick="App.editSupplier('${s.id}')" title="Chỉnh sửa thông tin &amp; hệ số giá vốn xưởng">✏️ Sửa</button>
              <button class="btn btn-sm btn-secondary" style="font-size:11.5px; color:#38bdf8;" onclick="App.openSupplierPriceImportModal('${s.id}', '${(s.name || '').replace(/'/g, "\\'")}')" title="Import bảng giá Excel/CSV riêng của xưởng này">📥 Import Giá</button>
              ${s.portal_token ? `
              <button class="btn btn-sm btn-primary" style="flex:1; font-size:11.5px;" onclick="App.copySupplierPortalLink('${s.portal_token}', '${(s.name || '').replace(/'/g, "\\'")}')">🔗 Link Xưởng</button>
              <a class="btn btn-sm btn-secondary" style="font-size:11.5px; text-decoration:none;" href="/supplier?token=${encodeURIComponent(s.portal_token)}" target="_blank" title="Mở thử Cổng Xưởng">👁️</a>
              <button class="btn btn-sm btn-secondary" style="font-size:11.5px;" onclick="App.regenerateSupplierPortalLink('${s.id}', '${(s.name || '').replace(/'/g, "\\'")}')" title="Tạo mã link mới (vô hiệu link cũ)">🔄</button>
              ` : ''}
              ${this.state.currentRole === 'ADMIN' ? `<button class="btn btn-sm btn-secondary" style="font-size:11.5px; color:var(--accent-rose);" onclick="App.deleteSupplier('${s.id}', '${(s.name || '').replace(/'/g, "\\'")}')" title="Xóa xưởng in này">🗑️</button>` : ''}
            </div>
          </div>
        `;
        }).join('');
      }

      if (this.populatePricingSupplierSelect) this.populatePricingSupplierSelect();
      // Tải danh sách lệnh chuyển xưởng
      await this.loadSupplierJobs();
    } catch (err) {
      console.error('Error loading suppliers:', err);
    }
  },

  copySupplierPortalLink(token, supplierName) {
    const url = `${window.location.origin}/supplier?token=${encodeURIComponent(token)}`;
    const copyDone = () => {
      if (this.toast) this.toast(`Đã copy link Cổng Xưởng cho "${supplierName}"! Gửi qua Zalo cho xưởng để nhận bài & báo xong 1-click.`, 'success');
      else alert(`Đã copy link:\n${url}`);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(copyDone).catch(() => prompt('Copy link Cổng Xưởng:', url));
    } else {
      prompt('Copy link Cổng Xưởng:', url);
    }
  },

  async regenerateSupplierPortalLink(supplierId, supplierName) {
    if (!confirm(`Tạo lại link Cổng Xưởng mới cho "${supplierName}"?\nLink cũ sẽ không còn truy cập được nữa.`)) return;
    try {
      const res = await fetch(`/api/supplier-portal/admin/regenerate-token/${encodeURIComponent(supplierId)}`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tạo lại link');
      if (this.toast) this.toast(`Đã tạo link mới cho "${supplierName}"`, 'success');
      await this.loadSuppliers();
    } catch (err) {
      if (this.toast) this.toast('Lỗi: ' + err.message, 'error');
      else alert('Lỗi: ' + err.message);
    }
  },

  setSupplierJobsView(view) {
    this.state.supplierJobsView = view;
    const btnGrouped = document.getElementById('btn-view-grouped');
    const btnFlat = document.getElementById('btn-view-flat');
    const containerGrouped = document.getElementById('supplier-jobs-grouped-container');
    const containerFlat = document.getElementById('supplier-jobs-flat-container');

    if (view === 'grouped') {
      if (btnGrouped) { btnGrouped.className = 'btn btn-sm btn-primary'; }
      if (btnFlat) { btnFlat.className = 'btn btn-sm btn-secondary'; }
      if (containerGrouped) containerGrouped.style.display = 'flex';
      if (containerFlat) containerFlat.style.display = 'none';
    } else {
      if (btnGrouped) { btnGrouped.className = 'btn btn-sm btn-secondary'; }
      if (btnFlat) { btnFlat.className = 'btn btn-sm btn-primary'; }
      if (containerGrouped) containerGrouped.style.display = 'none';
      if (containerFlat) containerFlat.style.display = 'block';
    }
    this.loadSupplierJobs();
  },

  async loadSupplierJobs() {
    const groupedContainer = document.getElementById('supplier-jobs-grouped-container');
    const tbody = document.getElementById('supplier-jobs-table-tbody');
    if (!groupedContainer && !tbody) return;

    const supFilter = document.getElementById('supplier-jobs-filter-sup')?.value || 'ALL';
    const statusFilter = document.getElementById('supplier-jobs-filter-status')?.value || 'ALL';

    const params = new URLSearchParams();
    if (supFilter !== 'ALL') params.append('supplier_id', supFilter);
    if (statusFilter !== 'ALL') params.append('status', statusFilter);

    try {
      const res = await fetch(`/api/suppliers/jobs?${params.toString()}`);
      if (!res.ok) throw new Error('Không thể tải danh sách lệnh in');
      const jobs = await res.json();
      this.state.supplierJobs = jobs || [];

      // Đổ danh sách xưởng vào thanh gán hàng loạt nếu có
      const batchAssignSupSelect = document.getElementById('batch-assign-supplier-select');
      if (batchAssignSupSelect && this.state.suppliers && this.state.suppliers.length > 0) {
        const curVal = batchAssignSupSelect.value;
        batchAssignSupSelect.innerHTML = '<option value="">-- Chọn xưởng cần gán --</option>' +
          this.state.suppliers.map(s => `<option value="${s.id}" ${curVal === s.id ? 'selected' : ''}>${s.name}</option>`).join('');
      }

      const statusBadges = {
        PENDING: '<span class="badge badge-draft">Chờ gửi xưởng</span>',
        PRINTING: '<span class="badge badge-producing">Đang in xưởng</span>',
        DONE: '<span class="badge badge-completed">Đã xong</span>'
      };

      const isSales = (this.state.currentRole === 'SALES');
      document.querySelectorAll('#supplier-jobs-table th.col-cost-profit').forEach(th => {
        th.style.display = isSales ? 'none' : '';
      });

      // 1. RENDER DẠNG GÔM NHÓM THEO XƯỞNG
      if (groupedContainer) {
        if (!jobs || jobs.length === 0) {
          groupedContainer.innerHTML = `
            <div style="text-align:center; padding:32px; background:var(--bg-surface); border:1px dashed var(--border-subtle); border-radius:var(--radius-md); color:var(--text-muted);">
              Không có lệnh chuyển qua xưởng nào phù hợp bộ lọc
            </div>
          `;
        } else {
          // Nhóm các job theo supplier_id
          const groups = {};
          jobs.forEach(j => {
            const sId = j.supplier_id || 'unassigned';
            if (!groups[sId]) {
              groups[sId] = {
                supplier_id: j.supplier_id,
                supplier_name: j.supplier_name || '⚠️ Chưa gán xưởng in',
                supplier_phone: j.supplier_phone || '',
                items: []
              };
            }
            groups[sId].items.push(j);
          });

          groupedContainer.innerHTML = Object.values(groups).map(g => {
            const pendingJobs = g.items.filter(it => it.status === 'PENDING');
            const printingJobs = g.items.filter(it => it.status === 'PRINTING');
            const doneJobs = g.items.filter(it => it.status === 'DONE');
            const totalGroupCost = g.items.reduce((sum, it) => sum + (it.total_cost || 0), 0);
            const safeSupId = (g.supplier_id || '').replace(/'/g, '');

            const rowsHtml = g.items.map(j => {
              const fileHtml = j.file_url
                ? `<a href="${j.file_url}" target="_blank" style="color:var(--primary-light); text-decoration:none; font-weight:600;" title="Mở file in">🔗 Mở File In</a>`
                : `<span style="color:var(--text-dim); font-size:11.5px;">Chưa đính kèm</span>`;

              const deadlineText = j.delivery_deadline
                ? new Date(j.delivery_deadline).toLocaleDateString('vi-VN')
                : '<span style="color:var(--text-dim);">-</span>';

              const orderDate = j.order_created_at
                ? new Date(j.order_created_at).toLocaleDateString('vi-VN')
                : '';

              const badgeHtml = statusBadges[j.status] || `<span class="badge badge-draft">${j.status}</span>`;
              const isChecked = this.state.selectedJobIds.has(j.id);

              return `
                <tr style="${j.status === 'PENDING' ? 'background:rgba(245, 158, 11, 0.04);' : ''}">
                  <td style="width:38px; text-align:center;">
                    <input type="checkbox" class="job-item-checkbox" value="${j.id}" ${isChecked ? 'checked' : ''} onchange="App.onJobItemCheckChange('${j.id}', this.checked)">
                  </td>
                  <td>
                    <strong style="color:var(--primary-light);">${j.order_code}</strong>
                    <div style="font-size:11px; color:var(--text-dim);">${orderDate}</div>
                    <div style="font-size:11px; color:var(--text-muted);">${j.customer_name || ''}</div>
                  </td>
                  <td style="max-width:280px; white-space:normal;">
                    <strong>${j.item_name}</strong>
                    <div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">${j.specs || ''}</div>
                    ${j.imposition_info ? `<div style="font-size:11px; color:var(--primary-light); margin-top:2px;">📐 ${j.imposition_info}</div>` : ''}
                  </td>
                  <td style="text-align:center; font-weight:700;">
                    ${this.formatNumber(j.quantity)} <span style="font-size:11px; font-weight:normal; color:var(--text-dim);">${j.unit || ''}</span>
                  </td>
                  <td>${fileHtml}</td>
                  <td style="white-space:nowrap; font-weight:500;">${deadlineText}</td>
                  <td class="col-cost-profit" style="${isSales ? 'display:none;' : ''} text-align:right; font-weight:600; color:var(--accent-amber);">
                    ${this.formatCurrency(j.total_cost)}
                  </td>
                  <td style="text-align:center;">${badgeHtml}</td>
                  <td style="text-align:center;">
                    <div style="display:flex; gap:6px; justify-content:center; flex-wrap:wrap;">
                      ${j.status === 'PENDING' ? `
                        <button class="btn btn-accent btn-sm" onclick="App.sendJobToSupplier('${j.id}')" title="Gửi riêng lệnh này cho xưởng">🚀 Gửi</button>
                      ` : (j.status === 'PRINTING' ? `
                        <button class="btn btn-primary btn-sm" onclick="App.updateSupplierJobStatus('${j.id}', 'DONE')" title="Đánh dấu đã sản xuất xong">✅ Xong</button>
                      ` : `
                        <button class="btn btn-secondary btn-sm" onclick="App.updateSupplierJobStatus('${j.id}', 'PRINTING')" title="Chuyển lại về trạng thái đang in">↩️ Đang In</button>
                      `)}
                      <button class="btn btn-secondary btn-sm" onclick="App.printJobTicket('${j.order_id}')" title="In phiếu Lệnh xưởng">🖨️ Phiếu</button>
                    </div>
                  </td>
                </tr>
              `;
            }).join('');

            return `
              <div class="card-panel" style="margin-bottom:0; border:1px solid var(--border-subtle); padding:16px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; margin-bottom:12px; padding-bottom:10px; border-bottom:1px solid var(--border-subtle);">
                  <div>
                    <div style="display:flex; align-items:center; gap:10px;">
                      <h3 style="font-size:16px; font-weight:700; color:${g.supplier_id ? 'var(--accent-amber)' : 'var(--accent-rose)'}; margin:0;">🏭 ${g.supplier_name}</h3>
                      ${g.supplier_phone ? `<span style="font-size:12px; color:var(--text-muted);">📞 ${g.supplier_phone}</span>` : ''}
                    </div>
                    <div style="font-size:12px; color:var(--text-dim); margin-top:4px;">
                      Tổng số: <strong>${g.items.length}</strong> lệnh &nbsp;|&nbsp;
                      <span style="color:var(--accent-amber);">⏳ Chờ gửi: <strong>${pendingJobs.length}</strong></span> &nbsp;|&nbsp;
                      <span style="color:var(--primary-light);">⚙️ Đang in: <strong>${printingJobs.length}</strong></span> &nbsp;|&nbsp;
                      <span style="color:var(--accent-green);">✅ Đã xong: <strong>${doneJobs.length}</strong></span>
                      ${!isSales ? ` &nbsp;|&nbsp; Tiền gia công: <strong style="color:var(--accent-amber);">${this.formatCurrency(totalGroupCost)}</strong>` : ''}
                    </div>
                  </div>
                  <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                    <button class="btn btn-secondary" onclick="App.printSupplierBatchTicket('${safeSupId}', '${g.supplier_name}')" style="font-weight:600;" title="In phiếu tổng hợp gôm nhiều món của xưởng này">
                      🖨️ In Phiếu Tổng Hợp (${g.items.length} Món)
                    </button>
                    ${pendingJobs.length > 0 && g.supplier_id ? `
                      <button class="btn btn-accent" onclick="App.batchSendToSupplier('${safeSupId}', '${g.supplier_name}')" style="font-weight:700; box-shadow:0 2px 8px rgba(245, 158, 11, 0.3);" title="Gửi toàn bộ lệnh đang chờ và tùy chọn in phiếu gửi kèm">
                        ⚡ GỬI TOÀN BỘ (${pendingJobs.length} LỆNH)
                      </button>
                    ` : (pendingJobs.length === 0 ? `
                      <span class="badge badge-completed" style="padding:6px 12px; font-size:12px;">✅ Không có lệnh chờ gửi</span>
                    ` : '')}
                  </div>
                </div>

                <div class="table-responsive">
                  <table class="data-table" style="margin-bottom:0;">
                    <thead>
                      <tr>
                        <th style="width:38px; text-align:center;">
                          <input type="checkbox" onchange="App.toggleSelectGroupJobs('${safeSupId}', this.checked)" title="Chọn tất cả lệnh của xưởng này">
                        </th>
                        <th>Mã Đơn / Ngày</th>
                        <th>Tên Ấn Phẩm & Quy Cách</th>
                        <th style="text-align: center;">SL</th>
                        <th>File In</th>
                        <th>Hạn Giao</th>
                        <th class="col-cost-profit" style="${isSales ? 'display:none;' : ''} text-align: right;">Tiền Gia Công</th>
                        <th style="text-align: center;">Trạng Thái</th>
                        <th style="text-align: center;">Thao Tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${rowsHtml}
                    </tbody>
                  </table>
                </div>
              </div>
            `;
          }).join('');
        }
      }

      // 2. RENDER DẠNG BẢNG PHẲNG (FLAT)
      if (tbody) {
        if (!jobs || jobs.length === 0) {
          tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding:24px; color:var(--text-muted);">Không có lệnh chuyển qua xưởng nào phù hợp bộ lọc</td></tr>`;
        } else {
          tbody.innerHTML = jobs.map(j => {
            const fileHtml = j.file_url
              ? `<a href="${j.file_url}" target="_blank" style="color:var(--primary-light); text-decoration:none; font-weight:600;" title="Mở file in">🔗 Mở File In</a>`
              : `<span style="color:var(--text-dim); font-size:11.5px;">Chưa đính kèm</span>`;

            const deadlineText = j.delivery_deadline
              ? new Date(j.delivery_deadline).toLocaleDateString('vi-VN')
              : '<span style="color:var(--text-dim);">-</span>';

            const orderDate = j.order_created_at
              ? new Date(j.order_created_at).toLocaleDateString('vi-VN')
              : '';

            const badgeHtml = statusBadges[j.status] || `<span class="badge badge-draft">${j.status}</span>`;
            const isChecked = this.state.selectedJobIds.has(j.id);

            return `
              <tr>
                <td style="width:38px; text-align:center;">
                  <input type="checkbox" class="job-item-checkbox" value="${j.id}" ${isChecked ? 'checked' : ''} onchange="App.onJobItemCheckChange('${j.id}', this.checked)">
                </td>
                <td class="cell-nowrap">
                  <strong style="color:var(--primary-light);">${j.order_code}</strong>
                  <div style="font-size:11px; color:var(--text-dim);">${orderDate}</div>
                  <div style="font-size:11px; color:var(--text-muted); max-width: 130px;" class="cell-ellipsis" title="${j.customer_name || ''}">${j.customer_name || ''}</div>
                </td>
                <td style="min-width: 130px; max-width: 170px;" class="cell-wrap">
                  <strong style="color:${j.supplier_id ? 'var(--accent-amber)' : 'var(--accent-rose)'};">${j.supplier_name || '⚠️ Chưa gán xưởng'}</strong>
                  ${j.supplier_phone ? `<div style="font-size:11px; color:var(--text-dim);">📞 ${j.supplier_phone}</div>` : ''}
                </td>
                <td style="min-width: 180px; max-width:240px;" class="cell-wrap">
                  <strong>${j.item_name}</strong>
                  <div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">${j.specs || ''}</div>
                  ${j.imposition_info ? `<div style="font-size:11px; color:var(--primary-light); margin-top:2px;">📐 ${j.imposition_info}</div>` : ''}
                </td>
                <td style="text-align:center; font-weight:700;" class="cell-nowrap">
                  ${this.formatNumber(j.quantity)} <span style="font-size:11px; font-weight:normal; color:var(--text-dim);">${j.unit || ''}</span>
                </td>
                <td class="cell-nowrap">${fileHtml}</td>
                <td class="cell-nowrap" style="font-weight:500;">${deadlineText}</td>
                <td class="col-cost-profit cell-nowrap" style="${isSales ? 'display:none;' : ''} text-align:right; font-weight:600; color:var(--accent-amber);">
                  ${this.formatCurrency(j.total_cost)}
                </td>
                <td style="text-align:center;" class="cell-nowrap">${badgeHtml}</td>
                <td style="text-align:center;" class="cell-nowrap">
                  <div style="display:flex; gap:6px; justify-content:center; flex-wrap:wrap;">
                    ${j.status === 'PENDING' ? `
                      <button class="btn btn-accent btn-sm" onclick="App.sendJobToSupplier('${j.id}')" title="Gửi lệnh này cho xưởng in">🚀 Gửi Xưởng</button>
                    ` : (j.status === 'PRINTING' ? `
                      <button class="btn btn-primary btn-sm" onclick="App.updateSupplierJobStatus('${j.id}', 'DONE')" title="Đánh dấu xưởng đã sản xuất xong">✅ Đã Xong</button>
                    ` : `
                      <button class="btn btn-secondary btn-sm" onclick="App.updateSupplierJobStatus('${j.id}', 'PRINTING')" title="Chuyển lại về trạng thái đang in">↩️ Đang In</button>
                    `)}
                    <button class="btn btn-secondary btn-sm" onclick="App.printJobTicket('${j.order_id}')" title="In phiếu Lệnh xưởng">🖨️ Phiếu</button>
                  </div>
                </td>
              </tr>
            `;
          }).join('');
        }
      }

      this.updateSupplierJobsBatchBar();
    } catch (err) {
      console.error('Error loading supplier jobs:', err);
      if (groupedContainer) groupedContainer.innerHTML = `<div style="text-align:center; padding:20px; color:var(--accent-rose);">Lỗi khi tải danh sách lệnh in: ${err.message}</div>`;
      if (tbody) tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding:20px; color:var(--accent-rose);">Lỗi khi tải danh sách lệnh in: ${err.message}</td></tr>`;
    }
  },

  // Xử lý tick chọn checkbox từng item lệnh in
  onJobItemCheckChange(itemId, isChecked) {
    if (isChecked) {
      this.state.selectedJobIds.add(itemId);
    } else {
      this.state.selectedJobIds.delete(itemId);
    }
    this.updateSupplierJobsBatchBar();
  },

  // Chọn hoặc bỏ chọn toàn bộ trong bảng phẳng
  toggleSelectAllFlatJobs(isChecked) {
    (this.state.supplierJobs || []).forEach(j => {
      if (isChecked) this.state.selectedJobIds.add(j.id);
      else this.state.selectedJobIds.delete(j.id);
    });
    document.querySelectorAll('.job-item-checkbox').forEach(cb => { cb.checked = isChecked; });
    this.updateSupplierJobsBatchBar();
  },

  // Chọn hoặc bỏ chọn toàn bộ trong 1 nhóm xưởng
  toggleSelectGroupJobs(supplierId, isChecked) {
    (this.state.supplierJobs || []).forEach(j => {
      const sId = (j.supplier_id || 'unassigned').replace(/'/g, '');
      if (sId === supplierId) {
        if (isChecked) this.state.selectedJobIds.add(j.id);
        else this.state.selectedJobIds.delete(j.id);
      }
    });
    this.loadSupplierJobs();
  },

  // Xóa danh sách đã chọn
  clearSupplierJobsSelection() {
    this.state.selectedJobIds.clear();
    document.querySelectorAll('.job-item-checkbox').forEach(cb => { cb.checked = false; });
    const checkAllFlat = document.getElementById('check-all-flat-jobs');
    if (checkAllFlat) checkAllFlat.checked = false;
    this.updateSupplierJobsBatchBar();
  },

  // Cập nhật thanh Batch Bar
  updateSupplierJobsBatchBar() {
    const bar = document.getElementById('supplier-jobs-batch-bar');
    const countEl = document.getElementById('supplier-jobs-selected-count');
    const count = this.state.selectedJobIds.size;

    if (countEl) countEl.textContent = count;
    if (bar) {
      bar.style.display = count > 0 ? 'flex' : 'none';
    }
  },

  // Thực thi gán xưởng / gán & gửi xưởng hàng loạt
  async executeBatchAssign(sendNow = false) {
    const itemIds = Array.from(this.state.selectedJobIds);
    if (!itemIds.length) {
      alert('Vui lòng chọn ít nhất 1 lệnh in để thực hiện!');
      return;
    }

    const select = document.getElementById('batch-assign-supplier-select');
    const supplierId = select ? select.value : '';
    if (!supplierId) {
      alert('Vui lòng chọn xưởng in cần gán từ danh sách!');
      if (select) select.focus();
      return;
    }

    const supplierName = select.selectedOptions[0]?.text || 'Xưởng đã chọn';
    const actionText = sendNow ? 'GÁN VÀ GỬI XƯỞNG NGAY' : 'GÁN VÀO XƯỞNG';

    if (!confirm(`Xác nhận ${actionText} cho ${itemIds.length} lệnh in đã chọn sang [${supplierName}]?`)) {
      return;
    }

    try {
      const res = await fetch('/api/suppliers/jobs/batch-assign-and-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          item_ids: itemIds,
          supplier_id: supplierId,
          send_now: sendNow
        })
      });

      if (!res.ok) {
        if (res.status === 401) {
          alert('Phiên làm việc đã hết hạn. Vui lòng đăng nhập lại.');
          window.location.reload();
          return;
        }
        let errMessage = 'Lỗi thao tác hàng loạt';
        try {
          const errData = await res.json();
          errMessage = errData.error || errMessage;
        } catch (_) {
          const rawText = await res.text();
          if (rawText.includes('<!DOCTYPE')) {
            errMessage = 'Không thể kết nối đến máy chủ hoặc máy chủ đang khởi động lại (HTTP ' + res.status + '). Vui lòng thử lại sau vài giây.';
          } else {
            errMessage = rawText || errMessage;
          }
        }
        throw new Error(errMessage);
      }

      const data = await res.json();

      alert(`✅ Thành công! Đã ${sendNow ? 'gán và gửi' : 'gán'} ${data.count} lệnh in sang [${supplierName}].`);
      this.clearSupplierJobsSelection();
      await this.loadSupplierJobs();
      await this.loadSuppliers();
      this.loadDashboard();
      this.loadOrders();
    } catch (err) {
      alert('Lỗi: ' + err.message);
    }
  },

  async batchSendToSupplier(supplierId, supplierName) {
    if (!confirm(`Xác nhận GỬI 1 LẦN TOÀN BỘ các lệnh đang chờ cho xưởng [${supplierName}]?\n\nTất cả lệnh chờ sẽ chuyển sang trạng thái "Đang in xưởng" và đơn hàng sẽ được kích hoạt sản xuất.`)) {
      return;
    }

    try {
      const res = await fetch('/api/suppliers/jobs/batch-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ supplier_id: supplierId })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi gửi xưởng hàng loạt');

      const shouldPrint = confirm(`✅ Đã gửi thành công ${data.count} lệnh in cho xưởng [${supplierName}]!\n\nBạn có muốn IN PHIẾU GỬI XƯỞNG TỔNG HỢP (Job Ticket gôm nhiều món) cho xưởng ngay bây giờ không?`);
      if (shouldPrint) {
        this.printSupplierBatchTicket(supplierId, supplierName, 'ALL');
      }

      await this.loadSuppliers();
      this.loadDashboard();
      this.loadOrders();
    } catch (err) {
      alert('Lỗi: ' + err.message);
    }
  },

  async printSupplierBatchTicket(supplierId, supplierName, filterStatus = 'ALL') {
    let items = (this.state.supplierJobs || []).filter(j => j.supplier_id === supplierId);
    if (filterStatus && filterStatus !== 'ALL') {
      items = items.filter(j => j.status === filterStatus);
    }
    if (items.length === 0) {
      alert(`Không có món hàng nào của xưởng [${supplierName}] để in phiếu!`);
      return;
    }

    const supplier = (this.state.suppliers || []).find(s => s.id === supplierId) || {};
    const printable = document.getElementById('printable-area');
    if (!printable) return;

    const S = await this.getPrintSettings();
    const C = S.primary_color || '#0284c7';
    const totalQty = items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
    const totalCost = items.reduce((sum, it) => sum + (Number(it.total_cost) || 0), 0);
    const isSales = (this.state.currentRole === 'SALES');

    // Gom danh sách mã đơn
    const uniqueOrders = Array.from(new Set(items.map(it => it.order_code))).filter(Boolean);

    printable.innerHTML = `
      <div class="print-header" style="border-bottom-color:${C};">
        <div class="print-logo-box">
          <img src="/assets/logo.png" style="height:50px;" alt="In Tia Chớp" onerror="this.style.display='none'">
          <div>
            <h2 style="font-size:15pt; color:${C}; margin:0;">PHIẾU ĐIỀU PHỐI & LỆNH GỬI XƯỞNG IN</h2>
            <div style="font-size:9.5pt; color:#555; font-weight:600;">(BẢNG TỔNG HỢP GIA CÔNG GÔM NHIỀU MÓN THEO XƯỞNG)</div>
          </div>
        </div>
        <div class="print-company-info" style="font-size:9pt; line-height:1.5;">
          <div>Xưởng Nhận: <strong style="font-size:11pt; color:#0f172a;">${supplierName}</strong></div>
          ${supplier.phone ? `<div>SĐT Liên Hệ: <strong>${supplier.phone}</strong></div>` : ''}
          ${supplier.address ? `<div>Địa Chỉ Xưởng: ${supplier.address}</div>` : ''}
          <div>Ngày Xuất Phiếu: <strong>${new Date().toLocaleDateString('vi-VN')} ${new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</strong></div>
          <div>Số Lượng Món: <strong>${items.length} hạng mục</strong> | Đơn liên quan: <strong>${uniqueOrders.join(', ')}</strong></div>
        </div>
      </div>

      <table class="print-table" style="margin-top:14px;">
        <thead>
          <tr style="background:#f1f5f9;">
            <th style="width:30px; text-align:center;">STT</th>
            <th style="width:110px;">Mã Đơn / Khách</th>
            <th>Tên Ấn Phẩm & Quy Cách Kỹ Thuật</th>
            <th style="width:65px; text-align:center;">Số Lượng</th>
            <th style="width:50px; text-align:center;">ĐVT</th>
            <th style="width:85px; text-align:center;">Hạn Giao</th>
            <th>File Thiết Kế & Bình Bài</th>
            ${!isSales ? `<th style="width:90px; text-align:right;">Tiền GC (đ)</th>` : ''}
          </tr>
        </thead>
        <tbody>
          ${items.map((it, idx) => `
            <tr>
              <td style="text-align:center; font-weight:600;">${idx + 1}</td>
              <td>
                <strong style="color:#0284c7;">${it.order_code}</strong>
                <div style="font-size:8.5pt; color:#555; margin-top:2px;">${it.customer_name || ''}</div>
              </td>
              <td>
                <strong style="font-size:10.5pt; color:#111;">${it.item_name}</strong>
                <div style="font-size:9pt; color:#333; margin-top:3px; line-height:1.35;">${it.specs || 'In chuẩn'}</div>
                ${it.imposition_info ? `<div style="font-size:8.5pt; color:#0284c7; margin-top:2px; font-weight:600;">📐 ${it.imposition_info}</div>` : ''}
              </td>
              <td style="text-align:center; font-weight:bold; font-size:11pt;">${this.formatNumber(it.quantity)}</td>
              <td style="text-align:center; font-size:9pt;">${it.unit || ''}</td>
              <td style="text-align:center; font-size:9pt; font-weight:600; color:#b45309;">
                ${it.delivery_deadline ? new Date(it.delivery_deadline).toLocaleDateString('vi-VN') : 'Hỏa tốc'}
              </td>
              <td style="font-size:9pt; word-break:break-all;">
                ${it.file_url ? `<div>Link file: <strong>${it.file_url}</strong></div>` : '<div>File chuyển qua Zalo/Drive</div>'}
              </td>
              ${!isSales ? `
                <td style="text-align:right; font-weight:bold; color:#333;">
                  ${this.formatNumber(it.total_cost)}
                </td>
              ` : ''}
            </tr>
          `).join('')}
          <tr style="background:#f8fafc; font-weight:bold;">
            <td colspan="3" style="text-align:right; font-size:10pt;">TỔNG CỘNG (${items.length} MÓN):</td>
            <td style="text-align:center; font-size:11pt; color:#0284c7;">${this.formatNumber(totalQty)}</td>
            <td colspan="3"></td>
            ${!isSales ? `
              <td style="text-align:right; font-size:11pt; color:#b45309;">
                ${this.formatNumber(totalCost)} đ
              </td>
            ` : ''}
          </tr>
        </tbody>
      </table>

      <div style="margin-top:16px; border:1px solid #cbd5e1; border-radius:4px; padding:10px 12px; font-size:9pt; background:#f8fafc; line-height:1.5;">
        <strong style="color:#0f172a;">Yêu cầu kỹ thuật & chất lượng từ Tia Chớp:</strong>
        ${((S.job_ticket_requirements || (window.Admin && Admin.settings && Admin.settings.job_ticket_requirements) || '')).split('\n').filter(Boolean).map((l, i) => `<div>${i + 1}. ${l}</div>`).join('')}
        <div style="margin-top:4px; color:#64748b; font-style:italic;">* Xưởng vui lòng kiểm tra file in, kiểm tra màu sắc bản in mẫu và bàn giao đúng tiến độ cam kết.</div>
      </div>

      <div class="print-signatures" style="margin-top:24px;">
        <div class="sig-col" style="text-align:center;">
          <strong>ĐIỀU PHỐI SẢN XUẤT (TIA CHỚP)</strong>
          <div style="font-size:8.5pt; color:#777; margin-top:4px;">(Ký & bàn giao file/vật tư)</div>
          <div style="font-size:9.5pt; color:#333; margin-top:50px; font-weight:600;">Dương Trần</div>
        </div>
        <div class="sig-col" style="text-align:center;">
          <strong>ĐẠI DIỆN XƯỞNG IN (${supplierName.toUpperCase()})</strong>
          <div style="font-size:8.5pt; color:#777; margin-top:4px;">(Ký nhận lệnh in & xác nhận tiến độ)</div>
          <div style="font-size:9pt; color:#999; margin-top:50px;">...................................................</div>
        </div>
      </div>
    `;

    window.print();
  },


  async sendJobToSupplier(itemId) {
    // Tìm thông tin item để kiểm tra xem đã có xưởng chưa
    const job = (this.state.supplierJobs || []).find(j => j.id === itemId);
    if (job && !job.supplier_id) {
      alert('Ấn phẩm này chưa được gán xưởng gia công! Vui lòng sửa đơn hàng để chọn xưởng trước khi gửi.');
      return;
    }
    if (!confirm('Xác nhận GỬI XƯỞNG cho lệnh in này? (Trạng thái sẽ chuyển sang Đang in xưởng)')) return;
    try {
      const res = await fetch(`/api/suppliers/jobs/${itemId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'PRINTING' })
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Lỗi gửi xưởng');
      }
      alert('Đã gửi lệnh qua xưởng in thành công!');
      await this.loadSupplierJobs();
      await this.loadSuppliers();
      this.loadDashboard();
      this.loadOrders();
    } catch (err) {
      alert('Lỗi: ' + err.message);
    }
  },

  async updateSupplierJobStatus(itemId, newStatus) {
    try {
      const res = await fetch(`/api/suppliers/jobs/${itemId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus })
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Lỗi cập nhật');
      }
      await this.loadSuppliers();
      this.loadDashboard();
      this.loadOrders();
    } catch (err) {
      alert('Lỗi: ' + err.message);
    }
  },

  openNewSupplierModal() {
    const t = document.getElementById('modal-supplier-title');
    if (t) t.textContent = '+ Thêm Xưởng In / Nhà Cung Cấp Mới';
    const setV = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setV('sup-id', '');
    setV('sup-name', '');
    setV('sup-phone', '');
    setV('sup-specs', '');
    setV('sup-address', '');
    setV('sup-bank', '');
    setV('sup-pricing-group', 'ALL');
    setV('sup-cost-diff-pct', '0');
    setV('sup-lead-days', '2');
    const vatEl = document.getElementById('sup-vat-supported');
    if (vatEl) vatEl.checked = true;
    document.getElementById('modal-supplier').classList.add('active');
  },

  editSupplier(supplierId) {
    const s = (this.state.suppliers || []).find(x => x.id === supplierId);
    if (!s) return;
    const t = document.getElementById('modal-supplier-title');
    if (t) t.textContent = `✏️ Sửa Xưởng & Báo Giá — ${s.name}`;
    const setV = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    const diffPct = Math.round(((Number(s.cost_factor ?? 1.0) - 1) * 1000)) / 10;
    setV('sup-id', s.id);
    setV('sup-name', s.name || '');
    setV('sup-phone', s.phone || '');
    setV('sup-specs', s.specialties || '');
    setV('sup-address', s.address || '');
    setV('sup-bank', s.bank_info || '');
    setV('sup-pricing-group', s.pricing_group || 'ALL');
    setV('sup-cost-diff-pct', String(diffPct));
    setV('sup-lead-days', String(Number(s.default_lead_days) || 2));
    const vatEl = document.getElementById('sup-vat-supported');
    if (vatEl) vatEl.checked = !!s.vat_supported;
    document.getElementById('modal-supplier').classList.add('active');
  },

  async saveSupplier() {
    const id = (document.getElementById('sup-id')?.value || '').trim();
    const name = (document.getElementById('sup-name')?.value || '').trim();
    if (!name) {
      if (this.toast) this.toast('Vui lòng nhập tên xưởng in!', 'warning');
      else alert('Vui lòng nhập tên xưởng in!');
      return;
    }
    const phone = document.getElementById('sup-phone')?.value || '';
    const specialties = document.getElementById('sup-specs')?.value || '';
    const address = document.getElementById('sup-address')?.value || '';
    const bank_info = document.getElementById('sup-bank')?.value || '';
    const pricing_group = document.getElementById('sup-pricing-group')?.value || 'ALL';
    const diffPct = parseFloat(document.getElementById('sup-cost-diff-pct')?.value || '0') || 0;
    const cost_factor = Math.max(0.3, Math.min(3.0, Math.round((1 + diffPct / 100) * 1000) / 1000));
    const default_lead_days = parseInt(document.getElementById('sup-lead-days')?.value || '2', 10) || 2;
    const vat_supported = document.getElementById('sup-vat-supported')?.checked ? 1 : 0;

    try {
      const url = id ? `/api/suppliers/${encodeURIComponent(id)}` : '/api/suppliers';
      const method = id ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, phone, specialties, address, bank_info, vat_supported, pricing_group, cost_factor, default_lead_days })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu xưởng');
      this.closeModals();
      await this.loadSuppliers();
      if (this.populatePricingSupplierSelect) this.populatePricingSupplierSelect(data.id || id);
      if (this.state.activeTab === 'pricing' && this.triggerPricingCalculation) this.triggerPricingCalculation();
      if (this.toast) this.toast(id ? `✅ Đã cập nhật xưởng "${name}"` : `✅ Đã thêm xưởng "${name}" thành công!`, 'success');
    } catch (err) {
      if (this.toast) this.toast('❌ ' + err.message, 'error');
      else alert('Lỗi lưu xưởng: ' + err.message);
    }
  },

  async deleteSupplier(supplierId, supplierName) {
    if (!confirm(`Bạn có chắc muốn xóa xưởng "${supplierName}"?\n(Toàn bộ bảng giá import riêng của xưởng này cũng sẽ bị xóa)`)) return;
    try {
      let res = await fetch(`/api/suppliers/${encodeURIComponent(supplierId)}`, { method: 'DELETE' });
      let data = await res.json();
      if (res.status === 409 && data.has_jobs) {
        if (!confirm(`⚠️ ${data.error}\n\nNhấn OK để tiếp tục xóa xưởng "${supplierName}" (các đơn hàng cũ vẫn được giữ nguyên).`)) return;
        res = await fetch(`/api/suppliers/${encodeURIComponent(supplierId)}?force=1`, { method: 'DELETE' });
        data = await res.json();
      }
      if (!res.ok) throw new Error(data.error || 'Lỗi xóa xưởng');
      if (this.toast) this.toast(`🗑️ Đã xóa xưởng "${data.deleted_name || supplierName}" thành công!`, 'success');
      await this.loadSuppliers();
      if (this.populatePricingSupplierSelect) this.populatePricingSupplierSelect('');
      if (this.state.activeTab === 'pricing' && this.triggerPricingCalculation) this.triggerPricingCalculation();
    } catch (err) {
      if (this.toast) this.toast('❌ ' + err.message, 'error');
      else alert('❌ ' + err.message);
    }
  },

  async openSupplierPriceImportModal(supplierId, supplierName) {
    document.getElementById('sup-prices-supplier-id').value = supplierId;
    document.getElementById('modal-sup-prices-title').textContent = `📥 Import Thông Minh Bảng Giá — ${supplierName || 'Xưởng In'}`;
    const fb = document.getElementById('sup-prices-feedback');
    if (fb) fb.textContent = '';
    const fi = document.getElementById('sup-prices-file-input');
    if (fi) fi.value = '';
    const ui = document.getElementById('sup-prices-url-input');
    if (ui) ui.value = '';
    this._previewedSupplierPrices = null;
    this.cancelSupplierPricePreview();
    this.setSupplierImportSource('file');
    document.getElementById('modal-supplier-prices').classList.add('active');
    await this.loadSupplierPriceItems(supplierId);
  },

  setSupplierImportSource(src) {
    this._supImportSource = src === 'url' ? 'url' : 'file';
    const isUrl = this._supImportSource === 'url';
    const pFile = document.getElementById('sup-import-pane-file');
    const pUrl = document.getElementById('sup-import-pane-url');
    const bFile = document.getElementById('btn-sup-src-file');
    const bUrl = document.getElementById('btn-sup-src-url');
    if (pFile) pFile.style.display = isUrl ? 'none' : 'block';
    if (pUrl) pUrl.style.display = isUrl ? 'block' : 'none';
    if (bFile) bFile.className = isUrl ? 'btn btn-secondary btn-sm' : 'btn btn-primary btn-sm';
    if (bUrl) bUrl.className = isUrl ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm';
  },

  cancelSupplierPricePreview() {
    this._previewedSupplierPrices = null;
    const box = document.getElementById('sup-prices-preview-box');
    if (box) box.style.display = 'none';
  },

  downloadSupplierPriceTemplate() {
    const supId = document.getElementById('sup-prices-supplier-id')?.value;
    if (!supId) return;
    window.open(`/api/suppliers/${encodeURIComponent(supId)}/prices/template`, '_blank');
  },

  async loadSupplierPriceItems(supplierId) {
    const tbody = document.getElementById('sup-prices-tbody');
    const cntEl = document.getElementById('sup-prices-count');
    if (!tbody) return;
    try {
      const res = await fetch(`/api/suppliers/${encodeURIComponent(supplierId)}/prices`);
      const items = await res.json();
      if (!res.ok) throw new Error(items.error || 'Lỗi tải bảng giá');
      if (cntEl) cntEl.textContent = Array.isArray(items) ? items.length : 0;
      if (!Array.isArray(items) || !items.length) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:18px; color:var(--text-muted);">Chưa có dòng giá riêng nào. Hãy chọn file Excel/CSV hoặc dán Link bảng giá ở trên.</td></tr>';
        return;
      }
      const pTypes = { UNIT: 'Đơn giá × SL', LOT: 'Trọn lô', M2: 'Theo m²' };
      tbody.innerHTML = items.map(it => `
        <tr>
          <td><span class="badge badge-draft" style="font-size:10.5px;">${this.escapeHtml(it.group_code || 'ALL')}</span></td>
          <td>
            <strong>${this.escapeHtml(it.item_name)}</strong>
            ${it.notes ? `<div style="font-size:11px; color:var(--text-dim);">${this.escapeHtml(it.notes)}</div>` : ''}
          </td>
          <td style="font-size:11.5px;">${this.escapeHtml([it.size_mm, it.paper_or_material].filter(Boolean).join(' • ') || '—')}</td>
          <td class="cell-nowrap" style="font-size:11.5px;">${Number(it.min_qty || 1).toLocaleString('vi-VN')} – ${Number(it.max_qty) >= 99999999 ? '∞' : Number(it.max_qty).toLocaleString('vi-VN')} ${this.escapeHtml(it.unit || '')}</td>
          <td style="font-size:11.5px;">${pTypes[it.price_type] || it.price_type}</td>
          <td class="cell-nowrap" style="text-align:right;">
            <div style="display:inline-flex; align-items:center; gap:4px;">
              <input type="number" id="spi-cost-${this.escapeHtml(it.id)}" value="${Math.round(Number(it.unit_cost) || 0)}" min="1" step="1000"
                class="form-control form-control-sm" style="width:108px; text-align:right; font-weight:800; color:var(--accent-amber); padding:2px 6px;"
                onkeydown="if(event.key==='Enter'){event.preventDefault();App.updateSupplierPriceItem('${this.escapeHtml(supplierId)}','${this.escapeHtml(it.id)}');}">
              <button type="button" class="btn btn-primary btn-sm" style="padding:2px 6px; font-size:11px;" title="Lưu giá mới"
                onclick="App.updateSupplierPriceItem('${this.escapeHtml(supplierId)}','${this.escapeHtml(it.id)}')">💾</button>
            </div>
          </td>
          <td style="text-align:center;">
            <button type="button" class="btn btn-secondary btn-sm" style="padding:2px 6px;" onclick="App.deleteSupplierPriceItem('${this.escapeHtml(supplierId)}', '${this.escapeHtml(it.id)}')">✕</button>
          </td>
        </tr>
      `).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" style="color:var(--accent-rose);">Lỗi: ${this.escapeHtml(err.message)}</td></tr>`;
    }
  },

  async runSupplierPriceImport(previewOnly) {
    const supId = document.getElementById('sup-prices-supplier-id')?.value;
    const fb = document.getElementById('sup-prices-feedback');
    const useAi = !!document.getElementById('sup-prices-use-ai')?.checked;
    const replaceAll = !!document.getElementById('sup-prices-replace-all')?.checked;
    const isUrl = this._supImportSource === 'url';

    if (!supId) return;
    const payload = { use_ai: useAi, replace_all: replaceAll, preview_only: !!previewOnly };

    try {
      if (isUrl) {
        const url = (document.getElementById('sup-prices-url-input')?.value || '').trim();
        if (!url) {
          if (fb) { fb.style.color = '#fbbf24'; fb.textContent = '⚠️ Vui lòng dán Link trang web / Google Sheets / Google Drive trước.'; }
          return;
        }
        payload.url = url;
      } else {
        const file = document.getElementById('sup-prices-file-input')?.files?.[0];
        if (!file) {
          if (fb) { fb.style.color = '#fbbf24'; fb.textContent = '⚠️ Vui lòng chọn file Excel (.xlsx) hoặc CSV trước.'; }
          return;
        }
        payload.filename = file.name;
        payload.file_base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('Không đọc được file'));
          reader.readAsDataURL(file);
        });
      }

      if (fb) {
        fb.style.color = '#38bdf8';
        fb.textContent = isUrl
          ? '⏳ Đang tải nội dung từ Link và bóc tách bảng giá thông minh...'
          : '⏳ Đang đọc file bảng giá và bóc tách dữ liệu...';
      }

      const res = await fetch(`/api/suppliers/${encodeURIComponent(supId)}/prices/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Import thất bại');

      if (previewOnly) {
        this._previewedSupplierPrices = data.items || [];
        const pBox = document.getElementById('sup-prices-preview-box');
        const pTitle = document.getElementById('sup-prices-preview-title');
        const pTbody = document.getElementById('sup-prices-preview-tbody');
        const pTypes = { UNIT: 'Đơn giá', LOT: 'Trọn lô', M2: 'Theo m²' };
        if (pTitle) pTitle.textContent = `👁️ Đã đọc được ${data.count} dòng giá (${data.method === 'AI_SMART' ? '✨ AI Thông Minh' : '📊 Tự động nhận diện cột'})`;
        if (pTbody) {
          pTbody.innerHTML = (data.items || []).map(it => `
            <tr>
              <td><span class="badge badge-draft" style="font-size:10px;">${this.escapeHtml(it.group_code || 'ALL')}</span></td>
              <td><strong>${this.escapeHtml(it.item_name)}</strong></td>
              <td style="font-size:11px;">${this.escapeHtml([it.size_mm, it.paper_or_material].filter(Boolean).join(' • ') || '—')}</td>
              <td class="cell-nowrap" style="font-size:11px;">${Number(it.min_qty || 1).toLocaleString('vi-VN')}–${Number(it.max_qty) >= 99999999 ? '∞' : Number(it.max_qty).toLocaleString('vi-VN')} ${this.escapeHtml(it.unit || '')}</td>
              <td style="font-size:11px;">${pTypes[it.price_type] || it.price_type}</td>
              <td class="cell-nowrap" style="text-align:right; font-weight:700; color:#fbbf24;">${this.formatCurrency(it.unit_cost)}</td>
            </tr>`).join('');
        }
        if (pBox) pBox.style.display = 'block';
        if (fb) { fb.style.color = '#4ade80'; fb.textContent = `✅ Đọc thành công ${data.count} dòng! Kiểm tra bảng xem trước bên dưới rồi bấm "💾 Xác Nhận Lưu Bảng Giá Này".`; }
        return;
      }

      const msg = `✅ Đã import thành công ${data.imported_count} dòng giá cho xưởng "${data.supplier_name}" (${data.method === 'AI_SMART' ? 'AI đọc thông minh' : 'Tự động'})!`;
      if (fb) { fb.style.color = '#4ade80'; fb.textContent = msg; }
      if (this.toast) this.toast(msg, 'success');
      this.cancelSupplierPricePreview();
      await this.loadSupplierPriceItems(supId);
      await this.loadSuppliers();
      if (this.state.activeTab === 'pricing' && this.triggerPricingCalculation) this.triggerPricingCalculation();
    } catch (err) {
      if (fb) { fb.style.color = '#f87171'; fb.textContent = '❌ ' + err.message; }
    }
  },

  async confirmSavePreviewedPrices() {
    const supId = document.getElementById('sup-prices-supplier-id')?.value;
    const fb = document.getElementById('sup-prices-feedback');
    const replaceAll = !!document.getElementById('sup-prices-replace-all')?.checked;
    if (!supId || !Array.isArray(this._previewedSupplierPrices) || !this._previewedSupplierPrices.length) return;
    try {
      const res = await fetch(`/api/suppliers/${encodeURIComponent(supId)}/prices/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: this._previewedSupplierPrices, replace_all: replaceAll })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu bảng giá');
      const msg = `✅ Đã lưu ${data.imported_count} dòng bảng giá cho xưởng "${data.supplier_name}"!`;
      if (fb) { fb.style.color = '#4ade80'; fb.textContent = msg; }
      if (this.toast) this.toast(msg, 'success');
      this.cancelSupplierPricePreview();
      await this.loadSupplierPriceItems(supId);
      await this.loadSuppliers();
      if (this.state.activeTab === 'pricing' && this.triggerPricingCalculation) this.triggerPricingCalculation();
    } catch (err) {
      if (fb) { fb.style.color = '#f87171'; fb.textContent = '❌ ' + err.message; }
    }
  },

  async updateSupplierPriceItem(supId, itemId) {
    const inp = document.getElementById(`spi-cost-${itemId}`);
    const unit_cost = Math.round(Number(inp?.value) || 0);
    if (unit_cost <= 0) {
      if (this.toast) this.toast('Giá vốn phải lớn hơn 0!', 'warning');
      return;
    }
    try {
      const res = await fetch(`/api/suppliers/${encodeURIComponent(supId)}/prices/${encodeURIComponent(itemId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ unit_cost })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi cập nhật giá');
      if (this.toast) this.toast(`✅ Đã cập nhật giá vốn: ${this.formatCurrency(data.unit_cost)}`, 'success');
      if (this.state.activeTab === 'pricing' && this.triggerPricingCalculation) this.triggerPricingCalculation();
    } catch (err) {
      if (this.toast) this.toast('❌ ' + err.message, 'error');
    }
  },

  async deleteSupplierPriceItem(supId, itemId) {
    try {
      await fetch(`/api/suppliers/${encodeURIComponent(supId)}/prices/${encodeURIComponent(itemId)}`, { method: 'DELETE' });
      await this.loadSupplierPriceItems(supId);
      await this.loadSuppliers();
    } catch (_) {}
  },

  async clearAllSupplierPrices() {
    const supId = document.getElementById('sup-prices-supplier-id')?.value;
    if (!supId || !confirm('Xóa toàn bộ dòng giá đã import của xưởng này? (Xưởng sẽ quay lại tính theo hệ số %)')) return;
    try {
      await fetch(`/api/suppliers/${encodeURIComponent(supId)}/prices`, { method: 'DELETE' });
      await this.loadSupplierPriceItems(supId);
      await this.loadSuppliers();
      if (this.toast) this.toast('🗑️ Đã xóa bảng giá import của xưởng', 'success');
    } catch (_) {}
  }
});
