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
                ${t.type === 'INCOME_DEPOSIT' ? 'Cọc Đơn' : (t.type === 'INCOME_BALANCE' ? 'Tất Toán' : 'Chi Xưởng')}
              </span>
            </td>
            <td style="font-weight:700; color:${t.type.includes('INCOME') ? 'var(--accent-green)' : 'var(--accent-rose)'};">
              ${t.type.includes('INCOME') ? '+' : '-'}${this.formatCurrency(t.amount)}
            </td>
            <td style="font-size:11px; color:var(--text-dim);">${t.payment_method === 'BANK_TRANSFER' ? 'Chuyển Khoản' : 'Tiền Mặt'}</td>
          </tr>
        `).join('');
      }
    } catch (err) {
      console.error('Error loading finance:', err);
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
