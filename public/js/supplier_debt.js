// public/js/supplier_debt.js - Quản Lý & Đối Soát Công Nợ Xưởng Gia Công (AP)
window.SupplierDebt = {
  activeSub: 'customer',
  activeSupplierId: null,
  activeDetail: null,
  selectedItemIds: new Set(),
  suppliersCache: [],
  stCandidateItems: [],
  stSelectedIds: new Set(),

  esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },

  money(n) {
    return Math.round(Number(n) || 0).toLocaleString('vi-VN') + ' đ';
  },

  fmtDate(d) {
    if (!d) return '';
    const s = String(d).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.split('-').reverse().join('/') : s;
  },

  switchFinanceSub(sub) {
    this.activeSub = sub === 'supplier' ? 'supplier' : 'customer';
    document.getElementById('btn-fin-sub-customer')?.classList.toggle('active', this.activeSub === 'customer');
    document.getElementById('btn-fin-sub-supplier')?.classList.toggle('active', this.activeSub === 'supplier');
    const cEl = document.getElementById('finance-sub-customer');
    const sEl = document.getElementById('finance-sub-supplier');
    if (cEl) cEl.style.display = this.activeSub === 'customer' ? '' : 'none';
    if (sEl) sEl.style.display = this.activeSub === 'supplier' ? '' : 'none';
    if (this.activeSub === 'supplier') {
      this.loadSummary();
      this.loadStatements();
    }
  },

  getDateParams() {
    const p = new URLSearchParams();
    const from = document.getElementById('sd-filter-from')?.value || '';
    const to = document.getElementById('sd-filter-to')?.value || '';
    if (from) p.set('from', from);
    if (to) p.set('to', to);
    return p;
  },

  clearDateFilter() {
    const f = document.getElementById('sd-filter-from');
    const t = document.getElementById('sd-filter-to');
    if (f) f.value = '';
    if (t) t.value = '';
    this.loadSummary();
  },

  async loadSummary() {
    const tbody = document.getElementById('sd-summary-tbody');
    if (!tbody) return;
    try {
      const p = this.getDateParams();
      const res = await fetch(`/api/supplier-debt/summary?${p.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tải công nợ xưởng');

      const k = data.kpi || {};
      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      setTxt('sd-kpi-payable', this.money(k.total_payable));
      setTxt('sd-kpi-paid', this.money(k.total_paid));
      setTxt('sd-kpi-remaining', this.money(k.total_remaining));
      setTxt('sd-kpi-unreconciled', `${k.total_unreconciled || 0} mục${k.total_discrepancy ? ` (${k.total_discrepancy} lệch)` : ''}`);

      const rows = data.suppliers || [];
      this.suppliersCache = rows;
      this.populateSupplierSelects(rows);
      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:24px; color:var(--text-muted);">Chưa có xưởng gia công nào.</td></tr>';
        return;
      }

      const qs = p.toString();
      tbody.innerHTML = rows.map(s => {
        const activeStyle = this.activeSupplierId === s.id ? 'background:rgba(14,165,233,0.12);' : '';
        const diffHtml = s.diff_total !== 0
          ? `<div style="font-size:11px; color:${s.diff_total > 0 ? 'var(--accent-rose)' : 'var(--accent-green)'};">Lệch ERP: ${s.diff_total > 0 ? '+' : ''}${this.money(s.diff_total)}</div>`
          : '';
        const recBadges = [
          s.unreconciled_count > 0 ? `<span class="badge badge-partial" style="font-size:10.5px;">${s.unreconciled_count} chưa đối soát</span>` : '',
          s.discrepancy_count > 0 ? `<span class="badge badge-unpaid" style="font-size:10.5px;">${s.discrepancy_count} lệch giá</span>` : '',
          (s.unreconciled_count === 0 && s.discrepancy_count === 0 && s.items_count > 0) ? '<span class="badge badge-paid" style="font-size:10.5px;">✓ Đã khớp hết</span>' : ''
        ].filter(Boolean).join(' ');

        return `
          <tr style="${activeStyle}">
            <td>
              <strong>${this.esc(s.name)}</strong>
              <div style="font-size:11px; color:var(--text-muted);">${this.esc(s.specialty || '')}${s.phone ? ' • ' + this.esc(s.phone) : ''}</div>
            </td>
            <td style="text-align:center;">
              <strong>${s.items_count} lệnh</strong>
              <div style="margin-top:3px;">${recBadges || '<span style="font-size:11px; color:var(--text-dim);">—</span>'}</div>
            </td>
            <td style="text-align:right; font-weight:600;">
              ${this.money(s.effective_total)}
              ${diffHtml}
            </td>
            <td style="text-align:right; color:var(--accent-green); font-weight:600;">
              ${this.money(s.paid_total)}
              ${s.payments_count > 0 ? `<div style="font-size:10.5px; color:var(--text-dim);">${s.payments_count} lần trả</div>` : ''}
            </td>
            <td style="text-align:right; font-weight:800; font-size:13.5px; color:${s.remaining_debt > 0 ? 'var(--accent-rose)' : 'var(--accent-green)'};">
              ${this.money(s.remaining_debt)}
            </td>
            <td class="cell-nowrap">
              <div style="display:flex; gap:5px; flex-wrap:wrap; justify-content:center;">
                <button class="btn btn-primary btn-sm" onclick="SupplierDebt.openDetail('${s.id}')" title="Xem lệnh in & đối soát từng mục">🔍 Đối Soát</button>
                <button class="btn btn-accent btn-sm" onclick="SupplierDebt.openAutoReconcileModal('${s.id}', '${this.esc(s.name).replace(/'/g, "\\'")}')" title="Tải file Excel / Ảnh / PDF hoặc dán bảng kê xưởng để tự động dò khớp">🤖 Dò Nhanh</button>
                <button class="btn btn-secondary btn-sm" style="color:var(--accent-green);" onclick="SupplierDebt.openPayModal('${s.id}', '${this.esc(s.name).replace(/'/g, "\\'")}', ${Math.max(0, s.remaining_debt)})" title="Ghi nhận thanh toán cho xưởng">💳 Trả Nợ</button>
                <button class="btn btn-secondary btn-sm" onclick="window.open('/api/supplier-debt/${s.id}/export?format=html&${qs}','_blank')" title="In / Lưu PDF Phiếu Đối Soát">🖨️ PDF</button>
                <button class="btn btn-secondary btn-sm" onclick="window.location.href='/api/supplier-debt/${s.id}/export?format=xlsx&${qs}'" title="Tải file Excel đối soát">📊 Excel</button>
              </div>
            </td>
          </tr>`;
      }).join('');

      if (this.activeSupplierId) {
        this.openDetail(this.activeSupplierId, true);
      }
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--accent-rose); padding:18px;">❌ ${this.esc(err.message)}</td></tr>`;
    }
  },

  async openDetail(supplierId, silentScroll = false) {
    this.activeSupplierId = supplierId;
    this.selectedItemIds.clear();
    const card = document.getElementById('sd-detail-card');
    if (card) card.style.display = '';
    const tbody = document.getElementById('sd-detail-tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:20px; color:var(--text-muted);">⏳ Đang tải chi tiết đối soát...</td></tr>';

    try {
      const p = this.getDateParams();
      const recFilter = document.getElementById('sd-detail-rec-filter')?.value || 'NEED_RECONCILE';
      if (recFilter) p.set('reconcile_status', recFilter);

      const res = await fetch(`/api/supplier-debt/${encodeURIComponent(supplierId)}/detail?${p.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tải chi tiết xưởng');
      this.activeDetail = data;

      const sup = data.supplier;
      const sum = data.summary;
      document.getElementById('sd-detail-title').textContent = `🔍 Đối Soát Công Nợ Xưởng: ${sup.name}`;
      document.getElementById('sd-detail-sub').innerHTML = `
        Phải trả: <strong>${this.money(sum.effective_total)}</strong> •
        Đã thanh toán: <strong style="color:var(--accent-green);">${this.money(sum.paid_total)}</strong> •
        Còn nợ xưởng: <strong style="color:${sum.remaining_debt > 0 ? 'var(--accent-rose)' : 'var(--accent-green)'};">${this.money(sum.remaining_debt)}</strong>
      `;

      const items = data.items || [];
      if (!items.length) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:20px; color:var(--text-muted);">Không có lệnh in nào phù hợp bộ lọc.</td></tr>';
      } else {
        tbody.innerHTML = items.map(it => {
          const stBadge = it.reconcile_status === 'MATCHED'
            ? '<span class="badge badge-paid">✓ Đã khớp</span>'
            : (it.reconcile_status === 'DISCREPANCY'
              ? '<span class="badge badge-unpaid">⚠ Lệch giá</span>'
              : '<span class="badge badge-draft">Chưa đối soát</span>');
          const diffTxt = it.diff_cost === 0
            ? '<span style="color:var(--text-dim);">0 đ</span>'
            : `<span style="font-weight:700; color:${it.diff_cost > 0 ? 'var(--accent-rose)' : 'var(--accent-green)'};">${it.diff_cost > 0 ? '+' : ''}${this.money(it.diff_cost)}</span>`;
          return `
            <tr>
              <td style="text-align:center;">
                <input type="checkbox" class="sd-item-chk" value="${it.id}" onchange="SupplierDebt.toggleItemSelect('${it.id}', this.checked)">
              </td>
              <td class="cell-nowrap">
                <strong style="color:var(--primary-light);">${this.esc(it.order_code)}</strong>
                <div style="font-size:11px; color:var(--text-dim);">${this.fmtDate(it.order_date)}</div>
              </td>
              <td>
                <strong>${this.esc(it.item_name)}</strong>
                <div style="font-size:11px; color:var(--text-muted);">${it.quantity} ${this.esc(it.unit || '')}${it.customer_name ? ' • KH: ' + this.esc(it.customer_name) : ''}</div>
              </td>
              <td style="text-align:right; font-weight:600;">${this.money(it.total_cost)}</td>
              <td style="width:130px;">
                <input type="number" class="form-control form-control-sm" id="sd-act-${it.id}" value="${it.effective_cost}" min="0" step="1000" style="text-align:right; font-weight:700; padding:4px 6px;">
              </td>
              <td style="text-align:right;">${diffTxt}</td>
              <td>
                <div>${stBadge}</div>
                <input type="text" class="form-control form-control-sm" id="sd-note-${it.id}" value="${this.esc(it.reconcile_note || '')}" placeholder="Ghi chú đối soát..." style="margin-top:4px; font-size:11.5px; padding:3px 6px;">
              </td>
              <td style="text-align:center;" class="cell-nowrap">
                <button class="btn btn-primary btn-sm" style="padding:4px 8px;" onclick="SupplierDebt.saveSingleReconcile('${it.id}')" title="Lưu giá đối soát cho mục này">💾</button>
              </td>
            </tr>`;
        }).join('');
      }

      // Render lịch sử thanh toán xưởng
      const payEl = document.getElementById('sd-payments-list');
      const pays = data.payments || [];
      if (payEl) {
        if (!pays.length) {
          payEl.innerHTML = '<div style="color:var(--text-dim); font-size:12px;">Chưa có lịch sử thanh toán cho xưởng này.</div>';
        } else {
          payEl.innerHTML = pays.map(p => `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:7px 0; border-bottom:1px dashed var(--border-subtle); font-size:12.5px;">
              <div>
                <strong style="color:var(--accent-green);">${this.money(p.amount)}</strong>
                <span style="color:var(--text-muted);">• ${this.esc(p.payment_method || 'Chuyển khoản')}${p.ref_code ? ' (' + this.esc(p.ref_code) + ')' : ''}</span>
                <div style="font-size:11px; color:var(--text-dim);">${this.fmtDate(p.created_at)} ${p.notes ? '• ' + this.esc(p.notes) : ''}</div>
              </div>
              <button class="btn btn-secondary btn-sm" style="color:var(--accent-rose); padding:3px 7px;" onclick="SupplierDebt.deletePayment('${p.id}')" title="Xóa phiếu chi này">🗑️</button>
            </div>
          `).join('');
        }
      }

      if (!silentScroll && card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (err) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; color:var(--accent-rose); padding:18px;">❌ ${this.esc(err.message)}</td></tr>`;
    }
  },

  toggleItemSelect(id, checked) {
    if (checked) this.selectedItemIds.add(id);
    else this.selectedItemIds.delete(id);
  },

  toggleSelectAll(checked) {
    this.selectedItemIds.clear();
    document.querySelectorAll('.sd-item-chk').forEach(chk => {
      chk.checked = checked;
      if (checked) this.selectedItemIds.add(chk.value);
    });
  },

  async saveSingleReconcile(itemId) {
    const actVal = document.getElementById(`sd-act-${itemId}`)?.value;
    const noteVal = document.getElementById(`sd-note-${itemId}`)?.value || '';
    try {
      const res = await fetch('/api/supplier-debt/reconcile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{ item_id: itemId, actual_supplier_cost: Number(actVal), reconcile_note: noteVal }]
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu đối soát');
      await this.loadSummary();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  async bulkConfirmMatched() {
    if (this.selectedItemIds.size === 0) {
      alert('Vui lòng tích chọn ít nhất 1 lệnh in để xác nhận khớp giá!');
      return;
    }
    try {
      const items = [...this.selectedItemIds].map(id => ({
        item_id: id,
        actual_supplier_cost: Number(document.getElementById(`sd-act-${id}`)?.value),
        reconcile_note: document.getElementById(`sd-note-${id}`)?.value || ''
      }));
      const res = await fetch('/api/supplier-debt/reconcile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi đối soát hàng loạt');
      this.selectedItemIds.clear();
      const chkAll = document.getElementById('sd-chk-all');
      if (chkAll) chkAll.checked = false;
      await this.loadSummary();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  exportActive(format) {
    if (!this.activeSupplierId) return;
    const qs = this.getDateParams().toString();
    const url = `/api/supplier-debt/${encodeURIComponent(this.activeSupplierId)}/export?format=${format}&${qs}`;
    if (format === 'html') window.open(url, '_blank');
    else window.location.href = url;
  },

  openPayModal(supplierId, supplierName, remainingDebt) {
    document.getElementById('sd-pay-sup-id').value = supplierId;
    document.getElementById('sd-pay-sup-name').textContent = supplierName;
    document.getElementById('sd-pay-amount').value = remainingDebt > 0 ? remainingDebt : '';
    document.getElementById('sd-pay-method').value = 'Chuyển khoản';
    document.getElementById('sd-pay-ref').value = '';
    document.getElementById('sd-pay-notes').value = `Thanh toán công nợ xưởng ${supplierName}`;
    document.getElementById('modal-supplier-pay').classList.add('active');
  },

  async submitPayment() {
    const supId = document.getElementById('sd-pay-sup-id').value;
    const amount = Number(document.getElementById('sd-pay-amount').value) || 0;
    if (amount <= 0) { alert('Vui lòng nhập số tiền thanh toán hợp lệ!'); return; }
    try {
      const res = await fetch(`/api/supplier-debt/${encodeURIComponent(supId)}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount,
          payment_method: document.getElementById('sd-pay-method').value,
          reference_code: document.getElementById('sd-pay-ref').value.trim(),
          notes: document.getElementById('sd-pay-notes').value.trim()
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu thanh toán xưởng');
      document.getElementById('modal-supplier-pay').classList.remove('active');
      await this.loadSummary();
      if (window.App && App.loadFinance) App.loadFinance();
      if (window.App && App.loadDashboard) App.loadDashboard();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  async deletePayment(txId) {
    if (!confirm('Xóa phiếu chi thanh toán xưởng này?')) return;
    try {
      const res = await fetch(`/api/supplier-debt/payments/${encodeURIComponent(txId)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi xóa phiếu chi');
      await this.loadSummary();
      if (window.App && App.loadFinance) App.loadFinance();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  // ================= QUẢN LÝ & TẠO BẢNG KÊ ĐỐI SOÁT XƯỞNG =================
  populateSupplierSelects(suppliers) {
    const filterSel = document.getElementById('sd-st-filter-sup');
    if (filterSel) {
      const prev = filterSel.value || 'ALL';
      filterSel.innerHTML = '<option value="ALL">Tất cả xưởng</option>' +
        suppliers.map(s => `<option value="${s.id}">${this.esc(s.name)}</option>`).join('');
      if ([...filterSel.options].some(o => o.value === prev)) filterSel.value = prev;
    }
    const modalSel = document.getElementById('sd-st-sup');
    if (modalSel) {
      const prev = modalSel.value || '';
      modalSel.innerHTML = '<option value="">-- Chọn xưởng gia công --</option>' +
        suppliers.map(s => `<option value="${s.id}">${this.esc(s.name)}</option>`).join('');
      if ([...modalSel.options].some(o => o.value === prev)) modalSel.value = prev;
    }
  },

  async loadStatements() {
    const tbody = document.getElementById('sd-statements-tbody');
    if (!tbody) return;
    try {
      const p = new URLSearchParams();
      const sup = document.getElementById('sd-st-filter-sup')?.value || 'ALL';
      const st = document.getElementById('sd-st-filter-status')?.value || 'ALL';
      const q = (document.getElementById('sd-st-filter-q')?.value || '').trim();
      if (sup && sup !== 'ALL') p.set('supplier_id', sup);
      if (st && st !== 'ALL') p.set('status', st);
      if (q) p.set('q', q);

      const res = await fetch(`/api/supplier-debt/statements?${p.toString()}`);
      const rows = await res.json();
      if (!res.ok) throw new Error(rows.error || 'Lỗi tải bảng kê đối soát');

      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding:18px; color:var(--text-dim);">Chưa có bảng kê đối soát xưởng nào. Bấm <strong>+ Tạo Bảng Kê Đối Soát</strong> để lập bảng kê đầu tiên.</td></tr>';
        return;
      }

      tbody.innerHTML = rows.map(s => {
        const period = (s.date_from || s.date_to)
          ? `${s.date_from ? this.fmtDate(s.date_from) : '...'} → ${s.date_to ? this.fmtDate(s.date_to) : '...'}`
          : 'Theo lệnh đã chọn';
        const diffHtml = s.diff_total
          ? `<div style="font-size:11px; color:${s.diff_total > 0 ? 'var(--accent-rose)' : 'var(--accent-green)'};">Lệch ERP: ${s.diff_total > 0 ? '+' : ''}${this.money(s.diff_total)}</div>`
          : '';
        return `
          <tr>
            <td class="cell-nowrap"><strong style="color:var(--primary-light);">${this.esc(s.code)}</strong></td>
            <td style="max-width:220px;" class="cell-wrap">
              <div style="font-weight:600; font-size:13px;">${this.esc(s.title)}</div>
              <div style="font-size:11px; color:var(--text-dim);">Kỳ: ${this.esc(period)}</div>
            </td>
            <td><strong>${this.esc(s.supplier_name)}</strong></td>
            <td style="text-align:center; font-weight:700;">${s.items_count || 0} lệnh</td>
            <td style="text-align:right; font-weight:700;">
              ${this.money(s.actual_total)}
              ${diffHtml}
            </td>
            <td class="cell-nowrap">
              <select class="form-control form-control-sm" style="font-size:12px; padding:4px 6px; min-width:148px;"
                onchange="SupplierDebt.updateStatementStatus('${s.id}', this.value)">
                <option value="DRAFT" ${s.status === 'DRAFT' ? 'selected' : ''}>📝 Nháp</option>
                <option value="SENT" ${s.status === 'SENT' ? 'selected' : ''}>📤 Đã gửi xưởng</option>
                <option value="CONFIRMED" ${s.status === 'CONFIRMED' ? 'selected' : ''}>✅ Xưởng đã xác nhận</option>
                <option value="PAID" ${s.status === 'PAID' ? 'selected' : ''}>💰 Đã thanh toán</option>
                <option value="CANCELLED" ${s.status === 'CANCELLED' ? 'selected' : ''}>❌ Đã hủy</option>
              </select>
            </td>
            <td class="cell-nowrap" style="font-size:12px;">
              <div>${this.fmtDate(s.created_at)}</div>
              ${s.created_by ? `<div style="font-size:11px; color:var(--text-dim);">${this.esc(s.created_by)}</div>` : ''}
            </td>
            <td class="cell-nowrap">
              <div style="display:flex; gap:5px; flex-wrap:wrap; justify-content:center;">
                <button class="btn btn-secondary btn-sm" onclick="window.open('/api/supplier-debt/statements/${s.id}/export?format=html','_blank')" title="In / Lưu PDF bảng kê đối soát">🖨️ PDF</button>
                <button class="btn btn-secondary btn-sm" onclick="window.location.href='/api/supplier-debt/statements/${s.id}/export?format=xlsx'" title="Tải Excel bảng kê đối soát">📊 Excel</button>
                ${Math.round(Number(s.diff_total) || 0) !== 0 ? `<button class="btn btn-secondary btn-sm" style="color:#38bdf8;" onclick="SupplierDebt.syncStatementOrderCosts('${s.id}', '${this.esc(s.code)}')" title="Đồng bộ giá chốt xưởng về giá vốn & lợi nhuận của các đơn hàng có giá lệch">🔄 Cập Nhật Giá Đơn</button>` : ''}
                <button class="btn btn-secondary btn-sm" style="color:var(--accent-green);" onclick="SupplierDebt.openPayModal('${s.supplier_id}', '${this.esc(s.supplier_name).replace(/'/g, "\\'")}', ${Math.round(Number(s.actual_total) || 0)})" title="Thanh toán theo bảng kê này">💳 Trả</button>
                <button class="btn btn-secondary btn-sm" onclick="SupplierDebt.openStatementModal('${s.id}')" title="Sửa bảng kê">✏️ Sửa</button>
                <button class="btn btn-secondary btn-sm" style="color:var(--accent-rose);" onclick="SupplierDebt.deleteStatement('${s.id}', '${this.esc(s.code)}')" title="Xóa bảng kê">🗑️</button>
              </div>
            </td>
          </tr>`;
      }).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; color:var(--accent-rose); padding:16px;">❌ ${this.esc(err.message)}</td></tr>`;
    }
  },

  async updateStatementStatus(id, status) {
    try {
      const res = await fetch(`/api/supplier-debt/statements/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(d.error || 'Lỗi cập nhật trạng thái bảng kê');
        this.loadStatements();
      } else {
        this.loadSummary();
        if (d.synced_orders > 0) {
          alert(`✅ Đã chốt bảng kê và tự động cập nhật lại giá vốn & lợi nhuận cho ${d.synced_orders} đơn hàng có giá lệch:\n${(d.synced_order_codes || []).join(', ')}`);
          if (window.App && App.loadOrders) App.loadOrders();
          if (window.App && App.loadDashboard) App.loadDashboard();
        }
      }
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  async syncStatementOrderCosts(id, code) {
    if (!confirm(`Cập nhật lại giá vốn & lợi nhuận trên các đơn hàng có giá lệch theo Giá Chốt trong bảng kê ${code}?`)) return;
    try {
      const res = await fetch(`/api/supplier-debt/statements/${encodeURIComponent(id)}/sync-order-costs`, { method: 'POST' });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Lỗi đồng bộ giá đơn hàng');
      if (d.updated_orders > 0) {
        alert(`✅ Đã cập nhật lại giá vốn & lợi nhuận cho ${d.updated_orders} đơn hàng (${d.updated_items} hạng mục):\n${(d.order_codes || []).join(', ')}`);
        if (window.App && App.loadOrders) App.loadOrders();
        if (window.App && App.loadDashboard) App.loadDashboard();
        this.loadSummary();
      } else {
        alert('ℹ️ Tất cả đơn hàng trong bảng kê này đã khớp với Giá Chốt xưởng rồi (không có đơn nào cần cập nhật thêm).');
      }
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  async deleteStatement(id, code) {
    if (!confirm(`Xóa bảng kê đối soát ${code}? Các lệnh in bên trong vẫn giữ nguyên.`)) return;
    try {
      const res = await fetch(`/api/supplier-debt/statements/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.error || 'Lỗi xóa bảng kê');
      }
      this.loadStatements();
      this.loadSummary();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  createStatementFromSelected() {
    if (!this.activeSupplierId) { alert('Chưa chọn xưởng gia công'); return; }
    const preIds = [...this.selectedItemIds];
    this.openStatementModal(null, this.activeSupplierId, preIds);
  },

  async openStatementModal(statementId = null, preSupplierId = null, preItemIds = null) {
    const isEdit = !!statementId;
    document.getElementById('modal-sd-st-title').textContent = isEdit ? '✏️ Chỉnh Sửa Bảng Kê Đối Soát Xưởng' : '📋 Tạo Bảng Kê Đối Soát Xưởng';
    document.getElementById('sd-st-id').value = statementId || '';
    this.stSelectedIds = new Set();
    this.stCandidateItems = [];
    if (this.suppliersCache.length) this.populateSupplierSelects(this.suppliersCache);

    const supSel = document.getElementById('sd-st-sup');
    if (isEdit) {
      const res = await fetch(`/api/supplier-debt/statements/${encodeURIComponent(statementId)}`);
      if (!res.ok) { alert('Không tải được bảng kê đối soát'); return; }
      const st = await res.json();
      supSel.value = st.supplier_id;
      supSel.disabled = true;
      document.getElementById('sd-st-code').value = st.code || '';
      document.getElementById('sd-st-title').value = st.title || 'BẢNG KÊ ĐỐI SOÁT CÔNG NỢ XƯỞNG GIA CÔNG';
      document.getElementById('sd-st-status').value = st.status || 'DRAFT';
      document.getElementById('sd-st-from').value = st.date_from || '';
      document.getElementById('sd-st-to').value = st.date_to || '';
      document.getElementById('sd-st-notes').value = st.notes || '';
      (st.item_ids || []).forEach(id => this.stSelectedIds.add(id));
      document.getElementById('modal-supplier-statement').classList.add('active');
      await this.loadStatementCandidates(true);
    } else {
      supSel.disabled = false;
      const defaultSup = preSupplierId || this.activeSupplierId || (document.getElementById('sd-st-filter-sup')?.value !== 'ALL' ? document.getElementById('sd-st-filter-sup')?.value : '');
      supSel.value = defaultSup || '';
      document.getElementById('sd-st-code').value = '';
      document.getElementById('sd-st-title').value = 'BẢNG KÊ ĐỐI SOÁT CÔNG NỢ XƯỞNG GIA CÔNG';
      document.getElementById('sd-st-status').value = 'DRAFT';
      document.getElementById('sd-st-from').value = document.getElementById('sd-filter-from')?.value || '';
      document.getElementById('sd-st-to').value = document.getElementById('sd-filter-to')?.value || '';
      document.getElementById('sd-st-notes').value = '';
      if (Array.isArray(preItemIds) && preItemIds.length) {
        preItemIds.forEach(id => this.stSelectedIds.add(id));
      }
      document.getElementById('modal-supplier-statement').classList.add('active');
      await this.loadStatementCandidates(Array.isArray(preItemIds) && preItemIds.length > 0);
    }
  },

  async loadStatementCandidates(preserveSelection = false) {
    const tbody = document.getElementById('sd-st-candidates-tbody');
    const supId = document.getElementById('sd-st-sup')?.value || '';
    if (!supId) {
      if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:16px; color:var(--text-muted);">Chọn xưởng gia công để tải danh sách lệnh in.</td></tr>';
      this.updateStatementSelectedSummary();
      return;
    }
    if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:16px; color:var(--text-muted);">⏳ Đang tải danh sách lệnh in...</td></tr>';
    try {
      const p = new URLSearchParams({ supplier_id: supId });
      const from = document.getElementById('sd-st-from')?.value || '';
      const to = document.getElementById('sd-st-to')?.value || '';
      const stId = document.getElementById('sd-st-id')?.value || '';
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      if (stId) p.set('statement_id', stId);

      const res = await fetch(`/api/supplier-debt/statements/candidate-items?${p.toString()}`);
      const items = await res.json();
      if (!res.ok) throw new Error(items.error || 'Lỗi tải lệnh in');
      this.stCandidateItems = items;

      if (!preserveSelection) {
        this.stSelectedIds.clear();
        items.forEach(it => { if (!it.existing_statement_code) this.stSelectedIds.add(it.id); });
      }
      this.renderStatementCandidates();
    } catch (err) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--accent-rose); padding:16px;">❌ ${this.esc(err.message)}</td></tr>`;
    }
  },

  renderStatementCandidates() {
    const tbody = document.getElementById('sd-st-candidates-tbody');
    if (!tbody) return;
    if (!this.stCandidateItems.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:16px; color:var(--text-muted);">Không có lệnh in nào của xưởng trong khoảng thời gian này.</td></tr>';
      this.updateStatementSelectedSummary();
      return;
    }
    tbody.innerHTML = this.stCandidateItems.map(it => {
      const checked = this.stSelectedIds.has(it.id);
      const dupBadge = it.existing_statement_code
        ? `<div style="font-size:10.5px; color:var(--accent-amber);">⚠ Đã thuộc ${this.esc(it.existing_statement_code)}</div>`
        : '';
      const stBadge = it.reconcile_status === 'MATCHED'
        ? '<span class="badge badge-paid" style="font-size:10.5px;">✓ Khớp</span>'
        : (it.reconcile_status === 'DISCREPANCY'
          ? '<span class="badge badge-unpaid" style="font-size:10.5px;">⚠ Lệch</span>'
          : '<span class="badge badge-draft" style="font-size:10.5px;">Chưa ĐS</span>');
      return `
        <tr>
          <td style="text-align:center;">
            <input type="checkbox" ${checked ? 'checked' : ''} onchange="SupplierDebt.toggleStatementCandidate('${it.id}', this.checked)">
          </td>
          <td class="cell-nowrap">
            <strong style="color:var(--primary-light);">${this.esc(it.order_code)}</strong>
            <div style="font-size:10.5px; color:var(--text-dim);">${this.fmtDate(it.order_date)}</div>
          </td>
          <td>
            <strong>${this.esc(it.item_name)}</strong>
            <div style="font-size:11px; color:var(--text-muted);">${it.quantity} ${this.esc(it.unit || '')}</div>
            ${dupBadge}
          </td>
          <td style="text-align:right;">${this.money(it.total_cost)}</td>
          <td style="text-align:right; font-weight:700; color:var(--primary-light);">${this.money(it.effective_cost)}</td>
          <td>${stBadge}</td>
        </tr>`;
    }).join('');
    this.updateStatementSelectedSummary();
  },

  toggleStatementCandidate(id, checked) {
    if (checked) this.stSelectedIds.add(id);
    else this.stSelectedIds.delete(id);
    this.updateStatementSelectedSummary();
  },

  selectAllStatementCandidates(select) {
    this.stSelectedIds.clear();
    if (select) {
      this.stCandidateItems.forEach(it => { if (!it.existing_statement_code) this.stSelectedIds.add(it.id); });
    }
    this.renderStatementCandidates();
  },

  updateStatementSelectedSummary() {
    const el = document.getElementById('sd-st-selected-summary');
    if (!el) return;
    const chosen = this.stCandidateItems.filter(it => this.stSelectedIds.has(it.id));
    const erpSum = chosen.reduce((a, i) => a + i.total_cost, 0);
    const actSum = chosen.reduce((a, i) => a + i.effective_cost, 0);
    el.innerHTML = `Đã chọn: <strong>${chosen.length} lệnh</strong> • Tổng giá ERP: <strong>${this.money(erpSum)}</strong> • Tổng chốt xưởng: <strong style="color:var(--primary-light);">${this.money(actSum)}</strong>`;
  },

  async saveStatement() {
    const id = document.getElementById('sd-st-id')?.value || '';
    const supplier_id = document.getElementById('sd-st-sup')?.value || '';
    const item_ids = [...this.stSelectedIds];
    if (!supplier_id) { alert('Vui lòng chọn xưởng gia công!'); return; }
    if (!item_ids.length) { alert('Vui lòng chọn ít nhất 1 lệnh in đưa vào bảng kê!'); return; }

    const payload = {
      supplier_id,
      code: document.getElementById('sd-st-code')?.value.trim() || '',
      title: document.getElementById('sd-st-title')?.value.trim() || 'BẢNG KÊ ĐỐI SOÁT CÔNG NỢ XƯỞNG GIA CÔNG',
      status: document.getElementById('sd-st-status')?.value || 'DRAFT',
      date_from: document.getElementById('sd-st-from')?.value || '',
      date_to: document.getElementById('sd-st-to')?.value || '',
      notes: document.getElementById('sd-st-notes')?.value.trim() || '',
      item_ids
    };

    try {
      const url = id ? `/api/supplier-debt/statements/${encodeURIComponent(id)}` : '/api/supplier-debt/statements';
      const res = await fetch(url, {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu bảng kê đối soát');
      document.getElementById('modal-supplier-statement').classList.remove('active');
      await this.loadStatements();
      await this.loadSummary();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  // ================= TỰ ĐỘNG ĐỐI SOÁT (EXCEL / ẢNH / PDF / ZALO) =================
  autoReconcileFileData: null,
  autoReconcileResult: null,
  autoRowsState: [], // [{ uid, workshop, erpId, finalPrice, note, checked, confirmed, mergedOrigins, isSplit }]
  autoNextUid: 0,
  inspectRowUid: null,
  mergeSelectedUids: new Set(),

  getAutoDraftKey(supId) {
    return `sd_auto_draft_${supId || document.getElementById('sd-auto-sup-id')?.value || ''}`;
  },

  saveAutoReconcileDraft(supId = null) {
    const id = supId || document.getElementById('sd-auto-sup-id')?.value;
    if (!id || !this.autoReconcileResult || !this.autoRowsState.length) return;
    try {
      const payload = {
        savedAt: new Date().toISOString(),
        autoNextUid: this.autoNextUid,
        autoRowsState: this.autoRowsState,
        autoReconcileResult: {
          source: this.autoReconcileResult.source,
          supplier: this.autoReconcileResult.supplier,
          summary: this.autoReconcileResult.summary,
          erp_candidates: this.autoReconcileResult.erp_candidates || []
        }
      };
      localStorage.setItem(this.getAutoDraftKey(id), JSON.stringify(payload));
    } catch (_) {}
  },

  clearAutoReconcileDraft(supId = null, resetUi = false) {
    const id = supId || document.getElementById('sd-auto-sup-id')?.value;
    if (id) {
      try { localStorage.removeItem(this.getAutoDraftKey(id)); } catch (_) {}
    }
    if (resetUi) {
      this.autoReconcileResult = null;
      this.autoRowsState = [];
      this.autoNextUid = 0;
      document.getElementById('sd-auto-results-wrap').style.display = 'none';
      document.getElementById('sd-auto-footer').style.display = 'none';
      document.getElementById('sd-auto-status').innerHTML = 'Hệ thống tự so khớp theo Mã đơn, Tên bài, Ngày, SL &amp; Số tiền (dùng Gemini AI khi đọc Ảnh/PDF/Zalo).';
    }
  },

  openAutoReconcileModal(supplierId = null, supplierName = null) {
    const supId = supplierId || this.activeSupplierId;
    if (!supId) { alert('Vui lòng chọn 1 xưởng gia công trước!'); return; }
    const supObj = this.suppliersCache.find(s => s.id === supId);
    const name = supplierName || supObj?.name || this.activeDetail?.supplier?.name || '';

    document.getElementById('sd-auto-sup-id').value = supId;
    document.getElementById('modal-sd-auto-title').textContent = `🤖 Tự Động Đối Soát Xưởng: ${name}`;
    document.getElementById('sd-auto-raw-text').value = '';
    this.clearAutoReconcileFile();

    // Khôi phục phiên đối soát đang làm dở (nếu có)
    let restored = false;
    try {
      const raw = localStorage.getItem(this.getAutoDraftKey(supId));
      if (raw) {
        const draft = JSON.parse(raw);
        if (draft && draft.autoReconcileResult && Array.isArray(draft.autoRowsState) && draft.autoRowsState.length) {
          this.autoReconcileResult = draft.autoReconcileResult;
          this.autoRowsState = draft.autoRowsState;
          this.autoNextUid = draft.autoNextUid || draft.autoRowsState.length;
          const timeStr = draft.savedAt ? new Date(draft.savedAt).toLocaleString('vi-VN') : '';
          document.getElementById('sd-auto-status').innerHTML = `
            <span style="color:#38bdf8; font-weight:600;">💾 Đã khôi phục phiên đối soát gần nhất (${this.autoRowsState.length} dòng${timeStr ? ' • lưu lúc ' + timeStr : ''}).</span>
            <button type="button" class="btn btn-secondary btn-sm" style="margin-left:8px; padding:2px 8px; font-size:11px; color:var(--accent-rose);" onclick="SupplierDebt.clearAutoReconcileDraft(null, true)">🗑️ Xóa phiên cũ</button>
          `;
          this.renderAutoReconcileResults();
          restored = true;
        }
      }
    } catch (_) {}

    if (!restored) {
      document.getElementById('sd-auto-status').innerHTML = 'Hệ thống tự so khớp theo Mã đơn, Tên bài, Ngày, SL &amp; Số tiền (dùng Gemini AI khi đọc Ảnh/PDF/Zalo).';
      document.getElementById('sd-auto-results-wrap').style.display = 'none';
      document.getElementById('sd-auto-footer').style.display = 'none';
      this.autoReconcileResult = null;
      this.autoRowsState = [];
    }
    document.getElementById('modal-sd-auto-reconcile').classList.add('active');
  },

  onAutoReconcileFileChange(input) {
    const file = input?.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      alert('File không được vượt quá 10MB!');
      input.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const resStr = String(reader.result || '');
      const base64 = resStr.includes(',') ? resStr.split(',')[1] : resStr;
      this.autoReconcileFileData = {
        file_name: file.name,
        mime_type: file.type || '',
        file_base64: base64
      };
      document.getElementById('sd-auto-file-label').innerHTML = `<strong style="color:var(--accent-green);">✓ ${this.esc(file.name)}</strong> (${Math.round(file.size / 1024)} KB)`;
      document.getElementById('btn-sd-auto-clear-file').style.display = '';
    };
    reader.readAsDataURL(file);
  },

  clearAutoReconcileFile() {
    this.autoReconcileFileData = null;
    const inp = document.getElementById('sd-auto-file');
    if (inp) inp.value = '';
    const lbl = document.getElementById('sd-auto-file-label');
    if (lbl) lbl.textContent = 'Chưa chọn file (hỗ trợ tối đa 10MB)';
    const btn = document.getElementById('btn-sd-auto-clear-file');
    if (btn) btn.style.display = 'none';
  },

  async runAutoReconcile() {
    const supId = document.getElementById('sd-auto-sup-id')?.value;
    const rawText = document.getElementById('sd-auto-raw-text')?.value.trim() || '';
    const statusEl = document.getElementById('sd-auto-status');
    const runBtn = document.getElementById('btn-sd-auto-run');

    if (!this.autoReconcileFileData && !rawText) {
      alert('Vui lòng chọn file Excel/Ảnh/PDF hoặc dán nội dung bảng kê xưởng gửi!');
      return;
    }

    if (runBtn) { runBtn.disabled = true; runBtn.textContent = '⏳ Đang phân tích & dò khớp...'; }
    if (statusEl) statusEl.innerHTML = '<span style="color:var(--primary-light);">⏳ Đang trích xuất dữ liệu và đối chiếu với các lệnh in trên ERP...</span>';

    try {
      const payload = {
        ...(this.autoReconcileFileData || {}),
        raw_text: rawText,
        from: document.getElementById('sd-filter-from')?.value || '',
        to: document.getElementById('sd-filter-to')?.value || ''
      };
      const res = await fetch(`/api/supplier-debt/${encodeURIComponent(supId)}/auto-reconcile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tự động đối soát');

      this.autoReconcileResult = data;
      // Khởi tạo state thống nhất cho mọi dòng để click đối chiếu / ghép lại tự do
      this.autoRowsState = [];
      let uid = 0;
      (data.price_diffs || []).forEach(m => {
        this.autoRowsState.push({
          uid: ++uid, workshop: m.workshop, erpId: m.erp.id,
          finalPrice: m.workshop.amount, note: 'Tự động đối soát (đã điều chỉnh theo giá chốt xưởng)', checked: true, confirmed: false
        });
      });
      (data.exact_matches || []).forEach(m => {
        this.autoRowsState.push({
          uid: ++uid, workshop: m.workshop, erpId: m.erp.id,
          finalPrice: m.workshop.amount, note: 'Tự động đối soát khớp 100%', checked: true, confirmed: false
        });
      });
      (data.unmatched_workshop || []).forEach(u => {
        this.autoRowsState.push({
          uid: ++uid, workshop: u.workshop, erpId: '',
          finalPrice: u.workshop.amount, note: '', checked: false, confirmed: false
        });
      });
      this.autoNextUid = uid;

      const srcLabel = data.source === 'EXCEL' ? 'File Excel' : (data.source.startsWith('GEMINI') ? 'Gemini AI' : 'Dữ liệu dán');
      if (statusEl) statusEl.innerHTML = `<span style="color:var(--accent-green); font-weight:600;">✅ Đã đọc ${data.summary.workshop_rows_count} dòng từ ${srcLabel} (Tổng bảng xưởng: ${this.money(data.summary.workshop_total)})</span>`;
      this.renderAutoReconcileResults();
    } catch (err) {
      if (statusEl) statusEl.innerHTML = `<span style="color:var(--accent-rose); font-weight:600;">❌ ${this.esc(err.message)}</span>`;
    } finally {
      if (runBtn) { runBtn.disabled = false; runBtn.textContent = '⚡ Phân Tích & Tự Động Dò Khớp'; }
    }
  },

  getAutoErpMap() {
    const map = new Map();
    (this.autoReconcileResult?.erp_candidates || []).forEach(e => map.set(e.id, e));
    return map;
  },

  toggleAutoRowCheck(uid, checked) {
    const row = this.autoRowsState.find(r => r.uid === uid);
    if (row) {
      row.checked = checked;
      this.saveAutoReconcileDraft();
    }
  },

  updateAutoRowPrice(uid, val) {
    const row = this.autoRowsState.find(r => r.uid === uid);
    if (row) {
      row.finalPrice = Math.max(0, Math.round(Number(val) || 0));
      this.saveAutoReconcileDraft();
    }
  },

  getRowOriginBadges(row) {
    const out = [];
    if (row.mergedOrigins && row.mergedOrigins.length > 1) {
      out.push(`<span class="badge" style="font-size:10px; padding:1px 6px; background:rgba(56,189,248,0.18); color:#38bdf8;">🔗 Gộp ${row.mergedOrigins.length} dòng</span>`);
    }
    if (row.isSplit) {
      out.push(`<span class="badge" style="font-size:10px; padding:1px 6px; background:rgba(168,85,247,0.18); color:#c084fc;">✂️ Đã tách</span>`);
    }
    return out.length ? ' ' + out.join(' ') : '';
  },

  renderAutoReconcileResults() {
    const wrap = document.getElementById('sd-auto-results-wrap');
    const kpiBar = document.getElementById('sd-auto-kpi-bar');
    const body = document.getElementById('sd-auto-results-body');
    const footer = document.getElementById('sd-auto-footer');
    if (!wrap || !kpiBar || !body || !this.autoReconcileResult) return;

    const erpMap = this.getAutoErpMap();
    const usedErpIds = new Set(this.autoRowsState.filter(r => r.erpId).map(r => r.erpId));
    const exactRows = [];
    const diffRows = [];
    const unmatchedRows = [];

    this.autoRowsState.forEach(r => {
      const erp = r.erpId ? erpMap.get(r.erpId) : null;
      if (!erp) {
        unmatchedRows.push(r);
      } else {
        const diff = r.finalPrice - erp.total_cost;
        if (r.confirmed || Math.abs(diff) <= 1000) exactRows.push({ ...r, erp, diff });
        else diffRows.push({ ...r, erp, diff });
      }
    });
    const unmatchedErpCount = (this.autoReconcileResult.erp_candidates || []).filter(e => !usedErpIds.has(e.id)).length;

    kpiBar.innerHTML = `
      <div style="background:rgba(34,197,94,0.12); border:1px solid rgba(34,197,94,0.35); border-radius:8px; padding:8px 10px;">
        <div style="font-size:11px; color:#86efac;">🟢 Khớp 100% / Đã xác nhận</div>
        <div style="font-size:18px; font-weight:800; color:#4ade80;">${exactRows.length} dòng</div>
      </div>
      <div style="background:rgba(245,158,11,0.12); border:1px solid rgba(245,158,11,0.35); border-radius:8px; padding:8px 10px;">
        <div style="font-size:11px; color:#fcd34d;">🟡 Khớp lệnh • Lệch giá</div>
        <div style="font-size:18px; font-weight:800; color:#fbbf24;">${diffRows.length} dòng</div>
      </div>
      <div style="background:rgba(244,63,94,0.12); border:1px solid rgba(244,63,94,0.35); border-radius:8px; padding:8px 10px;">
        <div style="font-size:11px; color:#fda4af;">🔴 Chưa khớp trên ERP</div>
        <div style="font-size:18px; font-weight:800; color:#fb7185;">${unmatchedRows.length} dòng</div>
      </div>
      <div style="background:rgba(148,163,184,0.12); border:1px solid var(--border-subtle); border-radius:8px; padding:8px 10px;">
        <div style="font-size:11px; color:var(--text-muted);">⚪ ERP chưa thấy xưởng báo</div>
        <div style="font-size:18px; font-weight:800; color:var(--text-main);">${unmatchedErpCount} lệnh</div>
      </div>
    `;

    const sections = [];

    // 1. Nhóm Vàng (Lệch giá)
    if (diffRows.length) {
      sections.push(`
        <div style="margin-bottom:14px;">
          <div style="font-weight:700; font-size:13px; color:#fbbf24; margin-bottom:6px;">🟡 Khớp Lệnh Nhưng Lệch Giá (${diffRows.length} dòng — bấm vào dòng để đối chiếu / xác nhận chuyển xuống Khớp 100%):</div>
          <div class="table-responsive">
            <table class="data-table">
              <thead><tr><th style="width:32px;">Duyệt</th><th>Dòng Xưởng Báo</th><th>Lệnh Khớp Trên ERP</th><th style="text-align:right;">Giá ERP</th><th style="text-align:right;">Giá Chốt (đ)</th><th style="text-align:right;">Lệch</th><th style="text-align:center;">Đối Chiếu</th></tr></thead>
              <tbody>
                ${diffRows.map(m => `
                  <tr style="background:rgba(245,158,11,0.06); cursor:pointer;" onclick="SupplierDebt.openRowInspectModal(${m.uid})">
                    <td style="text-align:center;" onclick="event.stopPropagation()"><input type="checkbox" ${m.checked ? 'checked' : ''} onchange="SupplierDebt.toggleAutoRowCheck(${m.uid}, this.checked)"></td>
                    <td>
                      <strong>${this.esc(m.workshop.item_name)}</strong>${this.getRowOriginBadges(m)}
                      ${m.workshop.specs ? `<div style="font-size:11px; color:#fcd34d; margin-top:1px;">📋 ${this.esc(m.workshop.specs)}</div>` : ''}
                      <div style="font-size:11px; color:var(--text-muted);">${m.workshop.date ? this.fmtDate(m.workshop.date) + ' • ' : ''}Xưởng báo: <strong>${this.money(m.workshop.amount)}</strong></div>
                    </td>
                    <td>
                      <strong style="color:var(--primary-light);">${this.esc(m.erp.order_code)}</strong> — ${this.esc(m.erp.item_name)}
                      <div style="font-size:11px; color:var(--text-muted);">${this.fmtDate(m.erp.order_date)} • SL: ${m.erp.quantity} ${this.esc(m.erp.unit || '')}${m.erp.customer_name ? ' • ' + this.esc(m.erp.customer_name) : ''}</div>
                    </td>
                    <td style="text-align:right;">${this.money(m.erp.total_cost)}</td>
                    <td style="width:112px;" onclick="event.stopPropagation()">
                      <input type="number" class="form-control form-control-sm" value="${m.finalPrice}" min="0" step="1000" style="text-align:right; font-weight:700;"
                        onchange="SupplierDebt.updateAutoRowPrice(${m.uid}, this.value); SupplierDebt.renderAutoReconcileResults();">
                    </td>
                    <td style="text-align:right; font-weight:700; color:${m.diff > 0 ? 'var(--accent-rose)' : 'var(--accent-green)'};">${m.diff > 0 ? '+' : ''}${this.money(m.diff)}</td>
                    <td style="text-align:center;" onclick="event.stopPropagation()">
                      <button type="button" class="btn btn-secondary btn-sm" style="padding:3px 8px; font-size:11px;" onclick="SupplierDebt.openRowInspectModal(${m.uid})">🔍 So khớp</button>
                    </td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `);
    }

    // 2. Nhóm Xanh (Khớp 100% & Đã Kiểm Tra Xác Nhận)
    if (exactRows.length) {
      sections.push(`
        <div style="margin-bottom:14px;">
          <div style="font-weight:700; font-size:13px; color:#4ade80; margin-bottom:6px;">🟢 Khớp 100% &amp; Đã Xác Nhận (${exactRows.length} dòng — bấm vào dòng để kiểm tra lại quy cách nếu cần):</div>
          <div class="table-responsive">
            <table class="data-table">
              <thead><tr><th style="width:32px;">Duyệt</th><th>Dòng Xưởng Báo</th><th>Lệnh Khớp Trên ERP</th><th style="text-align:right;">Giá Chốt</th><th style="text-align:center;">Đối Chiếu</th></tr></thead>
              <tbody>
                ${exactRows.map(m => `
                  <tr style="cursor:pointer; ${m.confirmed ? 'background:rgba(34,197,94,0.06);' : ''}" onclick="SupplierDebt.openRowInspectModal(${m.uid})">
                    <td style="text-align:center;" onclick="event.stopPropagation()"><input type="checkbox" ${m.checked ? 'checked' : ''} onchange="SupplierDebt.toggleAutoRowCheck(${m.uid}, this.checked)"></td>
                    <td>
                      <strong>${this.esc(m.workshop.item_name)}</strong>
                      ${m.confirmed ? ' <span class="badge badge-paid" style="font-size:10px; padding:1px 6px;">✓ Đã xác nhận</span>' : ''}${this.getRowOriginBadges(m)}
                      ${m.workshop.specs ? `<div style="font-size:11px; color:#86efac; margin-top:1px;">📋 ${this.esc(m.workshop.specs)}</div>` : ''}
                      <div style="font-size:11px; color:var(--text-muted);">${m.workshop.date ? this.fmtDate(m.workshop.date) : ''} ${m.workshop.order_code ? '• ' + this.esc(m.workshop.order_code) : ''}</div>
                    </td>
                    <td>
                      <strong style="color:var(--primary-light);">${this.esc(m.erp.order_code)}</strong> — ${this.esc(m.erp.item_name)}
                      <div style="font-size:11px; color:var(--text-muted);">${this.fmtDate(m.erp.order_date)} • SL: ${m.erp.quantity} ${this.esc(m.erp.unit || '')}${m.erp.customer_name ? ' • ' + this.esc(m.erp.customer_name) : ''}</div>
                    </td>
                    <td style="text-align:right;">
                      <div style="font-weight:700; color:#4ade80;">${this.money(m.finalPrice)}</div>
                      ${Math.abs(m.diff) > 1000 ? `<div style="font-size:10.5px; color:var(--text-muted);">ERP: ${this.money(m.erp.total_cost)} (${m.diff > 0 ? '+' : ''}${this.money(m.diff)})</div>` : ''}
                    </td>
                    <td style="text-align:center;" onclick="event.stopPropagation()">
                      <button type="button" class="btn btn-secondary btn-sm" style="padding:3px 8px; font-size:11px;" onclick="SupplierDebt.openRowInspectModal(${m.uid})">🔍 So khớp</button>
                    </td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `);
    }

    // 3. Nhóm Đỏ (Chưa khớp)
    if (unmatchedRows.length) {
      sections.push(`
        <div style="margin-bottom:14px;">
          <div style="font-weight:700; font-size:13px; color:#fb7185; margin-bottom:6px;">🔴 Xưởng Báo Nhưng Chưa Khớp Trên ERP (${unmatchedRows.length} dòng — bấm vào dòng để tìm &amp; ghép lệnh ERP):</div>
          <div class="table-responsive">
            <table class="data-table">
              <thead><tr><th>Dòng Xưởng Báo</th><th style="text-align:right;">Xưởng Báo</th><th style="text-align:center;">Thao Tác</th></tr></thead>
              <tbody>
                ${unmatchedRows.map(u => `
                  <tr style="background:rgba(244,63,94,0.06); cursor:pointer;" onclick="SupplierDebt.openRowInspectModal(${u.uid})">
                    <td>
                      <strong>${this.esc(u.workshop.item_name)}</strong>${this.getRowOriginBadges(u)}
                      ${u.workshop.specs ? `<div style="font-size:11px; color:#fda4af; margin-top:1px;">📋 ${this.esc(u.workshop.specs)}</div>` : ''}
                      <div style="font-size:11px; color:var(--text-muted);">${u.workshop.date ? this.fmtDate(u.workshop.date) + ' • ' : ''}${u.workshop.order_code || 'Không có mã đơn'}${u.workshop.quantity ? ' • SL: ' + u.workshop.quantity : ''}</div>
                    </td>
                    <td style="text-align:right; font-weight:700; color:#fb7185;">${this.money(u.workshop.amount)}</td>
                    <td style="text-align:center;" onclick="event.stopPropagation()">
                      <button type="button" class="btn btn-primary btn-sm" style="padding:4px 10px; font-size:11.5px;" onclick="SupplierDebt.openRowInspectModal(${u.uid})">🔍 Tìm &amp; Ghép Lệnh ERP</button>
                    </td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `);
    }

    body.innerHTML = sections.join('') || '<div style="text-align:center; padding:18px; color:var(--text-muted);">Không có dữ liệu khớp.</div>';
    wrap.style.display = '';
    footer.style.display = '';
    this.saveAutoReconcileDraft();
  },

  openRowInspectModal(uid) {
    const row = this.autoRowsState.find(r => r.uid === uid);
    if (!row) return;
    this.inspectRowUid = uid;
    this.mergeSelectedUids = new Set();
    document.getElementById('sd-inspect-search').value = '';
    const sp = document.getElementById('sd-inspect-split-panel');
    const mp = document.getElementById('sd-inspect-merge-panel');
    if (sp) sp.style.display = 'none';
    if (mp) mp.style.display = 'none';
    this.renderInspectModalContent();
    document.getElementById('modal-sd-row-inspect').classList.add('active');
  },

  renderInspectModalContent() {
    const row = this.autoRowsState.find(r => r.uid === this.inspectRowUid);
    if (!row) return;
    const erpMap = this.getAutoErpMap();
    const erp = row.erpId ? erpMap.get(row.erpId) : null;
    const w = row.workshop;

    const unmergeBtn = document.getElementById('btn-sd-inspect-unmerge');
    if (unmergeBtn) unmergeBtn.style.display = (row.mergedOrigins && row.mergedOrigins.length > 1) ? '' : 'none';

    document.getElementById('sd-inspect-workshop-info').innerHTML = `
      <div><strong>Tên bài xưởng ghi:</strong> ${this.esc(w.item_name)}${this.getRowOriginBadges(row)}</div>
      <div><strong>Ngày xưởng ghi:</strong> ${w.date ? this.fmtDate(w.date) : 'Không ghi ngày'}</div>
      ${w.order_code ? `<div><strong>Mã đơn xưởng ghi:</strong> ${this.esc(w.order_code)}</div>` : ''}
      ${w.quantity ? `<div><strong>Số lượng:</strong> ${w.quantity}${w.unit ? ' ' + this.esc(w.unit) : ''}</div>` : ''}
      ${w.unit_price ? `<div><strong>Đơn giá xưởng báo:</strong> ${this.money(w.unit_price)}</div>` : ''}
      ${w.specs ? `<div style="margin-top:5px; padding:6px 8px; background:rgba(245,158,11,0.12); border-left:3px solid #fbbf24; border-radius:4px; font-size:12px;"><strong>Quy cách xưởng ghi:</strong> ${this.esc(w.specs)}</div>` : ''}
      <div style="margin-top:5px;"><strong>Thành tiền xưởng báo:</strong> <span style="font-size:15px; font-weight:800; color:#fbbf24;">${this.money(w.amount)}</span></div>
    `;

    const erpBox = document.getElementById('sd-inspect-erp-info');
    const unlinkBtn = document.getElementById('btn-sd-inspect-unlink');
    const priceBar = document.getElementById('sd-inspect-price-bar');

    if (erp) {
      const diff = row.finalPrice - erp.total_cost;
      erpBox.innerHTML = `
        <div><strong>Mã đơn:</strong> <span style="color:var(--primary-light); font-weight:800;">${this.esc(erp.order_code)}</span> (${this.fmtDate(erp.order_date)})</div>
        <div><strong>Khách hàng:</strong> ${this.esc(erp.customer_name || 'Khách lẻ')}</div>
        <div><strong>Ấn phẩm:</strong> ${this.esc(erp.item_name)} — SL: <strong>${erp.quantity} ${this.esc(erp.unit || '')}</strong></div>
        ${erp.specs ? `<div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;"><strong>Quy cách:</strong> ${this.esc(erp.specs)}</div>` : ''}
        <div style="margin-top:4px;">
          <strong>Giá vốn ERP:</strong> <span style="font-weight:800;">${this.money(erp.total_cost)}</span>
          • Lệch: <strong style="color:${diff === 0 ? '#4ade80' : (diff > 0 ? '#fb7185' : '#4ade80')};">${diff === 0 ? '0 đ (Khớp)' : (diff > 0 ? '+' : '') + this.money(diff)}</strong>
        </div>
      `;
      if (unlinkBtn) unlinkBtn.style.display = '';
      if (priceBar) priceBar.style.display = '';
      document.getElementById('sd-inspect-final-price').value = row.finalPrice;
      document.getElementById('sd-inspect-note').value = row.note || '';
    } else {
      erpBox.innerHTML = '<div style="color:#fb7185; font-weight:600; padding:10px 0;">Chưa ghép với lệnh ERP nào. Hãy tìm và bấm <strong>Chọn ghép</strong> ở danh sách bên dưới.</div>';
      if (unlinkBtn) unlinkBtn.style.display = 'none';
      if (priceBar) priceBar.style.display = 'none';
    }

    this.renderInspectCandidates();
  },

  renderInspectCandidates() {
    const row = this.autoRowsState.find(r => r.uid === this.inspectRowUid);
    const tbody = document.getElementById('sd-inspect-candidates-tbody');
    if (!row || !tbody) return;

    const q = (document.getElementById('sd-inspect-search')?.value || '').trim().toLowerCase();
    const candidates = [...(this.autoReconcileResult?.erp_candidates || [])];
    const usedByOther = new Map();
    this.autoRowsState.forEach(r => {
      if (r.uid !== row.uid && r.erpId) usedByOther.set(r.erpId, r.workshop.item_name);
    });

    const filtered = candidates.filter(e => {
      if (!q) return true;
      const hay = `${e.order_code} ${e.item_name} ${e.specs || ''} ${e.customer_name || ''} ${this.fmtDate(e.order_date)} ${e.total_cost}`.toLowerCase();
      return hay.includes(q);
    });

    // Sắp xếp gợi ý thông minh: lệnh đang ghép lên đầu -> lệnh gần giá xưởng nhất
    filtered.sort((a, b) => {
      if (a.id === row.erpId) return -1;
      if (b.id === row.erpId) return 1;
      const da = Math.abs(a.total_cost - row.workshop.amount);
      const db = Math.abs(b.total_cost - row.workshop.amount);
      return da - db;
    });

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:16px; color:var(--text-muted);">Không tìm thấy lệnh ERP phù hợp.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.slice(0, 80).map(e => {
      const isCurrent = e.id === row.erpId;
      const otherName = usedByOther.get(e.id);
      const diff = row.workshop.amount - e.total_cost;
      return `
        <tr style="${isCurrent ? 'background:rgba(14,165,233,0.16);' : ''}">
          <td class="cell-nowrap">
            <strong style="color:var(--primary-light);">${this.esc(e.order_code)}</strong>
            <div style="font-size:10.5px; color:var(--text-dim);">${this.fmtDate(e.order_date)}</div>
          </td>
          <td>
            <strong>${this.esc(e.item_name)}</strong> (${e.quantity} ${this.esc(e.unit || '')})
            <div style="font-size:11px; color:var(--text-muted);">${this.esc(e.customer_name || '')}${e.specs ? ' • ' + this.esc(e.specs.slice(0, 90)) : ''}</div>
            ${otherName ? `<div style="font-size:10.5px; color:#fbbf24;">⚠ Đang ghép với dòng "${this.esc(otherName)}"</div>` : ''}
          </td>
          <td style="text-align:right; font-weight:700;">${this.money(e.total_cost)}</td>
          <td style="text-align:right; font-weight:700; color:${Math.abs(diff) <= 1000 ? '#4ade80' : (diff > 0 ? '#fb7185' : '#4ade80')};">
            ${diff === 0 ? '0 đ ✓' : (diff > 0 ? '+' : '') + this.money(diff)}
          </td>
          <td style="text-align:center;" class="cell-nowrap">
            ${isCurrent
              ? '<span class="badge badge-paid">✓ Đang ghép</span>'
              : `<button type="button" class="btn btn-primary btn-sm" style="padding:4px 9px; font-size:11.5px;" onclick="SupplierDebt.assignInspectErp('${e.id}')">✅ Chọn ghép</button>`}
          </td>
        </tr>`;
    }).join('');
  },

  assignInspectErp(erpId) {
    const row = this.autoRowsState.find(r => r.uid === this.inspectRowUid);
    if (!row) return;
    // Nếu lệnh ERP này đang được ghép cho dòng khác -> gỡ ra khỏi dòng kia để tránh trùng 2 dòng 1 lệnh
    this.autoRowsState.forEach(r => {
      if (r.uid !== row.uid && r.erpId === erpId) {
        r.erpId = '';
        r.checked = false;
        r.confirmed = false;
      }
    });
    row.erpId = erpId;
    row.checked = true;
    row.finalPrice = row.workshop.amount;
    const erp = this.getAutoErpMap().get(erpId);
    row.note = (erp && Math.abs(row.finalPrice - erp.total_cost) <= 1000)
      ? 'Đã kiểm tra & khớp 100%'
      : `Đã kiểm tra & đối chiếu lại (${row.workshop.item_name})`;
    this.renderInspectModalContent();
    this.renderAutoReconcileResults();
  },

  unlinkInspectRow() {
    const row = this.autoRowsState.find(r => r.uid === this.inspectRowUid);
    if (!row) return;
    row.erpId = '';
    row.checked = false;
    row.confirmed = false;
    this.renderInspectModalContent();
    this.renderAutoReconcileResults();
  },

  saveInspectChanges() {
    const row = this.autoRowsState.find(r => r.uid === this.inspectRowUid);
    if (row && row.erpId) {
      row.finalPrice = Math.max(0, Math.round(Number(document.getElementById('sd-inspect-final-price')?.value) || 0));
      row.note = document.getElementById('sd-inspect-note')?.value.trim() || '';
      row.checked = true;
      row.confirmed = true; // Đã kiểm tra & xác nhận -> chuyển xuống nhóm Khớp 100%
    }
    document.getElementById('modal-sd-row-inspect').classList.remove('active');
    this.renderAutoReconcileResults();
  },

  // ================= TÁCH DÒNG & GỘP DÒNG XƯỞNG =================
  toggleSplitPanel(forceShow = null) {
    const panel = document.getElementById('sd-inspect-split-panel');
    const mergePanel = document.getElementById('sd-inspect-merge-panel');
    if (!panel) return;
    const show = forceShow !== null ? forceShow : (panel.style.display === 'none');
    if (mergePanel) mergePanel.style.display = 'none';
    if (!show) { panel.style.display = 'none'; return; }

    const row = this.autoRowsState.find(r => r.uid === this.inspectRowUid);
    if (!row) return;
    const total = Number(row.workshop.amount) || 0;
    if (total <= 1) {
      alert('Dòng này không đủ số tiền để tách!');
      return;
    }
    const erp = row.erpId ? this.getAutoErpMap().get(row.erpId) : null;
    // Nếu đang ghép 1 lệnh ERP nhỏ hơn giá xưởng -> gợi ý tách phần dư ra để dòng này khớp đúng lệnh ERP
    const suggestedSplit = (erp && erp.total_cost > 0 && erp.total_cost < total)
      ? (total - erp.total_cost)
      : Math.round(total / 2);

    document.getElementById('sd-split-amount').value = suggestedSplit;
    document.getElementById('sd-split-name').value = `${row.workshop.item_name} (Tách)`;
    document.getElementById('sd-split-specs').value = row.workshop.specs || '';
    panel.style.display = '';
    this.updateSplitPreview();
  },

  updateSplitPreview() {
    const row = this.autoRowsState.find(r => r.uid === this.inspectRowUid);
    const el = document.getElementById('sd-split-preview');
    if (!row || !el) return;
    const total = Number(row.workshop.amount) || 0;
    const splitAmt = Math.round(Number(document.getElementById('sd-split-amount')?.value) || 0);
    const remain = total - splitAmt;
    if (splitAmt <= 0 || remain <= 0) {
      el.innerHTML = `<span style="color:var(--accent-rose);">⚠ Số tiền tách phải lớn hơn 0 và nhỏ hơn ${this.money(total)}</span>`;
      return;
    }
    el.innerHTML = `Dòng gốc còn lại: <strong style="color:#fbbf24;">${this.money(remain)}</strong> • Dòng tách mới: <strong style="color:#c084fc;">${this.money(splitAmt)}</strong> (Tổng giữ nguyên ${this.money(total)})`;
  },

  confirmSplitRow() {
    const idx = this.autoRowsState.findIndex(r => r.uid === this.inspectRowUid);
    if (idx < 0) return;
    const row = this.autoRowsState[idx];
    const total = Number(row.workshop.amount) || 0;
    const splitAmt = Math.round(Number(document.getElementById('sd-split-amount')?.value) || 0);
    const remain = total - splitAmt;
    if (splitAmt <= 0 || remain <= 0) {
      alert(`Số tiền tách phải lớn hơn 0 và nhỏ hơn ${this.money(total)}!`);
      return;
    }

    const newName = (document.getElementById('sd-split-name')?.value || '').trim() || `${row.workshop.item_name} (Tách)`;
    const newSpecs = (document.getElementById('sd-split-specs')?.value || '').trim();

    // Cập nhật dòng hiện tại với số tiền còn lại
    row.workshop = { ...row.workshop, amount: remain };
    row.finalPrice = remain;
    row.confirmed = false;
    row.isSplit = true;

    // Tạo dòng mới ngay sau dòng hiện tại
    const newRow = {
      uid: ++this.autoNextUid,
      workshop: {
        ...row.workshop,
        item_name: newName,
        specs: newSpecs,
        amount: splitAmt
      },
      erpId: '',
      finalPrice: splitAmt,
      note: '',
      checked: false,
      confirmed: false,
      isSplit: true
    };
    this.autoRowsState.splice(idx + 1, 0, newRow);

    document.getElementById('sd-inspect-split-panel').style.display = 'none';
    this.renderInspectModalContent();
    this.renderAutoReconcileResults();
  },

  toggleMergePanel(forceShow = null) {
    const panel = document.getElementById('sd-inspect-merge-panel');
    const splitPanel = document.getElementById('sd-inspect-split-panel');
    if (!panel) return;
    const show = forceShow !== null ? forceShow : (panel.style.display === 'none');
    if (splitPanel) splitPanel.style.display = 'none';
    if (!show) { panel.style.display = 'none'; return; }

    this.mergeSelectedUids = new Set();
    const searchEl = document.getElementById('sd-merge-search');
    if (searchEl) searchEl.value = '';
    panel.style.display = '';
    this.renderMergeList();
  },

  renderMergeList() {
    const curRow = this.autoRowsState.find(r => r.uid === this.inspectRowUid);
    const listEl = document.getElementById('sd-merge-list');
    if (!curRow || !listEl) return;

    const q = (document.getElementById('sd-merge-search')?.value || '').trim().toLowerCase();
    const erpMap = this.getAutoErpMap();
    const others = this.autoRowsState
      .filter(r => r.uid !== curRow.uid)
      .filter(r => {
        if (!q) return true;
        const hay = `${r.workshop.item_name} ${r.workshop.specs || ''} ${r.workshop.date || ''} ${r.workshop.amount}`.toLowerCase();
        return hay.includes(q);
      });

    // Ưu tiên dòng cùng ngày & dòng chưa khớp lên trước
    others.sort((a, b) => {
      const aUnmatched = a.erpId ? 1 : 0;
      const bUnmatched = b.erpId ? 1 : 0;
      if (aUnmatched !== bUnmatched) return aUnmatched - bUnmatched;
      const aSameDate = (curRow.workshop.date && a.workshop.date === curRow.workshop.date) ? 0 : 1;
      const bSameDate = (curRow.workshop.date && b.workshop.date === curRow.workshop.date) ? 0 : 1;
      return aSameDate - bSameDate;
    });

    if (!others.length) {
      listEl.innerHTML = '<div style="text-align:center; padding:12px; font-size:12px; color:var(--text-muted);">Không có dòng xưởng nào khác để gộp.</div>';
    } else {
      listEl.innerHTML = others.map(r => {
        const checked = this.mergeSelectedUids.has(r.uid);
        const erp = r.erpId ? erpMap.get(r.erpId) : null;
        const dot = !erp ? '🔴' : ((r.confirmed || Math.abs(r.finalPrice - erp.total_cost) <= 1000) ? '🟢' : '🟡');
        return `
          <label style="display:flex; align-items:flex-start; gap:8px; padding:6px 8px; border-bottom:1px solid rgba(148,163,184,0.12); cursor:pointer; font-size:12px;">
            <input type="checkbox" style="margin-top:3px;" ${checked ? 'checked' : ''} onchange="SupplierDebt.toggleMergeSelection(${r.uid}, this.checked)">
            <div style="flex:1; min-width:0;">
              <div>${dot} <strong>${this.esc(r.workshop.item_name)}</strong> ${r.workshop.date ? `<span style="color:var(--text-muted);">(${this.fmtDate(r.workshop.date)})</span>` : ''}</div>
              ${r.workshop.specs ? `<div style="font-size:11px; color:#fcd34d;">📋 ${this.esc(r.workshop.specs)}</div>` : ''}
            </div>
            <div style="font-weight:700; color:#38bdf8; white-space:nowrap;">${this.money(r.workshop.amount)}</div>
          </label>`;
      }).join('');
    }
    this.updateMergePreview();
  },

  toggleMergeSelection(uid, checked) {
    if (checked) this.mergeSelectedUids.add(uid);
    else this.mergeSelectedUids.delete(uid);
    this.updateMergePreview();
  },

  updateMergePreview() {
    const curRow = this.autoRowsState.find(r => r.uid === this.inspectRowUid);
    const el = document.getElementById('sd-merge-preview');
    if (!curRow || !el) return;
    const selected = this.autoRowsState.filter(r => this.mergeSelectedUids.has(r.uid));
    const sum = (Number(curRow.workshop.amount) || 0) + selected.reduce((a, r) => a + (Number(r.workshop.amount) || 0), 0);
    el.innerHTML = selected.length
      ? `Đang gộp <strong>${selected.length + 1} dòng</strong> • Tổng thành tiền sau gộp: <strong style="color:#38bdf8; font-size:13.5px;">${this.money(sum)}</strong>`
      : `Chọn ít nhất 1 dòng bên trên để gộp vào dòng hiện tại (${this.money(curRow.workshop.amount)}).`;
  },

  confirmMergeRows() {
    const curRow = this.autoRowsState.find(r => r.uid === this.inspectRowUid);
    if (!curRow) return;
    const selected = this.autoRowsState.filter(r => this.mergeSelectedUids.has(r.uid));
    if (!selected.length) {
      alert('Vui lòng tích chọn ít nhất 1 dòng xưởng khác để gộp!');
      return;
    }

    const allRows = [curRow, ...selected];
    // Lưu lại các dòng gốc để hỗ trợ Hoàn tác gộp
    const origins = [];
    allRows.forEach(r => {
      if (r.mergedOrigins && r.mergedOrigins.length) {
        origins.push(...r.mergedOrigins);
      } else {
        origins.push({
          workshop: { ...r.workshop },
          erpId: r.erpId,
          finalPrice: r.finalPrice,
          note: r.note,
          checked: r.checked,
          confirmed: r.confirmed,
          isSplit: !!r.isSplit
        });
      }
    });

    const totalAmount = allRows.reduce((a, r) => a + (Number(r.workshop.amount) || 0), 0);
    const totalQty = allRows.reduce((a, r) => a + (Number(r.workshop.quantity) || 0), 0);
    const uniqueNames = [...new Set(allRows.map(r => String(r.workshop.item_name || '').trim()).filter(Boolean))];
    const combinedName = uniqueNames.length === 1
      ? uniqueNames[0]
      : uniqueNames.join(' + ').slice(0, 180);
    const uniqueSpecs = [...new Set(allRows.map(r => String(r.workshop.specs || '').trim()).filter(Boolean))];
    const combinedSpecs = uniqueSpecs.join(' | ');
    const combinedCode = allRows.map(r => r.workshop.order_code).find(Boolean) || '';

    curRow.workshop = {
      ...curRow.workshop,
      item_name: combinedName,
      specs: combinedSpecs,
      order_code: combinedCode,
      quantity: totalQty,
      amount: totalAmount
    };
    curRow.finalPrice = totalAmount;
    curRow.confirmed = false;
    curRow.mergedOrigins = origins;

    // Xóa các dòng đã được gộp khỏi autoRowsState
    this.autoRowsState = this.autoRowsState.filter(r => !this.mergeSelectedUids.has(r.uid));
    this.mergeSelectedUids = new Set();

    document.getElementById('sd-inspect-merge-panel').style.display = 'none';
    this.renderInspectModalContent();
    this.renderAutoReconcileResults();
  },

  unmergeInspectRow() {
    const idx = this.autoRowsState.findIndex(r => r.uid === this.inspectRowUid);
    if (idx < 0) return;
    const row = this.autoRowsState[idx];
    if (!row.mergedOrigins || row.mergedOrigins.length <= 1) return;

    const restored = row.mergedOrigins.map((orig, i) => ({
      uid: i === 0 ? row.uid : ++this.autoNextUid,
      workshop: { ...orig.workshop },
      erpId: '',
      finalPrice: orig.workshop.amount,
      note: '',
      checked: false,
      confirmed: false,
      isSplit: !!orig.isSplit
    }));

    this.autoRowsState.splice(idx, 1, ...restored);
    this.inspectRowUid = restored[0].uid;
    this.renderInspectModalContent();
    this.renderAutoReconcileResults();
  },

  async applyAutoReconcile(createStatementAfter = false) {
    const supId = document.getElementById('sd-auto-sup-id')?.value;
    const erpMap = this.getAutoErpMap();
    const toSave = [];
    const seen = new Set();

    this.autoRowsState.forEach(r => {
      if (!r.checked || !r.erpId || seen.has(r.erpId)) return;
      seen.add(r.erpId);
      const erp = erpMap.get(r.erpId);
      const finalCost = Math.max(0, Math.round(Number(r.finalPrice) || 0));
      const isMatched = !!r.confirmed || (erp && Math.abs(finalCost - erp.total_cost) <= 1000);
      toSave.push({
        item_id: r.erpId,
        actual_supplier_cost: finalCost,
        reconcile_status: isMatched ? 'MATCHED' : 'DISCREPANCY',
        reconcile_note: r.note || (isMatched ? 'Đã kiểm tra & xác nhận khớp' : 'Tự động đối soát (lệch giá)')
      });
    });

    if (!toSave.length) {
      alert('Chưa có dòng nào được ghép & tích duyệt để lưu đối soát!');
      return;
    }

    const footerBtns = document.querySelectorAll('#sd-auto-footer button');
    footerBtns.forEach(b => { b.disabled = true; });

    try {
      const res = await fetch('/api/supplier-debt/reconcile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: toSave })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu kết quả đối soát');

      // Nếu tạo bảng kê luôn -> xóa bản nháp; nếu chỉ Lưu Kết Quả -> giữ bản nháp để tiếp tục đối soát các dòng đỏ còn lại
      if (createStatementAfter) {
        this.clearAutoReconcileDraft(supId, false);
      } else {
        this.saveAutoReconcileDraft(supId);
      }

      document.getElementById('modal-sd-auto-reconcile').classList.remove('active');
      if (supId) this.activeSupplierId = supId;
      await this.loadSummary();
      if (supId) await this.openDetail(supId, true);

      if (createStatementAfter) {
        const itemIds = toSave.map(x => x.item_id);
        this.openStatementModal(null, supId, itemIds);
      } else {
        alert(`✅ Đã lưu đối soát thành công ${toSave.length} lệnh in! (Phiên đối soát tự động cũng đã được lưu nháp để bạn mở lại làm tiếp bất cứ lúc nào.)`);
      }
    } catch (err) {
      alert('❌ ' + err.message);
    } finally {
      footerBtns.forEach(b => { b.disabled = false; });
    }
  }
};

