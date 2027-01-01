/**
 * TIA CHỚP ERP - PHÂN HỆ QUẢN TRỊ HỆ THỐNG
 * Người dùng & phân quyền • Thông tin mẫu in • Bảng giá vật tư
 */
window.Admin = {
  users: [],
  settings: {},
  bankAccounts: [],
  _bankCodeManual: false,
  vatPolicies: [],
  defaultVatPolicyId: null,
  prices: [],
  papers: [],
  currentPaperTypeFilter: 'ALL',
  paperSearchQuery: '',

  ROLE_INFO: {
    ADMIN: { label: '👑 Admin', cls: 'badge-producing', desc: 'Toàn quyền: Đơn hàng, Giá vốn, Lợi nhuận, Sổ quỹ, Quản trị hệ thống.' },
    SALES: { label: '💼 Sales', cls: 'badge-quote', desc: 'Tạo/sửa Báo giá & Đơn hàng, xem Khách hàng. ẨN HOÀN TOÀN giá vốn xưởng và lợi nhuận.' },
    ACCOUNTANT: { label: '📊 Kế toán', cls: 'badge-paid', desc: 'Dòng tiền, Thu chi, Công nợ, Xuất hoá đơn VAT.' },
    COORDINATOR: { label: '🏭 Điều phối', cls: 'badge-confirmed', desc: 'Xem quy cách in, giao việc xưởng (Nơi làm), cập nhật Giá làm & tiến độ sản xuất.' }
  },

  CATEGORY_LABEL: {
    BASE_SIZE: '📐 Khổ in',
    PRINT_RUN: '🖨️ Lượt in',
    PAPER: '📄 Giấy',
    FINISHING: '✂️ Gia công',
    DOCUMENT: '📚 Đóng cuốn tài liệu',
    SHIPPING: '🚚 Vận chuyển & Giao hàng',
    GENERAL: '⚙️ Chung & Phân bổ',
    DIGITAL: '🖨️ KTS Thông số',
    OFFSET: '🏭 Offset Thông số',
    LARGE_FORMAT: '🪧 Bạt/Quảng cáo'
  },

  init() {
    document.querySelectorAll('#admin-subtabs .filter-btn').forEach(btn => {
      btn.addEventListener('click', () => this.switchSub(btn.dataset.adminSub));
    });
    document.getElementById('user-role')?.addEventListener('change', e => this.showRoleDesc(e.target.value));
  },

  load() {
    this.loadUsers();
    this.loadPapers();
    this.loadPresets();
    this.loadSettings();
    this.loadBankAccounts();
    this.loadVatPolicies();
    this.loadPrices();
    this.runChecks(true);
    this.loadPriceHistory();
    this.loadDbInfo();
  },

  switchSub(sub) {
    document.querySelectorAll('#admin-subtabs .filter-btn').forEach(b => b.classList.toggle('active', b.dataset.adminSub === sub));
    document.querySelectorAll('.admin-sub').forEach(el => { el.style.display = el.id === `admin-sub-${sub}` ? '' : 'none'; });
    if (sub === 'backup') this.loadDbInfo();
    if (sub === 'presets') this.loadPresets();
    if (sub === 'papers') this.loadPapers();
    if (sub === 'bank-accounts' || sub === 'template') this.loadBankAccounts();
    if (sub === 'vat-policies') this.loadVatPolicies();
    if (sub === 'telegram') this.loadTelegramConfig();
    if (sub === 'ai') { this.loadAIConfig(); this.loadAutopilotConfig(); }
    if (sub === 'channels') {
      this.loadCSKHChannel();
      this.loadZaloStatus();
    }
    if (sub === 'tiers') this.loadTiersConfig();
    if (sub === 'commissions') this.loadCommissionConfig();
    if (sub === 'suppliers' && window.App?.loadSuppliers) App.loadSuppliers();
  },

  async api(url, method = 'GET', body) {
    const res = await fetch(`/api/admin${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Lỗi máy chủ');
    return data;
  },

  esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); },

  // ================= CẤU HÌNH % HOA HỒNG & ĐỐI TÁC =================
  async loadCommissionConfig() {
    const tbody = document.getElementById('admin-partners-tbody');
    const stEl = document.getElementById('admin-comm-status');
    if (stEl) stEl.textContent = '';
    try {
      const [cfgRes, listRes] = await Promise.all([
        fetch('/api/partner/admin/config'),
        fetch('/api/partner/admin/list')
      ]);
      const cfg = await cfgRes.json();
      const partners = await listRes.json();
      if (cfgRes.ok) {
        const pIn = document.getElementById('admin-comm-partner-default');
        const rIn = document.getElementById('admin-comm-referrer-default');
        if (pIn) pIn.value = cfg.default_partner_commission_pct ?? 8;
        if (rIn) rIn.value = cfg.default_referrer_commission_pct ?? 5;
      }
      if (tbody) {
        if (!Array.isArray(partners) || partners.length === 0) {
          tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--text-muted); padding:20px;">Chưa có đối tác nào đăng ký trên /partner.</td></tr>';
        } else {
          tbody.innerHTML = partners.map(p => `
            <tr>
              <td><strong style="color:var(--primary-light);">${this.esc(p.code || '')}</strong></td>
              <td>
                <div style="font-weight:700;">${this.esc(p.name)}</div>
                ${p.company_name ? `<div style="font-size:11.5px; color:var(--text-muted);">${this.esc(p.company_name)}</div>` : ''}
              </td>
              <td style="font-size:12px;">
                <div>📞 ${this.esc(p.phone || '')}</div>
                <div style="color:var(--text-muted);">🏦 ${this.esc(p.bank_info || 'Chưa cập nhật')}</div>
              </td>
              <td style="font-size:12px;">
                <div><strong>${Number(p.orders_count || 0)}</strong> đơn</div>
                <div style="color:#4ade80; font-weight:700;">${new Intl.NumberFormat('vi-VN').format(Math.round(Number(p.total_commission) || 0))} đ</div>
              </td>
              <td>
                <div style="display:flex; align-items:center; gap:4px;">
                  <input type="number" id="partner-pct-${this.esc(p.id)}" class="form-control form-control-sm" min="0" max="50" step="0.5" value="${Number(p.commission_pct ?? 8)}" style="width:74px;">
                  <span style="font-size:12px; color:var(--text-muted);">%</span>
                </div>
              </td>
              <td>
                <select id="partner-st-${this.esc(p.id)}" class="form-control form-control-sm">
                  <option value="ACTIVE" ${p.status === 'ACTIVE' ? 'selected' : ''}>🟢 Hoạt động</option>
                  <option value="DISABLED" ${p.status === 'DISABLED' ? 'selected' : ''}>🔴 Tạm khóa</option>
                </select>
              </td>
              <td>
                <button class="btn btn-primary btn-sm" onclick="Admin.savePartnerCommission('${this.esc(p.id)}')">💾 Lưu</button>
              </td>
            </tr>
          `).join('');
        }
      }
    } catch (err) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:#f87171;">Lỗi tải dữ liệu: ${this.esc(err.message)}</td></tr>`;
    }
  },

  async saveCommissionConfig(applyToAll) {
    const partnerPct = Number(document.getElementById('admin-comm-partner-default')?.value ?? 8);
    const referrerPct = Number(document.getElementById('admin-comm-referrer-default')?.value ?? 5);
    if (applyToAll && !confirm(`Áp dụng mức hoa hồng ${partnerPct}% cho TẤT CẢ Đối tác đang hoạt động?`)) return;
    const stEl = document.getElementById('admin-comm-status');
    try {
      const res = await fetch('/api/partner/admin/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          default_partner_commission_pct: partnerPct,
          default_referrer_commission_pct: referrerPct,
          apply_to_all_partners: !!applyToAll
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu cấu hình');
      const msg = applyToAll
        ? `✅ Đã lưu & cập nhật ${data.default_partner_commission_pct}% cho ${data.updated_partners} đối tác!`
        : `✅ Đã lưu % HH mặc định (Đối tác: ${data.default_partner_commission_pct}% • Người giới thiệu: ${data.default_referrer_commission_pct}%)`;
      if (stEl) { stEl.style.color = '#4ade80'; stEl.textContent = msg; }
      if (window.App?.toast) App.toast(msg, 'success');
      if (applyToAll) this.loadCommissionConfig();
    } catch (err) {
      if (stEl) { stEl.style.color = '#f87171'; stEl.textContent = '❌ ' + err.message; }
    }
  },

  async savePartnerCommission(partnerId) {
    const pct = Number(document.getElementById(`partner-pct-${partnerId}`)?.value ?? 8);
    const status = document.getElementById(`partner-st-${partnerId}`)?.value || 'ACTIVE';
    try {
      const res = await fetch(`/api/partner/admin/${encodeURIComponent(partnerId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ commission_pct: pct, status })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi cập nhật đối tác');
      if (window.App?.toast) App.toast(`✅ Đã cập nhật % HH = ${pct}% (${status === 'ACTIVE' ? 'Hoạt động' : 'Tạm khóa'})`, 'success');
      else alert(`Đã cập nhật % HH = ${pct}%!`);
    } catch (err) {
      if (window.App?.toast) App.toast('❌ ' + err.message, 'error');
      else alert('❌ ' + err.message);
    }
  },

  // ================= USERS =================
  async loadUsers() {
    this.users = await this.api('/users');
    const tbody = document.getElementById('admin-users-tbody');
    tbody.innerHTML = this.users.map(u => {
      const r = this.ROLE_INFO[u.role] || { label: u.role, cls: 'badge-draft' };
      return `
        <tr>
          <td><strong>${this.esc(u.username)}</strong></td>
          <td>${this.esc(u.full_name)}</td>
          <td style="font-size:12px;">${this.esc(u.phone)}<div style="color:var(--text-dim);">${this.esc(u.email)}</div></td>
          <td><span class="badge ${r.cls}">${r.label}</span></td>
          <td>${u.is_active ? '<span class="badge badge-paid">Hoạt động</span>' : '<span class="badge badge-unpaid">Đã khoá</span>'}</td>
          <td style="font-size:12px; color:var(--text-dim);">${new Date(u.created_at).toLocaleDateString('vi-VN')}</td>
          <td>
            <div style="display:flex; gap:6px;">
              <button class="btn btn-secondary btn-sm" onclick="Admin.openUserModal('${u.id}')">✏️ Sửa</button>
              <button class="btn btn-secondary btn-sm" onclick="Admin.toggleUser('${u.id}')">${u.is_active ? '🔒 Khoá' : '🔓 Mở'}</button>
              <button class="btn btn-secondary btn-sm" style="color:var(--accent-rose);" onclick="Admin.deleteUser('${u.id}')">🗑️</button>
            </div>
          </td>
        </tr>`;
    }).join('');
  },

  showRoleDesc(role) {
    const el = document.getElementById('user-role-desc');
    if (el) el.innerHTML = `<strong>Quyền hạn:</strong> ${this.ROLE_INFO[role]?.desc || ''}`;
  },

  openUserModal(id) {
    const u = this.users.find(x => x.id === id);
    document.getElementById('modal-user-title').textContent = u ? '✏️ Sửa Người Dùng' : '+ Thêm Người Dùng';
    document.getElementById('user-id').value = u?.id || '';
    const un = document.getElementById('user-username');
    un.value = u?.username || ''; un.disabled = !!u;
    document.getElementById('user-fullname').value = u?.full_name || '';
    document.getElementById('user-email').value = u?.email || '';
    document.getElementById('user-phone').value = u?.phone || '';
    document.getElementById('user-role').value = u?.role || 'SALES';
    document.getElementById('user-active').value = u ? String(u.is_active) : '1';
    document.getElementById('user-password').value = '';
    document.getElementById('user-password-label').textContent = u ? 'Đổi mật khẩu (để trống nếu giữ nguyên)' : 'Mật khẩu *';
    this.showRoleDesc(u?.role || 'SALES');
    document.getElementById('modal-user').classList.add('active');
  },

  async saveUser() {
    const id = document.getElementById('user-id').value;
    const payload = {
      username: document.getElementById('user-username').value.trim(),
      full_name: document.getElementById('user-fullname').value.trim(),
      email: document.getElementById('user-email').value.trim(),
      phone: document.getElementById('user-phone').value.trim(),
      role: document.getElementById('user-role').value,
      is_active: document.getElementById('user-active').value === '1',
      password: document.getElementById('user-password').value
    };
    if (!payload.full_name || (!id && !payload.username)) return alert('Vui lòng nhập tên đăng nhập và họ tên!');
    if ((!id || payload.password) && payload.password.length < 6) return alert('Mật khẩu tối thiểu 6 ký tự!');
    try {
      if (id) await this.api(`/users/${id}`, 'PUT', payload);
      else await this.api('/users', 'POST', payload);
      App.closeModals();
      this.loadUsers();
    } catch (e) { alert(e.message); }
  },

  async toggleUser(id) {
    const u = this.users.find(x => x.id === id);
    try { await this.api(`/users/${id}`, 'PUT', { is_active: !u.is_active }); this.loadUsers(); }
    catch (e) { alert(e.message); }
  },

  async deleteUser(id) {
    const u = this.users.find(x => x.id === id);
    if (!confirm(`Xoá người dùng "${u.full_name}"?`)) return;
    try { await this.api(`/users/${id}`, 'DELETE'); this.loadUsers(); }
    catch (e) { alert(e.message); }
  },

  // ================= SETTINGS / MẪU IN =================
  resolveVietQrBankCode(bankName) {
    const raw = String(bankName || '').trim();
    if (!raw) return 'VCB';
    const upper = raw.toUpperCase();
    const known = new Set([
      'VCB', 'TCB', 'MB', 'ACB', 'BIDV', 'ICB', 'VPB', 'TPB', 'STB', 'VBA',
      'HDB', 'VIB', 'SHB', 'OCB', 'EIB', 'MSB', 'SEAB', 'NAB', 'LPB',
      'CAKE', 'TIMO', 'VAB', 'PVCB', 'BAB', 'KLB', 'SHBVN', 'WVN'
    ]);
    if (known.has(upper)) return upper;
    const normalized = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
    const map = [
      [/shbvn|shinhan/i, 'SHBVN'],
      [/wooribank|\bwvn\b|woori/i, 'WVN'],
      [/pvcombank|\bpvcb\b|pvcom/i, 'PVCB'],
      [/vietabank|\bvab\b|viet\s*a\b/i, 'VAB'],
      [/bacabank|\bbab\b|bac\s*a\b/i, 'BAB'],
      [/kienlongbank|\bklb\b|kien\s*long/i, 'KLB'],
      [/\bcake\b/i, 'CAKE'],
      [/\btimo\b/i, 'TIMO'],
      [/vietcombank|\bvcb\b/i, 'VCB'],
      [/techcombank|\btcb\b/i, 'TCB'],
      [/mbbank|\bmb\b|quan\s*doi/i, 'MB'],
      [/\bacb\b|a\s*chau/i, 'ACB'],
      [/\bbidv\b|dau\s*tu\s*va\s*phat\s*trien/i, 'BIDV'],
      [/vietinbank|\bicb\b|cong\s*thuong/i, 'ICB'],
      [/vpbank|\bvpb\b|viet\s*nam\s*thinh\s*vuong/i, 'VPB'],
      [/tpbank|\btpb\b|tien\s*phong/i, 'TPB'],
      [/sacombank|\bstb\b|sai\s*gon\s*thuong\s*tin/i, 'STB'],
      [/agribank|\bvba\b|nong\s*nghiep/i, 'VBA'],
      [/hdbank|\bhdb\b/i, 'HDB'],
      [/\bvib\b|quoc\s*te/i, 'VIB'],
      [/\bshb\b|sai\s*gon\s*ha\s*noi/i, 'SHB'],
      [/\bocb\b|phuong\s*dong/i, 'OCB'],
      [/eximbank|\beib\b|xuat\s*nhap\s*khau/i, 'EIB'],
      [/\bmsb\b|hang\s*hai/i, 'MSB'],
      [/seabank|\bseab\b|dong\s*nam\s*a/i, 'SEAB'],
      [/nam\s*a|\bnab\b/i, 'NAB'],
      [/lienviet|lpbank|\blpb\b|loc\s*phat/i, 'LPB']
    ];
    for (const [re, code] of map) {
      if (re.test(normalized)) return code;
    }
    return 'VCB';
  },

  getDefaultBankAccount() {
    const activeDefault = (this.bankAccounts || []).find(a => a.is_active && a.is_default)
      || (this.bankAccounts || []).find(a => a.is_active);
    if (activeDefault) return activeDefault;
    if (this.settings?.default_bank_account && this.settings.default_bank_account.account_no) {
      return this.settings.default_bank_account;
    }
    const bankName = this.settings?.bank_name || 'Vietcombank';
    return {
      id: null,
      bank_name: bankName,
      bank_code: this.resolveVietQrBankCode(bankName),
      account_no: String(this.settings?.bank_account || '').replace(/\s+/g, ''),
      account_holder: this.settings?.bank_holder || this.settings?.company_name || '',
      branch: '',
      label: ''
    };
  },

  async loadBankAccounts() {
    const tbody = document.getElementById('admin-bank-accounts-tbody');
    try {
      const data = await this.api('/bank-accounts');
      this.bankAccounts = Array.isArray(data?.accounts) ? data.accounts : [];
      this.renderBankAccountsTable();
      this.renderDefaultBankSummaryBox();
      this.renderTemplatePreview();
    } catch (err) {
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:18px; color:var(--accent-rose);">Lỗi tải tài khoản ngân hàng: ${this.esc(err.message)}</td></tr>`;
      }
      this.renderDefaultBankSummaryBox();
    }
  },

  renderBankAccountsTable() {
    const tbody = document.getElementById('admin-bank-accounts-tbody');
    if (!tbody) return;
    if (!this.bankAccounts || this.bankAccounts.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:20px; color:var(--text-muted);">Chưa có tài khoản ngân hàng nào. Bấm <strong>+ Thêm Tài Khoản Ngân Hàng</strong> để tạo.</td></tr>';
      return;
    }
    tbody.innerHTML = this.bankAccounts.map(a => {
      const isDef = !!a.is_default;
      const isAct = !!a.is_active;
      const statusHtml = isDef
        ? '<span class="badge badge-paid">⭐ Mặc định</span>'
        : (isAct
          ? '<span class="badge badge-confirmed">✅ Đang dùng</span>'
          : '<span class="badge badge-unpaid">⏸️ Ngừng dùng</span>');
      const count = Number(a.assigned_customers_count || 0);
      return `
        <tr style="${!isAct ? 'opacity:0.65;' : ''}">
          <td>
            <div style="font-weight:700;">${this.esc(a.bank_name)}</div>
            <span class="badge badge-draft" style="font-size:10.5px; margin-top:2px;">VietQR: ${this.esc(a.bank_code)}</span>
          </td>
          <td>
            <div style="font-weight:700; color:var(--primary-light); font-family:monospace; font-size:13px;">${this.esc(a.account_no)}</div>
            <div style="font-size:12px;">${this.esc(a.account_holder)}</div>
          </td>
          <td>
            <div style="font-weight:600; font-size:12.5px;">${this.esc(a.label || '—')}</div>
            ${a.branch ? `<div style="font-size:11.5px; color:var(--text-muted);">CN: ${this.esc(a.branch)}</div>` : ''}
            ${a.note ? `<div style="font-size:11px; color:var(--text-dim);">${this.esc(a.note)}</div>` : ''}
          </td>
          <td style="text-align:center;">
            <span class="badge ${count > 0 ? 'badge-quote' : 'badge-draft'}">${count} KH</span>
          </td>
          <td style="text-align:center;">${statusHtml}</td>
          <td class="cell-nowrap">
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              ${isAct && !isDef ? `<button type="button" class="btn btn-primary btn-sm" onclick="Admin.setDefaultBankAccount('${this.esc(a.id)}')">⭐ Đặt mặc định</button>` : ''}
              <button type="button" class="btn btn-secondary btn-sm" onclick="Admin.openBankAccountModal('${this.esc(a.id)}')">✏️ Sửa</button>
              ${!isDef ? `<button type="button" class="btn btn-secondary btn-sm" onclick="Admin.toggleBankAccountActive('${this.esc(a.id)}')">${isAct ? '⏸️ Tạm ngưng' : '▶️ Kích hoạt'}</button>` : ''}
              ${!isDef ? `<button type="button" class="btn btn-secondary btn-sm" style="color:var(--accent-rose);" onclick="Admin.deleteBankAccount('${this.esc(a.id)}')">🗑️ Xóa</button>` : ''}
            </div>
          </td>
        </tr>`;
    }).join('');
  },

  renderDefaultBankSummaryBox() {
    const box = document.getElementById('admin-template-default-bank-box');
    if (!box) return;
    const b = this.getDefaultBankAccount();
    if (!b || !b.account_no) {
      box.innerHTML = '<span style="color:var(--text-muted);">Chưa cấu hình tài khoản ngân hàng mặc định.</span>';
      return;
    }
    box.innerHTML = `
      <div><strong>⭐ Tài khoản mặc định công ty:</strong> <span style="color:var(--primary-light); font-weight:700;">${this.esc(b.bank_name)} (${this.esc(b.bank_code || this.resolveVietQrBankCode(b.bank_name))})</span></div>
      <div><strong>Số tài khoản:</strong> <code style="font-size:13px;">${this.esc(b.account_no)}</code> • <strong>Chủ TK:</strong> ${this.esc(b.account_holder)}</div>
      ${b.label || b.branch ? `<div style="font-size:11.5px; color:var(--text-muted);">${[b.label, b.branch ? `CN: ${b.branch}` : ''].filter(Boolean).map(x => this.esc(x)).join(' • ')}</div>` : ''}
    `;
  },

  openBankAccountModal(id = null) {
    const acc = id ? (this.bankAccounts || []).find(a => a.id === id) : null;
    this._bankCodeManual = !!acc;
    document.getElementById('modal-bank-account-title').textContent = acc
      ? `✏️ Sửa Tài Khoản Ngân Hàng [${acc.bank_code || acc.bank_name}]`
      : '+ Thêm Tài Khoản Ngân Hàng';
    document.getElementById('cba-id').value = acc?.id || '';
    document.getElementById('cba-bank-name').value = acc?.bank_name || '';
    document.getElementById('cba-bank-code').value = acc?.bank_code || '';
    document.getElementById('cba-account-no').value = acc?.account_no || '';
    document.getElementById('cba-account-holder').value = acc?.account_holder || this.settings?.company_name || '';
    document.getElementById('cba-branch').value = acc?.branch || '';
    document.getElementById('cba-label').value = acc?.label || '';
    document.getElementById('cba-note').value = acc?.note || '';

    const defChk = document.getElementById('cba-is-default');
    const actChk = document.getElementById('cba-is-active');
    if (defChk) {
      defChk.checked = acc ? !!acc.is_default : ((this.bankAccounts || []).length === 0);
      defChk.disabled = !!(acc && acc.is_default);
    }
    if (actChk) {
      actChk.checked = acc ? !!acc.is_active : true;
      actChk.disabled = !!(acc && acc.is_default);
    }

    document.getElementById('modal-bank-account').classList.add('active');
  },

  onBankNameInput() {
    if (this._bankCodeManual) return;
    const bankName = document.getElementById('cba-bank-name')?.value || '';
    const codeEl = document.getElementById('cba-bank-code');
    if (codeEl) codeEl.value = bankName.trim() ? this.resolveVietQrBankCode(bankName) : '';
  },

  onBankCodeInput() {
    const codeEl = document.getElementById('cba-bank-code');
    if (!codeEl) return;
    this._bankCodeManual = codeEl.value.trim().length > 0;
  },

  async refreshAfterBankAccountMutation() {
    const tasks = [this.loadBankAccounts(), this.loadSettings()];
    if (window.App?.loadSettings) tasks.push(window.App.loadSettings());
    if (window.App?.loadCustomers) tasks.push(window.App.loadCustomers());
    await Promise.all(tasks);
    if (window.App?.state?.orders?.length && window.App?.loadOrders) {
      await window.App.loadOrders();
    }
  },

  async saveBankAccount() {
    const id = (document.getElementById('cba-id')?.value || '').trim();
    const payload = {
      bank_name: (document.getElementById('cba-bank-name')?.value || '').trim(),
      bank_code: (document.getElementById('cba-bank-code')?.value || '').trim().toUpperCase(),
      account_no: (document.getElementById('cba-account-no')?.value || '').replace(/\s+/g, ''),
      account_holder: (document.getElementById('cba-account-holder')?.value || '').trim(),
      branch: (document.getElementById('cba-branch')?.value || '').trim(),
      label: (document.getElementById('cba-label')?.value || '').trim(),
      note: (document.getElementById('cba-note')?.value || '').trim(),
      is_default: !!document.getElementById('cba-is-default')?.checked,
      is_active: !!document.getElementById('cba-is-active')?.checked
    };
    if (!payload.bank_name || !payload.account_no || !payload.account_holder) {
      return alert('Vui lòng nhập đầy đủ Tên ngân hàng, Số tài khoản và Chủ tài khoản!');
    }
    try {
      if (id) await this.api(`/bank-accounts/${encodeURIComponent(id)}`, 'PUT', payload);
      else await this.api('/bank-accounts', 'POST', payload);
      if (window.App?.closeModals) App.closeModals();
      await this.refreshAfterBankAccountMutation();
      alert(id ? '✅ Đã cập nhật tài khoản ngân hàng!' : '✅ Đã thêm tài khoản ngân hàng mới!');
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async setDefaultBankAccount(id) {
    const acc = (this.bankAccounts || []).find(a => a.id === id);
    if (!confirm(`Đặt tài khoản ${acc ? `${acc.bank_name} - ${acc.account_no}` : ''} làm tài khoản mặc định của công ty?`)) return;
    try {
      await this.api(`/bank-accounts/${encodeURIComponent(id)}/set-default`, 'POST', {});
      await this.refreshAfterBankAccountMutation();
      alert('✅ Đã đổi tài khoản mặc định của công ty!');
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async toggleBankAccountActive(id) {
    const acc = (this.bankAccounts || []).find(a => a.id === id);
    if (!acc) return;
    const nextActive = !acc.is_active;
    if (!nextActive && Number(acc.assigned_customers_count || 0) > 0) {
      if (!confirm(`Tài khoản này đang được ${acc.assigned_customers_count} khách hàng chọn.\nNếu tạm ngưng, các khách hàng đó sẽ tự động chuyển sang dùng tài khoản mặc định cho đến khi kích hoạt lại.\n\nTiếp tục tạm ngưng?`)) return;
    }
    try {
      await this.api(`/bank-accounts/${encodeURIComponent(id)}`, 'PUT', { is_active: nextActive });
      await this.refreshAfterBankAccountMutation();
      alert(nextActive ? '✅ Đã kích hoạt lại tài khoản ngân hàng!' : '⏸️ Đã tạm ngưng tài khoản ngân hàng!');
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async deleteBankAccount(id) {
    const acc = (this.bankAccounts || []).find(a => a.id === id);
    if (!acc) return;
    const warn = Number(acc.assigned_customers_count || 0) > 0
      ? `\n\nLưu ý: ${acc.assigned_customers_count} khách hàng đang chọn tài khoản này sẽ tự động chuyển về dùng tài khoản mặc định của công ty.`
      : '';
    if (!confirm(`Xóa tài khoản ${acc.bank_name} (${acc.account_no})?${warn}`)) return;
    try {
      await this.api(`/bank-accounts/${encodeURIComponent(id)}`, 'DELETE');
      await this.refreshAfterBankAccountMutation();
      alert('✅ Đã xóa tài khoản ngân hàng!');
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  // ================= CHÍNH SÁCH % VAT THEO NGÀY GIỜ =================
  formatVatDateDisplay(isoStr) {
    if (!isoStr) return 'Không giới hạn';
    if (window.App && typeof App.parseVatEffectiveMs === 'function') {
      const ms = App.parseVatEffectiveMs(isoStr);
      if (Number.isFinite(ms)) {
        const d = new Date(ms + 7 * 3600 * 1000);
        const pad = n => String(n).padStart(2, '0');
        return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
      }
    }
    return String(isoStr);
  },

  async loadVatPolicies() {
    const listEl = document.getElementById('admin-vat-policies-list');
    try {
      const data = await this.api('/vat-policies');
      this.vatPolicies = Array.isArray(data?.policies) ? data.policies : [];
      this.defaultVatPolicyId = data?.default_policy_id || this.vatPolicies.find(p => p.is_default)?.id || null;
      this.renderVatPolicies();
      this.populateVatPreviewSelectors();
    } catch (err) {
      if (listEl) {
        listEl.innerHTML = `<div style="padding:16px; color:var(--accent-rose);">Lỗi tải chính sách VAT: ${this.esc(err.message)}</div>`;
      }
    }
  },

  populateVatPreviewSelectors() {
    const polSel = document.getElementById('vat-preview-policy-id');
    if (polSel) {
      const cur = polSel.value;
      polSel.innerHTML = '<option value="">-- Theo KH / Mặc định hệ thống --</option>' +
        (this.vatPolicies || []).filter(p => p.is_active).map(p =>
          `<option value="${this.esc(p.id)}">${p.is_default ? '⭐ ' : ''}${this.esc(p.name)} (${this.esc(p.code)})</option>`
        ).join('');
      if (cur && [...polSel.options].some(o => o.value === cur)) polSel.value = cur;
    }

    const custSel = document.getElementById('vat-preview-customer-id');
    if (custSel) {
      const cur = custSel.value;
      const customers = (window.App?.state?.customers || []);
      custSel.innerHTML = '<option value="">-- Không chọn khách hàng --</option>' +
        customers.map(c =>
          `<option value="${this.esc(c.id)}">${this.esc(c.name)}${c.code ? ` (${this.esc(c.code)})` : ''}</option>`
        ).join('');
      if (cur && [...custSel.options].some(o => o.value === cur)) custSel.value = cur;
    }

    const dtEl = document.getElementById('vat-preview-effective-at');
    if (dtEl && !dtEl.value && window.App?.formatVietnamDatetimeLocal) {
      dtEl.value = App.formatVietnamDatetimeLocal(Date.now());
    }
  },

  async runVatPolicyPreview() {
    const resEl = document.getElementById('vat-preview-result');
    if (!resEl) return;
    const policyId = document.getElementById('vat-preview-policy-id')?.value || '';
    const customerId = document.getElementById('vat-preview-customer-id')?.value || '';
    const rawDt = document.getElementById('vat-preview-effective-at')?.value || '';
    const effectiveAt = (window.App?.toVietnamIsoFromInput && rawDt) ? App.toVietnamIsoFromInput(rawDt) : rawDt;

    const params = new URLSearchParams();
    if (policyId) params.set('policy_id', policyId);
    if (customerId) params.set('customer_id', customerId);
    if (effectiveAt) params.set('effective_at', effectiveAt);

    resEl.innerHTML = '<span style="color:var(--primary-light);">⏳ Đang tra cứu thuế suất áp dụng...</span>';
    try {
      const res = await fetch(`/api/vat-policies/resolve?${params.toString()}`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Không thể kiểm tra');
      const sourceLabels = {
        EXPLICIT: 'Chính sách chỉ định',
        CUSTOMER: 'Chính sách riêng Khách hàng',
        DEFAULT: 'Chính sách mặc định hệ thống',
        SYSTEM_FALLBACK: 'Fallback hệ thống'
      };
      const ruleInfo = d.matched_rule
        ? `Quy tắc: <strong>${this.esc(d.matched_rule.name || d.matched_rule.id)}</strong> (${this.formatVatDateDisplay(d.matched_rule.effective_from)} → ${this.formatVatDateDisplay(d.matched_rule.effective_to)}, Ưu tiên: ${d.matched_rule.priority})`
        : 'Không có quy tắc lịch khớp thời điểm này → dùng Thuế suất dự phòng (Fallback)';
      resEl.innerHTML = `
        <div style="padding:8px 10px; border-radius:8px; background:rgba(34,197,94,0.1); border:1px solid rgba(34,197,94,0.35); color:#e2e8f0;">
          ✅ Thuế suất áp dụng: <strong style="color:#4ade80; font-size:15px;">${d.vat_rate}%</strong>
          • Chính sách: <strong>${this.esc(d.policy_name || '—')}</strong> ${d.policy_code ? `(<code>${this.esc(d.policy_code)}</code>)` : ''}
          • Nguồn: <span class="badge badge-confirmed" style="font-size:10.5px;">${this.esc(sourceLabels[d.policy_source] || d.policy_source)}</span>
          <div style="font-size:11.5px; color:var(--text-muted); margin-top:3px;">${ruleInfo} • Mốc tính: ${this.formatVatDateDisplay(d.effective_at)}</div>
        </div>`;
    } catch (err) {
      resEl.innerHTML = `<span style="color:var(--accent-rose);">❌ ${this.esc(err.message)}</span>`;
    }
  },

  renderVatPolicies() {
    const listEl = document.getElementById('admin-vat-policies-list');
    if (!listEl) return;
    const policies = this.vatPolicies || [];
    if (!policies.length) {
      listEl.innerHTML = '<div style="text-align:center; padding:24px; color:var(--text-muted);">Chưa có chính sách VAT nào.</div>';
      return;
    }

    listEl.innerHTML = policies.map(p => {
      const isDef = !!p.is_default;
      const isAct = !!p.is_active;
      const curRate = p.current_resolved?.vat_rate ?? p.fallback_rate;
      const rules = Array.isArray(p.rules) ? p.rules : [];
      const custCount = Number(p.assigned_customers_count || 0);

      const statusBadge = isDef
        ? '<span class="badge badge-paid">⭐ Mặc định hệ thống</span>'
        : (isAct
          ? '<span class="badge badge-confirmed">✅ Đang áp dụng</span>'
          : '<span class="badge badge-unpaid">⏸️ Ngừng áp dụng</span>');

      const rulesRows = rules.length
        ? rules.map(r => {
            const isActiveWin = p.current_resolved?.matched_rule?.id === r.id;
            return `
              <tr style="${!r.is_active ? 'opacity:0.6;' : (isActiveWin ? 'background:rgba(34,197,94,0.08);' : '')}">
                <td>
                  <strong>${this.esc(r.name || 'Quy tắc theo lịch')}</strong>
                  ${isActiveWin ? '<span class="badge badge-paid" style="font-size:10px; margin-left:4px;">Đang khớp</span>' : ''}
                  ${r.note ? `<div style="font-size:11px; color:var(--text-dim);">${this.esc(r.note)}</div>` : ''}
                </td>
                <td style="text-align:center; font-weight:800; color:var(--primary-light);">${r.vat_rate}%</td>
                <td style="font-size:12px;">${this.formatVatDateDisplay(r.effective_from)}</td>
                <td style="font-size:12px;">${this.formatVatDateDisplay(r.effective_to)}</td>
                <td style="text-align:center;">${Number(r.priority) || 0}</td>
                <td style="text-align:center;">${r.is_active ? '<span class="badge badge-confirmed" style="font-size:10.5px;">Bật</span>' : '<span class="badge badge-unpaid" style="font-size:10.5px;">Tắt</span>'}</td>
                <td class="cell-nowrap">
                  <div style="display:flex; gap:5px;">
                    <button type="button" class="btn btn-secondary btn-sm" onclick="Admin.openVatRuleModal('${this.esc(p.id)}', '${this.esc(r.id)}')">✏️ Sửa</button>
                    <button type="button" class="btn btn-secondary btn-sm" onclick="Admin.toggleVatRuleActive('${this.esc(p.id)}', '${this.esc(r.id)}')">${r.is_active ? '⏸️' : '▶️'}</button>
                    <button type="button" class="btn btn-secondary btn-sm" style="color:var(--accent-rose);" onclick="Admin.deleteVatPolicyRule('${this.esc(p.id)}', '${this.esc(r.id)}')">🗑️</button>
                  </div>
                </td>
              </tr>`;
          }).join('')
        : '<tr><td colspan="7" style="text-align:center; color:var(--text-muted); padding:12px; font-size:12px;">Chưa có quy tắc theo ngày giờ — luôn áp dụng Fallback ' + p.fallback_rate + '%.</td></tr>';

      return `
        <div style="background:var(--bg-surface); border:1px solid ${isDef ? 'rgba(56,189,248,0.45)' : 'var(--border-subtle)'}; border-radius:10px; padding:14px; ${!isAct ? 'opacity:0.72;' : ''}">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:10px; margin-bottom:10px;">
            <div>
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <strong style="font-size:15px;">${this.esc(p.name)}</strong>
                <code style="font-size:11.5px; color:var(--primary-light);">${this.esc(p.code)}</code>
                ${statusBadge}
                <span class="badge badge-quote">Hiện tại: <strong>${curRate}%</strong></span>
                <span class="badge badge-draft">Fallback: ${p.fallback_rate}%</span>
                <span class="badge ${custCount > 0 ? 'badge-confirmed' : 'badge-draft'}">${custCount} KH</span>
              </div>
              ${p.description ? `<div style="font-size:12px; color:var(--text-muted); margin-top:4px;">${this.esc(p.description)}</div>` : ''}
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              ${isAct && !isDef ? `<button type="button" class="btn btn-primary btn-sm" onclick="Admin.setDefaultVatPolicy('${this.esc(p.id)}')">⭐ Đặt mặc định</button>` : ''}
              <button type="button" class="btn btn-accent btn-sm" onclick="Admin.openVatRuleModal('${this.esc(p.id)}')">+ Thêm Quy Tắc Ngày Giờ</button>
              <button type="button" class="btn btn-secondary btn-sm" onclick="Admin.openVatPolicyModal('${this.esc(p.id)}')">✏️ Sửa</button>
              ${!isDef ? `<button type="button" class="btn btn-secondary btn-sm" onclick="Admin.toggleVatPolicyActive('${this.esc(p.id)}')">${isAct ? '⏸️ Tạm ngưng' : '▶️ Kích hoạt'}</button>` : ''}
              ${!isDef ? `<button type="button" class="btn btn-secondary btn-sm" style="color:var(--accent-rose);" onclick="Admin.deleteVatPolicy('${this.esc(p.id)}')">🗑️ Xóa</button>` : ''}
            </div>
          </div>

          <div class="table-responsive">
            <table class="data-table" style="margin-bottom:0; font-size:12.5px;">
              <thead>
                <tr>
                  <th>Tên Quy Tắc</th>
                  <th style="text-align:center;">% VAT</th>
                  <th>Từ (≥)</th>
                  <th>Đến Trước (&lt;)</th>
                  <th style="text-align:center;">Ưu Tiên</th>
                  <th style="text-align:center;">TT</th>
                  <th>Thao Tác</th>
                </tr>
              </thead>
              <tbody>${rulesRows}</tbody>
            </table>
          </div>
        </div>`;
    }).join('');
  },

  openVatPolicyModal(id = null) {
    const p = id ? (this.vatPolicies || []).find(x => x.id === id) : null;
    document.getElementById('modal-vat-policy-title').textContent = p
      ? `✏️ Sửa Chính Sách VAT [${p.code}]`
      : '+ Thêm Chính Sách VAT';
    document.getElementById('vp-id').value = p?.id || '';
    document.getElementById('vp-code').value = p?.code || '';
    document.getElementById('vp-name').value = p?.name || '';
    document.getElementById('vp-desc').value = p?.description || '';
    document.getElementById('vp-fallback-rate').value = p ? p.fallback_rate : 8;
    document.getElementById('vp-sort-order').value = p ? (p.sort_order || 0) : 0;

    const defChk = document.getElementById('vp-is-default');
    const actChk = document.getElementById('vp-is-active');
    if (defChk) {
      defChk.checked = p ? !!p.is_default : ((this.vatPolicies || []).length === 0);
      defChk.disabled = !!(p && p.is_default);
    }
    if (actChk) {
      actChk.checked = p ? !!p.is_active : true;
      actChk.disabled = !!(p && p.is_default);
    }
    document.getElementById('modal-vat-policy').classList.add('active');
  },

  async refreshAfterVatPolicyMutation() {
    const tasks = [this.loadVatPolicies(), this.loadSettings()];
    if (window.App?.loadVatPolicyOptions) tasks.push(window.App.loadVatPolicyOptions());
    if (window.App?.loadSettings) tasks.push(window.App.loadSettings());
    if (window.App?.loadCustomers) tasks.push(window.App.loadCustomers());
    await Promise.all(tasks);
    if (window.App?.triggerPricingCalculation) {
      await window.App.triggerPricingCalculation();
    }
    if (window.App?.refreshCskhVatLabel) {
      window.App.refreshCskhVatLabel();
    }
  },

  async saveVatPolicy() {
    const id = (document.getElementById('vp-id')?.value || '').trim();
    const payload = {
      code: (document.getElementById('vp-code')?.value || '').trim().toUpperCase(),
      name: (document.getElementById('vp-name')?.value || '').trim(),
      description: (document.getElementById('vp-desc')?.value || '').trim(),
      fallback_rate: Number(document.getElementById('vp-fallback-rate')?.value),
      sort_order: parseInt(document.getElementById('vp-sort-order')?.value, 10) || 0,
      is_default: !!document.getElementById('vp-is-default')?.checked,
      is_active: !!document.getElementById('vp-is-active')?.checked
    };
    if (!payload.code || !payload.name || Number.isNaN(payload.fallback_rate)) {
      return alert('Vui lòng nhập đầy đủ Mã, Tên và Thuế suất dự phòng (%)!');
    }
    try {
      if (id) await this.api(`/vat-policies/${encodeURIComponent(id)}`, 'PUT', payload);
      else await this.api('/vat-policies', 'POST', payload);
      if (window.App?.closeModals) App.closeModals();
      await this.refreshAfterVatPolicyMutation();
      alert(id ? '✅ Đã cập nhật chính sách VAT!' : '✅ Đã tạo chính sách VAT mới!');
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async setDefaultVatPolicy(id) {
    const p = (this.vatPolicies || []).find(x => x.id === id);
    if (!confirm(`Đặt chính sách "${p ? p.name : id}" làm chính sách VAT mặc định hệ thống?`)) return;
    try {
      await this.api(`/vat-policies/${encodeURIComponent(id)}/set-default`, 'POST', {});
      await this.refreshAfterVatPolicyMutation();
      alert('✅ Đã đổi chính sách VAT mặc định hệ thống!');
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async toggleVatPolicyActive(id) {
    const p = (this.vatPolicies || []).find(x => x.id === id);
    if (!p) return;
    const nextActive = !p.is_active;
    if (!nextActive && Number(p.assigned_customers_count || 0) > 0) {
      if (!confirm(`Chính sách này đang gắn cho ${p.assigned_customers_count} khách hàng.\nNếu tạm ngưng, các khách đó sẽ tự động dùng chính sách mặc định hệ thống.\n\nTiếp tục tạm ngưng?`)) return;
    }
    try {
      await this.api(`/vat-policies/${encodeURIComponent(id)}`, 'PUT', { is_active: nextActive });
      await this.refreshAfterVatPolicyMutation();
      alert(nextActive ? '✅ Đã kích hoạt lại chính sách VAT!' : '⏸️ Đã tạm ngưng chính sách VAT!');
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async deleteVatPolicy(id) {
    const p = (this.vatPolicies || []).find(x => x.id === id);
    if (!p) return;
    const warn = Number(p.assigned_customers_count || 0) > 0
      ? `\n\nLưu ý: ${p.assigned_customers_count} khách hàng đang chọn chính sách này sẽ tự động chuyển về chính sách mặc định hệ thống.`
      : '';
    if (!confirm(`Xóa chính sách VAT "${p.name}" (${p.code})?${warn}`)) return;
    try {
      await this.api(`/vat-policies/${encodeURIComponent(id)}`, 'DELETE');
      await this.refreshAfterVatPolicyMutation();
      alert('✅ Đã xóa chính sách VAT!');
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  openVatRuleModal(policyId, ruleId = null) {
    const p = (this.vatPolicies || []).find(x => x.id === policyId);
    if (!p) return alert('Không tìm thấy chính sách VAT!');
    const r = ruleId ? (p.rules || []).find(x => x.id === ruleId) : null;

    document.getElementById('modal-vat-rule-title').textContent = r
      ? `✏️ Sửa Quy Tắc VAT [${p.code}]`
      : `+ Thêm Quy Tắc VAT Theo Ngày Giờ [${p.code}]`;
    document.getElementById('vpr-policy-id').value = p.id;
    document.getElementById('vpr-id').value = r?.id || '';
    document.getElementById('vpr-policy-label').textContent = `${p.name} (${p.code})`;
    document.getElementById('vpr-name').value = r?.name || '';
    document.getElementById('vpr-vat-rate').value = r ? r.vat_rate : p.fallback_rate;
    document.getElementById('vpr-effective-from').value = (r?.effective_from && window.App?.formatVietnamDatetimeLocal)
      ? App.formatVietnamDatetimeLocal(r.effective_from)
      : '';
    document.getElementById('vpr-effective-to').value = (r?.effective_to && window.App?.formatVietnamDatetimeLocal)
      ? App.formatVietnamDatetimeLocal(r.effective_to)
      : '';
    document.getElementById('vpr-priority').value = r ? (r.priority || 0) : 0;
    document.getElementById('vpr-is-active').checked = r ? !!r.is_active : true;
    document.getElementById('vpr-note').value = r?.note || '';

    document.getElementById('modal-vat-rule').classList.add('active');
  },

  async saveVatPolicyRule() {
    const policyId = (document.getElementById('vpr-policy-id')?.value || '').trim();
    const ruleId = (document.getElementById('vpr-id')?.value || '').trim();
    if (!policyId) return;

    const rawFrom = (document.getElementById('vpr-effective-from')?.value || '').trim();
    const rawTo = (document.getElementById('vpr-effective-to')?.value || '').trim();
    const effective_from = rawFrom ? (window.App?.toVietnamIsoFromInput ? App.toVietnamIsoFromInput(rawFrom) : rawFrom) : null;
    const effective_to = rawTo ? (window.App?.toVietnamIsoFromInput ? App.toVietnamIsoFromInput(rawTo) : rawTo) : null;

    const payload = {
      name: (document.getElementById('vpr-name')?.value || '').trim(),
      vat_rate: Number(document.getElementById('vpr-vat-rate')?.value),
      effective_from,
      effective_to,
      priority: parseInt(document.getElementById('vpr-priority')?.value, 10) || 0,
      is_active: !!document.getElementById('vpr-is-active')?.checked,
      note: (document.getElementById('vpr-note')?.value || '').trim()
    };

    if (Number.isNaN(payload.vat_rate)) {
      return alert('Vui lòng nhập Thuế suất VAT (%) hợp lệ từ 0 đến 100!');
    }

    try {
      if (ruleId) {
        await this.api(`/vat-policies/${encodeURIComponent(policyId)}/rules/${encodeURIComponent(ruleId)}`, 'PUT', payload);
      } else {
        await this.api(`/vat-policies/${encodeURIComponent(policyId)}/rules`, 'POST', payload);
      }
      if (window.App?.closeModals) App.closeModals();
      await this.refreshAfterVatPolicyMutation();
      alert(ruleId ? '✅ Đã cập nhật quy tắc VAT!' : '✅ Đã thêm quy tắc VAT mới!');
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async toggleVatRuleActive(policyId, ruleId) {
    const p = (this.vatPolicies || []).find(x => x.id === policyId);
    const r = p?.rules?.find(x => x.id === ruleId);
    if (!r) return;
    try {
      await this.api(`/vat-policies/${encodeURIComponent(policyId)}/rules/${encodeURIComponent(ruleId)}`, 'PUT', {
        is_active: !r.is_active
      });
      await this.refreshAfterVatPolicyMutation();
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async deleteVatPolicyRule(policyId, ruleId) {
    const p = (this.vatPolicies || []).find(x => x.id === policyId);
    const r = p?.rules?.find(x => x.id === ruleId);
    if (!confirm(`Xóa quy tắc "${r?.name || `${r?.vat_rate}%`}" khỏi chính sách ${p?.code || ''}?`)) return;
    try {
      await this.api(`/vat-policies/${encodeURIComponent(policyId)}/rules/${encodeURIComponent(ruleId)}`, 'DELETE');
      await this.refreshAfterVatPolicyMutation();
      alert('✅ Đã xóa quy tắc VAT!');
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async loadSettings() {
    this.settings = await this.api('/settings');
    const form = document.getElementById('admin-settings-form');
    if (!form) return;
    Object.entries(this.settings).forEach(([k, v]) => { if (form.elements[k]) form.elements[k].value = v; });
    const gdriveChk = document.getElementById('admin-gdrive-enabled-chk');
    if (gdriveChk) gdriveChk.checked = this.settings.gdrive_enabled === '1';
    this.updateSignaturePreviewUI(this.settings.sign_company_image || '');
    this.renderDefaultBankSummaryBox();
    this.renderTemplatePreview();
  },

  updateSignaturePreviewUI(url) {
    const inp = document.getElementById('admin-sign-image-url');
    const box = document.getElementById('admin-sign-preview-box');
    const rmBtn = document.getElementById('btn-admin-remove-sign');
    if (inp) inp.value = url || '';
    if (box) {
      box.innerHTML = url
        ? `<img src="${this.esc(url)}" alt="Chữ ký" style="max-height:60px; max-width:160px; object-fit:contain;">`
        : `<span style="font-size:11px; color:#94a3b8;">Chưa tải chữ ký</span>`;
    }
    if (rmBtn) rmBtn.style.display = url ? '' : 'none';
  },

  async uploadSignatureImage(fileInput) {
    const file = fileInput?.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      alert('Ảnh chữ ký không được vượt quá 5MB!');
      fileInput.value = '';
      return;
    }
    try {
      const res = await fetch('/api/admin/settings/signature-upload', {
        method: 'POST',
        headers: { 'x-file-name': encodeURIComponent(file.name) },
        body: file
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Tải ảnh chữ ký thất bại');
      this.settings.sign_company_image = data.url;
      if (window.App && window.App.state && window.App.state.settings) {
        window.App.state.settings.sign_company_image = data.url;
      }
      this.updateSignaturePreviewUI(data.url);
      this.renderTemplatePreview();
      fileInput.value = '';
    } catch (err) {
      alert('❌ ' + err.message);
      fileInput.value = '';
    }
  },

  async removeSignatureImage() {
    if (!confirm('Xóa hình ảnh chữ ký khỏi các mẫu phiếu in?')) return;
    try {
      await this.api('/settings/signature', 'DELETE');
      this.settings.sign_company_image = '';
      if (window.App && window.App.state && window.App.state.settings) {
        window.App.state.settings.sign_company_image = '';
      }
      this.updateSignaturePreviewUI('');
      this.renderTemplatePreview();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  readForm() {
    const form = document.getElementById('admin-settings-form');
    const out = {};
    Array.from(form.elements).forEach(el => { if (el.name) out[el.name] = el.value; });
    return out;
  },

  async saveSettings() {
    try {
      const data = this.readForm();
      await this.api('/settings', 'PUT', data);
      this.settings = { ...this.settings, ...data };
      // Đồng bộ ngay sang App.state.settings để mọi chức năng in dùng được ngay
      if (window.App && window.App.state) {
        window.App.state.settings = { ...this.settings };
      }
      alert('Đã lưu thông tin mẫu in! Các phiếu Báo giá / Lệnh xưởng sẽ dùng thông tin mới.');
    } catch (e) { alert(e.message); }
  },

  renderTemplatePreview() {
    const el = document.getElementById('admin-template-preview');
    if (!el) return;
    const S = this.readForm();
    const bank = this.getDefaultBankAccount();
    const C = S.primary_color || '#0284c7';
    const e = v => this.esc(v);
    const lines = t => (t || '').split('\n').filter(Boolean).map(l => `<div>• ${e(l)}</div>`).join('');
    el.innerHTML = `
      <div style="display:flex; justify-content:space-between; border-bottom:2px solid ${C}; padding-bottom:10px; margin-bottom:12px;">
        <div style="display:flex; gap:10px; align-items:center;">
          <img src="/assets/logo.png" style="height:40px;">
          <div>
            <div style="font-size:14px; font-weight:800; color:${C};">${e(S.company_name)}</div>
            <div style="color:#111;font-weight:700;">${e(S.company_slogan)}</div>
            <div style="color:#555;">Hotline: ${e(S.company_hotline)} • ${e(S.company_email)}</div>
            ${S.company_address ? `<div style="color:#555;">${e(S.company_address)}${S.company_tax_code ? ' • MST: ' + e(S.company_tax_code) : ''}</div>` : ''}
          </div>
        </div>
        <div style="text-align:right;">
          <div style="font-weight:800; color:${C};">PHIẾU BÁO GIÁ</div>
          <div>Mã: <strong>BG_XXXX</strong></div>
        </div>
      </div>
      <table style="width:100%; border-collapse:collapse; margin-bottom:10px;">
        <tr style="background:#f1f5f9;"><th style="border:1px solid #ddd; padding:4px; text-align:left;">Ấn phẩm</th><th style="border:1px solid #ddd; padding:4px;">SL</th><th style="border:1px solid #ddd; padding:4px; text-align:right;">Thành tiền</th></tr>
        <tr><td style="border:1px solid #ddd; padding:4px;">Namecard C300 cán mờ</td><td style="border:1px solid #ddd; padding:4px; text-align:center;">10</td><td style="border:1px solid #ddd; padding:4px; text-align:right;">850.000</td></tr>
      </table>
      <div><strong>Điều khoản:</strong></div>
      ${lines(S.quote_terms)}
      <div>• Tài khoản: <strong>${e(bank.bank_name)} ${e(bank.account_no)} - ${e(bank.account_holder)}</strong></div>
      <div style="display:flex; justify-content:space-between; margin-top:16px; text-align:center;">
        <div><strong>${e(S.sign_customer_label)}</strong><div style="color:#888; margin-top:34px;">(Ký &amp; ghi rõ họ tên)</div></div>
        <div>
          <strong>${e(S.sign_company_label)}</strong>
          ${S.sign_company_image
            ? `<div style="margin:6px 0 2px;"><img src="${e(S.sign_company_image)}" alt="Chữ ký" style="max-height:54px; max-width:140px; object-fit:contain; display:inline-block;"></div>`
            : `<div style="height:34px;"></div>`}
          <div style="color:#111; font-weight:700;">${e(S.sign_company_name)}</div>
        </div>
      </div>`;
  },


  // ==========================================
  // SAO LƯU & KHÔI PHỤC CƠ SỞ DỮ LIỆU (BACKUP & RESTORE)
  // ==========================================
  async loadDbInfo() {
    const el = document.getElementById('admin-db-info');
    if (!el) return;
    try {
      const res = await fetch('/api/admin/backup/info');
      if (!res.ok) throw new Error('Không thể lấy thông tin database');
      const data = await res.json();
      el.innerHTML = `
        <div style="display:flex; justify-content:space-between; margin-bottom:6px;">
          <span>Dung lượng Database:</span>
          <strong>${data.database_size_mb} MB (${Number(data.database_size_bytes).toLocaleString()} bytes)</strong>
        </div>
        <div style="display:flex; justify-content:space-between; margin-bottom:6px;">
          <span>Lần sửa đổi gần nhất:</span>
          <strong>${new Date(data.last_modified).toLocaleString('vi-VN')}</strong>
        </div>
        <div style="margin-top:8px; padding-top:6px; border-top:1px dashed var(--border-subtle); display:flex; gap:12px; flex-wrap:wrap;">
          <span>📦 Đơn hàng: <strong>${data.table_counts.orders}</strong></span>
          <span>👥 Khách hàng: <strong>${data.table_counts.customers}</strong></span>
          <span>🏭 Xưởng in: <strong>${data.table_counts.suppliers}</strong></span>
          <span>👤 Người dùng: <strong>${data.table_counts.users}</strong></span>
          <span>💰 Thu chi: <strong>${data.table_counts.transactions}</strong></span>
        </div>
      `;
      const gdBox = document.getElementById('admin-backup-gdrive-box');
      if (gdBox) {
        if (data.gdrive_configured) {
          gdBox.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
              <div>
                <strong style="color:#4ade80;">☁️ Auto-Backup Google Drive: ĐANG BẬT (23:00 hàng ngày)</strong>
                <div style="font-size:11.5px; color:var(--text-muted);">Tự đẩy bản <code>[ERP-Backup] tiachop_erp_auto_YYYY-MM-DD.db</code> lên Google Drive${data.gdrive_folder_id ? ` (Folder: <code>${this.esc(data.gdrive_folder_id)}</code>)` : ''}.</div>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" onclick="Admin.openGDriveSettings()">⚙️ Sửa cấu hình Drive</button>
            </div>`;
        } else {
          gdBox.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
              <div>
                <strong style="color:#fbbf24;">⚠️ Chưa bật Google Drive Off-site Backup</strong>
                <div style="font-size:11.5px; color:var(--text-muted);">Hiện chỉ sao lưu tự động trên ổ cứng VPS (<code>data/auto_backups/</code>). Bật Google Drive để chống mất dữ liệu 100%!</div>
              </div>
              <button type="button" class="btn btn-primary btn-sm" onclick="Admin.openGDriveSettings()">⚙️ Cài Đặt Google Drive</button>
            </div>`;
        }
      }
    } catch (err) {
      el.innerHTML = `<span style="color:var(--accent-rose);">Lỗi kết nối cơ sở dữ liệu: ${err.message}</span>`;
    }
    this.loadAuditLogs();
  },

  openGDriveSettings() {
    this.switchSub('template');
    setTimeout(() => {
      const el = document.getElementById('admin-gdrive-enabled-chk');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 180);
  },

  async runAutoBackupNow() {
    const btn = document.getElementById('btn-admin-backup-now');
    const out = document.getElementById('admin-backup-now-result');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang sao lưu...'; }
    if (out) out.innerHTML = '<span style="color:#38bdf8;">⏳ Đang sao lưu SQLite & đồng bộ Google Drive...</span>';
    try {
      const res = await fetch('/api/admin/backup/auto-run', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi sao lưu');
      const driveTxt = data.drive_url
        ? ` • ☁️ <a href="${this.esc(data.drive_url)}" target="_blank" rel="noopener" style="color:#38bdf8; text-decoration:underline;">Xem file trên Google Drive</a>`
        : ' • (Chưa cấu hình Google Drive — mới lưu trên VPS)';
      if (out) {
        out.innerHTML = `<span style="color:#4ade80; font-weight:600;">✅ Đã sao lưu ${this.esc(data.file)} (${this.esc(data.size_mb)} MB)</span>${driveTxt}`;
      }
      this.loadDbInfo();
    } catch (err) {
      if (out) out.innerHTML = `<span style="color:var(--accent-rose);">❌ ${this.esc(err.message)}</span>`;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '☁️ Sao Lưu Ngay (VPS + Drive)'; }
    }
  },

  async loadAuditLogs() {
    const tbody = document.getElementById('admin-audit-tbody');
    if (!tbody) return;
    try {
      const action = document.getElementById('admin-audit-filter')?.value || '';
      const q = action ? `?action=${encodeURIComponent(action)}&limit=80` : '?limit=80';
      const rows = await this.api(`/audit-logs${q}`);
      if (!rows || !rows.length) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:18px;">Chưa có nhật ký thao tác nào.</td></tr>';
        return;
      }
      const badgeMap = {
        ORDER_CANCELLED: '<span class="badge badge-unpaid">🚫 Hủy đơn</span>',
        ORDER_PAYMENT: '<span class="badge badge-paid">💰 Thu tiền</span>',
        ORDER_STATUS_CHANGED: '<span class="badge badge-partial">🔄 Đổi TT</span>'
      };
      tbody.innerHTML = rows.map(r => `
        <tr>
          <td class="cell-nowrap" style="color:var(--text-muted);">${new Date(String(r.created_at).replace(' ', 'T') + 'Z').toLocaleString('vi-VN')}</td>
          <td class="cell-nowrap"><strong>${this.esc(r.user_name || 'Hệ thống')}</strong> <small style="color:var(--text-dim);">(${this.esc(r.user_role || '')})</small></td>
          <td class="cell-nowrap">${badgeMap[r.action] || `<span class="badge badge-draft">${this.esc(r.action)}</span>`}</td>
          <td class="cell-nowrap"><strong>${this.esc(r.entity_code || '—')}</strong></td>
          <td>${this.esc(r.summary || '')}</td>
          <td class="cell-nowrap" style="color:var(--text-dim); font-size:11px;">${this.esc(r.ip || '')}</td>
        </tr>
      `).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="6" style="color:var(--accent-rose);">Lỗi tải Audit Log: ${this.esc(err.message)}</td></tr>`;
    }
  },

  downloadBackup() {
    window.location.href = '/api/admin/backup/download';
  },

  async restoreBackup() {
    const fileInput = document.getElementById('admin-restore-file');
    if (!fileInput || !fileInput.files.length) {
      return alert('Vui lòng chọn file sao lưu (.db) cần khôi phục!');
    }

    const file = fileInput.files[0];
    if (!file.name.endsWith('.db') && !file.name.endsWith('.sqlite') && !file.name.endsWith('.sqlite3')) {
      return alert('File đã chọn không phải là cơ sở dữ liệu SQLite (.db)!');
    }

    if (!confirm(`⚠️ XÁC NHẬN KHÔI PHỤC DỮ LIỆU?\n\nBạn đang chuẩn bị khôi phục từ file: [${file.name}]\n\nHệ thống sẽ tự động tạo một bản dự phòng tức thời trước khi thay thế. Bạn có chắc chắn muốn tiếp tục không?`)) {
      return;
    }

    try {
      const btn = event?.target;
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang khôi phục...'; }

      const arrayBuffer = await file.arrayBuffer();

      const res = await fetch('/api/admin/backup/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: arrayBuffer
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi khôi phục');

      alert(`✅ ${data.message}\nĐã khôi phục thành công ${data.table_count} bảng dữ liệu! Trang web sẽ được tải lại.`);
      window.location.reload();
    } catch (err) {
      alert('Lỗi khôi phục: ' + err.message);
    } finally {
      const btn = document.querySelector('#admin-sub-backup .btn-accent');
      if (btn) { btn.disabled = false; btn.textContent = '⚡ TIẾN HÀNH KHÔI PHỤC DỮ LIỆU'; }
    }
  }

};

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => Admin.init());
else Admin.init();
