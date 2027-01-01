// public/js/orders.js - Module Quản Lý Đơn Hàng, Báo Giá, Giao Hàng, In Phiếu & Excel
Object.assign(App, {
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
    if (window.CustomerPicker) CustomerPicker.sync('orders-filter-customer');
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

    const esc = (s) => this.escapeHtml(s);
    try {
      container.innerHTML = this.state.orders.map(o => {
        const itemsList = (o.items || []).map(it => `
          <div class="order-card-item">
            <div style="font-weight:600; color:var(--text-main);">
              • ${esc(it.item_name)} <span style="color:var(--text-dim); font-size:12px;">(${it.quantity} ${esc(it.unit)})</span>
            </div>
            ${it.specs ? `<div style="font-size:11px; color:var(--text-muted); margin-top:2px;">${esc(it.specs)}</div>` : ''}
          </div>
        `).join('');

        const firstItem = (o.items || [])[0] || {};
        const supplierName = esc(firstItem.supplier_name || 'Chưa gán xưởng');
        const fileLink = firstItem.file_url ? `
          <a href="${esc(firstItem.file_url)}" target="_blank" rel="noopener" style="color:var(--primary-light); text-decoration:none; font-weight:600;" title="Mở file in">🔗 Xem File In</a>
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
                <span class="order-card-code">${esc(o.code)}</span>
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
              <div class="cust-title" title="${esc(o.customer_name || '')}">
                🏢 ${esc(o.customer_name || 'Khách vãng lai')}
              </div>
              <div class="cust-meta">
                ${o.customer_code ? `<span class="cust-code-badge">${esc(o.customer_code)}</span>` : ''}
                ${o.contact_name ? `<span>👤 ${esc(o.contact_name)}</span>` : ''}
                ${o.customer_phone ? `<span>📞 <a href="tel:${esc(o.customer_phone)}" style="color:inherit; text-decoration:none;">${esc(o.customer_phone)}</a></span>` : ''}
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
              ${this.state.currentRole === 'ADMIN' && o.type === 'ORDER' && !['COMPLETED', 'CANCELLED'].includes(o.status) ? `
                <button class="btn btn-secondary btn-sm" onclick="App.convertToQuote('${o.id}', '${o.code}')" title="Chỉ Admin: Chuyển ngược Đơn hàng này thành Báo giá" style="color:#c084fc;">↩️ Về Báo Giá</button>
              ` : ''}
              ${!['COMPLETED', 'CANCELLED'].includes(o.status) ? `
                <button class="btn btn-secondary btn-sm" onclick="App.editOrder('${o.id}')" title="Sửa thông tin đơn hàng" style="color:var(--accent-amber);">✏️ Sửa</button>
              ` : ''}
              <button class="btn btn-secondary btn-sm" onclick="App.copyOrder('${o.id}')" title="Nhân bản / Copy sang đơn hàng mới (in lại đơn cũ)" style="color:#38bdf8;">📋 Copy</button>
              <button class="btn btn-secondary btn-sm" onclick="App.openDeliveryModal('${o.id}')" title="Cập nhật giao hàng & phí ship" style="color:var(--primary-light);">🚚 Giao Hàng</button>
              <button class="btn btn-secondary btn-sm" onclick="App.openPaymentModalById('${esc(o.id)}')" title="Thu tiền cọc / thanh toán">💳 Thu Tiền</button>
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

    const esc = (s) => this.escapeHtml(s);
    try {
      tbody.innerHTML = this.state.orders.map(o => {
        const itemsList = (o.items || []).map(it => `
          <div class="item-row">
            <strong>• ${esc(it.item_name)}</strong> <span style="color:var(--text-dim); font-size:12px;">(${it.quantity} ${esc(it.unit)})</span>
            ${it.specs ? `<div style="font-size:11px; color:var(--text-muted); padding-left:8px;">${esc(it.specs)}</div>` : ''}
          </div>
        `).join('');

        const firstItem = (o.items || [])[0] || {};
        const fileLink = firstItem.file_url ? `
          <a href="${esc(firstItem.file_url)}" target="_blank" rel="noopener" style="color:var(--primary-light); text-decoration:none;" title="Mở file in">🔗 Link File</a>
        ` : '<span style="color:var(--text-dim);">Chưa có</span>';

        const supplierName = esc(firstItem.supplier_name || 'Chưa gán');

        // Phân tích trạng thái cảnh báo thông minh
        const isUndelivered = o.type === 'ORDER' && ['PRODUCED', 'DELIVERING'].includes(o.status);
        const isUnpaid = o.type === 'ORDER' && o.payment_status !== 'PAID' && o.remaining_amount > 0;
        const isOverdue = o.delivery_deadline && new Date(o.delivery_deadline) < new Date() && !['COMPLETED', 'CANCELLED'].includes(o.status);

        return `
          <tr style="${isUnpaid ? 'background: rgba(245, 158, 11, 0.04);' : ''}">
            <td class="col-order-code">
              <strong style="color:var(--primary-light);">${esc(o.code)}</strong>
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
              <div class="cust-name-line" title="${esc(o.customer_name || '')}">${esc(o.customer_name || '')}</div>
              <div class="cust-sub-line">
                ${o.customer_code ? `<span class="cust-code-badge">${esc(o.customer_code)}</span>` : ''}
                ${o.contact_name ? `<span>👤 ${esc(o.contact_name)}</span>` : ''}
                ${o.customer_phone ? `<span>📞 ${esc(o.customer_phone)}</span>` : ''}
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
                  🚚 ${esc(o.shipping_method)}${o.tracking_code ? ` - ${esc(o.tracking_code)}` : ''}
                </div>
              ` : ''}
            </td>
            <td class="col-actions">
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                ${o.status === 'PENDING_REVIEW' ? `
                  <button class="btn btn-accent btn-sm" onclick="App.changeOrderStatus('${esc(o.id)}', 'ORDER_CONFIRMED')" title="Đã kiểm tra file &amp; giá đúng — Xác nhận in">✅ Duyệt &amp; Xác Nhận</button>
                ` : ''}
                ${o.type === 'QUOTE' ? `
                  <button class="btn btn-accent btn-sm" onclick="App.convertToOrder('${esc(o.id)}')" title="Chốt thành đơn hàng">⚡ Chốt</button>
                ` : ''}
                ${this.state.currentRole === 'ADMIN' && o.type === 'ORDER' && !['COMPLETED', 'CANCELLED'].includes(o.status) ? `
                  <button class="btn btn-secondary btn-sm" onclick="App.convertToQuote('${esc(o.id)}', '${esc(o.code)}')" title="Chỉ Admin: Chuyển ngược Đơn hàng này thành Báo giá" style="color:#c084fc;">↩️ Về BG</button>
                ` : ''}
                ${!['COMPLETED', 'CANCELLED'].includes(o.status) ? `
                  <button class="btn btn-secondary btn-sm" onclick="App.editOrder('${esc(o.id)}')" title="Sửa thông tin đơn hàng" style="color:var(--accent-amber);">✏️ Sửa</button>
                ` : ''}
                <button class="btn btn-secondary btn-sm" onclick="App.copyOrder('${esc(o.id)}')" title="Nhân bản / Copy sang đơn hàng mới (in lại đơn cũ)" style="color:#38bdf8;">📋 Copy</button>
                <button class="btn btn-secondary btn-sm" onclick="App.openDeliveryModal('${esc(o.id)}')" title="Cập nhật giao hàng & phí ship" style="color:var(--primary-light);">🚚 Giao</button>
                <button class="btn btn-secondary btn-sm" onclick="App.openPaymentModalById('${esc(o.id)}')" title="Thu cọc / Thanh toán">💳 Thu</button>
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
      if (this.toast) this.toast('Lỗi cập nhật trạng thái: ' + err.message, 'error');
      else alert('Lỗi cập nhật trạng thái: ' + err.message);
    }
  },

  async convertToOrder(orderId) {
    if (!confirm('Chuyển Báo Giá này thành Đơn Hàng chính thức?')) return;
    try {
      await fetch(`/api/orders/${orderId}/convert-to-order`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' }
      });
      if (this.toast) this.toast('Đã chuyển thành Đơn Hàng chính thức!', 'success');
      else alert('Đã chuyển thành Đơn Hàng chính thức!');
      this.loadOrders();
      this.loadDashboard();
    } catch (err) {
      if (this.toast) this.toast('Lỗi: ' + err.message, 'error');
      else alert('Lỗi: ' + err.message);
    }
  },

  async convertToQuote(orderId, orderCode) {
    if (!confirm(`Chuyển ngược Đơn Hàng ${orderCode || ''} thành Báo Giá (BG_...)?\n\n(Chỉ áp dụng với đơn chưa thu tiền và chưa xuất hóa đơn VAT)`)) return;
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/convert-to-quote`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể chuyển về Báo giá');
      const msg = `✅ Đã chuyển đơn ${data.old_code} → Báo giá ${data.code}!`;
      if (this.toast) this.toast(msg, 'success');
      else alert(msg);
      this.loadOrders();
      this.loadDashboard();
    } catch (err) {
      if (this.toast) this.toast('❌ ' + err.message, 'error');
      else alert('❌ ' + err.message);
    }
  },

  // ==========================================
  // MODAL ĐƠN HÀNG (CREATE / EDIT)
  // ==========================================
  initOrderReferrerPicker() {
    if (!window.ReferrerPicker) return;
    window.ReferrerPicker.attach('form-order-referrer-name', {
      placeholder: 'Chọn hoặc nhập tên (VD: Anh Minh / Chị Lan...)',
      onSelect: (item) => {
        const refN = document.getElementById('form-order-referrer-name');
        const refP = document.getElementById('form-order-referrer-phone');
        const commP = document.getElementById('form-order-commission-pct');
        if (refN) refN.value = item?.name || '';
        if (refP) refP.value = item?.phone || item?.bank_info || '';
        if (commP) commP.value = window.ReferrerPicker.resolveCommissionPct(item);
        this._selectedReferrerPartnerId = item?.partner_id || null;
        this._orderReferrerManual = true;
        this._orderCommissionManual = false;
        window.ReferrerPicker.sync('form-order-referrer-name');
        this.calculateOrderTotals();
      },
      onClear: () => {
        const refN = document.getElementById('form-order-referrer-name');
        const refP = document.getElementById('form-order-referrer-phone');
        const commP = document.getElementById('form-order-commission-pct');
        const commA = document.getElementById('form-order-commission-amount');
        if (refN) refN.value = '';
        if (refP) refP.value = '';
        if (commP) commP.value = 0;
        if (commA) commA.value = 0;
        this._selectedReferrerPartnerId = null;
        this._orderReferrerManual = true;
        this._orderCommissionManual = false;
        window.ReferrerPicker.sync('form-order-referrer-name');
        this.calculateOrderTotals();
      }
    });
  },

  onOrderReferrerInput(field) {
    this._selectedReferrerPartnerId = null;
    this._orderReferrerManual = true;
    if (field === 'name' && window.ReferrerPicker) {
      window.ReferrerPicker.sync('form-order-referrer-name');
    }
  },

  onOrderCommissionPctInput() {
    this._orderReferrerManual = true;
    this._orderCommissionManual = false;
    if (!this._orderVatManual && this.state.orderModalMode !== 'EDIT') {
      this.applyResolvedOrderVat({ effectiveAt: this.state.orderVatEffectiveAt || Date.now() });
      return;
    }

    this.calculateOrderTotals();
  },

  onOrderCommissionAmountInput() {
    this._orderReferrerManual = true;
    this._orderCommissionManual = true;
    if (!this._orderVatManual && this.state.orderModalMode !== 'EDIT') {
      this.applyResolvedOrderVat({ effectiveAt: this.state.orderVatEffectiveAt || Date.now() });
      return;
    }

    this.calculateOrderTotals();
  },

  _resolveOrderManualCommissionFlag(o) {
    let itemSubtotal = 0;
    document.querySelectorAll('#order-items-container .order-item-row').forEach(r => {
      const qty = parseInt(r.querySelector('.item-qty')?.value) || 1;
      const unitPrice = parseFloat(r.querySelector('.item-price')?.value) || 0;
      itemSubtotal += (unitPrice * qty);
    });
    const discountAmt = parseFloat(document.getElementById('form-order-discount')?.value) || 0;
    const afterDiscount = Math.max(0, itemSubtotal - discountAmt);
    const commAmt = Number(o?.commission_amount) || 0;
    const commPct = Number(o?.commission_pct) || 0;
    this._orderCommissionManual = commAmt > 0 && (commPct === 0 || Math.round(commAmt) !== Math.round(afterDiscount * commPct / 100));
    const commA = document.getElementById('form-order-commission-amount');
    if (commA && this._orderCommissionManual) {
      commA.value = Math.round(commAmt);
    }
  },

  applyResolvedOrderVat({ customHintPrefix = '', effectiveAt = undefined } = {}) {
    const customerId = document.getElementById('form-order-customer')?.value || '';
    const effectiveTs = effectiveAt !== undefined ? effectiveAt : (this.state.orderVatEffectiveAt || Date.now());
    const resolved = (typeof this.resolveVatLocal === 'function')
      ? this.resolveVatLocal({ customerId, effectiveAt: effectiveTs })
      : {
          vat_rate: 8,
          policy_id: null,
          policy_name: 'Mặc định',
          policy_source: 'DEFAULT',
          match_type: 'SYSTEM_FALLBACK',
          matched_rule: null,
          effective_at: (typeof this.formatVietnamIsoClient === 'function' ? this.formatVietnamIsoClient(Date.now()) : null)
        };

    this.state.orderVatPolicyId = resolved?.policy_id || null;
    this.state.orderVatEffectiveAt = resolved?.effective_at
      || (typeof this.formatVietnamIsoClient === 'function' ? this.formatVietnamIsoClient(resolved?.effective_at_ms || effectiveTs) : null);

    if (typeof this.setOrderVatRateSelect === 'function') {
      this.setOrderVatRateSelect(resolved.vat_rate);
    } else {
      const vatSel = document.getElementById('form-order-vat-rate');
      if (vatSel) vatSel.value = resolved.vat_rate;
    }

    const hintEl = document.getElementById('form-order-vat-hint');
    if (hintEl) {
      const esc = (s) => this.escapeHtml(s);
      const srcLabel = resolved.policy_source === 'EXPLICIT'
        ? 'Chính sách đã chọn'
        : (resolved.policy_source === 'CUSTOMER' ? 'Chính sách riêng KH' : 'Mặc định hệ thống');
      const rulePart = resolved.matched_rule
        ? ` • Quy tắc: ${esc(resolved.matched_rule.name || `${resolved.vat_rate}%`)}`
        : '';
      const prefix = customHintPrefix || this._copyVatHintPrefix || '';
      hintEl.style.color = 'var(--text-muted)';
      hintEl.innerHTML = `${prefix ? `<span style="color:var(--accent-amber);">${esc(prefix)}</span> ` : ''}🧾 Tự động: <strong>${resolved.vat_rate}%</strong> (${esc(resolved.policy_name || 'Mặc định')} • ${srcLabel}${rulePart})`;
    }

    this.calculateOrderTotals();
    return resolved;
  },

  onOrderVatRateManualChange() {
    this._orderVatManual = true;
    this._copyVatHintPrefix = null;
    const rate = parseFloat(document.getElementById('form-order-vat-rate')?.value);
    const hintEl = document.getElementById('form-order-vat-hint');
    if (hintEl) {
      hintEl.style.color = 'var(--accent-amber)';
      hintEl.textContent = `✏️ Đang chọn thủ công: ${Number.isFinite(rate) ? rate : 0}% (không tự đổi khi đổi khách hàng).`;
    }
    this.calculateOrderTotals();
  },

  openNewOrderModal(prefill = {}) {
    this.state.orderModalMode = 'CREATE';
    this.state.editingOrderId = null;
    this._selectedReferrerPartnerId = null;
    this._orderReferrerManual = false;
    this._orderCommissionManual = false;
    this._orderVatManual = false;
    this._copyVatHintPrefix = null;
    document.getElementById('modal-order-title').textContent = '+ Tạo Đơn Hàng / Báo Giá Mới (30s)';
    document.getElementById('modal-order').querySelector('.btn-primary').textContent = '💾 Lưu Đơn Hàng';

    // Reset Form
    document.getElementById('order-form').reset();
    document.getElementById('form-order-discount').value = 0;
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

    const nowIso = typeof this.formatVietnamIsoClient === 'function' ? this.formatVietnamIsoClient(now.getTime()) : null;
    this.state.orderVatPolicyId = prefill.vat_policy_id || null;
    this.state.orderVatEffectiveAt = prefill.vat_effective_at || nowIso;

    // Populate Customers dropdown
    const searchEl = document.getElementById('form-order-customer-search');
    if (searchEl) searchEl.value = '';
    this.populateCustomerSelect();
    if (prefill.customer_id) {
      const custSel = document.getElementById('form-order-customer');
      if (custSel) custSel.value = prefill.customer_id;
    }
    this.initOrderReferrerPicker();
    if (window.ReferrerPicker) window.ReferrerPicker.sync('form-order-referrer-name');
    if (typeof this.loadReferrers === 'function') Promise.resolve(this.loadReferrers()).catch(() => {});

    // Populate Items
    const container = document.getElementById('order-items-container');
    container.innerHTML = '';

    if (prefill.items && prefill.items.length > 0) {
      prefill.items.forEach(it => this.addOrderItemRow(it));
    } else {
      this.addOrderItemRow(); // 1 default row
    }

    if (prefill.vat_rate !== undefined && prefill.vat_rate !== null) {
      this._orderVatManual = true;
      if (typeof this.setOrderVatRateSelect === 'function') this.setOrderVatRateSelect(prefill.vat_rate);
      else document.getElementById('form-order-vat-rate').value = prefill.vat_rate;
      const hintEl = document.getElementById('form-order-vat-hint');
      if (hintEl) {
        hintEl.style.color = 'var(--text-muted)';
        hintEl.textContent = `🧾 Áp dụng % VAT được truyền sẵn: ${prefill.vat_rate}%`;
      }
      this.calculateOrderTotals();
    } else {
      this.applyResolvedOrderVat({ effectiveAt: this.state.orderVatEffectiveAt });
    }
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
      this._selectedReferrerPartnerId = null;
      this._orderReferrerManual = false;
      this._orderCommissionManual = false;
      this._orderVatManual = true; // Bảo vệ % VAT lịch sử trước khi gọi onCustomerSelected
      this._copyVatHintPrefix = null;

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

      // Trigger để load contacts của khách hàng (giữ nguyên VAT lịch sử nhờ _orderVatManual = true)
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
      this.state.orderVatPolicyId = o.vat_policy_id || null;
      this.state.orderVatEffectiveAt = o.vat_effective_at || null;
      const histVatRate = o.vat_rate ?? 0;
      if (typeof this.setOrderVatRateSelect === 'function') this.setOrderVatRateSelect(histVatRate);
      else document.getElementById('form-order-vat-rate').value = histVatRate;
      const hintEl = document.getElementById('form-order-vat-hint');
      if (hintEl) {
        hintEl.style.color = 'var(--text-muted)';
        hintEl.textContent = `🔒 Giữ nguyên % VAT đã lưu của đơn (${histVatRate}%) — chỉ thay đổi khi bạn chỉnh tay.`;
      }
      // Ô deposit ẩn khi edit (không tạo giao dịch mới tự động)
      document.getElementById('form-order-deposit').value = 0;
      document.getElementById('form-order-notes').value = o.notes || '';
      const refN = document.getElementById('form-order-referrer-name'); if (refN) refN.value = o.referrer_name || '';
      const refP = document.getElementById('form-order-referrer-phone'); if (refP) refP.value = o.referrer_phone || '';
      const commP = document.getElementById('form-order-commission-pct'); if (commP) commP.value = o.commission_pct || 0;
      const commA = document.getElementById('form-order-commission-amount'); if (commA) commA.value = o.commission_amount || 0;
      this._selectedReferrerPartnerId = o.partner_id || null;
      this._orderReferrerManual = !!(o.referrer_name || o.referrer_phone || Number(o.commission_pct) > 0 || Number(o.commission_amount) > 0);
      this._orderCommissionManual = true; // Bảo vệ commA khỏi bị addOrderItemRow -> calculateOrderTotals ghi đè trước khi tính xong subtotal

      // Điền items
      const container = document.getElementById('order-items-container');
      container.innerHTML = '';
      if (o.items && o.items.length > 0) {
        o.items.forEach(it => this.addOrderItemRow(it));
      } else {
        this.addOrderItemRow();
      }

      this._resolveOrderManualCommissionFlag(o);
      this.initOrderReferrerPicker();
      if (window.ReferrerPicker) window.ReferrerPicker.sync('form-order-referrer-name');
      if (typeof this.loadReferrers === 'function') Promise.resolve(this.loadReferrers()).catch(() => {});
      this.calculateOrderTotals();
      document.getElementById('modal-order').classList.add('active');
    } catch (err) {
      alert('Lỗi khi tải đơn hàng: ' + err.message);
    }
  },

  async copyOrder(orderId) {
    try {
      const res = await fetch(`/api/orders/${orderId}`);
      const o = await res.json();
      if (!o || !o.id) {
        alert('Không tìm thấy đơn hàng để copy!');
        return;
      }

      // Chế độ TẠO MỚI hoàn toàn (không ghi đè đơn gốc)
      this.state.orderModalMode = 'CREATE';
      this.state.editingOrderId = null;
      this._selectedReferrerPartnerId = null;
      this._orderReferrerManual = false;
      this._orderCommissionManual = false;
      this._orderVatManual = false;
      this._copyVatHintPrefix = null;

      document.getElementById('modal-order-title').textContent = `📋 Copy Đơn Hàng (từ ${o.code})`;
      document.getElementById('modal-order').querySelector('.btn-primary').textContent = '💾 Lưu Đơn Hàng Mới';

      document.getElementById('order-form').reset();
      const searchEl = document.getElementById('form-order-customer-search');
      if (searchEl) searchEl.value = '';
      this.toggleQuickContact(false);
      this.toggleQuickCustomer(false);
      this.populateCustomerSelect();
      const copyNowIso = typeof this.formatVietnamIsoClient === 'function' ? this.formatVietnamIsoClient(Date.now()) : null;
      this.state.orderVatPolicyId = null;
      this.state.orderVatEffectiveAt = copyNowIso;

      await new Promise(r => setTimeout(r, 50));

      document.getElementById('form-order-type').value = o.type || 'ORDER';
      document.getElementById('form-order-customer').value = o.customer_id || '';

      this.onCustomerSelected(o.customer_id);
      await new Promise(r => setTimeout(r, 50));

      document.getElementById('form-order-contact').value = o.contact_id || '';
      const now = new Date();
      document.getElementById('form-order-deadline').value =
        `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const dtEl = document.getElementById('form-order-delivery-time');
      if (dtEl) dtEl.value = o.delivery_time_text || '2 - 3 ngày làm việc';

      document.getElementById('form-order-address').value = o.shipping_address || '';
      document.getElementById('form-order-shipping-fee').value = o.shipping_fee || 0;
      document.getElementById('form-order-shipping-payer').value = o.shipping_payer || 'CUSTOMER';
      document.getElementById('form-order-shipping-method').value = o.shipping_method || 'Ahamove';
      document.getElementById('form-order-tracking-code').value = '';
      document.getElementById('form-order-recipient-name').value = o.recipient_name || '';
      document.getElementById('form-order-recipient-phone').value = o.recipient_phone || '';
      const showCodBox = document.getElementById('form-order-show-cod');
      if (showCodBox) {
        showCodBox.checked = (o.show_cod_on_delivery !== undefined && o.show_cod_on_delivery !== null)
          ? !!o.show_cod_on_delivery
          : true;
      }
      document.getElementById('form-order-discount').value = o.discount_amount || 0;
      document.getElementById('form-order-deposit').value = 0;
      document.getElementById('form-order-notes').value = o.notes || '';
      const refN = document.getElementById('form-order-referrer-name'); if (refN) refN.value = o.referrer_name || '';
      const refP = document.getElementById('form-order-referrer-phone'); if (refP) refP.value = o.referrer_phone || '';
      const commP = document.getElementById('form-order-commission-pct'); if (commP) commP.value = o.commission_pct || 0;
      const commA = document.getElementById('form-order-commission-amount'); if (commA) commA.value = o.commission_amount || 0;
      this._selectedReferrerPartnerId = o.partner_id || null;
      this._orderReferrerManual = !!(o.referrer_name || o.referrer_phone || Number(o.commission_pct) > 0 || Number(o.commission_amount) > 0);
      this._orderCommissionManual = true; // Bảo vệ commA khỏi bị addOrderItemRow -> calculateOrderTotals ghi đè trước khi tính xong subtotal

      const container = document.getElementById('order-items-container');
      container.innerHTML = '';
      if (o.items && o.items.length > 0) {
        o.items.forEach(it => this.addOrderItemRow(it));
      } else {
        this.addOrderItemRow();
      }

      const resolvedCopyVat = this.applyResolvedOrderVat({ effectiveAt: this.state.orderVatEffectiveAt });
      if (o.vat_rate !== undefined && o.vat_rate !== null && Number(o.vat_rate) !== Number(resolvedCopyVat.vat_rate)) {
        this._copyVatHintPrefix = `Đơn gốc ${o.code} dùng VAT ${o.vat_rate}% →`;
        this.applyResolvedOrderVat({
          customHintPrefix: this._copyVatHintPrefix,
          effectiveAt: this.state.orderVatEffectiveAt
        });
      }

      this._resolveOrderManualCommissionFlag(o);
      this.initOrderReferrerPicker();
      if (window.ReferrerPicker) window.ReferrerPicker.sync('form-order-referrer-name');
      if (typeof this.loadReferrers === 'function') Promise.resolve(this.loadReferrers()).catch(() => {});
      this.calculateOrderTotals();
      document.getElementById('modal-order').classList.add('active');
    } catch (err) {
      alert('Lỗi khi copy đơn hàng: ' + err.message);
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
        if (window.CustomerPicker) CustomerPicker.sync('form-order-customer');
      }
      this.toggleQuickCustomer(false);
    } catch (err) {
      if (this.toast) this.toast('Lỗi tạo nhanh khách hàng: ' + err.message, 'error');
      else alert('Lỗi tạo nhanh khách hàng: ' + err.message);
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
    if (window.CustomerPicker) {
      CustomerPicker.attach('form-order-customer', { emptyLabel: '-- Chọn khách hàng --', placeholder: '🔍 Gõ tên, mã KH, SĐT, công ty...', allowEmpty: true });
      CustomerPicker.sync('form-order-customer');
    }
  },

  onCustomerSelected(customerId) {
    if (window.CustomerPicker) CustomerPicker.sync('form-order-customer');
    this._copyVatHintPrefix = null;
    const contactSelect = document.getElementById('form-order-contact');
    const addressInput = document.getElementById('form-order-address');
    const discountInput = document.getElementById('form-order-discount');

    contactSelect.innerHTML = '<option value="">-- Chọn người đặt (hoặc để trống) --</option>';

    if (!customerId) {
      if (!this._orderVatManual && this.state.orderModalMode !== 'EDIT') {
        this.applyResolvedOrderVat({ effectiveAt: this.state.orderVatEffectiveAt || Date.now() });
      }
      return;
    }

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

    // Tự động điền Người giới thiệu & % HH mặc định của khách hàng khi tạo đơn mới (không ghi đè dữ liệu người dùng đã nhập)
    if (this.state.orderModalMode !== 'EDIT') {
      const refN = document.getElementById('form-order-referrer-name');
      const refP = document.getElementById('form-order-referrer-phone');
      const commP = document.getElementById('form-order-commission-pct');
      const commA = document.getElementById('form-order-commission-amount');
      const allEmpty = !(refN?.value || '').trim()
        && !(refP?.value || '').trim()
        && (Number(commP?.value) || 0) === 0
        && (Number(commA?.value) || 0) === 0
        && !this._orderCommissionManual;
      const custHasRef = !!(customer.referrer_name || '').trim();
      if ((!this._orderReferrerManual && !this._orderCommissionManual) || (allEmpty && custHasRef)) {
        if (refN) refN.value = customer.referrer_name || '';
        if (refP) refP.value = customer.referrer_phone || '';
        if (commP) commP.value = customer.default_commission_pct || 0;
        this._selectedReferrerPartnerId = null;
        this._orderCommissionManual = false;
        if (window.ReferrerPicker) window.ReferrerPicker.sync('form-order-referrer-name');
      }
    }

    if (!this._orderVatManual && this.state.orderModalMode !== 'EDIT') {
      this.applyResolvedOrderVat({ effectiveAt: this.state.orderVatEffectiveAt || Date.now() });
      return;
    }

    this.calculateOrderTotals();
  },

  // ⚡ Dán câu khách nhắn trong Modal Tạo Đơn -> Tự phân tích (dùng chung App.parsePrintText), tính giá ERP & thêm dòng mới
  async parseQuickOrderItemText() {
    const inp = document.getElementById('order-quick-parse-input');
    const noteEl = document.getElementById('order-quick-parse-note');
    const btn = document.getElementById('btn-order-quick-parse');
    const rawAll = (inp?.value || '').trim();
    if (!rawAll) return;

    const segments = rawAll.split(/\n|;/).map(x => x.trim()).filter(Boolean);
    if (!segments.length) return;

    const customerId = document.getElementById('form-order-customer')?.value || '';
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang tính...'; }
    if (noteEl) { noteEl.style.display = 'block'; noteEl.style.color = '#38bdf8'; noteEl.textContent = '⏳ Đang phân tích & tính giá tự động...'; }

    const addedSummaries = [];
    const errors = [];

    for (const raw of segments) {
      try {
        const p = this.parsePrintText(raw);
        const isDecal = p.paper.includes('DECAL');
        const autoCompare = (p.group === 'DIGITAL') && !p.isRush && !isDecal;

        const payload = {
          group: p.group,
          card: p.card,
          productName: p.productName === 'Ấn phẩm in' ? `Ấn phẩm ${p.wMm}x${p.hMm}mm` : `${p.productName} ${p.wMm / 10}x${p.hMm / 10}cm`,
          quantity: p.qty,
          unit: p.unit,
          width: p.wMm,
          height: p.hMm,
          pcsPerUnit: p.pcsPerUnit,
          paper: p.paper,
          printSides: p.sides,
          lamination: p.lamination,
          finishing: p.finishing,
          material: p.material,
          isRush: p.isRush,
          autoCompare,
          ...(customerId ? { customer_id: customerId } : {})
        };
        if (p.group === 'DOCUMENT_SPIRAL') {
          payload.size = p.docSize;
          payload.ruot = { pages: p.docPages, printMode: p.docColor, paper: 'F80' };
          payload.front = { paper: 'Bìa cứng', printMode: 'In màu 1 mặt' };
          payload.back = { paper: 'Couche / Ivory', printMode: 'Không in / Bìa trơn' };
        }

        const res = await fetch('/api/pricing/calculate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const calc = await res.json();
        if (!res.ok) throw new Error(calc.error || 'Không tính được giá');

        const container = document.getElementById('order-items-container');
        if (container && container.children.length === 1) {
          const firstRow = container.children[0];
          const nm = firstRow.querySelector('.item-name')?.value?.trim() || '';
          const pr = parseFloat(firstRow.querySelector('.item-price')?.value) || 0;
          if (!nm && pr === 0) firstRow.remove();
        }

        const supMap = { OFFSET: 'ncc_thanhdanh', DIGITAL: 'ncc_ngocminh', LARGE_FORMAT: 'ncc_sackim', DOCUMENT_SPIRAL: 'ncc_ttl' };
        const cleanSpecs = typeof this.cleanSpecsForCustomer === 'function'
          ? (this.cleanSpecsForCustomer(calc.specs) || calc.specs)
          : calc.specs;

        this.addOrderItemRow({
          item_name: calc.productName || payload.productName,
          size: `${p.wMm}x${p.hMm}mm`,
          quantity: calc.quantity || p.qty,
          unit: calc.baseUnit || p.unit,
          paper_gsm: p.group === 'LARGE_FORMAT' ? p.material : p.paper,
          specs: `[${calc.groupLabel}] ${cleanSpecs}`,
          imposition_info: `[${calc.specs}] | ${calc.impositionNote || ''}`,
          supplier_id: supMap[calc.group] || 'ncc_ngocminh',
          unit_cost: calc.unitCost || 0,
          unit_price: calc.unitPrice || 0
        });
        addedSummaries.push(`${calc.quantity} ${calc.baseUnit} ${calc.productName} → ${this.formatCurrency(calc.suggestedSellingPrice)}`);
      } catch (err) {
        errors.push(`"${raw}": ${err.message}`);
      }
    }

    this.calculateOrderTotals();
    if (btn) { btn.disabled = false; btn.textContent = '⚡ Tự Điền'; }
    if (inp && addedSummaries.length) inp.value = '';
    if (noteEl) {
      noteEl.style.display = 'block';
      if (addedSummaries.length) {
        noteEl.style.color = '#4ade80';
        noteEl.textContent = `✅ Đã thêm ${addedSummaries.length} dòng: ${addedSummaries.join(' | ')}${errors.length ? ' • Lỗi: ' + errors.join('; ') : ''}`;
      } else {
        noteEl.style.color = '#f87171';
        noteEl.textContent = `❌ ${errors.join('; ')}`;
      }
    }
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
    if (!this._orderVatManual && this.state.orderModalMode !== 'EDIT') {
      this.applyResolvedOrderVat({ effectiveAt: this.state.orderVatEffectiveAt || Date.now() });
      return;
    }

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
    const vatAmount = Math.round((afterDiscount * vatRate) / 100);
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

    // Tự tính tiền hoa hồng người giới thiệu theo % trên doanh thu trước VAT
    const commPct = Math.max(0, parseFloat(document.getElementById('form-order-commission-pct')?.value) || 0);
    const commAmtEl = document.getElementById('form-order-commission-amount');
    const commCalc = Math.round(afterDiscount * commPct / 100);
    if (commAmtEl && !this._orderCommissionManual && document.activeElement !== commAmtEl) {
      commAmtEl.value = commCalc;
    }
    const displayComm = commAmtEl ? (Number(commAmtEl.value) || 0) : commCalc;
    const commRow = document.getElementById('order-calc-commission-row');
    const commTxt = document.getElementById('order-calc-commission');
    if (commRow && commTxt) {
      commRow.style.display = displayComm > 0 ? 'flex' : 'none';
      commTxt.textContent = `${this.formatCurrency(displayComm)}${commPct > 0 ? ` (${commPct}%)` : ''}`;
    }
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
    const vatRateRaw = document.getElementById('form-order-vat-rate')?.value;
    const vatRate = Number.isFinite(parseFloat(vatRateRaw)) ? parseFloat(vatRateRaw) : 0;
    const vatPolicyId = this.state.orderVatPolicyId || null;
    const vatEffectiveAt = this.state.orderVatEffectiveAt || null;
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
        vat_policy_id: vatPolicyId || null,
        vat_effective_at: vatEffectiveAt,
        partner_id: this._selectedReferrerPartnerId || null,
        referrer_name: (document.getElementById('form-order-referrer-name')?.value || '').trim(),
        referrer_phone: (document.getElementById('form-order-referrer-phone')?.value || '').trim(),
        commission_pct: parseFloat(document.getElementById('form-order-commission-pct')?.value) || 0,
        commission_amount: parseFloat(document.getElementById('form-order-commission-amount')?.value) || 0,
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
        this._selectedReferrerPartnerId = null;
        this._orderReferrerManual = false;
        this._orderCommissionManual = false;
        if (typeof this.loadReferrers === 'function') Promise.resolve(this.loadReferrers()).catch(() => {});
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
  openPaymentModalById(orderId) {
    const o = (this.state.orders || []).find(x => x.id === orderId);
    if (!o) return;
    this.openPaymentModal(o.id, o.code, o.customer_name || '', o.remaining_amount || 0);
  },

  openPaymentModal(orderId, orderCode, customerName, remaining) {
    this.state.currentActiveOrderId = orderId;
    document.getElementById('pay-order-code').textContent = orderCode;
    document.getElementById('pay-customer-name').textContent = customerName;
    document.getElementById('pay-remaining-amount').textContent = this.formatCurrency(remaining);
    document.getElementById('pay-amount').value = remaining > 0 ? remaining : '';

    const renderPayBankBox = (settingsObj) => {
      const box = document.getElementById('pay-bank-info-box');
      if (!box) return;
      const order = (this.state.orders || []).find(x => x.id === orderId) || null;
      const bank = this.resolveOrderBankAccount(order, settingsObj || {});
      if (!bank || !bank.account_no) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
      }
      const esc = (s) => this.escapeHtml(s);
      const badge = bank.is_customer_specific
        ? '<span class="badge badge-confirmed" style="font-size:10px;">Riêng KH</span>'
        : '<span class="badge badge-draft" style="font-size:10px;">Mặc định</span>';
      box.style.display = 'block';
      box.innerHTML = `
        <div>🏦 <strong>TK nhận thanh toán</strong> ${badge}:</div>
        <div style="margin-top:2px;"><strong>${esc(bank.bank_name)}</strong> (${esc(bank.bank_code || this.resolveVietQrBankCode(bank.bank_name))}) • <code>${esc(bank.account_no)}</code></div>
        <div style="font-size:11.5px; color:var(--text-muted);">Chủ TK: <strong>${esc(bank.account_holder)}</strong></div>
      `;
    };

    const cachedSettings = this.state.settings || (window.Admin && Admin.settings) || {};
    renderPayBankBox(cachedSettings);
    if (!cachedSettings.company_name && typeof this.getPrintSettings === 'function') {
      this.getPrintSettings().then(s => {
        if (this.state.currentActiveOrderId === orderId) renderPayBankBox(s);
      }).catch(() => {});
    }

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
  // IN ẤN: PRINT QUOTE & JOB TICKET
  // ==========================================
  // IN ẤN: BÁO GIÁ / ĐƠN HÀNG / PHIẾU GIAO / LỆNH XƯỞNG
  // ==========================================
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

    const normalized = raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D');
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

  resolveOrderBankAccount(order, settings) {
    const customers = (this.state && Array.isArray(this.state.customers)) ? this.state.customers : [];
    const cust = (order && order.customer_id)
      ? customers.find(c => c.id === order.customer_id)
      : null;

    const pickValid = (b) => (b && b.is_active !== false && (b.account_no || b.bank_name) ? b : null);
    const freshCustBank = pickValid(cust?.resolved_bank_account);
    const orderBank = pickValid(order?.resolved_bank_account);
    const settingsDefaultBank = pickValid(settings?.default_bank_account);
    const rawBank = freshCustBank
      || (orderBank && (orderBank.is_customer_specific || !settingsDefaultBank) ? orderBank : null)
      || settingsDefaultBank
      || orderBank
      || null;

    if (rawBank) {
      const bankName = String(rawBank.bank_name || settings?.bank_name || 'Vietcombank').trim();
      const bankCode = rawBank.bank_code
        ? String(rawBank.bank_code).trim().toUpperCase()
        : this.resolveVietQrBankCode(bankName);
      return {
        ...rawBank,
        bank_name: bankName,
        bank_code: bankCode,
        account_no: String(rawBank.account_no || '').replace(/\s+/g, ''),
        account_holder: String(rawBank.account_holder || settings?.bank_holder || 'CÔNG TY TNHH TM DV IN TIA CHỚP').trim(),
        is_customer_specific: Boolean(rawBank.is_customer_specific)
      };
    }

    const legacyName = String(settings?.bank_name || 'Vietcombank').trim() || 'Vietcombank';
    return {
      id: null,
      bank_name: legacyName,
      bank_code: this.resolveVietQrBankCode(legacyName),
      account_no: String(settings?.bank_account || '0721000556346').replace(/\s+/g, ''),
      account_holder: String(settings?.bank_holder || 'CÔNG TY TNHH TM DV IN TIA CHỚP').trim(),
      branch: '',
      label: '',
      source: 'LEGACY_SETTINGS',
      is_customer_specific: false
    };
  },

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

    // Tính số tiền đã thanh toán (gồm cả cọc ban đầu + các lần thu tiền sau) & số tiền còn lại
    const totalSelling = Math.round(Number(order.total_selling) || 0);
    const remainingToPay = Math.max(0, Math.round(
      (order.remaining_amount !== undefined && order.remaining_amount !== null)
        ? Number(order.remaining_amount)
        : (totalSelling - Math.round(Number(order.deposit_amount) || 0))
    ));
    const paidTotal = Math.max(0, totalSelling - remainingToPay);
    const bank = this.resolveOrderBankAccount(order, S);
    const bankName = bank.bank_name || 'Vietcombank';
    const bankAcc = String(bank.account_no || '').replace(/\s+/g, '');
    const bankCode = bank.bank_code || this.resolveVietQrBankCode(bankName);
    const bankHolder = bank.account_holder || 'CÔNG TY TNHH TM DV IN TIA CHỚP';
    const esc = (s) => this.escapeHtml(s);
    const transferContent = `TT ${order.code}`;
    const showVietQr = (isQuoteMode || order.payment_status !== 'PAID') && order.status !== 'CANCELLED' && remainingToPay > 0 && !!bankAcc;
    const vietQrUrl = showVietQr
      ? `https://img.vietqr.io/image/${encodeURIComponent(bankCode)}-${encodeURIComponent(bankAcc)}-compact2.png?amount=${remainingToPay}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(bankHolder)}`
      : '';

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
            <td style="text-align:right; font-weight:800; font-size:11pt; color:${C};" class="price-cell">${this.formatNumber(totalSelling)} đ</td>
          </tr>
          ${(!isQuoteMode || paidTotal > 0) ? `
            <tr class="print-summary-row">
              <td colspan="5" style="text-align:right; font-weight:600;">Đã đặt cọc / Đã thanh toán:</td>
              <td style="text-align:right; color:${paidTotal > 0 ? '#16a34a' : '#64748b'}; font-weight:700;" class="price-cell">${this.formatNumber(paidTotal)} đ</td>
            </tr>
            <tr class="print-summary-row" style="background:${remainingToPay > 0 ? '#fff1f2' : '#f0fdf4'} !important;">
              <td colspan="5" style="text-align:right; font-weight:800; color:${remainingToPay > 0 ? '#be123c' : '#15803d'};">CÒN LẠI CẦN THANH TOÁN:</td>
              <td style="text-align:right; font-weight:800; font-size:10.5pt; color:${remainingToPay > 0 ? '#be123c' : '#15803d'};" class="price-cell">
                ${remainingToPay > 0 ? `${this.formatNumber(remainingToPay)} đ` : '0 đ (Đã thanh toán đủ)'}
              </td>
            </tr>
          ` : ''}
        </tbody>
      </table>

      <div class="print-terms" style="display:flex; justify-content:space-between; align-items:flex-start; gap:14px;">
        <div style="flex:1; min-width:0;">
          <div style="font-weight:700; color:#0f172a; margin-bottom:3px;">Điều khoản thanh toán &amp; Giao nhận:</div>
          <div>• <strong>Thời gian giao hàng:</strong> ${deliveryTimeSummary}</div>
          ${lines(isQuoteMode ? (S.quote_terms || S.order_terms) : (S.order_terms || S.quote_terms))}
          <div style="margin-top:3px;">• Thông tin tài khoản: <strong>${esc(bankName)} ${esc(bankAcc)} - ${esc(bankHolder)}</strong>.</div>
          ${showVietQr ? `<div style="margin-top:2px;">• Nội dung chuyển khoản: <strong style="color:#be123c;">${transferContent}</strong> (${this.formatNumber(remainingToPay)} đ)</div>` : ''}
        </div>
        ${showVietQr ? `
          <div style="width:142px; flex-shrink:0; text-align:center; border:1px solid #cbd5e1; border-radius:8px; padding:6px; background:#fff;">
            <img id="print-vietqr-img" src="${vietQrUrl}" alt="VietQR" style="width:128px; height:auto; display:block; margin:0 auto;">
            <div style="font-size:7.6pt; font-weight:700; color:${C}; margin-top:3px;">QUÉT MÃ VIETQR</div>
            <div style="font-size:7.2pt; color:#475569;">${transferContent}</div>
          </div>
        ` : ''}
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
            ? `<div style="height:68px; display:flex; align-items:center; justify-content:center; margin:4px 0;"><img src="${S.sign_company_image}" alt="" onerror="this.style.display='none'" style="max-height:64px; max-width:170px; object-fit:contain;"></div>`
            : `<div class="sig-space"></div>`}
          <div style="font-weight:700; color:#0f172a;">${S.sign_company_name || 'Dương Trần'}</div>
        </div>
      </div>
    `;

    // Chờ ảnh VietQR tải xong (tối đa 3 giây) trước khi bật hộp thoại in để đảm bảo QR luôn hiện nét trên PDF
    const qrImg = document.getElementById('print-vietqr-img');
    if (qrImg && !qrImg.complete) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 3000);
        qrImg.onload = () => { clearTimeout(timer); resolve(); };
        qrImg.onerror = () => { clearTimeout(timer); resolve(); };
      });
    }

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
            ? `<div style="height:68px; display:flex; align-items:center; justify-content:center; margin:4px 0;"><img src="${S.sign_company_image}" alt="" onerror="this.style.display='none'" style="max-height:64px; max-width:170px; object-fit:contain;"></div>`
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

      const remainingToPay = Math.max(0, Math.round(Number(order.remaining_amount) || 0));
      const paidTotal = Math.max(0, Math.round((Number(order.total_selling) || 0) - remainingToPay));
      const bank = this.resolveOrderBankAccount(order, S);
      const bankName = bank.bank_name || 'Vietcombank';
      const bankAcc = String(bank.account_no || '').replace(/\s+/g, '');
      const bankCode = bank.bank_code || this.resolveVietQrBankCode(bankName);
      const bankHolder = bank.account_holder || 'CÔNG TY TNHH TM DV IN TIA CHỚP';
      const esc = (s) => this.escapeHtml(s);
      const transferContent = `TT ${order.code}`;
      const showDeliveryQr = !isCodHidden && remainingToPay > 0 && order.payment_status !== 'PAID' && order.status !== 'CANCELLED' && !!bankAcc;
      const deliveryQrUrl = showDeliveryQr
        ? `https://img.vietqr.io/image/${encodeURIComponent(bankCode)}-${encodeURIComponent(bankAcc)}-compact2.png?amount=${remainingToPay}&addInfo=${encodeURIComponent(transferContent)}&accountName=${encodeURIComponent(bankHolder)}`
        : '';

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

        <div style="margin-top:12px; display:flex; justify-content:space-between; align-items:center; gap:14px; background:#fff7ed; padding:10px 14px; border:1px solid #fed7aa; border-radius:6px; page-break-inside:avoid;">
          <div style="flex:1; min-width:0;">
            <div style="font-size:8.8pt; color:#9a3412; line-height:1.45;">
              <div>• Quý khách vui lòng kiểm tra kỹ số lượng và tình trạng ấn phẩm trước khi ký nhận.</div>
              <div>• Mọi thắc mắc xin vui lòng gọi hotline <strong>${S.company_hotline || '0917 667 937'}</strong> để được hỗ trợ tức thì.</div>
            </div>
            <div style="margin-top:6px; font-size:9.3pt;">
              ${order.shipping_fee > 0 ? `
                <div>Cước phí vận chuyển: <strong>${this.formatNumber(order.shipping_fee)} đ</strong>
                  <span style="font-size:8.5pt; font-weight:600; color:${order.shipping_payer === 'SHOP' ? '#16a34a' : (order.shipping_payer === 'ADVANCE_COLLECT' ? '#d97706' : '#0284c7')};">
                    (${order.shipping_payer === 'SHOP'
              ? 'Tia Chớp hỗ trợ / Freeship'
              : (order.shipping_payer === 'ADVANCE_COLLECT' ? '⚡ Tia Chớp ứng trước - Gom thu cuối tháng' : 'Khách thanh toán')})
                  </span>
                </div>
              ` : ''}
              ${isCodHidden ? '' : `
                <div style="font-size:9pt; color:#334155; margin-top:2px;">
                  Tổng đơn: <strong>${this.formatNumber(order.total_selling || 0)} đ</strong> • Đã cọc/TT: <strong style="color:#16a34a;">${this.formatNumber(paidTotal)} đ</strong>
                </div>
                <div style="font-size:11pt; font-weight:800; color:${remainingToPay > 0 ? '#b91c1c' : '#15803d'}; margin-top:3px;">
                  CÒN LẠI CẦN THANH TOÁN (COD): ${remainingToPay > 0 ? this.formatNumber(remainingToPay) + ' đ' : '0 đ (Đã thanh toán đủ)'}
                </div>
                ${showDeliveryQr ? `<div style="font-size:8.4pt; color:#475569; margin-top:2px;">TK: <strong>${esc(bankName)} ${esc(bankAcc)}</strong> (${esc(bankHolder)}) • Nội dung CK: <strong style="color:#b91c1c;">${esc(transferContent)}</strong></div>` : ''}
              `}
            </div>
          </div>
          ${showDeliveryQr ? `
            <div style="width:136px; flex-shrink:0; text-align:center; border:1px solid #fdba74; border-radius:8px; padding:5px; background:#fff;">
              <img id="print-delivery-vietqr-img" src="${deliveryQrUrl}" alt="VietQR" style="width:124px; height:auto; display:block; margin:0 auto;">
              <div style="font-size:7.5pt; font-weight:700; color:${C}; margin-top:2px;">QUÉT QR THANH TOÁN</div>
              <div style="font-size:7.1pt; color:#475569;">${transferContent}</div>
            </div>
          ` : ''}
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
              ? `<div style="height:68px; display:flex; align-items:center; justify-content:center; margin:4px 0;"><img src="${S.sign_company_image}" alt="" onerror="this.style.display='none'" style="max-height:64px; max-width:170px; object-fit:contain;"></div>`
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

      // Chờ ảnh VietQR tải xong (tối đa 3 giây) trước khi in để QR luôn hiện sắc nét
      const qrImg = document.getElementById('print-delivery-vietqr-img');
      if (qrImg && !qrImg.complete) {
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 3000);
          qrImg.onload = () => { clearTimeout(timer); resolve(); };
          qrImg.onerror = () => { clearTimeout(timer); resolve(); };
        });
      }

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

  async autoRouteOrderModalItems() {
    const rows = [...document.querySelectorAll('#order-items-container .order-item-row')];
    const fb = document.getElementById('order-autoroute-feedback');
    if (!rows.length) {
      alert('Chưa có hạng mục nào để gợi ý xưởng!');
      return;
    }
    const items = rows.map(r => ({
      item_name: r.querySelector('.item-name')?.value?.trim() || '',
      specs: r.querySelector('.item-specs')?.value?.trim() || ''
    }));

    if (fb) {
      fb.style.display = 'block';
      fb.innerHTML = '⏳ AI đang chấm điểm chuyên môn, tải xưởng &amp; tỷ lệ khớp giá...';
    }
    try {
      const res = await fetch('/api/autopilot/suggest-items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thể gợi ý xưởng');

      const lines = [];
      (data.recommendations || []).forEach(rec => {
        const rowEl = rows[rec.index];
        const best = rec.suggestions?.[0];
        if (!rowEl || !best) return;
        const sel = rowEl.querySelector('.item-supplier');
        if (sel && sel.tagName === 'SELECT') {
          sel.value = best.supplier_id;
        }
        lines.push(`• <strong>${rec.item_name || ('Mục ' + (rec.index + 1))}</strong> → <strong style="color:#4ade80;">${best.supplier_name}</strong> (${best.score}/100 điểm • ${best.reasons.join(' • ')})`);
      });

      if (fb) {
        fb.innerHTML = `<div style="font-weight:700; color:var(--primary-light); margin-bottom:4px;">🤖 Smart Auto-Routing đã tự chọn xưởng tối ưu:</div>${lines.join('<br>') || 'Chưa có xưởng phù hợp.'}`;
      }
    } catch (err) {
      if (fb) fb.innerHTML = `<span style="color:var(--accent-rose);">❌ ${err.message}</span>`;
    }
  }
});
