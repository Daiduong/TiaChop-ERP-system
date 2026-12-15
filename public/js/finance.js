// public/js/finance.js - Module Tài Chính & Công Nợ Khách Hàng
Object.assign(App, {
  // ==========================================
  // 6. FINANCE & CÔNG NỢ
  // ==========================================
  async loadFinance() {
    try {
      const res = await fetch('/api/finance');
      const data = await res.json();

      // Debt Table
      const debtTbody = document.querySelector('#finance-debt-table tbody');
      if (debtTbody) {
        if (!data.customerDebts || data.customerDebts.length === 0) {
          debtTbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:24px; color:var(--text-muted);">Hiện không có khách hàng nào đang nợ công nợ.</td></tr>`;
        } else {
          debtTbody.innerHTML = data.customerDebts.map(d => {
            const cycle = Number(d.debt_reminder_days) || 0;
            const days = Number(d.oldest_debt_days) || 0;
            let statusHtml = `<div style="font-size:11px; color:var(--text-dim); margin-top:3px;">Tuổi nợ cũ nhất: ${days} ngày</div>`;
            if (d.is_overdue) {
              const extra = days - cycle;
              statusHtml = `<div style="font-size:11px; color:#dc2626; font-weight:700; margin-top:3px;">🚨 Quá hạn ${extra > 0 ? extra + ' ngày' : 'hôm nay'}</div>`;
            } else if (cycle > 0) {
              const left = Math.max(0, cycle - days);
              statusHtml = `<div style="font-size:11px; color:var(--accent-green); margin-top:3px;">⏳ Đã nợ ${days}/${cycle} ngày (còn ${left} ngày)</div>`;
            }

            return `
              <tr style="${d.is_overdue ? 'background:rgba(239,68,68,0.06);' : ''}">
                <td style="min-width: 150px; max-width: 190px;" class="cell-wrap">
                  <strong>${d.name}</strong>
                  <div style="font-size:11px; color:var(--text-dim);">${d.code || ''} ${d.phone ? '- ' + d.phone : ''}</div>
                </td>
                <td class="cell-nowrap" style="text-align:center;"><span class="badge badge-unpaid">${d.unpaid_orders_count} đơn</span></td>
                <td class="cell-nowrap" style="text-align:right;">${this.formatCurrency(d.total_ordered)}</td>
                <td class="cell-nowrap" style="text-align:right; color:var(--accent-green);">${this.formatCurrency(d.total_deposited)}</td>
                <td class="cell-nowrap" style="text-align:right; font-weight:700; color:var(--accent-rose); font-size:13.5px;">${this.formatCurrency(d.current_debt)}</td>
                <td style="text-align:center; min-width:155px;">
                  <select class="form-control form-control-sm" style="font-size:12px; padding:4px 6px; width:100%;"
                    onchange="App.updateCustomerDebtReminder('${d.id}', this.value)">
                    <option value="0" ${cycle === 0 ? 'selected' : ''}>Không nhắc</option>
                    <option value="7" ${cycle === 7 ? 'selected' : ''}>⏱ 1 tuần (7 ngày)</option>
                    <option value="15" ${cycle === 15 ? 'selected' : ''}>⏱ 15 ngày</option>
                    <option value="30" ${cycle === 30 ? 'selected' : ''}>⏱ 1 tháng (30 ngày)</option>
                  </select>
                  ${statusHtml}
                </td>
                <td class="cell-nowrap" style="text-align:center;">
                  <button class="btn btn-secondary btn-sm" onclick="App.switchTab('orders'); App.state.filters.customer_id='${d.id}'; App.loadOrders();">Xem Đơn Nợ</button>
                </td>
              </tr>
            `;
          }).join('');
        }
      }

      // VAT Report
      document.getElementById('finance-vat-count').textContent = `${data.vatReport.vat_orders_count} đơn hàng`;
      document.getElementById('finance-vat-total').textContent = this.formatCurrency(data.vatReport.total_vat_collected);

      // Transactions Ledger
      const txTbody = document.querySelector('#finance-tx-table tbody');
      if (txTbody) {
        txTbody.innerHTML = data.transactions.map(t => `
          <tr>
            <td>
              <strong>${t.order_code || 'Vãng lai'}</strong>
              <div style="font-size:11px; color:var(--text-dim);">${t.customer_name || ''}</div>
            </td>
            <td>
              <span class="badge ${t.type.includes('INCOME') ? 'badge-paid' : 'badge-unpaid'}">
                ${t.type === 'INCOME_DEPOSIT' ? 'Cọc Đơn' : (t.type === 'INCOME_BALANCE' ? 'Tất Toán' : (t.type === 'EXPENSE_COMMISSION' ? 'Chi HH GT' : (t.type.includes('INCOME') ? 'Thu Tiền' : 'Chi Xưởng')))}
              </span>
            </td>
            <td style="font-weight:700; color:${t.type.includes('INCOME') ? 'var(--accent-green)' : 'var(--accent-rose)'};">
              ${t.type.includes('INCOME') ? '+' : '-'}${this.formatCurrency(t.amount)}
            </td>
            <td style="font-size:11px; color:var(--text-dim);">${t.payment_method === 'BANK_TRANSFER' ? 'Chuyển Khoản' : 'Tiền Mặt'}</td>
          </tr>
        `).join('');
      }

      // Tải bảng quản lý hoa hồng người giới thiệu
      this.loadCommissions();
    } catch (err) {
      console.error('Error loading finance:', err);
    }
  },

  async loadCommissions() {
    const tbody = document.getElementById('finance-commissions-tbody');
    if (!tbody) return;
    try {
      const refSel = document.getElementById('comm-filter-referrer');
      const stSel = document.getElementById('comm-filter-status');
      const mSel = document.getElementById('comm-filter-month');
      const params = new URLSearchParams();
      if (refSel?.value) params.set('referrer', refSel.value);
      if (stSel?.value) params.set('status', stSel.value);
      if (mSel?.value) params.set('month', mSel.value);

      const res = await fetch(`/api/finance/commissions?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tải hoa hồng');

      const s = data.summary || {};
      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      setTxt('comm-kpi-total', this.formatCurrency(s.total_commission || 0));
      setTxt('comm-kpi-paid', this.formatCurrency(s.paid_commission || 0));
      setTxt('comm-kpi-unpaid', this.formatCurrency(s.unpaid_commission || 0));

      if (refSel && Array.isArray(data.referrers)) {
        const cur = refSel.value;
        refSel.innerHTML = '<option value="">Tất cả người giới thiệu</option>' +
          data.referrers.map(r => `<option value="${this.escapeHtml(r.name)}">${this.escapeHtml(r.name)}${r.phone ? ' (' + this.escapeHtml(r.phone) + ')' : ''}</option>`).join('');
        refSel.value = cur;
      }

      const items = data.items || [];
      if (!items.length) {
        tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding:20px; color:var(--text-muted);">Chưa có đơn hàng nào gắn hoa hồng người giới thiệu. Bạn có thể gắn trực tiếp trong Hồ sơ Khách hàng hoặc khi Tạo/Sửa Đơn hàng.</td></tr>';
        return;
      }

      const esc = (v) => this.escapeHtml(v);
      tbody.innerHTML = items.map(it => {
        const dtBeforeVat = Math.max(0, (Number(it.total_selling) || 0) - (Number(it.vat_amount) || 0));
        const dStr = it.created_at ? new Date(String(it.created_at).replace(' ', 'T') + 'Z').toLocaleDateString('vi-VN') : '';
        const orderPaid = it.payment_status === 'PAID';
        const commPaid = it.commission_status === 'PAID';
        return `
          <tr>
            <td class="cell-nowrap">
              <strong style="color:var(--primary-light);">${esc(it.code)}</strong>
              <div style="font-size:11px; color:var(--text-dim);">${dStr}</div>
            </td>
            <td style="max-width:170px;" class="cell-wrap">
              <strong>${esc(it.customer_name || '')}</strong>
            </td>
            <td class="cell-nowrap">
              <strong style="color:#c084fc;">🤝 ${esc(it.referrer_name || 'Chưa rõ')}</strong>
              ${it.referrer_phone ? `<div style="font-size:11px; color:var(--text-dim);">${esc(it.referrer_phone)}</div>` : ''}
            </td>
            <td class="cell-nowrap" style="text-align:right;">${this.formatCurrency(dtBeforeVat)}</td>
            <td class="cell-nowrap" style="text-align:center; font-weight:700; color:#c084fc;">${Number(it.commission_pct || 0)}%</td>
            <td class="cell-nowrap" style="text-align:right; font-weight:800; color:${commPaid ? '#4ade80' : '#fbbf24'};">${this.formatCurrency(it.commission_amount || 0)}</td>
            <td class="cell-nowrap">
              ${orderPaid
                ? '<span class="badge badge-paid">✅ Đã TT</span>'
                : `<span class="badge badge-unpaid" title="Khách còn nợ ${this.formatCurrency(it.remaining_amount)}">⏳ Còn nợ</span>`}
            </td>
            <td class="cell-nowrap">
              ${commPaid
                ? '<span class="badge badge-paid">✅ Đã chi HH</span>'
                : '<span class="badge badge-partial">⏳ Chưa chi</span>'}
            </td>
            <td class="cell-nowrap">
              ${!commPaid && (Number(it.commission_amount) || 0) > 0
                ? `<button class="btn btn-primary btn-sm" style="background:#7c3aed; border-color:transparent;" onclick="App.payOrderCommission('${it.id}', '${esc(it.code)}', ${Math.round(it.commission_amount || 0)}, '${esc(it.referrer_name || '')}', ${orderPaid})">💸 Chi HH</button>`
                : '<span style="font-size:11.5px; color:var(--text-dim);">—</span>'}
            </td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="9" style="color:var(--accent-rose);">Lỗi tải hoa hồng: ${this.escapeHtml(err.message)}</td></tr>`;
    }
  },

  async payOrderCommission(orderId, orderCode, amount, referrerName, orderPaid) {
    const warn = orderPaid ? '' : '\n⚠️ LƯU Ý: Khách hàng vẫn CHƯA thanh toán đủ đơn này!';
    if (!confirm(`Xác nhận đã chi hoa hồng ${this.formatCurrency(amount)} cho "${referrerName || 'Người giới thiệu'}" (đơn ${orderCode})?${warn}\n\nHệ thống sẽ tự động ghi 1 phiếu chi vào Sổ Quỹ.`)) {
      return;
    }
    try {
      const res = await fetch(`/api/finance/commissions/${encodeURIComponent(orderId)}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payment_method: 'BANK_TRANSFER' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi chi hoa hồng');
      alert(`✅ Đã xác nhận chi ${this.formatCurrency(data.commission_amount)} hoa hồng cho đơn ${data.order_code}!`);
      await this.loadFinance();
      if (this.loadDashboard) this.loadDashboard();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  async bulkUpdateCustomerDebtReminder() {
    const groupEl = document.getElementById('bulk-reminder-group');
    const daysEl = document.getElementById('bulk-reminder-days');
    const group = groupEl ? groupEl.value : 'ALL';
    const days = Number(daysEl ? daysEl.value : 0);
    const groupLabel = groupEl ? groupEl.options[groupEl.selectedIndex].text : 'Tất cả';
    const daysLabel = daysEl ? daysEl.options[daysEl.selectedIndex].text : '';

    if (!confirm(`Áp dụng chu kỳ nhắc nợ "${daysLabel}" cho "${groupLabel}"?`)) return;
    try {
      const res = await fetch('/api/customers/bulk-debt-reminder', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer_group: group, debt_reminder_days: days })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi cập nhật hàng loạt');
      alert(`✅ Đã cập nhật chu kỳ nhắc nợ cho ${data.updated_count} khách hàng!`);
      await this.loadCustomers();
      if (this.state.activeTab === 'finance') this.loadFinance();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  async updateCustomerDebtReminder(customerId, days) {
    try {
      const res = await fetch(`/api/customers/${customerId}/debt-reminder`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ debt_reminder_days: Number(days) })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi cập nhật chu kỳ nhắc nợ');
      if (this.state.activeTab === 'finance') await this.loadFinance();
      if (this.state.activeTab === 'customers' || this.state.customers?.length) await this.loadCustomers();
    } catch (err) {
      alert('Lỗi cập nhật chu kỳ nhắc nợ: ' + err.message);
      if (this.state.activeTab === 'finance') this.loadFinance();
      if (this.state.activeTab === 'customers') this.loadCustomers();
    }
  }
});
