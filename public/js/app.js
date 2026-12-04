/**
 * TIA CHỚP ERP - FRONTEND CORE CONTROLLER
 * Quản lý toàn diện: Dashboard, Pricing Engine, Orders, Suppliers, CRM, Finance, RBAC
 */

const App = {
  // State
  state: {
    activeTab: 'dashboard',
    currentRole: 'ADMIN',
    theme: 'dark',
    customers: [],
    suppliers: [],
    orders: [],
    settings: {}, // Cấu hình công ty (hotline, tên cty...)
    supplierJobs: [], // Cache danh sách lệnh in của xưởng
    supplierJobsView: 'grouped', // 'grouped' hoặc 'flat'
    selectedJobIds: new Set(), // Danh sách ID các lệnh in được chọn để gán/gửi xưởng hàng loạt
    ordersViewMode: localStorage.getItem('orders_view_mode') || 'cards', // 'cards' (Thẻ Thông Minh) hoặc 'table' (Bảng chi tiết)
    filters: {
      status: 'ALL',
      type: null,
      alert: null,
      customer_id: '',
      q: ''
    },
    currentPricingCalc: null,
    multiPricingCart: [], // Giỏ tính giá nhiều món
    orderModalMode: 'CREATE',
    currentActiveOrderId: null,
    editingOrder: null,
    editingOrderId: null
  },

  // Menu (tab) được phép truy cập theo vai trò
  ROLE_TABS: {
    ADMIN: ['dashboard', 'pricing', 'orders', 'suppliers', 'customers', 'cskh', 'finance', 'management', 'admin'],
    SALES: ['dashboard', 'pricing', 'orders', 'customers', 'cskh'],
    ACCOUNTANT: ['dashboard', 'orders', 'customers', 'finance', 'management'],
    COORDINATOR: ['dashboard', 'orders', 'suppliers']
  },

  ROLE_LABELS: {
    ADMIN: 'Giám Đốc (Admin)',
    SALES: 'Nhân Viên Sales',
    ACCOUNTANT: 'Kế Toán (Finance)',
    COORDINATOR: 'Điều Phối Xưởng'
  },

  canAccessTab(tabId, role = this.state.currentRole) {
    return (this.ROLE_TABS[role] || []).includes(tabId);
  },

  // Ẩn/hiện menu sidebar theo vai trò
  applyMenuPermissions(role) {
    document.querySelectorAll('#main-nav .nav-item').forEach(item => {
      item.style.display = this.canAccessTab(item.getAttribute('data-tab'), role) ? '' : 'none';
    });
    if (!this.canAccessTab(this.state.activeTab, role)) this.switchTab('dashboard');
    const chkBtn = document.getElementById('btn-save-price-check');
    if (chkBtn) chkBtn.style.display = role === 'ADMIN' ? '' : 'none';
  },

  // Khởi tạo ứng dụng — được gọi bởi auth.js sau khi đăng nhập thành công
  init(user) {
    console.log('⚡ Tia Chớp ERP Frontend initializing...', user?.username);
    if (user) {
      this.state.currentRole = user.role || 'ADMIN';
      this.state.currentUser = user;
      const name = user.full_name || user.username || 'Admin';
      const nameEl = document.getElementById('user-display-name');
      if (nameEl) nameEl.textContent = name;
      const avatarEl = document.getElementById('user-avatar');
      if (avatarEl) avatarEl.textContent = name.slice(0, 2).toUpperCase();
      const roleEl = document.getElementById('role-selector');
      if (roleEl) roleEl.value = user.role || 'ADMIN';
      const roleLbl = document.getElementById('user-role-label');
      if (roleLbl) roleLbl.textContent = this.ROLE_LABELS[user.role] || user.role;
      // Chỉ Admin mới được dùng bộ chuyển vai trò (xem thử giao diện)
      const switcher = document.querySelector('.role-switcher-container');
      if (switcher) switcher.style.display = user.role === 'ADMIN' ? '' : 'none';
      this.applyMenuPermissions(user.role);
      document.querySelectorAll('.rbac-admin-coord').forEach(el => {
        el.style.display = ['ADMIN', 'COORDINATOR'].includes(user.role) ? '' : 'none';
      });
      document.querySelectorAll('.rbac-admin-only').forEach(el => {
        el.style.display = (user.role === 'ADMIN') ? '' : 'none';
      });
      const offVariantLabel = document.getElementById('label-off-variant');
      if (offVariantLabel) {
        offVariantLabel.textContent = (user.role === 'ADMIN') ? 'Giấy / Biến thể (bảng giá In Thành Danh)' : 'Giấy / Biến thể sản phẩm';
      }
    }
    this.bindEvents();
    this.setupShortcuts();
    this.loadInitialData();
    this.setupPricingListeners();
  },

  // ==========================================
  // EVENT LISTENERS & NAVIGATION
  // ==========================================
  bindEvents() {
    // Navigation items
    document.querySelectorAll('#main-nav .nav-item').forEach(item => {
      item.addEventListener('click', (e) => {
        e.preventDefault();
        const tab = item.getAttribute('data-tab');
        this.switchTab(tab);
      });
    });

    // RBAC Switcher
    const roleSelector = document.getElementById('role-selector');
    if (roleSelector) {
      roleSelector.addEventListener('change', (e) => {
        this.setRole(e.target.value);
      });
    }

    // Theme Toggle
    const themeBtn = document.getElementById('theme-toggle-btn');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        this.toggleTheme();
      });
    }

    // Global Search
    const searchInput = document.getElementById('global-search-input');
    if (searchInput) {
      let debounceTimeout;
      searchInput.addEventListener('input', (e) => {
        clearTimeout(debounceTimeout);
        debounceTimeout = setTimeout(() => {
          this.state.filters.q = e.target.value.trim();
          this.loadOrders();
        }, 300);
      });
    }

    // Quick buttons
    const btnQuickOrder = document.getElementById('btn-quick-new-order');
    if (btnQuickOrder) btnQuickOrder.addEventListener('click', () => this.openNewOrderModal());

    const btnQuickPricing = document.getElementById('btn-quick-pricing');
    if (btnQuickPricing) btnQuickPricing.addEventListener('click', () => this.switchTab('pricing'));

    // Filter Buttons in Orders Tab
    document.querySelectorAll('#tab-orders .filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#tab-orders .filter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        const statusFilter = btn.getAttribute('data-filter-status');
        const typeFilter = btn.getAttribute('data-filter-type');
        const alertFilter = btn.getAttribute('data-filter-alert');

        if (alertFilter) {
          this.state.filters.alert = alertFilter;
          this.state.filters.status = 'ALL';
          this.state.filters.type = null;
        } else if (statusFilter) {
          this.state.filters.status = statusFilter;
          this.state.filters.type = null;
          this.state.filters.alert = null;
        } else if (typeFilter) {
          this.state.filters.type = typeFilter;
          this.state.filters.status = 'ALL';
          this.state.filters.alert = null;
        }

        this.loadOrders();
      });
    });

    // Apply Pricing result to Order
    const btnApplyOrder = document.getElementById('btn-apply-to-order');
    if (btnApplyOrder) {
      btnApplyOrder.addEventListener('click', () => this.transferPricingToOrder());
    }
  },

  // Bắt phím tắt nhanh
  setupShortcuts() {
    window.addEventListener('keydown', (e) => {
      // Bỏ qua nếu đang gõ trong input/textarea
      const tag = e.target.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        if (e.key === 'Escape') this.closeModals();
        return;
      }

      if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        this.openNewOrderModal();
      } else if (e.key.toLowerCase() === 'p') {
        e.preventDefault();
        this.switchTab('pricing');
      } else if (e.key.toLowerCase() === 'd') {
        e.preventDefault();
        this.switchTab('dashboard');
      } else if (e.key === '/') {
        e.preventDefault();
        const search = document.getElementById('global-search-input');
        if (search) search.focus();
      } else if (e.key === 'Escape') {
        this.closeModals();
      }
    });
  },

  // Chuyển Tab
  switchTab(tabId) {
    if (!this.canAccessTab(tabId)) tabId = 'dashboard';
    this.state.activeTab = tabId;

    // Cập nhật nav active
    document.querySelectorAll('#main-nav .nav-item').forEach(item => {
      item.classList.toggle('active', item.getAttribute('data-tab') === tabId);
    });

    // Cập nhật tab view active
    document.querySelectorAll('.tab-view').forEach(view => {
      view.classList.toggle('active', view.id === `tab-${tabId}`);
    });

    // Cập nhật tiêu đề trang
    const titles = {
      dashboard: 'Tổng Quan Doanh Nghiệp',
      pricing: 'Công Cụ Tính Giá & Bình Bài (30 Giây)',
      orders: 'Quản Lý Báo Giá & Đơn Hàng',
      suppliers: 'Xưởng In Gia Công & SRM',
      customers: 'Quản Lý Khách Hàng (CRM)',
      cskh: 'Chăm Sóc Khách Hàng Đa Kênh & Trợ Lý AI',
      finance: 'Dòng Tiền, Sổ Công Nợ & Thuế',
      management: 'Báo Cáo Quản Trị & Chỉ Số Điều Hành (BI Analytics)',
      admin: 'Quản Trị Hệ Thống'
    };
    const titleEl = document.getElementById('page-title');
    if (titleEl) titleEl.textContent = titles[tabId] || 'Tia Chớp ERP';

    // Refresh dữ liệu theo tab
    if (tabId === 'dashboard') this.loadDashboard();
    if (tabId === 'pricing') {
      this.refreshPaperDropdowns();
      this.triggerPricingCalculation();
    }
    if (tabId === 'orders') {
      // Reset filter về ALL khi chuyển sang tab orders để đảm bảo thấy đủ đơn hàng
      this.state.filters.status = 'ALL';
      this.state.filters.type = null;
      this.state.filters.alert = null;
      this.state.filters.customer_id = '';
      this.state.filters.q = '';
      // Đồng bộ UI filter button
      document.querySelectorAll('#tab-orders .filter-btn').forEach(b => b.classList.remove('active'));
      const allBtn = document.querySelector('#tab-orders .filter-btn[data-filter-status="ALL"]');
      if (allBtn) allBtn.classList.add('active');
      const custSel = document.getElementById('orders-filter-customer');
      if (custSel) custSel.value = '';
      const searchInput = document.getElementById('global-search-input');
      if (searchInput) searchInput.value = '';
      this.populateOrdersCustomerFilter();
      this.loadOrders();
    }
    if (tabId === 'pricing') this.triggerPricingCalculation();
    if (tabId === 'suppliers') this.loadSuppliers();
    if (tabId === 'customers') this.loadCustomers();
    if (tabId === 'cskh') this.loadCSKHConversations();
    if (tabId === 'finance') { this.loadFinance(); if (window.Reports) Reports.init(); }
    if (tabId === 'management' && window.Management) Management.init();
    if (tabId === 'admin' && window.Admin) Admin.load();
  },

  // Phân quyền RBAC Switcher
  setRole(role) {
    this.state.currentRole = role;
    const roleLabels = {
      ADMIN: 'Giám Đốc (Admin)',
      SALES: 'Nhân Viên Sales',
      ACCOUNTANT: 'Kế Toán (Finance)',
      COORDINATOR: 'Điều Phối Xưởng'
    };

    const labelEl = document.getElementById('user-role-label');
    if (labelEl) labelEl.textContent = roleLabels[role] || role;

    // Ẩn/Hiện các cột và dữ liệu nhạy cảm
    const costElements = document.querySelectorAll('.col-cost-profit');
    const isSales = (role === 'SALES');

    costElements.forEach(el => {
      if (isSales) {
        el.style.display = 'none';
      } else {
        el.style.display = '';
      }
    });

    const statProfitCard = document.getElementById('card-stat-profit');
    this.applyMenuPermissions(role);
    if (statProfitCard) {
      statProfitCard.style.display = isSales ? 'none' : '';
    }

    // Ẩn/hiện nút Import/Export theo phân quyền
    document.querySelectorAll('.rbac-admin-coord').forEach(el => {
      el.style.display = ['ADMIN', 'COORDINATOR'].includes(role) ? '' : 'none';
    });
    // Ẩn/hiện các phần chỉ dành riêng cho Admin (thông tin xưởng gia công dự kiến)
    const isAdmin = (role === 'ADMIN');
    document.querySelectorAll('.rbac-admin-only').forEach(el => {
      el.style.display = isAdmin ? '' : 'none';
    });
    const offVariantLabel = document.getElementById('label-off-variant');
    if (offVariantLabel) {
      offVariantLabel.textContent = isAdmin ? 'Giấy / Biến thể (bảng giá In Thành Danh)' : 'Giấy / Biến thể sản phẩm';
    }

    // Ẩn cột Tiến Độ Xưởng In với Sales
    const workshopCol = document.getElementById('dashboard-workshop-col');
    if (workshopCol) workshopCol.style.display = isSales ? 'none' : '';
    // Ẩn card KPI "Đơn Đang In ở Xưởng"
    const producingCard = document.getElementById('card-stat-producing');
    if (producingCard) producingCard.style.display = isSales ? 'none' : '';
    // Điều chỉnh grid dashboard: Sales chỉ hiện 1 cột, Admin hiện 2 cột
    const dashGrid = document.getElementById('dashboard-main-grid') || workshopCol?.parentElement;
    if (dashGrid) dashGrid.style.gridTemplateColumns = isSales ? '1fr' : 'minmax(0, 1.8fr) minmax(320px, 1.2fr)';

    // Refresh views to apply masking
    if (this.state.activeTab === 'orders') this.renderOrdersTable();
    if (this.state.activeTab === 'dashboard') this.loadDashboard();
    if (this.state.activeTab === 'pricing') this.triggerPricingCalculation();
  },

  // Toggle Theme
  toggleTheme() {
    this.state.theme = this.state.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', this.state.theme);
    const themeBtn = document.getElementById('theme-toggle-btn');
    if (themeBtn) themeBtn.textContent = this.state.theme === 'dark' ? '🌙' : '☀️';
  },

  // ==========================================
  // LOAD DỮ LIỆU BAN ĐẦU
  // ==========================================
  async loadInitialData() {
    try {
      await Promise.all([
        this.loadSettings(),
        this.loadCustomers(),
        this.loadSuppliers(),
        this.loadDashboard()
      ]);
    } catch (err) {
      console.error('Error loading initial data:', err);
    }
  },

  async loadSettings() {
    try {
      const res = await fetch('/api/settings');
      if (res.ok) {
        this.state.settings = await res.json();
        // Luôn đồng bộ với window.Admin.settings để các hàm in ấn và preview dùng chung
        if (window.Admin) {
          window.Admin.settings = { ...this.state.settings };
        }
      }
    } catch (e) {
      console.error('Error loading settings:', e);
    }
  },

  async getPrintSettings() {
    // Nếu chưa có settings hoặc thiếu các trường cơ bản, tự động fetch lại từ server
    if (!this.state.settings || !this.state.settings.company_name) {
      await this.loadSettings();
    }
    const S = this.state.settings || (window.Admin && Admin.settings) || {};
    if (window.Admin && !Admin.settings?.company_name) {
      window.Admin.settings = { ...S };
    }
    return S;
  },

  // ==========================================
  // 1. DASHBOARD
  // ==========================================
  async loadDashboard() {
    try {
      const res = await fetch('/api/stats');
      const data = await res.json();

      // Stats KPI
      document.getElementById('stat-revenue').textContent = this.formatCurrency(data.summary.total_revenue);
      document.getElementById('stat-orders-sub').textContent = `${data.summary.total_orders} đơn hàng chốt in`;

      document.getElementById('stat-profit').textContent = this.formatCurrency(data.summary.total_profit);
      const margin = data.summary.total_revenue > 0 ? Math.round((data.summary.total_profit / data.summary.total_revenue) * 100) : 0;
      document.getElementById('stat-margin-sub').textContent = `Biên lợi nhuận gộp ~${margin}%`;

      document.getElementById('stat-debt').textContent = this.formatCurrency(data.summary.total_receivable_debt);
      document.getElementById('stat-producing-count').textContent = data.summary.in_production_count;

      // Cập nhật các chỉ số cảnh báo điều hành
      const uncompletedEl = document.getElementById('alert-uncompleted-count');
      if (uncompletedEl) uncompletedEl.textContent = data.summary.uncompleted_orders_count || 0;

      const undeliveredEl = document.getElementById('alert-undelivered-count');
      if (undeliveredEl) undeliveredEl.textContent = data.summary.undelivered_orders_count || 0;

      const unpaidEl = document.getElementById('alert-unpaid-count');
      if (unpaidEl) unpaidEl.textContent = data.summary.unpaid_orders_count || 0;

      const unpaidAmtEl = document.getElementById('alert-unpaid-amount');
      if (unpaidAmtEl) unpaidAmtEl.textContent = this.formatCurrency(data.summary.total_receivable_debt || 0);

      // Badge count
      const badgeCount = document.getElementById('badge-orders-count');
      if (badgeCount) badgeCount.textContent = data.summary.total_orders;

      // Cashflow
      document.getElementById('dash-cashflow-in').textContent = this.formatCurrency(data.cashflow.total_income);
      document.getElementById('dash-cashflow-out').textContent = this.formatCurrency(data.cashflow.total_expense);

      // Render recent orders
      this.renderDashboardRecentOrders(data.recentOrders);

      // Render suppliers load
      this.renderDashboardSuppliersLoad(data.suppliersLoad);

      // Ẩn cột Xưởng In với SALES
      const isSales = (this.state.currentRole === 'SALES');
      const workshopCol = document.getElementById('dashboard-workshop-col');
      if (workshopCol) workshopCol.style.display = isSales ? 'none' : '';
      const producingCard = document.getElementById('card-stat-producing');
      if (producingCard) producingCard.style.display = isSales ? 'none' : '';
      const dashGrid = document.getElementById('dashboard-main-grid') || workshopCol?.parentElement;
      if (dashGrid) dashGrid.style.gridTemplateColumns = isSales ? '1fr' : 'minmax(0, 1.8fr) minmax(320px, 1.2fr)';
    } catch (err) {
      console.error('Error loading dashboard:', err);
    }
  },

  renderDashboardRecentOrders(orders) {
    const tbody = document.querySelector('#dashboard-recent-orders-table tbody');
    if (!tbody) return;

    if (!orders || orders.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color: var(--text-muted);">Chưa có đơn hàng nào</td></tr>`;
      return;
    }

    const isSales = (this.state.currentRole === 'SALES');

    // Cập nhật header bảng
    document.querySelectorAll('#dashboard-recent-orders-table th.col-cost-profit').forEach(th => {
      th.style.display = isSales ? 'none' : '';
    });

    tbody.innerHTML = orders.map(o => `
      <tr>
        <td><strong>${o.code}</strong></td>
        <td>
          <div style="font-weight:600;">${o.customer_name}</div>
          <div style="font-size:11px; color:var(--text-dim);">${o.customer_code}</div>
        </td>
        <td style="font-weight:700; color:var(--primary-light);">${this.formatCurrency(o.total_selling)}</td>
        <td class="col-cost-profit" style="${isSales ? 'display:none;' : ''} color:var(--accent-green); font-weight:600;">
          ${this.formatCurrency(o.gross_profit)}
        </td>
        <td>${this.renderStatusBadge(o.status)}</td>
        <td>
          <button class="btn btn-secondary btn-sm" onclick="App.viewOrderDetails('${o.id}')">Xem</button>
        </td>
      </tr>
    `).join('');
  },

  // Xem chi tiết đơn hàng từ Dashboard -> chuyển sang tab Orders và highlight đơn đó
  async viewOrderDetails(orderId) {
    // 1. Chuyển sang tab orders (sẽ tự gọi loadOrders)
    this.switchTab('orders');

    // 2. Chờ loadOrders hoàn thành rồi scroll + highlight
    try {
      await this.loadOrders();
    } catch (e) { /* ignore, đã load xong từ switchTab */ }

    // 3. Tìm row chứa đơn hàng đó và highlight
    const tbody = document.getElementById('orders-table-tbody');
    if (!tbody) return;

    // Tìm tất cả nút trong tbody, lấy row có onclick chứa orderId
    let targetRow = null;
    const rows = tbody.querySelectorAll('tr');
    rows.forEach(row => {
      const btns = row.querySelectorAll('button[onclick]');
      btns.forEach(btn => {
        if (btn.getAttribute('onclick') && btn.getAttribute('onclick').includes(orderId)) {
          targetRow = row;
        }
      });
      // Thêm kiểm tra qua select (changeOrderStatus cũng có orderId)
      const selects = row.querySelectorAll('select[onchange]');
      selects.forEach(sel => {
        if (sel.getAttribute('onchange') && sel.getAttribute('onchange').includes(orderId)) {
          targetRow = row;
        }
      });
    });

    if (targetRow) {
      // Scroll mượt đến row
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });

      // Highlight animation
      targetRow.style.transition = 'background 0.3s ease';
      targetRow.style.background = 'rgba(56, 189, 248, 0.18)';
      targetRow.style.boxShadow = '0 0 0 2px var(--primary-light)';
      setTimeout(() => {
        targetRow.style.background = '';
        targetRow.style.boxShadow = '';
      }, 2500);
    }
  },

  renderDashboardSuppliersLoad(suppliers) {
    const container = document.getElementById('dashboard-suppliers-list');
    if (!container) return;

    if (!suppliers || suppliers.length === 0) {
      container.innerHTML = `<div style="text-align:center; padding:16px; color:var(--text-muted); font-size:12px;">Chưa có dữ liệu xưởng in</div>`;
      return;
    }

    container.innerHTML = suppliers.map(s => `
      <div style="display:flex; justify-content:space-between; align-items:center; background:var(--bg-elevated); padding:10px 14px; border-radius:var(--radius-md); gap:12px;">
        <div style="flex:1; min-width:0;">
          <div style="font-weight:600; font-size:13px; color:var(--text-main); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${s.name}">${s.name}</div>
          <div style="font-size:11px; color:var(--text-dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${s.specialties || ''}">${s.specialties || 'Gia công in'}</div>
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
          <span style="font-size:11.5px; color:var(--text-muted);">${s.active_jobs || 0} việc</span>
          <span class="badge ${s.active_jobs > 0 ? 'badge-producing' : 'badge-draft'}" style="font-size:10.5px; padding:2px 8px;">
            ${s.active_jobs > 0 ? 'Đang In' : 'Rảnh'}
          </span>
        </div>
      </div>
    `).join('');
  },

  // ==========================================
  // 2. PRICING & IMPOSITION ENGINE
  // ==========================================
  setupPricingListeners() {
    this.state.pricingGroup = this.state.pricingGroup || 'DIGITAL';
    const card = document.querySelector('#tab-pricing .calculator-card');
    if (!card) return;

    let timer = null;
    const trigger = () => { clearTimeout(timer); timer = setTimeout(() => this.triggerPricingCalculation(), 150); };

    document.querySelectorAll('[data-pricing-group]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.state.erpCalcAutoCompare = false;
        this.state.erpMarginManual = false;
        this.setPricingGroup(btn.dataset.pricingGroup);
      });
    });

    document.getElementById('calc-preset').addEventListener('change', (e) => {
      this.state.erpMarginManual = false;
      const p = this.pricingPresets[this.state.pricingGroup].find(x => x.key === e.target.value);
      if (p) this.applyPricingPreset(p);
      this.updateErpSpecSummary();
      trigger();
    });

    card.querySelectorAll('input, select').forEach(el => {
      if (el.id === 'calc-preset') return;
      el.addEventListener(el.type === 'number' || el.type === 'range' ? 'input' : 'change', () => {
        if (el.id === 'calc-doc-size' || el.id === 'calc-doc-ruot-print') {
          this.updateDocRuotPriceTag();
        }
        if (el.id === 'calc-margin-slider') {
          this.state.erpMarginManual = true;
        }
        this.updateErpSpecSummary();
        trigger();
      });
    });

    document.getElementById('calc-margin-slider').addEventListener('input', (e) => {
      document.getElementById('margin-slider-value').textContent = `${e.target.value}%`;
    });

    this.state.erpCalcSpeed = 'standard';
    this.selectErpProductCard('flyer_a5');
    this.updateDocRuotPriceTag();
    this.loadPresetsFromApi();
  },

  async loadPresetsFromApi() {
    try {
      const res = await fetch('/api/presets');
      if (!res.ok) return;
      const apiPresets = await res.json();
      if (!apiPresets || !apiPresets.length) return;

      const grouped = { DIGITAL: [], OFFSET: [], LARGE_FORMAT: [], DOCUMENT_SPIRAL: [] };
      apiPresets.forEach(p => {
        if (!grouped[p.group_type]) grouped[p.group_type] = [];
        const cfg = p.config || {};
        grouped[p.group_type].push({
          key: p.code,
          name: p.name,
          w: p.width,
          h: p.height,
          qty: p.quantity,
          unit: p.unit,
          pcs: p.pcs_per_unit || 1,
          paper: cfg.paper,
          sides: cfg.printSides,
          lam: cfg.lamination,
          fin: cfg.finishing || [],
          table: cfg.table,
          variants: cfg.variants || (cfg.table ? [cfg.def || 'C150'] : []),
          def: cfg.def,
          material: cfg.material,
          size: cfg.size,
          pages: cfg.pages,
          ruotPrint: cfg.ruotPrint,
          bindingPackage: cfg.bindingPackage,
          frontPrint: cfg.frontPrint,
          backPrint: cfg.backPrint,
          custom: false
        });
      });

      ['DIGITAL', 'OFFSET', 'LARGE_FORMAT', 'DOCUMENT_SPIRAL'].forEach(g => {
        if (grouped[g] && grouped[g].length > 0) {
          grouped[g].push({ key: 'CUSTOM', name: '⚡ Tùy chỉnh tự do kích thước & quy cách', custom: true });
          this.pricingPresets[g] = grouped[g];
        }
      });

      // Render lại danh sách preset cho nhóm hiện tại
      const group = this.state.pricingGroup;
      const presets = this.pricingPresets[group] || [];
      const sel = document.getElementById('calc-preset');
      if (sel) {
        const curVal = sel.value;
        sel.innerHTML = presets.map(p => `<option value="${p.key}">${p.name}</option>`).join('');
        if (presets.some(p => p.key === curVal)) {
          sel.value = curVal;
        } else if (presets.length) {
          this.applyPricingPreset(presets[0]);
          this.triggerPricingCalculation();
        }
      }
    } catch (e) {
      console.warn('Lỗi khi nạp presets động từ API:', e);
    }
  },

  openSaveAsPresetModal() {
    const g = this.state.pricingGroup;
    const w = document.getElementById('calc-width')?.value || '';
    const h = document.getElementById('calc-height')?.value || '';
    const defName = `${this.state.pricingProductName || 'Sản phẩm mới'} (${w}x${h}mm)`;
    
    document.getElementById('quick-preset-name').value = defName;
    document.getElementById('quick-preset-code').value = '';
    document.getElementById('quick-preset-unit').value = this.state.pricingUnit || 'cái';
    document.getElementById('quick-preset-desc').value = '';
    document.getElementById('modal-save-as-preset').classList.add('active');
  },

  async saveCurrentCalculationAsPreset() {
    const name = document.getElementById('quick-preset-name').value.trim();
    if (!name) return alert('Vui lòng nhập tên sản phẩm mẫu!');

    const code = document.getElementById('quick-preset-code').value.trim();
    const unit = document.getElementById('quick-preset-unit').value.trim() || 'cái';
    const description = document.getElementById('quick-preset-desc').value.trim();

    const g = this.state.pricingGroup;
    const v = (id) => document.getElementById(id)?.value;
    const fields = document.querySelector(`.pricing-group-fields[data-group="${g}"]`);
    const finishing = [...fields.querySelectorAll('input[type="checkbox"][value]:checked')].map(c => c.value);

    const config = {};
    const width = parseFloat(v('calc-width')) || 0;
    const height = parseFloat(v('calc-height')) || 0;
    const quantity = parseInt(v('calc-quantity')) || 1;
    let pcs_per_unit = 1;

    if (g === 'DIGITAL') {
      pcs_per_unit = parseInt(v('calc-pcs-per-unit')) || 1;
      config.sheetSize = v('calc-dig-sheet');
      config.paper = v('calc-dig-paper');
      config.printSides = parseInt(v('calc-dig-sides')) || 2;
      config.lamination = v('calc-dig-lam');
      config.finishing = finishing;
    } else if (g === 'OFFSET') {
      const presetSel = document.getElementById('calc-preset')?.value;
      const curPreset = (this.pricingPresets.OFFSET || []).find(p => p.key === presetSel);
      if (curPreset && curPreset.table) {
        config.table = curPreset.table;
        config.def = v('calc-off-variant');
      } else {
        config.sheetSize = v('calc-off-sheet');
        config.paperType = v('calc-off-paper');
        config.gsm = parseFloat(v('calc-off-gsm'));
        config.colorsFront = parseInt(v('calc-off-cf'));
        config.colorsBack = parseInt(v('calc-off-cb'));
        config.lamination = v('calc-off-lam');
      }
    } else if (g === 'LARGE_FORMAT') {
      config.material = v('calc-lf-material');
      config.finishing = finishing;
    } else if (g === 'DOCUMENT_SPIRAL') {
      config.size = v('calc-doc-size') || 'A5';
      config.pages = parseInt(v('calc-doc-pages')) || 160;
      config.ruotPrint = v('calc-doc-ruot-print');
      config.bindingPackage = v('calc-doc-binding-package');
      config.frontPrint = v('calc-doc-front-print');
      config.backPrint = v('calc-doc-back-print');
    }

    const payload = {
      group_type: g,
      code,
      name,
      description,
      unit,
      width,
      height,
      quantity,
      pcs_per_unit,
      config
    };

    try {
      const res = await fetch('/api/presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi khi lưu mẫu');

      alert('✅ Đã lưu thành công sản phẩm mẫu mới vào hệ thống!');
      this.closeModals();
      await this.loadPresetsFromApi();
      if (window.Admin && window.Admin.loadPresets) {
        window.Admin.loadPresets();
      }
    } catch (e) {
      alert('Lỗi: ' + e.message);
    }
  },

  // Cập nhật tag đơn giá in ruột hiển thị trực quan ngay trên form nhập liệu
  updateDocRuotPriceTag() {
    const tag = document.getElementById('doc-ruot-price-tag');
    if (!tag) return;
    const size = (document.getElementById('calc-doc-size')?.value || 'A5').toUpperCase();
    const ruotPrint = (document.getElementById('calc-doc-ruot-print')?.value || '').toLowerCase();
    const isColor = ruotPrint.includes('màu');
    const is2S = ruotPrint.includes('2 mặt');

    let priceText = '350 đ/tờ';
    if (!isColor) {
      if (size === 'A5') priceText = is2S ? '200 đ/tờ' : '225 đ/tờ';
      else if (size === 'A3') priceText = is2S ? '700 đ/tờ' : '500 đ/tờ';
      else priceText = is2S ? '350 đ/tờ' : '250 đ/tờ'; // A4
    } else {
      if (size === 'A5') priceText = is2S ? '1.500 đ/tờ' : '1.000 đ/tờ';
      else if (size === 'A3') priceText = is2S ? '5.000 đ/tờ' : '3.500 đ/tờ';
      else priceText = is2S ? '2.800 đ/tờ' : '1.800 đ/tờ'; // A4
    }
    tag.textContent = `${priceText} (${size})`;
  },

  // Sản phẩm mẫu theo 3 nhóm (kích thước mm)
  pricingPresets: {
    DIGITAL: [
      { key: 'NAMECARD', name: 'Name card 9 x 5.4 cm (hộp 100 con)', w: 90, h: 54, qty: 5, pcs: 100, unit: 'hộp', paper: 'C300', lam: 'MATTE_2S' },
      { key: 'FLYER_A5', name: 'Tờ rơi A5', w: 148, h: 210, qty: 500, pcs: 1, unit: 'tờ', paper: 'C150' },
      { key: 'FLYER_A4', name: 'Tờ rơi / tài liệu A4', w: 210, h: 297, qty: 200, pcs: 1, unit: 'tờ', paper: 'C150' },
      { key: 'A3', name: 'Poster / tài liệu A3', w: 297, h: 420, qty: 50, pcs: 1, unit: 'tờ', paper: 'C200' },
      { key: 'MENU_A4', name: 'Menu A4 cán màng', w: 210, h: 297, qty: 30, pcs: 1, unit: 'tờ', paper: 'C300', lam: 'MATTE_2S' },
      { key: 'VOUCHER', name: 'Voucher 7 x 15 cm', w: 70, h: 150, qty: 500, pcs: 1, unit: 'phiếu', paper: 'C250' },
      { key: 'DECAL_LABEL', name: 'Tem nhãn decal 5 x 5 cm', w: 50, h: 50, qty: 1000, pcs: 1, unit: 'con', paper: 'DECAL', sides: 1, fin: ['DIE_CUT_DEMI'] },
      { key: 'CUSTOM', name: 'Kích thước tùy chỉnh', custom: true }
    ],
    OFFSET: [
      { key: 'FLYER_A5', table: 'FLYER_A5', name: 'Tờ rơi A5 (14.8x20.5cm) in 2 mặt', w: 148, h: 205, qty: 1000, unit: 'tờ', variants: ['C100', 'C150', 'C200', 'C300'], def: 'C150' },
      { key: 'FLYER_A4', table: 'FLYER_A4', name: 'Tờ rơi / Brochure A4 (20.5x29.3cm) in 2 mặt', w: 205, h: 293, qty: 1000, unit: 'tờ', variants: ['C100', 'C150', 'C200', 'C300'], def: 'C150' },
      { key: 'NAMECARD', table: 'NAMECARD', name: 'Namecard C300 cán mờ 2 mặt (hộp 100 cái)', w: 90, h: 54, qty: 5, unit: 'hộp', variants: ['C300'] },
      { key: 'FOLDER', table: 'FOLDER', name: 'Folder / Bìa hồ sơ 22x31x7 cm', w: 220, h: 310, qty: 500, unit: 'cái', variants: ['C300'] },
      { key: 'ENVELOPE_S', table: 'ENVELOPE_S', name: 'Bao thư nhỏ 12 x 22 cm', w: 120, h: 220, qty: 1000, unit: 'cái', variants: ['F100', 'F120'], def: 'F100' },
      { key: 'ENVELOPE_M', table: 'ENVELOPE_M', name: 'Bao thư trung 17 x 23 cm', w: 170, h: 230, qty: 1000, unit: 'cái', variants: ['F100', 'F120'], def: 'F100' },
      { key: 'ENVELOPE_L', table: 'ENVELOPE_L', name: 'Bao thư lớn A4 25 x 34 cm', w: 250, h: 340, qty: 1000, unit: 'cái', variants: ['F100', 'F120'], def: 'F100' },
      { key: 'LETTERHEAD', table: 'LETTERHEAD', name: 'Tiêu đề thư A4 in 1 mặt', w: 210, h: 297, qty: 1000, unit: 'tờ', variants: ['F100', 'F120'], def: 'F100' },
      { key: 'CATALOGUE', table: 'CATALOGUE', name: 'Catalogue A4 bấm ghim (8 - 52 trang)', w: 210, h: 297, qty: 500, unit: 'cuốn', variants: ['P8', 'P12', 'P16', 'P20', 'P24', 'P28', 'P32', 'P36', 'P40', 'P44', 'P48', 'P52'], def: 'P16' },
      { key: 'VOUCHER', table: 'VOUCHER', name: 'Voucher C300 cán mờ (3 kích thước)', w: 54, h: 182, qty: 1000, unit: 'cái', variants: ['5.4x18.2cm', '7x16cm', '9x20cm'], def: '5.4x18.2cm' },
      { key: 'TAG', table: 'TAG', name: 'Tag treo C300 cán mờ đục 1 lỗ (3 kích thước)', w: 45, h: 45, qty: 1000, unit: 'cái', variants: ['45x45mm', '27x90mm', '54x90mm'], def: '45x45mm' },
      { key: 'RED_ENVELOPE', table: 'RED_ENVELOPE', name: 'Bao lì xì C150 (8 x 16 nắp 2.5 cm)', w: 80, h: 160, qty: 1000, unit: 'cái', variants: ['NO_LAM', 'LAM'], def: 'NO_LAM' },
      { key: 'CUSTOM', name: 'Kích thước tùy chỉnh (tính theo công thức kẽm/giấy)', custom: true }
    ],
    LARGE_FORMAT: [
      { key: 'BANNER', name: 'Băng rôn bạt 0.8 x 5 m', w: 5000, h: 800, qty: 2, unit: 'tấm', material: 'HIFLEX', fin: ['EYELET', 'HEM'] },
      { key: 'BILLBOARD', name: 'Bạt pano 3 x 6 m', w: 6000, h: 3000, qty: 1, unit: 'tấm', material: 'HIFLEX', fin: ['EYELET', 'HEM'] },
      { key: 'STANDEE', name: 'Standee PP 0.6 x 1.6 m', w: 600, h: 1600, qty: 2, unit: 'bộ', material: 'PP', fin: ['LAMINATE', 'STANDEE'] },
      { key: 'POSTER', name: 'Poster A1 (594 x 841)', w: 594, h: 841, qty: 5, unit: 'tấm', material: 'POSTER' },
      { key: 'DECAL_GLASS', name: 'Decal dán kính 1.2 x 2 m', w: 1200, h: 2000, qty: 2, unit: 'tấm', material: 'DECAL' },
      { key: 'LIGHTBOX', name: 'Hộp đèn backlit 0.6 x 0.9 m', w: 600, h: 900, qty: 1, unit: 'hộp', material: 'BACKLIT', fin: ['LIGHTBOX'] },
      { key: 'CANVAS', name: 'Tranh canvas 0.4 x 0.6 m', w: 400, h: 600, qty: 3, unit: 'tấm', material: 'CANVAS', fin: ['FRAME'] },
      { key: 'SIGN', name: 'Bảng hiệu bạt khung 1.2 x 4 m', w: 4000, h: 1200, qty: 1, unit: 'bảng', material: 'HIFLEX', fin: ['FRAME', 'INSTALL'] },
      { key: 'CUSTOM', name: 'Kích thước tùy chỉnh', custom: true }
    ],
    DOCUMENT_SPIRAL: [
      {
        key: 'A4_BIA_CUNG_LOXO_KINH',
        name: 'Tài liệu A4 - Bìa cứng + Lò xo + Đóng kính (80 tờ F80)',
        w: 210, h: 297, qty: 10, unit: 'cuốn',
        size: 'A4', pages: 160, ruotPrint: '2 mặt Trắng Đen',
        bindingPackage: 'HARD_SPIRAL_GLASS',
        frontPrint: 'In màu 1 mặt', backPrint: 'Không in / Bìa trơn'
      },
      {
        key: 'A4_BIA_CUNG_LOXO',
        name: 'Tài liệu A4 - Bìa cứng + Đóng lò xo (80 tờ F80)',
        w: 210, h: 297, qty: 10, unit: 'cuốn',
        size: 'A4', pages: 160, ruotPrint: '2 mặt Trắng Đen',
        bindingPackage: 'HARD_SPIRAL',
        frontPrint: 'In màu 1 mặt', backPrint: 'Không in / Bìa trơn'
      },
      {
        key: 'A5_BIA_CUNG_LOXO',
        name: 'Tài liệu A5 - Bìa cứng + Đóng lò xo (80 tờ F80)',
        w: 148, h: 210, qty: 10, unit: 'cuốn',
        size: 'A5', pages: 160, ruotPrint: '2 mặt Trắng Đen',
        bindingPackage: 'HARD_SPIRAL',
        frontPrint: 'In màu 1 mặt', backPrint: 'Không in / Bìa trơn'
      },
      {
        key: 'KN_GIAO_TIEP_FEDEX',
        name: 'KN GIAO TIEP HIEU QUA_ FEDEX_FINAL (A5)',
        w: 148, h: 210, qty: 27, unit: 'cuốn',
        size: 'A5', pages: 67, ruotPrint: '1 mặt Trắng Đen',
        bindingPackage: 'HARD_SPIRAL',
        frontPrint: 'In màu 1 mặt', backPrint: 'In thêm bìa sau'
      },
      { key: 'CUSTOM', name: 'Tùy chỉnh tài liệu đóng cuốn', custom: true }
    ]
  },

  setPricingGroup(group) {
    this.state.pricingGroup = group;
    document.querySelectorAll('[data-pricing-group]').forEach(b => b.classList.toggle('active', b.dataset.pricingGroup === group));
    document.querySelectorAll('.pricing-group-fields').forEach(el => { el.style.display = el.dataset.group === group ? '' : 'none'; });
    document.getElementById('fg-pcs-per-unit').style.display = group === 'DIGITAL' ? '' : 'none';
    const isDoc = (group === 'DOCUMENT_SPIRAL');
    const widthEl = document.getElementById('calc-width');
    if (widthEl) {
      const dimRow = widthEl.closest('.form-row');
      if (dimRow) dimRow.style.display = isDoc ? 'none' : '';
    }
    const supplierDefault = { DIGITAL: 'ncc_ngocminh', OFFSET: 'ncc_thanhdanh', LARGE_FORMAT: 'ncc_sackim', DOCUMENT_SPIRAL: 'ncc_ttl' };
    const supEl = document.getElementById('calc-supplier');
    if (supEl) supEl.value = supplierDefault[group] || 'ncc_ngocminh';

    const presets = this.pricingPresets[group];
    document.getElementById('calc-preset').innerHTML = presets.map(p => `<option value="${p.key}">${p.name}</option>`).join('');
    this.applyPricingPreset(presets[0]);
    this.triggerPricingCalculation();
  },

  applyPricingPreset(p) {
    if (this.state.pricingGroup === 'OFFSET') {
      const isTable = !!(p && p.table);
      document.getElementById('fg-off-variant').style.display = isTable ? '' : 'none';
      document.getElementById('off-tech-fields').style.display = isTable ? 'none' : '';
      if (isTable) {
        const label = (k) => {
          if (k === 'NO_LAM') return 'Không cán màng';
          if (k === 'LAM') return 'Cán màng';
          if (k.startsWith('P')) return `${k.slice(1)} trang`;
          return k;
        };
        document.getElementById('calc-off-variant').innerHTML = p.variants.map(k => `<option value="${k}"${k === (p.def || p.variants[0]) ? ' selected' : ''}>${label(k)}</option>`).join('');
      }
    }
    if (!p || p.custom) return;
    const set = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined) el.value = v; };
    set('calc-width', p.w); set('calc-height', p.h); set('calc-quantity', p.qty);
    const fields = document.querySelector(`.pricing-group-fields[data-group="${this.state.pricingGroup}"]`);
    fields.querySelectorAll('input[type="checkbox"][value]').forEach(c => { c.checked = (p.fin || []).includes(c.value); });
    if (this.state.pricingGroup === 'DIGITAL') {
      set('calc-pcs-per-unit', p.pcs || 1); set('calc-dig-paper', p.paper || 'C150');
      set('calc-dig-sides', p.sides || 2); set('calc-dig-lam', p.lam || 'NONE');
    } else if (this.state.pricingGroup === 'OFFSET') {
      const offPaper = p.paper || (p.paperType === 'FORT' ? `F${p.gsm || 80}` : (p.paperType === 'IVORY' ? `I${p.gsm || 300}` : `C${p.gsm || 150}`));
      const offSel = document.getElementById('calc-off-paper');
      if (offSel && [...offSel.options].some(o => o.value === offPaper)) offSel.value = offPaper;
      set('calc-off-gsm', p.gsm || 150);
      set('calc-off-cf', p.cf ?? 4); set('calc-off-cb', p.cb ?? 4); set('calc-off-lam', p.lam || 'NONE');
      const wt = document.getElementById('calc-off-wt'); if (wt) wt.checked = false;
    } else if (this.state.pricingGroup === 'DOCUMENT_SPIRAL') {
      set('calc-doc-size', p.size || 'A5');
      set('calc-doc-pages', p.pages || 67);
      set('calc-doc-ruot-print', p.ruotPrint || '2 mặt Trắng Đen');
      set('calc-doc-binding-package', p.bindingPackage || 'HARD_SPIRAL');
      set('calc-doc-front-print', p.frontPrint || 'In màu 1 mặt');
      set('calc-doc-back-print', p.backPrint || 'Không in / Bìa trơn');
      this.updateDocRuotPriceTag();
    } else {
      set('calc-lf-material', p.material || 'HIFLEX');
    }
    const lbl = document.getElementById('calc-qty-label');
    if (lbl) lbl.textContent = `Chọn số lượng (${p.unit || 'sản phẩm'})`;
    const uLbl = document.getElementById('erp-qty-unit-label');
    if (uLbl) uLbl.textContent = p.unit || 'sản phẩm';
    this.state.pricingUnit = p.unit;
    this.state.pricingProductName = p.name;
    this.updateErpSpecSummary();
  },

  // ================= GIAO DIỆN CHỌN NHANH CHUẨN PORTAL CHO ERP =================
  ERP_PRODUCT_CARDS: {
    flyer_a5: {
      group: 'DIGITAL', presetKey: 'FLYER_A5', name: 'Tờ rơi A5', w: 148, h: 210, qty: 500, unit: 'tờ', pcs: 1,
      paper: 'C150', sides: 2, lam: 'NONE', fin: [], autoCompare: true, qtys: [100, 300, 500, 1000, 2000]
    },
    namecard: {
      group: 'DIGITAL', presetKey: 'NAMECARD', name: 'Namecard C300 (hộp 100 cái)', w: 90, h: 54, qty: 5, unit: 'hộp', pcs: 100,
      paper: 'C300', sides: 2, lam: 'MATTE_2S', fin: [], autoCompare: true, qtys: [2, 5, 10, 20, 50]
    },
    sticker: {
      group: 'DIGITAL', presetKey: 'STICKER', name: 'Tem / Sticker Decal', w: 50, h: 50, qty: 500, unit: 'cái', pcs: 1,
      paper: 'DECAL', sides: 1, lam: 'GLOSS_1S', fin: ['DIE_CUT_DEMI'], autoCompare: false, qtys: [100, 300, 500, 1000, 2000]
    },
    flyer_a4: {
      group: 'DIGITAL', presetKey: 'FLYER_A4', name: 'Tờ rơi A4', w: 210, h: 297, qty: 500, unit: 'tờ', pcs: 1,
      paper: 'C150', sides: 2, lam: 'NONE', fin: [], autoCompare: true, qtys: [100, 300, 500, 1000, 2000]
    },
    banner: {
      group: 'LARGE_FORMAT', presetKey: 'BANNER', name: 'Bạt Hiflex / Standee', w: 1000, h: 2000, qty: 2, unit: 'tấm', pcs: 1,
      material: 'HIFLEX', fin: ['EYELET', 'HEM'], autoCompare: false, qtys: [1, 2, 5, 10]
    },
    doc_spiral: {
      group: 'DOCUMENT_SPIRAL', presetKey: 'A4_BIA_CUNG_LOXO_KINH', name: 'Tài liệu A4 đóng lò xo', w: 210, h: 297, qty: 10, unit: 'cuốn', pcs: 1,
      autoCompare: false, qtys: [1, 5, 10, 20, 50]
    },
    offset_catalog: {
      group: 'OFFSET', presetKey: 'FOLDER', name: 'Folder / Bao thư / Catalogue', w: 220, h: 310, qty: 500, unit: 'cái', pcs: 1,
      autoCompare: false, qtys: [200, 500, 1000, 2000, 5000]
    },
    custom: {
      group: 'DIGITAL', presetKey: 'CUSTOM', name: 'Ấn phẩm theo yêu cầu', w: 148, h: 210, qty: 500, unit: 'tờ', pcs: 1,
      paper: 'C150', sides: 2, lam: 'NONE', fin: [], autoCompare: true, qtys: [100, 500, 1000, 2000], openAdvanced: true
    }
  },

  selectErpProductCard(cardKey) {
    const cfg = this.ERP_PRODUCT_CARDS[cardKey] || this.ERP_PRODUCT_CARDS.flyer_a5;
    this.state.erpCalcCard = cardKey;
    this.state.erpCalcAutoCompare = !!cfg.autoCompare;
    this.state.erpMarginManual = false;
    document.querySelectorAll('#erp-product-cards .erp-prod-card').forEach(el => {
      el.classList.toggle('active', el.dataset.ecard === cardKey);
    });

    // Cập nhật nhóm công nghệ mà chưa gọi tính ngay
    this.state.pricingGroup = cfg.group;
    document.querySelectorAll('[data-pricing-group]').forEach(b => b.classList.toggle('active', b.dataset.pricingGroup === cfg.group));
    document.querySelectorAll('.pricing-group-fields').forEach(el => { el.style.display = el.dataset.group === cfg.group ? '' : 'none'; });
    const pcsGrp = document.getElementById('fg-pcs-per-unit');
    if (pcsGrp) pcsGrp.style.display = cfg.group === 'DIGITAL' ? '' : 'none';
    const widthEl = document.getElementById('calc-width');
    if (widthEl) {
      const dimRow = widthEl.closest('.form-row');
      if (dimRow) dimRow.style.display = cfg.group === 'DOCUMENT_SPIRAL' ? 'none' : '';
    }
    const supplierDefault = { DIGITAL: 'ncc_ngocminh', OFFSET: 'ncc_thanhdanh', LARGE_FORMAT: 'ncc_sackim', DOCUMENT_SPIRAL: 'ncc_ttl' };
    const supEl = document.getElementById('calc-supplier');
    if (supEl) supEl.value = supplierDefault[cfg.group] || 'ncc_ngocminh';

    const presets = this.pricingPresets[cfg.group] || [];
    const presetSel = document.getElementById('calc-preset');
    if (presetSel) {
      presetSel.innerHTML = presets.map(p => `<option value="${p.key}">${p.name}</option>`).join('');
      const matched = presets.find(p => p.key === cfg.presetKey) || presets[0];
      if (matched) {
        presetSel.value = matched.key;
        this.applyPricingPreset(matched);
      }
    }

    // Ghi đè thông số chuẩn của card
    const set = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined) el.value = v; };
    set('calc-quantity', cfg.qty);
    if (cfg.group === 'DIGITAL') {
      set('calc-width', cfg.w); set('calc-height', cfg.h);
      set('calc-pcs-per-unit', cfg.pcs || 1);
      set('calc-dig-paper', cfg.paper || 'C150');
      set('calc-dig-sides', String(cfg.sides || 2));
      set('calc-dig-lam', cfg.lam || 'NONE');
      const fields = document.querySelector('.pricing-group-fields[data-group="DIGITAL"]');
      if (fields) fields.querySelectorAll('input[type="checkbox"][value]').forEach(c => { c.checked = (cfg.fin || []).includes(c.value); });
    } else if (cfg.group === 'LARGE_FORMAT') {
      set('calc-width', cfg.w); set('calc-height', cfg.h);
      set('calc-lf-material', cfg.material || 'HIFLEX');
    }

    this.state.pricingUnit = cfg.unit;
    this.state.pricingProductName = cfg.name;
    const lbl = document.getElementById('calc-qty-label');
    if (lbl) lbl.textContent = `Chọn số lượng (${cfg.unit})`;
    const uLbl = document.getElementById('erp-qty-unit-label');
    if (uLbl) uLbl.textContent = cfg.unit;

    // Ẩn thanh tốc độ giao hàng nếu là Bạt / Tài liệu / Folder Offset (không cần so sánh KTS vs Offset)
    const speedBar = document.getElementById('erp-speed-bar');
    if (speedBar) speedBar.style.display = cfg.autoCompare ? '' : 'none';

    this.renderErpQtyChips(cfg.qtys || [100, 500, 1000], cfg.unit, cfg.qty);
    this.toggleErpAdvancedSpecs(!!cfg.openAdvanced || cardKey === 'offset_catalog' || cardKey === 'doc_spiral');
    this.updateErpSpecSummary();
    this.triggerPricingCalculation();
  },

  renderErpQtyChips(qtys, unit, activeQty) {
    const wrap = document.getElementById('erp-qty-chips');
    if (!wrap) return;
    wrap.innerHTML = qtys.map(q => `
      <button type="button" class="erp-qty-chip ${q === activeQty ? 'active' : ''}" data-eq="${q}" onclick="App.pickErpQty(${q})">
        ${q.toLocaleString('vi-VN')} ${unit}
      </button>
    `).join('');
  },

  pickErpQty(q) {
    const inp = document.getElementById('calc-quantity');
    if (inp) inp.value = q;
    document.querySelectorAll('#erp-qty-chips .erp-qty-chip').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.eq) === q);
    });
    this.triggerPricingCalculation();
  },

  onErpCustomQtyInput() {
    const val = Number(document.getElementById('calc-quantity')?.value) || 0;
    document.querySelectorAll('#erp-qty-chips .erp-qty-chip').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.eq) === val);
    });
  },

  setErpDeliverySpeed(speed) {
    this.state.erpCalcSpeed = speed === 'rush' ? 'rush' : 'standard';
    document.querySelectorAll('#erp-speed-bar .erp-speed-chip').forEach(b => {
      b.classList.toggle('active', b.dataset.espeed === this.state.erpCalcSpeed);
    });
    this.triggerPricingCalculation();
  },

  toggleErpAdvancedSpecs(forceOpen) {
    const box = document.getElementById('erp-advanced-box');
    const btn = document.getElementById('btn-erp-toggle-advanced');
    if (!box) return;
    const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : (box.style.display === 'none');
    box.style.display = nextOpen ? 'block' : 'none';
    if (btn) btn.textContent = nextOpen ? '▲ Thu gọn' : '⚙️ Tùy chỉnh';
  },

  updateErpSpecSummary() {
    const el = document.getElementById('erp-spec-summary');
    if (!el) return;
    const g = this.state.pricingGroup || 'DIGITAL';
    const w = document.getElementById('calc-width')?.value || '';
    const h = document.getElementById('calc-height')?.value || '';
    if (g === 'LARGE_FORMAT') {
      const matTxt = document.getElementById('calc-lf-material')?.selectedOptions[0]?.textContent || 'Bạt Hiflex';
      el.innerHTML = `<strong>Quy cách:</strong> ${w}×${h}mm • ${matTxt}`;
    } else if (g === 'DOCUMENT_SPIRAL') {
      const sz = document.getElementById('calc-doc-size')?.value || 'A4';
      const pg = document.getElementById('calc-doc-pages')?.value || '80';
      const pkg = document.getElementById('calc-doc-binding-package')?.selectedOptions[0]?.textContent || 'Đóng lò xo';
      el.innerHTML = `<strong>Quy cách:</strong> Tài liệu ${sz} • ${pg} trang • ${pkg}`;
    } else if (g === 'OFFSET') {
      const pTxt = document.getElementById('calc-preset')?.selectedOptions[0]?.textContent || 'In Offset';
      const vTxt = document.getElementById('calc-off-variant')?.selectedOptions[0]?.textContent || '';
      const lamTxt = document.getElementById('calc-off-lam')?.selectedOptions[0]?.textContent || '';
      el.innerHTML = `<strong>Quy cách:</strong> ${pTxt}${vTxt ? ' • ' + vTxt : ''}${lamTxt && lamTxt !== 'Không cán' ? ' • ' + lamTxt : ''}`;
    } else {
      const paperTxt = document.getElementById('calc-dig-paper')?.selectedOptions[0]?.textContent || 'Couche 150gsm';
      const sidesTxt = document.getElementById('calc-dig-sides')?.value === '1' ? 'In 1 mặt' : 'In 2 mặt';
      const lamTxt = document.getElementById('calc-dig-lam')?.selectedOptions[0]?.textContent || 'Không cán';
      const fields = document.querySelector('.pricing-group-fields[data-group="DIGITAL"]');
      const checkedLabels = fields ? [...fields.querySelectorAll('input[type="checkbox"]:checked')].map(c => c.parentElement.textContent.trim()) : [];
      el.innerHTML = `<strong>Quy cách:</strong> ${w}×${h}mm • ${paperTxt} • ${sidesTxt} • ${lamTxt}${checkedLabels.length ? ' • ' + checkedLabels.join(', ') : ''}`;
    }
  },

  collectPricingInput() {
    const g = this.state.pricingGroup;
    const v = (id) => document.getElementById(id)?.value;
    const fields = document.querySelector(`.pricing-group-fields[data-group="${g}"]`);
    const finishing = [...fields.querySelectorAll('input[type="checkbox"][value]:checked')].map(c => c.value);
    const presetSel = document.getElementById('calc-preset');
    const preset = this.pricingPresets[g].find(x => x.key === presetSel.value);
    const input = {
      group: g,
      productName: preset && !preset.custom ? preset.name : `Sản phẩm ${v('calc-width')}x${v('calc-height')}mm`,
      unit: preset && !preset.custom ? preset.unit : (g === 'LARGE_FORMAT' ? 'tấm' : 'cái'),
      quantity: parseInt(v('calc-quantity')) || 1,
      width: parseFloat(v('calc-width')) || 0,
      height: parseFloat(v('calc-height')) || 0,
      overheadPercent: parseFloat(v('calc-overhead')) || 0,
      ...(this.state.erpMarginManual ? { marginPercent: parseInt(v('calc-margin-slider')) || 40 } : {}),
      finishing
    };
    if (g === 'DIGITAL') Object.assign(input, {
      pcsPerUnit: parseInt(v('calc-pcs-per-unit')) || 1, sheetSize: v('calc-dig-sheet'),
      paper: v('calc-dig-paper'), printSides: parseInt(v('calc-dig-sides')), lamination: v('calc-dig-lam')
    });
    if (g === 'OFFSET') Object.assign(input, {
      sheetSize: v('calc-off-sheet'), paper: v('calc-off-paper'), paperType: v('calc-off-paper'), gsm: parseFloat(v('calc-off-gsm')),
      colorsFront: parseInt(v('calc-off-cf')), colorsBack: parseInt(v('calc-off-cb')),
      workAndTurn: document.getElementById('calc-off-wt').checked, lamination: v('calc-off-lam'),
      offsetProduct: preset && preset.table ? preset.table : null, offsetVariant: v('calc-off-variant')
    });
    if (g === 'LARGE_FORMAT') input.material = v('calc-lf-material');
    if (g === 'DOCUMENT_SPIRAL') {
      const docSize = v('calc-doc-size') || 'A5';
      const sizeDims = { A5: { w: 148, h: 210 }, A4: { w: 210, h: 297 }, A3: { w: 297, h: 420 } };
      input.width = sizeDims[docSize]?.w || 148;
      input.height = sizeDims[docSize]?.h || 210;
      input.size = docSize;
      input.kho_thanh_pham = docSize;
      input.unit = 'cuốn';

      const pkg = v('calc-doc-binding-package') || 'HARD_SPIRAL';
      const isHard = pkg.startsWith('HARD');
      const hasGlass = pkg.endsWith('GLASS');

      input.hasGlass = hasGlass;
      input.ruot = {
        pages: parseInt(v('calc-doc-pages')) || 1,
        so_trang: parseInt(v('calc-doc-pages')) || 1,
        printMode: v('calc-doc-ruot-print'),
        che_do_in: v('calc-doc-ruot-print'),
        paper: 'F80'
      };
      input.front = {
        paper: isHard ? 'Bìa cứng' : 'Bìa mềm',
        loai_giay: isHard ? 'Bìa cứng' : 'Bìa mềm',
        printMode: v('calc-doc-front-print'),
        che_do_in: v('calc-doc-front-print')
      };
      input.back = {
        paper: 'Couche / Ivory',
        loai_giay: 'Couche / Ivory',
        printMode: v('calc-doc-back-print'),
        che_do_in: v('calc-doc-back-print')
      };
    }
    const calcCustId = document.getElementById('calc-customer-select')?.value || '';
    if (calcCustId) input.customer_id = calcCustId;
    return input;
  },

  onCalcCustomerChange() {
    this.triggerPricingCalculation();
  },

  async triggerPricingCalculation() {
    if (!document.getElementById('calc-preset') || !this.state.pricingGroup) return;
    const input = this.collectPricingInput();
    const errBox = document.getElementById('calc-error');

    try {
      let data = null;
      let autoOptNote = '';
      const isRush = this.state.erpCalcSpeed === 'rush';
      const isDecal = String(input.paper || '').toUpperCase().includes('DECAL');
      const canAutoCompare = this.state.erpCalcAutoCompare && !isRush && !isDecal && input.group === 'DIGITAL';

      if (canAutoCompare) {
        // So sánh song song In Nhanh KTS và In Offset (kể cả nấc SL cao hơn của Offset) -> chọn phương án rẻ hơn!
        const mapOffPaper = p => {
          const u = String(p || 'C150').toUpperCase();
          if (u === 'C100' || u === 'C115') return 'C100';
          if (u === 'C200' || u === 'C250') return 'C200';
          if (u === 'C300') return 'C300';
          return 'C150';
        };
        const card = this.state.erpCalcCard || 'custom';
        let offsetInput = {
          ...input,
          group: 'OFFSET',
          colorsFront: 4,
          colorsBack: Number(input.printSides) === 1 ? 0 : 4
        };
        if (card === 'namecard') {
          offsetInput = { ...input, group: 'OFFSET', offsetProduct: 'NAMECARD', offsetVariant: 'C300', unit: 'hộp' };
        } else if (card === 'flyer_a5') {
          offsetInput = { ...input, group: 'OFFSET', offsetProduct: 'FLYER_A5', offsetVariant: mapOffPaper(input.paper), unit: 'tờ' };
        } else if (card === 'flyer_a4') {
          offsetInput = { ...input, group: 'OFFSET', offsetProduct: 'FLYER_A4', offsetVariant: mapOffPaper(input.paper), unit: 'tờ' };
        }

        const [resDig, resOff] = await Promise.all([
          fetch('/api/pricing/calculate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }),
          fetch('/api/pricing/calculate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(offsetInput) })
        ]);
        const dDig = resDig.ok ? await resDig.json() : null;
        const dOff = resOff.ok ? await resOff.json() : null;
        if (!dDig && !dOff) throw new Error('Không thể tính giá với thông số hiện tại');

        if (dOff && (!dDig || Number(dOff.suggestedSellingPrice) <= Number(dDig.suggestedSellingPrice))) {
          data = dOff;
          if (dOff.billedQty && dOff.billedQty > dOff.quantity) {
            autoOptNote = `Tối ưu theo nấc Offset ${dOff.billedQty.toLocaleString('vi-VN')} ${dOff.baseUnit} (rẻ hơn In Nhanh)`;
          }
          const supEl = document.getElementById('calc-supplier');
          if (supEl) supEl.value = 'ncc_thanhdanh';
        } else {
          data = dDig;
          const supEl = document.getElementById('calc-supplier');
          if (supEl) supEl.value = 'ncc_ngocminh';
        }
      } else {
        const res = await fetch('/api/pricing/calculate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input)
        });
        data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Lỗi tính giá');
      }

      errBox.style.display = 'none';
      this.state.currentPricingCalc = data;

      // Đồng bộ thanh kéo Margin (%) theo mức lời cấu hình riêng của hạng mục (nếu người dùng chưa kéo tay)
      if (!this.state.erpMarginManual && data.appliedMarginPct !== undefined && data.appliedMarginPct !== null) {
        const mSlider = document.getElementById('calc-margin-slider');
        const mVal = document.getElementById('margin-slider-value');
        if (mSlider) mSlider.value = data.appliedMarginPct;
        if (mVal) mVal.textContent = `${data.appliedMarginPct}%`;
      }

      const methodBadge = document.getElementById('erp-method-badge');
      if (methodBadge) {
        if (data.group === 'OFFSET') {
          const txt = autoOptNote || 'In Offset công nghiệp (Giá tiết kiệm SL lớn)';
          methodBadge.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:700; padding:3px 10px; border-radius:999px; background:rgba(34,197,94,0.16); color:#4ade80; border:1px solid rgba(74,222,128,0.4);">🏭 ${txt}</span>`;
        } else if (data.group === 'DIGITAL') {
          const reason = isRush ? 'Lấy gấp trong ngày' : 'Số lượng ít • Giá tốt nhất';
          methodBadge.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:700; padding:3px 10px; border-radius:999px; background:rgba(245,158,11,0.16); color:#fbbf24; border:1px solid rgba(251,191,36,0.4);">⚡ In Nhanh KTS (${reason})</span>`;
        } else {
          methodBadge.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:700; padding:3px 10px; border-radius:999px; background:rgba(56,189,248,0.16); color:#38bdf8; border:1px solid rgba(56,189,248,0.4);">🖨️ ${data.groupLabel || data.group}</span>`;
        }
      }

      const plBadge = document.getElementById('calc-pricelist-badge');
      if (plBadge && data.priceList) {
        const isCustom = data.priceList.id && data.priceList.id !== 'DEFAULT';
        plBadge.className = isCustom ? 'badge badge-partial' : 'badge badge-draft';
        plBadge.textContent = isCustom ? `💲 ${data.priceList.name}` : '⭐ Mặc định';
      }

      const isAdmin = (this.state.currentRole === 'ADMIN');
      const isSales = (this.state.currentRole === 'SALES');

      // Với quyền không phải Admin: lọc bỏ hoặc ẩn tên xưởng, tên bảng giá xưởng (NCC)
      let metrics = data.metrics || [];
      let impositionNote = data.impositionNote || '';

      if (!isAdmin) {
        metrics = metrics
          .filter(m => {
            const lbl = (m.label || '').toLowerCase();
            return !lbl.includes('ncc') && !lbl.includes('giá gốc') && !lbl.includes('cách tính');
          })
          .map(m => {
            let val = m.value || '';
            // Ẩn tên xưởng và tên bảng giá xưởng nếu có trong nội dung
            val = val.replace(/(?:bảng giá|xưởng|nhà cung cấp|ncc)\s*(?:in\s+)?(?:thành danh|ngọc minh|sắc kim|ttl copier|đại nam)[^—\–\-\,]*/gi, 'Tiêu chuẩn kỹ thuật')
              .replace(/\(tính giá NCC\)/gi, '')
              .replace(/\s+/g, ' ')
              .trim();
            return { ...m, value: val };
          });

        impositionNote = impositionNote
          .replace(/(?:theo bảng giá|theo bảng|tại xưởng|xưởng)\s*(?:in\s+)?(?:thành danh|ngọc minh|sắc kim|ttl copier|đại nam)[^\.\,]*/gi, 'theo tiêu chuẩn sản xuất')
          .replace(/(?:thành danh|ngọc minh|sắc kim|ttl copier|đại nam)/gi, 'xưởng đối tác')
          .trim();
      }

      document.getElementById('calc-metrics').innerHTML = metrics.map(m => `
        <div class="calc-row"><span>${m.label}:</span><span style="font-weight:600; color: var(--text-main); text-align:right;">${m.value}</span></div>
      `).join('');

      document.getElementById('calc-cost-lines').innerHTML = data.lines.map(l => `
        <div class="calc-row"><span><small style="color:var(--text-dim);">[${l.group}]</small> ${l.name}</span><span>${this.formatCurrency(l.cost)}</span></div>
      `).join('') + `
        <div class="calc-row"><span>Chi phí trực tiếp:</span><span>${this.formatCurrency(data.directCost)}</span></div>
        <div class="calc-row"><span>Chi phí phân bổ (${input.overheadPercent}%):</span><span>${this.formatCurrency(data.overheadCost)}</span></div>
        <div class="calc-row highlight"><span>Tổng giá vốn:</span><span style="color: var(--accent-amber);">${this.formatCurrency(data.totalCost)} (${this.formatCurrency(data.unitCost)} / ${data.baseUnit})</span></div>
      `;

      document.getElementById('res-suggested-total').textContent = this.formatCurrency(data.suggestedSellingPrice);
      let unitTxt = `Đơn giá bán: ${this.formatCurrency(data.unitPrice)} / ${data.baseUnit}`;
      if (data.volumeDiscountPct) unitTxt += ` · đã giảm ${data.volumeDiscountPct}% theo lô`;
      if (data.minOrderApplied) unitTxt += ` · áp giá tối thiểu ${this.formatCurrency(data.minOrder)}`;
      document.getElementById('res-unit-rate').textContent = unitTxt;
      document.getElementById('res-profit-margin').textContent = `Lợi nhuận gộp dự kiến: ${this.formatCurrency(data.grossProfit)} (Margin ${data.actualMargin}%)`;
      document.getElementById('imposition-sheet-note').textContent = impositionNote;
      this.renderImpositionSvg(data.layout, data.group);

      document.querySelectorAll('.col-cost-profit').forEach(el => { el.style.display = isSales ? 'none' : ''; });
    } catch (err) {
      this.state.currentPricingCalc = null;
      errBox.textContent = `⚠️ ${err.message}`;
      errBox.style.display = 'block';
    }
  },

  // Vẽ sơ đồ bình bài theo đúng tỷ lệ (tờ in hoặc khổ cuộn)
  renderImpositionSvg(layout, group) {
    const svg = document.getElementById('imposition-svg');
    if (!svg || !layout) return;
    const tag = document.getElementById('sheet-title-tag');
    let W, H, rects = [], border = '';

    if (layout.type === 'roll') {
      W = layout.roll;
      const rowsShown = Math.min(layout.rowsNeeded, 6);
      H = rowsShown * layout.itemH;
      for (let r = 0; r < rowsShown; r++) for (let c = 0; c < layout.perRow; c++) {
        rects.push({ x: c * layout.itemW, y: r * layout.itemH, w: Math.min(layout.itemW, W), h: layout.itemH });
      }
      tag.textContent = `KHỔ CUỘN ${layout.roll} MM${layout.rowsNeeded > rowsShown ? ` (hiển thị ${rowsShown}/${layout.rowsNeeded} hàng)` : ''}`;
    } else if (group === 'DOCUMENT_SPIRAL') {
      W = layout.sheetW; H = layout.sheetH;
      tag.textContent = `TÀI LIỆU KHỔ ${document.getElementById('calc-doc-size')?.value || 'A5'} — ĐÓNG LÒ XO XOẮN`;
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      // Vẽ mô phỏng cuốn sách với gáy lò xo bên trái
      const wireCount = 12;
      const wirePitch = (H - 20) / wireCount;
      let wiresSvg = '';
      for (let i = 0; i < wireCount; i++) {
        const wy = 10 + i * wirePitch + wirePitch / 2;
        wiresSvg += `<ellipse cx="14" cy="${wy}" rx="5" ry="3.5" fill="none" stroke="#f59e0b" stroke-width="2.5"/>`;
      }
      svg.innerHTML = `
        <rect x="12" y="8" width="${W - 18}" height="${H - 16}" rx="3" fill="#ffffff" fill-opacity="0.12" stroke="#6366f1" stroke-width="2"/>
        <rect x="18" y="14" width="${W - 30}" height="${H - 28}" rx="2" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="1" stroke-dasharray="3,3"/>
        <line x1="26" y1="8" x2="26" y2="${H - 8}" stroke="#475569" stroke-width="1.5"/>
        <text x="${W / 2 + 5}" y="${H / 2 - 8}" font-size="${Math.round(W / 11)}" fill="#e2e8f0" text-anchor="middle" font-weight="600">RUỘT ${document.getElementById('calc-doc-pages')?.value || 67} TRANG</text>
        <text x="${W / 2 + 5}" y="${H / 2 + 16}" font-size="${Math.round(W / 14)}" fill="#94a3b8" text-anchor="middle">${document.getElementById('calc-doc-size')?.value || 'A5'} • LÒ XO XOẮN</text>
        ${wiresSvg}
      `;
      return;
    } else {
      W = layout.sheetW; H = layout.sheetH;
      const iw = layout.rotated ? layout.itemH : layout.itemW;
      const ih = layout.rotated ? layout.itemW : layout.itemH;
      const usedW = layout.cols * iw + (layout.cols - 1) * layout.gap;
      const usedH = layout.rows * ih + (layout.rows - 1) * layout.gap;
      const ox = (W - usedW) / 2, oy = (H - usedH) / 2;
      for (let r = 0; r < layout.rows; r++) for (let c = 0; c < layout.cols; c++) {
        rects.push({ x: ox + c * (iw + layout.gap), y: oy + r * (ih + layout.gap), w: iw, h: ih });
      }
      border = `<rect x="${layout.margin}" y="${layout.margin}" width="${W - 2 * layout.margin}" height="${H - 2 * layout.margin}" fill="none" stroke="rgba(255,255,255,0.25)" stroke-dasharray="${W / 80}" stroke-width="${W / 400}"/>`;
      tag.textContent = `${group === 'OFFSET' ? 'TỜ IN OFFSET' : 'KHỔ IN'} ${W / 10} x ${H / 10} CM — ${layout.ups} CON`;
    }

    const sw = Math.max(W, H) / 300;
    const fs = Math.min(...rects.map(r => Math.min(r.w, r.h))) / 4;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `
      <rect x="0" y="0" width="${W}" height="${H}" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.4)" stroke-width="${sw}"/>
      ${border}
      ${rects.map((r, i) => `
        <rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="rgba(99,102,241,0.35)" stroke="#a5b4fc" stroke-width="${sw}"/>
        ${rects.length <= 60 ? `<text x="${r.x + r.w / 2}" y="${r.y + r.h / 2}" font-size="${fs}" fill="#e0e7ff" text-anchor="middle" dominant-baseline="middle">${i + 1}</text>` : ''}
      `).join('')}
    `;
  },

  // Helper: Lọc bỏ thông tin kỹ thuật nội bộ xưởng (khổ in, lượt in, màu kẽm...) để không lộ cho khách
  cleanSpecsForCustomer(specs) {
    if (!specs) return '';
    return specs
      .replace(/,?\s*in\s+(?:4\/[04]|1\/[01]|2\/[02]|trở nhíp|\d+\s*màu[^\,\;]*)/gi, '')
      .replace(/,?\s*(?:tờ in\s*)?Khổ\s*[\d\.\,x\s]+(?:cm|mm)/gi, '')
      .replace(/,?\s*khổ cuộn\s*[\d\.\,x\s]+(?:cm|mm)/gi, '')
      .replace(/\s*,\s*,+/g, ', ')
      .replace(/^\s*,\s*|\s*,\s*$/g, '')
      .trim();
  },

  // Tạo đối tượng item từ kết quả tính giá hiện tại
  buildCurrentPricingItem() {
    if (!this.state.currentPricingCalc) return null;
    const p = this.state.currentPricingCalc;
    const input = this.collectPricingInput();
    const supplierSelect = document.getElementById('calc-supplier');
    const supplierId = supplierSelect ? supplierSelect.value : '';
    const supplierName = supplierSelect && supplierSelect.selectedOptions[0] ? supplierSelect.selectedOptions[0].text : '';

    let paper = '';
    if (input.group === 'DIGITAL') paper = input.paper;
    else if (input.group === 'OFFSET') paper = input.offsetProduct ? input.offsetVariant : `${input.paperType} ${input.gsm}gsm`;
    else if (input.group === 'DOCUMENT_SPIRAL') paper = `Bìa: ${input.front?.paper || 'Ivory'} / Ruột: Fort 80gsm`;
    else paper = input.material;

    // Quy cách gửi khách hàng: loại bỏ thông tin kỹ thuật xưởng
    let specs = `[${p.groupLabel}] ${this.cleanSpecsForCustomer(p.specs) || p.specs}`;
    if (input.lamination && input.lamination !== 'NONE') specs += `, cán ${input.lamination.startsWith('MATTE') ? 'mờ' : 'bóng'} ${input.lamination.endsWith('_1S') ? '1' : '2'} mặt`;
    if (input.finishing && input.finishing.length) specs += `, gia công: ${input.finishing.join(', ')}`;

    // Thông tin kỹ thuật nội bộ xưởng & bình bài
    const technicalWorkshopInfo = `[${p.specs}] | ${p.impositionNote || ''}`;

    return {
      id: 'cart_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
      item_name: p.productName || 'Ấn phẩm in',
      size: `${input.width || 0}x${input.height || 0}mm`,
      quantity: p.quantity || 1,
      unit: p.baseUnit || 'cái',
      paper_gsm: paper,
      specs,
      imposition_info: technicalWorkshopInfo,
      supplier_id: supplierId,
      supplier_name: supplierName,
      unit_cost: p.unitCost || 0,
      total_cost: p.totalCost || 0,
      unit_price: p.unitPrice || 0,
      total_selling: p.suggestedSellingPrice || 0,
      gross_profit: p.grossProfit || 0,
      file_url: ''
    };
  },

  // Thêm món hiện tại vào giỏ tính giá nhiều món
  addCurrentItemToMultiCart() {
    const item = this.buildCurrentPricingItem();
    if (!item) {
      alert('Vui lòng tính giá sản phẩm trước khi thêm vào giỏ!');
      return;
    }

    this.state.multiPricingCart.push(item);
    this.renderMultiPricingCart();

    // Hiệu ứng cuộn nhẹ xuống giỏ nhiều món để người dùng thấy rõ
    const cartEl = document.getElementById('multi-pricing-card');
    if (cartEl) {
      cartEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  },

  // Xóa món khỏi giỏ tính giá
  removeMultiCartItem(itemId) {
    this.state.multiPricingCart = this.state.multiPricingCart.filter(it => it.id !== itemId);
    this.renderMultiPricingCart();
  },

  // Xóa toàn bộ giỏ tính giá
  clearMultiCart() {
    if (this.state.multiPricingCart.length === 0) return;
    if (confirm('Bạn có chắc chắn muốn xóa toàn bộ danh sách tính giá nhiều món này?')) {
      this.state.multiPricingCart = [];
      this.renderMultiPricingCart();
    }
  },

  // Render bảng danh sách nhiều món
  renderMultiPricingCart() {
    const tbody = document.getElementById('multi-pricing-tbody');
    const badge = document.getElementById('multi-calc-badge-count');
    const totalCostEl = document.getElementById('multi-total-cost');
    const totalProfitEl = document.getElementById('multi-total-profit');
    const totalSellingEl = document.getElementById('multi-total-selling');

    const items = this.state.multiPricingCart || [];
    if (badge) badge.textContent = `${items.length} món`;

    const isSales = (this.state.currentRole === 'SALES');

    if (!items.length) {
      if (tbody) {
        tbody.innerHTML = `
          <tr>
            <td colspan="9" style="text-align: center; padding: 24px; color: var(--text-muted);">
              Chưa có món nào trong giỏ tính giá. Hãy điều chỉnh thông số ở trên và bấm <strong>"➕ THÊM VÀO GIỎ TÍNH GIÁ"</strong>.
            </td>
          </tr>
        `;
      }
      if (totalCostEl) totalCostEl.textContent = '0 đ';
      if (totalProfitEl) totalProfitEl.textContent = '0 đ';
      if (totalSellingEl) totalSellingEl.textContent = '0 đ';
      return;
    }

    let sumCost = 0;
    let sumSelling = 0;
    let sumProfit = 0;

    tbody.innerHTML = items.map((it, idx) => {
      sumCost += (it.total_cost || (it.unit_cost * it.quantity));
      sumSelling += (it.total_selling || (it.unit_price * it.quantity));
      sumProfit += (it.gross_profit || (sumSelling - sumCost));

      return `
        <tr>
          <td style="text-align: center; font-weight: 700; color: var(--text-dim);">${idx + 1}</td>
          <td style="max-width: 280px;" class="cell-wrap">
            <strong style="color: var(--text-main); font-size: 13.5px;">${it.item_name}</strong>
            <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">${it.specs || ''}</div>
          </td>
          <td style="text-align: center; font-weight: 700;" class="cell-nowrap">
            ${this.formatNumber(it.quantity)}
          </td>
          <td style="text-align: center; color: var(--text-dim);" class="cell-nowrap">
            ${it.unit}
          </td>
          <td class="col-cost-profit cell-nowrap" style="${isSales ? 'display:none;' : ''} text-align: right; color: var(--accent-amber); font-weight: 600;">
            ${this.formatCurrency(it.total_cost || (it.unit_cost * it.quantity))}
            <div style="font-size: 10.5px; color: var(--text-dim);">${this.formatCurrency(it.unit_cost)}/${it.unit}</div>
          </td>
          <td class="cell-nowrap" style="text-align: right; color: var(--primary-light); font-weight: 700;">
            ${this.formatCurrency(it.total_selling || (it.unit_price * it.quantity))}
            <div style="font-size: 10.5px; color: var(--text-dim);">${this.formatCurrency(it.unit_price)}/${it.unit}</div>
          </td>
          <td class="col-cost-profit cell-nowrap" style="${isSales ? 'display:none;' : ''} text-align: right; color: var(--accent-green); font-weight: 700;">
            ${this.formatCurrency(it.gross_profit || ((it.unit_price - it.unit_cost) * it.quantity))}
          </td>
          <td class="rbac-admin-only cell-ellipsis" style="max-width: 140px;" title="${it.supplier_name || ''}">
            <span style="font-size: 12px; color: var(--text-muted);">${it.supplier_name || 'Chưa gán'}</span>
          </td>
          <td style="text-align: center;" class="cell-nowrap">
            <button type="button" class="btn btn-secondary btn-sm" onclick="App.removeMultiCartItem('${it.id}')" style="color: var(--accent-rose); padding: 2px 7px;" title="Xóa món này khỏi giỏ">✕</button>
          </td>
        </tr>
      `;
    }).join('');

    if (totalCostEl) totalCostEl.textContent = this.formatCurrency(sumCost);
    if (totalProfitEl) totalProfitEl.textContent = this.formatCurrency(sumProfit);
    if (totalSellingEl) totalSellingEl.textContent = this.formatCurrency(sumSelling);
  },

  // Chuyển toàn bộ danh sách nhiều món sang Modal tạo đơn hàng
  transferMultiToOrder() {
    if (!this.state.multiPricingCart || this.state.multiPricingCart.length === 0) {
      alert('Chưa có món nào trong giỏ tính giá. Vui lòng bấm "➕ THÊM VÀO GIỎ TÍNH GIÁ" ít nhất 1 sản phẩm!');
      return;
    }

    const orderItems = this.state.multiPricingCart.map(it => ({
      item_name: it.item_name,
      size: it.size,
      quantity: it.quantity,
      unit: it.unit,
      paper_gsm: it.paper_gsm,
      specs: it.specs,
      imposition_info: it.imposition_info,
      supplier_id: it.supplier_id,
      unit_cost: it.unit_cost,
      unit_price: it.unit_price,
      file_url: it.file_url || ''
    }));

    this.openNewOrderModal({ items: orderItems });
  },

  // Copy báo giá tổng hợp nhiều món để gửi cho khách hàng qua Zalo
  async copyMultiPricingQuote() {
    const items = this.state.multiPricingCart || [];
    if (!items.length) {
      alert('Giỏ tính giá đang trống, chưa có món nào để copy!');
      return;
    }

    const settings = this.state.settings || (window.Admin && Admin.settings) || {};
    const companyName = settings.company_name || 'IN TIA CHỚP';
    const currentUserPhone = this.state.currentUser?.phone;
    const currentUserName = this.state.currentUser?.full_name;
    const hotline = currentUserPhone || settings.company_hotline || '0917 667 937';
    const supportContactText = currentUserPhone
      ? `${currentUserPhone} (${currentUserName || 'Tư vấn viên'})`
      : hotline;

    let itemsText = items.map((it, idx) => {
      const lineTotal = it.total_selling || (it.unit_price * it.quantity);
      return `${idx + 1}. ${it.item_name.toUpperCase()}
• Quy cách: ${it.specs}
• Số lượng: ${this.formatNumber(it.quantity)} ${it.unit}
• Đơn giá: ${this.formatCurrency(it.unit_price)} / ${it.unit}
➔ Thành tiền: ${this.formatCurrency(lineTotal)}`;
    }).join('\n\n');

    let grandTotal = items.reduce((sum, it) => sum + (it.total_selling || (it.unit_price * it.quantity)), 0);

    const quoteText = `BÁO GIÁ IN ẤN - ${companyName}
━━━━━━━━━━━━━━━━━━━━━━
Kính gửi Quý khách hàng,
Dưới đây là chi tiết báo giá ${items.length} hạng mục in ấn:

${itemsText}

━━━━━━━━━━━━━━━━━━━━━━
💵 TỔNG CỘNG (${items.length} MÓN): ${this.formatCurrency(grandTotal)} (chưa gồm VAT & ship)
━━━━━━━━━━━━━━━━━━━━━━
⏱️ Thời gian sản xuất: 1 - 2 ngày làm việc
📞 Hotline / Zalo hỗ trợ: ${supportContactText}
Cảm ơn Quý khách đã tin tưởng đồng hành cùng ${companyName}!`;

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(quoteText);
      } else {
        const ta = document.createElement('textarea');
        ta.value = quoteText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      alert('✅ ĐÃ COPY BÁO GIÁ TỔNG HỢP NHIỀU MÓN!\nBạn có thể dán (Paste/Ctrl+V) gửi ngay cho khách hàng qua Zalo/Email.');
    } catch (e) {
      alert('Không thể copy tự động: ' + e.message + '\n\nNội dung:\n' + quoteText);
    }
  },

  // Chuyển kết quả tính giá sang modal tạo đơn hàng (1 click)
  transferPricingToOrder() {
    if (!this.state.currentPricingCalc) return;
    const p = this.state.currentPricingCalc;
    const input = this.collectPricingInput();
    const supplierId = document.getElementById('calc-supplier').value;

    let paper = '';
    if (input.group === 'DIGITAL') paper = input.paper;
    else if (input.group === 'OFFSET') paper = input.offsetProduct ? input.offsetVariant : `${input.paperType} ${input.gsm}gsm`;
    else if (input.group === 'DOCUMENT_SPIRAL') paper = `Bìa: ${input.front?.paper || 'Ivory'} / Ruột: Fort 80gsm`;
    else paper = input.material;

    // Quy cách gửi khách hàng: loại bỏ thông tin kỹ thuật xưởng
    let specs = `[${p.groupLabel}] ${this.cleanSpecsForCustomer(p.specs) || p.specs}`;
    if (input.lamination && input.lamination !== 'NONE') specs += `, cán ${input.lamination.startsWith('MATTE') ? 'mờ' : 'bóng'} ${input.lamination.endsWith('_1S') ? '1' : '2'} mặt`;
    if (input.finishing.length) specs += `, gia công: ${input.finishing.join(', ')}`;

    // Thông tin kỹ thuật nội bộ xưởng & bình bài
    const technicalWorkshopInfo = `[${p.specs}] | ${p.impositionNote || ''}`;

    this.openNewOrderModal({
      items: [{
        item_name: p.productName,
        size: `${input.width}x${input.height}mm`,
        quantity: p.quantity,
        unit: p.baseUnit,
        paper_gsm: paper,
        specs,
        imposition_info: technicalWorkshopInfo,
        supplier_id: supplierId,
        unit_cost: p.unitCost,
        unit_price: p.unitPrice,
        file_url: ''
      }]
    });
  },

  // Copy nội dung báo giá nhanh để gửi khách hàng qua Zalo / Tin nhắn / Email
  async copyPricingQuote() {
    if (!this.state.currentPricingCalc) {
      return alert('Chưa có kết quả tính giá để copy!');
    }

    const p = this.state.currentPricingCalc;
    const input = this.collectPricingInput();
    const settings = this.state.settings || (window.Admin && Admin.settings) || {};
    const companyName = settings.company_name || 'IN TIA CHỚP';

    // Ưu tiên SĐT của user đang đăng nhập (nhân viên kinh doanh/tư vấn), nếu không có thì lấy hotline công ty
    const currentUserPhone = this.state.currentUser?.phone;
    const currentUserName = this.state.currentUser?.full_name;
    const hotline = currentUserPhone || settings.company_hotline || '0917 667 937';
    const supportContactText = currentUserPhone
      ? `${currentUserPhone} (${currentUserName || 'Tư vấn viên'})`
      : hotline;

    let paperText = '';
    if (input.group === 'DIGITAL') paperText = `Giấy ${input.paper || 'C150'}`;
    else if (input.group === 'OFFSET') paperText = input.offsetProduct ? input.offsetVariant : `${input.paperType} ${input.gsm}gsm`;
    else if (input.group === 'DOCUMENT_SPIRAL') paperText = `Bìa trước: ${input.front?.paper || 'Ivory 300gsm'} • Bìa sau: ${input.back?.paper || 'Couche/Ivory'} • Ruột: ${input.ruot?.pages || 67} trang (${input.ruot?.printMode || '1 mặt Trắng Đen'})`;
    else paperText = input.material || 'Bạt / Decal';

    let lamText = 'Không cán';
    if (input.lamination && input.lamination !== 'NONE') {
      const type = input.lamination.startsWith('MATTE') ? 'màng mờ' : 'màng bóng';
      const side = input.lamination.endsWith('_1S') ? '1 mặt' : '2 mặt';
      lamText = `Cán ${type} ${side}`;
    }

    let finishText = '';
    if (input.finishing && input.finishing.length) {
      finishText = `\n• Gia công: ${input.finishing.join(', ')}`;
    }

    // Loại bỏ thông tin kỹ thuật xưởng "in 4/4, Khổ ..." khi gửi cho khách
    const cleanSpecs = this.cleanSpecsForCustomer(p.specs);

    const quoteText =
      `⚡ BÁO GIÁ IN ẤN - ${companyName.toUpperCase()}
━━━━━━━━━━━━━━━━━━━━━━
📦 Sản phẩm: ${p.productName}
📐 Kích thước: ${input.width} × ${input.height} mm
🔢 Số lượng: ${this.formatNumber(p.quantity)} ${p.baseUnit}
📄 Chất liệu: ${paperText}
${cleanSpecs ? `✨ Quy cách: ${cleanSpecs}\n` : ''}🛡️ Màng: ${lamText}${finishText}
━━━━━━━━━━━━━━━━━━━━━━
💰 Đơn giá: ${this.formatCurrency(p.unitPrice)} / ${p.baseUnit}
💵 TỔNG TIỀN: ${this.formatCurrency(p.suggestedSellingPrice)} (chưa gồm VAT)
━━━━━━━━━━━━━━━━━━━━━━
⏱️ Thời gian sản xuất: 1 - 2 ngày làm việc
📞 Hotline / Zalo hỗ trợ: ${supportContactText}
Cảm ơn Quý khách đã tin tưởng đồng hành cùng ${companyName}!`;

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(quoteText);
      } else {
        // Fallback cho trình duyệt cũ
        const ta = document.createElement('textarea');
        ta.value = quoteText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }

      // Hiệu ứng đổi nhãn nút tạm thời
      const btn = document.getElementById('btn-copy-pricing-quote');
      if (btn) {
        const originalText = btn.innerHTML;
        btn.innerHTML = '✅ ĐÃ COPY BÁO GIÁ!';
        btn.classList.remove('btn-secondary');
        btn.classList.add('btn-accent');
        setTimeout(() => {
          btn.innerHTML = originalText;
          btn.classList.remove('btn-accent');
          btn.classList.add('btn-secondary');
        }, 2200);
      }
    } catch (err) {
      alert('Không thể tự động copy: ' + err.message + '\n\nNội dung:\n' + quoteText);
    }
  },

  // Bấm nhanh từ Dashboard sang Tab Quản lý Đơn hàng với bộ lọc cảnh báo
  filterOrdersAlert(alertType) {
    this.state.filters.alert = alertType;
    this.state.filters.status = 'ALL';
    this.state.filters.type = null;

    // Cập nhật giao diện nút filter tab trong Quản lý đơn hàng
    document.querySelectorAll('#tab-orders .filter-btn').forEach(btn => {
      btn.classList.remove('active');
      if (btn.getAttribute('data-filter-alert') === alertType) {
        btn.classList.add('active');
      }
    });

    this.switchTab('orders');
    this.loadOrders();
  },

  // ==========================================
  // 3. ORDERS & QUOTES MANAGEMENT
  // ==========================================
  populateOrdersCustomerFilter() {
    const sel = document.getElementById('orders-filter-customer');
    if (!sel) return;
    const cur = this.state.filters.customer_id || '';
    const list = (this.state.customers || []).slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi'));
    sel.innerHTML = '<option value="">-- Tất cả khách hàng --</option>' +
      list.map(c => `<option value="${c.id}">${c.code ? `[${c.code}] ` : ''}${c.name}</option>`).join('');
    sel.value = cur;
  },

  onOrdersCustomerFilterChange(customerId) {
    this.state.filters.customer_id = customerId || '';
    this.loadOrders();
  },

  async loadOrders() {
    try {
      this.populateOrdersCustomerFilter();
      const { status, type, alert: alertFilter, customer_id, q } = this.state.filters;
      let url = '/api/orders?';
      if (alertFilter) url += `alert_filter=${encodeURIComponent(alertFilter)}&`;
      if (status && status !== 'ALL') url += `status=${encodeURIComponent(status)}&`;
      if (type) url += `type=${encodeURIComponent(type)}&`;
      if (customer_id) url += `customer_id=${encodeURIComponent(customer_id)}&`;
      if (q) url += `q=${encodeURIComponent(q)}&`;

      console.log('[loadOrders] Gọi URL:', url, '| Role:', this.state.currentRole, '| Filters:', JSON.stringify(this.state.filters));

      const res = await fetch(url);
      console.log('[loadOrders] HTTP status:', res.status, res.ok);

      if (!res.ok) {
        const errText = await res.text();
        console.error('[loadOrders] Server lỗi:', res.status, errText);
        return;
      }
      const orders = await res.json();
      console.log('[loadOrders] Nhận được', Array.isArray(orders) ? orders.length : 'KHÔNG PHẢI ARRAY', 'đơn hàng:', orders);
      // Bảo vệ: chỉ gán nếu server trả về array hợp lệ
      this.state.orders = Array.isArray(orders) ? orders : [];

      this.renderOrders();
      console.log('[loadOrders] renderOrders() hoàn tất, state.orders.length =', this.state.orders.length);
    } catch (err) {
      console.error('[loadOrders] Exception:', err);
    }
  },

  setOrdersViewMode(mode) {
    this.state.ordersViewMode = mode;
    localStorage.setItem('orders_view_mode', mode);
    this.updateOrdersViewButtons();
    this.renderOrders();
  },

  updateOrdersViewButtons() {
    const isCards = this.state.ordersViewMode === 'cards';
    const btnCards = document.getElementById('btn-orders-view-cards');
    const btnTable = document.getElementById('btn-orders-view-table');
    const cardsContainer = document.getElementById('orders-cards-container');
    const tableWrapper = document.getElementById('orders-table-wrapper');

    if (btnCards) {
      btnCards.className = isCards ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-secondary';
    }
    if (btnTable) {
      btnTable.className = isCards ? 'btn btn-sm btn-secondary' : 'btn btn-sm btn-primary';
    }
    if (cardsContainer) {
      cardsContainer.style.display = isCards ? 'grid' : 'none';
    }
    if (tableWrapper) {
      tableWrapper.style.display = isCards ? 'none' : 'block';
    }
  },

  renderOrders() {
    this.updateOrdersViewButtons();
    if (this.state.ordersViewMode === 'cards') {
      this.renderOrdersCards();
    } else {
      this.renderOrdersTable();
    }
  },

  renderOrdersCards() {
    const container = document.getElementById('orders-cards-container');
    if (!container) return;

    if (!this.state.orders || this.state.orders.length === 0) {
      container.innerHTML = `<div style="text-align:center; padding:40px; color:var(--text-muted); grid-column: 1 / -1; background:var(--bg-card); border-radius:var(--radius-md); border:1px dashed var(--border-subtle);">Không tìm thấy đơn hàng / báo giá nào phù hợp.</div>`;
      return;
    }

    const isSales = (this.state.currentRole === 'SALES');

    try {
      container.innerHTML = this.state.orders.map(o => {
        const safeCustomerName = (o.customer_name || '').replace(/'/g, '\\&apos;');
        const itemsList = (o.items || []).map(it => `
          <div class="order-card-item">
            <div style="font-weight:600; color:var(--text-main);">
              • ${it.item_name} <span style="color:var(--text-dim); font-size:12px;">(${it.quantity} ${it.unit})</span>
            </div>
            ${it.specs ? `<div style="font-size:11px; color:var(--text-muted); margin-top:2px;">${it.specs}</div>` : ''}
          </div>
        `).join('');

        const firstItem = (o.items || [])[0] || {};
        const supplierName = firstItem.supplier_name || 'Chưa gán xưởng';
        const fileLink = firstItem.file_url ? `
          <a href="${firstItem.file_url}" target="_blank" style="color:var(--primary-light); text-decoration:none; font-weight:600;" title="Mở file in">🔗 Xem File In</a>
        ` : '<span style="color:var(--text-dim);">Chưa có file</span>';

        // Phân tích trạng thái cảnh báo thông minh
        const isUncompleted = o.type === 'ORDER' && !['COMPLETED', 'CANCELLED'].includes(o.status);
        const isUndelivered = o.type === 'ORDER' && ['PRODUCED', 'DELIVERING'].includes(o.status);
        const isUnpaid = o.type === 'ORDER' && o.payment_status !== 'PAID' && o.remaining_amount > 0;
        const isOverdue = o.delivery_deadline && new Date(o.delivery_deadline) < new Date() && !['COMPLETED', 'CANCELLED'].includes(o.status);

        return `
          <div class="order-smart-card" style="${isUnpaid ? 'border-left: 4px solid var(--accent-amber);' : (isUndelivered ? 'border-left: 4px solid var(--primary-light);' : '')}">
            <!-- Header: Mã đơn, Loại, Ngày lập -->
            <div class="order-card-header">
              <div class="order-card-code-area">
                <span class="order-card-code">${o.code}</span>
                <span class="badge ${o.type === 'QUOTE' ? 'badge-quote' : 'badge-confirmed'}">
                  ${o.type === 'QUOTE' ? 'BÁO GIÁ' : 'ĐƠN HÀNG'}
                </span>
                ${o.source === 'WEB_TO_PRINT' ? '<span class="badge" style="background:rgba(56,189,248,0.18); color:#38bdf8; border:1px solid rgba(56,189,248,0.35);">🌐 Web-to-Print</span>' : ''}
                ${o.priority_level === 'VIP_RUSH' ? '<span class="badge" style="background:rgba(244,63,94,0.18); color:#fb7185; border:1px solid rgba(244,63,94,0.35);">🔥 VIP Hỏa Tốc</span>' : (o.priority_level === 'RUSH' ? '<span class="badge" style="background:rgba(245,158,11,0.18); color:#fbbf24; border:1px solid rgba(245,158,11,0.35);">⚡ In Gấp</span>' : '')}
                <span class="order-card-date">📅 ${new Date(o.created_at).toLocaleDateString('vi-VN')}</span>
              </div>
              <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                ${isOverdue ? '<span class="badge badge-unpaid" style="animation: pulse 1.5s infinite;" title="Đã quá hạn giao hàng cam kết">🚨 Quá Hạn Giao</span>' : ''}
                ${isUndelivered ? `<span class="badge badge-delivering">${o.status === 'PRODUCED' ? '📦 Đã Có Hàng (Chờ giao)' : '🚚 Đang Đi Giao'}</span>` : ''}
                ${o.payment_status === 'PAID' ? '<span class="badge badge-paid">Đã TT Đủ</span>' : (o.payment_status === 'PARTIAL' ? '<span class="badge badge-partial">Đã Cọc</span>' : '<span class="badge badge-unpaid">Chưa TT</span>')}
              </div>
            </div>

            <!-- Khách hàng -->
            <div class="order-card-customer">
              <div class="cust-title" title="${o.customer_name || ''}">
                🏢 ${o.customer_name || 'Khách vãng lai'}
              </div>
              <div class="cust-meta">
                ${o.customer_code ? `<span class="cust-code-badge">${o.customer_code}</span>` : ''}
                ${o.contact_name ? `<span>👤 ${o.contact_name}</span>` : ''}
                ${o.customer_phone ? `<span>📞 <a href="tel:${o.customer_phone}" style="color:inherit; text-decoration:none;">${o.customer_phone}</a></span>` : ''}
              </div>
            </div>

            <!-- Ấn phẩm & Quy cách -->
            <div class="order-card-items-box">
              ${itemsList || '<div style="color:var(--text-dim);">Không có chi tiết ấn phẩm</div>'}
            </div>

            <!-- Thông tin xưởng & File (Ẩn với Sales) -->
            ${!isSales ? `
              <div class="order-card-workshop-bar">
                <div>🏭 Xưởng: <strong style="color:var(--accent-amber);">${supplierName}</strong></div>
                <div>${fileLink}</div>
              </div>
            ` : ''}

            <!-- Tài chính & Giá (Giá bán, Vốn, Lãi, Nợ) -->
            <div class="order-card-finance-grid">
              <div class="finance-box">
                <span class="fin-label">Tổng Bán</span>
                <span class="fin-val" style="color:var(--primary-light);">${this.formatCurrency(o.total_selling)}</span>
                ${o.shipping_fee > 0 ? `
                  <div style="font-size:10px; color:${o.shipping_payer === 'SHOP' ? 'var(--accent-green)' : 'var(--accent-amber)'}; margin-top:1px;">
                    🚚 Ship: ${this.formatCurrency(o.shipping_fee)}
                  </div>
                ` : ''}
              </div>

              ${!isSales ? `
                <div class="finance-box col-cost-profit">
                  <span class="fin-label">Giá Vốn</span>
                  <span class="fin-val" style="color:var(--accent-amber);">${this.formatCurrency(o.total_cost)}</span>
                </div>

                <div class="finance-box col-cost-profit">
                  <span class="fin-label">Lợi Nhuận</span>
                  <span class="fin-val" style="color:var(--accent-green);">${this.formatCurrency(o.gross_profit)}</span>
                </div>
              ` : ''}

              <div class="finance-box">
                <span class="fin-label">Còn Nợ</span>
                <span class="fin-val" style="color:${o.remaining_amount > 0 ? 'var(--accent-rose)' : 'var(--accent-green)'};">
                  ${o.remaining_amount > 0 ? this.formatCurrency(o.remaining_amount) : '0 đ'}
                </span>
              </div>
            </div>

            <!-- Trạng thái sản xuất & Vận chuyển -->
            <div class="order-card-status-bar">
              <div style="flex:1; min-width:180px;">
                <select class="role-select" onchange="App.changeOrderStatus('${o.id}', this.value)" style="font-size:12px; padding:4px 8px; width:100%; border-radius:var(--radius-sm); font-weight:600;">
                  ${o.type === 'QUOTE' ? `
                    <option value="QUOTE_SENT" ${o.status === 'QUOTE_SENT' ? 'selected' : ''}>📑 Đã Gửi Báo Giá</option>
                  ` : ''}
                  <option value="PENDING_REVIEW" ${o.status === 'PENDING_REVIEW' ? 'selected' : ''}>📩 Gửi Đặt In (Chờ duyệt file &amp; giá)</option>
                  <option value="ORDER_CONFIRMED" ${o.status === 'ORDER_CONFIRMED' ? 'selected' : ''}>🔍 Đã Kiểm Tra &amp; Xác Nhận In</option>
                  <option value="IN_PRODUCTION" ${o.status === 'IN_PRODUCTION' ? 'selected' : ''}>🏭 Đang In Xưởng</option>
                  <option value="PRODUCED" ${o.status === 'PRODUCED' ? 'selected' : ''}>📦 Đã Có Hàng</option>
                  <option value="DELIVERING" ${o.status === 'DELIVERING' ? 'selected' : ''}>🚚 Đang Giao</option>
                  <option value="COMPLETED" ${o.status === 'COMPLETED' ? 'selected' : ''}>✅ Hoàn Tất</option>
                  <option value="CANCELLED" ${o.status === 'CANCELLED' ? 'selected' : ''}>❌ Đã Hủy</option>
                </select>
              </div>
              ${o.shipping_method ? `
                <div style="font-size:11px; color:var(--text-muted);">
                  🚚 ${o.shipping_method}${o.tracking_code ? ` (${o.tracking_code})` : ''}
                </div>
              ` : ''}
            </div>

            <!-- Các nút thao tác nghiệp vụ -->
            <div class="order-card-actions">
              ${o.status === 'PENDING_REVIEW' ? `
                <button class="btn btn-accent btn-sm" onclick="App.changeOrderStatus('${o.id}', 'ORDER_CONFIRMED')" title="Đã kiểm tra file thiết kế &amp; giá đúng — Xác nhận chuyển sang in">✅ Duyệt File &amp; Xác Nhận</button>
              ` : ''}
              ${o.type === 'QUOTE' ? `
                <button class="btn btn-accent btn-sm" onclick="App.convertToOrder('${o.id}')" title="Chốt thành đơn hàng chính thức">⚡ Chốt Đơn</button>
              ` : ''}
              ${!['COMPLETED', 'CANCELLED'].includes(o.status) ? `
                <button class="btn btn-secondary btn-sm" onclick="App.editOrder('${o.id}')" title="Sửa thông tin đơn hàng" style="color:var(--accent-amber);">✏️ Sửa</button>
              ` : ''}
              <button class="btn btn-secondary btn-sm" onclick="App.openDeliveryModal('${o.id}')" title="Cập nhật giao hàng & phí ship" style="color:var(--primary-light);">🚚 Giao Hàng</button>
              <button class="btn btn-secondary btn-sm" onclick="App.openPaymentModal('${o.id}', '${o.code}', '${safeCustomerName}', ${o.remaining_amount || 0})" title="Thu tiền cọc / thanh toán">💳 Thu Tiền</button>
              <button class="btn btn-secondary btn-sm" onclick="App.printQuote('${o.id}')" title="In Xác Nhận Đơn Hàng / Phiếu Bán">🖨️ Phiếu Bán</button>
              ${o.type === 'ORDER' ? `
                <button class="btn btn-secondary btn-sm" onclick="App.printQuote('${o.id}', true)" title="In lại Phiếu Báo Giá cho đơn hàng này để khách làm thanh toán" style="color:var(--primary-light);">📄 In Báo Giá</button>
              ` : ''}
              <button class="btn btn-secondary btn-sm" onclick="App.printDeliveryNote('${o.id}')" title="In Phiếu Giao Hàng Cho Tài Xế / Khách">📦 Phiếu Giao</button>
              ${!isSales ? `<button class="btn btn-secondary btn-sm" onclick="App.printJobTicket('${o.id}')" title="In Phiếu Lệnh In Gửi Xưởng">🏭 Lệnh Xưởng</button>` : ''}
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      console.error('[renderOrdersCards] Error:', err);
      container.innerHTML = `<div style="color:var(--accent-rose); padding:20px; text-align:center;">Lỗi hiển thị thẻ đơn hàng.</div>`;
    }
  },

  renderOrdersTable() {
    const tbody = document.getElementById('orders-table-tbody');
    console.log('[renderOrdersTable] tbody exists:', !!tbody, '| orders count:', this.state.orders?.length, '| role:', this.state.currentRole);
    if (!tbody) return;

    if (!this.state.orders || this.state.orders.length === 0) {
      tbody.innerHTML = `<tr><td colspan="12" style="text-align:center; padding:30px; color:var(--text-muted);">Không tìm thấy đơn hàng nào</td></tr>`;
      return;
    }

    const isSales = (this.state.currentRole === 'SALES');

    // Cập nhật header bảng
    document.querySelectorAll('#orders-main-table th.col-cost-profit').forEach(th => {
      th.style.display = isSales ? 'none' : '';
    });
    // Ẩn cột xưởng in / file in với Sales
    document.querySelectorAll('#orders-main-table th.col-supplier-info').forEach(th => {
      th.style.display = isSales ? 'none' : '';
    });

    try {
      tbody.innerHTML = this.state.orders.map(o => {
        const itemsList = (o.items || []).map(it => `
          <div class="item-row">
            <strong>• ${it.item_name}</strong> <span style="color:var(--text-dim); font-size:12px;">(${it.quantity} ${it.unit})</span>
            ${it.specs ? `<div style="font-size:11px; color:var(--text-muted); padding-left:8px;">${it.specs}</div>` : ''}
          </div>
        `).join('');

        const firstItem = (o.items || [])[0] || {};
        const fileLink = firstItem.file_url ? `
          <a href="${firstItem.file_url}" target="_blank" style="color:var(--primary-light); text-decoration:none;" title="Mở file in">🔗 Link File</a>
        ` : '<span style="color:var(--text-dim);">Chưa có</span>';

        const supplierName = firstItem.supplier_name || 'Chưa gán';
        // Escape customer_name để tránh lỗi onclick string
        const safeCustomerName = (o.customer_name || '').replace(/'/g, '\\&apos;');

        // Phân tích trạng thái cảnh báo thông minh
        const isUndelivered = o.type === 'ORDER' && ['PRODUCED', 'DELIVERING'].includes(o.status);
        const isUnpaid = o.type === 'ORDER' && o.payment_status !== 'PAID' && o.remaining_amount > 0;
        const isOverdue = o.delivery_deadline && new Date(o.delivery_deadline) < new Date() && !['COMPLETED', 'CANCELLED'].includes(o.status);

        return `
          <tr style="${isUnpaid ? 'background: rgba(245, 158, 11, 0.04);' : ''}">
            <td class="col-order-code">
              <strong style="color:var(--primary-light);">${o.code}</strong>
              <div style="font-size:11px; color:var(--text-dim);">${new Date(o.created_at).toLocaleDateString('vi-VN')}</div>
              ${isOverdue ? '<div style="font-size:10px; color:var(--accent-rose); font-weight:700;">🚨 Quá hạn</div>' : ''}
              ${isUndelivered ? `<div style="font-size:10px; color:var(--primary-light); font-weight:600;">${o.status === 'PRODUCED' ? '📦 Đã có hàng' : '🚚 Đang giao'}</div>` : ''}
            </td>
            <td class="col-order-type">
              <span class="badge ${o.type === 'QUOTE' ? 'badge-quote' : 'badge-confirmed'}">
                ${o.type === 'QUOTE' ? 'BÁO GIÁ' : 'ĐƠN HÀNG'}
              </span>
              ${o.source === 'WEB_TO_PRINT' ? '<div style="margin-top:3px;"><span class="badge" style="font-size:10px; background:rgba(56,189,248,0.18); color:#38bdf8;">🌐 Web-to-Print</span></div>' : ''}
              ${o.priority_level === 'VIP_RUSH' ? '<div style="margin-top:3px;"><span class="badge" style="font-size:10px; background:rgba(244,63,94,0.18); color:#fb7185;">🔥 VIP Hỏa Tốc</span></div>' : (o.priority_level === 'RUSH' ? '<div style="margin-top:3px;"><span class="badge" style="font-size:10px; background:rgba(245,158,11,0.18); color:#fbbf24;">⚡ In Gấp</span></div>' : '')}
            </td>
            <td class="col-customer">
              <div class="cust-name-line" title="${o.customer_name || ''}">${o.customer_name || ''}</div>
              <div class="cust-sub-line">
                ${o.customer_code ? `<span class="cust-code-badge">${o.customer_code}</span>` : ''}
                ${o.contact_name ? `<span>👤 ${o.contact_name}</span>` : ''}
                ${o.customer_phone ? `<span>📞 ${o.customer_phone}</span>` : ''}
              </div>
            </td>
            <td class="col-specs">
              ${itemsList || '<span style="color:var(--text-dim);">Không có chi tiết</span>'}
            </td>
            <td class="col-supplier-info" style="${isSales ? 'display:none;' : ''}">${fileLink}</td>
            <td class="col-supplier-info" style="${isSales ? 'display:none;' : ''}">
              <span style="font-weight:600; color:var(--accent-amber);">${supplierName}</span>
            </td>
            <td class="col-finance" style="font-weight:700; color:var(--primary-light);">
              ${this.formatCurrency(o.total_selling)}
              ${o.shipping_fee > 0 ? `
                <div style="font-size:10px; color:${o.shipping_payer === 'SHOP' ? 'var(--accent-green)' : (o.shipping_payer === 'ADVANCE_COLLECT' ? 'var(--accent-amber)' : 'var(--primary-light)')};">
                  🚚 Ship: ${o.shipping_payer === 'SHOP'
              ? `Shop trả (${this.formatCurrency(o.shipping_fee)})`
              : (o.shipping_payer === 'ADVANCE_COLLECT'
                ? `Ứng gom thu (+${this.formatCurrency(o.shipping_fee)})`
                : `+${this.formatCurrency(o.shipping_fee)}`)}
                </div>
              ` : ''}
              ${o.vat_rate > 0 ? `<div style="font-size:10px; color:var(--text-dim);">Gồm VAT ${o.vat_rate}%</div>` : ''}
            </td>
            <td class="col-cost-profit col-finance" style="${isSales ? 'display:none;' : ''} color:var(--accent-amber); font-weight:600;">
              ${this.formatCurrency(o.total_cost)}
            </td>
            <td class="col-cost-profit col-finance" style="${isSales ? 'display:none;' : ''} color:var(--accent-green); font-weight:700;">
              ${this.formatCurrency(o.gross_profit)}
            </td>
            <td class="col-finance">
              <div style="font-size:12px;">
                ${o.payment_status === 'PAID' ? '<span class="badge badge-paid">Đã TT Đủ</span>' : (o.payment_status === 'PARTIAL' ? '<span class="badge badge-partial">Đã Cọc</span>' : '<span class="badge badge-unpaid">Chưa TT</span>')}
              </div>
              ${o.remaining_amount > 0 ? `<div style="font-size:11px; color:var(--accent-rose); margin-top:2px;">Còn nợ: ${this.formatCurrency(o.remaining_amount)}</div>` : ''}
            </td>
            <td class="col-status">
              <select class="role-select" onchange="App.changeOrderStatus('${o.id}', this.value)" style="font-size:11.5px; padding:3px 6px; width:100%; font-weight:600;">
                ${o.type === 'QUOTE' ? `
                  <option value="QUOTE_SENT" ${o.status === 'QUOTE_SENT' ? 'selected' : ''}>📑 Báo Giá</option>
                ` : ''}
                <option value="PENDING_REVIEW" ${o.status === 'PENDING_REVIEW' ? 'selected' : ''}>📩 Gửi Đặt In (Chờ duyệt)</option>
                <option value="ORDER_CONFIRMED" ${o.status === 'ORDER_CONFIRMED' ? 'selected' : ''}>🔍 Đã Xác Nhận (Chờ In)</option>
                <option value="IN_PRODUCTION" ${o.status === 'IN_PRODUCTION' ? 'selected' : ''}>🏭 Đang In Xưởng</option>
                <option value="PRODUCED" ${o.status === 'PRODUCED' ? 'selected' : ''}>📦 Đã Có Hàng</option>
                <option value="DELIVERING" ${o.status === 'DELIVERING' ? 'selected' : ''}>🚚 Đang Giao</option>
                <option value="COMPLETED" ${o.status === 'COMPLETED' ? 'selected' : ''}>✅ Hoàn Tất</option>
                <option value="CANCELLED" ${o.status === 'CANCELLED' ? 'selected' : ''}>❌ Đã Hủy</option>
              </select>
              ${o.shipping_method ? `
                <div style="font-size:10.5px; color:var(--text-muted); margin-top:4px;">
                  🚚 ${o.shipping_method}${o.tracking_code ? ` - ${o.tracking_code}` : ''}
                </div>
              ` : ''}
            </td>
            <td class="col-actions">
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                ${o.status === 'PENDING_REVIEW' ? `
                  <button class="btn btn-accent btn-sm" onclick="App.changeOrderStatus('${o.id}', 'ORDER_CONFIRMED')" title="Đã kiểm tra file &amp; giá đúng — Xác nhận in">✅ Duyệt &amp; Xác Nhận</button>
                ` : ''}
                ${o.type === 'QUOTE' ? `
                  <button class="btn btn-accent btn-sm" onclick="App.convertToOrder('${o.id}')" title="Chốt thành đơn hàng">⚡ Chốt</button>
                ` : ''}
                ${!['COMPLETED', 'CANCELLED'].includes(o.status) ? `
                  <button class="btn btn-secondary btn-sm" onclick="App.editOrder('${o.id}')" title="Sửa thông tin đơn hàng" style="color:var(--accent-amber);">✏️ Sửa</button>
                ` : ''}
                <button class="btn btn-secondary btn-sm" onclick="App.openDeliveryModal('${o.id}')" title="Cập nhật giao hàng & phí ship" style="color:var(--primary-light);">🚚 Giao</button>
                <button class="btn btn-secondary btn-sm" onclick="App.openPaymentModal('${o.id}', '${o.code}', '${safeCustomerName}', ${o.remaining_amount || 0})" title="Thu cọc / Thanh toán">💳 Thu</button>
                <button class="btn btn-secondary btn-sm" onclick="App.printQuote('${o.id}')" title="In Xác Nhận Đơn Hàng / Phiếu Bán">🖨️ Phiếu Bán</button>
                ${o.type === 'ORDER' ? `
                  <button class="btn btn-secondary btn-sm" onclick="App.printQuote('${o.id}', true)" title="In lại Phiếu Báo Giá cho đơn hàng này để khách làm thủ tục thanh toán" style="color:var(--primary-light);">📄 Báo Giá</button>
                ` : ''}
                <button class="btn btn-secondary btn-sm" onclick="App.printDeliveryNote('${o.id}')" title="In Phiếu Giao Hàng Cho Tài Xế / Khách">📦 Phiếu Giao</button>
                ${!isSales ? `<button class="btn btn-secondary btn-sm" onclick="App.printJobTicket('${o.id}')" title="In Phiếu Lệnh In Gửi Xưởng">🏭 Lệnh Xưởng</button>` : ''}
              </div>
            </td>
          </tr>
        `;
      }).join('');
    } catch (renderErr) {
      console.error('[renderOrdersTable] Lỗi khi render HTML:', renderErr);
      tbody.innerHTML = `<tr><td colspan="12" style="text-align:center; padding:30px; color:var(--accent-rose);">Lỗi hiển thị danh sách. Vui lòng tải lại trang.</td></tr>`;
    }
  },

  renderStatusBadge(status) {
    const badges = {
      DRAFT: '<span class="badge badge-draft">Nháp</span>',
      QUOTE_SENT: '<span class="badge badge-quote">Báo Giá</span>',
      PENDING_REVIEW: '<span class="badge badge-partial">Gửi Đặt In (Chờ Duyệt)</span>',
      ORDER_CONFIRMED: '<span class="badge badge-confirmed">Đã Xác Nhận (Chờ In)</span>',
      IN_PRODUCTION: '<span class="badge badge-producing">Đang In Xưởng</span>',
      PRODUCED: '<span class="badge badge-delivering">Đã Có Hàng</span>',
      DELIVERING: '<span class="badge badge-delivering">Đang Giao</span>',
      COMPLETED: '<span class="badge badge-completed">Hoàn Tất</span>',
      CANCELLED: '<span class="badge badge-unpaid">Đã Hủy</span>'
    };
    return badges[status] || `<span class="badge badge-draft">${status}</span>`;
  },

  async changeOrderStatus(orderId, newStatus) {
    try {
      await fetch(`/api/orders/${orderId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus })
      });
      this.loadOrders();
      this.loadDashboard();
    } catch (err) {
      alert('Lỗi cập nhật trạng thái: ' + err.message);
    }
  },

  async convertToOrder(orderId) {
    if (!confirm('Chuyển Báo Giá này thành Đơn Hàng chính thức?')) return;
    try {
      await fetch(`/api/orders/${orderId}/convert-to-order`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' }
      });
      alert('Đã chuyển thành Đơn Hàng chính thức!');
      this.loadOrders();
      this.loadDashboard();
    } catch (err) {
      alert('Lỗi: ' + err.message);
    }
  },

  // ==========================================
  // MODAL ĐƠN HÀNG (CREATE / EDIT)
  // ==========================================
  openNewOrderModal(prefill = {}) {
    this.state.orderModalMode = 'CREATE';
    this.state.editingOrderId = null;
    document.getElementById('modal-order-title').textContent = '+ Tạo Đơn Hàng / Báo Giá Mới (30s)';
    document.getElementById('modal-order').querySelector('.btn-primary').textContent = '💾 Lưu Đơn Hàng';

    // Reset Form
    document.getElementById('order-form').reset();
    document.getElementById('form-order-discount').value = 0;
    document.getElementById('form-order-vat-rate').value = 8;
    document.getElementById('form-order-shipping-fee').value = 0;
    document.getElementById('form-order-shipping-payer').value = 'CUSTOMER';
    document.getElementById('form-order-shipping-method').value = 'Ahamove';
    document.getElementById('form-order-tracking-code').value = '';
    document.getElementById('form-order-recipient-name').value = '';
    document.getElementById('form-order-recipient-phone').value = '';
    document.getElementById('form-order-deposit').value = 0;
    const now = new Date();
    document.getElementById('form-order-deadline').value =
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const dtEl = document.getElementById('form-order-delivery-time');
    if (dtEl) dtEl.value = prefill.delivery_time_text || '2 - 3 ngày làm việc';
    this.toggleQuickContact(false);
    this.toggleQuickCustomer(false);

    // Populate Customers dropdown
    const searchEl = document.getElementById('form-order-customer-search');
    if (searchEl) searchEl.value = '';
    this.populateCustomerSelect();

    // Populate Items
    const container = document.getElementById('order-items-container');
    container.innerHTML = '';

    if (prefill.items && prefill.items.length > 0) {
      prefill.items.forEach(it => this.addOrderItemRow(it));
    } else {
      this.addOrderItemRow(); // 1 default row
    }

    this.calculateOrderTotals();
    document.getElementById('modal-order').classList.add('active');
  },

  async editOrder(orderId) {
    try {
      // Fetch đầy đủ thông tin đơn hàng từ server
      const res = await fetch(`/api/orders/${orderId}`);
      const o = await res.json();

      if (!o || !o.id) {
        alert('Không tìm thấy đơn hàng!');
        return;
      }

      if (['COMPLETED', 'CANCELLED'].includes(o.status)) {
        alert('Đơn hàng đã hoàn thành hoặc đã hủy, không thể chỉnh sửa!');
        return;
      }

      // Chuyển sang mode EDIT
      this.state.orderModalMode = 'EDIT';
      this.state.editingOrderId = orderId;

      document.getElementById('modal-order-title').textContent = `✏️ Sửa Đơn Hàng [${o.code}]`;
      document.getElementById('modal-order').querySelector('.btn-primary').textContent = '💾 Cập Nhật Đơn Hàng';

      // Điền dữ liệu vào form
      document.getElementById('order-form').reset();
      const searchEl = document.getElementById('form-order-customer-search');
      if (searchEl) searchEl.value = '';
      this.populateCustomerSelect();

      // Đợi 1 tick để dropdown render xong
      await new Promise(r => setTimeout(r, 50));

      document.getElementById('form-order-type').value = o.type || 'ORDER';
      document.getElementById('form-order-customer').value = o.customer_id || '';

      // Trigger để load contacts của khách hàng
      this.onCustomerSelected(o.customer_id);
      await new Promise(r => setTimeout(r, 50));

      document.getElementById('form-order-contact').value = o.contact_id || '';
      document.getElementById('form-order-deadline').value = o.delivery_deadline ? o.delivery_deadline.substring(0, 10) : '';
      const dtEl = document.getElementById('form-order-delivery-time');
      if (dtEl) dtEl.value = o.delivery_time_text || '';
      document.getElementById('form-order-address').value = o.shipping_address || '';
      document.getElementById('form-order-shipping-fee').value = o.shipping_fee || 0;
      document.getElementById('form-order-shipping-payer').value = o.shipping_payer || 'CUSTOMER';
      document.getElementById('form-order-shipping-method').value = o.shipping_method || 'Ahamove';
      document.getElementById('form-order-tracking-code').value = o.tracking_code || '';
      document.getElementById('form-order-recipient-name').value = o.recipient_name || '';
      document.getElementById('form-order-recipient-phone').value = o.recipient_phone || '';
      const showCodBox = document.getElementById('form-order-show-cod');
      if (showCodBox) {
        showCodBox.checked = (o.show_cod_on_delivery !== undefined && o.show_cod_on_delivery !== null)
          ? !!o.show_cod_on_delivery
          : true;
      }
      document.getElementById('form-order-discount').value = o.discount_amount || 0;
      document.getElementById('form-order-vat-rate').value = o.vat_rate ?? 0;
      // Ô deposit ẩn khi edit (không tạo giao dịch mới tự động)
      document.getElementById('form-order-deposit').value = 0;
      document.getElementById('form-order-notes').value = o.notes || '';

      // Điền items
      const container = document.getElementById('order-items-container');
      container.innerHTML = '';
      if (o.items && o.items.length > 0) {
        o.items.forEach(it => this.addOrderItemRow(it));
      } else {
        this.addOrderItemRow();
      }

      this.calculateOrderTotals();
      document.getElementById('modal-order').classList.add('active');
    } catch (err) {
      alert('Lỗi khi tải đơn hàng: ' + err.message);
    }
  },

  toggleQuickContact(show) {
    const box = document.getElementById('quick-contact-box');
    if (!box) return;
    const open = typeof show === 'boolean' ? show : box.style.display === 'none';
    if (open && !document.getElementById('form-order-customer').value) {
      alert('Vui lòng chọn khách hàng trước khi thêm người đặt hàng!');
      return;
    }
    box.style.display = open ? 'block' : 'none';
    if (open) document.getElementById('qct-name').focus();
    else['qct-name', 'qct-phone'].forEach(id => document.getElementById(id).value = '');
  },

  async saveQuickContact() {
    const customerId = document.getElementById('form-order-customer').value;
    const name = document.getElementById('qct-name').value.trim();
    if (!customerId) { alert('Vui lòng chọn khách hàng trước!'); return; }
    if (!name) { alert('Vui lòng nhập tên người đặt hàng!'); return; }
    const phone = document.getElementById('qct-phone').value.trim();
    try {
      const res = await fetch(`/api/customers/${customerId}/contacts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, phone })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể thêm người đặt hàng');
      const addr = document.getElementById('form-order-address').value;
      await this.loadCustomers();
      this.onCustomerSelected(customerId);
      document.getElementById('form-order-address').value = addr;
      const newId = data.id || data.contact?.id;
      if (newId) document.getElementById('form-order-contact').value = newId;
      this.toggleQuickContact(false);
    } catch (err) {
      alert('Lỗi thêm người đặt hàng: ' + err.message);
    }
  },

  toggleQuickCustomer(show) {
    const box = document.getElementById('quick-customer-box');
    if (!box) return;
    const open = typeof show === 'boolean' ? show : box.style.display === 'none';
    box.style.display = open ? 'block' : 'none';
    if (open) document.getElementById('qc-name').focus();
    else['qc-name', 'qc-phone', 'qc-address'].forEach(id => document.getElementById(id).value = '');
  },

  async saveQuickCustomer() {
    const name = document.getElementById('qc-name').value.trim();
    if (!name) {
      alert('Vui lòng nhập tên khách hàng!');
      return;
    }
    const phone = document.getElementById('qc-phone').value.trim();
    const address = document.getElementById('qc-address').value.trim();
    try {
      const res = await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, phone, address, customer_group: 'RETAIL', default_discount: 0 })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể tạo khách hàng');
      await this.loadCustomers();
      this.populateCustomerSelect();
      const newId = data.id || data.customer?.id;
      const select = document.getElementById('form-order-customer');
      if (newId) {
        select.value = newId;
        this.onCustomerSelected(newId);
      }
      this.toggleQuickCustomer(false);
    } catch (err) {
      alert('Lỗi tạo nhanh khách hàng: ' + err.message);
    }
  },

  filterOrderCustomerSelect(keyword) {
    this.populateCustomerSelect(keyword);
    const select = document.getElementById('form-order-customer');
    if (select && select.options.length === 2 && keyword && keyword.trim()) {
      // Nếu lọc chỉ còn đúng 1 khách hàng thì tự chọn luôn cho nhanh
      select.selectedIndex = 1;
      this.onCustomerSelected(select.value);
    }
  },

  populateCustomerSelect(filterText = '') {
    const select = document.getElementById('form-order-customer');
    if (!select) return;

    const currentVal = select.value;
    const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
    const q = norm(filterText.trim());

    const list = (this.state.customers || []).filter(c => {
      if (!q) return true;
      const hay = norm(`${c.name || ''} ${c.code || ''} ${c.phone || ''} ${c.tax_code || ''}`);
      return hay.includes(q);
    });

    const placeholder = q ? `-- Chọn khách hàng (${list.length} kết quả) --` : '-- Chọn khách hàng --';
    select.innerHTML = `<option value="">${placeholder}</option>` +
      list.map(c => `
        <option value="${c.id}">${c.name} (${c.code || 'KH'})${c.phone ? ' - ' + c.phone : ''}</option>
      `).join('');

    if (currentVal && list.some(c => c.id === currentVal)) {
      select.value = currentVal;
    }
  },

  onCustomerSelected(customerId) {
    const contactSelect = document.getElementById('form-order-contact');
    const addressInput = document.getElementById('form-order-address');
    const discountInput = document.getElementById('form-order-discount');

    contactSelect.innerHTML = '<option value="">-- Chọn người đặt (hoặc để trống) --</option>';

    if (!customerId) return;

    const customer = this.state.customers.find(c => c.id === customerId);
    if (!customer) return;

    if (addressInput && customer.address) addressInput.value = customer.address;

    // Populate contacts
    if (customer.contacts && customer.contacts.length > 0) {
      customer.contacts.forEach(ct => {
        contactSelect.innerHTML += `<option value="${ct.id}">👤 ${ct.name} (${ct.phone || ct.position || ''})</option>`;
      });
    }

    // Auto set discount
    if (customer.default_discount > 0) {
      // Sẽ tính theo % khi tổng đơn được tính
    }

    // Auto set show COD checkbox theo chính sách mặc định của khách hàng
    const showCodCheckbox = document.getElementById('form-order-show-cod');
    if (showCodCheckbox && customer.default_show_cod !== undefined && customer.default_show_cod !== null) {
      showCodCheckbox.checked = customer.default_show_cod ? true : false;
    }

    this.calculateOrderTotals();
  },

  addOrderItemRow(data = {}) {
    const container = document.getElementById('order-items-container');
    if (!container) return;

    const rowId = 'item_row_' + Date.now() + '_' + Math.floor(Math.random() * 100);

    const suppliersOptions = this.state.suppliers.map(s => `
      <option value="${s.id}" ${data.supplier_id === s.id ? 'selected' : ''}>${s.name}</option>
    `).join('');

    const isSales = (this.state.currentRole === 'SALES');

    const rowHtml = `
      <div id="${rowId}" class="order-item-row" style="background:var(--bg-card); border:1px solid var(--border-subtle); border-radius:var(--radius-md); padding:12px;">
        <div style="display:grid; grid-template-columns: 2fr 1fr 1fr 1fr 1fr auto; gap:10px; align-items:end;">
          <div>
            <label class="form-label" style="font-size:11px;">Tên Ấn Phẩm *</label>
            <input type="text" class="form-control item-name" value="${data.item_name || ''}" placeholder="Namecard, Tờ rơi..." required>
          </div>
          <div>
            <label class="form-label" style="font-size:11px;">Số Lượng *</label>
            <input type="number" class="form-control item-qty" value="${data.quantity || 100}" min="1" oninput="App.calculateOrderTotals()">
          </div>
          <div>
            <label class="form-label" style="font-size:11px;">Đơn Vị</label>
            <input type="text" class="form-control item-unit" value="${data.unit || 'tờ'}" placeholder="tờ/hộp">
          </div>
          <div class="col-cost-profit" style="${isSales ? 'display:none;' : ''}">
            <label class="form-label" style="font-size:11px; color:var(--accent-amber);">Giá Vốn/Cái (đ)</label>
            <input type="number" class="form-control item-cost" value="${data.unit_cost || 0}" min="0" oninput="App.calculateOrderTotals()">
          </div>
          <div>
            <label class="form-label" style="font-size:11px; color:var(--primary-light);">Giá Bán/Cái (đ) *</label>
            <input type="number" class="form-control item-price" value="${data.unit_price || 0}" min="0" oninput="App.calculateOrderTotals()">
          </div>
          <div>
            <button type="button" class="btn btn-secondary btn-sm" onclick="document.getElementById('${rowId}').remove(); App.calculateOrderTotals();" style="color:var(--accent-rose);">✕</button>
          </div>
        </div>

        <div style="display:grid; grid-template-columns: ${isSales ? '2fr 1fr' : '2fr 1.2fr 1.2fr 1.2fr'}; gap:10px; margin-top:10px;">
          <div>
            <label class="form-label" style="font-size:11px;">Quy Cách Kỹ Thuật / Mô Tả (Báo Cho Khách - Nhấn Enter để xuống dòng)</label>
            <textarea class="form-control item-specs" rows="3" style="resize:vertical; line-height:1.4;" placeholder="C300, cán màng mờ 2 mặt...&#10;Nhấn Enter để xuống dòng cho các hạng mục chi tiết">${String(data.specs || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</textarea>
          </div>
          <div>
            <label class="form-label" style="font-size:11px; color:var(--primary-light);">⏱ Thời Gian Hẹn Giao (Món này)</label>
            <input type="text" class="form-control item-delivery-time" list="delivery-time-presets" value="${String(data.delivery_time || '').replace(/"/g, '&quot;')}" placeholder="VD: 1-2 ngày, Trong ngày...">
          </div>
          ${!isSales ? `
          <div>
            <label class="form-label" style="font-size:11px;">Nơi Làm (Xưởng Gia Công)</label>
            <select class="form-control item-supplier">
              <option value="">-- Chọn xưởng gia công --</option>
              ${suppliersOptions}
            </select>
          </div>
          <div>
            <label class="form-label" style="font-size:11px;">Link File In (Drive / Cloud)</label>
            <input type="text" class="form-control item-file" value="${data.file_url || ''}" placeholder="https://drive.google.com/...">
          </div>
          ` : `
          <input type="hidden" class="item-supplier" value="">
          <input type="hidden" class="item-file" value="">
          `}
        </div>

        ${!isSales ? `
        <div style="margin-top:8px;">
          <label class="form-label" style="font-size:11px; color:var(--primary-light);">📐 Quy Cách Kỹ Thuật Xưởng & Bình Bài (Ẩn Với Khách - Chỉ Gửi Xưởng)</label>
          <input type="text" class="form-control item-imposition" value="${data.imposition_info || ''}" placeholder="Khổ in, trở nhíp, bình bài, số con/tờ, chạy kẽm...">
        </div>
        ` : `
        <input type="hidden" class="item-imposition" value="${data.imposition_info || ''}">
        `}
      </div>
    `;

    container.insertAdjacentHTML('beforeend', rowHtml);
    this.calculateOrderTotals();
  },

  // Thêm nhanh 1 dòng sản phẩm là "Cước phí giao hàng / Vận chuyển" (được tính VAT theo tỷ lệ của đơn)
  addShippingOrderItemRow(presetType) {
    let fee = 30000;
    let label = 'Dịch vụ vận chuyển / Giao hàng nội thành';

    if (presetType === 'SUBURBAN') {
      fee = 50000;
      label = 'Dịch vụ vận chuyển ngoại thành / cồng kềnh';
    } else if (presetType === 'PROVINCE') {
      fee = 80000;
      label = 'Dịch vụ vận chuyển gửi Chành xe / Tỉnh';
    } else {
      const inputFee = parseFloat(document.getElementById('form-order-shipping-fee')?.value);
      if (inputFee && inputFee > 0) {
        fee = inputFee;
        label = 'Dịch vụ vận chuyển / Giao hàng';
      }
    }

    const method = document.getElementById('form-order-shipping-method')?.value || 'Ahamove / Giao hàng';
    const address = document.getElementById('form-order-address')?.value || '';

    // Khi đã đưa cước giao hàng vào line item có tính VAT, reset ô phí ship phụ bên dưới về 0 để tránh tính trùng
    const feeInput = document.getElementById('form-order-shipping-fee');
    if (feeInput && parseFloat(feeInput.value) > 0) {
      feeInput.value = 0;
    }

    this.addOrderItemRow({
      item_name: label,
      quantity: 1,
      unit: 'chuyến',
      unit_cost: fee,
      unit_price: fee,
      specs: `Giao hàng tận nơi (${method}${address ? ' - ' + address : ''}) - Chịu thuế VAT`,
      imposition_info: 'Cước vận chuyển / shipper giao tận nơi'
    });
  },

  calculateOrderTotals() {
    let subtotal = 0;
    let totalCost = 0;

    const rows = document.querySelectorAll('.order-item-row');
    rows.forEach(r => {
      const qty = parseInt(r.querySelector('.item-qty').value) || 1;
      const unitCost = parseFloat(r.querySelector('.item-cost').value) || 0;
      const unitPrice = parseFloat(r.querySelector('.item-price').value) || 0;

      subtotal += (unitPrice * qty);
      totalCost += (unitCost * qty);
    });

    const discountAmount = parseFloat(document.getElementById('form-order-discount').value) || 0;
    const vatRate = parseFloat(document.getElementById('form-order-vat-rate').value) || 0;
    const shippingFee = parseFloat(document.getElementById('form-order-shipping-fee')?.value) || 0;
    const shippingPayer = document.getElementById('form-order-shipping-payer')?.value || 'CUSTOMER';

    const afterDiscount = Math.max(0, subtotal - discountAmount);
    const vatAmount = (afterDiscount * vatRate) / 100;
    // Khách trả hoặc Shop ứng trước gom thu thì cộng vào Grand Total; Shop trả (Freeship) thì không cộng vào khách
    const shippingFeeToAdd = (shippingPayer === 'CUSTOMER' || shippingPayer === 'ADVANCE_COLLECT') ? Math.max(0, shippingFee) : 0;
    const grandTotal = afterDiscount + vatAmount + shippingFeeToAdd;

    // Nếu shop trả phí ship thì tính vào chi phí đơn hàng
    const shopShippingCost = (shippingPayer === 'SHOP') ? Math.max(0, shippingFee) : 0;
    const grossProfit = afterDiscount - totalCost - shopShippingCost;

    document.getElementById('order-calc-subtotal').textContent = this.formatCurrency(subtotal);
    document.getElementById('order-calc-vat').textContent = this.formatCurrency(vatAmount);
    const shippingFeeEl = document.getElementById('order-calc-shipping-fee');
    if (shippingFeeEl) {
      if (shippingFee > 0) {
        if (shippingPayer === 'CUSTOMER') {
          shippingFeeEl.textContent = `${this.formatCurrency(shippingFee)} (Khách trả)`;
        } else if (shippingPayer === 'ADVANCE_COLLECT') {
          shippingFeeEl.textContent = `${this.formatCurrency(shippingFee)} (Ứng gom thu cuối tháng)`;
        } else {
          shippingFeeEl.textContent = `0 đ (Shop bao ship ${this.formatCurrency(shippingFee)})`;
        }
      } else {
        shippingFeeEl.textContent = '0 đ';
      }
    }
    document.getElementById('order-calc-grand-total').textContent = this.formatCurrency(grandTotal);
    document.getElementById('order-calc-total-cost').textContent = this.formatCurrency(totalCost + shopShippingCost);
    document.getElementById('order-calc-gross-profit').textContent = this.formatCurrency(grossProfit);
  },

  async saveOrder() {
    const customerId = document.getElementById('form-order-customer').value;
    if (!customerId) {
      alert('Vui lòng chọn khách hàng!');
      return;
    }

    const type = document.getElementById('form-order-type').value;
    const contactId = document.getElementById('form-order-contact').value;
    const deadline = document.getElementById('form-order-deadline').value;
    const deliveryTimeText = (document.getElementById('form-order-delivery-time')?.value || '').trim();
    const address = document.getElementById('form-order-address').value;
    const shippingFee = parseFloat(document.getElementById('form-order-shipping-fee')?.value) || 0;
    const shippingPayer = document.getElementById('form-order-shipping-payer')?.value || 'CUSTOMER';
    const shippingMethod = document.getElementById('form-order-shipping-method')?.value || '';
    const trackingCode = document.getElementById('form-order-tracking-code')?.value || '';
    const recipientName = document.getElementById('form-order-recipient-name')?.value || '';
    const recipientPhone = document.getElementById('form-order-recipient-phone')?.value || '';
    const showCodOnDelivery = document.getElementById('form-order-show-cod') ? (document.getElementById('form-order-show-cod').checked ? 1 : 0) : 1;
    const discount = parseFloat(document.getElementById('form-order-discount').value) || 0;
    const vatRate = parseFloat(document.getElementById('form-order-vat-rate').value) || 0;
    const deposit = parseFloat(document.getElementById('form-order-deposit').value) || 0;
    const notes = document.getElementById('form-order-notes').value;

    const items = [];
    document.querySelectorAll('.order-item-row').forEach(r => {
      const name = r.querySelector('.item-name').value.trim();
      if (name) {
        items.push({
          item_name: name,
          quantity: parseInt(r.querySelector('.item-qty').value) || 1,
          unit: r.querySelector('.item-unit').value || 'tờ',
          unit_cost: parseFloat(r.querySelector('.item-cost').value) || 0,
          unit_price: parseFloat(r.querySelector('.item-price').value) || 0,
          specs: r.querySelector('.item-specs').value || '',
          delivery_time: (r.querySelector('.item-delivery-time')?.value || '').trim(),
          imposition_info: r.querySelector('.item-imposition')?.value || '',
          supplier_id: r.querySelector('.item-supplier').value || null,
          file_url: r.querySelector('.item-file').value || ''
        });
      }
    });

    if (items.length === 0) {
      alert('Vui lòng thêm ít nhất 1 ấn phẩm in!');
      return;
    }

    try {
      const isEdit = this.state.orderModalMode === 'EDIT';

      // Guard: nếu mode EDIT mà không có ID thì báo lỗi ngay
      if (isEdit && !this.state.editingOrderId) {
        alert('Lỗi: Không xác định được đơn hàng cần sửa. Vui lòng thử lại.');
        return;
      }

      const url = isEdit ? `/api/orders/${this.state.editingOrderId}` : '/api/orders';
      const method = isEdit ? 'PUT' : 'POST';

      const body = {
        customer_id: customerId,
        contact_id: contactId,
        delivery_deadline: deadline,
        delivery_time_text: deliveryTimeText,
        shipping_address: address,
        shipping_fee: shippingFee,
        shipping_payer: shippingPayer,
        shipping_method: shippingMethod,
        tracking_code: trackingCode,
        recipient_name: recipientName,
        recipient_phone: recipientPhone,
        show_cod_on_delivery: showCodOnDelivery,
        discount_amount: discount,
        vat_rate: vatRate,
        notes,
        items
      };

      // Chỉ gửi deposit khi tạo mới
      if (!isEdit) {
        body.type = type;
        body.deposit_amount = deposit;
      }

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      const data = await res.json();
      if (!res.ok) {
        alert('Lỗi: ' + (data.error || 'Không thể lưu đơn hàng'));
        return;
      }

      if (data.success) {
        const verb = isEdit ? 'Cập nhật' : 'Tạo';
        alert(`${verb} [${data.code}] thành công!`);
        this.state.orderModalMode = 'CREATE';
        this.state.editingOrderId = null;
        this.closeModals();
        // Đợi modal đóng xong rồi mới switch tab & load lại danh sách
        setTimeout(() => {
          this.switchTab('orders');
          this.loadDashboard();
        }, 100);
      }
    } catch (err) {
      alert('Lỗi lưu đơn hàng: ' + err.message);
    }
  },

  // ==========================================
  // PAYMENT / THU CỌC MODAL
  // ==========================================
  openPaymentModal(orderId, orderCode, customerName, remaining) {
    this.state.currentActiveOrderId = orderId;
    document.getElementById('pay-order-code').textContent = orderCode;
    document.getElementById('pay-customer-name').textContent = customerName;
    document.getElementById('pay-remaining-amount').textContent = this.formatCurrency(remaining);
    document.getElementById('pay-amount').value = remaining > 0 ? remaining : '';

    document.getElementById('modal-payment').classList.add('active');
  },

  async submitPayment() {
    const orderId = this.state.currentActiveOrderId;
    const amount = parseFloat(document.getElementById('pay-amount').value);
    const type = document.getElementById('pay-type').value;
    const method = document.getElementById('pay-method').value;
    const refCode = document.getElementById('pay-ref').value;

    if (!amount || amount <= 0) {
      alert('Vui lòng nhập số tiền hợp lệ!');
      return;
    }

    try {
      const res = await fetch(`/api/orders/${orderId}/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount,
          type,
          payment_method: method,
          ref_code: refCode
        })
      });

      const data = await res.json();
      if (data.success) {
        alert('Ghi nhận thanh toán thành công!');
        this.closeModals();
        this.loadOrders();
        this.loadDashboard();
      }
    } catch (err) {
      alert('Lỗi thu tiền: ' + err.message);
    }
  },

  // ==========================================
  // DELIVERY MANAGEMENT MODAL & LOGIC
  // ==========================================
  async openDeliveryModal(orderId) {
    try {
      const res = await fetch(`/api/orders/${orderId}`);
      const o = await res.json();
      if (!o || !o.id) {
        alert('Không tìm thấy thông tin đơn hàng!');
        return;
      }

      document.getElementById('delivery-order-id').value = o.id;
      document.getElementById('delivery-info-code').textContent = o.code;
      document.getElementById('delivery-info-customer').textContent = `${o.customer_name} (${o.customer_phone || ''})`;
      document.getElementById('delivery-info-remaining').textContent = this.formatCurrency(o.remaining_amount || 0);
      document.getElementById('delivery-info-total').textContent = this.formatCurrency(o.total_selling || 0);

      document.getElementById('delivery-form-status').value = ['PRODUCED', 'DELIVERING', 'COMPLETED'].includes(o.status) ? o.status : 'DELIVERING';
      document.getElementById('delivery-form-fee').value = o.shipping_fee || 0;
      document.getElementById('delivery-form-payer').value = o.shipping_payer || 'CUSTOMER';
      document.getElementById('delivery-form-method').value = o.shipping_method || 'Ahamove';
      document.getElementById('delivery-form-tracking').value = o.tracking_code || '';
      document.getElementById('delivery-form-recipient-name').value = o.recipient_name || o.contact_name || o.customer_name || '';
      document.getElementById('delivery-form-recipient-phone').value = o.recipient_phone || o.contact_phone || o.customer_phone || '';
      document.getElementById('delivery-form-address').value = o.shipping_address || o.customer_full_address || '';
      document.getElementById('delivery-form-notes').value = o.delivery_notes || '';
      const deliveryShowCod = document.getElementById('delivery-form-show-cod');
      if (deliveryShowCod) {
        if (o.show_cod_on_delivery !== undefined && o.show_cod_on_delivery !== null) {
          deliveryShowCod.checked = (o.show_cod_on_delivery === 1 || o.show_cod_on_delivery === true || o.show_cod_on_delivery === '1');
        } else {
          deliveryShowCod.checked = !(o.default_show_cod === 0 || o.default_show_cod === '0');
        }
      }

      document.getElementById('modal-delivery').classList.add('active');
    } catch (err) {
      alert('Lỗi khi mở giao diện giao hàng: ' + err.message);
    }
  },

  async saveDeliveryInfo() {
    const orderId = document.getElementById('delivery-order-id').value;
    if (!orderId) return;

    const status = document.getElementById('delivery-form-status').value;
    const shipping_fee = parseFloat(document.getElementById('delivery-form-fee').value) || 0;
    const shipping_payer = document.getElementById('delivery-form-payer').value;
    const shipping_method = document.getElementById('delivery-form-method').value;
    const tracking_code = document.getElementById('delivery-form-tracking').value.trim();
    const recipient_name = document.getElementById('delivery-form-recipient-name').value.trim();
    const recipient_phone = document.getElementById('delivery-form-recipient-phone').value.trim();
    const shipping_address = document.getElementById('delivery-form-address').value.trim();
    const delivery_notes = document.getElementById('delivery-form-notes').value.trim();
    const show_cod_on_delivery = document.getElementById('delivery-form-show-cod') ? (document.getElementById('delivery-form-show-cod').checked ? 1 : 0) : 1;

    try {
      const res = await fetch(`/api/orders/${orderId}/delivery`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status,
          shipping_fee,
          shipping_payer,
          shipping_method,
          tracking_code,
          recipient_name,
          recipient_phone,
          shipping_address,
          delivery_notes,
          show_cod_on_delivery
        })
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        alert('Lỗi cập nhật giao hàng: ' + (data.error || 'Có lỗi xảy ra'));
        return;
      }

      alert('Đã cập nhật thông tin vận chuyển thành công!');
      this.closeModals();
      this.loadOrders();
      this.loadDashboard();
    } catch (err) {
      alert('Lỗi kết nối máy chủ: ' + err.message);
    }
  },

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
      if (container) {
        container.innerHTML = suppliers.map(s => `
          <div class="card-panel" style="margin-bottom:0; display:flex; flex-direction:column; justify-content:space-between;">
            <div>
              <div style="display:flex; justify-content:space-between; align-items:flex-start;">
                <h3 style="font-size:16px; font-weight:700; color:var(--primary-light);">${s.name}</h3>
                <span class="badge ${s.printing_count > 0 ? 'badge-producing' : 'badge-draft'}">
                  ${s.printing_count} job đang in
                </span>
              </div>
              <div style="font-size:12.5px; color:var(--text-muted); margin:8px 0;">
                <strong>🎯 Thế mạnh:</strong> ${s.specialties || 'Đa dạng'}
              </div>
              <div style="font-size:12px; color:var(--text-dim); line-height:1.6;">
                <div>📞 <strong>SĐT:</strong> ${s.phone || 'Chưa có'}</div>
                <div>📍 <strong>Địa chỉ:</strong> ${s.address || 'TP.HCM'}</div>
                <div>🏦 <strong>TK Ngân Hàng:</strong> ${s.bank_info || 'Chưa cập nhật'}</div>
                <div>🧾 <strong>Hóa đơn VAT:</strong> ${s.vat_supported ? 'Có hỗ trợ VAT' : 'Không có VAT'}</div>
              </div>
            </div>
            <div style="margin-top:14px; padding-top:12px; border-top:1px solid var(--border-subtle); display:flex; justify-content:space-between; align-items:center;">
              <span style="font-size:12px; color:var(--text-dim);">Tổng tiền đã làm:</span>
              <span style="font-weight:700; color:var(--accent-amber);">${this.formatCurrency(s.total_worked_amount)}</span>
            </div>
          </div>
        `).join('');
      }

      // Tải danh sách lệnh chuyển xưởng
      await this.loadSupplierJobs();
    } catch (err) {
      console.error('Error loading suppliers:', err);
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
    document.getElementById('modal-supplier').classList.add('active');
  },

  async saveSupplier() {
    const name = document.getElementById('sup-name').value.trim();
    if (!name) {
      alert('Vui lòng nhập tên xưởng in!');
      return;
    }
    const phone = document.getElementById('sup-phone').value;
    const specialties = document.getElementById('sup-specs').value;
    const address = document.getElementById('sup-address').value;
    const bank_info = document.getElementById('sup-bank').value;

    try {
      await fetch('/api/suppliers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, phone, specialties, address, bank_info, vat_supported: 1 })
      });
      this.closeModals();
      this.loadSuppliers();
    } catch (err) {
      alert('Lỗi lưu xưởng: ' + err.message);
    }
  },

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

  async loadCustomers() {
    try {
      const [res, tierStatusRes] = await Promise.all([
        fetch('/api/customers'),
        fetch('/api/tier-policy-status').catch(() => null),
        this.loadPriceListOptions()
      ]);
      const customers = await res.json();
      let tierEnabled = true;
      if (tierStatusRes && tierStatusRes.ok) {
        const ts = await tierStatusRes.json();
        tierEnabled = ts.enabled !== false;
      }
      this.state.tierSystemEnabled = tierEnabled;
      this.state.customers = customers;

      // Đồng bộ dropdown chọn Khách hàng trong Bộ Tính Giá
      const calcCustSel = document.getElementById('calc-customer-select');
      if (calcCustSel) {
        const curVal = calcCustSel.value;
        calcCustSel.innerHTML = '<option value="">⭐ Khách lẻ / Bảng Giá Mặc Định (Hệ Thống)</option>' +
          customers.map(c => `<option value="${c.id}">${c.name}${c.price_list_name ? ' • 💲 ' + c.price_list_name : ''}</option>`).join('');
        calcCustSel.value = curVal;
      }

      // Ẩn/hiện cột Hạng & DS Tháng và mục chọn hạng trong modal khi Admin tắt chính sách phân hạng
      document.querySelectorAll('#customers-main-table th.col-tier-info').forEach(th => {
        th.style.display = tierEnabled ? '' : 'none';
      });
      const tierGroup = document.getElementById('cust-tier-override-group');
      if (tierGroup) tierGroup.style.display = tierEnabled ? '' : 'none';

      const tbody = document.getElementById('customers-table-tbody');
      if (!tbody) return;

      tbody.innerHTML = customers.map(c => {
        const contactsList = c.contacts.map(ct => `
          <span style="display:inline-block; background:var(--bg-elevated); padding:2px 6px; border-radius:4px; font-size:11px; margin:2px;">
            👤 ${ct.name} (${ct.phone || ''})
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

        return `
          <tr>
            <td class="cell-nowrap"><strong>${c.code || 'KH'}</strong></td>
            <td style="min-width: 170px; max-width: 240px;" class="cell-wrap">
              <div style="font-weight:600; font-size:13.5px;">${c.name}</div>
              <div style="font-size:11.5px; color:var(--text-dim); line-height:1.3;">${c.address || ''}</div>
            </td>
            <td class="cell-nowrap">${c.phone || ''}</td>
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
              ${c.tax_code ? `<div><strong>MST:</strong> ${c.tax_code}</div><div>${c.tax_company || ''}</div>` : '<span style="color:var(--text-dim);">Không lấy HĐ</span>'}
            </td>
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
    } catch (err) {
      console.error('Error loading customers:', err);
    }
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

  openNewCustomerModal(prefill = {}) {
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
    const tierEl = document.getElementById('cust-tier-override');
    if (tierEl) tierEl.value = '';
    const pinEl = document.getElementById('cust-portal-pin');
    if (pinEl) pinEl.value = '';
    const pinHint = document.getElementById('cust-portal-pin-hint');
    if (pinHint) pinHint.textContent = 'Khách dùng SĐT + PIN này để đăng nhập Web-to-Print (/portal)';
    document.getElementById('cust-tax-company').value = '';
    document.getElementById('cust-tax-code').value = '';
    document.getElementById('cust-tax-email').value = '';
    document.getElementById('modal-customer').classList.add('active');
  },

  openEditCustomerModal(customerId) {
    const c = this.state.customers.find(item => item.id === customerId);
    if (!c) {
      alert('Không tìm thấy thông tin khách hàng!');
      return;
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
    const tierOverride = document.getElementById('cust-tier-override')?.value || '';
    const portalPin = (document.getElementById('cust-portal-pin')?.value || '').trim();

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
        tier_override: tierOverride || null,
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
  },

  // ==========================================
  // IN ẤN: PRINT QUOTE & JOB TICKET
  // ==========================================
  // IN ẤN: BÁO GIÁ / ĐƠN HÀNG / PHIẾU GIAO / LỆNH XƯỞNG
  // ==========================================
  // IN ẤN (PHIẾU BÁN / BÁO GIÁ / LỆNH XƯỞNG / PHIẾU GIAO)
  // forceQuoteTitle: true nếu muốn ép tiêu đề là "PHIẾU BÁO GIÁ" kể cả khi đã là Đơn Hàng (đã chốt)
  async printQuote(orderId, forceQuoteTitle = false) {
    let order = this.state.orders.find(o => o.id === orderId);
    if (!order || !order.items || order.items.length === 0) {
      try {
        const res = await fetch(`/api/orders/${orderId}`);
        order = await res.json();
      } catch (e) {
        console.error('Lỗi tải chi tiết đơn để in:', e);
      }
    }
    if (!order) return;

    const isQuoteMode = forceQuoteTitle || order.type === 'QUOTE';
    const S = await this.getPrintSettings();
    const C = S.primary_color || '#0284c7';
    const lines = t => (t || '').split('\n').filter(Boolean).map(l => `<div>• ${l}</div>`).join('');
    const printable = document.getElementById('printable-area');

    // Thời gian giao hàng: ưu tiên giá trị chỉnh khi lập báo giá/đơn hàng
    const hasItemDeliveryTimes = (order.items || []).some(it => it.delivery_time && String(it.delivery_time).trim());
    const deliveryTimeSummary = (order.delivery_time_text && String(order.delivery_time_text).trim())
      ? `${order.delivery_time_text} kể từ ngày chốt đơn & duyệt file.`
      : (hasItemDeliveryTimes
        ? 'Theo thời gian hẹn giao cụ thể của từng hạng mục ở bảng trên (tính từ lúc chốt đơn & duyệt file).'
        : '5 - 7 ngày làm việc kể từ ngày chốt đơn & duyệt file.');

    printable.innerHTML = `
      <div class="print-header" style="border-bottom-color:${C};">
        <div class="print-logo-box">
          <img src="/assets/logo.png" alt="In Tia Chớp" onerror="this.style.display='none'">
          <div>
            <h2 style="color:${C};">${S.company_name || 'CÔNG TY IN TIA CHỚP'}</h2>
            <div style="font-size:8.8pt; color:#1e293b; font-weight:700;">${S.company_slogan || 'Dịch Vụ & Thương Mại In Ấn Chuyên Nghiệp'}</div>
            <div style="font-size:8.5pt; color:#475569;">Hotline / Zalo: <strong>${S.company_hotline || ''}</strong> • Email: ${S.company_email || ''}</div>
            ${S.company_address ? `<div style="font-size:8.5pt; color:#475569;">Địa chỉ: ${S.company_address}${S.company_tax_code ? ' • MST: ' + S.company_tax_code : ''}</div>` : ''}
          </div>
        </div>
        <div class="print-company-info">
          <div style="font-size:13pt; font-weight:800; color:${C}; text-transform:uppercase; margin-bottom:2px;">
            ${isQuoteMode ? 'PHIẾU BÁO GIÁ' : 'XÁC NHẬN ĐƠN HÀNG'}
          </div>
          <div>Mã Phiếu: <strong>${order.code}</strong></div>
          <div>Ngày Lập: <strong>${new Date(order.created_at).toLocaleDateString('vi-VN')}</strong></div>
          ${!isQuoteMode && order.delivery_deadline ? `<div>Hạn Giao: <strong>${new Date(order.delivery_deadline).toLocaleDateString('vi-VN')}</strong></div>` : ''}
        </div>
      </div>

      <div class="print-customer-box">
        <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px;">
          <div><strong>Khách hàng:</strong> <span style="font-size:10pt; font-weight:700; color:#0f172a;">${order.customer_name}</span></div>
          ${order.contact_name ? `<div><strong>Người liên hệ:</strong> ${order.contact_name}${order.contact_phone ? ' - <strong>' + order.contact_phone + '</strong>' : ''}</div>` : ''}
        </div>
        <div style="margin-top:3px;"><strong>Địa chỉ giao hàng:</strong> ${order.shipping_address || 'Theo thỏa thuận'}</div>
      </div>

      <table class="print-table">
        <thead>
          <tr>
            <th style="width:36px; text-align:center;">STT</th>
            <th>Tên Ấn Phẩm &amp; Quy Cách Kỹ Thuật</th>
            <th style="width:65px; text-align:center;">Số Lượng</th>
            <th style="width:50px; text-align:center;">ĐVT</th>
            <th style="width:115px; text-align:right;">Đơn Giá</th>
            <th style="width:130px; text-align:right;">Thành Tiền</th>
          </tr>
        </thead>
        <tbody>
          ${order.items.map((it, idx) => `
            <tr>
              <td style="text-align:center;">${idx + 1}</td>
              <td>
                <strong style="color:#0f172a; font-size:9.5pt;">${it.item_name}</strong>
                <div style="font-size:8.8pt; color:#475569; margin-top:2px; line-height:1.4; white-space:pre-line;">${this.cleanSpecsForCustomer(it.specs) || it.specs || ''}</div>
                ${it.delivery_time ? `<div style="font-size:8.4pt; color:#0369a1; margin-top:3px;">⏱ <strong>Thời gian giao dự kiến:</strong> ${it.delivery_time}</div>` : ''}
              </td>
              <td style="text-align:center; font-weight:700;">${this.formatNumber(it.quantity)}</td>
              <td style="text-align:center;">${it.unit}</td>
              <td style="text-align:right;" class="price-cell">${this.formatNumber(it.unit_price)} đ</td>
              <td style="text-align:right; font-weight:700;" class="price-cell">${this.formatNumber(it.total_price)} đ</td>
            </tr>
          `).join('')}
          ${order.discount_amount > 0 ? `
            <tr class="print-summary-row">
              <td colspan="5" style="text-align:right; font-weight:600;">Chiết khấu khách hàng:</td>
              <td style="text-align:right; color:#dc2626; font-weight:600;" class="price-cell">-${this.formatNumber(order.discount_amount)} đ</td>
            </tr>
          ` : ''}
          ${order.vat_rate > 0 ? `
            <tr class="print-summary-row">
              <td colspan="5" style="text-align:right; font-weight:600;">Thuế GTGT (${order.vat_rate}%):</td>
              <td style="text-align:right; font-weight:600;" class="price-cell">${this.formatNumber(order.vat_amount)} đ</td>
            </tr>
          ` : ''}
          ${order.shipping_fee > 0 ? `
            <tr class="print-summary-row">
              <td colspan="5" style="text-align:right;">
                Phí vận chuyển (${order.shipping_method || 'Giao hàng'}) - 
                ${order.shipping_payer === 'SHOP'
          ? '<span style="color:#16a34a; font-weight:600;">Tia Chớp hỗ trợ ship</span>'
          : (order.shipping_payer === 'ADVANCE_COLLECT' ? '<span style="color:#d97706; font-weight:600;">Tia Chớp ứng trước (gom thu cuối tháng)</span>' : '<span style="font-weight:600;">Khách thanh toán</span>')}:
              </td>
              <td style="text-align:right; ${order.shipping_payer === 'SHOP' ? 'color:#16a34a; font-weight:600;' : 'font-weight:700;'}" class="price-cell">
                ${order.shipping_payer === 'SHOP' ? '0 đ (Freeship)' : `${this.formatNumber(order.shipping_fee)} đ`}
              </td>
            </tr>
          ` : ''}
          <tr class="print-total-row">
            <td colspan="5" style="text-align:right; font-weight:800; font-size:10.5pt; color:#0f172a; text-transform:uppercase;">TỔNG CỘNG THANH TOÁN:</td>
            <td style="text-align:right; font-weight:800; font-size:11pt; color:${C};" class="price-cell">${this.formatNumber(order.total_selling)} đ</td>
          </tr>
          ${order.deposit_amount > 0 ? `
            <tr class="print-summary-row">
              <td colspan="5" style="text-align:right;">Đã thanh toán / Tạm ứng:</td>
              <td style="text-align:right; color:#16a34a; font-weight:600;" class="price-cell">${this.formatNumber(order.deposit_amount)} đ</td>
            </tr>
            <tr class="print-summary-row" style="background:#fff1f2 !important;">
              <td colspan="5" style="text-align:right; font-weight:700; color:#be123c;">CÒN LẠI PHẢI THU:</td>
              <td style="text-align:right; font-weight:800; color:#be123c;" class="price-cell">${this.formatNumber(order.remaining_amount)} đ</td>
            </tr>
          ` : ''}
        </tbody>
      </table>

      <div class="print-terms">
        <div style="font-weight:700; color:#0f172a; margin-bottom:3px;">Điều khoản thanh toán &amp; Giao nhận:</div>
        <div>• <strong>Thời gian giao hàng:</strong> ${deliveryTimeSummary}</div>
        ${lines(isQuoteMode ? (S.quote_terms || S.order_terms) : (S.order_terms || S.quote_terms))}
        <div style="margin-top:2px;">• Thông tin tài khoản: <strong>${S.bank_name || 'Vietcombank'} ${S.bank_account || '0721000556346'} - ${S.bank_holder || 'CÔNG TY TNHH TM DV IN TIA CHỚP'}</strong>.</div>
      </div>

      <div class="print-signatures">
        <div class="sig-col">
          <strong>${S.sign_customer_label || 'ĐẠI DIỆN KHÁCH HÀNG'}</strong>
          <div style="font-size:8.5pt; color:#64748b; margin-top:2px;">(Ký &amp; Ghi rõ họ tên)</div>
          <div class="sig-space"></div>
        </div>
        <div class="sig-col">
          <strong>${S.sign_company_label || 'ĐẠI DIỆN IN TIA CHỚP'}</strong>
          <div style="font-size:8.5pt; color:#64748b; margin-top:2px;">(Ký &amp; Đóng dấu)</div>
          ${S.sign_company_image
            ? `<div style="height:68px; display:flex; align-items:center; justify-content:center; margin:4px 0;"><img src="${S.sign_company_image}" alt="Chữ ký" style="max-height:64px; max-width:170px; object-fit:contain;"></div>`
            : `<div class="sig-space"></div>`}
          <div style="font-weight:700; color:#0f172a;">${S.sign_company_name || 'Dương Trần'}</div>
        </div>
      </div>
    `;

    window.print();
  },

  async printJobTicket(orderId) {
    const order = this.state.orders.find(o => o.id === orderId);
    if (!order) return;

    const S = await this.getPrintSettings();
    const C = S.primary_color || '#0284c7';
    const printable = document.getElementById('printable-area');
    printable.innerHTML = `
      <div class="print-header" style="border-bottom-color:${C};">
        <div class="print-logo-box">
          <img src="/assets/logo.png" alt="In Tia Chớp" onerror="this.style.display='none'">
          <div>
            <h2 style="color:${C};">LỆNH SẢN XUẤT &amp; GIA CÔNG XƯỞNG</h2>
            <div style="font-size:8.8pt; color:#475569; font-weight:700;">(JOB TICKET ĐIỀU PHỐI GIA CÔNG IN ẤN)</div>
            <div style="font-size:8.5pt; color:#64748b;">Công ty TNHH TM DV In Tia Chớp • Hotline: ${S.company_hotline || ''}</div>
          </div>
        </div>
        <div class="print-company-info">
          <div style="font-size:13pt; font-weight:800; color:${C}; text-transform:uppercase; margin-bottom:2px;">JOB TICKET</div>
          <div>Mã Đơn: <strong>${order.code}</strong></div>
          <div>Ngày Đặt: <strong>${new Date(order.created_at).toLocaleDateString('vi-VN')}</strong></div>
          <div>Hạn Giao: <strong style="color:#dc2626;">${order.delivery_deadline ? new Date(order.delivery_deadline).toLocaleDateString('vi-VN') : 'HỎA TỐC'}</strong></div>
        </div>
      </div>

      <div class="print-customer-box" style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px;">
        <div><strong>Khách hàng:</strong> <span style="font-weight:700;">${order.customer_name}</span></div>
        <div><strong>Điều phối tạo đơn:</strong> ${order.created_by || 'Dương Trần'}</div>
      </div>

      <table class="print-table">
        <thead>
          <tr>
            <th style="width:36px; text-align:center;">STT</th>
            <th>Tên Ấn Phẩm &amp; Quy Cách Kỹ Thuật Xưởng</th>
            <th style="width:70px; text-align:center;">Số Lượng</th>
            <th style="width:50px; text-align:center;">ĐVT</th>
            <th style="width:130px;">Xưởng Gia Công</th>
            <th>File Thiết Kế &amp; Lưu Ý</th>
          </tr>
        </thead>
        <tbody>
          ${order.items.map((it, idx) => `
            <tr>
              <td style="text-align:center;">${idx + 1}</td>
              <td>
                <strong style="font-size:9.5pt; color:#0f172a;">${it.item_name}</strong>
                <div style="font-size:8.8pt; color:#334155; margin-top:2px; white-space:pre-line;">Quy cách: ${it.specs || 'In chuẩn'}</div>
                ${it.imposition_info ? `<div style="font-size:8.8pt; color:#0284c7; font-weight:600; margin-top:2px;">📐 Bình bài: ${it.imposition_info}</div>` : ''}
              </td>
              <td style="text-align:center; font-weight:700; font-size:10pt;">${this.formatNumber(it.quantity)}</td>
              <td style="text-align:center;">${it.unit}</td>
              <td><strong style="color:#0f172a;">${it.supplier_name || 'Xưởng gia công'}</strong></td>
              <td>
                ${it.file_url ? `<div style="word-break:break-all;">Link file: <strong>${it.file_url}</strong></div>` : '<div>File gửi qua Zalo/Drive xưởng</div>'}
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      <div class="print-terms">
        <div style="font-weight:700; color:#0f172a; margin-bottom:3px;">Yêu cầu kỹ thuật &amp; Chất lượng từ In Tia Chớp:</div>
        ${((S.job_ticket_requirements || (window.Admin && Admin.settings && Admin.settings.job_ticket_requirements) || '')).split('\n').filter(Boolean).map((l, i) => `<div>• ${l}</div>`).join('')}
      </div>

      <div class="print-signatures">
        <div class="sig-col">
          <strong>ĐIỀU PHỐI SẢN XUẤT</strong>
          <div style="font-size:8.5pt; color:#64748b; margin-top:2px;">(Ký &amp; Giao file)</div>
          ${S.sign_company_image
            ? `<div style="height:68px; display:flex; align-items:center; justify-content:center; margin:4px 0;"><img src="${S.sign_company_image}" alt="Chữ ký" style="max-height:64px; max-width:170px; object-fit:contain;"></div>`
            : `<div class="sig-space"></div>`}
          <div style="font-weight:700; color:#0f172a;">${S.sign_company_name || order.created_by || 'Dương Trần'}</div>
        </div>
        <div class="sig-col">
          <strong>XÁC NHẬN TỪ XƯỞNG</strong>
          <div style="font-size:8.5pt; color:#64748b; margin-top:2px;">(Ký nhận lệnh in &amp; Cam kết tiến độ)</div>
          <div class="sig-space"></div>
          <div style="color:#94a3b8;">........................................</div>
        </div>
      </div>
    `;

    window.print();
  },

  async printDeliveryNote(orderId) {
    try {
      let order = this.state.orders.find(o => o.id === orderId);
      if (!order || !order.items || order.items.length === 0) {
        const res = await fetch(`/api/orders/${orderId}`);
        order = await res.json();
      }
      if (!order || !order.id) {
        alert('Không tìm thấy thông tin đơn hàng để in phiếu giao hàng!');
        return;
      }

      const S = await this.getPrintSettings();
      const C = S.primary_color || '#0284c7';
      const printable = document.getElementById('printable-area');

      const recipientName = order.recipient_name || order.contact_name || order.customer_name || 'Khách hàng';
      const recipientPhone = order.recipient_phone || order.contact_phone || order.customer_phone || '';
      const deliveryAddress = order.shipping_address || order.customer_full_address || 'Nhận tại văn phòng';
      const shippingMethod = order.shipping_method || 'Giao hàng';
      const trackingCode = order.tracking_code ? ` - Vận đơn: <strong>${order.tracking_code}</strong>` : '';

      // Cờ ẩn COD lưu trên từng đơn (đồng bộ từ khách hàng khi sửa khách; có thể chỉnh riêng từng đơn)
      const isCodHidden = (
        order.show_cod_on_delivery === 0 ||
        order.show_cod_on_delivery === false ||
        order.show_cod_on_delivery === '0'
      );

      printable.innerHTML = `
        <div class="print-header" style="border-bottom-color:${C};">
          <div class="print-logo-box">
            <img src="/assets/logo.png" alt="In Tia Chớp" onerror="this.style.display='none'">
            <div>
              <h2 style="color:${C};">${S.company_name || 'CÔNG TY IN TIA CHỚP'}</h2>
              <div style="font-size:8.8pt; color:#1e293b; font-weight:700;">${S.company_slogan || 'Dịch Vụ & Thương Mại In Ấn Chuyên Nghiệp'}</div>
              <div style="font-size:8.5pt; color:#475569;">Hotline giao nhận: <strong>${S.company_hotline || '0917 667 937'}</strong> • Email: ${S.company_email || ''}</div>
              ${S.company_address ? `<div style="font-size:8.5pt; color:#475569;">Địa chỉ xuất kho: ${S.company_address}</div>` : ''}
            </div>
          </div>
          <div class="print-company-info">
            <div style="font-size:13pt; font-weight:800; color:${C}; text-transform:uppercase; margin-bottom:2px;">PHIẾU GIAO HÀNG</div>
            <div>Mã Đơn: <strong>${order.code}</strong></div>
            <div>Ngày Giao: <strong>${new Date().toLocaleDateString('vi-VN')}</strong></div>
            <div>Hình Thức: <strong>${shippingMethod}</strong>${trackingCode}</div>
          </div>
        </div>

        <div class="print-customer-box">
          <div style="display:grid; grid-template-columns: 1.2fr 1fr; gap:16px;">
            <div>
              <div><strong>Người nhận hàng:</strong> <span style="font-size:10pt; font-weight:700; color:#0f172a;">${recipientName}</span></div>
              <div style="margin-top:2px;"><strong>Điện thoại:</strong> <span style="font-size:10.5pt; font-weight:800; color:${C};">${recipientPhone}</span></div>
              <div style="margin-top:2px;"><strong>Địa chỉ giao:</strong> ${deliveryAddress}</div>
            </div>
            <div>
              <div><strong>Khách hàng / Đơn vị:</strong> ${order.customer_name}</div>
              <div style="margin-top:2px;"><strong>Hạn giao / Hẹn khách:</strong> ${order.delivery_deadline ? new Date(order.delivery_deadline).toLocaleDateString('vi-VN') : 'Trong ngày'}</div>
              ${order.delivery_notes ? `<div style="color:#b91c1c; font-weight:700; margin-top:2px;">Lưu ý shipper: ${order.delivery_notes}</div>` : ''}
            </div>
          </div>
        </div>

        <table class="print-table">
          <thead>
            <tr>
              <th style="width:36px; text-align:center;">STT</th>
              <th>Tên Ấn Phẩm Bàn Giao &amp; Quy Cách</th>
              <th style="width:75px; text-align:center;">Số Lượng</th>
              <th style="width:55px; text-align:center;">ĐVT</th>
              <th style="width:160px; text-align:center;">Tình Trạng Hàng</th>
            </tr>
          </thead>
          <tbody>
            ${(order.items || []).map((it, idx) => `
              <tr>
                <td style="text-align:center;">${idx + 1}</td>
                <td>
                  <strong style="font-size:9.5pt; color:#0f172a;">${it.item_name}</strong>
                  <div style="font-size:8.8pt; color:#475569; margin-top:2px; line-height:1.4; white-space:pre-line;">${this.cleanSpecsForCustomer(it.specs) || it.specs || 'Thành phẩm đóng gói cẩn thận'}</div>
                </td>
                <td style="text-align:center; font-weight:700; font-size:10pt;">${this.formatNumber(it.quantity)}</td>
                <td style="text-align:center;">${it.unit || 'bộ'}</td>
                <td style="text-align:center; color:#334155; font-size:8.8pt;">[ &nbsp; ] Đầy đủ, nguyên vẹn</td>
              </tr>
            `).join('')}
          </tbody>
        </table>

        <div style="margin-top:12px; display:flex; justify-content:space-between; align-items:flex-start; background:#fff7ed; padding:10px 14px; border:1px solid #fed7aa; border-radius:6px; page-break-inside:avoid;">
          <div style="font-size:8.8pt; color:#9a3412; line-height:1.45;">
            <div>• Quý khách vui lòng kiểm tra kỹ số lượng và tình trạng ấn phẩm trước khi ký nhận.</div>
            <div>• Mọi thắc mắc xin vui lòng gọi hotline <strong>${S.company_hotline || '0917 667 937'}</strong> để được hỗ trợ tức thì.</div>
          </div>
          <div style="text-align:right; font-size:9.5pt; flex-shrink:0; padding-left:16px;">
            ${order.shipping_fee > 0 ? `
              <div style="white-space:nowrap;">Cước phí vận chuyển: <strong>${this.formatNumber(order.shipping_fee)} đ</strong> 
                <span style="font-size:8.5pt; font-weight:600; color:${order.shipping_payer === 'SHOP' ? '#16a34a' : (order.shipping_payer === 'ADVANCE_COLLECT' ? '#d97706' : '#0284c7')};">
                  (${order.shipping_payer === 'SHOP'
            ? 'Tia Chớp hỗ trợ / Freeship'
            : (order.shipping_payer === 'ADVANCE_COLLECT' ? '⚡ Tia Chớp ứng trước - Gom thu cuối tháng' : 'Khách thanh toán')})
                </span>
              </div>
            ` : ''}
            ${isCodHidden ? '' : `
              <div style="font-size:11pt; font-weight:800; color:#b91c1c; margin-top:3px; white-space:nowrap;">
                TIỀN THU HỘ (COD): ${order.remaining_amount > 0 ? this.formatNumber(order.remaining_amount) + ' đ' : '0 đ (Đã thanh toán đủ)'}
              </div>
            `}
          </div>
        </div>

        <div class="print-signatures">
          <div class="sig-col">
            <strong>NGƯỜI GIAO HÀNG / TÀI XẾ</strong>
            <div style="font-size:8.5pt; color:#64748b; margin-top:2px;">(Ký &amp; Ghi rõ họ tên)</div>
            <div class="sig-space"></div>
          </div>
          <div class="sig-col">
            <strong>ĐIỀU PHỐI XUẤT KHO</strong>
            <div style="font-size:8.5pt; color:#64748b; margin-top:2px;">(Ký &amp; Xác nhận xuất kho)</div>
            ${S.sign_company_image
              ? `<div style="height:68px; display:flex; align-items:center; justify-content:center; margin:4px 0;"><img src="${S.sign_company_image}" alt="Chữ ký" style="max-height:64px; max-width:170px; object-fit:contain;"></div>`
              : `<div class="sig-space"></div>`}
            <div style="font-weight:700; color:#0f172a;">${S.sign_company_name || order.created_by || 'Dương Trần'}</div>
          </div>
          <div class="sig-col">
            <strong>NGƯỜI NHẬN HÀNG</strong>
            <div style="font-size:8.5pt; color:#64748b; margin-top:2px;">(Ký &amp; Xác nhận đã nhận đủ hàng)</div>
            <div class="sig-space"></div>
          </div>
        </div>
      `;

      window.print();
    } catch (err) {
      alert('Lỗi in phiếu giao hàng: ' + err.message);
    }
  },

  // ==========================================
  // XUẤT / NHẬP EXCEL DỮ LIỆU (IMPORT & EXPORT)
  // ==========================================
  exportOrdersExcel() {
    window.location.href = '/api/excel/orders/export';
  },

  exportSupplierJobsExcel() {
    const sup = document.getElementById('supplier-jobs-filter-sup')?.value || 'ALL';
    const status = document.getElementById('supplier-jobs-filter-status')?.value || 'ALL';
    window.location.href = `/api/excel/supplier-jobs/export?supplier_id=${encodeURIComponent(sup)}&status=${encodeURIComponent(status)}`;
  },

  exportCustomersExcel() {
    window.location.href = '/api/excel/customers/export';
  },

  triggerImportCustomers() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx, .xls';
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      if (!confirm(`Xác nhận nhập danh sách khách hàng từ file [${file.name}]?`)) return;

      try {
        const buf = await file.arrayBuffer();
        const res = await fetch('/api/excel/customers/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
          body: buf
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Lỗi nhập dữ liệu');

        alert(`✅ ${data.message}`);
        await this.loadCustomers();
      } catch (err) {
        alert('Lỗi nhập Excel: ' + err.message);
      }
    };
    input.click();
  },

  exportSuppliersExcel() {
    window.location.href = '/api/excel/suppliers/export';
  },

  triggerImportSuppliers() {
    if (!['ADMIN', 'COORDINATOR'].includes(this.state.currentRole)) {
      return alert('Chỉ Quản trị viên (Admin) hoặc Điều phối xưởng mới có quyền nhập danh sách xưởng in.');
    }

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx, .xls';
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      if (!confirm(`Xác nhận nhập danh sách xưởng in từ file [${file.name}]?`)) return;

      try {
        const buf = await file.arrayBuffer();
        const res = await fetch('/api/excel/suppliers/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
          body: buf
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Lỗi nhập dữ liệu');

        alert(`✅ ${data.message}`);
        await this.loadSuppliers();
      } catch (err) {
        alert('Lỗi nhập Excel: ' + err.message);
      }
    };
    input.click();
  },

  // ==========================================
  // HELPERS & DYNAMIC CATALOG
  // ==========================================
  onOffsetPaperChange() {
    const offSel = document.getElementById('calc-off-paper');
    const gsmEl = document.getElementById('calc-off-gsm');
    if (!offSel || !gsmEl) return;
    const opt = offSel.selectedOptions[0];
    const gsmFromAttr = opt?.dataset?.gsm ? parseInt(opt.dataset.gsm) : 0;
    const m = String(offSel.value || '').match(/(\d{2,3})/);
    const nextGsm = gsmFromAttr || (m ? parseInt(m[1]) : 0);
    if (nextGsm >= 40) gsmEl.value = nextGsm;
  },

  async refreshPaperDropdowns() {
    try {
      let papers = [];
      const res = await fetch('/api/admin/papers');
      if (res.ok) {
        papers = await res.json();
      } else {
        const pubRes = await fetch('/api/portal/catalog');
        if (pubRes.ok) {
          const cat = await pubRes.json();
          papers = cat.papers || [];
        }
      }
      if (!Array.isArray(papers) || papers.length === 0) return;

      const activePapers = papers.filter(p => p.is_active !== 0);
      const optionsHtml = activePapers.map(p => {
        const priceNote = p.cost_per_sheet ? ` (${p.cost_per_sheet.toLocaleString('vi-VN')} đ/tờ)` : '';
        const gsmAttr = p.gsm ? ` data-gsm="${p.gsm}"` : '';
        return `<option value="${p.code}"${gsmAttr}>${p.name}${priceNote}</option>`;
      }).join('');

      ['calc-dig-paper', 'calc-off-paper'].forEach(selId => {
        const sel = document.getElementById(selId);
        if (!sel) return;
        const curVal = sel.value;
        sel.innerHTML = optionsHtml;
        if (curVal && activePapers.some(p => p.code === curVal)) {
          sel.value = curVal;
        }
      });
      this.onOffsetPaperChange();
    } catch (e) {
      console.warn('Lỗi refreshPaperDropdowns:', e.message);
    }
  },

  closeModals() {
    document.querySelectorAll('.modal-overlay').forEach(m => m.classList.remove('active'));
  },

  formatCurrency(amount) {
    if (isNaN(amount) || amount === null || amount === undefined) return '0 đ';
    return new Intl.NumberFormat('vi-VN').format(Math.round(amount)) + ' đ';
  },

  formatNumber(amount) {
    if (isNaN(amount) || amount === null || amount === undefined) return '0';
    return new Intl.NumberFormat('vi-VN').format(Math.round(amount));
  }
};

// App.init() được gọi bởi Auth sau khi đăng nhập thành công (xem /js/auth.js)
