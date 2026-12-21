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
    ADMIN: ['dashboard', 'pricing', 'orders', 'suppliers', 'customers', 'cskh', 'fanpage', 'seo', 'sales', 'finance', 'management', 'admin'],
    SALES: ['dashboard', 'pricing', 'orders', 'customers', 'cskh', 'fanpage', 'seo', 'sales'],
    ACCOUNTANT: ['dashboard', 'orders', 'customers', 'sales', 'finance', 'management'],
    COORDINATOR: ['dashboard', 'orders', 'suppliers', 'fanpage', 'seo', 'sales']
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
      const runGlobalSearch = (val) => {
        const q = String(val || '').trim();
        this.state.filters.q = q;
        if (q && this.state.activeTab !== 'orders') {
          this.state.activeTab = 'orders';
          document.querySelectorAll('#main-nav .nav-item').forEach(item => {
            item.classList.toggle('active', item.getAttribute('data-tab') === 'orders');
          });
          document.querySelectorAll('.tab-view').forEach(view => {
            view.classList.toggle('active', view.id === 'tab-orders');
          });
          const titleEl = document.getElementById('page-title');
          if (titleEl) titleEl.textContent = 'Quản Lý Báo Giá & Đơn Hàng';
        }
        this.loadOrders();
      };
      searchInput.addEventListener('input', (e) => {
        clearTimeout(debounceTimeout);
        debounceTimeout = setTimeout(() => runGlobalSearch(e.target.value), 250);
      });
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          clearTimeout(debounceTimeout);
          runGlobalSearch(searchInput.value);
        } else if (e.key === 'Escape') {
          searchInput.value = '';
          runGlobalSearch('');
        }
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
      fanpage: 'AI Tự Vận Hành & Chăm Sóc Fanpage',
      seo: 'Đội SEO AI Tự Vận Hành (intiachop.com)',
      sales: 'Đội Sales AI Tự Vận Hành & Chốt Đơn',
      finance: 'Dòng Tiền, Sổ Công Nợ & Thuế',
      management: 'Báo Cáo Quản Trị & Chỉ Số Điều Hành (BI Analytics)',
      admin: 'Quản Trị Hệ Thống'
    };
    const titleEl = document.getElementById('page-title');
    if (titleEl) titleEl.textContent = titles[tabId] || 'Tia Chớp ERP';

    // Refresh dữ liệu theo tab
    if (tabId === 'dashboard') { this.loadDashboard(); if (window.AIBrain) AIBrain.loadCfoForecast(); }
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
    if (tabId === 'fanpage' && window.FanpageAI) window.FanpageAI.loadOverview();
    if (tabId === 'seo' && window.SeoAI) window.SeoAI.loadOverview();
    if (tabId === 'sales' && window.SalesAI) window.SalesAI.loadOverview();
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

      // Doanh thu Ngày / Tháng / Năm
      const isSalesRole = (this.state.currentRole === 'SALES');
      const pl = data.periodLabels || {};
      const setPeriodCard = (prefix, rev, cnt, profit, labelTxt) => {
        const valEl = document.getElementById(`stat-rev-${prefix}`);
        const subEl = document.getElementById(`stat-rev-${prefix}-sub`);
        const lblEl = document.getElementById(`stat-rev-${prefix}-label`);
        if (valEl) valEl.textContent = this.formatCurrency(rev || 0);
        if (lblEl && labelTxt) lblEl.textContent = `(${labelTxt})`;
        if (subEl) {
          subEl.textContent = isSalesRole
            ? `${cnt || 0} đơn hàng`
            : `${cnt || 0} đơn • Lãi gộp: ${this.formatCurrency(profit || 0)}`;
        }
      };
      setPeriodCard('today', data.summary.revenue_today, data.summary.orders_today, data.summary.profit_today, pl.today);
      setPeriodCard('month', data.summary.revenue_month, data.summary.orders_month, data.summary.profit_month, pl.month);
      setPeriodCard('year', data.summary.revenue_year, data.summary.orders_year, data.summary.profit_year, pl.year);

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

    const esc = (s) => this.escapeHtml(s);
    tbody.innerHTML = orders.map(o => `
      <tr>
        <td><strong>${esc(o.code)}</strong></td>
        <td>
          <div style="font-weight:600;">${esc(o.customer_name)}</div>
          <div style="font-size:11px; color:var(--text-dim);">${esc(o.customer_code)}</div>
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
      // Bổ sung các dòng Decal đặc thù có sẵn bảng giá trong pricing.js nếu chưa có trong bảng papers
      const extraDecals = [
        { code: 'DECAL_GIAY', name: 'Decal Giấy Đế Trắng/Vàng' },
        { code: 'DECAL_SUA', name: 'Decal Nhựa Sữa (Chống nước)' },
        { code: 'DECAL_TRONG', name: 'Decal Nhựa Trong Suốt' },
        { code: 'DECAL_XIBAC', name: 'Decal Xi Bạc / Xi Vàng' },
        { code: 'DECAL_7MAU', name: 'Decal 7 Màu (Hologram)' },
        { code: 'DECAL_VO', name: 'Decal Vỡ (Tem bảo hành)' }
      ].filter(d => !activePapers.some(p => p.code === d.code));
      const allDigPapers = [...activePapers, ...extraDecals];

      const buildOpts = (list, withPrice) => list.map(p => {
        const priceNote = (withPrice && p.cost_per_sheet) ? ` (${p.cost_per_sheet.toLocaleString('vi-VN')} đ/tờ)` : '';
        const gsmAttr = p.gsm ? ` data-gsm="${p.gsm}"` : '';
        return `<option value="${p.code}"${gsmAttr}>${p.name}${priceNote}</option>`;
      }).join('');

      [
        { id: 'calc-dig-paper', list: allDigPapers, withPrice: true },
        { id: 'erp-quick-paper', list: allDigPapers, withPrice: false },
        { id: 'calc-off-paper', list: activePapers, withPrice: true }
      ].forEach(({ id, list, withPrice }) => {
        const sel = document.getElementById(id);
        if (!sel) return;
        const curVal = sel.value;
        sel.innerHTML = buildOpts(list, withPrice);
        if (curVal && list.some(p => p.code === curVal)) {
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
  },

  // Chống XSS toàn cục khi chèn chuỗi người dùng / khách hàng vào innerHTML
  escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  async parseJsonSafe(res) {
    const text = await res.text();
    try {
      return text ? JSON.parse(text) : {};
    } catch (_) {
      throw new Error(res.status >= 500 ? `Máy chủ tạm gián đoạn (HTTP ${res.status})` : `Phản hồi không hợp lệ (HTTP ${res.status})`);
    }
  },

  // Bộ phân tích câu yêu cầu in tiếng Việt dùng chung cho cả Tab Tính Giá & Modal Tạo Đơn
  parsePrintText(rawText) {
    if (window.PrintParser && typeof window.PrintParser.parse === 'function') {
      return window.PrintParser.parse(rawText);
    }
    const raw = String(rawText || '').trim();
    const s = raw.toLowerCase();
    const picked = [];

    let group = 'DIGITAL';
    let card = 'custom';
    let productName = 'Ấn phẩm in';
    let wMm = 148, hMm = 210, qty = 500, unit = 'tờ', pcsPerUnit = 1;
    let paper = 'C150', sides = 2, lamination = 'NONE', material = 'HIFLEX';
    let hasExplicitDim = false, hasExplicitQty = false, hasExplicitPaper = false, hasExplicitSides = false, hasExplicitLam = false;
    const finishing = [];

    if (/namecard|danh thiếp|card visit/.test(s)) {
      card = 'namecard'; productName = 'Namecard C300'; wMm = 90; hMm = 54; qty = 5; unit = 'hộp'; pcsPerUnit = 100; paper = 'C300'; lamination = 'MATTE_2S';
    } else if (/tem|sticker|decal|nhãn/.test(s)) {
      card = 'sticker'; productName = 'Tem / Sticker Decal'; wMm = 50; hMm = 50; qty = 500; unit = 'con'; paper = 'DECAL_GIAY'; sides = 1; lamination = 'GLOSS_1S'; finishing.push('DIE_CUT_DEMI');
    } else if (/standee|hiflex|bạt|\bpp\b|backdrop|canvas/.test(s)) {
      group = 'LARGE_FORMAT'; card = 'banner';
      productName = /standee/.test(s) ? 'Standee PP' : (/canvas/.test(s) ? 'Tranh Canvas' : 'Bạt Hiflex / Quảng cáo');
      wMm = /standee/.test(s) ? 600 : 1000; hMm = /standee/.test(s) ? 1600 : 2000;
      qty = 1; unit = /standee/.test(s) ? 'bộ' : 'tấm';
      material = /pp\b|standee/.test(s) ? 'PP' : (/canvas/.test(s) ? 'CANVAS' : 'HIFLEX');
    } else if (/lò xo|tài liệu|đóng cuốn/.test(s)) {
      group = 'DOCUMENT_SPIRAL'; card = 'doc_spiral'; productName = 'Tài liệu đóng lò xo'; wMm = 210; hMm = 297; qty = 10; unit = 'cuốn';
    } else if (/folder|bìa hồ sơ/.test(s)) {
      group = 'OFFSET'; card = 'offset_catalog'; productName = 'Folder / Bìa hồ sơ'; wMm = 220; hMm = 310; qty = 500; unit = 'cái'; paper = 'C300';
    } else if (/lì xì|li xi/.test(s)) {
      group = 'OFFSET'; card = 'offset_catalog'; productName = 'Bao lì xì C150'; wMm = 80; hMm = 160; qty = 1000; unit = 'cái'; paper = 'C150';
    } else if (/catalogue|catalog|tag/.test(s)) {
      group = 'OFFSET'; card = 'offset_catalog'; productName = /tag/.test(s) ? 'Tag treo' : 'Catalogue A4'; wMm = 210; hMm = 297; qty = 500; unit = /tag/.test(s) ? 'cái' : 'cuốn';
    } else if (/voucher|phiếu/.test(s)) {
      productName = 'Voucher / Phiếu'; wMm = 70; hMm = 150; qty = 500; unit = 'phiếu'; paper = 'C300';
    } else if (/menu/.test(s)) {
      productName = 'Menu'; wMm = 210; hMm = 297; qty = 50; unit = 'tờ'; paper = 'C300'; lamination = 'MATTE_2S';
    } else if (/\ba4\b/.test(s)) {
      card = 'flyer_a4'; productName = 'Tờ rơi A4'; wMm = 210; hMm = 297; qty = 500; unit = 'tờ';
    } else if (/\ba5\b/.test(s)) {
      card = 'flyer_a5'; productName = 'Tờ rơi A5'; wMm = 148; hMm = 210; qty = 500; unit = 'tờ';
    }

    // Kích thước (8.5x12cm, 5x5 cm, 90x54mm, 2x3m, A3/A4/A5/A6)
    const dimMatch = s.match(/(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m\b)?/i);
    if (dimMatch) {
      const n1 = parseFloat(dimMatch[1].replace(',', '.'));
      const n2 = parseFloat(dimMatch[2].replace(',', '.'));
      const u = (dimMatch[3] || '').toLowerCase();
      if (u === 'mm') { wMm = Math.round(n1); hMm = Math.round(n2); }
      else if (u === 'm') { wMm = Math.round(n1 * 1000); hMm = Math.round(n2 * 1000); }
      else if (u === 'cm' || (n1 <= 60 && n2 <= 60)) { wMm = Math.round(n1 * 10); hMm = Math.round(n2 * 10); }
      else { wMm = Math.round(n1); hMm = Math.round(n2); }
      if (wMm > 0 && hMm > 0) {
        hasExplicitDim = true;
        picked.push(`${wMm}×${hMm}mm`);
        if (group === 'DIGITAL' && (Math.min(wMm, hMm) > 325 || Math.max(wMm, hMm) > 430)) {
          group = 'LARGE_FORMAT'; unit = 'tấm';
        }
      }
    } else if (/\ba6\b/.test(s)) {
      wMm = 105; hMm = 148; hasExplicitDim = true; picked.push('A6');
    } else if (/\ba3\b/.test(s)) {
      wMm = 297; hMm = 420; hasExplicitDim = true; picked.push('A3');
    }

    // Số lượng & đơn vị
    const cleanedForQty = s
      .replace(/(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m\b)?/gi, ' ')
      .replace(/\b(?:[cfi]\s*\d{2,3}|iv\s*\d{2,3})\b/gi, ' ')
      .replace(/\b[12]\s*mặt\b/gi, ' ')
      .replace(/\ba[3456]\b/gi, ' ');
    const qtyMatch = cleanedForQty.match(/(\d+(?:[.,]\d{3})+|\d+)\s*(tờ|con|cái|hộp|cuốn|bộ|tấm|phiếu|chiếc|c\b)?/);
    if (qtyMatch) {
      const parsedQ = parseInt(qtyMatch[1].replace(/[.,]/g, ''), 10);
      if (parsedQ > 0 && parsedQ < 1000000) {
        qty = parsedQ;
        hasExplicitQty = true;
        if (qtyMatch[2] && qtyMatch[2] !== 'c') unit = qtyMatch[2];
        picked.push(`SL ${qty.toLocaleString('vi-VN')}`);
      }
    }
    if (card === 'namecard' && unit !== 'hộp' && qty >= 100) {
      qty = Math.max(1, Math.round(qty / 100));
      unit = 'hộp';
    }

    // Chất liệu giấy (6 loại Decal + Couche / Fort / Ivory / Kraft)
    if (/decal\s*nhựa\s*trong|nhựa\s*trong/.test(s)) { paper = 'DECAL_TRONG'; hasExplicitPaper = true; picked.push('Decal nhựa trong'); }
    else if (/decal\s*nhựa|nhựa\s*sữa|decal\s*sữa|chống\s*nước/.test(s)) { paper = 'DECAL_SUA'; hasExplicitPaper = true; picked.push('Decal nhựa sữa'); }
    else if (/xi\s*bạc|xi\s*vàng/.test(s)) { paper = 'DECAL_XIBAC'; hasExplicitPaper = true; picked.push('Decal xi bạc'); }
    else if (/7\s*màu|hologram/.test(s)) { paper = 'DECAL_7MAU'; hasExplicitPaper = true; picked.push('Decal 7 màu'); }
    else if (/decal\s*vỡ|tem\s*vỡ|bảo\s*hành/.test(s)) { paper = 'DECAL_VO'; hasExplicitPaper = true; picked.push('Decal vỡ'); }
    else if (/kraft/.test(s)) { paper = 'KRAFT'; hasExplicitPaper = true; picked.push('Kraft'); }
    else if (/ivory\s*350|iv\s*350/.test(s)) { paper = 'IV350'; hasExplicitPaper = true; picked.push('IV350'); }
    else if (/ivory\s*300|iv\s*300|ivory/.test(s)) { paper = 'IV300'; hasExplicitPaper = true; picked.push('IV300'); }
    else if (/ivory\s*250|iv\s*250/.test(s)) { paper = 'IV250'; hasExplicitPaper = true; picked.push('IV250'); }
    else {
      const pm = s.match(/\b(c115|c150|c200|c250|c300|f80|f100|f120|f250|decal)\b/i);
      if (pm) {
        const up = pm[1].toUpperCase();
        paper = up === 'DECAL' ? 'DECAL_GIAY' : up;
        hasExplicitPaper = true;
        picked.push(paper === 'DECAL_GIAY' ? 'Decal giấy' : paper);
      }
    }

    // Số mặt
    if (/\b1\s*mặt\b/.test(s)) { sides = 1; hasExplicitSides = true; picked.push('1 mặt'); }
    else if (/\b2\s*mặt\b/.test(s)) { sides = 2; hasExplicitSides = true; picked.push('2 mặt'); }

    // Cán màng
    if (/không\s*cán/.test(s)) { lamination = 'NONE'; hasExplicitLam = true; picked.push('Không cán'); }
    else if (/cán\s*mờ|màng\s*mờ/.test(s)) { lamination = sides === 1 ? 'MATTE_1S' : 'MATTE_2S'; hasExplicitLam = true; picked.push('Cán mờ'); }
    else if (/cán\s*bóng|màng\s*bóng/.test(s)) { lamination = sides === 1 ? 'GLOSS_1S' : 'GLOSS_2S'; hasExplicitLam = true; picked.push('Cán bóng'); }

    // Gia công
    if (/bế\s*demi|cắt\s*bế/.test(s)) { if (!finishing.includes('DIE_CUT_DEMI')) finishing.push('DIE_CUT_DEMI'); picked.push('Bế demi'); }
    if (/bo\s*góc/.test(s)) { finishing.push('CORNER_ROUND'); picked.push('Bo góc'); }
    if (/\bgấp\b|cấn\s*gấp/.test(s)) { finishing.push('FOLD'); picked.push('Gấp'); }
    if (/đóng\s*ghim|bấm\s*ghim/.test(s)) { finishing.push('STAPLE_SADDLE'); picked.push('Đóng ghim'); }

    const isRush = /gấp|lấy\s*liền|trong\s*ngày|24h/.test(s);
    if (isRush) picked.push('⚡ Lấy gấp');

    const pgMatch = s.match(/(\d+)\s*trang/);
    const docPages = pgMatch ? parseInt(pgMatch[1], 10) : 80;
    const docSize = /\ba5\b/.test(s) ? 'A5' : 'A4';
    const docColor = /màu/.test(s) ? '2 mặt Màu' : '2 mặt Trắng Đen';

    return {
      group, card, productName, wMm, hMm, qty, unit, pcsPerUnit,
      paper, sides, lamination, finishing, material, isRush,
      docPages, docSize, docColor,
      hasExplicitDim, hasExplicitQty, hasExplicitPaper, hasExplicitSides, hasExplicitLam,
      picked
    };
  },

  // Hệ thống Toast Notification hiện đại (không chặn màn hình như alert())
  toast(message, type = 'auto', durationMs) {
    const text = String(message ?? '').trim();
    if (!text) return;
    let resolvedType = type;
    if (resolvedType === 'auto') {
      if (/^(✅|🎉|📋|💾|🚀)|thành công|đã lưu|đã copy|đã gửi|đã tạo|đã xóa|đã cập nhật/i.test(text)) resolvedType = 'success';
      else if (/^(❌|🚫)|lỗi|thất bại|không thể|sai /i.test(text)) resolvedType = 'error';
      else if (/^(⚠️|⏳)|vui lòng|chưa có|cảnh báo|không tìm thấy/i.test(text)) resolvedType = 'warning';
      else resolvedType = 'info';
    }

    let container = document.getElementById('erp-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'erp-toast-container';
      document.body.appendChild(container);
    }

    const toastEl = document.createElement('div');
    toastEl.className = `erp-toast toast-${resolvedType}`;
    const bodySpan = document.createElement('span');
    bodySpan.style.flex = '1';
    bodySpan.textContent = text;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'erp-toast-close';
    closeBtn.setAttribute('aria-label', 'Đóng');
    closeBtn.textContent = '×';

    const dismiss = () => {
      toastEl.classList.add('toast-hide');
      setTimeout(() => toastEl.remove(), 220);
    };
    closeBtn.addEventListener('click', dismiss);
    toastEl.appendChild(bodySpan);
    toastEl.appendChild(closeBtn);
    container.appendChild(toastEl);

    const ms = durationMs || (resolvedType === 'error' ? 5500 : (text.length > 140 ? 6000 : 3600));
    setTimeout(dismiss, ms);
  }
};

// Tự động nâng cấp toàn bộ 184 lệnh alert() trong ERP sang Toast không chặn màn hình
if (typeof window !== 'undefined' && !window._erpToastPatched) {
  window._erpToastPatched = true;
  window._nativeAlert = window.alert.bind(window);
  window.alert = (msg) => {
    try {
      if (window.App && typeof window.App.toast === 'function') {
        window.App.toast(msg, 'auto');
        return;
      }
    } catch (_) {}
    window._nativeAlert(msg);
  };
}

// App.init() được gọi bởi Auth sau khi đăng nhập thành công (xem /js/auth.js)

