/**
 * TIA CHỚP ERP - PHÂN HỆ QUẢN TRỊ HỆ THỐNG
 * Người dùng & phân quyền • Thông tin mẫu in • Bảng giá vật tư
 */
window.Admin = {
  users: [],
  settings: {},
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
    if (sub === 'telegram') this.loadTelegramConfig();
    if (sub === 'ai') { this.loadAIConfig(); this.loadAutopilotConfig(); }
    if (sub === 'channels') {
      this.loadCSKHChannel();
      this.loadZaloStatus();
    }
    if (sub === 'tiers') this.loadTiersConfig();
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
  async loadSettings() {
    this.settings = await this.api('/settings');
    const form = document.getElementById('admin-settings-form');
    if (!form) return;
    Object.entries(this.settings).forEach(([k, v]) => { if (form.elements[k]) form.elements[k].value = v; });
    const gdriveChk = document.getElementById('admin-gdrive-enabled-chk');
    if (gdriveChk) gdriveChk.checked = this.settings.gdrive_enabled === '1';
    this.updateSignaturePreviewUI(this.settings.sign_company_image || '');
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
      <div>• Tài khoản: <strong>${e(S.bank_name)} ${e(S.bank_account)} - ${e(S.bank_holder)}</strong></div>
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
    } catch (err) {
      el.innerHTML = `<span style="color:var(--accent-rose);">Lỗi kết nối cơ sở dữ liệu: ${err.message}</span>`;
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
  },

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

      return `
        <tr>
          <td><code style="font-size:11px; font-weight:700; color:var(--text-primary);">${p.code}</code></td>
          <td>${groupBadges[p.group_type] || p.group_type}</td>
          <td>
            <div style="font-weight:600; color:var(--text-primary);">${p.name}</div>
            ${p.description ? `<div style="font-size:11px; color:var(--text-muted); margin-top:2px;">${p.description}</div>` : ''}
          </td>
          <td>${sizeStr}</td>
          <td><b>${(p.quantity || 1).toLocaleString('vi-VN')}</b></td>
          <td>${p.unit || 'cái'}</td>
          <td style="font-size:12px; color:var(--text-secondary); max-width:260px;">${specStr}</td>
          <td style="text-align: center; white-space:nowrap;">
            <button class="btn btn-secondary btn-sm" style="padding:2px 8px; font-size:11px; margin-right:4px;" onclick="Admin.usePresetInPricing('${p.id}')" title="Đưa vào bộ tính giá">⚡ Tính Giá</button>
            <button class="btn btn-secondary btn-sm" style="padding:2px 6px; font-size:11px; margin-right:4px;" onclick="Admin.duplicatePreset('${p.id}')" title="Nhân bản (copy) sản phẩm mẫu">📋</button>
            <button class="btn btn-secondary btn-sm" style="padding:2px 6px; font-size:11px; margin-right:4px;" onclick="Admin.openPresetModal('${p.id}')" title="Chỉnh sửa">✏️</button>
            <button class="btn btn-danger btn-sm" style="padding:2px 6px; font-size:11px;" onclick="Admin.deletePreset('${p.id}', '${p.name.replace(/'/g, "\\'")}')" title="Xóa">🗑️</button>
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
    if (!confirm(`Bạn có chắc muốn xóa sản phẩm mẫu "${name}" không?`)) return;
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
  },

  // ==========================================
  // CẤU HÌNH TELEGRAM NHẮC NỢ QUÁ HẠN (CHỈ ADMIN)
  // ==========================================
  async loadTelegramConfig() {
    try {
      const cfg = await this.api('/telegram-config');
      const tokenEl = document.getElementById('tg-debt-bot-token');
      if (tokenEl) {
        tokenEl.value = '';
        tokenEl.placeholder = cfg.has_bot_token
          ? `Đã lưu (${cfg.bot_token_masked}) — để trống nếu giữ nguyên`
          : 'VD: 7123456789:AAHxxxxxxxxxxxxxxxxxxxx';
      }
      const chatEl = document.getElementById('tg-debt-chat-id');
      if (chatEl) chatEl.value = cfg.telegram_chat_id || '';
      const hourEl = document.getElementById('tg-debt-hour');
      if (hourEl) hourEl.value = cfg.telegram_debt_hour || '08:30';
      const enEl = document.getElementById('tg-debt-enabled');
      if (enEl) enEl.checked = !!cfg.telegram_debt_enabled;
      const unsentEl = document.getElementById('tg-unsent-enabled');
      if (unsentEl) unsentEl.checked = !!cfg.telegram_unsent_enabled;
      const overDelEl = document.getElementById('tg-overdue-delivery-enabled');
      if (overDelEl) overDelEl.checked = !!cfg.telegram_overdue_delivery_enabled;
      const dailyPayEl = document.getElementById('tg-daily-pay-inv-enabled');
      if (dailyPayEl) dailyPayEl.checked = !!cfg.telegram_daily_payment_invoice_enabled;
      const dailyPayHourEl = document.getElementById('tg-daily-pay-inv-hour');
      if (dailyPayHourEl) dailyPayHourEl.value = cfg.telegram_daily_payment_invoice_hour || '17:30';

      const unsentBadge = document.getElementById('tg-unsent-count-badge');
      if (unsentBadge) unsentBadge.textContent = `${cfg.unsent_orders_count || 0} đơn`;
      const overDelBadge = document.getElementById('tg-overdue-delivery-badge');
      if (overDelBadge) overDelBadge.textContent = `${cfg.overdue_delivery_count || 0} đơn`;
      const dailyPayBadge = document.getElementById('tg-daily-pay-inv-badge');
      if (dailyPayBadge) dailyPayBadge.textContent = `${cfg.paid_today_count || 0} thu hôm nay • ${cfg.pending_vat_count || 0} cần xuất HĐ`;

      const anyAuto = cfg.telegram_debt_enabled || cfg.telegram_unsent_enabled || cfg.telegram_overdue_delivery_enabled || cfg.telegram_daily_payment_invoice_enabled;
      const badge = document.getElementById('admin-tg-status-badge');
      if (badge) {
        if (cfg.has_bot_token && cfg.telegram_chat_id && anyAuto) {
          badge.textContent = `🟢 Tự động (${cfg.telegram_debt_hour}) • ${cfg.unsent_orders_count || 0} chưa gửi xưởng • ${cfg.overdue_delivery_count || 0} trễ giao`;
          badge.style.background = '#dcfce7';
          badge.style.color = '#166534';
        } else if (cfg.has_bot_token && cfg.telegram_chat_id) {
          badge.textContent = '🟡 Đã lưu (đang tắt tự động)';
          badge.style.background = '#fef9c3';
          badge.style.color = '#854d0e';
        } else {
          badge.textContent = '⚪ Chưa cấu hình';
          badge.style.background = 'rgba(148,163,184,0.18)';
          badge.style.color = 'var(--text-muted)';
        }
      }

      const [logs, orderLogs] = await Promise.all([
        this.api('/debt-reminder/logs').catch(() => []),
        this.api('/order-alerts/logs').catch(() => [])
      ]);
      const orderLogEl = document.getElementById('tg-order-alert-logs');
      if (orderLogEl) {
        if (Array.isArray(orderLogs) && orderLogs.length > 0) {
          orderLogEl.innerHTML = orderLogs.map(l => {
            const dt = l.created_at ? new Date(String(l.created_at).replace(' ', 'T') + 'Z').toLocaleString('vi-VN') : '';
            const icon = l.status === 'SENT' ? '✅' : '❌';
            return `<div style="padding:6px 0; border-bottom:1px dashed var(--border-subtle);">
              ${icon} <strong>${this.esc(l.summary || '')}</strong>
              <div style="color:var(--text-muted); font-size:11px;">${dt}</div>
              ${l.error_message ? `<div style="color:#dc2626; font-size:11px;">${this.esc(l.error_message)}</div>` : ''}
            </div>`;
          }).join('');
        } else {
          orderLogEl.textContent = 'Chưa có lịch sử gửi cảnh báo đơn hàng.';
        }
      }
      const logEl = document.getElementById('tg-debt-logs');
      if (logEl) {
        if (Array.isArray(logs) && logs.length > 0) {
          logEl.innerHTML = logs.map(l => {
            const dt = l.created_at ? new Date(String(l.created_at).replace(' ', 'T') + 'Z').toLocaleString('vi-VN') : '';
            const icon = l.status === 'SENT' ? '✅' : '❌';
            const amt = window.App ? App.formatCurrency(l.overdue_amount) : `${l.overdue_amount} đ`;
            return `<div style="padding:6px 0; border-bottom:1px dashed var(--border-subtle);">
              ${icon} <strong>${l.customer_name || ''}</strong> — ${amt} (nợ ${l.overdue_days} ngày / hạn ${l.reminder_cycle_days} ngày)
              <div style="color:var(--text-muted); font-size:11px;">${dt}</div>
              ${l.error_message ? `<div style="color:#dc2626; font-size:11px;">${l.error_message}</div>` : ''}
            </div>`;
          }).join('');
        } else {
          logEl.textContent = 'Chưa có lịch sử gửi cảnh báo.';
        }
      }
    } catch (err) {
      console.error('Lỗi tải cấu hình Telegram:', err);
    }
  },

  async saveTelegramConfig() {
    const feedback = document.getElementById('tg-debt-feedback');
    try {
      await this.api('/telegram-config', 'PUT', {
        telegram_bot_token: document.getElementById('tg-debt-bot-token')?.value.trim() || '',
        telegram_chat_id: document.getElementById('tg-debt-chat-id')?.value.trim() || '',
        telegram_debt_hour: document.getElementById('tg-debt-hour')?.value.trim() || '08:30',
        telegram_debt_enabled: !!document.getElementById('tg-debt-enabled')?.checked,
        telegram_unsent_enabled: !!document.getElementById('tg-unsent-enabled')?.checked,
        telegram_overdue_delivery_enabled: !!document.getElementById('tg-overdue-delivery-enabled')?.checked,
        telegram_daily_payment_invoice_enabled: !!document.getElementById('tg-daily-pay-inv-enabled')?.checked,
        telegram_daily_payment_invoice_hour: document.getElementById('tg-daily-pay-inv-hour')?.value.trim() || '17:30'
      });
      if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ Đã lưu cấu hình thông báo Telegram thành công!</span>`;
      await this.loadTelegramConfig();
    } catch (err) {
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${err.message}</span>`;
    }
  },

  async runDailyPaymentInvoiceNow() {
    if (!confirm('Tổng hợp ngay danh sách đơn hàng ĐÃ NHẬN TIỀN HÔM NAY & cảnh báo đơn CHƯA XUẤT HÓA ĐƠN VAT để gửi qua Telegram?')) return;
    const feedback = document.getElementById('tg-debt-feedback');
    if (feedback) feedback.innerHTML = `<span style="color:var(--primary-light);">⏳ Đang tổng hợp đơn nhận tiền hôm nay &amp; đơn cần xuất hóa đơn VAT...</span>`;
    try {
      const data = await this.api('/daily-payment-invoice/run', 'POST', {});
      if (data.sent) {
        if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ Đã gửi báo cáo Telegram: ${this.esc(data.summary)}</span>`;
      } else {
        if (feedback) feedback.innerHTML = `<span style="color:var(--text-muted);">ℹ️ ${this.esc(data.message || 'Chưa có dữ liệu cần gửi.')}</span>`;
      }
      await this.loadTelegramConfig();
    } catch (err) {
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${err.message}</span>`;
    }
  },

  async runOrderAlertNow() {
    if (!confirm('Quét ngay các đơn hàng CHƯA GỬI XƯỞNG và ĐƠN QUÁ HẠN GIAO để gửi báo cáo qua Telegram?')) return;
    const feedback = document.getElementById('tg-debt-feedback');
    if (feedback) feedback.innerHTML = `<span style="color:var(--primary-light);">⏳ Đang quét đơn hàng chưa gửi xưởng &amp; quá hạn giao...</span>`;
    try {
      const data = await this.api('/order-alerts/run', 'POST', { type: 'all' });
      if (data.sent) {
        if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ Đã gửi cảnh báo Telegram: ${this.esc(data.summary)}</span>`;
      } else {
        if (feedback) feedback.innerHTML = `<span style="color:var(--text-muted);">ℹ️ ${this.esc(data.message || 'Hiện không có đơn hàng cần cảnh báo.')}</span>`;
      }
      await this.loadTelegramConfig();
    } catch (err) {
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${err.message}</span>`;
    }
  },

  async testTelegramConfig() {
    const feedback = document.getElementById('tg-debt-feedback');
    if (feedback) feedback.innerHTML = `<span style="color:var(--primary-light);">⏳ Đang gửi tin nhắn thử nghiệm tới Telegram...</span>`;
    try {
      const data = await this.api('/telegram-test', 'POST', {
        telegram_bot_token: document.getElementById('tg-debt-bot-token')?.value.trim() || '',
        telegram_chat_id: document.getElementById('tg-debt-chat-id')?.value.trim() || ''
      });
      if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ ${data.message}</span>`;
    } catch (err) {
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${err.message}</span>`;
    }
  },

  async runDebtReminderNow() {
    if (!confirm('Kiểm tra toàn bộ khách hàng quá hạn công nợ và gửi báo cáo ngay qua Telegram Admin?')) return;
    const feedback = document.getElementById('tg-debt-feedback');
    if (feedback) feedback.innerHTML = `<span style="color:var(--primary-light);">⏳ Đang quét công nợ quá hạn và gửi Telegram...</span>`;
    try {
      const data = await this.api('/debt-reminder/run', 'POST');
      if (data.sent) {
        const amt = window.App ? App.formatCurrency(data.total_overdue_amount) : `${data.total_overdue_amount} đ`;
        if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ Đã gửi cảnh báo Telegram cho ${data.reminded_count} khách quá hạn (Tổng: ${amt})</span>`;
      } else {
        if (feedback) feedback.innerHTML = `<span style="color:var(--text-muted);">ℹ️ ${data.message || 'Hiện không có khách hàng nào quá hạn công nợ.'}</span>`;
      }
      await this.loadTelegramConfig();
    } catch (err) {
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${err.message}</span>`;
    }
  },

  // ==========================================
  // CẤU HÌNH TRỢ LÝ AI GEMINI (GOOGLE AI STUDIO)
  // ==========================================
  async loadAIConfig() {
    try {
      const cfg = await this.api('/ai-config');
      const keyEl = document.getElementById('ai-conf-api-key');
      if (keyEl) {
        keyEl.value = '';
        keyEl.placeholder = cfg.has_api_key
          ? `Đã lưu (${cfg.api_key_masked}) — để trống nếu giữ nguyên`
          : 'Dán mã API Key (AIzaSy...) từ aistudio.google.com';
      }
      const modelEl = document.getElementById('ai-conf-model');
      if (modelEl && cfg.gemini_model) modelEl.value = cfg.gemini_model;
      const promptEl = document.getElementById('ai-conf-prompt');
      if (promptEl) promptEl.value = cfg.gemini_system_prompt || '';

      const badge = document.getElementById('admin-ai-status-badge');
      if (badge) {
        if (cfg.has_api_key) {
          badge.textContent = `🟢 Đã kết nối (${cfg.gemini_model})`;
          badge.style.background = '#dcfce7';
          badge.style.color = '#166534';
        } else {
          badge.textContent = '⚪ Chưa cấu hình API Key';
          badge.style.background = 'rgba(148,163,184,0.18)';
          badge.style.color = 'var(--text-muted)';
        }
      }
    } catch (err) {
      console.error('Lỗi tải cấu hình AI:', err);
    }
  },

  async saveAIConfig() {
    const feedback = document.getElementById('ai-conf-feedback');
    try {
      await this.api('/ai-config', 'PUT', {
        gemini_api_key: document.getElementById('ai-conf-api-key')?.value.trim() || '',
        gemini_model: document.getElementById('ai-conf-model')?.value || 'gemini-4-hydrogen',
        gemini_system_prompt: document.getElementById('ai-conf-prompt')?.value.trim() || ''
      });
      if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ Đã lưu cấu hình Google AI Studio (Gemini) thành công!</span>`;
      await this.loadAIConfig();
    } catch (err) {
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${err.message}</span>`;
    }
  },

  async testAIConfig() {
    const feedback = document.getElementById('ai-conf-feedback');
    if (feedback) feedback.innerHTML = `<span style="color:var(--primary-light);">⏳ Đang gọi thử Google Gemini API...</span>`;
    try {
      const data = await this.api('/ai-test', 'POST', {
        gemini_api_key: document.getElementById('ai-conf-api-key')?.value.trim() || '',
        gemini_model: document.getElementById('ai-conf-model')?.value || 'gemini-4-hydrogen'
      });
      if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ Kết nối thành công (${data.model}):</span> <em>"${data.reply}"</em>`;
    } catch (err) {
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${err.message}</span>`;
    }
  },

  // ==========================================
  // CẤU HÌNH KÊNH KẾT NỐI CSKH (FACEBOOK / ZALO - CHỈ ADMIN)
  // ==========================================
  fbChannelsCache: [],
  editingFbChannelId: 'channel_fb_main',

  async loadCSKHChannel(selectId = null) {
    try {
      const urlEl = document.getElementById('admin-fb-webhook-url');
      if (urlEl) urlEl.textContent = `${window.location.origin}/api/cskh/webhook/facebook`;

      const res = await fetch('/api/cskh/channels');
      const channels = await res.json();
      if (!res.ok) throw new Error(channels.error || 'Không thể tải cấu hình kênh');
      const fbList = (channels || []).filter(c => c.platform === 'FACEBOOK');
      this.fbChannelsCache = fbList;

      const badge = document.getElementById('admin-fb-status-badge');
      const connectedCount = fbList.filter(c => c.connected).length;
      if (badge) {
        if (connectedCount > 0) {
          badge.textContent = connectedCount > 1
            ? `🟢 Đã kết nối ${connectedCount} Fanpage`
            : `🟢 Đã cấu hình (Page ${fbList.find(c => c.connected)?.page_id || ''})`;
          badge.style.background = '#dcfce7';
          badge.style.color = '#166534';
        } else {
          badge.textContent = '⚪ Chưa cấu hình Fanpage';
          badge.style.background = 'rgba(148,163,184,0.18)';
          badge.style.color = 'var(--text-muted)';
        }
      }

      if (selectId && fbList.some(c => c.id === selectId)) {
        this.editingFbChannelId = selectId;
      } else if (!this.editingFbChannelId || !fbList.some(c => c.id === this.editingFbChannelId)) {
        this.editingFbChannelId = fbList[0]?.id || 'channel_fb_main';
      }

      this.renderFBChannelsList();
      const activeFb = fbList.find(c => c.id === this.editingFbChannelId);
      if (activeFb) this.populateFBChannelForm(activeFb);
    } catch (err) {
      console.error('Lỗi tải cấu hình kênh CSKH:', err);
    }
  },

  renderFBChannelsList() {
    const el = document.getElementById('admin-fb-channels-list');
    if (!el) return;
    if (!this.fbChannelsCache.length) {
      el.innerHTML = '<span style="font-size:12px; color:var(--text-muted);">Chưa có Fanpage nào.</span>';
      return;
    }
    el.innerHTML = this.fbChannelsCache.map(ch => {
      const active = ch.id === this.editingFbChannelId;
      const canDel = ch.id !== 'channel_fb_main';
      return `
        <div style="display:flex; align-items:center; gap:6px; padding:6px 10px; border-radius:8px; cursor:pointer;
                    background:${active ? 'rgba(56,189,248,0.16)' : 'var(--bg-card-secondary)'};
                    border:1px solid ${active ? '#38bdf8' : 'var(--border-subtle)'}; font-size:12px;">
          <span onclick="Admin.selectFBChannel('${ch.id}')" style="font-weight:${active ? '700' : '500'};">
            ${ch.connected ? '🟢' : '⚪'} ${this.esc(ch.name || 'Fanpage')} ${ch.page_id ? `<span style="color:var(--text-muted);">(${this.esc(ch.page_id)})</span>` : ''}
          </span>
          ${canDel ? `<button type="button" onclick="Admin.deleteFBChannel('${ch.id}', '${this.esc(ch.name || '')}')" style="background:none; border:none; color:#fb7185; cursor:pointer; padding:0 2px; font-size:12px;" title="Xóa Fanpage này">✕</button>` : ''}
        </div>`;
    }).join('');
  },

  populateFBChannelForm(fb) {
    const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
    setVal('cskh-conf-name', fb.name || '');
    setVal('cskh-conf-page-id', fb.page_id || '');
    setVal('cskh-conf-verify-token', fb.verify_token || 'tiachop_cskh_verify_token_2026');

    const tk = document.getElementById('cskh-conf-access-token');
    if (tk) {
      tk.value = '';
      tk.placeholder = fb.has_access_token
        ? `Đã lưu (${fb.access_token_masked}) — để trống nếu giữ nguyên`
        : 'Dán mã Page Access Token tạo từ Meta Developer...';
    }
    const sec = document.getElementById('cskh-conf-app-secret');
    if (sec) {
      sec.value = '';
      sec.placeholder = fb.has_app_secret
        ? 'Đã lưu — để trống nếu giữ nguyên'
        : 'App Secret (Settings → Basic) để xác thực webhook';
    }
    const banner = document.getElementById('admin-fb-form-mode-banner');
    if (banner) {
      banner.style.display = 'block';
      banner.innerHTML = `✏️ Đang chỉnh sửa Fanpage: <strong>${this.esc(fb.name || fb.id)}</strong> (ID: <code>${this.esc(fb.page_id || 'chưa nhập')}</code>)`;
    }
  },

  selectFBChannel(id) {
    this.editingFbChannelId = id;
    this.renderFBChannelsList();
    const fb = this.fbChannelsCache.find(c => c.id === id);
    if (fb) this.populateFBChannelForm(fb);
    const out = document.getElementById('cskh-check-result');
    if (out) out.innerHTML = '';
  },

  startAddNewFBChannel() {
    this.editingFbChannelId = null;
    this.renderFBChannelsList();
    const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
    setVal('cskh-conf-name', '');
    setVal('cskh-conf-page-id', '');
    setVal('cskh-conf-verify-token', 'tiachop_cskh_verify_token_2026');
    const tk = document.getElementById('cskh-conf-access-token');
    if (tk) { tk.value = ''; tk.placeholder = 'Dán mã Page Access Token (hoặc User Token kèm App Secret để tự đổi vĩnh viễn)...'; }
    const sec = document.getElementById('cskh-conf-app-secret');
    if (sec) { sec.value = ''; sec.placeholder = 'App Secret (Settings → Basic)'; }
    const banner = document.getElementById('admin-fb-form-mode-banner');
    if (banner) {
      banner.style.display = 'block';
      banner.innerHTML = '➕ <strong>Đang thêm Fanpage Facebook mới</strong> — điền Tên Fanpage, Page ID, Access Token rồi bấm <strong>💾 Lưu &amp; Kết Nối</strong>.';
    }
    const out = document.getElementById('cskh-check-result');
    if (out) out.innerHTML = '';
    document.getElementById('cskh-conf-name')?.focus();
  },

  async deleteFBChannel(id, name) {
    if (!confirm(`Xóa Fanpage "${name || id}" khỏi danh sách kết nối?`)) return;
    try {
      const res = await fetch(`/api/cskh/channels/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const r = await res.json();
      if (!res.ok) throw new Error(r.error || 'Không thể xóa Fanpage');
      this.editingFbChannelId = 'channel_fb_main';
      await this.loadCSKHChannel('channel_fb_main');
      if (window.App && App.refreshCSKHChannelBadge) App.refreshCSKHChannelBadge();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  async saveCSKHChannel() {
    const v = id => document.getElementById(id)?.value.trim() || '';
    const out = document.getElementById('cskh-check-result');
    try {
      const isCreate = !this.editingFbChannelId;
      const url = isCreate ? '/api/cskh/channels' : `/api/cskh/channels/${encodeURIComponent(this.editingFbChannelId)}`;
      const res = await fetch(url, {
        method: isCreate ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: v('cskh-conf-name'),
          page_id: v('cskh-conf-page-id'),
          access_token: v('cskh-conf-access-token'),
          verify_token: v('cskh-conf-verify-token'),
          app_secret: v('cskh-conf-app-secret'),
          status: 'ACTIVE'
        })
      });
      const r = await res.json();
      if (!res.ok) throw new Error(r.error || 'Lỗi lưu cấu hình kênh');
      const targetId = isCreate ? r.id : this.editingFbChannelId;
      const tk = document.getElementById('cskh-conf-access-token');
      if (tk) tk.value = '';
      if (r.token_exchanged && out) {
        out.innerHTML = `<div style="color:#4ade80; font-size:12px; margin-bottom:4px;">🔄 ${this.esc(r.token_exchanged)}</div>`;
      }
      if (r.subscribed === false) {
        alert('Đã lưu, nhưng đăng ký webhook cho Page thất bại:\n' + (r.subscribe_error || 'không rõ lỗi'));
      }
      await this.loadCSKHChannel(targetId);
      if (window.App && App.refreshCSKHChannelBadge) App.refreshCSKHChannelBadge();
      await this.checkCSKHChannel();
    } catch (err) {
      if (out) out.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${this.esc(err.message)}</span>`;
    }
  },

  async checkCSKHChannel() {
    const targetId = this.editingFbChannelId || 'channel_fb_main';
    const out = document.getElementById('cskh-check-result');
    if (out) out.innerHTML = '<span style="color:var(--primary-light);">⏳ Đang kiểm tra kết nối với Facebook...</span>';
    try {
      const res = await fetch(`/api/cskh/channels/${encodeURIComponent(targetId)}/check`, { method: 'POST' });
      const r = await res.json();
      if (!res.ok) throw new Error(r.error || 'Lỗi kiểm tra kết nối');
      if (out) {
        out.innerHTML = r.checks.map(c =>
          `<div style="font-size:12px; margin:3px 0;">${c.pass ? '✅' : '❌'} ${this.esc(c.label)}${c.detail ? ` <span style="color:var(--text-muted);">— ${this.esc(c.detail)}</span>` : ''}</div>`
        ).join('') + (r.warnings || []).map(w => `<div style="font-size:12px; color:#b45309; margin-top:4px;">⚠ ${this.esc(w)}</div>`).join('')
          + `<div style="margin-top:6px; font-weight:700; color:${r.ok ? '#16a34a' : '#dc2626'};">${r.ok ? '✅ Kết nối hoạt động bình thường' : '❌ Còn mục chưa đạt — xem các dòng ❌'}</div>`;
      }
    } catch (err) {
      if (out) out.innerHTML = `<span style="color:#dc2626;">❌ Lỗi kiểm tra: ${this.esc(err.message)}</span>`;
    }
  },

  // ================= KẾT NỐI ZALO CÁ NHÂN (QUÉT MÃ QR) =================
  zaloPollTimer: null,

  stopZaloPoll() {
    if (this.zaloPollTimer) {
      clearInterval(this.zaloPollTimer);
      this.zaloPollTimer = null;
    }
  },

  renderZaloStatus(data) {
    const badge = document.getElementById('admin-zalo-status-badge');
    const body = document.getElementById('admin-zalo-panel-body');
    const btnQr = document.getElementById('btn-zalo-qr-start');
    const btnRe = document.getElementById('btn-zalo-reconnect');
    const btnDis = document.getElementById('btn-zalo-disconnect');
    if (!badge || !body) return;

    const st = data?.status || 'DISCONNECTED';
    if (st === 'CONNECTED') {
      this.stopZaloPoll();
      badge.textContent = `✅ Đã kết nối: ${data.account?.name || 'Zalo'}`;
      badge.style.background = 'rgba(34,197,94,0.18)';
      badge.style.color = '#22c55e';
      if (btnQr) btnQr.textContent = '🔄 Đổi Tài Khoản (QR mới)';
      if (btnRe) btnRe.style.display = 'none';
      if (btnDis) btnDis.style.display = '';
      const av = data.account?.avatar
        ? `<img src="${this.esc(data.account.avatar)}" style="width:48px; height:48px; border-radius:50%; object-fit:cover; border:2px solid #22c55e;">`
        : '<div style="width:48px; height:48px; border-radius:50%; background:rgba(34,197,94,0.2); display:flex; align-items:center; justify-content:center; font-size:22px;">💬</div>';
      body.innerHTML = `
        <div style="display:flex; align-items:center; gap:12px; padding:12px 16px; background:rgba(34,197,94,0.08); border:1px solid rgba(34,197,94,0.3); border-radius:10px; width:100%;">
          ${av}
          <div>
            <div style="font-weight:700; font-size:14px; color:#22c55e;">✅ Đang đồng bộ tin nhắn Zalo Cá Nhân theo thời gian thực</div>
            <div style="font-size:12.5px; color:var(--text-main); margin-top:2px;">
              Tài khoản: <strong>${this.esc(data.account?.name || 'Zalo Cá Nhân')}</strong>
              ${data.account?.uid ? ` • UID: <code>${this.esc(data.account.uid)}</code>` : ''}
            </div>
            <div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">
              Tin nhắn khách nhắn vào Zalo sẽ tự động xuất hiện ở tab <strong>💬 CSKH &amp; AI → 💬 Zalo</strong>.
            </div>
          </div>
        </div>`;
    } else if (st === 'QR_READY' && data.qrImage) {
      badge.textContent = '📱 Đang chờ quét mã QR...';
      badge.style.background = 'rgba(56,189,248,0.18)';
      badge.style.color = '#38bdf8';
      if (btnRe) btnRe.style.display = 'none';
      if (btnDis) btnDis.style.display = 'none';
      body.innerHTML = `
        <div style="display:flex; flex-wrap:wrap; gap:18px; align-items:center; padding:14px; background:rgba(15,23,42,0.55); border:1px solid var(--border-subtle); border-radius:10px;">
          <div style="background:#fff; padding:10px; border-radius:10px; box-shadow:0 4px 16px rgba(0,0,0,0.25);">
            <img src="${data.qrImage}" alt="Zalo QR" style="width:210px; height:210px; display:block;">
          </div>
          <div style="max-width:360px; font-size:13px; line-height:1.6;">
            <div style="font-weight:700; color:#38bdf8; font-size:14px; margin-bottom:6px;">Quét mã QR bằng app Zalo trên điện thoại:</div>
            1. Mở ứng dụng <strong>Zalo</strong> trên điện thoại.<br>
            2. Bấm biểu tượng <strong>Quét mã QR</strong> ở góc trên bên phải.<br>
            3. Hướng camera vào mã QR bên trái và bấm <strong>Đăng nhập</strong>.<br>
            <div style="margin-top:8px; font-size:11.5px; color:var(--text-muted);">⏳ Trạng thái sẽ tự cập nhật ngay sau khi bạn xác nhận...</div>
          </div>
        </div>`;
    } else if (st === 'SCANNED') {
      badge.textContent = '📲 Đã quét QR — Chờ xác nhận';
      badge.style.background = 'rgba(245,158,11,0.18)';
      badge.style.color = '#fbbf24';
      body.innerHTML = `
        <div style="padding:12px 16px; background:rgba(245,158,11,0.1); border:1px solid rgba(245,158,11,0.35); border-radius:10px; font-size:13px;">
          📲 Đã quét mã QR bởi <strong>${this.esc(data.scannedUser?.display_name || 'tài khoản Zalo')}</strong>! Vui lòng bấm <strong>Xác nhận đăng nhập</strong> trên điện thoại...
        </div>`;
    } else if (st === 'CONNECTING') {
      badge.textContent = '⏳ Đang kết nối Zalo...';
      badge.style.background = 'rgba(56,189,248,0.18)';
      badge.style.color = '#38bdf8';
      body.innerHTML = '<div style="font-size:13px; color:var(--primary-light);">⏳ Đang khởi tạo kết nối với máy chủ Zalo...</div>';
    } else {
      this.stopZaloPoll();
      badge.textContent = st === 'ERROR' ? '❌ Lỗi kết nối' : 'Chưa kết nối';
      badge.style.background = st === 'ERROR' ? 'rgba(244,63,94,0.18)' : 'rgba(148,163,184,0.18)';
      badge.style.color = st === 'ERROR' ? '#fb7185' : 'var(--text-muted)';
      if (btnQr) btnQr.textContent = '📱 Tạo Mã QR Đăng Nhập';
      if (btnRe) btnRe.style.display = data?.hasSavedSession ? '' : 'none';
      if (btnDis) btnDis.style.display = data?.hasSavedSession ? '' : 'none';
      body.innerHTML = `
        <div style="font-size:12.5px; color:var(--text-muted);">
          ${data?.lastError ? `<div style="color:#fb7185; font-weight:600; margin-bottom:6px;">❌ ${this.esc(data.lastError)}</div>` : ''}
          Bấm <strong>📱 Tạo Mã QR Đăng Nhập</strong> rồi mở app Zalo trên điện thoại → Quét mã QR để kết nối.
        </div>`;
    }
  },

  async loadZaloStatus() {
    try {
      const res = await fetch('/api/cskh/zalo/status');
      if (!res.ok) return;
      const data = await res.json();
      this.renderZaloStatus(data);
      if (['QR_READY', 'SCANNED', 'CONNECTING'].includes(data.status) && !this.zaloPollTimer) {
        this.zaloPollTimer = setInterval(() => this.loadZaloStatus(), 2000);
      }
    } catch (e) { console.error(e); }
  },

  async startZaloQR() {
    const body = document.getElementById('admin-zalo-panel-body');
    if (body) body.innerHTML = '<div style="font-size:13px; color:var(--primary-light);">⏳ Đang tạo mã QR đăng nhập Zalo...</div>';
    try {
      const res = await fetch('/api/cskh/zalo/qr-start', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không tạo được mã QR');
      this.renderZaloStatus(data);
      this.stopZaloPoll();
      if (['QR_READY', 'SCANNED', 'CONNECTING'].includes(data.status)) {
        this.zaloPollTimer = setInterval(() => this.loadZaloStatus(), 2000);
      }
    } catch (err) {
      if (body) body.innerHTML = `<div style="color:#fb7185; font-weight:600;">❌ ${this.esc(err.message)}</div>`;
    }
  },

  async reconnectZalo() {
    const body = document.getElementById('admin-zalo-panel-body');
    if (body) body.innerHTML = '<div style="font-size:13px; color:var(--primary-light);">⏳ Đang khôi phục phiên Zalo đã lưu...</div>';
    try {
      const res = await fetch('/api/cskh/zalo/reconnect', { method: 'POST' });
      const data = await res.json();
      this.renderZaloStatus(data);
    } catch (err) {
      if (body) body.innerHTML = `<div style="color:#fb7185;">❌ ${this.esc(err.message)}</div>`;
    }
  },

  async disconnectZalo() {
    if (!confirm('Ngắt kết nối và xóa phiên đăng nhập Zalo cá nhân hiện tại?')) return;
    this.stopZaloPoll();
    try {
      const res = await fetch('/api/cskh/zalo/disconnect', { method: 'POST' });
      const data = await res.json();
      this.renderZaloStatus(data);
    } catch (err) {
      alert('Lỗi ngắt kết nối Zalo: ' + err.message);
    }
  },

  // ================= PHÂN HẠNG KHÁCH HÀNG & WEB-TO-PRINT =================
  tiersConfig: [],
  tierSystemEnabled: true,

  updateTierToggleUI(enabled) {
    this.tierSystemEnabled = !!enabled;
    const chk = document.getElementById('admin-tier-enabled');
    if (chk) chk.checked = this.tierSystemEnabled;
    const badge = document.getElementById('admin-tier-enabled-badge');
    if (badge) {
      badge.className = this.tierSystemEnabled ? 'badge badge-paid' : 'badge badge-unpaid';
      badge.textContent = this.tierSystemEnabled ? '✅ Đang hiển thị' : '🙈 Đã ẩn (Chưa sử dụng)';
    }
    const tbl = document.getElementById('admin-tiers-table');
    if (tbl) tbl.style.opacity = this.tierSystemEnabled ? '1' : '0.55';
  },

  async toggleTierSystem(enabled) {
    const st = document.getElementById('admin-tiers-status');
    this.updateTierToggleUI(enabled);
    try {
      if (st) st.innerHTML = '<span style="color:var(--primary-light);">⏳ Đang cập nhật trạng thái hiển thị...</span>';
      await this.api('/tiers', 'PUT', { enabled: !!enabled });
      if (st) {
        st.innerHTML = enabled
          ? '<span style="color:var(--accent-green); font-weight:600;">✅ Đã BẬT hiển thị Chính sách phân hạng trên Cổng Đặt In (/portal) và Quản lý Khách hàng.</span>'
          : '<span style="color:var(--accent-amber); font-weight:600;">🙈 Đã ẨN Chính sách phân hạng trên Cổng Đặt In (/portal) và Quản lý Khách hàng. Bạn có thể bật lại bất cứ lúc nào.</span>';
      }
      if (window.App && App.loadCustomers) App.loadCustomers();
    } catch (err) {
      this.updateTierToggleUI(!enabled);
      if (st) st.innerHTML = `<span style="color:var(--accent-rose); font-weight:600;">❌ Lỗi cập nhật: ${this.esc(err.message)}</span>`;
    }
  },

  async loadTiersConfig() {
    const urlEl = document.getElementById('admin-portal-url');
    if (urlEl) urlEl.textContent = `${window.location.origin}/portal`;
    const tbody = document.getElementById('admin-tiers-tbody');
    const st = document.getElementById('admin-tiers-status');
    if (st) st.textContent = '';
    try {
      const data = await this.api('/tiers');
      this.tiersConfig = data.tiers || [];
      this.updateTierToggleUI(data.enabled !== false);
      if (data.portal_delivery) {
        const setV = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        setV('admin-pd-std-text', data.portal_delivery.standard_text || '5 - 6 ngày làm việc');
        setV('admin-pd-std-days', data.portal_delivery.standard_days || 6);
        setV('admin-pd-rush-text', data.portal_delivery.rush_text || 'Trong ngày / 24h');
        setV('admin-pd-rush-days', data.portal_delivery.rush_days || 1);
      }
      if (!tbody) return;
      tbody.innerHTML = this.tiersConfig.map((t, idx) => `
        <tr data-tier-code="${this.esc(t.code)}">
          <td>
            <span class="badge" style="background:${t.color}22; color:${t.color}; border:1px solid ${t.color}55; font-size:12.5px; padding:5px 10px;">
              ${this.esc(t.icon)} ${this.esc(t.name)}
            </span>
            <div style="font-size:11px; color:var(--text-dim); margin-top:3px;">${this.esc(t.code)}</div>
          </td>
          <td>
            <input type="number" class="form-control form-control-sm tier-min-rev" data-idx="${idx}"
              value="${Number(t.min_monthly_revenue) || 0}" min="0" step="500000"
              ${t.code === 'STANDARD' ? 'readonly style="opacity:0.7;"' : ''}>
          </td>
          <td>
            <input type="number" class="form-control form-control-sm tier-discount" data-idx="${idx}"
              value="${Number(t.discount_pct) || 0}" min="0" max="50" step="0.5">
          </td>
          <td>
            <input type="text" class="form-control form-control-sm tier-priority" data-idx="${idx}"
              value="${this.esc(t.priority_label || '')}" placeholder="VD: Ưu tiên cao">
          </td>
          <td>
            <input type="text" class="form-control form-control-sm tier-rush" data-idx="${idx}"
              value="${this.esc(t.rush_slot || '')}" placeholder="VD: Khung giờ in gấp 2h - 4h">
          </td>
        </tr>
      `).join('');
    } catch (err) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="5" style="color:var(--accent-rose); text-align:center;">❌ Lỗi tải cấu hình hạng: ${this.esc(err.message)}</td></tr>`;
    }
  },

  async saveTiersConfig() {
    const st = document.getElementById('admin-tiers-status');
    const rows = Array.from(document.querySelectorAll('#admin-tiers-tbody tr[data-tier-code]'));
    if (!rows.length) return;
    const tiers = rows.map((tr, i) => {
      const base = this.tiersConfig[i] || {};
      return {
        ...base,
        code: tr.dataset.tierCode,
        min_monthly_revenue: Math.max(0, Number(tr.querySelector('.tier-min-rev')?.value) || 0),
        discount_pct: Math.min(50, Math.max(0, Number(tr.querySelector('.tier-discount')?.value) || 0)),
        priority_label: (tr.querySelector('.tier-priority')?.value || '').trim(),
        rush_slot: (tr.querySelector('.tier-rush')?.value || '').trim()
      };
    });
    try {
      if (st) st.innerHTML = '<span style="color:var(--primary-light);">⏳ Đang lưu chính sách phân hạng...</span>';
      const enabled = document.getElementById('admin-tier-enabled')?.checked !== false;
      const data = await this.api('/tiers', 'PUT', { tiers, enabled });
      this.tiersConfig = data.tiers || tiers;
      this.updateTierToggleUI(data.enabled !== false);
      if (st) st.innerHTML = '<span style="color:var(--accent-green); font-weight:600;">✅ Đã lưu chính sách phân hạng thành công! Các đơn Web-to-Print và danh sách Khách hàng sẽ tự động áp dụng ngay.</span>';
      if (window.App && App.loadCustomers) App.loadCustomers();
    } catch (err) {
      if (st) st.innerHTML = `<span style="color:var(--accent-rose); font-weight:600;">❌ Lỗi lưu: ${this.esc(err.message)}</span>`;
    }
  },

  async savePortalDeliveryConfig() {
    const st = document.getElementById('admin-tiers-status');
    const portal_delivery = {
      standard_text: (document.getElementById('admin-pd-std-text')?.value || '').trim() || '5 - 6 ngày làm việc',
      standard_days: Math.max(1, parseInt(document.getElementById('admin-pd-std-days')?.value) || 6),
      rush_text: (document.getElementById('admin-pd-rush-text')?.value || '').trim() || 'Trong ngày / 24h',
      rush_days: Math.max(1, parseInt(document.getElementById('admin-pd-rush-days')?.value) || 1)
    };
    try {
      if (st) st.innerHTML = '<span style="color:var(--primary-light);">⏳ Đang lưu thời gian giao hàng Portal...</span>';
      await this.api('/tiers', 'PUT', { portal_delivery });
      if (st) st.innerHTML = `<span style="color:var(--accent-green); font-weight:600;">✅ Đã lưu thời gian giao hàng Cổng Đặt In! (Tiêu chuẩn: ${this.esc(portal_delivery.standard_text)} • Gấp: ${this.esc(portal_delivery.rush_text)})</span>`;
    } catch (err) {
      if (st) st.innerHTML = `<span style="color:var(--accent-rose); font-weight:600;">❌ Lỗi lưu: ${this.esc(err.message)}</span>`;
    }
  },

  copyPortalUrl() {
    const url = `${window.location.origin}/portal`;
    navigator.clipboard?.writeText(url).then(() => {
      alert(`✅ Đã sao chép link Cổng Đặt In:\n${url}`);
    }).catch(() => {
      prompt('Sao chép link Cổng Đặt In:', url);
    });
  },

  fillFanpageFooterFromCompany() {
    const form = document.getElementById('admin-settings-form');
    if (!form) return;
    const get = n => (form.querySelector(`[name="${n}"]`)?.value || '').trim();
    const name = get('company_name') || 'CÔNG TY TNHH TM DV IN TIA CHỚP';
    const hotline = get('company_hotline');
    const email = get('company_email');
    const website = get('company_website');
    const address = get('company_address');
    const lines = [
      '────────────────────',
      `⚡ ${name}`,
      hotline ? `📞 Hotline / Zalo báo giá nhanh: ${hotline}` : '',
      email ? `📧 Email: ${email}` : '',
      website ? `🌐 Website: ${website}` : '',
      address ? `📍 Địa chỉ: ${address}` : ''
    ].filter(Boolean);
    const ta = document.getElementById('admin-fp-contact-footer');
    if (ta) ta.value = lines.join('\n');
  },

  async testGoogleDrive() {
    const out = document.getElementById('admin-gdrive-test-result');
    if (out) out.innerHTML = '<span style="color:var(--primary-light);">⏳ Đang kiểm tra kết nối Google Drive (nhớ bấm Lưu cài đặt trước nếu vừa đổi JSON)...</span>';
    try {
      const res = await fetch('/api/admin/gdrive/test', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kết nối Google Drive thất bại');
      if (out) out.innerHTML = `<span style="color:#4ade80; font-weight:600;">✅ ${this.esc(data.detail || 'Kết nối thành công!')}</span>`;
    } catch (err) {
      if (out) out.innerHTML = `<span style="color:#fb7185; font-weight:600;">❌ ${this.esc(err.message)}</span>`;
    }
  },

  async loadAutopilotConfig() {
    try {
      const res = await fetch('/api/autopilot/config');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tải cấu hình Autopilot');
      const urlEl = document.getElementById('ap-webhook-url');
      if (urlEl) urlEl.value = `${window.location.origin}/api/webhooks/vietqr`;
      const secEl = document.getElementById('ap-webhook-secret');
      if (secEl) secEl.value = data.vietqr_webhook_secret || '';
      const acEl = document.getElementById('ap-auto-confirm');
      if (acEl) acEl.checked = !!data.autopilot_auto_confirm_on_paid;
      const arEl = document.getElementById('ap-auto-route');
      if (arEl) arEl.checked = !!data.autopilot_auto_route_enabled;
    } catch (err) {
      const fb = document.getElementById('ap-config-feedback');
      if (fb) fb.innerHTML = `<span style="color:var(--accent-rose);">❌ ${this.esc(err.message)}</span>`;
    }
  },

  async saveAutopilotConfig() {
    const fb = document.getElementById('ap-config-feedback');
    try {
      const res = await fetch('/api/autopilot/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vietqr_webhook_secret: document.getElementById('ap-webhook-secret')?.value?.trim() || '',
          autopilot_auto_confirm_on_paid: !!document.getElementById('ap-auto-confirm')?.checked,
          autopilot_auto_route_enabled: !!document.getElementById('ap-auto-route')?.checked
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu cấu hình Autopilot');
      if (fb) fb.innerHTML = '<span style="color:var(--accent-green); font-weight:600;">✅ Đã lưu cấu hình Zero-Touch AI Print Autopilot!</span>';
    } catch (err) {
      if (fb) fb.innerHTML = `<span style="color:var(--accent-rose);">❌ ${this.esc(err.message)}</span>`;
    }
  },

  async simulateVietQrWebhook() {
    const code = document.getElementById('ap-sim-order-code')?.value?.trim();
    const amount = Number(document.getElementById('ap-sim-amount')?.value) || 0;
    const fb = document.getElementById('ap-config-feedback');
    if (!code) {
      alert('Vui lòng nhập mã đơn hàng cần test (VD: WP_... hoặc DH_...)!');
      return;
    }
    if (fb) fb.innerHTML = '<span style="color:var(--primary-light);">⏳ Đang giả lập webhook thanh toán VietQR...</span>';
    try {
      const res = await fetch('/api/autopilot/vietqr/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_code: code, amount })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Giả lập thất bại');
      if (fb) {
        fb.innerHTML = `<span style="color:var(--accent-green); font-weight:600;">✅ Gạch nợ tự động thành công đơn ${this.esc(data.order_code)}! Trạng thái TT: ${this.esc(data.payment_status)} • Trạng thái đơn: ${this.esc(data.order_status)}</span>`;
      }
    } catch (err) {
      if (fb) fb.innerHTML = `<span style="color:var(--accent-rose);">❌ ${this.esc(err.message)}</span>`;
    }
  }
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => Admin.init());
else Admin.init();
