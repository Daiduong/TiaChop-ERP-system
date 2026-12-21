// public/js/seo_ai.js - Giao diện Đội SEO AI Tự Vận Hành (GĐ1 + GĐ2 + GĐ3)
window.SeoAI = {
  state: {
    activeSub: 'articles',
    overview: null,
    editingArticleId: null
  },

  esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },

  toast(msg, type = 'info') {
    if (window.App && typeof App.toast === 'function') App.toast(msg, type);
    else alert(msg);
  },

  switchSub(sub) {
    this.state.activeSub = sub;
    document.querySelectorAll('#seo-subtabs .filter-btn').forEach(b => b.classList.toggle('active', b.dataset.seoSub === sub));
    document.querySelectorAll('.seo-sub-pane').forEach(el => { el.style.display = el.id === `seo-pane-${sub}` ? '' : 'none'; });
  },

  async loadOverview() {
    try {
      const res = await fetch('/api/seo-ai/overview');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tải dữ liệu Đội SEO AI');
      this.state.overview = data;

      // KPIs
      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      setTxt('seo-kpi-articles', data.stats.total_articles);
      setTxt('seo-kpi-pending', data.stats.pending_approval);
      setTxt('seo-kpi-published', data.stats.published);
      setTxt('seo-kpi-score', data.stats.avg_score ? `${data.stats.avg_score}/100` : '—');
      setTxt('seo-kpi-audit', data.stats.latest_audit_score !== null ? `${data.stats.latest_audit_score}/100` : '—');

      const badge = document.getElementById('badge-seo-pending');
      if (badge) {
        badge.textContent = data.stats.pending_approval;
        badge.style.display = data.stats.pending_approval > 0 ? '' : 'none';
      }

      // Status pill
      const statusEl = document.getElementById('seo-conn-status');
      if (statusEl) {
        const wpOk = data.config.wp_connected;
        const aiOk = data.config.has_gemini_key;
        const cnt = data.config.wp_cached_posts_count || 0;
        statusEl.innerHTML = `${wpOk ? '🟢 WordPress Đã Kết Nối' : '🟡 Chưa cấu hình WP'} • ${aiOk ? '🟢 Gemini AI Sẵn Sàng' : '🟡 Dùng mẫu chuẩn SEO'} • <a href="javascript:void(0)" onclick="SeoAI.toggleWpCacheBox()" style="color:#38bdf8; text-decoration:underline; font-weight:600;">🔗 ${cnt} bài WP cache (xem)</a>`;
      }

      // Populate WP categories dropdown
      const catSel = document.getElementById('seo-gen-category');
      if (catSel && Array.isArray(data.config.wp_categories)) {
        const cur = catSel.value || data.config.wp_default_category_id || '';
        catSel.innerHTML = '<option value="">-- Chuyên mục mặc định --</option>' +
          data.config.wp_categories.map(c => `<option value="${this.esc(c.id)}">${this.esc(c.name)} (ID: ${this.esc(c.id)})</option>`).join('');
        if (cur) catSel.value = cur;
      }

      // Config inputs
      const autoChk = document.getElementById('seo-cfg-auto-enabled');
      if (autoChk) autoChk.checked = !!data.config.auto_enabled;
      const daysEl = document.getElementById('seo-cfg-days');
      if (daysEl) daysEl.value = data.config.auto_days || '1,3,5';
      const draftHEl = document.getElementById('seo-cfg-draft-hour');
      if (draftHEl) draftHEl.value = data.config.auto_draft_hour || 17;
      const pubHEl = document.getElementById('seo-cfg-pub-hour');
      if (pubHEl) pubHEl.value = data.config.auto_publish_hour || 9;
      const gscUrlEl = document.getElementById('seo-cfg-gsc-url');
      if (gscUrlEl) gscUrlEl.value = data.config.gsc_site_url || 'https://www.intiachop.com/';

      this.renderArticles(data.articles || []);
      this.renderClusters(data.clusters || []);
      this.renderAudits(data.audits || []);
      this.renderOpportunities(data.opportunities || { total_rows: 0, quick_wins: [], low_ctr: [] });
    } catch (err) {
      this.toast('❌ ' + err.message, 'error');
    }
  },

  renderArticles(list) {
    const tbody = document.getElementById('seo-articles-tbody');
    if (!tbody) return;
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-muted);">Chưa có bài viết SEO nào. Nhập từ khóa chính phía trên và bấm <strong>✨ AI Viết Bài Chuẩn SEO</strong>!</td></tr>';
      return;
    }
    const stBadge = {
      PENDING_APPROVAL: '<span class="badge badge-partial">⏳ Chờ duyệt</span>',
      APPROVED: '<span class="badge badge-confirmed">📅 Đã duyệt (Chờ đăng)</span>',
      PUBLISHED: '<span class="badge badge-paid">✅ Đã đăng WP</span>',
      DRAFT: '<span class="badge badge-draft">Nháp</span>'
    };
    tbody.innerHTML = list.map(a => {
      const sc = Number(a.seo_score) || 0;
      const scCol = sc >= 80 ? '#4ade80' : (sc >= 60 ? '#fbbf24' : '#f87171');
      return `
        <tr>
          <td style="max-width:280px;">
            <strong>${this.esc(a.title)}</strong>
            <div style="font-size:11px; color:var(--text-muted);">/${this.esc(a.slug)}</div>
          </td>
          <td><span style="color:#38bdf8; font-weight:600; font-size:12px;">${this.esc(a.primary_keyword)}</span></td>
          <td style="text-align:center; font-weight:800; color:${scCol};">${sc}/100<div style="font-size:10.5px; color:var(--text-dim); font-weight:500;">${Number(a.word_count || 0)} từ</div></td>
          <td>${stBadge[a.status] || a.status}${a.wp_post_url ? `<div style="margin-top:2px;"><a href="${this.esc(a.wp_post_url)}" target="_blank" style="font-size:11px; color:#38bdf8;">🔗 Xem trên web</a></div>` : ''}</td>
          <td style="font-size:11.5px; color:var(--text-muted);">${a.gsc_impressions ? `👁 ${a.gsc_impressions} • 👆 ${a.gsc_clicks} • #${Number(a.gsc_position || 0).toFixed(1)}` : '—'}</td>
          <td class="cell-nowrap">
            <div style="display:flex; gap:5px; flex-wrap:wrap;">
              <button class="btn btn-secondary btn-sm" onclick="SeoAI.openEditor('${this.esc(a.id)}')" title="Xem / Chỉnh sửa HTML & QA">✏️</button>
              <button class="btn btn-secondary btn-sm" onclick="SeoAI.optimizeCtr('${this.esc(a.id)}')" title="AI gợi ý viết lại Title/Meta tăng CTR">🎯 CTR</button>
              <button class="btn btn-primary btn-sm" onclick="SeoAI.publishWp('${this.esc(a.id)}', 'draft')" title="Đẩy bản nháp lên WordPress">📝 WP Draft</button>
              <button class="btn btn-primary btn-sm" style="background:#16a34a; border-color:transparent;" onclick="SeoAI.publishWp('${this.esc(a.id)}', 'publish')" title="Đăng công khai lên intiachop.com">🚀 Đăng</button>
              <button class="btn btn-secondary btn-sm" onclick="window.AIBrain && AIBrain.pushSeoToFanpage('${this.esc(a.id)}')" title="Tự tạo bài tóm tắt Facebook + link về web">📣 FB</button>
              <button class="btn btn-secondary btn-sm" style="color:var(--accent-rose);" onclick="SeoAI.deleteArticle('${this.esc(a.id)}')">🗑️</button>
            </div>
          </td>
        </tr>`;
    }).join('');
  },

  async generateArticle(prefill = null) {
    const kw = (prefill?.primary_keyword || document.getElementById('seo-gen-keyword')?.value || '').trim();
    if (!kw) return this.toast('⚠️ Vui lòng nhập từ khóa chính cần viết bài SEO!', 'warning');
    const sec = prefill?.secondary_keywords ?? (document.getElementById('seo-gen-secondary')?.value || '');
    const intent = prefill?.search_intent || document.getElementById('seo-gen-intent')?.value || 'COMMERCIAL';
    const catId = document.getElementById('seo-gen-category')?.value || '';
    const includePrice = document.getElementById('seo-gen-include-price')?.checked !== false;

    const btn = document.getElementById('btn-seo-generate');
    const fb = document.getElementById('seo-gen-feedback');
    if (btn) btn.disabled = true;
    if (fb) { fb.style.color = '#38bdf8'; fb.textContent = '⏳ Đội SEO AI đang nghiên cứu, viết bài 1.200+ từ, chèn bảng giá ERP, FAQ & Schema JSON-LD...'; }
    try {
      const res = await fetch('/api/seo-ai/articles/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cluster_id: prefill?.id || null,
          primary_keyword: kw,
          secondary_keywords: sec,
          search_intent: intent,
          wp_category_id: catId,
          include_price_table: includePrice
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tạo bài SEO');
      const warn = (data.cannibalization_warnings || []).length
        ? ` (⚠️ Lưu ý trùng từ khóa với ${data.cannibalization_warnings.length} bài cũ)`
        : '';
      if (fb) { fb.style.color = '#4ade80'; fb.textContent = `✅ Đã tạo bài "${data.article.title}" — ${data.qa.score}/100 điểm (${data.qa.word_count} từ)${warn}`; }
      this.toast(`✅ Đã viết xong bài SEO (${data.qa.score}/100 điểm)!`, 'success');
      this.switchSub('articles');
      await this.loadOverview();
    } catch (err) {
      if (fb) { fb.style.color = '#f87171'; fb.textContent = '❌ ' + err.message; }
      this.toast('❌ ' + err.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  async openEditor(id) {
    try {
      const res = await fetch(`/api/seo-ai/articles/${encodeURIComponent(id)}`);
      const a = await res.json();
      if (!res.ok) throw new Error(a.error || 'Không tải được bài viết');
      this.state.editingArticleId = a.id;
      const box = document.getElementById('seo-editor-card');
      if (box) box.style.display = 'block';
      document.getElementById('seo-ed-title').value = a.title || '';
      document.getElementById('seo-ed-slug').value = a.slug || '';
      document.getElementById('seo-ed-meta-title').value = a.meta_title || '';
      document.getElementById('seo-ed-meta-desc').value = a.meta_description || '';
      document.getElementById('seo-ed-html').value = a.content_html || '';
      let notes = [];
      try { notes = JSON.parse(a.qa_notes_json || '[]'); } catch (_) {}
      const qaEl = document.getElementById('seo-ed-qa-list');
      if (qaEl) {
        qaEl.innerHTML = `<strong style="font-size:12.5px;">Điểm On-Page: ${a.seo_score}/100 (${a.word_count} từ)</strong>` +
          notes.map(n => `<div style="font-size:11.5px; color:${n.level === 'PASS' ? '#4ade80' : (n.level === 'WARN' ? '#fbbf24' : '#f87171')};">${n.level === 'PASS' ? '✅' : (n.level === 'WARN' ? '⚠️' : '❌')} ${this.esc(n.msg)}</div>`).join('');
      }
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      this.toast('❌ ' + err.message, 'error');
    }
  },

  async saveEditor() {
    const id = this.state.editingArticleId;
    if (!id) return;
    try {
      const res = await fetch(`/api/seo-ai/articles/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: document.getElementById('seo-ed-title').value,
          slug: document.getElementById('seo-ed-slug').value,
          meta_title: document.getElementById('seo-ed-meta-title').value,
          meta_description: document.getElementById('seo-ed-meta-desc').value,
          content_html: document.getElementById('seo-ed-html').value
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu bài');
      this.toast(`✅ Đã lưu & chấm lại điểm SEO: ${data.qa.score}/100!`, 'success');
      await this.loadOverview();
      this.openEditor(id);
    } catch (err) {
      this.toast('❌ ' + err.message, 'error');
    }
  },

  async publishWp(id, status) {
    if (status === 'publish' && !confirm('Đăng công khai bài viết SEO này lên website intiachop.com?')) return;
    try {
      const res = await fetch(`/api/seo-ai/articles/${encodeURIComponent(id)}/publish-wp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi đăng WordPress');
      this.toast(`✅ Đã đăng lên WordPress (${data.wp_status}): ${data.wp_post_url}`, 'success');
      await this.loadOverview();
    } catch (err) {
      this.toast('❌ ' + err.message, 'error');
    }
  },

  async optimizeCtr(id) {
    try {
      this.toast('⏳ AI đang phân tích gợi ý tăng CTR...', 'info');
      const res = await fetch(`/api/seo-ai/articles/${encodeURIComponent(id)}/optimize-ctr`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi gợi ý CTR');
      const txt = (data.suggestions || []).map((s, i) => `${i + 1}. ${s.meta_title}\n   ${s.meta_description}\n   (${s.reason})`).join('\n\n');
      alert(`🎯 Gợi ý tối ưu Tiêu đề & Meta tăng CTR:\n\n${txt || 'Không có gợi ý.'}`);
    } catch (err) {
      this.toast('❌ ' + err.message, 'error');
    }
  },

  async deleteArticle(id) {
    if (!confirm('Xóa bài viết SEO này khỏi hệ thống?')) return;
    await fetch(`/api/seo-ai/articles/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await this.loadOverview();
  },

  // === GĐ 2: TOPIC CLUSTERS & KEYWORD RESEARCHER ===
  renderClusters(list) {
    const tbody = document.getElementById('seo-clusters-tbody');
    if (!tbody) return;
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:18px; color:var(--text-muted);">Chưa có cụm từ khóa. Bấm <strong>🔍 AI Đề Xuất Từ Khóa Từ ERP</strong> để tạo nhanh!</td></tr>';
      return;
    }
    tbody.innerHTML = list.map(c => `
      <tr>
        <td><strong>${this.esc(c.pillar_name)}</strong></td>
        <td>
          <strong style="color:#38bdf8;">${this.esc(c.primary_keyword)}</strong>
          ${c.secondary_keywords ? `<div style="font-size:11px; color:var(--text-muted);">${this.esc(c.secondary_keywords)}</div>` : ''}
        </td>
        <td><span class="badge badge-draft">${this.esc(c.search_intent)}</span></td>
        <td><span class="badge ${c.status === 'PUBLISHED' ? 'badge-paid' : (c.status === 'DRAFTED' ? 'badge-partial' : 'badge-confirmed')}">${this.esc(c.status)}</span></td>
        <td class="cell-nowrap">
          <button class="btn btn-primary btn-sm" onclick="SeoAI.generateFromCluster('${this.esc(c.id)}')">✍️ Viết bài</button>
          <button class="btn btn-secondary btn-sm" style="color:var(--accent-rose);" onclick="SeoAI.deleteCluster('${this.esc(c.id)}')">🗑️</button>
        </td>
      </tr>`).join('');
  },

  async suggestKeywords() {
    const el = document.getElementById('seo-kw-suggestions');
    if (el) el.innerHTML = '<div style="font-size:12.5px; color:#38bdf8;">⏳ Đang quét đơn hàng bán chạy &amp; chat CSKH để đề xuất từ khóa SEO...</div>';
    try {
      const res = await fetch('/api/seo-ai/keywords/suggest', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi đề xuất từ khóa');
      this._lastSuggestions = data.suggestions || [];
      if (el) {
        el.innerHTML = this._lastSuggestions.map((s, idx) => `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; padding:8px 10px; border-radius:8px; background:var(--bg-surface); border:1px solid var(--border-subtle); margin-bottom:6px;">
            <div>
              <span class="badge badge-confirmed" style="font-size:10.5px;">${this.esc(s.pillar_name)}</span>
              <strong style="margin-left:6px; color:#38bdf8;">${this.esc(s.primary_keyword)}</strong>
              <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">${this.esc(s.secondary_keywords || '')}</div>
            </div>
            <button class="btn btn-primary btn-sm" style="white-space:nowrap;" onclick="SeoAI.addSuggestedCluster(${idx})">+ Lưu cụm</button>
          </div>`).join('');
      }
    } catch (err) {
      if (el) el.innerHTML = `<div style="color:#f87171;">❌ ${this.esc(err.message)}</div>`;
    }
  },

  async addSuggestedCluster(idx) {
    const s = (this._lastSuggestions || [])[idx];
    if (!s) return;
    const res = await fetch('/api/seo-ai/clusters', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(s)
    });
    const data = await res.json();
    if (!res.ok) return this.toast('❌ ' + (data.error || 'Lỗi lưu cụm'), 'error');
    const warn = (data.cannibalization_warnings || []).length ? ` (⚠️ Có ${data.cannibalization_warnings.length} bài cũ cùng từ khóa)` : '';
    this.toast(`✅ Đã lưu cụm "${s.primary_keyword}"${warn}`, 'success');
    await this.loadOverview();
  },

  async generateFromCluster(id) {
    const c = (this.state.overview?.clusters || []).find(x => x.id === id);
    if (!c) return;
    await this.generateArticle(c);
  },

  async deleteCluster(id) {
    await fetch(`/api/seo-ai/clusters/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await this.loadOverview();
  },

  renderWpCacheBox(posts = null) {
    const box = document.getElementById('seo-wp-cache-box');
    if (!box) return;
    const list = Array.isArray(posts) ? posts : (this.state.overview?.config?.wp_posts_cache || []);
    box.style.display = 'block';
    if (!list.length) {
      box.innerHTML = `<div style="display:flex; justify-content:space-between; align-items:center;"><span style="font-size:12px; color:var(--text-muted);">Chưa có bài viết WordPress nào được đồng bộ.</span><button class="btn btn-secondary btn-sm" style="padding:2px 7px;" onclick="document.getElementById('seo-wp-cache-box').style.display='none'">✕</button></div>`;
      return;
    }
    box.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
        <strong style="font-size:12.5px; color:#38bdf8;">🔗 Đã lưu ${list.length} bài viết WordPress (dùng để tự chèn Internal Link)</strong>
        <button class="btn btn-secondary btn-sm" style="padding:2px 7px;" onclick="document.getElementById('seo-wp-cache-box').style.display='none'">✕</button>
      </div>
      <div style="max-height:200px; overflow-y:auto; display:grid; grid-template-columns:repeat(auto-fill, minmax(260px, 1fr)); gap:6px; font-size:12px;">
        ${list.map(p => `<a href="${this.esc(p.link)}" target="_blank" style="padding:5px 8px; border-radius:6px; background:rgba(15,23,42,0.45); border:1px solid var(--border-subtle); color:var(--text-primary); text-decoration:none; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${this.esc(p.title)}">• ${this.esc(p.title)}</a>`).join('')}
      </div>`;
  },

  toggleWpCacheBox() {
    const box = document.getElementById('seo-wp-cache-box');
    if (!box) return;
    if (box.style.display === 'block') box.style.display = 'none';
    else this.renderWpCacheBox();
  },

  async syncWpPosts(btnEl = null) {
    const btn = btnEl || document.getElementById('btn-seo-sync-wp');
    const box = document.getElementById('seo-wp-cache-box');
    const oldHtml = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '⏳ Đang đồng bộ WP...'; }
    if (box) { box.style.display = 'block'; box.innerHTML = '<span style="font-size:12px; color:#38bdf8;">⏳ Đang kéo danh sách bài viết từ WordPress (intiachop.com)...</span>'; }
    try {
      const res = await fetch('/api/seo-ai/wp/sync-posts', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi đồng bộ bài WordPress');
      this.toast(`✅ Đã đồng bộ ${data.count} bài viết từ WordPress để tự động chèn Internal Link!`, 'success');
      await this.loadOverview();
      this.renderWpCacheBox(data.posts || []);
    } catch (err) {
      if (box) {
        box.style.display = 'block';
        box.innerHTML = `<div style="display:flex; justify-content:space-between; align-items:center;"><span style="font-size:12px; color:#f87171;">❌ ${this.esc(err.message)}</span><button class="btn btn-secondary btn-sm" style="padding:2px 7px;" onclick="document.getElementById('seo-wp-cache-box').style.display='none'">✕</button></div>`;
      }
      this.toast('❌ ' + err.message, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = oldHtml || '🔗 Đồng bộ bài WP'; }
    }
  },

  // === GĐ 1: SITE AUDITOR ===
  async runAudit() {
    const url = (document.getElementById('seo-audit-url')?.value || 'https://www.intiachop.com').trim();
    const resBox = document.getElementById('seo-audit-result');
    if (resBox) resBox.innerHTML = `<div style="color:#38bdf8; padding:12px;">⏳ Đang quét kỹ thuật SEO của ${this.esc(url)}...</div>`;
    try {
      const res = await fetch('/api/seo-ai/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi kiểm tra website');
      this.toast(`✅ Đã quét xong ${url}: ${data.score}/100 điểm (${data.ttfb_ms} ms)`, 'success');
      await this.loadOverview();
    } catch (err) {
      if (resBox) resBox.innerHTML = `<div style="color:#f87171; padding:12px;">❌ ${this.esc(err.message)}</div>`;
    }
  },

  async autoFixAudit(btnEl = null) {
    const box = document.getElementById('seo-audit-autofix-result');
    const oldHtml = btnEl ? btnEl.innerHTML : '';
    if (btnEl) { btnEl.disabled = true; btnEl.innerHTML = '⏳ Đang tự động sửa lỗi WP...'; }
    if (box) {
      box.style.display = 'block';
      box.innerHTML = '<div style="padding:10px 12px; color:#38bdf8; font-size:12.5px;">⏳ Đang quét thư viện ảnh Media &amp; bài viết WordPress để tự động điền alt ảnh, mô tả ngắn (excerpt) và tạo snippet vá Meta Description / H1...</div>';
    }
    try {
      const res = await fetch('/api/seo-ai/audit/auto-fix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ max_media: 60 })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Lỗi tự động sửa lỗi WordPress');
      this._lastWpSnippet = d.snippet_php || '';
      const samplesHtml = (d.media_samples || []).length
        ? `<div style="margin-top:6px; font-size:11.5px; color:var(--text-muted);"><strong>Ví dụ ảnh vừa bổ sung alt:</strong><ul style="margin:4px 0 0 18px;">${d.media_samples.map(s => `<li>#${s.id}: ${this.esc(s.alt_text)}</li>`).join('')}</ul></div>`
        : '';
      const manualHtml = (d.manual_items || []).length
        ? `<div style="margin-top:8px;">${d.manual_items.map(m => `<div style="padding:6px 10px; margin-bottom:5px; border-radius:6px; background:rgba(245,158,11,0.08); border-left:3px solid #fbbf24; font-size:12px;"><strong>${this.esc(m.area)}:</strong> ${this.esc(m.action)}</div>`).join('')}</div>`
        : '';
      const warnHtml = (d.warnings || []).length
        ? `<div style="margin-top:6px; font-size:11.5px; color:#fbbf24;">⚠️ ${d.warnings.map(w => this.esc(w)).join(' • ')}</div>`
        : '';
      if (box) {
        box.style.display = 'block';
        box.innerHTML = `
          <div style="padding:12px; border-radius:10px; background:rgba(34,197,94,0.08); border:1px solid rgba(74,222,128,0.35);">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:6px;">
              <strong style="color:#4ade80; font-size:13.5px;">✅ Kết quả tự động sửa lỗi trên WordPress</strong>
              <button class="btn btn-secondary btn-sm" onclick="SeoAI.runAudit()">🩺 Quét lại website</button>
            </div>
            <div style="font-size:12.5px; display:flex; gap:14px; flex-wrap:wrap;">
              <span>🖼️ Ảnh đã bổ sung alt: <strong>${d.media_fixed}</strong> / ${d.media_scanned} ảnh quét${d.media_failed ? ` (${d.media_failed} lỗi)` : ''}</span>
              <span>📝 Bài đã điền excerpt SEO: <strong>${d.posts_excerpt_fixed}</strong></span>
              ${d.tagline_updated ? '<span>🏷️ Đã bổ sung Tagline website</span>' : ''}
            </div>
            ${samplesHtml}
            ${warnHtml}
            ${manualHtml}
            ${d.snippet_php ? `
              <div style="margin-top:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
                  <strong style="font-size:12px; color:#38bdf8;">📋 Đoạn code WordPress vá triệt để Meta Description &amp; H1 trang chủ:</strong>
                  <button class="btn btn-primary btn-sm" style="padding:2px 8px; font-size:11px;" onclick="navigator.clipboard?.writeText(SeoAI._lastWpSnippet).then(()=>SeoAI.toast('✅ Đã copy code PHP! Dán vào wp-content/mu-plugins/tiachop-seo-autofix.php','success'))">📋 Copy PHP</button>
                </div>
                <pre style="margin:0; padding:8px 10px; border-radius:6px; background:rgba(15,23,42,0.7); border:1px solid var(--border-subtle); font-size:11px; max-height:170px; overflow:auto; white-space:pre-wrap;">${this.esc(d.snippet_php)}</pre>
              </div>` : ''}
          </div>`;
      }
      this.toast(`✅ Đã tự sửa ${d.media_fixed} alt ảnh & ${d.posts_excerpt_fixed} mô tả bài trên WordPress!`, 'success');
    } catch (err) {
      if (box) box.innerHTML = `<div style="padding:10px 12px; color:#f87171; font-size:12.5px;">❌ ${this.esc(err.message)}</div>`;
      this.toast('❌ ' + err.message, 'error');
    } finally {
      if (btnEl) { btnEl.disabled = false; btnEl.innerHTML = oldHtml || '🪄 Tự Động Sửa Lỗi (WP)'; }
    }
  },

  renderAudits(list) {
    const box = document.getElementById('seo-audit-result');
    if (!box) return;
    if (!list.length) {
      box.innerHTML = '<div style="color:var(--text-muted); font-size:12.5px; padding:12px;">Chưa có lần quét nào. Bấm <strong>🩺 Quét Website Ngay</strong> để kiểm tra sức khỏe SEO của intiachop.com.</div>';
      return;
    }
    const latest = list[0];
    let findings = [];
    try { findings = JSON.parse(latest.findings_json || '[]'); } catch (_) {}
    const scCol = latest.score >= 80 ? '#4ade80' : (latest.score >= 60 ? '#fbbf24' : '#f87171');
    box.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; padding:12px; border-radius:10px; background:var(--bg-surface); border:1px solid var(--border-subtle); margin-bottom:10px;">
        <div>
          <strong style="font-size:14px;">${this.esc(latest.url)}</strong>
          <div style="font-size:11.5px; color:var(--text-muted);">TTFB: <strong>${latest.ttfb_ms} ms</strong> • ${findings.length} vấn đề cần tối ưu</div>
        </div>
        <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;">
          ${findings.length ? `<button class="btn btn-primary btn-sm" style="background:linear-gradient(135deg,#0284c7,#16a34a); border-color:transparent;" onclick="SeoAI.autoFixAudit(this)">🪄 Tự Động Sửa Lỗi (WP)</button>` : ''}
          <div style="font-size:26px; font-weight:900; color:${scCol};">${latest.score}/100</div>
        </div>
      </div>
      <div id="seo-audit-autofix-result" style="display:none; margin-bottom:10px;"></div>
      ${findings.length ? findings.map(f => `
        <div style="padding:8px 12px; border-left:3px solid ${f.priority === 'P0' ? '#f87171' : (f.priority === 'P1' ? '#fbbf24' : '#38bdf8')}; background:var(--bg-surface); border-radius:6px; margin-bottom:6px; font-size:12.5px;">
          <strong style="color:${f.priority === 'P0' ? '#f87171' : (f.priority === 'P1' ? '#fbbf24' : '#38bdf8')};">[${this.esc(f.priority)}] ${this.esc(f.area)}:</strong> ${this.esc(f.issue)}
          <div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">💡 Gợi ý: ${this.esc(f.fix)}</div>
        </div>`).join('') : '<div style="color:#4ade80; font-weight:700;">🎉 Tuyệt vời! Không phát hiện lỗi SEO cơ bản nào.</div>'}`;
  },

  // === GĐ 3: GSC & AUTOMATION ===
  renderOpportunities(opp) {
    const el = document.getElementById('seo-gsc-opportunities');
    if (!el) return;
    if (!opp || !opp.total_rows) {
      el.innerHTML = '<div style="color:var(--text-muted); font-size:12.5px;">Chưa có dữ liệu Search Console. Hãy xuất file CSV từ Google Search Console → dán vào ô bên trên và bấm Import để phát hiện từ khóa Top 5–20 &amp; bài CTR thấp.</div>';
      return;
    }
    const qw = opp.quick_wins || [];
    const lc = opp.low_ctr || [];
    el.innerHTML = `
      <div style="font-size:12.5px; margin-bottom:8px;">Đã phân tích <strong>${opp.total_rows}</strong> dòng • <strong style="color:#fbbf24;">${qw.length}</strong> cơ hội Quick-Win (Top 5–20) • <strong style="color:#f87171;">${lc.length}</strong> bài CTR thấp (&lt;2.5%)</div>
      ${qw.slice(0, 10).map(r => `
        <div style="display:flex; justify-content:space-between; gap:10px; padding:7px 10px; border-radius:7px; background:var(--bg-surface); border:1px solid var(--border-subtle); margin-bottom:5px; font-size:12px;">
          <div><strong>${this.esc(r.query)}</strong><div style="font-size:11px; color:var(--text-muted);">${this.esc(r.page_url)}</div></div>
          <div style="text-align:right; white-space:nowrap;">Hạng <strong>#${Number(r.position).toFixed(1)}</strong> • 👁 ${r.impressions} • 👆 ${r.clicks}</div>
        </div>`).join('')}`;
  },

  async importGscCsv() {
    const csv_text = (document.getElementById('seo-gsc-csv')?.value || '').trim();
    if (!csv_text) return this.toast('⚠️ Vui lòng dán nội dung CSV từ Google Search Console.', 'warning');
    try {
      const res = await fetch('/api/seo-ai/gsc/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv_text })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi import GSC');
      this.toast(`✅ Đã import ${data.imported_count} dòng dữ liệu Search Console!`, 'success');
      document.getElementById('seo-gsc-csv').value = '';
      await this.loadOverview();
    } catch (err) {
      this.toast('❌ ' + err.message, 'error');
    }
  },

  async saveConfig() {
    try {
      const res = await fetch('/api/seo-ai/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          auto_enabled: !!document.getElementById('seo-cfg-auto-enabled')?.checked,
          auto_days: document.getElementById('seo-cfg-days')?.value || '1,3,5',
          auto_draft_hour: Number(document.getElementById('seo-cfg-draft-hour')?.value || 17),
          auto_publish_hour: Number(document.getElementById('seo-cfg-pub-hour')?.value || 9),
          gsc_site_url: document.getElementById('seo-cfg-gsc-url')?.value || ''
        })
      });
      if (!res.ok) throw new Error('Lỗi lưu cấu hình tự động SEO');
      this.toast('✅ Đã lưu lịch tự động & cấu hình Đội SEO AI!', 'success');
    } catch (err) {
      this.toast('❌ ' + err.message, 'error');
    }
  }
};
