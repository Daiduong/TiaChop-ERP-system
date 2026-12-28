// public/js/sales_ai.js - Giao diện Đội Sales AI Tự Vận Hành (GĐ 1 + GĐ 2 + GĐ 3)
window.SalesAI = {
  state: {
    activeSub: 'pipeline',
    tempFilter: 'ALL',
    overview: null,
    activeLeadId: null,
    lastScript: null
  },

  esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },
  money(n) {
    return new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ';
  },
  toast(msg, type = 'info') {
    if (window.App && typeof App.toast === 'function') App.toast(msg, type);
    else alert(msg);
  },

  switchSub(sub) {
    this.state.activeSub = sub;
    document.querySelectorAll('#sales-ai-subtabs .filter-btn').forEach(b => b.classList.toggle('active', b.dataset.saSub === sub));
    document.querySelectorAll('.sales-ai-pane').forEach(el => { el.style.display = el.id === `sales-pane-${sub}` ? '' : 'none'; });
  },

  setTempFilter(temp) {
    this.state.tempFilter = temp;
    document.querySelectorAll('#sales-temp-filters .filter-btn').forEach(b => b.classList.toggle('active', b.dataset.temp === temp));
    this.renderLeads();
  },

  async loadOverview() {
    try {
      const res = await fetch('/api/sales-ai/overview');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tải Đội Sales AI');
      this.state.overview = data;

      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      setTxt('sa-kpi-hot', data.stats.hot_count);
      setTxt('sa-kpi-pipeline', this.money(data.stats.pipeline_value));
      setTxt('sa-kpi-forecast', this.money(data.stats.weighted_forecast));
      setTxt('sa-kpi-winrate', `${data.stats.win_rate}%`);
      setTxt('sa-kpi-target', `${data.stats.target_progress_pct}%`);
      setTxt('sa-kpi-followup', data.stats.due_followups_count);

      const badge = document.getElementById('badge-sales-hot');
      if (badge) {
        badge.textContent = data.stats.hot_count;
        badge.style.display = data.stats.hot_count > 0 ? '' : 'none';
      }

      const cfg = data.config || {};
      const chk = document.getElementById('sa-cfg-brief-enabled');
      if (chk) chk.checked = !!cfg.morning_brief_enabled;
      const setV = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
      setV('sa-cfg-brief-hour', cfg.brief_hour ?? 8);
      setV('sa-cfg-max-fu', cfg.max_followups ?? 3);
      setV('sa-cfg-max-disc', cfg.max_discount_pct ?? 5);
      setV('sa-cfg-target', cfg.monthly_target ?? 150000000);

      this.renderLeads();
      this.renderFollowUps();
      this.renderPlaybooks();
      this.renderAnalytics();
    } catch (err) {
      this.toast('❌ ' + err.message, 'error');
    }
  },

  async syncLeads() {
    try {
      const res = await fetch('/api/sales-ai/sync', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi đồng bộ lead');
      this.toast(`✅ Đã đồng bộ Lead: +${data.added} mới, cập nhật ${data.updated} (${data.quotes_scanned} báo giá đang treo)!`, 'success');
      await this.loadOverview();
    } catch (err) {
      this.toast('❌ ' + err.message, 'error');
    }
  },

  renderLeads() {
    const tbody = document.getElementById('sa-leads-tbody');
    if (!tbody) return;
    const all = this.state.overview?.leads || [];
    const tf = this.state.tempFilter;
    const list = all.filter(l => {
      if (tf === 'ACTIVE') return !['WON', 'LOST'].includes(l.stage);
      if (tf === 'HOT' || tf === 'WARM' || tf === 'COLD') return l.temperature === tf && !['WON', 'LOST'].includes(l.stage);
      if (tf === 'WON' || tf === 'LOST') return l.stage === tf;
      return true;
    });
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:22px; color:var(--text-muted);">Chưa có lead phù hợp. Bấm <strong>🔄 Đồng Bộ Từ ERP &amp; CSKH</strong> để tự động quét báo giá &amp; hội thoại!</td></tr>';
      return;
    }
    const tBadge = {
      HOT: '<span class="badge" style="background:rgba(244,63,94,0.2);color:#fb7185;">🔥 HOT</span>',
      WARM: '<span class="badge badge-partial">🟡 WARM</span>',
      COLD: '<span class="badge badge-draft">❄️ COLD</span>'
    };
    const stVn = { NEW: 'Lead mới', QUOTED: 'Đã báo giá', FOLLOWING: 'Đang bám', WON: '✅ Đã chốt', LOST: '❌ Mất đơn' };
    tbody.innerHTML = list.map(l => `
      <tr>
        <td>
          <strong>${this.esc(l.customer_name)}</strong>
          ${l.customer_phone ? `<div style="font-size:11px; color:var(--text-muted);">📞 ${this.esc(l.customer_phone)}</div>` : ''}
        </td>
        <td style="max-width:260px;">
          <div style="font-size:12.5px;">${this.esc(l.title)}</div>
          <span class="badge badge-draft" style="font-size:10px; margin-top:2px;">${this.esc(l.channel)} • Nhắc ${Number(l.followup_count || 0)} lần</span>
        </td>
        <td style="text-align:right; font-weight:700; color:#38bdf8;">${l.estimated_value > 0 ? this.money(l.estimated_value) : '—'}</td>
        <td style="text-align:center;">${tBadge[l.temperature] || l.temperature}<div style="font-size:10.5px; color:var(--text-dim);">${l.score}đ</div></td>
        <td><span class="badge ${l.stage === 'WON' ? 'badge-paid' : (l.stage === 'LOST' ? 'badge-unpaid' : 'badge-confirmed')}">${stVn[l.stage] || l.stage}</span></td>
        <td class="cell-nowrap">
          <div style="display:flex; gap:5px; flex-wrap:wrap;">
            <button class="btn btn-primary btn-sm" onclick="SalesAI.openScriptBox('${this.esc(l.id)}', 'FOLLOWUP')">✨ Soạn Tin Chốt</button>
            ${!['WON', 'LOST'].includes(l.stage) ? `
              <button class="btn btn-secondary btn-sm" style="color:#4ade80;" onclick="SalesAI.setLeadStage('${this.esc(l.id)}', 'WON')" title="Đánh dấu Đã chốt">✓</button>
              <button class="btn btn-secondary btn-sm" style="color:#f87171;" onclick="SalesAI.markLost('${this.esc(l.id)}')" title="Đánh dấu Mất đơn (ghi lý do)">✕</button>
            ` : ''}
          </div>
        </td>
      </tr>`).join('');
  },

  async openScriptBox(leadId, scenario = 'FOLLOWUP') {
    this.state.activeLeadId = leadId;
    const box = document.getElementById('sa-script-card');
    if (box) box.style.display = 'block';
    const msgEl = document.getElementById('sa-script-text');
    const qrEl = document.getElementById('sa-script-qr');
    const scEl = document.getElementById('sa-script-scenario');
    if (scEl) scEl.value = scenario;
    if (msgEl) msgEl.value = '⏳ Đội Sales AI đang soạn tin nhắn chốt đơn tự nhiên...';
    if (qrEl) qrEl.innerHTML = '';
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    await this.generateScriptNow();
  },

  async generateScriptNow() {
    const leadId = this.state.activeLeadId;
    if (!leadId) return;
    const scenario = document.getElementById('sa-script-scenario')?.value || 'FOLLOWUP';
    const objection = (document.getElementById('sa-script-objection')?.value || '').trim();
    const msgEl = document.getElementById('sa-script-text');
    const qrEl = document.getElementById('sa-script-qr');
    try {
      const res = await fetch(`/api/sales-ai/leads/${encodeURIComponent(leadId)}/script`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario, objection })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi soạn kịch bản');
      this.state.lastScript = data;
      if (msgEl) msgEl.value = data.message || '';
      const qrUrl = data.vietqr?.qr_url || data.vietqr?.qrUrl || '';
      const transferContent = data.vietqr?.transfer_content || data.vietqr?.transferContent || '';
      if (qrEl && qrUrl) {
        const bankLine = (data.vietqr?.bank_name || data.vietqr?.account_no)
          ? `<br>TK: <strong>${this.esc(data.vietqr.bank_name || '')}</strong> • <code>${this.esc(data.vietqr.account_no || '')}</code>${data.vietqr.is_customer_specific ? ' <span class="badge badge-confirmed" style="font-size:10px;">Riêng KH</span>' : ''}`
          : '';
        qrEl.innerHTML = `<div style="display:flex; align-items:center; gap:10px; font-size:12px;"><img src="${this.esc(qrUrl)}" style="width:76px;height:76px;border-radius:6px;background:#fff;padding:3px;"><div><strong>VietQR cọc 50%:</strong> ${this.money(data.vietqr.amount)}${bankLine}<br>Nội dung CK: <code>${this.esc(transferContent)}</code></div></div>`;
      } else if (qrEl) qrEl.innerHTML = '';
    } catch (err) {
      if (msgEl) msgEl.value = '❌ ' + err.message;
    }
  },

  async copyAndLogFollowUp() {
    const leadId = this.state.activeLeadId;
    const msg = (document.getElementById('sa-script-text')?.value || '').trim();
    if (!leadId || !msg) return;
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(msg).catch(() => {});
    await fetch(`/api/sales-ai/leads/${encodeURIComponent(leadId)}/followup-log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message_text: msg, channel: 'ZALO', step_code: document.getElementById('sa-script-scenario')?.value || 'FOLLOWUP' })
    });
    this.toast('✅ Đã COPY tin nhắn & ghi nhận lịch sử Follow-Up!', 'success');
    await this.loadOverview();
  },

  async setLeadStage(id, stage, lost_reason = '') {
    await fetch(`/api/sales-ai/leads/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage, lost_reason })
    });
    this.toast(`✅ Đã cập nhật trạng thái lead → ${stage}`, 'success');
    await this.loadOverview();
  },

  async markLost(id) {
    const reason = prompt('Chọn lý do mất đơn (nhập số):\n1. Giá cao\n2. Chậm tiến độ\n3. Chưa có file thiết kế\n4. Chọn đối thủ\n5. Hết nhu cầu', '1');
    if (reason === null) return;
    const map = { '1': 'PRICE_HIGH', '2': 'SLOW_LEAD_TIME', '3': 'NO_FILE', '4': 'COMPETITOR', '5': 'NO_NEED' };
    await this.setLeadStage(id, 'LOST', map[reason.trim()] || 'OTHER');
  },

  renderFollowUps() {
    const el = document.getElementById('sa-followups-list');
    if (!el) return;
    const list = this.state.overview?.due_followups || [];
    if (!list.length) {
      el.innerHTML = '<div style="color:var(--text-muted); padding:16px; text-align:center;">🎉 Không có báo giá nào bị bỏ quên cần nhắc ngay!</div>';
      return;
    }
    el.innerHTML = list.map(l => `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; padding:10px 12px; border-radius:8px; background:var(--bg-surface); border:1px solid var(--border-subtle); margin-bottom:8px;">
        <div>
          <span class="badge badge-partial" style="font-size:10.5px;">Mốc ${this.esc(l.recommended_step)}</span>
          <strong style="margin-left:6px;">${this.esc(l.customer_name)}</strong>
          <span style="font-size:11.5px; color:var(--text-muted);"> • Đã nhắc ${l.followup_count} lần • ${l.hours_elapsed}h</span>
          <div style="font-size:12px; color:#38bdf8; margin-top:2px;">${this.esc(l.title)} ${l.estimated_value > 0 ? `(${this.money(l.estimated_value)})` : ''}</div>
        </div>
        <button class="btn btn-primary btn-sm" onclick="SalesAI.switchSub('pipeline'); SalesAI.openScriptBox('${this.esc(l.id)}', 'FOLLOWUP');">✨ Nhắc Ngay</button>
      </div>`).join('');
  },

  renderPlaybooks() {
    const el = document.getElementById('sa-playbooks-list');
    if (!el) return;
    const list = this.state.overview?.playbooks || [];
    el.innerHTML = list.map(p => `
      <div style="padding:10px 12px; border-radius:8px; background:var(--bg-surface); border:1px solid var(--border-subtle); margin-bottom:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <div><span class="badge badge-confirmed" style="font-size:10.5px;">${this.esc(p.category)}</span> <strong style="margin-left:6px;">${this.esc(p.title)}</strong></div>
          <div style="display:flex; gap:6px; align-items:center;">
            <span style="font-size:11px; color:#4ade80;">🏆 ${p.win_count} chốt / ${p.use_count} dùng</span>
            <button class="btn btn-secondary btn-sm" style="padding:2px 7px;" onclick="navigator.clipboard?.writeText(${JSON.stringify(p.script_text)}).then(()=>SalesAI.toast('Đã copy kịch bản!','success'))">📋</button>
            <button class="btn btn-secondary btn-sm" style="padding:2px 7px; color:var(--accent-rose);" onclick="SalesAI.deletePlaybook('${this.esc(p.id)}')">🗑️</button>
          </div>
        </div>
        <div style="font-size:12.5px; color:var(--text-muted); margin-top:5px;">${this.esc(p.script_text)}</div>
      </div>`).join('');
  },

  async addPlaybook() {
    const title = (document.getElementById('sa-pb-title')?.value || '').trim();
    const script_text = (document.getElementById('sa-pb-text')?.value || '').trim();
    const category = document.getElementById('sa-pb-cat')?.value || 'OBJECTION';
    if (!title || !script_text) return this.toast('⚠️ Nhập tiêu đề và nội dung kịch bản!', 'warning');
    const res = await fetch('/api/sales-ai/playbooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category, title, script_text })
    });
    if (!res.ok) return this.toast('❌ Lỗi thêm playbook', 'error');
    document.getElementById('sa-pb-title').value = '';
    document.getElementById('sa-pb-text').value = '';
    this.toast('✅ Đã thêm kịch bản vào Playbook tự học!', 'success');
    await this.loadOverview();
  },

  async deletePlaybook(id) {
    await fetch(`/api/sales-ai/playbooks/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await this.loadOverview();
  },

  renderAnalytics() {
    const el = document.getElementById('sa-analytics-box');
    if (!el) return;
    const ch = this.state.overview?.channel_stats || [];
    const lr = this.state.overview?.lost_reasons || {};
    const lrLabels = { PRICE_HIGH: 'Giá cao', SLOW_LEAD_TIME: 'Chậm tiến độ', NO_FILE: 'Chưa có file', COMPETITOR: 'Chọn đối thủ', NO_NEED: 'Hết nhu cầu', OTHER: 'Khác' };
    el.innerHTML = `
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:12px;">
        <div style="padding:12px; border-radius:10px; background:var(--bg-surface); border:1px solid var(--border-subtle);">
          <h4 style="font-size:13px; margin-bottom:8px;">📡 Hiệu Suất Theo Kênh</h4>
          ${ch.length ? ch.map(c => `<div style="display:flex; justify-content:space-between; font-size:12.5px; padding:4px 0; border-bottom:1px dashed var(--border-subtle);"><span><strong>${this.esc(c.channel)}</strong> (${c.total} lead)</span><span style="color:#4ade80;">${c.won} chốt • ${this.money(c.won_value)}</span></div>`).join('') : '<div style="font-size:12px; color:var(--text-muted);">Chưa có dữ liệu.</div>'}
        </div>
        <div style="padding:12px; border-radius:10px; background:var(--bg-surface); border:1px solid var(--border-subtle);">
          <h4 style="font-size:13px; margin-bottom:8px;">📉 Lý Do Mất Đơn</h4>
          ${Object.keys(lr).length ? Object.entries(lr).map(([k, v]) => `<div style="display:flex; justify-content:space-between; font-size:12.5px; padding:4px 0;"><span>${lrLabels[k] || k}</span><strong>${v}</strong></div>`).join('') : '<div style="font-size:12px; color:var(--text-muted);">Chưa có đơn bị đánh dấu mất.</div>'}
        </div>
      </div>`;
  },

  async saveConfig() {
    const res = await fetch('/api/sales-ai/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        morning_brief_enabled: !!document.getElementById('sa-cfg-brief-enabled')?.checked,
        brief_hour: Number(document.getElementById('sa-cfg-brief-hour')?.value || 8),
        max_followups: Number(document.getElementById('sa-cfg-max-fu')?.value || 3),
        max_discount_pct: Number(document.getElementById('sa-cfg-max-disc')?.value || 5),
        monthly_target: Number(document.getElementById('sa-cfg-target')?.value || 150000000)
      })
    });
    if (res.ok) this.toast('✅ Đã lưu cấu hình Đội Sales AI!', 'success');
    await this.loadOverview();
  },

  async sendBriefNow() {
    const res = await fetch('/api/sales-ai/telegram-brief', { method: 'POST' });
    const data = await res.json();
    if (res.ok && data.ok) this.toast('✅ Đã gửi báo cáo sáng Top Lead HOT về Telegram!', 'success');
    else this.toast('⚠️ Chưa gửi được Telegram (kiểm tra cấu hình Bot Token / Chat ID).', 'warning');
  }
};
