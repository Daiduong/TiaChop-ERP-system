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
      this._commissionItems = items;
      const selAll = document.getElementById('comm-select-all');
      if (selAll) selAll.checked = false;

      if (!items.length) {
        tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding:20px; color:var(--text-muted);">Chưa có đơn hàng nào gắn hoa hồng người giới thiệu. Bạn có thể gắn trực tiếp trong Hồ sơ Khách hàng hoặc khi Tạo/Sửa Đơn hàng.</td></tr>';
        this.updateCommissionSelectionSummary();
        this.loadCommissionStatements();
        return;
      }

      const esc = (v) => this.escapeHtml(v);
      tbody.innerHTML = items.map(it => {
        const dtBeforeVat = Math.max(0, (Number(it.total_selling) || 0) - (Number(it.vat_amount) || 0));
        const dStr = it.created_at ? new Date(String(it.created_at).replace(' ', 'T') + 'Z').toLocaleDateString('vi-VN') : '';
        const orderPaid = it.payment_status === 'PAID';
        const commPaid = it.commission_status === 'PAID';
        const canSelect = !commPaid && (Number(it.commission_amount) || 0) > 0;
        return `
          <tr>
            <td style="text-align:center;">
              ${canSelect
                ? `<input type="checkbox" class="comm-row-chk" value="${esc(it.id)}" data-amt="${Math.round(it.commission_amount || 0)}" data-ref="${esc(it.referrer_name || '')}" onchange="App.updateCommissionSelectionSummary()">`
                : '<span style="color:var(--text-dim);">—</span>'}
            </td>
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
              ${canSelect
                ? `<button class="btn btn-primary btn-sm" style="background:#7c3aed; border-color:transparent;" onclick="App.payOrderCommission('${it.id}', '${esc(it.code)}', ${Math.round(it.commission_amount || 0)}, '${esc(it.referrer_name || '')}', ${orderPaid})">💸 Chi lẻ</button>`
                : '<span style="font-size:11.5px; color:var(--text-dim);">—</span>'}
            </td>
          </tr>
        `;
      }).join('');
      this.updateCommissionSelectionSummary();
      this.loadCommissionStatements();
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="10" style="color:var(--accent-rose);">Lỗi tải hoa hồng: ${this.escapeHtml(err.message)}</td></tr>`;
    }
  },

  toggleAllCommissionRows(checked) {
    document.querySelectorAll('.comm-row-chk').forEach(cb => { cb.checked = !!checked; });
    this.updateCommissionSelectionSummary();
  },

  updateCommissionSelectionSummary() {
    const infoEl = document.getElementById('comm-selected-info');
    if (!infoEl) return;
    const chks = Array.from(document.querySelectorAll('.comm-row-chk:checked'));
    if (!chks.length) {
      infoEl.innerHTML = '☑️ Tick chọn các đơn <strong>chưa chi HH</strong> của cùng 1 người giới thiệu để lập Bảng Kê Chi Hoa Hồng.';
      return;
    }
    const total = chks.reduce((s, c) => s + (Number(c.dataset.amt) || 0), 0);
    const refs = [...new Set(chks.map(c => c.dataset.ref).filter(Boolean))];
    const warn = refs.length > 1 ? ` <span style="color:#f87171; font-weight:700;">(⚠️ Đang chọn ${refs.length} người khác nhau — hãy lọc 1 người)</span>` : '';
    infoEl.innerHTML = `✅ Đã chọn <strong>${chks.length} đơn</strong>${refs.length === 1 ? ` của <strong style="color:#c084fc;">${this.escapeHtml(refs[0])}</strong>` : ''} • Tổng HH: <strong style="color:#fbbf24;">${this.formatCurrency(total)}</strong>${warn}`;
  },

  async createCommissionStatement() {
    const chks = Array.from(document.querySelectorAll('.comm-row-chk:checked'));
    if (!chks.length) {
      if (this.toast) this.toast('Vui lòng tick chọn ít nhất 1 đơn chưa chi HH để lập bảng kê!', 'warning');
      else alert('Vui lòng tick chọn ít nhất 1 đơn chưa chi HH để lập bảng kê!');
      return;
    }
    const refs = [...new Set(chks.map(c => c.dataset.ref).filter(Boolean))];
    if (refs.length > 1) {
      const msg = `Bạn đang chọn đơn của ${refs.length} người giới thiệu khác nhau (${refs.join(', ')}). Hãy lọc theo 1 người giới thiệu trước khi lập bảng kê chi!`;
      if (this.toast) this.toast(msg, 'error');
      else alert(msg);
      return;
    }
    const total = chks.reduce((s, c) => s + (Number(c.dataset.amt) || 0), 0);
    const mVal = document.getElementById('comm-filter-month')?.value || '';
    const defaultPeriod = mVal ? `Tháng ${mVal.split('-')[1]}/${mVal.split('-')[0]}` : `Tháng ${new Date().getMonth() + 1}/${new Date().getFullYear()}`;
    const periodLabel = prompt(`Lập Bảng Kê Chi Hoa Hồng cho "${refs[0] || 'Người giới thiệu'}" (${chks.length} đơn • ${this.formatCurrency(total)}).\n\nNhập kỳ đối soát:`, defaultPeriod);
    if (periodLabel === null) return;

    try {
      const res = await fetch('/api/finance/commission-statements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order_ids: chks.map(c => c.value),
          period_label: periodLabel.trim() || defaultPeriod
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lập bảng kê hoa hồng');
      const st = data.statement;
      if (this.toast) this.toast(`✅ Đã lập bảng kê ${st.code} (${st.orders_count} đơn • ${this.formatCurrency(st.total_commission)})!`, 'success');
      else alert(`✅ Đã lập bảng kê ${st.code}!`);
      await this.loadCommissionStatements();
      this.toggleAllCommissionRows(false);
    } catch (err) {
      if (this.toast) this.toast('❌ ' + err.message, 'error');
      else alert('❌ ' + err.message);
    }
  },

  async loadCommissionStatements() {
    const tbody = document.getElementById('finance-comm-statements-tbody');
    if (!tbody) return;
    try {
      const res = await fetch('/api/finance/commission-statements');
      const rows = await res.json();
      if (!res.ok) throw new Error(rows.error || 'Lỗi tải bảng kê');
      if (!Array.isArray(rows) || !rows.length) {
        tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:16px; color:var(--text-muted);">Chưa có bảng kê chi hoa hồng nào. Hãy tick chọn các đơn phía trên rồi bấm "📋 Lập Bảng Kê Chi HH".</td></tr>';
        return;
      }
      const esc = v => this.escapeHtml(v);
      tbody.innerHTML = rows.map(st => {
        const isPaid = st.status === 'PAID';
        const dStr = st.created_at ? new Date(String(st.created_at).replace(' ', 'T') + 'Z').toLocaleDateString('vi-VN') : '';
        return `
          <tr>
            <td class="cell-nowrap">
              <strong style="color:var(--primary-light);">${esc(st.code)}</strong>
              <div style="font-size:11px; color:var(--text-dim);">${esc(st.period_label || '')} • ${dStr}</div>
            </td>
            <td>
              <strong style="color:#c084fc;">🤝 ${esc(st.referrer_name)}</strong>
              ${st.referrer_phone ? `<span style="font-size:11.5px; color:var(--text-muted);"> (${esc(st.referrer_phone)})</span>` : ''}
              ${st.bank_info ? `<div style="font-size:11px; color:var(--text-dim);">🏦 ${esc(st.bank_info)}</div>` : ''}
            </td>
            <td style="text-align:center; font-weight:700;">${Number(st.orders_count || 0)}</td>
            <td class="cell-nowrap" style="text-align:right;">${this.formatCurrency(st.total_revenue_before_vat || 0)}</td>
            <td class="cell-nowrap" style="text-align:right; font-weight:800; color:${isPaid ? '#4ade80' : '#fbbf24'};">${this.formatCurrency(st.total_commission || 0)}</td>
            <td class="cell-nowrap">
              ${isPaid
                ? '<span class="badge badge-paid">✅ Đã chi trả</span>'
                : '<span class="badge badge-partial">⏳ Chờ chi</span>'}
            </td>
            <td class="cell-nowrap" style="display:flex; gap:6px; flex-wrap:wrap;">
              <button class="btn btn-secondary btn-sm" onclick="App.printCommissionStatement('${esc(st.id)}')" title="In bảng kê gửi đối soát">🖨️ In</button>
              ${!isPaid ? `<button class="btn btn-primary btn-sm" style="background:#16a34a; border-color:transparent;" onclick="App.payCommissionStatement('${esc(st.id)}', '${esc(st.code)}', ${Math.round(st.total_commission || 0)}, '${esc(st.referrer_name)}')">💸 Xác nhận chi</button>` : ''}
              ${!isPaid ? `<button class="btn btn-secondary btn-sm" onclick="App.deleteCommissionStatement('${esc(st.id)}', '${esc(st.code)}')" title="Xóa bảng kê nháp">🗑️</button>` : ''}
            </td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" style="color:var(--accent-rose);">Lỗi tải bảng kê: ${this.escapeHtml(err.message)}</td></tr>`;
    }
  },

  async printCommissionStatement(id) {
    try {
      const res = await fetch(`/api/finance/commission-statements/${encodeURIComponent(id)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không tải được bảng kê');
      const { statement: st, orders, company } = data;
      const esc = v => this.escapeHtml(v);
      const money = n => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ';
      const rowsHtml = (orders || []).map((o, idx) => {
        const dt = Math.max(0, (Number(o.total_selling) || 0) - (Number(o.vat_amount) || 0));
        const dStr = o.created_at ? new Date(String(o.created_at).replace(' ', 'T') + 'Z').toLocaleDateString('vi-VN') : '';
        return `
          <tr>
            <td style="text-align:center;">${idx + 1}</td>
            <td><strong>${esc(o.code)}</strong></td>
            <td style="text-align:center;">${dStr}</td>
            <td>${esc(o.customer_name || '')}</td>
            <td style="text-align:right;">${money(dt)}</td>
            <td style="text-align:center;">${Number(o.commission_pct || 0)}%</td>
            <td style="text-align:right;"><strong>${money(o.commission_amount || 0)}</strong></td>
            <td style="text-align:center;">${o.payment_status === 'PAID' ? 'Đã TT' : 'Còn nợ'}</td>
          </tr>`;
      }).join('');

      const w = window.open('', '_blank');
      w.document.write(`
        <html><head><meta charset="utf-8"><title>Bảng Kê Chi Hoa Hồng - ${esc(st.code)}</title>
        <style>
          body{font-family:Arial,sans-serif;max-width:860px;margin:20px auto;color:#0f172a;padding:18px;font-size:13px;}
          .hdr{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0284c7;padding-bottom:10px;margin-bottom:16px;}
          h1{text-align:center;font-size:19px;margin:10px 0 4px;color:#0f172a;}
          .sub{text-align:center;color:#475569;margin-bottom:16px;font-size:13px;}
          .info{background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:10px 14px;margin-bottom:14px;line-height:1.7;}
          table{width:100%;border-collapse:collapse;margin-bottom:16px;}
          th,td{border:1px solid #cbd5e1;padding:7px 8px;font-size:12.5px;}
          th{background:#f1f5f9;font-weight:700;}
          .tot-row td{background:#f0f9ff;font-weight:800;font-size:13.5px;}
          .signs{display:grid;grid-template-columns:1fr 1fr 1fr;text-align:center;margin-top:28px;gap:12px;}
          .signs div strong{display:block;margin-bottom:58px;}
          @media print { .no-print{display:none;} }
        </style></head><body>
        <div class="hdr">
          <div>
            <strong style="font-size:15px;color:#0284c7;">${esc(company.company_name || 'CÔNG TY TNHH IN TIA CHỚP')}</strong><br>
            <small>${esc(company.company_address || '')}</small><br>
            <small>Hotline: ${esc(company.company_hotline || company.company_phone || '')}${company.company_tax_code ? ' • MST: ' + esc(company.company_tax_code) : ''}</small>
          </div>
          <div style="text-align:right;">
            <strong>Mã bảng kê: ${esc(st.code)}</strong><br>
            <small>Ngày lập: ${new Date().toLocaleDateString('vi-VN')}</small><br>
            <small>Trạng thái: <strong>${st.status === 'PAID' ? 'ĐÃ CHI TRẢ' : 'CHỜ CHI TRẢ'}</strong></small>
          </div>
        </div>
        <h1>BẢNG KÊ ĐỐI SOÁT &amp; CHI TRẢ HOA HỒNG</h1>
        <div class="sub">Kỳ đối soát: <strong>${esc(st.period_label || '')}</strong></div>
        <div class="info">
          <div><strong>Người nhận hoa hồng / Đối tác:</strong> ${esc(st.referrer_name)}${st.referrer_phone ? ' — SĐT: ' + esc(st.referrer_phone) : ''}</div>
          <div><strong>Tài khoản ngân hàng nhận:</strong> ${esc(st.bank_info || 'Chưa cập nhật')}</div>
          ${st.notes ? `<div><strong>Ghi chú:</strong> ${esc(st.notes)}</div>` : ''}
        </div>
        <table>
          <thead>
            <tr>
              <th style="width:36px;">STT</th>
              <th>Mã Đơn</th>
              <th>Ngày Đặt</th>
              <th>Khách Hàng</th>
              <th style="text-align:right;">DT Trước VAT</th>
              <th>% HH</th>
              <th style="text-align:right;">Tiền Hoa Hồng</th>
              <th>TT Đơn</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
            <tr class="tot-row">
              <td colspan="4" style="text-align:right;">TỔNG CỘNG (${orders.length} đơn)</td>
              <td style="text-align:right;">${money(st.total_revenue_before_vat || 0)}</td>
              <td></td>
              <td style="text-align:right;color:#0284c7;">${money(st.total_commission || 0)}</td>
              <td></td>
            </tr>
          </tbody>
        </table>
        <div class="signs">
          <div><strong>Người lập bảng kê</strong><em>(Ký, ghi rõ họ tên)</em></div>
          <div><strong>Giám đốc / Duyệt chi</strong><em>(Ký, đóng dấu)</em></div>
          <div><strong>Người nhận hoa hồng</strong><em>(Ký, xác nhận đã nhận)</em></div>
        </div>
        <div class="no-print" style="text-align:center;margin-top:24px;">
          <button onclick="window.print()" style="padding:8px 20px;background:#0284c7;color:#fff;border:none;border-radius:6px;font-weight:700;cursor:pointer;">🖨️ In / Lưu PDF</button>
        </div>
        </body></html>`);
      w.document.close();
    } catch (err) {
      if (this.toast) this.toast('❌ ' + err.message, 'error');
      else alert('❌ ' + err.message);
    }
  },

  async payCommissionStatement(id, code, amount, referrerName) {
    if (!confirm(`Xác nhận đã CHI TRẢ bảng kê ${code} số tiền ${this.formatCurrency(amount)} cho "${referrerName}"?\n\nHệ thống sẽ đánh dấu ĐÃ CHI HH cho toàn bộ đơn trong bảng kê và tự động ghi 1 phiếu chi vào Sổ Quỹ.`)) return;
    try {
      const res = await fetch(`/api/finance/commission-statements/${encodeURIComponent(id)}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payment_method: 'BANK_TRANSFER' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi xác nhận chi bảng kê');
      const msg = `✅ Đã xác nhận chi ${this.formatCurrency(data.paid_amount)} theo bảng kê ${data.statement_code} (${data.orders_paid} đơn)!`;
      if (this.toast) this.toast(msg, 'success');
      else alert(msg);
      await this.loadFinance();
      if (this.loadDashboard) this.loadDashboard();
    } catch (err) {
      if (this.toast) this.toast('❌ ' + err.message, 'error');
      else alert('❌ ' + err.message);
    }
  },

  async deleteCommissionStatement(id, code) {
    if (!confirm(`Xóa bảng kê nháp ${code}? (Các đơn hàng bên trong vẫn giữ nguyên trạng thái chưa chi HH).`)) return;
    try {
      const res = await fetch(`/api/finance/commission-statements/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi xóa bảng kê');
      if (this.toast) this.toast(`🗑️ Đã xóa bảng kê ${code}`, 'success');
      await this.loadCommissionStatements();
    } catch (err) {
      if (this.toast) this.toast('❌ ' + err.message, 'error');
      else alert('❌ ' + err.message);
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
