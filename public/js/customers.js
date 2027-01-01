// public/js/customers.js - Module Quản Lý Khách Hàng (CRM) & Tài Khoản Portal
Object.assign(App, {
  // ==========================================
  // 5. CUSTOMERS (CRM)
  // ==========================================
  async loadPriceListOptions() {
    try {
      const res = await fetch('/api/price-lists/options');
      if (!res.ok) return;
      const lists = await res.json();
      this.state.priceLists = lists;
      const sel = document.getElementById('cust-price-list-id');
      if (sel) {
        const cur = sel.value;
        sel.innerHTML = '<option value="">⭐ Bảng Giá Mặc Định (Hệ Thống)</option>' +
          lists.map(pl => `<option value="${pl.id}">💲 ${pl.name} (${pl.code})</option>`).join('');
        sel.value = cur;
      }
    } catch (e) { console.error('loadPriceListOptions:', e); }
  },

  async loadBankAccountOptions() {
    try {
      const res = await fetch('/api/bank-accounts/options');
      if (!res.ok) return;
      const data = await res.json();
      const accounts = Array.isArray(data) ? data : (Array.isArray(data?.accounts) ? data.accounts : []);
      this.state.bankAccountOptions = accounts;
      this.state.defaultBankAccountId = data?.default_account_id || accounts.find(a => a.is_default)?.id || null;
      this.populateCustomerBankSelect();
    } catch (e) { console.error('loadBankAccountOptions:', e); }
  },

  populateCustomerBankSelect(selectedId = undefined, selectedInactiveAccount = null) {
    const sel = document.getElementById('cust-bank-account-id');
    if (!sel) return;
    const esc = (s) => this.escapeHtml(s);
    const accounts = Array.isArray(this.state.bankAccountOptions) ? this.state.bankAccountOptions : [];
    const defAcc = accounts.find(a => a.is_default)
      || this.state.settings?.default_bank_account
      || accounts[0]
      || null;
    const defLabel = defAcc && (defAcc.bank_name || defAcc.account_no)
      ? `⭐ Dùng tài khoản mặc định của công ty (${defAcc.bank_name || ''} - ${defAcc.account_no || ''})`
      : '⭐ Dùng tài khoản mặc định của công ty';

    const targetVal = selectedId !== undefined ? (selectedId || '') : (sel.value || '');
    let optsHtml = `<option value="">${esc(defLabel)}</option>` +
      accounts.map(a => {
        const prefix = a.is_default ? '⭐ ' : '🏦 ';
        const lbl = a.label ? ` (${a.label})` : '';
        return `<option value="${esc(a.id)}">${prefix}${esc(a.bank_name)} • ${esc(a.account_no)} — ${esc(a.account_holder)}${esc(lbl)}</option>`;
      }).join('');

    if (targetVal && !accounts.some(a => a.id === targetVal)) {
      const inactive = selectedInactiveAccount && selectedInactiveAccount.id === targetVal ? selectedInactiveAccount : null;
      const inactiveDesc = inactive
        ? `⚠️ ${inactive.bank_name} • ${inactive.account_no} [Ngừng dùng — đang fallback về mặc định]`
        : `⚠️ Tài khoản cũ (${targetVal}) [Ngừng dùng — đang fallback về mặc định]`;
      optsHtml += `<option value="${esc(targetVal)}">${esc(inactiveDesc)}</option>`;
    }

    sel.innerHTML = optsHtml;
    sel.value = targetVal;
    this._editingInactiveBankAccount = (selectedInactiveAccount && !selectedInactiveAccount.is_active) ? selectedInactiveAccount : null;
    this.onCustomerBankAccountChange();
  },

  onCustomerBankAccountChange() {
    const sel = document.getElementById('cust-bank-account-id');
    const hint = document.getElementById('cust-bank-account-hint');
    if (!sel || !hint) return;
    const esc = (s) => this.escapeHtml(s);
    const val = sel.value || '';
    const accounts = Array.isArray(this.state.bankAccountOptions) ? this.state.bankAccountOptions : [];
    const defAcc = accounts.find(a => a.is_default) || this.state.settings?.default_bank_account || null;

    if (!val) {
      hint.style.color = 'var(--text-muted)';
      hint.innerHTML = defAcc && defAcc.account_no
        ? `Đang dùng tài khoản mặc định: <strong>${esc(defAcc.bank_name)} • ${esc(defAcc.account_no)}</strong> (${esc(defAcc.account_holder || '')}). Nếu công ty đổi tài khoản mặc định, khách sẽ tự động cập nhật theo.`
        : 'Khách sẽ tự động sử dụng tài khoản ngân hàng mặc định của công ty.';
      return;
    }

    const activeMatch = accounts.find(a => a.id === val);
    if (activeMatch) {
      hint.style.color = 'var(--primary-light)';
      hint.innerHTML = `✅ Khách hàng sẽ hiển thị tài khoản riêng: <strong>${esc(activeMatch.bank_name)} • ${esc(activeMatch.account_no)}</strong> (${esc(activeMatch.account_holder)}).`;
      return;
    }

    const inactive = this._editingInactiveBankAccount;
    hint.style.color = 'var(--accent-amber)';
    hint.innerHTML = `⚠️ Tài khoản được chọn trước đây${inactive ? ` (${esc(inactive.bank_name)} • ${esc(inactive.account_no)})` : ''} hiện đang <strong>ngừng sử dụng</strong>. Các chứng từ &amp; VietQR hiện tại đang tự động fallback về tài khoản mặc định${defAcc?.account_no ? ` (${esc(defAcc.bank_code || defAcc.bank_name)} • ${esc(defAcc.account_no)})` : ''}. Hãy chọn tài khoản mặc định hoặc tài khoản khác đang hoạt động.`;
  },

  populateCustomerVatPolicySelect(selectedId = undefined, selectedInactivePolicy = null) {
    const sel = document.getElementById('cust-vat-policy-id');
    if (!sel) return;
    const esc = (s) => this.escapeHtml(s);
    const policies = Array.isArray(this.state.vatPolicies) ? this.state.vatPolicies.filter(p => p && p.is_active !== false) : [];
    const defRes = (typeof this.resolveVatLocal === 'function') ? this.resolveVatLocal({}) : (this.state.defaultVatResolution || null);
    const defLabel = defRes && defRes.policy_name
      ? `⭐ Dùng chính sách VAT mặc định (${defRes.policy_name} • hiện tại ${defRes.vat_rate}%)`
      : '⭐ Dùng chính sách VAT mặc định của hệ thống';

    const targetVal = selectedId !== undefined ? (selectedId || '') : (sel.value || '');
    let optsHtml = `<option value="">${esc(defLabel)}</option>` +
      policies.map(p => {
        const curRate = p.current_resolved?.vat_rate ?? p.fallback_rate;
        const prefix = p.is_default ? '⭐ ' : '🧾 ';
        return `<option value="${esc(p.id)}">${prefix}${esc(p.name)} (${esc(p.code)}) • Hiện tại ${curRate}%</option>`;
      }).join('');

    if (targetVal && !policies.some(p => p.id === targetVal)) {
      const inactive = selectedInactivePolicy && selectedInactivePolicy.id === targetVal ? selectedInactivePolicy : null;
      const inactiveDesc = inactive
        ? `⚠️ ${inactive.name} (${inactive.code}) [Ngừng dùng — đang fallback về mặc định]`
        : `⚠️ Chính sách cũ (${targetVal}) [Ngừng dùng — đang fallback về mặc định]`;
      optsHtml += `<option value="${esc(targetVal)}">${esc(inactiveDesc)}</option>`;
    }

    sel.innerHTML = optsHtml;
    sel.value = targetVal;
    this._editingInactiveVatPolicy = (selectedInactivePolicy && selectedInactivePolicy.is_active === false) ? selectedInactivePolicy : null;
    this.onCustomerVatPolicyChange();
  },

  onCustomerVatPolicyChange() {
    const sel = document.getElementById('cust-vat-policy-id');
    const hint = document.getElementById('cust-vat-policy-hint');
    if (!sel || !hint) return;
    const esc = (s) => this.escapeHtml(s);
    const val = sel.value || '';
    const policies = Array.isArray(this.state.vatPolicies) ? this.state.vatPolicies.filter(p => p && p.is_active !== false) : [];
    const defRes = (typeof this.resolveVatLocal === 'function') ? this.resolveVatLocal({}) : null;

    if (!val) {
      hint.style.color = 'var(--text-muted)';
      hint.innerHTML = defRes
        ? `Đang áp dụng chính sách mặc định hệ thống: <strong>${esc(defRes.policy_name || 'Mặc định')}</strong> (hiện tại <strong>${defRes.vat_rate}%</strong>). Khi hệ thống thay đổi chính sách/lịch ngày giờ, khách tự cập nhật theo.`
        : 'Khách sẽ tự động áp dụng chính sách % VAT mặc định của hệ thống.';
      return;
    }

    const match = policies.find(p => p.id === val);
    if (match) {
      const res = (typeof this.resolveVatLocal === 'function') ? this.resolveVatLocal({ policyId: match.id }) : null;
      const rate = res?.vat_rate ?? match.current_resolved?.vat_rate ?? match.fallback_rate;
      const rulesCount = Array.isArray(match.rules) ? match.rules.length : 0;
      hint.style.color = 'var(--primary-light)';
      hint.innerHTML = `✅ Thuế suất hiện tại: <strong>${rate}%</strong> (${esc(match.name)} • Fallback ${match.fallback_rate}%${rulesCount ? ` • ${rulesCount} quy tắc lịch` : ''}).`;
      return;
    }

    const inactive = this._editingInactiveVatPolicy;
    hint.style.color = 'var(--accent-amber)';
    hint.innerHTML = `⚠️ Chính sách trước đây${inactive ? ` (${esc(inactive.name)})` : ''} đã <strong>ngừng áp dụng</strong> — hiện đang fallback về mặc định (${defRes ? `${defRes.vat_rate}%` : 'hệ thống'}).`;
  },

  async loadCustomers() {
    try {
      const [res, tierStatusRes] = await Promise.all([
        fetch('/api/customers'),
        fetch('/api/tier-policy-status').catch(() => null),
        this.loadPriceListOptions(),
        this.loadBankAccountOptions(),
        (typeof this.loadVatPolicyOptions === 'function' ? this.loadVatPolicyOptions() : Promise.resolve())
      ]);
      const customers = await res.json();
      let tierEnabled = true;
      if (tierStatusRes && tierStatusRes.ok) {
        const ts = await tierStatusRes.json();
        tierEnabled = ts.enabled !== false;
      }
      this.state.tierSystemEnabled = tierEnabled;
      this.state.customers = customers;
      this.loadReorderCandidates();

      // Đồng bộ dropdown chọn Khách hàng trong Bộ Tính Giá & gắn Smart Combobox cho toàn bộ 5 ô chọn KH
      const calcCustSel = document.getElementById('calc-customer-select');
      if (calcCustSel) {
        const curVal = calcCustSel.value;
        calcCustSel.innerHTML = '<option value="">⭐ Khách lẻ / Bảng Giá Mặc Định (Hệ Thống)</option>' +
          customers.map(c => `<option value="${c.id}">${c.name}${c.price_list_name ? ' • 💲 ' + c.price_list_name : ''}</option>`).join('');
        calcCustSel.value = curVal;
      }
      this.initAllCustomerPickers();

      // Ẩn/hiện cột Hạng & DS Tháng và mục chọn hạng trong modal khi Admin tắt chính sách phân hạng
      document.querySelectorAll('#customers-main-table th.col-tier-info').forEach(th => {
        th.style.display = tierEnabled ? '' : 'none';
      });
      const tierGroup = document.getElementById('cust-tier-override-group');
      if (tierGroup) tierGroup.style.display = tierEnabled ? '' : 'none';

      this._crmPageLimit = this._crmPageLimit || 50;
      this.renderCustomersTable();
    } catch (err) {
      console.error('Error loading customers:', err);
    }
  },

  initAllCustomerPickers() {
    if (!window.CustomerPicker) return;
    CustomerPicker.attach('calc-customer-select', {
      emptyLabel: '⭐ Khách lẻ / Bảng Giá Mặc Định (Hệ Thống)',
      placeholder: '🔍 Gõ tên khách, SĐT, mã KH...',
      compact: true
    });
    CustomerPicker.attach('orders-filter-customer', {
      emptyLabel: '-- Tất cả khách hàng --',
      placeholder: '🔍 Lọc theo khách hàng...',
      compact: true
    });
    CustomerPicker.attach('form-order-customer', {
      emptyLabel: '-- Chọn khách hàng --',
      placeholder: '🔍 Gõ tên, mã KH, SĐT, công ty...',
      allowEmpty: true
    });
    CustomerPicker.attach('rp-customer', {
      emptyLabel: '-- Chọn khách hàng --',
      placeholder: '🔍 Tìm khách xem công nợ...',
      allowEmpty: true
    });
    CustomerPicker.attach('st-filter-customer', {
      emptyLabel: '-- Tất cả khách hàng --',
      placeholder: '🔍 Lọc bảng kê theo khách...',
      compact: true
    });
    CustomerPicker.sync();
  },

  onCustomersFilterChange() {
    this._crmPageLimit = 50;
    this.renderCustomersTable();
  },

  loadMoreCustomers() {
    this._crmPageLimit = (this._crmPageLimit || 50) + 50;
    this.renderCustomersTable();
  },

  renderCustomersTable() {
    const tbody = document.getElementById('customers-table-tbody');
    if (!tbody) return;
    const all = this.state.customers || [];
    const tierEnabled = this.state.tierSystemEnabled !== false;

    const rawQ = (document.getElementById('crm-search-input')?.value || '').trim();
    const filterType = document.getElementById('crm-filter-type')?.value || 'ALL';
    const sortBy = document.getElementById('crm-sort-by')?.value || 'NEWEST';

    const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();
    const tokens = rawQ ? norm(rawQ).split(/\s+/).filter(Boolean) : [];

    let list = all.filter(c => {
      if (filterType === 'DEBT' && !(Number(c.current_debt) > 0)) return false;
      if (filterType === 'VAT' && !(c.tax_code || c.tax_company)) return false;
      if (filterType === 'REFERRER' && !String(c.referrer_name || '').trim()) return false;
      if (!tokens.length) return true;
      const contactsStr = Array.isArray(c.contacts) ? c.contacts.map(ct => `${ct.name || ''} ${ct.phone || ''}`).join(' ') : '';
      const hay = norm([c.code, c.name, c.phone, c.tax_company, c.tax_code, c.referrer_name, c.referrer_phone, contactsStr].join(' '));
      return tokens.every(t => hay.includes(t));
    });

    if (sortBy === 'NAME_ASC') {
      list = list.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi'));
    } else if (sortBy === 'DEBT_DESC') {
      list = list.slice().sort((a, b) => (Number(b.current_debt) || 0) - (Number(a.current_debt) || 0));
    }

    const cntEl = document.getElementById('crm-result-count');
    if (cntEl) cntEl.textContent = `${list.length}/${all.length} khách`;

    const limit = this._crmPageLimit || 50;
    const shown = list.slice(0, limit);
    const pagBar = document.getElementById('crm-pagination-bar');
    if (pagBar) {
      if (list.length > shown.length) {
        pagBar.style.display = 'block';
        pagBar.innerHTML = `<button class="btn btn-secondary btn-sm" onclick="App.loadMoreCustomers()">⬇️ Xem thêm (${shown.length}/${list.length} khách)</button>`;
      } else {
        pagBar.style.display = 'none';
      }
    }

    if (!shown.length) {
      tbody.innerHTML = `<tr><td colspan="12" style="text-align:center; padding:24px; color:var(--text-muted);">Không tìm thấy khách hàng nào phù hợp.</td></tr>`;
      return;
    }

    const esc = (s) => this.escapeHtml(s);
    tbody.innerHTML = shown.map(c => {
        const contactsList = c.contacts.map(ct => `
          <span style="display:inline-block; background:var(--bg-elevated); padding:2px 6px; border-radius:4px; font-size:11px; margin:2px;">
            👤 ${esc(ct.name)} (${esc(ct.phone || '')})
          </span>
        `).join('');

        const tier = c.tier || { icon: '👤', name: 'Thành Viên', color: '#94a3b8', monthly_revenue: 0, discount_pct: 0, effective_discount_pct: c.default_discount || 0 };
        const tierBadge = `
          <div style="display:flex; flex-direction:column; gap:2px;">
            <span class="badge" style="background:${tier.color}22; color:${tier.color}; border:1px solid ${tier.color}55; width:fit-content;">
              ${tier.icon} ${tier.name}${tier.is_override ? ' ★' : ''}
            </span>
            <span style="font-size:11px; color:var(--text-dim);">DS tháng: <strong>${this.formatCurrency(tier.monthly_revenue || 0)}</strong></span>
          </div>
        `;

        let portalStatusHtml = '';
        if (c.portal_disabled) {
          portalStatusHtml = `
            <div style="display:flex; flex-direction:column; gap:2px;">
              <span class="badge badge-unpaid" style="width:fit-content;">🔒 Đã khóa</span>
              <span style="font-size:11px; color:var(--text-dim);">${c.phone || c.code || ''}</span>
            </div>`;
        } else if (c.has_portal_pin) {
          const lastLoginStr = c.portal_last_login
            ? new Date(String(c.portal_last_login).replace(' ', 'T') + 'Z').toLocaleDateString('vi-VN')
            : 'Chưa đăng nhập';
          portalStatusHtml = `
            <div style="display:flex; flex-direction:column; gap:2px;">
              <span class="badge badge-paid" style="width:fit-content;">✅ Đã kích hoạt</span>
              <span style="font-size:11px; color:var(--text-dim);">Đăng nhập: ${lastLoginStr}${c.portal_active_sessions > 0 ? ` • ${c.portal_active_sessions} phiên` : ''}</span>
            </div>`;
        } else {
          portalStatusHtml = `<span style="font-size:11.5px; color:var(--text-dim);">⚪ Chưa cấp PIN</span>`;
        }

        const displayDiscount = tierEnabled ? (tier.effective_discount_pct ?? (c.default_discount || 0)) : (c.default_discount || 0);

        const resolvedBank = c.resolved_bank_account || null;
        const selectedBank = c.selected_bank_account || null;
        const hasAssigned = !!(c.bank_account_id && String(c.bank_account_id).trim());
        let bankCellHtml = '';
        if (hasAssigned && selectedBank && !selectedBank.is_active) {
          const defCode = resolvedBank ? (resolvedBank.bank_code || resolvedBank.bank_name || '') : '';
          bankCellHtml = `
            <div style="font-size:11.5px; line-height:1.35;" title="TK cũ (${esc(selectedBank.bank_name)} • ${esc(selectedBank.account_no)}) đã ngừng dùng">
              <span class="badge badge-partial" style="font-size:10px;">⚠️ TK cũ ngừng dùng → Mặc định${defCode ? ` (${esc(defCode)})` : ''}</span>
              ${resolvedBank?.account_no ? `<div style="font-size:10.5px; color:var(--text-dim); margin-top:2px;">${esc(resolvedBank.bank_code || resolvedBank.bank_name)} • ${esc(resolvedBank.account_no)}</div>` : ''}
            </div>`;
        } else if (hasAssigned && resolvedBank && resolvedBank.is_customer_specific) {
          bankCellHtml = `
            <div style="font-size:11.5px; line-height:1.35;" title="${esc(resolvedBank.bank_name)} • ${esc(resolvedBank.account_no)} • ${esc(resolvedBank.account_holder)}">
              <div>🏦 <strong>${esc(resolvedBank.bank_code || resolvedBank.bank_name)}</strong> • ${esc(resolvedBank.account_no)}</div>
              <span class="badge badge-confirmed" style="font-size:10px; margin-top:2px;">Riêng KH</span>
            </div>`;
        } else if (resolvedBank && resolvedBank.account_no) {
          bankCellHtml = `
            <div style="font-size:11.5px; color:var(--text-muted); line-height:1.35;" title="${esc(resolvedBank.bank_name)} • ${esc(resolvedBank.account_no)} • ${esc(resolvedBank.account_holder)}">
              <span>⭐ Mặc định (${esc(resolvedBank.bank_code || resolvedBank.bank_name)} • ${esc(resolvedBank.account_no)})</span>
            </div>`;
        } else {
          bankCellHtml = '<span style="font-size:11.5px; color:var(--text-dim);">⭐ Mặc định</span>';
        }

        return `
          <tr>
            <td class="cell-nowrap"><strong>${esc(c.code || 'KH')}</strong></td>
            <td style="min-width: 170px; max-width: 240px;" class="cell-wrap">
              <div style="font-weight:600; font-size:13.5px;">${esc(c.name)}</div>
              <div style="font-size:11.5px; color:var(--text-dim); line-height:1.3;">${esc(c.address || '')}</div>
            </td>
            <td class="cell-nowrap">${esc(c.phone || '')}</td>
            <td style="max-width:220px;" class="cell-wrap">${contactsList || '<span style="color:var(--text-dim);">Chưa có</span>'}</td>
            <td class="cell-nowrap col-tier-info" style="${tierEnabled ? '' : 'display:none;'}">${tierBadge}</td>
            <td class="cell-nowrap">${portalStatusHtml}</td>
            <td class="cell-nowrap">
              <span class="badge badge-quote" title="${tierEnabled ? 'Chiết khấu hiệu lực (cao nhất giữa mặc định và hạng thành viên)' : 'Chiết khấu mặc định'}">${displayDiscount}%</span>
              <div style="margin-top:3px; font-size:10.5px;">
                ${c.price_list_name
                  ? `<span class="badge badge-partial" style="font-size:10px;" title="Đang áp dụng bảng giá riêng">💲 ${c.price_list_name}</span>`
                  : '<span style="color:var(--text-dim);">⭐ Giá mặc định</span>'}
              </div>
            </td>
            <td style="font-size:11.5px; max-width: 180px;" class="cell-wrap">
              ${c.tax_code ? `<div><strong>MST:</strong> ${esc(c.tax_code)}</div><div>${esc(c.tax_company || '')}</div>` : '<span style="color:var(--text-dim);">Không lấy HĐ</span>'}
              ${(() => {
                const rv = c.resolved_vat || (typeof this.resolveVatLocal === 'function' ? this.resolveVatLocal({ customerId: c.id }) : null);
                if (!rv) return '';
                const isSpec = !!rv.is_customer_specific;
                const pLabel = rv.policy_name || rv.policy_code || 'Mặc định';
                return `<div style="margin-top:3px;"><span class="badge ${isSpec ? 'badge-confirmed' : 'badge-draft'}" style="font-size:10px;" title="${esc(pLabel)}">🧾 VAT ${rv.vat_rate}%${isSpec ? ' • Riêng KH' : ''}</span></div>`;
              })()}
            </td>
            <td class="cell-nowrap">${bankCellHtml}</td>
            <td class="cell-nowrap">
              <span style="font-weight:700; color:${c.total_debt > 0 ? 'var(--accent-rose)' : 'var(--accent-green)'};">
                ${this.formatCurrency(c.total_debt)}
              </span>
            </td>
            <td class="cell-nowrap">
              ${['ADMIN', 'ACCOUNTANT'].includes(this.state.currentRole) ? `
                <select class="form-control form-control-sm" style="font-size:12px; padding:4px 6px; min-width:135px;"
                  onchange="App.updateCustomerDebtReminder('${c.id}', this.value)">
                  <option value="0" ${(Number(c.debt_reminder_days) || 0) === 0 ? 'selected' : ''}>Không nhắc</option>
                  <option value="7" ${Number(c.debt_reminder_days) === 7 ? 'selected' : ''}>⏱ 1 tuần (7 ngày)</option>
                  <option value="15" ${Number(c.debt_reminder_days) === 15 ? 'selected' : ''}>⏱ 15 ngày</option>
                  <option value="30" ${Number(c.debt_reminder_days) === 30 ? 'selected' : ''}>⏱ 1 tháng (30 ngày)</option>
                </select>
              ` : `
                <span style="font-size:12px; color:var(--text-muted);">
                  ${Number(c.debt_reminder_days) === 7 ? '1 tuần' : (Number(c.debt_reminder_days) === 15 ? '15 ngày' : (Number(c.debt_reminder_days) === 30 ? '1 tháng' : 'Không nhắc'))}
                </span>
              `}
            </td>
            <td class="cell-nowrap">
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button class="btn btn-secondary btn-sm" onclick="App.openCustomerPortalModal('${c.id}')" title="Quản lý thông tin đăng nhập Cổng Đặt In (/portal)">🔑 TK Portal</button>
                <button class="btn btn-secondary btn-sm" onclick="App.openEditCustomerModal('${c.id}')" title="Chỉnh sửa thông tin khách hàng">✏️ Sửa</button>
                <button class="btn btn-primary btn-sm" onclick="App.openNewOrderForCustomer('${c.id}')">+ Lên Đơn</button>
              </div>
            </td>
          </tr>
        `;
      }).join('');
  },

  // ==========================================
  // QUẢN LÝ TÀI KHOẢN ĐĂNG NHẬP PORTAL KHÁCH HÀNG
  // ==========================================
  openCustomerPortalModal(customerId) {
    const c = (this.state.customers || []).find(item => item.id === customerId);
    if (!c) {
      alert('Không tìm thấy thông tin khách hàng!');
      return;
    }
    this._portalModalCustId = c.id;
    document.getElementById('cp-cust-id').value = c.id;
    document.getElementById('cp-cust-name').textContent = c.name || '—';
    document.getElementById('cp-cust-code').textContent = c.code || '—';
    document.getElementById('cp-phone').value = c.phone || '';
    document.getElementById('cp-new-pin').value = '';
    document.getElementById('cp-feedback').innerHTML = '';

    const lastLoginEl = document.getElementById('cp-last-login');
    if (lastLoginEl) {
      lastLoginEl.textContent = c.portal_last_login
        ? new Date(String(c.portal_last_login).replace(' ', 'T') + 'Z').toLocaleString('vi-VN')
        : 'Chưa đăng nhập';
    }

    const statusBadge = document.getElementById('cp-status-badge');
    if (statusBadge) {
      if (c.portal_disabled) {
        statusBadge.innerHTML = '<span class="badge badge-unpaid">🔒 Đang bị khóa</span>';
      } else if (c.has_portal_pin) {
        statusBadge.innerHTML = '<span class="badge badge-paid">✅ Đang hoạt động</span>';
      } else {
        statusBadge.innerHTML = '<span class="badge badge-quote">⚪ Chưa cấp PIN</span>';
      }
    }

    const sessEl = document.getElementById('cp-sessions-count');
    if (sessEl) sessEl.textContent = `${c.portal_active_sessions || 0} phiên đang hoạt động`;

    const lockBtn = document.getElementById('cp-btn-toggle-lock');
    if (lockBtn) {
      lockBtn.textContent = c.portal_disabled ? '🔓 Mở Khóa Tài Khoản' : '🔒 Khóa Tài Khoản';
      lockBtn.dataset.disabled = c.portal_disabled ? '1' : '0';
    }

    document.getElementById('modal-customer-portal').classList.add('active');
  },

  generateRandomPortalPin() {
    const pin = String(Math.floor(100000 + Math.random() * 900000));
    const el = document.getElementById('cp-new-pin');
    if (el) {
      el.value = pin;
      el.focus();
      el.select();
    }
    const fb = document.getElementById('cp-feedback');
    if (fb) fb.innerHTML = `<span style="color:var(--primary-light);">🎲 Đã tạo mã PIN mới: <strong>${pin}</strong> — bấm <strong>💾 Lưu Thông Tin Đăng Nhập</strong> để áp dụng!</span>`;
  },

  async saveCustomerPortalAccount() {
    const custId = document.getElementById('cp-cust-id').value;
    const phone = document.getElementById('cp-phone').value.trim();
    const newPin = document.getElementById('cp-new-pin').value.trim();
    const fb = document.getElementById('cp-feedback');
    if (!custId) return;
    if (newPin && newPin.length < 4) {
      fb.innerHTML = '<span style="color:var(--accent-rose);">❌ Mã PIN phải có ít nhất 4 ký tự!</span>';
      return;
    }
    try {
      fb.innerHTML = '<span style="color:var(--primary-light);">⏳ Đang lưu thông tin đăng nhập...</span>';
      const payload = { phone };
      if (newPin) payload.portal_pin = newPin;
      const res = await fetch(`/api/customers/${custId}/portal-account`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi cập nhật tài khoản Portal');
      await this.loadCustomers();
      this.openCustomerPortalModal(custId);
      if (newPin) document.getElementById('cp-new-pin').value = newPin; // giữ lại để tiện copy gửi khách
      document.getElementById('cp-feedback').innerHTML = newPin
        ? `<span style="color:var(--accent-green); font-weight:600;">✅ Đã lưu &amp; cấp PIN mới (<strong>${newPin}</strong>)! Bạn có thể bấm "📋 Sao Chép Thông Tin Gửi Khách" ngay.</span>`
        : '<span style="color:var(--accent-green); font-weight:600;">✅ Đã cập nhật thông tin đăng nhập thành công!</span>';
    } catch (err) {
      fb.innerHTML = `<span style="color:var(--accent-rose);">❌ ${err.message}</span>`;
    }
  },

  copyCustomerPortalCredentials() {
    const custId = document.getElementById('cp-cust-id').value;
    const c = (this.state.customers || []).find(item => item.id === custId) || {};
    const phone = document.getElementById('cp-phone').value.trim() || c.phone || '';
    const pin = document.getElementById('cp-new-pin').value.trim();
    const portalUrl = `${window.location.origin}/portal`;
    const msg = [
      `⚡ CỔNG ĐẶT IN TỰ ĐỘNG - IN TIA CHỚP`,
      `🌐 Link truy cập: ${portalUrl}`,
      `📱 Tài khoản (SĐT hoặc Mã KH): ${phone || c.code || ''}${c.code && phone ? ` (hoặc ${c.code})` : ''}`,
      pin ? `🔑 Mã PIN đăng nhập: ${pin}` : `🔑 Mã PIN: (Dùng mã PIN đã cấp hoặc chọn tab Đăng ký / Kích hoạt)`
    ].join('\n');
    navigator.clipboard?.writeText(msg).then(() => {
      document.getElementById('cp-feedback').innerHTML = '<span style="color:var(--accent-green);">📋 Đã sao chép thông tin đăng nhập! Dán gửi trực tiếp cho khách qua Zalo/Messenger.</span>';
    }).catch(() => {
      prompt('Sao chép thông tin gửi khách:', msg);
    });
  },

  async toggleCustomerPortalLock() {
    const custId = document.getElementById('cp-cust-id').value;
    const lockBtn = document.getElementById('cp-btn-toggle-lock');
    const currentlyDisabled = lockBtn?.dataset.disabled === '1';
    const nextDisabled = !currentlyDisabled;
    if (nextDisabled && !confirm('Khóa tài khoản Portal của khách hàng này? Mọi phiên đăng nhập hiện tại sẽ bị đăng xuất ngay lập tức.')) return;
    try {
      const res = await fetch(`/api/customers/${custId}/portal-account`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ portal_disabled: nextDisabled })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi thao tác');
      await this.loadCustomers();
      this.openCustomerPortalModal(custId);
      document.getElementById('cp-feedback').innerHTML = nextDisabled
        ? '<span style="color:var(--accent-amber); font-weight:600;">🔒 Đã khóa tài khoản Portal và đăng xuất toàn bộ thiết bị.</span>'
        : '<span style="color:var(--accent-green); font-weight:600;">🔓 Đã mở khóa tài khoản Portal cho khách hàng.</span>';
    } catch (err) {
      document.getElementById('cp-feedback').innerHTML = `<span style="color:var(--accent-rose);">❌ ${err.message}</span>`;
    }
  },

  async revokeCustomerPortalSessions() {
    const custId = document.getElementById('cp-cust-id').value;
    if (!confirm('Đăng xuất khách hàng này khỏi tất cả trình duyệt/thiết bị đang đăng nhập?')) return;
    try {
      const res = await fetch(`/api/customers/${custId}/portal-account`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revoke_sessions: true })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi thao tác');
      await this.loadCustomers();
      this.openCustomerPortalModal(custId);
      document.getElementById('cp-feedback').innerHTML = '<span style="color:var(--accent-green);">🚪 Đã đăng xuất toàn bộ phiên đăng nhập của khách hàng.</span>';
    } catch (err) {
      document.getElementById('cp-feedback').innerHTML = `<span style="color:var(--accent-rose);">❌ ${err.message}</span>`;
    }
  },

  async clearCustomerPortalPin() {
    const custId = document.getElementById('cp-cust-id').value;
    if (!confirm('Gỡ mã PIN Portal của khách hàng này? Khách sẽ không thể đăng nhập bằng PIN cũ nữa cho đến khi được cấp PIN mới hoặc tự kích hoạt lại.')) return;
    try {
      const res = await fetch(`/api/customers/${custId}/portal-account`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear_pin: true })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi thao tác');
      await this.loadCustomers();
      this.openCustomerPortalModal(custId);
      document.getElementById('cp-feedback').innerHTML = '<span style="color:var(--accent-amber);">🗑️ Đã gỡ mã PIN và đăng xuất toàn bộ phiên của khách hàng.</span>';
    } catch (err) {
      document.getElementById('cp-feedback').innerHTML = `<span style="color:var(--accent-rose);">❌ ${err.message}</span>`;
    }
  },

  initCustomerReferrerPicker() {
    if (!window.ReferrerPicker) return;
    window.ReferrerPicker.attach('cust-referrer-name', {
      placeholder: 'Chọn hoặc nhập tên (VD: Anh Minh)',
      onSelect: (item) => {
        const rName = document.getElementById('cust-referrer-name');
        const rPhone = document.getElementById('cust-referrer-phone');
        const rPct = document.getElementById('cust-commission-pct');
        if (rName) rName.value = item?.name || '';
        if (rPhone) rPhone.value = item?.phone || item?.bank_info || '';
        if (rPct) rPct.value = window.ReferrerPicker.resolveCommissionPct(item);
        window.ReferrerPicker.sync('cust-referrer-name');
      },
      onClear: () => {
        const rName = document.getElementById('cust-referrer-name');
        const rPhone = document.getElementById('cust-referrer-phone');
        const rPct = document.getElementById('cust-commission-pct');
        if (rName) rName.value = '';
        if (rPhone) rPhone.value = '';
        if (rPct) rPct.value = 0;
        window.ReferrerPicker.sync('cust-referrer-name');
      }
    });
  },

  async openNewCustomerModal(prefill = {}) {
    if (!Array.isArray(this.state.bankAccountOptions) || !this.state.bankAccountOptions.length) {
      await this.loadBankAccountOptions();
    }
    if ((!Array.isArray(this.state.vatPolicies) || !this.state.vatPolicies.length) && typeof this.loadVatPolicyOptions === 'function') {
      await this.loadVatPolicyOptions();
    }
    document.getElementById('modal-customer-title').textContent = '+ Thêm Khách Hàng Mới';
    document.getElementById('btn-save-customer').textContent = 'Lưu Khách Hàng';
    document.getElementById('cust-id').value = '';
    document.getElementById('cust-code').value = '';
    document.getElementById('cust-group').value = 'CORPORATE';
    document.getElementById('cust-name').value = prefill.name || '';
    document.getElementById('cust-phone').value = prefill.phone || '';
    document.getElementById('cust-discount').value = '0';
    document.getElementById('cust-address').value = '';
    document.getElementById('cust-default-show-cod').value = '1';
    const remEl = document.getElementById('cust-debt-reminder-days');
    if (remEl) remEl.value = '0';
    const plEl = document.getElementById('cust-price-list-id');
    if (plEl) plEl.value = '';
    this.populateCustomerBankSelect('', null);
    this.populateCustomerVatPolicySelect('', null);
    const tierEl = document.getElementById('cust-tier-override');
    if (tierEl) tierEl.value = '';
    const pinEl = document.getElementById('cust-portal-pin');
    if (pinEl) pinEl.value = '';
    const pinHint = document.getElementById('cust-portal-pin-hint');
    if (pinHint) pinHint.textContent = 'Khách dùng SĐT + PIN này để đăng nhập Web-to-Print (/portal)';
    document.getElementById('cust-tax-company').value = '';
    document.getElementById('cust-tax-code').value = '';
    document.getElementById('cust-tax-email').value = '';
    const rName = document.getElementById('cust-referrer-name'); if (rName) rName.value = '';
    const rPhone = document.getElementById('cust-referrer-phone'); if (rPhone) rPhone.value = '';
    const rPct = document.getElementById('cust-commission-pct'); if (rPct) rPct.value = 0;
    this.initCustomerReferrerPicker();
    if (window.ReferrerPicker) window.ReferrerPicker.sync('cust-referrer-name');
    if (typeof this.loadReferrers === 'function') Promise.resolve(this.loadReferrers()).catch(() => {});
    document.getElementById('modal-customer').classList.add('active');
  },

  async openEditCustomerModal(customerId) {
    const c = this.state.customers.find(item => item.id === customerId);
    if (!c) {
      alert('Không tìm thấy thông tin khách hàng!');
      return;
    }
    if (!Array.isArray(this.state.bankAccountOptions) || !this.state.bankAccountOptions.length) {
      await this.loadBankAccountOptions();
    }
    if ((!Array.isArray(this.state.vatPolicies) || !this.state.vatPolicies.length) && typeof this.loadVatPolicyOptions === 'function') {
      await this.loadVatPolicyOptions();
    }
    document.getElementById('modal-customer-title').textContent = `✏️ Chỉnh Sửa Khách Hàng [${c.code || c.name}]`;
    document.getElementById('btn-save-customer').textContent = '💾 Cập Nhật Khách Hàng';
    document.getElementById('cust-id').value = c.id;
    document.getElementById('cust-code').value = c.code || '';
    document.getElementById('cust-group').value = c.customer_group || 'CORPORATE';
    document.getElementById('cust-name').value = c.name || '';
    document.getElementById('cust-phone').value = c.phone || '';
    document.getElementById('cust-discount').value = c.default_discount || 0;
    document.getElementById('cust-address').value = c.address || '';
    document.getElementById('cust-default-show-cod').value = (c.default_show_cod === 0 || c.default_show_cod === '0') ? '0' : '1';
    const remEl = document.getElementById('cust-debt-reminder-days');
    if (remEl) remEl.value = String([0, 7, 15, 30].includes(Number(c.debt_reminder_days)) ? Number(c.debt_reminder_days) : 0);
    const plEl = document.getElementById('cust-price-list-id');
    if (plEl) plEl.value = c.price_list_id || '';
    this.populateCustomerBankSelect(c.bank_account_id || '', c.selected_bank_account || null);
    this.populateCustomerVatPolicySelect(c.vat_policy_id || '', c.selected_vat_policy || null);
    const tierEl = document.getElementById('cust-tier-override');
    if (tierEl) tierEl.value = c.tier_override || '';
    const pinEl = document.getElementById('cust-portal-pin');
    if (pinEl) pinEl.value = '';
    const pinHint = document.getElementById('cust-portal-pin-hint');
    if (pinHint) {
      pinHint.textContent = c.has_portal_pin
        ? '✅ Đã có mã PIN Portal — để trống nếu không muốn đổi'
        : 'Chưa có PIN Portal — nhập ≥4 ký tự để cấp quyền đăng nhập /portal';
    }
    document.getElementById('cust-tax-company').value = c.tax_company || '';
    document.getElementById('cust-tax-code').value = c.tax_code || '';
    document.getElementById('cust-tax-email').value = c.tax_email || '';
    const rName = document.getElementById('cust-referrer-name'); if (rName) rName.value = c.referrer_name || '';
    const rPhone = document.getElementById('cust-referrer-phone'); if (rPhone) rPhone.value = c.referrer_phone || '';
    const rPct = document.getElementById('cust-commission-pct'); if (rPct) rPct.value = c.default_commission_pct || 0;
    this.initCustomerReferrerPicker();
    if (window.ReferrerPicker) window.ReferrerPicker.sync('cust-referrer-name');
    if (typeof this.loadReferrers === 'function') Promise.resolve(this.loadReferrers()).catch(() => {});
    document.getElementById('modal-customer').classList.add('active');
  },

  async saveCustomer() {
    const custId = document.getElementById('cust-id').value;
    const isEdit = !!custId;
    const name = document.getElementById('cust-name').value.trim();
    if (!name) {
      alert('Vui lòng nhập tên khách hàng!');
      return;
    }
    const code = document.getElementById('cust-code').value.trim();
    const group = document.getElementById('cust-group').value;
    const phone = document.getElementById('cust-phone').value;
    const discount = parseFloat(document.getElementById('cust-discount').value) || 0;
    const address = document.getElementById('cust-address').value;
    const taxCompany = document.getElementById('cust-tax-company').value;
    const taxCode = document.getElementById('cust-tax-code').value;
    const taxEmail = document.getElementById('cust-tax-email').value;
    const defaultShowCod = parseInt(document.getElementById('cust-default-show-cod')?.value) ?? 1;
    const debtReminderDays = parseInt(document.getElementById('cust-debt-reminder-days')?.value) || 0;
    const priceListId = document.getElementById('cust-price-list-id')?.value || '';
    const bankAccountId = document.getElementById('cust-bank-account-id')?.value || '';
    const vatPolicyId = document.getElementById('cust-vat-policy-id')?.value || '';
    const tierOverride = document.getElementById('cust-tier-override')?.value || '';
    const portalPin = (document.getElementById('cust-portal-pin')?.value || '').trim();
    const referrerName = (document.getElementById('cust-referrer-name')?.value || '').trim();
    const referrerPhone = (document.getElementById('cust-referrer-phone')?.value || '').trim();
    const defaultCommissionPct = parseFloat(document.getElementById('cust-commission-pct')?.value) || 0;

    if (portalPin && portalPin.length < 4) {
      alert('Mã PIN Cổng Đặt In phải có ít nhất 4 ký tự!');
      return;
    }

    try {
      const url = isEdit ? `/api/customers/${custId}` : '/api/customers';
      const method = isEdit ? 'PUT' : 'POST';
      const payload = {
        name, code, customer_group: group, phone, default_discount: discount,
        default_show_cod: defaultShowCod, debt_reminder_days: debtReminderDays,
        price_list_id: priceListId || null,
        bank_account_id: bankAccountId || null,
        vat_policy_id: vatPolicyId || null,
        tier_override: tierOverride || null,
        referrer_name: referrerName,
        referrer_phone: referrerPhone,
        default_commission_pct: defaultCommissionPct,
        address, tax_company: taxCompany, tax_code: taxCode, tax_email: taxEmail
      };
      if (portalPin) payload.portal_pin = portalPin;
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Có lỗi xảy ra');
      }
      this.closeModals();
      await this.loadCustomers();
      if (typeof this.loadReferrers === 'function') Promise.resolve(this.loadReferrers()).catch(() => {});
      if (this.state.orders?.length && this.loadOrders) {
        await this.loadOrders();
      }
      alert(isEdit ? '✅ Đã cập nhật thông tin khách hàng thành công!' : '✅ Đã thêm khách hàng mới thành công!');
    } catch (err) {
      alert('Lỗi lưu khách hàng: ' + err.message);
    }
  },

  openNewOrderForCustomer(customerId) {
    this.openNewOrderModal();
    const select = document.getElementById('form-order-customer');
    if (select) {
      select.value = customerId;
      this.onCustomerSelected(customerId);
    }
  },

  // ==========================================
  // AUTO-REORDER: NHẮC KHÁCH HÀNG ĐẶT IN LẠI
  // ==========================================
  reorderCandidatesCache: [],

  async loadReorderCandidates() {
    const listEl = document.getElementById('reorder-candidates-list');
    const badgeEl = document.getElementById('reorder-due-badge');
    const revEl = document.getElementById('reorder-potential-rev');
    if (!listEl) return;
    try {
      const inc = document.getElementById('reorder-include-reminded')?.checked ? '1' : '0';
      const res = await fetch(`/api/reorder/candidates?include_reminded=${inc}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tải danh sách nhắc in lại');

      const rows = data.candidates || [];
      this.reorderCandidatesCache = rows;
      if (badgeEl) {
        badgeEl.textContent = `${data.total_due || 0} khách (${data.overdue_count || 0} quá kỳ)`;
        badgeEl.style.background = (data.total_due || 0) > 0 ? 'rgba(244,63,94,0.18)' : 'rgba(34,197,94,0.16)';
        badgeEl.style.color = (data.total_due || 0) > 0 ? '#fb7185' : '#4ade80';
      }
      if (revEl) {
        revEl.innerHTML = (data.potential_revenue || 0) > 0
          ? `Doanh thu tiềm năng: <strong style="color:#4ade80;">${this.formatCurrency(data.potential_revenue)}</strong>`
          : '';
      }

      if (!rows.length) {
        listEl.innerHTML = '<div style="font-size:12px; color:var(--text-muted); padding:6px 0;">🎉 Hiện chưa có khách hàng nào đến chu kỳ cần nhắc in lại (hoặc đã được nhắc trong 14 ngày qua).</div>';
        return;
      }

      const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      listEl.innerHTML = rows.map((c, idx) => {
        const badge = c.urgency === 'OVERDUE'
          ? `<span class="badge" style="background:rgba(244,63,94,0.18); color:#fb7185; font-size:10.5px;">🔴 Quá ${Math.max(1, c.overdue_days)} ngày</span>`
          : `<span class="badge" style="background:rgba(245,158,11,0.18); color:#fbbf24; font-size:10.5px;">🟡 Sắp đến kỳ</span>`;
        const remTag = c.recently_reminded
          ? `<span class="badge" style="background:rgba(148,163,184,0.18); color:var(--text-muted); font-size:10.5px;">✓ Đã nhắc ${c.last_reminder_days_ago ?? 0} ngày trước</span>`
          : '';
        return `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; padding:9px 11px; background:var(--bg-card); border:1px solid var(--border-subtle); border-radius:8px;">
            <div style="flex:1; min-width:240px;">
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                <strong style="font-size:13px;">${esc(c.customer_name)}</strong>
                ${c.customer_phone ? `<span style="font-size:11.5px; color:var(--text-muted);">(${esc(c.customer_phone)})</span>` : ''}
                ${badge} ${remTag}
              </div>
              <div style="font-size:11.5px; color:var(--text-secondary); margin-top:3px;">
                Đơn gần nhất <strong>${esc(c.last_order_code)}</strong> cách đây <strong>${c.days_since_last} ngày</strong> (chu kỳ ~${c.expected_cycle_days} ngày • ${c.orders_count} đơn) — <strong>${this.formatCurrency(c.last_order_total)}</strong>
              </div>
              <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">📦 ${esc(c.item_summary)}</div>
            </div>
            <div style="display:flex; gap:5px; flex-wrap:wrap; align-items:center;">
              ${c.fb_conversation_id ? `<button type="button" class="btn btn-primary btn-sm" style="font-size:11px; padding:3px 8px;" onclick="App.sendReorderReminder(${idx}, 'FACEBOOK')">🔵 Nhắc Messenger</button>` : ''}
              ${c.zalo_conversation_id ? `<button type="button" class="btn btn-primary btn-sm" style="font-size:11px; padding:3px 8px; background:#0284c7;" onclick="App.sendReorderReminder(${idx}, 'ZALO')">💬 Nhắc Zalo</button>` : ''}
              <button type="button" class="btn btn-secondary btn-sm" style="font-size:11px; padding:3px 8px;" onclick="App.copyReorderMessage(${idx})" title="Copy tin nhắn nhắc in lại để dán gửi Zalo/FB">📋 Copy Lời Nhắc</button>
              <button type="button" class="btn btn-accent btn-sm" style="font-size:11px; padding:3px 8px;" onclick="App.quickReorderFromSuggestion(${idx})" title="Nhân bản nhanh đơn cũ thành đơn mới + VietQR">⚡ Tạo Đơn In Lại</button>
              <button type="button" class="btn btn-secondary btn-sm" style="font-size:11px; padding:3px 7px; color:var(--text-muted);" onclick="App.dismissReorderCandidate(${idx})" title="Tạm hoãn nhắc khách này 30 ngày">🔕</button>
            </div>
          </div>`;
      }).join('');
    } catch (err) {
      listEl.innerHTML = `<div style="font-size:12px; color:#fb7185;">❌ ${err.message}</div>`;
    }
  },

  async sendReorderReminder(idx, channel) {
    const c = this.reorderCandidatesCache[idx];
    if (!c) return;
    const msg = prompt(`Chỉnh sửa tin nhắn nhắc in lại gửi cho ${c.customer_name} qua ${channel}:`, c.suggested_message);
    if (!msg || !msg.trim()) return;
    try {
      const res = await fetch('/api/reorder/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer_id: c.customer_id, order_id: c.last_order_id, channel, message_text: msg.trim() })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gửi nhắc thất bại');
      alert(data.warning ? `⚠ Đã ghi nhận nhắc nhưng gửi ${channel} báo lỗi: ${data.warning}` : `✅ Đã gửi lời nhắc đặt in lại cho ${c.customer_name} qua ${channel}!`);
      this.loadReorderCandidates();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  async copyReorderMessage(idx) {
    const c = this.reorderCandidatesCache[idx];
    if (!c) return;
    try {
      await navigator.clipboard.writeText(c.suggested_message);
      await fetch('/api/reorder/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer_id: c.customer_id, order_id: c.last_order_id, channel: 'COPY', message_text: c.suggested_message })
      }).catch(() => {});
      alert(`📋 Đã copy lời nhắc đặt in lại cho ${c.customer_name}!\nBạn chỉ cần dán vào Zalo/Messenger gửi khách nhé.`);
      this.loadReorderCandidates();
    } catch (err) {
      prompt('Copy đoạn lời nhắc bên dưới:', c.suggested_message);
    }
  },

  async quickReorderFromSuggestion(idx) {
    const c = this.reorderCandidatesCache[idx];
    if (!c) return;
    if (!confirm(`Nhân bản đơn ${c.last_order_code} (${c.item_summary} — ${this.formatCurrency(c.last_order_total)}) thành đơn hàng mới cho ${c.customer_name}?`)) return;
    try {
      const res = await fetch('/api/reorder/quick-reorder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: c.last_order_id })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Tạo đơn in lại thất bại');
      alert(`🚀 Đã tạo đơn in lại ${data.order_code} (${this.formatCurrency(data.total_selling)}) thành công!\nNội dung CK VietQR: ${data.vietqr?.transfer_content || ''}`);
      this.loadReorderCandidates();
      if (this.loadOrders) this.loadOrders();
      if (this.loadDashboard) this.loadDashboard();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  async dismissReorderCandidate(idx) {
    const c = this.reorderCandidatesCache[idx];
    if (!c) return;
    if (!confirm(`Tạm ẩn nhắc in lại cho ${c.customer_name} trong 30 ngày?`)) return;
    try {
      const res = await fetch('/api/reorder/dismiss', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer_id: c.customer_id, order_id: c.last_order_id })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tạm hoãn');
      this.loadReorderCandidates();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  async sendTelegramReorderDigest() {
    try {
      const res = await fetch('/api/reorder/telegram-digest', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi gửi báo cáo Telegram');
      alert(data.sent
        ? `📲 Đã gửi báo cáo ${data.total_due} khách đến kỳ in lại (tiềm năng ${this.formatCurrency(data.potential_revenue)}) về Telegram!`
        : (data.message || 'Hiện chưa có khách nào đến kỳ đặt in lại.'));
    } catch (err) {
      alert('❌ ' + err.message);
    }
  }
});
