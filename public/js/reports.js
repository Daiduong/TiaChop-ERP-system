/**
 * TIA CHỚP ERP - BÁO CÁO CÔNG NỢ • ĐỀ NGHỊ THANH TOÁN • THEO DÕI HĐ VAT
 */
window.Reports = {
  customers: [],
  tpl: null,
  columnDefs: {},

  esc: s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
  money: n => new Intl.NumberFormat('vi-VN').format(Math.round(n || 0)),

  async init() {
    try {
      const res = await fetch('/api/customers');
      this.customers = await res.json();
      const sel = document.getElementById('rp-customer');
      const cur = sel.value;
      sel.innerHTML = '<option value="">-- Chọn khách hàng --</option>' +
        this.customers.map(c => `<option value="${c.id}">${this.esc(c.name)}${c.total_debt > 0 ? ' • nợ ' + this.money(c.total_debt) : ''}</option>`).join('');
      sel.value = cur;
      const vsel = document.getElementById('vat-customer');
      if (vsel) {
        const vcur = vsel.value;
        vsel.innerHTML = '<option value="">Tất cả khách hàng</option>' +
          this.customers.map(c => `<option value="${c.id}">${this.esc(c.name)}</option>`).join('');
        vsel.value = vcur;
      }
      const stFilterSel = document.getElementById('st-filter-customer');
      if (stFilterSel) {
        const scur = stFilterSel.value;
        stFilterSel.innerHTML = '<option value="">Tất cả khách hàng</option>' +
          this.customers.map(c => `<option value="${c.id}">${this.esc(c.name)}</option>`).join('');
        stFilterSel.value = scur;
      }
      const stCustSel = document.getElementById('st-cust');
      if (stCustSel) {
        const sc2 = stCustSel.value;
        stCustSel.innerHTML = '<option value="">-- Chọn khách hàng --</option>' +
          this.customers.map(c => `<option value="${c.id}">${this.esc(c.name)}${c.total_debt > 0 ? ' • nợ ' + this.money(c.total_debt) : ''}</option>`).join('');
        stCustSel.value = sc2;
      }
      if (window.CustomerPicker) {
        CustomerPicker.attach('rp-customer', { emptyLabel: '-- Chọn khách hàng --', placeholder: '🔍 Tìm khách xem công nợ...', allowEmpty: true });
        CustomerPicker.attach('vat-customer', { emptyLabel: 'Tất cả khách hàng', placeholder: '🔍 Lọc HĐ VAT theo khách...', compact: true });
        CustomerPicker.attach('st-filter-customer', { emptyLabel: 'Tất cả khách hàng', placeholder: '🔍 Lọc bảng kê theo khách...', compact: true });
        CustomerPicker.attach('st-cust', { emptyLabel: '-- Chọn khách hàng --', placeholder: '🔍 Gõ tên khách lập bảng kê...', allowEmpty: true });
        CustomerPicker.sync();
      }
      sel.onchange = () => { document.getElementById('rp-template-box').style.display = 'none'; };
    } catch (e) { console.error(e); }
    this.loadStatements();
    this.loadVat();
  },

  query(extra = {}) {
    const id = document.getElementById('rp-customer').value;
    if (!id) { alert('Vui lòng chọn khách hàng'); return null; }
    const p = new URLSearchParams({ customer_id: id, ...extra });
    const f = document.getElementById('rp-from').value, t = document.getElementById('rp-to').value;
    if (f) p.set('from', f);
    if (t) p.set('to', t);
    p.set('include_paid', '0');
    p.set('item_detail', document.getElementById('rp-item-detail')?.checked ? '1' : '0');
    return p;
  },

  // Mở Excel (tải về) hoặc trang in/PDF ở tab mới
  open(kind, format) {
    const p = this.query(format ? { format } : {});
    if (!p) return;
    if (format === 'xlsx') window.location.href = `/api/reports/${kind}?${p}`;
    else window.open(`/api/reports/${kind}?${p}`, '_blank');
  },

  async view() {
    const p = this.query({ format: 'json' });
    if (!p) return;
    const box = document.getElementById('rp-result');
    box.innerHTML = '<p style="color:var(--text-dim)">Đang tải…</p>';
    const res = await fetch(`/api/reports/debt?${p}`);
    const d = await res.json();
    if (d.error) { box.innerHTML = `<p style="color:var(--accent-rose)">${this.esc(d.error)}</p>`; return; }
    const cols = d.tpl.columns;
    const fmt = (c, r) => c === 'date' ? new Date(String(r.date).replace(' ', 'T') + 'Z').toLocaleDateString('vi-VN')
      : d.columnDefs[c].money ? this.money(r[c]) : (c === 'quantity' ? this.money(r[c]) : this.esc(r[c]));
    const countLabel = d.item_detail ? `${d.rows.length} món hàng (${d.order_count || 0} đơn)` : `${d.rows.length} đơn`;
    const bank = this.resolveCustomerBank(d.customer?.id, d.resolved_bank_account);
    const bankSummaryHtml = this.renderBankSummaryLine(bank, true);
    box.innerHTML = `
      <div style="font-size:12px;margin-bottom:6px;color:var(--text-muted)">Template: <strong>${d.custom ? 'Riêng của khách hàng' : 'Mặc định'}</strong> • ${countLabel}</div>
      ${bankSummaryHtml}
      <div class="table-responsive"><table class="data-table">
        <thead><tr>${cols.map(c => `<th style="text-align:${d.columnDefs[c].align || 'left'}">${d.columnDefs[c].label}</th>`).join('')}</tr></thead>
        <tbody>${d.rows.map(r => `<tr>${cols.map(c => `<td style="text-align:${d.columnDefs[c].align || 'left'}">${fmt(c, r)}</td>`).join('')}</tr>`).join('') ||
          `<tr><td colspan="${cols.length}" style="text-align:center;color:var(--text-dim)">Không có công nợ</td></tr>`}</tbody>
      </table></div>
      <div style="margin-top:8px;font-weight:700;display:flex;gap:16px;flex-wrap:wrap;">
        ${d.item_detail ? `<span>Tổng tiền hàng: ${this.money(d.totals.items_total)} đ</span><span>VAT: ${this.money(d.totals.vat)} đ</span><span>Đã thanh toán: <span style="color:var(--accent-green)">${this.money(d.totals.paid)} đ</span></span>` : ''}
        <span>Tổng còn nợ: <span style="color:var(--accent-rose)">${this.money(d.totals.remaining)} đ</span></span>
      </div>`;
  },

  resolveCustomerBank(customerId, explicitBank = null) {
    if (explicitBank && (explicitBank.account_no || explicitBank.bank_name)) return explicitBank;
    const cid = customerId ? String(customerId).trim() : '';
    if (cid) {
      const c1 = (this.customers || []).find(c => c.id === cid);
      if (c1?.resolved_bank_account?.account_no) return c1.resolved_bank_account;
      const c2 = (window.App?.state?.customers || []).find(c => c.id === cid);
      if (c2?.resolved_bank_account?.account_no) return c2.resolved_bank_account;
    }
    const def = window.App?.state?.settings?.default_bank_account;
    if (def && (def.account_no || def.bank_name)) return def;
    const S = window.App?.state?.settings || {};
    if (S.bank_account || S.bank_name) {
      return {
        bank_name: S.bank_name || 'Vietcombank',
        bank_code: window.App?.resolveVietQrBankCode ? App.resolveVietQrBankCode(S.bank_name) : 'VCB',
        account_no: String(S.bank_account || '').replace(/\s+/g, ''),
        account_holder: S.bank_holder || '',
        is_customer_specific: false
      };
    }
    return null;
  },

  renderBankSummaryLine(bank, asBox = false) {
    if (!bank || (!bank.account_no && !bank.bank_name)) return '';
    const e = this.esc;
    const tag = bank.is_customer_specific
      ? '<span class="badge badge-confirmed" style="font-size:10px;">Riêng của KH</span>'
      : '<span class="badge badge-draft" style="font-size:10px;">Mặc định công ty</span>';
    const holderPart = bank.account_holder ? ` • ${e(bank.account_holder)}` : '';
    const codePart = bank.bank_code ? ` (${e(bank.bank_code)})` : '';
    if (asBox) {
      return `<div style="font-size:12px; margin-bottom:8px; padding:6px 10px; border-radius:6px; background:rgba(56,189,248,0.08); border:1px solid rgba(56,189,248,0.25);">🏦 <strong>TK nhận thanh toán:</strong> ${e(bank.bank_name)}${codePart} • <code>${e(bank.account_no)}</code>${holderPart} ${tag}</div>`;
    }
    return `<div><strong>TK nhận thanh toán:</strong> ${e(bank.bank_name)}${codePart} • <code>${e(bank.account_no)}</code>${holderPart} ${tag}</div>`;
  },

  // ---------- Template ----------
  async openTemplate() {
    const customerId = document.getElementById('rp-customer').value;
    const res = await fetch(`/api/reports/template/${customerId || 'DEFAULT'}`);
    const d = await res.json();
    this.tpl = d.tpl; this.columnDefs = d.columnDefs;
    const t = d.tpl, e = this.esc;
    const box = document.getElementById('rp-template-box');
    const custName = customerId ? e(document.getElementById('rp-customer').selectedOptions[0].textContent.split(' • nợ')[0]) : '';
    box.style.display = 'block';
    box.innerHTML = `
      <h3 style="font-size:14px;margin-bottom:10px">⚙️ Chỉnh Template Báo Cáo</h3>
      <div style="margin-bottom:10px">
        <label class="form-label">Áp dụng cho</label>
        <select class="form-control" id="tpl-scope" style="max-width:360px">
          <option value="DEFAULT">Mặc định (mọi khách hàng)</option>
          ${customerId ? `<option value="${customerId}" ${d.custom ? 'selected' : ''}>Riêng: ${custName}</option>` : ''}
        </select>
        <div style="font-size:11px;color:var(--text-dim);margin-top:4px">Chọn khách hàng ở trên rồi mở lại để tạo template riêng. Template riêng sẽ ghi đè mặc định.</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
        <div><label class="form-label">Tiêu đề báo cáo</label><input class="form-control" id="tpl-title" value="${e(t.title)}"></div>
        <div><label class="form-label">Hạn thanh toán (ngày, cho giấy đề nghị)</label><input type="number" class="form-control" id="tpl-days" value="${t.pr_deadline_days}"></div>
        <div style="grid-column:1/-1"><label class="form-label">Cột hiển thị</label><div style="display:flex;flex-wrap:wrap;gap:12px">
          ${Object.keys(this.columnDefs).map(c => `<label style="font-size:12px"><input type="checkbox" class="tpl-col" value="${c}" ${t.columns.includes(c) ? 'checked' : ''}> ${this.columnDefs[c].label}</label>`).join('')}
        </div></div>
        <div><label class="form-label">Ghi chú đầu bảng</label><textarea class="form-control" id="tpl-note" rows="2">${e(t.note)}</textarea></div>
        <div><label class="form-label">Lời dẫn giấy đề nghị thanh toán</label><textarea class="form-control" id="tpl-intro" rows="2">${e(t.pr_intro)}</textarea></div>
        <div><label class="form-label">Thông tin chuyển khoản</label><textarea class="form-control" id="tpl-bank" rows="3">${e(t.bank_info)}</textarea></div>
        <div><label class="form-label">Ghi chú cuối trang</label><textarea class="form-control" id="tpl-footer" rows="3">${e(t.footer_note)}</textarea></div>
        <div><label class="form-label">Chữ ký bên trái</label><input class="form-control" id="tpl-sigl" value="${e(t.signature_left)}"></div>
        <div><label class="form-label">Chữ ký bên phải</label><input class="form-control" id="tpl-sigr" value="${e(t.signature_right)}"></div>
        <label style="font-size:12px"><input type="checkbox" id="tpl-sig" ${t.show_signature ? 'checked' : ''}> Hiển thị khối chữ ký</label>
        <span style="font-size:12px; color:var(--accent-amber);">🔒 Bảng công nợ chỉ lấy các đơn chưa thanh toán</span>
      </div>
      <div style="display:flex;gap:8px;margin-top:12px">
        <button class="btn btn-primary btn-sm" id="tpl-save" onclick="Reports.saveTemplate()">💾 Lưu Template</button>
        ${d.custom ? `<button class="btn btn-secondary btn-sm" id="tpl-reset" onclick="Reports.resetTemplate('${customerId}')">↩️ Bỏ template riêng</button>` : ''}
        <button class="btn btn-secondary btn-sm" onclick="document.getElementById('rp-template-box').style.display='none'">Đóng</button>
      </div>`;
  },

  async saveTemplate() {
    const v = id => document.getElementById(id).value;
    const body = {
      title: v('tpl-title'), pr_deadline_days: Number(v('tpl-days')) || 0, note: v('tpl-note'),
      pr_intro: v('tpl-intro'), bank_info: v('tpl-bank'), footer_note: v('tpl-footer'),
      signature_left: v('tpl-sigl'), signature_right: v('tpl-sigr'),
      show_signature: document.getElementById('tpl-sig').checked,
      include_paid: false,
      columns: [...document.querySelectorAll('.tpl-col:checked')].map(i => i.value),
    };
    if (!body.columns.length) { alert('Chọn ít nhất 1 cột'); return; }
    const res = await fetch(`/api/reports/template/${v('tpl-scope')}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (res.ok) { alert('Đã lưu template'); this.openTemplate(); }
  },

  async resetTemplate(id) {
    if (!confirm('Bỏ template riêng và dùng lại mặc định?')) return;
    await fetch(`/api/reports/template/${id}`, { method: 'DELETE' });
    this.openTemplate();
  },

  // ---------- VAT: xuất hóa đơn theo đơn hàng / theo bảng kê công nợ ----------
  vatRows: [],
  vatInvoicesList: [],
  vatPaymentContext: null,
  _vatLoadSeq: 0,
  _submittingVatPay: false,

  renderVatPaymentCell(r) {
    const e = this.esc;
    const paidAmt = Math.max(0, Math.round(Number(r.paid_amount) || 0));
    const remAmt = Math.max(0, Math.round(Number(r.remaining_amount) || 0));
    const payStatus = r.payment_status || (r.remaining_amount !== undefined && remAmt <= 0 ? 'PAID' : (paidAmt > 0 ? 'PARTIAL' : 'UNPAID'));
    const paidAt = r.paid_at ? String(r.paid_at).slice(0, 10) : '';

    if (payStatus === 'PAID') {
      return `<span class="badge badge-paid">✅ Đã thu tiền</span>` +
        (paidAmt > 0 || paidAt
          ? `<div style="font-size:11px;color:var(--accent-green);margin-top:2px;">${paidAmt > 0 ? `${this.money(paidAmt)} đ` : ''}${paidAmt > 0 && paidAt ? ' • ' : ''}${paidAt ? e(paidAt) : ''}</div>`
          : '');
    }
    if (payStatus === 'PARTIAL') {
      return `<span class="badge badge-partial">⏳ Thu 1 phần</span>` +
        `<div style="font-size:11px;color:var(--text-dim);margin-top:2px;">Đã thu ${this.money(paidAmt)} đ • Còn ${this.money(remAmt)} đ</div>`;
    }
    return `<span class="badge badge-unpaid">❌ Chưa thu tiền</span>` +
      (remAmt > 0 ? `<div style="font-size:11px;color:var(--accent-rose);margin-top:2px;">Còn ${this.money(remAmt)} đ</div>` : '');
  },

  async loadVat() {
    this._vatLoadSeq = (this._vatLoadSeq || 0) + 1;
    const seq = this._vatLoadSeq;
    const status = document.getElementById('vat-filter')?.value || 'pending';
    const cust = document.getElementById('vat-customer')?.value || '';
    const payStatus = document.getElementById('vat-payment-filter')?.value || 'ALL';
    const q = (document.getElementById('vat-search')?.value || '').trim();
    const params = new URLSearchParams({ status });
    if (cust) params.set('customer_id', cust);
    if (payStatus && payStatus !== 'ALL') params.set('payment_status', payStatus);
    if (q) params.set('q', q);

    const res = await fetch(`/api/reports/vat?${params.toString()}`);
    if (seq !== this._vatLoadSeq) return;
    if (!res.ok) return;
    const d = await res.json();
    if (seq !== this._vatLoadSeq) return;
    this.vatRows = Array.isArray(d.rows) ? d.rows : [];
    const sum = d.summary || {};
    const payPart = (sum.paid !== undefined || sum.partial !== undefined || sum.unpaid !== undefined)
      ? ` • Đã thu: ${sum.paid || 0} • Thu 1 phần: ${sum.partial || 0} • Chưa thu: ${sum.unpaid || 0}`
      : '';
    const sumEl = document.getElementById('vat-summary');
    if (sumEl) {
      sumEl.textContent = `Đã xuất: ${sum.invoiced || 0} mục • Chưa xuất: ${sum.pending || 0} mục${payPart} (các đơn đã lập bảng kê được gom theo từng bảng kê)`;
    }
    const e = this.esc;
    const tbody = document.querySelector('#vat-table tbody');
    if (!tbody) return;
    tbody.innerHTML = this.vatRows.map(r => {
      const payCell = this.renderVatPaymentCell(r);
      const remAmt = Math.max(0, Math.round(Number(r.remaining_amount) || 0));
      const payStatus = r.payment_status || (r.remaining_amount !== undefined && remAmt <= 0 ? 'PAID' : 'UNPAID');

      if (r.row_type === 'STATEMENT') {
        const done = !!r.is_invoiced;
        const ordersTip = (r.order_codes || []).join(', ');
        const stTotal = Math.round(Number(r.statement_total_amount) || 0);
        const vatSell = Math.round(Number(r.total_selling) || 0);
        const hasMixed = stTotal > 0 && stTotal !== vatSell;
        const amountSub = hasMixed
          ? `<div style="font-size:11px;color:var(--text-dim)">Tổng đơn VAT: ${this.money(vatSell)} đ</div><div style="font-size:11px;color:var(--primary-light);font-weight:600;">Tổng BK: ${this.money(stTotal)} đ</div>`
          : `<div style="font-size:11px;color:var(--text-dim)">Tổng ${this.money(vatSell)} đ</div>`;
        const canCollect = done && payStatus !== 'PAID' && remAmt > 0;
        return `<tr style="background:rgba(56,189,248,0.04);">
          <td></td>
          <td>
            <span class="badge badge-confirmed" style="font-size:10px; margin-bottom:2px;">📋 BẢNG KÊ</span>
            <div><strong>${e(r.code)}</strong> <span style="font-size:11px; color:var(--text-dim);">(${r.orders_count} đơn)</span></div>
            <div style="font-size:11px; color:var(--text-muted);" title="${e(ordersTip)}">${e(r.title || '')}</div>
          </td>
          <td>${e(r.customer_name)}</td>
          <td>${e(r.vat_rate)}% • ${this.money(r.vat_amount)} đ${amountSub}</td>
          <td>${done
            ? `<span class="badge badge-paid">${e(r.vat_invoice_no)}</span>`
            : (r.vat_invoice_no
              ? `<span class="badge badge-partial">${e(r.vat_invoice_no)}</span>`
              : '<span class="badge badge-unpaid">Chưa xuất</span>')}</td>
          <td>${e(r.vat_invoiced_at || '')}</td>
          <td>${payCell}</td>
          <td>
            <div style="display:flex; gap:5px; flex-wrap:wrap;">
              <button class="btn btn-secondary btn-sm" onclick="window.open('/api/reports/statements/${e(r.statement_id)}/export?format=html','_blank')">🖨️ Xem BK</button>
              ${done
                ? `${canCollect ? `<button class="btn btn-primary btn-sm" onclick="Reports.openVatStatementPaymentModal('${e(r.statement_id)}')">💰 Thu tiền BK</button>` : ''}${r.vat_invoice_id ? ` <button class="btn btn-secondary btn-sm" onclick="Reports.cancelInvoice('${e(r.vat_invoice_id)}')">Hủy HĐ</button>` : ''}`
                : `<button class="btn btn-primary btn-sm" onclick="Reports.issueSavedStatement('${e(r.statement_id)}')">📋 Xuất HĐ Bảng Kê</button>`}
            </div>
          </td>
        </tr>`;
      }
      const done = !!r.vat_invoice_no;
      const canCollect = done && payStatus !== 'PAID' && remAmt > 0;
      return `<tr>
        <td>${done ? '' : `<input type="checkbox" class="vat-sel" value="${e(r.id)}">`}</td>
        <td><strong>${e(r.code)}</strong></td>
        <td>${e(r.customer_name)}</td>
        <td>${e(r.vat_rate)}% • ${this.money(r.vat_amount)} đ<div style="font-size:11px;color:var(--text-dim)">Tổng ${this.money(r.total_selling)} đ</div></td>
        <td>${done ? `<span class="badge badge-paid">${e(r.vat_invoice_no)}</span>` : '<span class="badge badge-unpaid">Chưa xuất</span>'}</td>
        <td>${e(r.vat_invoiced_at || '')}</td>
        <td>${payCell}</td>
        <td>
          <div style="display:flex; gap:5px; flex-wrap:wrap;">
            ${done
              ? `${canCollect ? `<button class="btn btn-primary btn-sm" onclick="Reports.openVatRowPaymentModal('${e(r.id)}')">💰 Thu tiền HĐ</button>` : ''}${r.vat_invoice_id ? `<button class="btn btn-secondary btn-sm" onclick="window.open('/api/reports/vat-invoices/${e(r.vat_invoice_id)}/print','_blank')">🖨️ Bảng kê</button> <button class="btn btn-secondary btn-sm" onclick="Reports.cancelInvoice('${e(r.vat_invoice_id)}')">Hủy HĐ</button>` : ''}`
              : `<button class="btn btn-primary btn-sm" onclick="Reports.issueOrder('${e(r.id)}')">Xuất HĐ theo đơn</button>`}
          </div>
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="8" style="text-align:center;color:var(--text-dim)">Không có đơn hoặc bảng kê nào</td></tr>';
  },

  issueSavedStatement(statementId) {
    const r = this.vatRows.find(x => x.row_type === 'STATEMENT' && x.statement_id === statementId);
    if (!r || !Array.isArray(r.pending_order_ids) || !r.pending_order_ids.length) {
      alert('Bảng kê này không còn đơn VAT nào chưa xuất hóa đơn.');
      return;
    }
    this.createInvoice({
      mode: 'STATEMENT',
      customer_id: r.customer_id,
      order_ids: r.pending_order_ids,
      notes: `Xuất hóa đơn theo bảng kê ${r.code}`
    });
  },

  async createInvoice(payload) {
    const no = prompt('Nhập số hóa đơn VAT:');
    if (!no) return;
    const date = prompt('Ngày xuất hóa đơn (YYYY-MM-DD):', new Date().toISOString().slice(0, 10));
    if (!date) return;
    const res = await fetch('/api/reports/vat-invoices', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, invoice_no: no, invoice_date: date }),
    });
    const d = await res.json();
    if (!res.ok) { alert(d.error || 'Xuất hóa đơn thất bại'); return; }
    this.loadVat();
    this.loadStatements();
    if (payload.mode === 'STATEMENT' && confirm('Đã ghi nhận hóa đơn. In bảng kê kèm theo?')) {
      window.open(`/api/reports/vat-invoices/${d.id}/print`, '_blank');
    }
  },

  issueOrder(orderId) {
    const r = this.vatRows.find(x => x.id === orderId);
    this.createInvoice({ mode: 'ORDER', customer_id: r.customer_id, order_ids: [orderId] });
  },

  issueStatement() {
    const ids = [...document.querySelectorAll('.vat-sel:checked')].map(i => i.value);
    if (!ids.length) { alert('Tích chọn các đơn (cùng một khách hàng) cần gộp vào bảng kê'); return; }
    const custs = new Set(ids.map(id => this.vatRows.find(x => x.id === id).customer_id));
    if (custs.size > 1) { alert('Các đơn được chọn phải cùng một khách hàng'); return; }
    this.createInvoice({ mode: 'STATEMENT', customer_id: [...custs][0], order_ids: ids });
  },

  async cancelInvoice(id) {
    const row = (this.vatRows || []).find(r =>
      r.vat_invoice_id === id || (Array.isArray(r.invoice_ids) && r.invoice_ids.includes(id))
    );
    const isPaidOrPartial = row && (row.payment_status === 'PAID' || row.payment_status === 'PARTIAL');
    const msg = isPaidOrPartial
      ? 'Hủy hóa đơn này? Các đơn liên quan sẽ trở lại trạng thái chưa xuất HĐ.\n\n⚠️ Lưu ý: Hóa đơn/bảng kê này đã có giao dịch thu tiền. Các phiếu thu đã ghi nhận vẫn được giữ nguyên và hóa đơn xuất thay thế sau này sẽ tự động kế thừa trạng thái đã thanh toán.'
      : 'Hủy hóa đơn này? Các đơn liên quan sẽ trở lại trạng thái chưa xuất HĐ.';
    if (!confirm(msg)) return;
    const res = await fetch(`/api/reports/vat-invoices/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      alert(d.error || 'Hủy hóa đơn thất bại');
      return;
    }
    this.loadVat();
    this.loadStatements();
  },

  _resetVatPaymentForm(defaultAmount) {
    this._submittingVatPay = false;
    const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    const amtEl = document.getElementById('vp-amount');
    if (amtEl) amtEl.value = (defaultAmount && Number(defaultAmount) > 0) ? Math.round(Number(defaultAmount)) : '';
    const dateEl = document.getElementById('vp-date');
    if (dateEl) dateEl.value = today;
    const methodEl = document.getElementById('vp-method');
    if (methodEl) methodEl.value = 'BANK_TRANSFER';
    const refEl = document.getElementById('vp-ref');
    if (refEl) refEl.value = '';
    const notesEl = document.getElementById('vp-notes');
    if (notesEl) notesEl.value = '';
    const btn = document.getElementById('btn-confirm-vat-pay');
    if (btn) {
      btn.disabled = false;
      btn.textContent = '✅ Xác Nhận Thu Tiền';
    }
  },

  openVatStatementPaymentModal(statementId) {
    const r = (this.vatRows || []).find(x => x.row_type === 'STATEMENT' && x.statement_id === statementId);
    if (!r) return alert('Không tìm thấy thông tin bảng kê!');
    const e = this.esc;
    const rem = Math.max(0, Math.round(Number(r.remaining_amount) || 0));
    const paid = Math.max(0, Math.round(Number(r.paid_amount) || 0));
    const vatSell = Math.round(Number(r.total_selling) || 0);
    const stTotal = Math.round(Number(r.statement_total_amount) || 0);
    const hasMixed = stTotal > 0 && stTotal !== vatSell;

    document.getElementById('vp-mode').value = 'STATEMENT';
    document.getElementById('vp-statement-id').value = r.statement_id || '';
    document.getElementById('vp-invoice-id').value = '';
    document.getElementById('vp-invoice-no').value = '';
    document.getElementById('vp-lookup-box').style.display = 'none';
    document.getElementById('vp-modal-title').textContent = '💰 Xác Nhận Thu Tiền Theo Bảng Kê';

    this.vatPaymentContext = {
      mode: 'STATEMENT',
      statement_id: r.statement_id,
      remaining_amount: rem
    };

    const bankLine = this.renderBankSummaryLine(this.resolveCustomerBank(r.customer_id, r.resolved_bank_account));
    document.getElementById('vp-summary-box').innerHTML = `
      <div><strong>Bảng kê:</strong> <span style="color:var(--primary-light);">${e(r.code)}</span>${r.title ? ` — ${e(r.title)}` : ''} (${r.orders_count || 0} đơn VAT)</div>
      <div><strong>Khách hàng:</strong> ${e(r.customer_name)}</div>
      <div><strong>Hóa đơn VAT:</strong> <span style="color:#4ade80; font-weight:700;">${e(r.vat_invoice_no || '')}</span>${r.vat_invoiced_at ? ` • Ngày xuất: ${e(r.vat_invoiced_at)}` : ''}</div>
      ${hasMixed
        ? `<div><strong>Tổng đơn VAT:</strong> ${this.money(vatSell)} đ • <strong>Tổng BK:</strong> <span style="color:var(--primary-light); font-weight:700;">${this.money(stTotal)} đ</span></div>`
        : `<div><strong>Tổng giá trị:</strong> ${this.money(vatSell)} đ</div>`}
      <div><strong>Đã thu:</strong> <span style="color:var(--accent-green);">${this.money(paid)} đ</span> • <strong>Còn phải thu:</strong> <strong style="color:var(--accent-rose); font-size:14px;">${this.money(rem)} đ</strong></div>
      ${bankLine}
    `;

    this._resetVatPaymentForm(rem);
    document.getElementById('modal-vat-payment')?.classList.add('active');
  },

  openVatRowPaymentModal(rowId) {
    const r = (this.vatRows || []).find(x => x.id === rowId);
    if (!r) return alert('Không tìm thấy thông tin hóa đơn VAT!');
    if (r.row_type === 'STATEMENT') return this.openVatStatementPaymentModal(r.statement_id);

    const e = this.esc;
    const rem = Math.max(0, Math.round(Number(r.remaining_amount) || 0));
    const paid = Math.max(0, Math.round(Number(r.paid_amount) || 0));
    const total = Math.round(Number(r.total_selling) || 0);

    document.getElementById('vp-mode').value = 'INVOICE';
    document.getElementById('vp-statement-id').value = '';
    document.getElementById('vp-invoice-id').value = r.vat_invoice_id || '';
    document.getElementById('vp-invoice-no').value = r.vat_invoice_no || '';
    document.getElementById('vp-lookup-box').style.display = 'none';
    document.getElementById('vp-modal-title').textContent = '💰 Xác Nhận Thu Tiền Theo Số HĐ VAT';

    this.vatPaymentContext = {
      mode: 'INVOICE',
      invoice_id: r.vat_invoice_id || null,
      invoice_no: r.vat_invoice_no || '',
      remaining_amount: rem
    };

    const bankLine = this.renderBankSummaryLine(this.resolveCustomerBank(r.customer_id, r.resolved_bank_account));
    document.getElementById('vp-summary-box').innerHTML = `
      <div><strong>Số hóa đơn VAT:</strong> <span style="color:#4ade80; font-weight:700;">${e(r.vat_invoice_no || '')}</span>${r.vat_invoiced_at ? ` • Ngày xuất: ${e(r.vat_invoiced_at)}` : ''}</div>
      <div><strong>Đơn hàng:</strong> <span style="color:var(--primary-light);">${e(r.code)}</span></div>
      <div><strong>Khách hàng:</strong> ${e(r.customer_name)}</div>
      <div><strong>Tổng tiền:</strong> ${this.money(total)} đ • <strong>Đã thu:</strong> <span style="color:var(--accent-green);">${this.money(paid)} đ</span></div>
      <div><strong>Còn phải thu:</strong> <strong style="color:var(--accent-rose); font-size:14px;">${this.money(rem)} đ</strong></div>
      ${bankLine}
    `;

    this._resetVatPaymentForm(rem);
    document.getElementById('modal-vat-payment')?.classList.add('active');
  },

  async openVatInvoiceLookupModal() {
    document.getElementById('vp-mode').value = 'INVOICE';
    document.getElementById('vp-statement-id').value = '';
    document.getElementById('vp-invoice-id').value = '';
    document.getElementById('vp-invoice-no').value = '';
    document.getElementById('vp-lookup-box').style.display = 'block';
    document.getElementById('vp-modal-title').textContent = '💰 Thu Tiền Theo Số Hóa Đơn VAT';
    const noInput = document.getElementById('vp-invoice-no-input');
    if (noInput) noInput.value = '';
    const fb = document.getElementById('vp-lookup-feedback');
    if (fb) fb.innerHTML = '';
    const sel = document.getElementById('vp-invoice-select');
    if (sel) sel.innerHTML = '<option value="">⏳ Đang tải danh sách HĐ VAT chưa thu đủ...</option>';

    this.vatPaymentContext = null;
    this._resetVatPaymentForm('');
    document.getElementById('vp-summary-box').innerHTML = '<span style="color:var(--text-muted);">Chọn hóa đơn VAT từ danh sách hoặc nhập số HĐ VAT rồi bấm <strong>🔍 Tra cứu</strong>.</span>';
    document.getElementById('modal-vat-payment')?.classList.add('active');

    try {
      const res = await fetch('/api/reports/vat-invoices?status=ACTIVE&payment_status=UNPAID,PARTIAL&include_legacy=1');
      if (!res.ok) throw new Error('Không tải được danh sách hóa đơn VAT');
      const list = await res.json();
      this.vatInvoicesList = Array.isArray(list) ? list : [];
      const e = this.esc;
      if (sel) {
        sel.innerHTML = `<option value="">-- Chọn số HĐ VAT (${this.vatInvoicesList.length} HĐ chưa thu đủ) --</option>` +
          this.vatInvoicesList.map((inv, idx) => {
            const rem = Math.max(0, Math.round(Number(inv.live_remaining_amount ?? inv.total) || 0));
            const tag = inv.is_legacy ? ' [Đơn lẻ cũ]' : '';
            return `<option value="${idx}">HĐ ${e(inv.invoice_no)} — ${e(inv.customer_name || '')} (Còn ${this.money(rem)} đ)${tag}</option>`;
          }).join('');
      }
    } catch (err) {
      if (sel) sel.innerHTML = '<option value="">-- Không tải được danh sách HĐ VAT --</option>';
      if (fb) fb.innerHTML = `<span style="color:var(--accent-rose);">❌ ${this.esc(err.message)}</span>`;
    }
  },

  onVatInvoiceNoInput() {
    const invIdEl = document.getElementById('vp-invoice-id');
    if (invIdEl) invIdEl.value = '';
    const invNoEl = document.getElementById('vp-invoice-no');
    if (invNoEl) invNoEl.value = '';
    this.vatPaymentContext = null;
    const sel = document.getElementById('vp-invoice-select');
    if (sel && sel.value !== '') {
      const selectedInv = this.vatInvoicesList[Number(sel.value)];
      const typed = (document.getElementById('vp-invoice-no-input')?.value || '').trim();
      if (!selectedInv || String(selectedInv.invoice_no || '').trim() !== typed) {
        sel.value = '';
      }
    }
    const fb = document.getElementById('vp-lookup-feedback');
    if (fb) fb.innerHTML = '';
    const btn = document.getElementById('btn-confirm-vat-pay');
    if (btn) btn.disabled = false;
  },

  onVatInvoiceSelectChange() {
    const sel = document.getElementById('vp-invoice-select');
    const idxStr = sel ? sel.value : '';
    if (!idxStr) {
      this.vatPaymentContext = null;
      document.getElementById('vp-invoice-id').value = '';
      document.getElementById('vp-invoice-no').value = '';
      const noInput = document.getElementById('vp-invoice-no-input');
      if (noInput) noInput.value = '';
      const fb = document.getElementById('vp-lookup-feedback');
      if (fb) fb.innerHTML = '';
      document.getElementById('vp-amount').value = '';
      document.getElementById('vp-summary-box').innerHTML = '<span style="color:var(--text-muted);">Chọn hóa đơn VAT từ danh sách hoặc nhập số HĐ VAT rồi bấm <strong>🔍 Tra cứu</strong>.</span>';
      const btn = document.getElementById('btn-confirm-vat-pay');
      if (btn) btn.disabled = false;
      return;
    }
    const inv = this.vatInvoicesList[Number(idxStr)];
    if (!inv) return;
    const noInput = document.getElementById('vp-invoice-no-input');
    if (noInput) noInput.value = inv.invoice_no || '';
    this.lookupVatInvoiceByNo(inv.invoice_no);
  },

  async lookupVatInvoiceByNo(invoiceNoArg = null) {
    const noInput = document.getElementById('vp-invoice-no-input');
    const rawNo = invoiceNoArg !== null && invoiceNoArg !== undefined ? invoiceNoArg : (noInput?.value || '');
    const invoiceNo = String(rawNo).trim();
    const fb = document.getElementById('vp-lookup-feedback');
    const btn = document.getElementById('btn-confirm-vat-pay');
    if (!invoiceNo) {
      if (fb) fb.innerHTML = '<span style="color:var(--accent-rose);">Vui lòng nhập số hóa đơn VAT cần tra cứu.</span>';
      return;
    }

    if (fb) fb.innerHTML = '<span style="color:var(--text-muted);">⏳ Đang tra cứu hóa đơn VAT...</span>';
    try {
      const res = await fetch(`/api/reports/vat-invoices/lookup?invoice_no=${encodeURIComponent(invoiceNo)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không tìm thấy hóa đơn VAT');

      const e = this.esc;
      const inv = data.invoice;
      const orders = Array.isArray(data.orders) ? data.orders : [];
      const sum = data.summary || {};
      const st = data.statement;
      const total = Math.max(0, Math.round(Number(sum.total) || 0));
      const paid = Math.max(0, Math.round(Number(sum.paid_amount) || 0));
      const rem = Math.max(0, Math.round(Number(sum.remaining_amount) || 0));
      const payStatus = sum.payment_status || (rem <= 0 ? 'PAID' : (paid > 0 ? 'PARTIAL' : 'UNPAID'));
      const resolvedNo = inv ? inv.invoice_no : invoiceNo;
      const custName = inv?.customer_name || orders[0]?.customer_name || '';
      const invDate = inv?.invoice_date || orders[0]?.vat_invoiced_at || '';
      const orderCodes = orders.map(o => o.code).filter(Boolean).join(', ');

      document.getElementById('vp-mode').value = 'INVOICE';
      document.getElementById('vp-statement-id').value = '';
      document.getElementById('vp-invoice-id').value = inv ? inv.id : '';
      document.getElementById('vp-invoice-no').value = resolvedNo;

      this.vatPaymentContext = {
        mode: 'INVOICE',
        invoice_id: inv ? inv.id : null,
        invoice_no: resolvedNo,
        remaining_amount: rem,
        payment_status: payStatus
      };

      const statusBadge = payStatus === 'PAID'
        ? '<span class="badge badge-paid">✅ Đã thu tiền</span>'
        : (payStatus === 'PARTIAL'
          ? '<span class="badge badge-partial">⏳ Thu 1 phần</span>'
          : '<span class="badge badge-unpaid">❌ Chưa thu tiền</span>');

      const custId = inv?.customer_id || orders[0]?.customer_id || st?.customer_id || '';
      const bankLine = this.renderBankSummaryLine(this.resolveCustomerBank(custId, data.resolved_bank_account));
      document.getElementById('vp-summary-box').innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <span><strong>Số hóa đơn VAT:</strong> <span style="color:#4ade80; font-weight:700;">${e(resolvedNo)}</span>${data.is_legacy ? ' <span style="font-size:11px; color:var(--text-muted);">(HĐ đơn lẻ cũ)</span>' : ''}${invDate ? ` • Ngày xuất: ${e(invDate)}` : ''}</span>
          ${statusBadge}
        </div>
        <div><strong>Khách hàng:</strong> ${e(custName)}</div>
        ${st ? `<div><strong>Bảng kê:</strong> <span style="color:var(--primary-light);">${e(st.code)}</span>${st.title ? ` — ${e(st.title)}` : ''}</div>` : ''}
        <div><strong>Đơn hàng (${orders.length}):</strong> ${e(orderCodes || '—')}</div>
        <div><strong>Tổng tiền:</strong> ${this.money(total)} đ • <strong>Đã thu:</strong> <span style="color:var(--accent-green);">${this.money(paid)} đ</span> • <strong>Còn phải thu:</strong> <strong style="color:var(--accent-rose); font-size:14px;">${this.money(rem)} đ</strong></div>
        ${bankLine}
      `;

      const amtEl = document.getElementById('vp-amount');
      if (amtEl) amtEl.value = rem > 0 ? rem : '';

      if (payStatus === 'PAID' || rem <= 0) {
        if (fb) fb.innerHTML = '<span style="color:var(--accent-green);">✅ Hóa đơn VAT này đã được thu đủ tiền.</span>';
        if (btn) btn.disabled = true;
      } else {
        if (fb) fb.innerHTML = `<span style="color:var(--accent-green);">✅ Tìm thấy HĐ VAT ${e(resolvedNo)} — còn ${this.money(rem)} đ.</span>`;
        if (btn) btn.disabled = false;
      }
    } catch (err) {
      this.vatPaymentContext = null;
      document.getElementById('vp-invoice-id').value = '';
      document.getElementById('vp-invoice-no').value = '';
      const amtEl = document.getElementById('vp-amount');
      if (amtEl) amtEl.value = '';
      if (fb) fb.innerHTML = `<span style="color:var(--accent-rose);">❌ ${this.esc(err.message)}</span>`;
      document.getElementById('vp-summary-box').innerHTML = `<span style="color:var(--accent-rose);">${this.esc(err.message)}</span>`;
      if (btn) btn.disabled = false;
    }
  },

  async submitVatPayment() {
    if (this._submittingVatPay) return;
    const mode = document.getElementById('vp-mode')?.value || 'INVOICE';
    const amountRaw = document.getElementById('vp-amount')?.value;
    const amount = Number(amountRaw);
    const transaction_date = document.getElementById('vp-date')?.value || '';
    const payment_method = document.getElementById('vp-method')?.value || 'BANK_TRANSFER';
    const ref_code = document.getElementById('vp-ref')?.value?.trim() || '';
    const notes = document.getElementById('vp-notes')?.value?.trim() || '';

    if (!Number.isFinite(amount) || amount <= 0) {
      return alert('Vui lòng nhập số tiền thu hợp lệ!');
    }

    let url = '';
    let payload = { amount, payment_method, ref_code, transaction_date, notes };

    if (mode === 'STATEMENT') {
      const statementId = document.getElementById('vp-statement-id')?.value;
      if (!statementId) return alert('Thiếu thông tin bảng kê!');
      url = `/api/reports/vat/collect-statement/${encodeURIComponent(statementId)}`;
    } else {
      const lookupBox = document.getElementById('vp-lookup-box');
      const lookupVisible = !!(lookupBox && lookupBox.style.display !== 'none');
      const typedNo = (document.getElementById('vp-invoice-no-input')?.value || '').trim();
      const resolvedNo = (document.getElementById('vp-invoice-no')?.value || '').trim();
      let invoice_id = document.getElementById('vp-invoice-id')?.value?.trim() || null;
      let invoice_no = (resolvedNo || typedNo) || null;
      if (lookupVisible && typedNo !== resolvedNo) {
        invoice_id = null;
        invoice_no = typedNo || null;
        const invIdEl = document.getElementById('vp-invoice-id');
        if (invIdEl) invIdEl.value = '';
        const invNoEl = document.getElementById('vp-invoice-no');
        if (invNoEl) invNoEl.value = '';
      }
      if (!invoice_id && !invoice_no) {
        return alert('Vui lòng chọn hoặc tra cứu số hóa đơn VAT cần thu tiền!');
      }
      url = '/api/reports/vat-invoices/collect-payment';
      payload = { ...payload, invoice_id, invoice_no };
    }

    this._submittingVatPay = true;
    const btn = document.getElementById('btn-confirm-vat-pay');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang ghi nhận...'; }
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi xác nhận thu tiền');

      if (window.App?.closeModals) App.closeModals();
      else document.getElementById('modal-vat-payment')?.classList.remove('active');

      const targetLabel = mode === 'STATEMENT'
        ? `bảng kê ${data.statement_code || ''}`
        : `HĐ VAT ${data.invoice_no || ''}`;
      alert(`✅ Đã xác nhận thu ${this.money(data.collected_amount)} đ theo ${targetLabel} (${data.paid_orders_count || 0} đơn)!`);

      await this.loadVat();
      await this.loadStatements();
      if (window.App?.loadFinance) App.loadFinance();
      if (window.App?.loadOrders) App.loadOrders();
      if (window.App?.loadDashboard) App.loadDashboard();
    } catch (err) {
      alert('❌ ' + err.message);
    } finally {
      this._submittingVatPay = false;
      if (btn) { btn.disabled = false; btn.textContent = '✅ Xác Nhận Thu Tiền'; }
    }
  },

  // ---------- TẠO & QUẢN LÝ BẢNG KÊ ĐÃ TẠO (STATEMENTS) ----------
  statements: [],
  stCandidateOrders: [],
  stSelectedOrderIds: new Set(),

  async syncStatementsFromVat() {
    try {
      const res = await fetch('/api/reports/statements/sync-from-vat', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi đồng bộ từ HĐ VAT');
      if (data.created_count > 0) {
        alert(`✅ Đã đồng bộ thêm ${data.created_count} bảng kê từ Hóa đơn VAT (${(data.created_codes || []).join(', ')})!`);
      } else {
        alert('ℹ️ Tất cả Hóa đơn VAT theo bảng kê đã được đồng bộ đầy đủ rồi.');
      }
      await this.loadStatements();
    } catch (err) {
      alert('❌ ' + err.message);
    }
  },

  async loadStatements() {
    const tbody = document.getElementById('statements-tbody');
    if (!tbody) return;
    try {
      const cust = document.getElementById('st-filter-customer')?.value || '';
      const status = document.getElementById('st-filter-status')?.value || 'ALL';
      const q = (document.getElementById('st-filter-q')?.value || '').trim();
      const p = new URLSearchParams();
      if (cust) p.set('customer_id', cust);
      if (status && status !== 'ALL') p.set('status', status);
      if (q) p.set('q', q);

      const res = await fetch(`/api/reports/statements?${p.toString()}`);
      if (!res.ok) return;
      const rows = await res.json();
      this.statements = rows;
      const e = this.esc;

      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; color:var(--text-dim); padding:20px;">Chưa có bảng kê nào. Bấm <strong>+ Tạo Bảng Kê Mới</strong> để lập bảng kê đầu tiên.</td></tr>';
        return;
      }

      this.statementsCache = rows;
      tbody.innerHTML = rows.map(s => {
        const period = (s.date_from || s.date_to)
          ? `${s.date_from || '...'} → ${s.date_to || '...'}`
          : 'Tất cả thời gian';
        const createdDate = s.created_at
          ? new Date(String(s.created_at).replace(' ', 'T') + 'Z').toLocaleDateString('vi-VN')
          : '';
        const liveRem = s.live_remaining_amount !== undefined && s.live_remaining_amount !== null
          ? Number(s.live_remaining_amount)
          : Number(s.remaining_amount || 0);
        const totalOrd = Number(s.orders_count || 0);
        const invOrd = Number(s.invoiced_orders_count || 0);
        const isFullyInvoiced = totalOrd > 0 && invOrd >= totalOrd;
        const vatBadge = isFullyInvoiced
          ? `<div style="font-size:10.5px; color:#4ade80; font-weight:600; margin-top:2px;">🧾 Đã xuất HĐ${s.vat_invoice_nos ? `: ${e(s.vat_invoice_nos)}` : ''}</div>`
          : `<div style="font-size:10.5px; color:#fbbf24; margin-top:2px;">⏳ HĐ VAT: ${invOrd}/${totalOrd} đơn</div>`;
        const canCollect = s.status === 'CONFIRMED' && liveRem > 0;
        const collectBtn = canCollect
          ? `<button class="btn btn-primary btn-sm" style="background:${isFullyInvoiced ? '#16a34a' : '#d97706'}; border-color:transparent; font-weight:700;" onclick="Reports.openStatementPaymentModal('${s.id}')" title="${isFullyInvoiced ? 'Xác nhận đã thu tiền & gạch nợ toàn bộ đơn trong bảng kê' : 'Bảng kê chưa xuất đủ HĐ VAT — bấm để kiểm tra & thu tiền'}">💰 Thu Tiền</button>`
          : '';
        return `
          <tr>
            <td class="cell-nowrap">
              <strong style="color:var(--primary-light);">${e(s.code)}</strong>
              <div style="font-size:10.5px; color:var(--text-dim);">${Number(s.item_detail) === 1 ? '📦 Chi tiết món' : '📄 Tóm tắt đơn'}</div>
              ${vatBadge}
            </td>
            <td style="max-width:220px;" class="cell-wrap">
              <div style="font-weight:600; font-size:13px;">${e(s.title)}</div>
              <div style="font-size:11px; color:var(--text-dim);">Kỳ: ${e(period)}</div>
            </td>
            <td style="max-width:190px;" class="cell-wrap">
              <strong>${e(s.customer_name)}</strong>
              ${s.customer_code ? `<div style="font-size:11px; color:var(--text-dim);">${e(s.customer_code)}</div>` : ''}
            </td>
            <td style="text-align:center; font-weight:700;">${totalOrd} đơn</td>
            <td style="text-align:right; font-weight:600;">${this.money(s.total_amount)} đ</td>
            <td style="text-align:right; font-weight:700; color:${liveRem > 0 ? 'var(--accent-rose)' : 'var(--accent-green)'};">
              ${this.money(liveRem)} đ
            </td>
            <td class="cell-nowrap">
              <select class="form-control form-control-sm" style="font-size:12px; padding:4px 6px; min-width:138px;"
                onchange="Reports.updateStatementStatus('${s.id}', this.value)">
                <option value="DRAFT" ${s.status === 'DRAFT' ? 'selected' : ''}>📝 Nháp</option>
                <option value="SENT" ${s.status === 'SENT' ? 'selected' : ''}>📤 Đã gửi khách</option>
                <option value="CONFIRMED" ${s.status === 'CONFIRMED' ? 'selected' : ''}>✅ Đã xác nhận</option>
                <option value="PAID" ${s.status === 'PAID' ? 'selected' : ''}>💰 Đã thanh toán</option>
                <option value="CANCELLED" ${s.status === 'CANCELLED' ? 'selected' : ''}>❌ Đã hủy</option>
              </select>
            </td>
            <td class="cell-nowrap" style="font-size:12px;">
              <div>${createdDate}</div>
              ${s.created_by ? `<div style="font-size:11px; color:var(--text-dim);">${e(s.created_by)}</div>` : ''}
            </td>
            <td class="cell-nowrap">
              <div style="display:flex; gap:5px; flex-wrap:wrap;">
                ${collectBtn}
                <button class="btn btn-secondary btn-sm" onclick="window.open('/api/reports/statements/${s.id}/export?format=html','_blank')" title="In / Xuất PDF bảng kê">🖨️ In</button>
                <button class="btn btn-secondary btn-sm" style="color:var(--primary-light);" onclick="window.open('/api/reports/statements/${s.id}/delivery-note','_blank')" title="In Phiếu Giao Hàng gộp theo bảng kê">📦 Phiếu Giao</button>
                <button class="btn btn-secondary btn-sm" onclick="window.location.href='/api/reports/statements/${s.id}/export?format=xlsx'" title="Tải file Excel bảng kê">📊 Excel</button>
                <button class="btn btn-secondary btn-sm" onclick="Reports.openStatementModal('${s.id}')" title="Chỉnh sửa bảng kê">✏️ Sửa</button>
                <button class="btn btn-secondary btn-sm" style="color:var(--accent-rose);" onclick="Reports.deleteStatement('${s.id}', '${e(s.code)}')" title="Xóa bảng kê">🗑️</button>
              </div>
            </td>
          </tr>`;
      }).join('');
    } catch (err) {
      console.error('Lỗi tải bảng kê:', err);
    }
  },

  async updateStatementStatus(id, status) {
    try {
      const res = await fetch(`/api/reports/statements/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      });
      if (!res.ok) {
        const d = await res.json();
        alert(d.error || 'Lỗi cập nhật trạng thái bảng kê');
        this.loadStatements();
      } else {
        await this.loadStatements();
        this.loadVat();
      }
    } catch (err) {
      alert('Lỗi cập nhật: ' + err.message);
    }
  },

  openStatementPaymentModal(id) {
    const s = (this.statementsCache || []).find(x => x.id === id);
    if (!s) return alert('Không tìm thấy thông tin bảng kê!');
    const e = this.esc;
    const liveRem = s.live_remaining_amount !== undefined && s.live_remaining_amount !== null
      ? Number(s.live_remaining_amount)
      : Number(s.remaining_amount || 0);
    const totalOrd = Number(s.orders_count || 0);
    const invOrd = Number(s.invoiced_orders_count || 0);
    const isFullyInvoiced = totalOrd > 0 && invOrd >= totalOrd;

    document.getElementById('stp-statement-id').value = s.id;
    document.getElementById('stp-amount').value = Math.round(liveRem);
    document.getElementById('stp-date').value = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    document.getElementById('stp-method').value = 'BANK_TRANSFER';
    document.getElementById('stp-ref').value = '';
    document.getElementById('stp-notes').value = '';
    document.getElementById('stp-allow-without-vat').checked = false;

    const bankLine = this.renderBankSummaryLine(this.resolveCustomerBank(s.customer_id, s.resolved_bank_account));
    document.getElementById('stp-summary-box').innerHTML = `
      <div><strong>Bảng kê:</strong> <span style="color:var(--primary-light);">${e(s.code)}</span> — ${e(s.title)}</div>
      <div><strong>Khách hàng:</strong> ${e(s.customer_name)} • <strong>${totalOrd} đơn hàng</strong></div>
      <div><strong>Hóa đơn VAT:</strong> ${isFullyInvoiced
        ? `<span style="color:#4ade80; font-weight:700;">✅ Đã xuất đủ (${invOrd}/${totalOrd} đơn${s.vat_invoice_nos ? ` • Số HĐ: ${e(s.vat_invoice_nos)}` : ''})</span>`
        : `<span style="color:#fbbf24; font-weight:700;">⚠️ Mới xuất ${invOrd}/${totalOrd} đơn</span>`}</div>
      <div><strong>Tổng công nợ còn phải thu:</strong> <strong style="color:var(--accent-rose); font-size:14px;">${this.money(liveRem)} đ</strong></div>
      ${bankLine}
    `;

    const warnBox = document.getElementById('stp-vat-warning');
    const warnTxt = document.getElementById('stp-vat-warning-text');
    if (warnBox && warnTxt) {
      if (!isFullyInvoiced) {
        warnBox.style.display = 'block';
        warnTxt.textContent = `⚠️ Bảng kê còn ${totalOrd - invOrd}/${totalOrd} đơn chưa xuất HĐ VAT. Quy chuẩn là chỉ xác nhận thu tiền sau khi đã duyệt & xuất đủ HĐ VAT.`;
      } else {
        warnBox.style.display = 'none';
      }
    }

    document.getElementById('modal-statement-payment').classList.add('active');
  },

  async submitStatementPayment() {
    const id = document.getElementById('stp-statement-id')?.value;
    const amount = Number(document.getElementById('stp-amount')?.value) || 0;
    const transaction_date = document.getElementById('stp-date')?.value || '';
    const payment_method = document.getElementById('stp-method')?.value || 'BANK_TRANSFER';
    const ref_code = document.getElementById('stp-ref')?.value?.trim() || '';
    const notes = document.getElementById('stp-notes')?.value?.trim() || '';
    const allow_without_vat = !!document.getElementById('stp-allow-without-vat')?.checked;

    if (!id || amount <= 0) return alert('Vui lòng nhập số tiền thu hợp lệ!');
    const btn = document.getElementById('btn-confirm-statement-pay');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang ghi nhận & gạch nợ...'; }
    try {
      const res = await fetch(`/api/reports/statements/${encodeURIComponent(id)}/collect-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount, payment_method, ref_code, transaction_date, notes, allow_without_vat })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi xác nhận thu tiền');

      App.closeModals();
      alert(`✅ Đã xác nhận thu ${this.money(data.collected_amount)} đ theo bảng kê ${data.statement_code} — gạch nợ thành công ${data.paid_orders_count} đơn!`);
      await this.loadStatements();
      this.loadVat();
      if (window.App?.loadDashboard) App.loadDashboard();
      if (window.App?.loadFinance) App.loadFinance();
      if (window.App?.loadOrders) App.loadOrders();
    } catch (err) {
      alert('❌ ' + err.message);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '✅ Xác Nhận Đã Thu Tiền & Gạch Nợ'; }
    }
  },

  async deleteStatement(id, code) {
    if (!confirm(`Xóa bảng kê ${code}? Các đơn hàng bên trong vẫn giữ nguyên trong hệ thống.`)) return;
    const res = await fetch(`/api/reports/statements/${id}`, { method: 'DELETE' });
    if (res.ok) {
      this.loadStatements();
      this.loadVat();
    }
    else {
      const d = await res.json();
      alert(d.error || 'Lỗi xóa bảng kê');
    }
  },

  async openStatementModal(statementId = null) {
    const isEdit = !!statementId;
    document.getElementById('modal-st-title').textContent = isEdit ? '✏️ Chỉnh Sửa Bảng Kê' : '📋 Tạo Bảng Kê Mới';
    document.getElementById('st-id').value = statementId || '';
    this.stSelectedOrderIds = new Set();
    this.stCandidateOrders = [];

    const custSel = document.getElementById('st-cust');
    if (isEdit) {
      const res = await fetch(`/api/reports/statements/${statementId}`);
      if (!res.ok) { alert('Không tải được thông tin bảng kê'); return; }
      const st = await res.json();
      custSel.value = st.customer_id;
      custSel.disabled = true;
      document.getElementById('st-code').value = st.code || '';
      document.getElementById('st-title').value = st.title || 'BẢNG KÊ CHI TIẾT ĐƠN HÀNG & CÔNG NỢ';
      document.getElementById('st-item-detail').value = Number(st.item_detail) === 1 ? '1' : '0';
      document.getElementById('st-status').value = st.status || 'DRAFT';
      document.getElementById('st-from').value = st.date_from || '';
      document.getElementById('st-to').value = st.date_to || '';
      document.getElementById('st-notes').value = st.notes || '';
      const stPaid = document.getElementById('st-include-paid');
      if (stPaid) stPaid.checked = false;
      (st.order_ids || []).forEach(id => this.stSelectedOrderIds.add(id));
      document.getElementById('modal-statement').classList.add('active');
      await this.loadStatementCandidates(true);
    } else {
      custSel.disabled = false;
      custSel.value = document.getElementById('st-filter-customer')?.value || document.getElementById('rp-customer')?.value || '';
      document.getElementById('st-code').value = '';
      document.getElementById('st-title').value = 'BẢNG KÊ CHI TIẾT ĐƠN HÀNG & CÔNG NỢ';
      document.getElementById('st-item-detail').value = '0';
      document.getElementById('st-status').value = 'DRAFT';
      document.getElementById('st-from').value = '';
      document.getElementById('st-to').value = '';
      document.getElementById('st-notes').value = '';
      const stPaid = document.getElementById('st-include-paid');
      if (stPaid) stPaid.checked = false;
      document.getElementById('modal-statement').classList.add('active');
      if (custSel.value) await this.loadStatementCandidates(false);
      else {
        document.getElementById('st-orders-tbody').innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--text-dim); padding:16px;">Chọn khách hàng để tải danh sách đơn hàng...</td></tr>';
        this.recalcStatementSelection();
      }
    }
  },

  async loadStatementCandidates(preserveSelection = false) {
    const customerId = document.getElementById('st-cust')?.value;
    const tbody = document.getElementById('st-orders-tbody');
    if (!customerId) {
      this.stCandidateOrders = [];
      if (tbody) tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--text-dim); padding:16px;">Chọn khách hàng để tải danh sách đơn hàng...</td></tr>';
      this.recalcStatementSelection();
      return;
    }
    if (tbody) tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--text-dim); padding:16px;">⏳ Đang tải danh sách đơn hàng...</td></tr>';
    const p = new URLSearchParams({ customer_id: customerId });
    const f = document.getElementById('st-from')?.value;
    const t = document.getElementById('st-to')?.value;
    if (f) p.set('from', f);
    if (t) p.set('to', t);
    if (document.getElementById('st-include-paid')?.checked) p.set('include_paid', '1');
    const stId = document.getElementById('st-id')?.value;
    if (stId) p.set('statement_id', stId);

    const res = await fetch(`/api/reports/statements/candidate-orders?${p.toString()}`);
    if (!res.ok) {
      if (tbody) tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--accent-rose); padding:16px;">Lỗi tải danh sách đơn hàng</td></tr>';
      return;
    }
    const orders = await res.json();
    this.stCandidateOrders = orders;
    if (!preserveSelection) {
      this.stSelectedOrderIds = new Set(orders.filter(o => !o.existing_statement_code).map(o => o.id));
    }

    const e = this.esc;
    if (!orders.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--text-dim); padding:16px;">Không có đơn hàng nào phù hợp bộ lọc.</td></tr>';
      this.recalcStatementSelection();
      return;
    }

    tbody.innerHTML = orders.map(o => {
      const checked = this.stSelectedOrderIds.has(o.id);
      const dt = o.created_at ? new Date(String(o.created_at).replace(' ', 'T') + 'Z').toLocaleDateString('vi-VN') : '';
      return `
        <tr>
          <td style="text-align:center;">
            <input type="checkbox" class="st-ord-chk" value="${o.id}" ${checked ? 'checked' : ''}
              onchange="Reports.onToggleStatementOrder('${o.id}', this.checked)">
          </td>
          <td class="cell-nowrap">
            <strong>${e(o.code)}</strong>
            ${o.existing_statement_code ? `<div style="font-size:10px; color:var(--accent-amber);">⚠ Đã có trong ${e(o.existing_statement_code)}</div>` : ''}
          </td>
          <td class="cell-nowrap" style="font-size:12px;">${dt}</td>
          <td style="font-size:12px;">${e(o.contact_name || '—')}</td>
          <td style="font-size:12px; max-width:260px;" class="cell-wrap">${e(o.summary || '')}</td>
          <td style="text-align:right; font-weight:600;">${this.money(o.total_selling)}</td>
          <td style="text-align:right; font-weight:700; color:${o.remaining_amount > 0 ? 'var(--accent-rose)' : 'var(--accent-green)'};">${this.money(o.remaining_amount)}</td>
        </tr>`;
    }).join('');
    this.recalcStatementSelection();
  },

  onToggleStatementOrder(orderId, checked) {
    if (checked) this.stSelectedOrderIds.add(orderId);
    else this.stSelectedOrderIds.delete(orderId);
    this.recalcStatementSelection();
  },

  toggleAllStatementOrders(checked) {
    document.querySelectorAll('.st-ord-chk').forEach(cb => {
      cb.checked = checked;
      if (checked) this.stSelectedOrderIds.add(cb.value);
      else this.stSelectedOrderIds.delete(cb.value);
    });
    this.recalcStatementSelection();
  },

  recalcStatementSelection() {
    const selected = this.stCandidateOrders.filter(o => this.stSelectedOrderIds.has(o.id));
    const total = selected.reduce((a, o) => a + (o.total_selling || 0), 0);
    const deposit = selected.reduce((a, o) => a + (o.deposit_amount || 0), 0);
    const remaining = selected.reduce((a, o) => a + (o.remaining_amount || 0), 0);
    const checkAll = document.getElementById('st-check-all');
    if (checkAll) checkAll.checked = this.stCandidateOrders.length > 0 && selected.length === this.stCandidateOrders.length;
    const sumEl = document.getElementById('st-selection-summary');
    if (sumEl) {
      sumEl.innerHTML = `
        <span>Đã chọn: <strong style="color:var(--primary-light);">${selected.length} đơn</strong></span>
        <span>Tổng tiền: <strong>${this.money(total)} đ</strong></span>
        <span>Đã TT: <strong style="color:var(--accent-green);">${this.money(deposit)} đ</strong></span>
        <span>Còn lại: <strong style="color:var(--accent-rose);">${this.money(remaining)} đ</strong></span>
      `;
    }
  },

  async saveStatement(openPrintAfter = false) {
    const stId = document.getElementById('st-id').value;
    const customerId = document.getElementById('st-cust').value;
    const orderIds = [...this.stSelectedOrderIds];
    if (!customerId) { alert('Vui lòng chọn khách hàng!'); return; }
    if (!orderIds.length) { alert('Vui lòng tích chọn ít nhất 1 đơn hàng để đưa vào bảng kê!'); return; }

    const payload = {
      customer_id: customerId,
      code: document.getElementById('st-code').value.trim(),
      title: document.getElementById('st-title').value.trim() || 'BẢNG KÊ CHI TIẾT ĐƠN HÀNG & CÔNG NỢ',
      item_detail: document.getElementById('st-item-detail').value === '1',
      status: document.getElementById('st-status').value,
      date_from: document.getElementById('st-from').value || null,
      date_to: document.getElementById('st-to').value || null,
      notes: document.getElementById('st-notes').value.trim(),
      order_ids: orderIds
    };

    const url = stId ? `/api/reports/statements/${stId}` : '/api/reports/statements';
    const method = stId ? 'PUT' : 'POST';
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const d = await res.json();
    if (!res.ok) {
      alert('❌ ' + (d.error || 'Lỗi lưu bảng kê'));
      return;
    }
    const savedId = stId || d.id;
    if (window.App && App.closeModals) App.closeModals();
    else document.getElementById('modal-statement')?.classList.remove('active');
    await this.loadStatements();
    this.loadVat();
    if (openPrintAfter && savedId) {
      window.open(`/api/reports/statements/${savedId}/export?format=html`, '_blank');
    }
  },
};
