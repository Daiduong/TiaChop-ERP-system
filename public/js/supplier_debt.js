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
      if (!res.ok) {
        const d = await res.json();
        alert(d.error || 'Lỗi cập nhật trạng thái bảng kê');
        this.loadStatements();
      } else {
        this.loadSummary();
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
  }
};

