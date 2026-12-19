// public/js/ai_brain.js - Giao diện Trung Tâm Trí Tuệ Hợp Nhất (BI Copilot + CFO Forecast + Vision Parser + Vòng khép kín)
window.AIBrain = {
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

  async loadCfoForecast() {
    const el = document.getElementById('brain-cfo-box');
    if (!el) return;
    if (!['ADMIN', 'ACCOUNTANT'].includes(window.App?.state?.currentRole)) {
      el.style.display = 'none';
      return;
    }
    try {
      const res = await fetch('/api/ai-brain/cfo-forecast');
      const f = await res.json();
      if (!res.ok) return;
      const stCol = f.status === 'ALERT' ? '#f87171' : (f.status === 'WATCH' ? '#fbbf24' : '#4ade80');
      const stTxt = f.status === 'ALERT' ? '🔴 Cần thu gấp' : (f.status === 'WATCH' ? '🟡 Cần theo dõi' : '🟢 An toàn');
      el.style.display = '';
      el.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
          <strong style="font-size:13px;">🔮 Dự Báo Dòng Tiền CFO (14–30 ngày): <span style="color:${stCol};">${stTxt}</span></strong>
          <button class="btn btn-secondary btn-sm" style="font-size:11px; padding:3px 8px;" onclick="AIBrain.sendCfoAlert()">📲 Gửi cảnh báo Telegram</button>
        </div>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(135px, 1fr)); gap:8px; font-size:12px;">
          <div style="padding:7px 9px; border-radius:7px; background:var(--bg-surface);">Tồn quỹ<br><strong style="color:#38bdf8;">${this.money(f.cash_balance)}</strong></div>
          <div style="padding:7px 9px; border-radius:7px; background:var(--bg-surface);">Phải thu (AR)<br><strong style="color:#4ade80;">${this.money(f.ar_total)}</strong></div>
          <div style="padding:7px 9px; border-radius:7px; background:var(--bg-surface);">Phải trả Xưởng+HH<br><strong style="color:#fbbf24;">${this.money(f.ap_estimated + f.unpaid_commission)}</strong></div>
          <div style="padding:7px 9px; border-radius:7px; background:var(--bg-surface);">Dự báo 14 ngày<br><strong style="color:${stCol};">${this.money(f.projected_14d_net)}</strong></div>
          <div style="padding:7px 9px; border-radius:7px; background:var(--bg-surface);">Dự báo 30 ngày<br><strong style="color:${f.projected_30d_net < 0 ? '#f87171' : '#4ade80'};">${this.money(f.projected_30d_net)}</strong></div>
        </div>`;
    } catch (_) {}
  },

  async sendCfoAlert() {
    const res = await fetch('/api/ai-brain/cfo-alert', { method: 'POST' });
    const d = await res.json();
    if (res.ok && d.ok) this.toast('✅ Đã gửi cảnh báo dòng tiền CFO về Telegram!', 'success');
    else this.toast('⚠️ Kiểm tra cấu hình Telegram Bot Token / Chat ID.', 'warning');
  },

  async askCopilot(presetQuestion) {
    const inp = document.getElementById('brain-copilot-input');
    const out = document.getElementById('brain-copilot-answer');
    const q = (presetQuestion || inp?.value || '').trim();
    if (!q) return this.toast('⚠️ Nhập câu hỏi cho Trợ lý Giám đốc AI!', 'warning');
    if (inp && presetQuestion) inp.value = presetQuestion;
    if (out) { out.style.display = 'block'; out.textContent = '⏳ AI đang truy vấn số liệu thật từ ERP...'; }
    try {
      const res = await fetch('/api/ai-brain/copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Lỗi BI Copilot');
      if (out) out.innerHTML = `<div style="white-space:pre-line; line-height:1.55;">${this.esc(d.answer)}</div><div style="font-size:10.5px; color:var(--text-dim); margin-top:4px;">Nguồn: ${d.source === 'AI_GEMINI' ? '✨ Gemini AI + SQLite thật' : '📊 Truy vấn SQLite trực tiếp'}</div>`;
    } catch (err) {
      if (out) out.innerHTML = `<span style="color:#f87171;">❌ ${this.esc(err.message)}</span>`;
    }
  },

  async parseVisionFile() {
    const fi = document.getElementById('brain-vision-file');
    const mode = document.getElementById('brain-vision-mode')?.value || 'CHAT_ORDER';
    const out = document.getElementById('brain-vision-result');
    const file = fi?.files?.[0];
    if (!file) return this.toast('⚠️ Chọn ảnh chụp chat/bill hoặc PDF báo giá xưởng!', 'warning');
    if (out) { out.style.display = 'block'; out.textContent = '⏳ AI Vision đang đọc nội dung ảnh/PDF...'; }
    try {
      const b64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Không đọc được file'));
        reader.readAsDataURL(file);
      });
      const res = await fetch('/api/ai-brain/parse-media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_base64: b64, mime_type: file.type || 'image/jpeg', mode })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Lỗi đọc ảnh/PDF');
      if (out) out.innerHTML = `<pre style="white-space:pre-wrap; font-size:11.5px; margin:0; max-height:180px; overflow:auto;">${this.esc(JSON.stringify(d.parsed, null, 2))}</pre>`;
      this.toast('✅ AI đã bóc tách xong dữ liệu từ ảnh/PDF!', 'success');
    } catch (err) {
      if (out) out.innerHTML = `<span style="color:#f87171;">❌ ${this.esc(err.message)}</span>`;
    }
  },

  async pushSalesToSeo() {
    try {
      const res = await fetch('/api/ai-brain/sales-insights-to-seo', { method: 'POST' });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Lỗi đồng bộ');
      this.toast(`✅ Đã đẩy ${d.added_count} chủ đề từ Sales AI sang Đội SEO AI!`, 'success');
      if (window.SeoAI && window.App?.state?.activeTab === 'seo') SeoAI.loadOverview();
    } catch (err) {
      this.toast('❌ ' + err.message, 'error');
    }
  },

  async pushSeoToFanpage(articleId) {
    try {
      const res = await fetch(`/api/ai-brain/seo-to-fanpage/${encodeURIComponent(articleId)}`, { method: 'POST' });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Lỗi đẩy sang Fanpage');
      this.toast(`✅ Đã tạo bài nháp Facebook từ bài SEO "${d.title}"!`, 'success');
    } catch (err) {
      this.toast('❌ ' + err.message, 'error');
    }
  }
};
