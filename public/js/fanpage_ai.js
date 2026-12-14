// public/js/fanpage_ai.js - Giao diện Đội Ngũ Nhân Viên AI Tự Vận Hành & Chăm Sóc Fanpage
window.FanpageAI = {
  currentFilter: 'PENDING_APPROVAL',
  postsCache: [],
  fbPages: [],
  wpConfig: {},
  pollVideoTimer: null,

  esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },

  async parseJsonSafe(res) {
    const raw = await res.text();
    try {
      return JSON.parse(raw);
    } catch (_) {
      if (res.status === 504 || res.status === 502) {
        throw new Error(`Máy chủ đang xử lý lâu hơn giới hạn proxy (HTTP ${res.status}). Đợi vài giây rồi bấm "🔄 Làm mới" để xem kết quả nhé!`);
      }
      throw new Error(`Máy chủ trả về phản hồi không hợp lệ (HTTP ${res.status}). Hãy tải lại trang hoặc kiểm tra server.`);
    }
  },

  watchWorkflowTimer: null,
  watchWorkflowRun(runId, onDoneMsg = '✅ Đội ngũ AI đã soạn xong bài mới — mời bạn xem & bấm Duyệt!') {
    if (this.watchWorkflowTimer) clearInterval(this.watchWorkflowTimer);
    let ticks = 0;
    this.watchWorkflowTimer = setInterval(async () => {
      ticks++;
      try {
        const res = await fetch(`/api/fanpage-ai/overview?status=${encodeURIComponent(this.currentFilter)}`);
        const data = await this.parseJsonSafe(res);
        const run = (data.workflow_runs || []).find(w => w.id === runId);
        if (!run) {
          if (ticks >= 30) { clearInterval(this.watchWorkflowTimer); this.watchWorkflowTimer = null; }
          return;
        }
        if (run.status === 'RUNNING') {
          this.setBanner(`⏳ Đội ngũ AI đang chạy nền — bước hiện tại: <strong>${this.esc(run.current_step)}</strong> (${ticks * 4}s)...`, 'info');
          this.renderWorkflowRuns(data.workflow_runs || []);
          this.renderLogs(data.logs || []);
        } else {
          clearInterval(this.watchWorkflowTimer);
          this.watchWorkflowTimer = null;
          if (run.status === 'FAILED') {
            this.setBanner(`❌ Đội ngũ AI gặp lỗi ở bước ${this.esc(run.current_step)}: ${this.esc(run.error_message || 'Không rõ lỗi')}`, 'err');
          } else {
            this.currentFilter = 'PENDING_APPROVAL';
            this.setBanner(onDoneMsg, 'ok');
          }
          await this.loadOverview(true);
        }
      } catch (_) {
        if (ticks >= 30) { clearInterval(this.watchWorkflowTimer); this.watchWorkflowTimer = null; }
      }
    }, 4000);
  },

  setBanner(html, type = 'info') {
    const el = document.getElementById('fp-status-banner');
    if (!el) return;
    const colors = { ok: '#4ade80', warn: '#fbbf24', err: '#fb7185', info: '#38bdf8' };
    el.innerHTML = `<span style="color:${colors[type] || colors.info}; font-weight:600;">${html}</span>`;
  },

  toggleConfigPanel() {
    const p = document.getElementById('fp-config-panel');
    if (p) p.style.display = p.style.display === 'none' ? '' : 'none';
  },

  setFilter(status, btn) {
    this.currentFilter = status;
    document.querySelectorAll('.fp-filter-btn').forEach(b => {
      b.classList.remove('active', 'btn-primary');
      b.classList.add('btn-secondary');
    });
    if (btn) {
      btn.classList.add('active', 'btn-primary');
      btn.classList.remove('btn-secondary');
    }
    this.loadOverview();
  },

  async loadOverview(silent = false) {
    try {
      const res = await fetch(`/api/fanpage-ai/overview?status=${encodeURIComponent(this.currentFilter)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi tải dữ liệu AI Fanpage');

      this.postsCache = data.posts || [];
      this.fbPages = data.fb_pages || [];
      this.wpConfig = data.wordpress || {};

      // Cập nhật badge Fanpage & số bài chờ duyệt trên sidebar
      const fbEl = document.getElementById('fp-fb-status');
      if (fbEl) {
        fbEl.textContent = data.fb_connected
          ? `🟢 Đã kết nối Fanpage${data.fb_page_name ? ': ' + data.fb_page_name : ''}`
          : '🟡 Chưa gắn Fanpage Token (vẫn soạn & duyệt bài được)';
        fbEl.style.background = data.fb_connected ? 'rgba(34,197,94,0.16)' : 'rgba(245,158,11,0.16)';
        fbEl.style.color = data.fb_connected ? '#4ade80' : '#fbbf24';
      }

      const c = data.counts || {};
      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      setTxt('fp-cnt-pending', c.pending || 0);
      setTxt('fp-cnt-approved', c.approved || 0);
      setTxt('fp-cnt-published', c.published || 0);

      const navBadge = document.getElementById('badge-fanpage-pending');
      if (navBadge) {
        navBadge.textContent = c.pending || 0;
        navBadge.style.display = (c.pending || 0) > 0 ? 'inline-block' : 'none';
      }

      // Nạp cấu hình Autopilot
      if (!silent && data.config) {
        const en = document.getElementById('fp-cfg-enabled');
        if (en) en.checked = !!data.config.autopilot_enabled;
        const dh = document.getElementById('fp-cfg-daily-hour');
        if (dh) dh.value = data.config.daily_hour || '16:00';
        const ph = document.getElementById('fp-cfg-publish-hour');
        if (ph) ph.value = data.config.publish_hour || '09:00';
        const ppd = document.getElementById('fp-cfg-posts-per-day');
        if (ppd) ppd.value = String(data.config.posts_per_day || 1);
        const bv = document.getElementById('fp-cfg-brand-voice');
        if (bv) bv.value = data.config.brand_voice || '';
        const fc = document.getElementById('fp-cfg-first-comment');
        if (fc) fc.checked = data.config.auto_first_comment !== false;
        const ar = document.getElementById('fp-cfg-auto-reply');
        if (ar) ar.checked = data.config.auto_reply_comments !== false;
        const cf = document.getElementById('fp-cfg-contact-footer');
        if (cf) cf.value = data.config.contact_footer || '';
        this.contactFooterCache = data.config.contact_footer || '';
        if (data.wordpress) {
          const w = data.wordpress;
          const wEn = document.getElementById('fp-wp-enabled');
          if (wEn) wEn.checked = !!w.enabled;
          const wUrl = document.getElementById('fp-wp-url');
          if (wUrl) wUrl.value = w.site_url || 'https://www.intiachop.com';
          const wUser = document.getElementById('fp-wp-user');
          if (wUser) wUser.value = w.username || '';
          const wPass = document.getElementById('fp-wp-pass');
          if (wPass) {
            wPass.value = '';
            wPass.placeholder = w.has_app_password ? 'Đã lưu — để trống nếu giữ nguyên' : 'xxxx xxxx xxxx xxxx xxxx xxxx';
          }
          const wCat = document.getElementById('fp-wp-cat');
          if (wCat) wCat.value = w.default_category_id || '';
          const wSt = document.getElementById('fp-wp-status');
          if (wSt) wSt.value = w.default_status || 'publish';
        }
      }

      const tgBadge = document.getElementById('fp-tg-hitl-badge');
      if (tgBadge) tgBadge.style.display = data.telegram_hitl_enabled ? 'inline-block' : 'none';

      this.renderDemandAnalysis(data.last_analysis);
      this.renderPillarStats(data.pillar_stats || []);
      this.renderPosts(this.postsCache);
      this.renderMemoryRules(data.memory_rules || []);
      this.renderWorkflowRuns(data.workflow_runs || []);
      this.renderLogs(data.logs || []);

      // Nếu có bài đang tạo video nền -> tự kiểm tra lại mỗi 10 giây
      const hasGenVideo = this.postsCache.some(p => p.video_status === 'GENERATING');
      if (hasGenVideo && !this.pollVideoTimer) {
        this.pollVideoTimer = setInterval(() => this.loadOverview(true), 10000);
      } else if (!hasGenVideo && this.pollVideoTimer) {
        clearInterval(this.pollVideoTimer);
        this.pollVideoTimer = null;
      }
    } catch (err) {
      if (!silent) this.setBanner(`❌ ${this.esc(err.message)}`, 'err');
    }
  },

  renderDemandAnalysis(analysis) {
    const box = document.getElementById('fp-demand-box');
    if (!box) return;
    if (!analysis || !analysis.topics) {
      box.innerHTML = 'Bấm <strong>🔍 AI Phân Tích Nhu Cầu</strong> để AI đọc đơn hàng bán chạy &amp; tin nhắn CSKH rồi đề xuất chủ đề ra đơn cao nhất.';
      return;
    }
    const timeStr = analysis.analyzed_at ? new Date(analysis.analyzed_at).toLocaleString('vi-VN') : '';
    const topicsHtml = (analysis.topics || []).map(t => `
      <div style="padding:8px 10px; background:rgba(15,23,42,0.4); border:1px solid var(--border-subtle); border-radius:8px; margin-top:8px;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:6px;">
          <strong style="color:var(--text-main); font-size:12.5px;">${this.esc(t.title)}</strong>
          <span class="badge" style="font-size:10px; padding:1px 6px; background:rgba(56,189,248,0.16); color:#38bdf8;">${t.recommended_media === 'VIDEO' ? '🎬 Video' : '🎨 Ảnh'}</span>
        </div>
        <div style="font-size:11.5px; color:var(--text-muted); margin-top:3px;">${this.esc(t.angle)}</div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:6px; gap:6px;">
          <span style="font-size:10.5px; color:#94a3b8;">🎯 ${this.esc(t.target_audience || '')}${t.best_time_slot ? ' • ⏰ ' + this.esc(t.best_time_slot) : ''}</span>
          <button type="button" class="btn btn-primary btn-sm" style="padding:2px 8px; font-size:11px; white-space:nowrap;"
            onclick="FanpageAI.generateNewPost(${JSON.stringify(t.title).replace(/"/g, '&quot;')})">✨ AI Viết Bài Này</button>
        </div>
      </div>`).join('');

    box.innerHTML = `
      <div style="font-size:12px; color:var(--text-main); background:rgba(14,165,233,0.1); border-left:3px solid #38bdf8; padding:8px 10px; border-radius:4px;">
        ${this.esc(analysis.market_summary || '')}
        ${timeStr ? `<div style="font-size:10.5px; color:var(--text-muted); margin-top:3px;">Cập nhật: ${timeStr}</div>` : ''}
      </div>
      ${topicsHtml}
    `;
  },

  renderPosts(posts) {
    const list = document.getElementById('fp-posts-list');
    if (!list) return;
    if (!posts.length) {
      list.innerHTML = `
        <div style="text-align:center; padding:34px 16px; color:var(--text-muted); font-size:13px;">
          Chưa có bài viết nào ở trạng thái này.<br>
          Bấm <strong>⚡ AI Soạn Bài + Tạo Ảnh Ngay</strong> để đội ngũ AI tự động tạo bài chờ bạn duyệt!
        </div>`;
      return;
    }

    const stMeta = {
      PENDING_APPROVAL: { label: '⏳ Chờ Duyệt', bg: 'rgba(245,158,11,0.16)', color: '#fbbf24' },
      APPROVED: { label: '📅 Đã Duyệt • Chờ Tự Đăng', bg: 'rgba(14,165,233,0.16)', color: '#38bdf8' },
      PUBLISHED: { label: '✅ Đã Đăng Fanpage', bg: 'rgba(34,197,94,0.16)', color: '#4ade80' },
      REJECTED: { label: '❌ Đã Từ Chối', bg: 'rgba(148,163,184,0.16)', color: '#94a3b8' },
      FAILED: { label: '⚠ Lỗi Đăng Bài', bg: 'rgba(244,63,94,0.16)', color: '#fb7185' }
    };

    const pillarLabels = {
      TIPS: '💡 Mẹo & Kiến thức',
      BTS_VIDEO: '🎬 Hậu trường / Reels',
      COMPARE: '⚖️ So sánh chất liệu',
      CASE_STUDY: '⭐ Case Study',
      SALES: '🔥 Ưu đãi chốt đơn'
    };

    list.innerHTML = posts.map(p => {
      const st = stMeta[p.status] || stMeta.PENDING_APPROVAL;
      const pillarTag = pillarLabels[p.content_pillar] || '';
      const canEdit = p.status !== 'PUBLISHED';
      let mediaHtml = '';
      if (p.video_url) {
        const drvMatch = String(p.video_url).match(/\/file\/d\/([a-zA-Z0-9_-]{10,})|[?&]id=([a-zA-Z0-9_-]{10,})/);
        const drvId = drvMatch ? (drvMatch[1] || drvMatch[2]) : '';
        if (drvId) {
          mediaHtml = `
            <div style="margin-top:8px;">
              <iframe src="https://drive.google.com/file/d/${drvId}/preview" style="width:100%; height:320px; border:1px solid var(--border-subtle); border-radius:10px; background:#000;" allow="autoplay"></iframe>
              <div style="font-size:11px; color:#38bdf8; margin-top:3px;">☁️ Video lưu trên Google Drive: <a href="${this.esc(p.video_url)}" target="_blank" rel="noopener" style="color:#38bdf8; text-decoration:underline;">Mở trên Drive</a></div>
            </div>`;
        } else {
          mediaHtml = `<video controls src="${this.esc(p.video_url)}" style="width:100%; max-height:360px; border-radius:10px; background:#000; margin-top:8px;"></video>`;
        }
      } else if (p.media_url) {
        mediaHtml = `
          <img src="${this.esc(p.media_url)}" alt="${this.esc(p.title)}" style="width:100%; max-height:380px; object-fit:cover; border-radius:10px; margin-top:8px; border:1px solid var(--border-subtle);">
          ${String(p.media_url).includes('drive.google.com') ? `<div style="font-size:11px; color:#38bdf8; margin-top:3px;">☁️ Ảnh lưu trên Google Drive</div>` : ''}`;
      }

      return `
        <div style="background:var(--bg-card-secondary); border:1px solid var(--border-subtle); border-radius:12px; padding:14px;">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
            <div>
              <span class="badge" style="background:${st.bg}; color:${st.color}; font-size:11px; padding:3px 9px;">${st.label}</span>
              ${pillarTag ? `<span class="badge" style="background:rgba(168,85,247,0.16); color:#c084fc; font-size:11px; padding:3px 8px; margin-left:4px;">${pillarTag}</span>` : ''}
              ${p.guardrail_score > 0 ? `<span class="badge" style="background:${p.guardrail_score >= 85 ? 'rgba(34,197,94,0.18)' : 'rgba(245,158,11,0.18)'}; color:${p.guardrail_score >= 85 ? '#4ade80' : '#fbbf24'}; font-size:11px; padding:3px 8px; margin-left:4px;" title="${this.esc(p.guardrail_issues || 'Đạt chuẩn kiểm duyệt AI Guardrail')}">🛡️ QA ${p.guardrail_score}/100${p.revision_count > 0 ? ` • Tự sửa ${p.revision_count}x` : ''}</span>` : ''}
              ${p.status === 'PUBLISHED' && p.metrics_synced_at ? `<span class="badge" style="background:rgba(56,189,248,0.14); color:#38bdf8; font-size:11px; padding:3px 8px; margin-left:4px;" title="Số liệu tương tác thật kéo từ Facebook">👍 ${p.fb_likes || 0} • 💬 ${p.fb_comments || 0} • 🔁 ${p.fb_shares || 0}${p.fb_reach ? ` • 👁️ ${p.fb_reach}` : ''}</span>` : ''}
              ${p.video_status === 'GENERATING' ? '<span class="badge" style="background:rgba(168,85,247,0.2); color:#c084fc; font-size:11px; margin-left:4px;">🎬 Đang render video AI...</span>' : ''}
              <div style="font-size:11px; color:var(--text-muted); margin-top:4px;">
                Tạo bởi: ${this.esc(p.created_by || 'AI')} • Lịch đăng: <strong>${this.esc((p.scheduled_at || '').replace('T', ' '))}</strong>
                ${p.fb_post_id ? ` • FB ID: <code>${this.esc(p.fb_post_id)}</code>` : ''}
              </div>
            </div>
            <div style="display:flex; gap:5px; flex-wrap:wrap;">
              ${canEdit ? `<button type="button" class="btn btn-secondary btn-sm" style="padding:3px 8px; font-size:11px;" onclick="FanpageAI.savePostEdits('${p.id}')">💾 Lưu Sửa</button>` : ''}
              ${p.status === 'PUBLISHED' && p.fb_post_id && !p.fb_first_comment_id ? `<button type="button" class="btn btn-primary btn-sm" style="padding:3px 9px; font-size:11px;" onclick="FanpageAI.postFirstCommentNow('${p.id}')">💬 Thả First Comment</button>` : ''}
              ${p.status === 'PUBLISHED' && p.fb_first_comment_id ? `<span class="badge" style="background:rgba(34,197,94,0.16); color:#4ade80; font-size:11px; padding:4px 8px;">💬 Đã thả First Comment</span>` : ''}
              ${p.wp_post_url ? `<a href="${this.esc(p.wp_post_url)}" target="_blank" rel="noopener" class="badge" style="background:rgba(14,165,233,0.16); color:#38bdf8; font-size:11px; padding:4px 8px; text-decoration:none;">🌐 Đã đăng Website ↗</a>` : `<button type="button" class="btn btn-secondary btn-sm" style="padding:3px 8px; font-size:11px; color:#38bdf8;" onclick="FanpageAI.publishToWordPressNow('${p.id}')" title="Đăng bài này chuẩn SEO lên Website WordPress">🌐 Đăng Website</button>`}
              <button type="button" class="btn btn-secondary btn-sm" style="padding:3px 8px; font-size:11px; color:var(--accent-rose);" onclick="FanpageAI.deletePost('${p.id}')" title="Xóa bài này">🗑️</button>
            </div>
          </div>

          <input type="text" id="fp-title-${p.id}" class="form-control form-control-sm" value="${this.esc(p.title)}" ${canEdit ? '' : 'readonly'} style="font-weight:700; font-size:14px; margin-bottom:8px;">
          <textarea id="fp-content-${p.id}" class="form-control" rows="6" ${canEdit ? '' : 'readonly'} style="font-size:13px; line-height:1.5; margin-bottom:6px;">${this.esc(p.content)}</textarea>
          <input type="text" id="fp-tags-${p.id}" class="form-control form-control-sm" value="${this.esc(p.hashtags || '')}" ${canEdit ? '' : 'readonly'} style="font-size:12px; color:#38bdf8;">

          <div style="margin-top:8px; padding:8px 10px; background:rgba(14,165,233,0.06); border:1px dashed rgba(56,189,248,0.35); border-radius:8px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px;">
              <label class="form-label" style="font-size:11px; margin:0; color:#38bdf8;">
                💬 Bình luận đầu tiên tự động (First Comment — chứa hotline &amp; link để bài chính không bị bóp View)${p.fb_first_comment_id ? ' <strong style="color:#4ade80;">✓ Đã thả bình luận</strong>' : ''}:
              </label>
              ${p.status === 'PUBLISHED' && p.fb_post_id && !p.fb_first_comment_id ? `<button type="button" class="btn btn-primary btn-sm" style="padding:2px 9px; font-size:11px;" onclick="FanpageAI.postFirstCommentNow('${p.id}')">💬 Thả Bình Luận Đầu Tiên Ngay</button>` : ''}
            </div>
            <textarea id="fp-fc-${p.id}" class="form-control" rows="2" ${(canEdit || (p.status === 'PUBLISHED' && !p.fb_first_comment_id)) ? '' : 'readonly'} style="font-size:12px; line-height:1.4;" placeholder="Để trống hệ thống sẽ tự lấy Thông tin liên hệ cố định khi bật Auto First-Comment...">${this.esc(p.first_comment || '')}</textarea>
          </div>

          ${this.renderPostTargetsHtml(p, canEdit)}

          <!-- Gợi ý hình ảnh / video đính kèm & Ô Prompt Ảnh / Video AI -->
          <div style="margin-top:8px; padding:9px 10px; background:rgba(245,158,11,0.06); border:1px solid rgba(251,191,36,0.28); border-radius:8px; display:flex; flex-direction:column; gap:7px;">
            <div>
              <label class="form-label" style="font-size:11px; margin-bottom:3px; color:#fbbf24;">
                💡 Gợi ý hình ảnh / video thực tế nên đính kèm (chụp/quay tại xưởng):
              </label>
              <textarea id="fp-media-sug-${p.id}" class="form-control" rows="2" ${canEdit ? '' : 'readonly'} style="font-size:12px; line-height:1.4;" placeholder="VD: Chụp cận cảnh thành phẩm dưới ánh sáng tự nhiên hoặc quay clip 10s máy in đang chạy...">${this.esc(p.media_suggestion || '')}</textarea>
            </div>
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:8px;">
              <div>
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:3px;">
                  <label class="form-label" style="font-size:11px; margin:0; color:#c084fc;">🎨 Prompt Hình Ảnh (AI Image):</label>
                  <button type="button" class="btn btn-secondary btn-sm" style="padding:1px 6px; font-size:10.5px;" onclick="FanpageAI.copyPrompt('fp-img-prompt-${p.id}', 'Prompt Ảnh')">📋 Copy</button>
                </div>
                <textarea id="fp-img-prompt-${p.id}" class="form-control" rows="2" ${canEdit ? '' : 'readonly'} style="font-size:11.5px; line-height:1.38;" placeholder="Prompt tạo ảnh AI (có thể chỉnh sửa rồi bấm Tạo/Đổi Ảnh AI hoặc Copy sang Midjourney/Gemini)...">${this.esc(p.image_prompt || '')}</textarea>
              </div>
              <div>
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:3px;">
                  <label class="form-label" style="font-size:11px; margin:0; color:#38bdf8;">🎬 Prompt Video (AI Video):</label>
                  <button type="button" class="btn btn-secondary btn-sm" style="padding:1px 6px; font-size:10.5px;" onclick="FanpageAI.copyPrompt('fp-vid-prompt-${p.id}', 'Prompt Video')">📋 Copy</button>
                </div>
                <textarea id="fp-vid-prompt-${p.id}" class="form-control" rows="2" ${canEdit ? '' : 'readonly'} style="font-size:11.5px; line-height:1.38;" placeholder="Prompt tạo video AI 8s (có thể chỉnh sửa rồi bấm Tạo Video AI hoặc Copy sang Veo/Kling/Runway)...">${this.esc(p.video_prompt || '')}</textarea>
              </div>
            </div>
          </div>

          ${mediaHtml}

          ${p.fb_error ? `<div style="margin-top:8px; padding:7px 10px; background:rgba(244,63,94,0.12); border:1px solid rgba(244,63,94,0.35); border-radius:6px; font-size:12px; color:#fb7185;">⚠ ${this.esc(p.fb_error)}</div>` : ''}

          ${canEdit ? `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-top:10px; padding-top:10px; border-top:1px dashed var(--border-subtle);">
              <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                <span style="font-size:11.5px; color:var(--text-muted);">Hẹn đăng:</span>
                <input type="datetime-local" id="fp-sched-${p.id}" class="form-control form-control-sm" value="${this.esc(p.scheduled_at || '')}" style="width:175px; font-size:11.5px;">
                <button type="button" class="btn btn-secondary btn-sm" style="font-size:11.5px;" onclick="FanpageAI.regenerateImage('${p.id}')">🎨 Tạo/Đổi Ảnh AI</button>
                <button type="button" class="btn btn-secondary btn-sm" style="font-size:11.5px;" onclick="FanpageAI.generateVideo('${p.id}')">🎬 Tạo Video AI</button>
                <button type="button" class="btn btn-secondary btn-sm" style="font-size:11.5px;" onclick="FanpageAI.triggerUploadMedia('${p.id}')">📁 Tải Ảnh/Video</button>
                <button type="button" class="btn btn-secondary btn-sm" style="font-size:11.5px;" onclick="FanpageAI.attachDriveLink('${p.id}')" title="Dán link ảnh hoặc video từ Google Drive (không tốn dung lượng server)">🔗 Link Google Drive</button>
                <button type="button" class="btn btn-secondary btn-sm" style="font-size:11.5px;" onclick="FanpageAI.appendContactFooter('${p.id}')" title="Chèn khối thông tin liên hệ cố định vào cuối bài này">📌 Chèn Liên Hệ</button>
              </div>
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                ${p.status !== 'REJECTED' ? `<button type="button" class="btn btn-secondary btn-sm" style="color:var(--accent-rose); font-size:11.5px;" onclick="FanpageAI.rejectPost('${p.id}')">✕ Từ Chối</button>` : ''}
                <button type="button" class="btn btn-accent btn-sm" style="font-size:12px;" onclick="FanpageAI.approvePost('${p.id}', false)">✅ Duyệt &amp; Hẹn Giờ Tự Đăng</button>
                <button type="button" class="btn btn-primary btn-sm" style="font-size:12px;" onclick="FanpageAI.approvePost('${p.id}', true)">🚀 Duyệt &amp; Đăng Ngay</button>
              </div>
            </div>
          ` : ''}
        </div>`;
    }).join('');
  },

  renderMemoryRules(rules) {
    const el = document.getElementById('fp-memory-box');
    if (!el) return;
    if (!rules.length) {
      el.innerHTML = '<div style="color:var(--text-muted);">Chưa có quy tắc nào. Khi bạn sửa bài &amp; bấm Duyệt, AI sẽ tự rút ra quy tắc ghi nhớ tại đây!</div>';
      return;
    }
    el.innerHTML = rules.map(r => `
      <div style="display:flex; align-items:flex-start; gap:6px; padding:5px 0; border-bottom:1px dashed var(--border-subtle); opacity:${r.is_active ? '1' : '0.45'};">
        <input type="checkbox" style="margin-top:3px;" ${r.is_active ? 'checked' : ''} onchange="FanpageAI.toggleMemoryRule('${r.id}', this.checked)">
        <div style="flex:1; min-width:0;">
          <div style="color:var(--text-main);">${this.esc(r.rule_text)}</div>
          <div style="font-size:10px; color:var(--text-dim);">
            ${r.source === 'AUTO_LEARNED' ? '🧠 AI tự học' : '✍️ Bạn dạy'} • Đã áp dụng ${r.hit_count || 0} lần
          </div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" style="padding:1px 5px; font-size:10px; color:var(--accent-rose);" onclick="FanpageAI.deleteMemoryRule('${r.id}')">✕</button>
      </div>`).join('');
  },

  renderPillarStats(stats) {
    const el = document.getElementById('fp-pillar-stats-box');
    if (!el) return;
    if (!stats || !stats.length) {
      el.innerHTML = '<div style="color:var(--text-muted);">Chưa có dữ liệu tương tác. Bấm <strong>📊 Kéo Tương Tác FB</strong> sau khi đăng bài để AI bắt đầu tự học!</div>';
      return;
    }
    el.innerHTML = stats.map((s, idx) => `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; padding:5px 0; border-bottom:1px dashed var(--border-subtle);">
        <div>
          <strong style="color:${idx === 0 ? '#4ade80' : 'var(--text-main)'};">${idx === 0 ? '🏆 ' : ''}${this.esc(s.label)}</strong>
          <div style="font-size:10.5px; color:var(--text-muted);">${s.post_count} bài • TB 👍 ${s.avg_likes} • 💬 ${s.avg_comments} • 🔁 ${s.avg_shares}</div>
        </div>
        <span class="badge" style="background:rgba(34,197,94,0.16); color:#4ade80; font-size:10.5px; padding:2px 7px;">${s.avg_score} đ</span>
      </div>`).join('');
  },

  renderWorkflowRuns(runs) {
    const el = document.getElementById('fp-workflows-box');
    if (!el) return;
    if (!runs.length) {
      el.innerHTML = '<div style="color:var(--text-muted);">Chưa có phiên Durable Workflow nào.</div>';
      return;
    }
    const stColor = { RUNNING: '#38bdf8', WAITING_APPROVAL: '#fbbf24', COMPLETED: '#4ade80', FAILED: '#fb7185' };
    el.innerHTML = runs.map(w => {
      const pills = (w.steps || []).map(s => {
        const ico = s.status === 'DONE' ? '✓' : (s.status === 'WARN' ? '⚠' : '✕');
        return `<span style="font-size:10px; padding:1px 5px; border-radius:4px; background:rgba(148,163,184,0.14); margin-right:3px;">${ico} ${this.esc(s.step)}</span>`;
      }).join('');
      const canReplay = w.status === 'FAILED' || w.status === 'RUNNING';
      const canRewind = w.status === 'WAITING_APPROVAL' || w.status === 'FAILED';
      return `
        <div style="padding:6px 0; border-bottom:1px dashed var(--border-subtle);">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:4px; flex-wrap:wrap;">
            <strong style="color:${stColor[w.status] || '#94a3b8'}; font-size:11.5px;">${this.esc(w.status)} • ${this.esc(w.current_step)}</strong>
            <div style="display:flex; gap:4px;">
              ${canReplay ? `<button type="button" class="btn btn-secondary btn-sm" style="padding:1px 6px; font-size:10.5px;" onclick="FanpageAI.replayWorkflow('${w.id}')">↻ Chạy tiếp</button>` : ''}
              ${canRewind ? `<button type="button" class="btn btn-secondary btn-sm" style="padding:1px 6px; font-size:10.5px; color:#38bdf8;" onclick="FanpageAI.rewindWorkflow('${w.id}', 'COPYWRITE')" title="Time-Travel: tua ngược về bước viết bài (giữ nguyên kết quả phân tích)">⏪ Viết lại</button>` : ''}
              ${canRewind ? `<button type="button" class="btn btn-secondary btn-sm" style="padding:1px 6px; font-size:10.5px; color:#c084fc;" onclick="FanpageAI.rewindWorkflow('${w.id}', 'DESIGN')" title="Time-Travel: tua ngược về bước tạo ảnh (giữ nguyên nội dung bài)">⏪ Đổi ảnh</button>` : ''}
            </div>
          </div>
          <div style="margin-top:3px; line-height:1.7;">${pills || '<span style="color:var(--text-dim);">Đang khởi tạo...</span>'}</div>
          ${w.error_message ? `<div style="font-size:10.5px; color:#fb7185; margin-top:2px;">${this.esc(w.error_message)}</div>` : ''}
        </div>`;
    }).join('');
  },

  async addMemoryRule() {
    const inp = document.getElementById('fp-mem-input');
    const text = inp?.value?.trim();
    if (!text) return;
    try {
      const res = await fetch('/api/fanpage-ai/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rule_text: text, scope: 'FANPAGE' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi thêm quy tắc');
      if (inp) inp.value = '';
      this.setBanner('🧠 Đã dạy AI quy tắc mới thành công — sẽ tự động áp dụng từ bài tiếp theo!', 'ok');
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
    }
  },

  async toggleMemoryRule(id, isActive) {
    await fetch(`/api/fanpage-ai/memory/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: isActive })
    });
    await this.loadOverview(true);
  },

  async deleteMemoryRule(id) {
    await fetch(`/api/fanpage-ai/memory/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await this.loadOverview(true);
  },

  async replayWorkflow(runId) {
    this.setBanner('🔁 Đang khôi phục & chạy tiếp Durable Workflow chạy nền từ checkpoint gần nhất...', 'info');
    try {
      const res = await fetch(`/api/fanpage-ai/workflows/${encodeURIComponent(runId)}/replay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ async: true })
      });
      const data = await this.parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Replay thất bại');
      if (data.async && data.workflow_run_id) {
        this.watchWorkflowRun(data.workflow_run_id, '✅ Đã chạy tiếp workflow thành công!');
      } else {
        this.setBanner('✅ Đã chạy tiếp workflow thành công!', 'ok');
      }
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
      await this.loadOverview(true);
    }
  },

  async rewindWorkflow(runId, step = 'COPYWRITE') {
    const label = step === 'DESIGN' ? 'tạo lại ảnh AI' : 'viết lại bài từ bước COPYWRITE';
    if (!confirm(`Tua ngược (Time-Travel) phiên workflow này để ${label}?`)) return;
    this.setBanner(`⏪ Time-Travel: đang tua ngược về bước ${step} và chạy nền...`, 'info');
    try {
      const res = await fetch(`/api/fanpage-ai/workflows/${encodeURIComponent(runId)}/rewind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ step, async: true })
      });
      const data = await this.parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Tua ngược thất bại');
      if (data.async && data.workflow_run_id) {
        this.watchWorkflowRun(data.workflow_run_id, `✅ Time-Travel hoàn tất từ bước ${step} — mời bạn xem phiên bản mới!`);
      } else {
        this.setBanner(`✅ Time-Travel hoàn tất từ bước ${step} — mời bạn xem phiên bản mới trong danh sách Chờ Duyệt!`, 'ok');
      }
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
      await this.loadOverview(true);
    }
  },

  async syncMetricsNow() {
    const btn = document.getElementById('btn-fp-sync-metrics');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang kéo số liệu...'; }
    this.setBanner('📊 Đang kéo chỉ số Like / Comment / Share thật từ các Fanpage Facebook...', 'info');
    try {
      const res = await fetch('/api/fanpage-ai/metrics/sync', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi kéo chỉ số tương tác');
      if (data.errors && data.errors.length && !data.synced) {
        this.setBanner(`⚠️ Không kéo được chỉ số: ${this.esc(data.errors[0])}`, 'warn');
      } else {
        this.setBanner(`✅ Đã cập nhật chỉ số tương tác thật cho ${data.synced || 0}/${data.checked || 0} bài viết — AI đã nạp vào vòng Closed-Loop!`, 'ok');
      }
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '📊 Kéo Tương Tác FB'; }
    }
  },

  renderLogs(logs) {
    const el = document.getElementById('fp-logs-box');
    if (!el) return;
    if (!logs.length) {
      el.innerHTML = '<div style="color:var(--text-muted);">Chưa có nhật ký hoạt động AI.</div>';
      return;
    }
    const roleIco = { ANALYST: '📊', COPYWRITER: '✍️', DESIGNER: '🎨', VIDEO_PRODUCER: '🎬', PUBLISHER: '🚀', AUTOPILOT: '🤖', COMMUNITY: '💬' };
    el.innerHTML = logs.map(l => {
      const dt = l.created_at ? new Date(String(l.created_at).replace(' ', 'T') + 'Z').toLocaleString('vi-VN') : '';
      return `
        <div style="padding:6px 0; border-bottom:1px dashed var(--border-subtle);">
          <div>${roleIco[l.agent_role] || '🤖'} <strong style="color:${l.status === 'ERROR' ? '#fb7185' : 'var(--text-main)'};">${this.esc(l.action)}</strong></div>
          ${l.detail ? `<div style="color:var(--text-muted); font-size:11px;">${this.esc(l.detail)}</div>` : ''}
          <div style="color:var(--text-dim); font-size:10.5px;">${dt}</div>
        </div>`;
    }).join('');
  },

  async saveConfig() {
    try {
      const res = await fetch('/api/fanpage-ai/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          autopilot_enabled: !!document.getElementById('fp-cfg-enabled')?.checked,
          daily_hour: document.getElementById('fp-cfg-daily-hour')?.value || '16:00',
          publish_hour: document.getElementById('fp-cfg-publish-hour')?.value || '09:00',
          posts_per_day: Number(document.getElementById('fp-cfg-posts-per-day')?.value) || 1,
          brand_voice: document.getElementById('fp-cfg-brand-voice')?.value || '',
          contact_footer: document.getElementById('fp-cfg-contact-footer')?.value || '',
          auto_first_comment: !!document.getElementById('fp-cfg-first-comment')?.checked,
          auto_reply_comments: !!document.getElementById('fp-cfg-auto-reply')?.checked,
          wp_enabled: !!document.getElementById('fp-wp-enabled')?.checked,
          wp_site_url: document.getElementById('fp-wp-url')?.value?.trim() || '',
          wp_username: document.getElementById('fp-wp-user')?.value?.trim() || '',
          wp_app_password: document.getElementById('fp-wp-pass')?.value?.trim() || '',
          wp_default_category_id: document.getElementById('fp-wp-cat')?.value?.trim() || '',
          wp_default_status: document.getElementById('fp-wp-status')?.value || 'publish'
        })
      });
      const data = await this.parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu cấu hình');
      this.contactFooterCache = document.getElementById('fp-cfg-contact-footer')?.value || '';
      const wpPassEl = document.getElementById('fp-wp-pass');
      if (wpPassEl) wpPassEl.value = '';
      this.setBanner('✅ Đã lưu cấu hình vận hành, liên hệ cố định &amp; kết nối WordPress!', 'ok');
      this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
    }
  },

  async testWordPressConnection() {
    const out = document.getElementById('fp-wp-test-result');
    if (out) out.innerHTML = '<span style="color:#38bdf8;">⏳ Đang kiểm tra kết nối WordPress REST API...</span>';
    try {
      const res = await fetch('/api/fanpage-ai/wordpress/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wp_site_url: document.getElementById('fp-wp-url')?.value?.trim() || '',
          wp_username: document.getElementById('fp-wp-user')?.value?.trim() || '',
          wp_app_password: document.getElementById('fp-wp-pass')?.value?.trim() || ''
        })
      });
      const data = await this.parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Kết nối WordPress thất bại');
      const catsHtml = (data.categories || []).length
        ? `<div style="margin-top:3px; color:var(--text-muted);">Chuyên mục hiện có: ${data.categories.slice(0, 12).map(c => `<code>${c.id}</code>: ${this.esc(c.name)}`).join(' • ')}</div>`
        : '';
      if (out) out.innerHTML = `<span style="color:#4ade80; font-weight:600;">✅ Kết nối WordPress thành công! Tài khoản: ${this.esc(data.user_name)}</span>${catsHtml}`;
      if (Array.isArray(data.categories)) {
        this.wpConfig = { ...(this.wpConfig || {}), categories: data.categories };
        this.renderPosts(this.postsCache);
      }
    } catch (err) {
      if (out) out.innerHTML = `<span style="color:#fb7185; font-weight:600;">❌ ${this.esc(err.message)}</span>`;
    }
  },

  async publishToWordPressNow(id) {
    if (!confirm('Đăng bài viết này chuẩn SEO lên Website WordPress ngay?')) return;
    const wpCat = document.getElementById(`fp-wp-cat-${id}`)?.value?.trim() || '';
    this.setBanner('🌐 Đang đăng bài viết chuẩn SEO & ảnh đại diện lên Website WordPress...', 'info');
    try {
      const res = await fetch(`/api/fanpage-ai/posts/${encodeURIComponent(id)}/publish-wordpress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wp_category_id: wpCat })
      });
      const data = await this.parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Đăng bài WordPress thất bại');
      this.setBanner(`✅ Đã đăng bài chuẩn SEO lên Website thành công! <a href="${this.esc(data.wp_post_url)}" target="_blank" rel="noopener" style="color:#38bdf8; text-decoration:underline;">Xem bài viết ↗</a>`, 'ok');
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ WordPress: ' + this.esc(err.message), 'err');
    }
  },

  async analyzeDemand() {
    const btn = document.getElementById('btn-fp-analyze');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ AI đang phân tích...'; }
    this.setBanner('⏳ AI Analyst đang đọc đơn hàng bán chạy &amp; tin nhắn CSKH...', 'info');
    try {
      const res = await fetch('/api/fanpage-ai/analyze-demand', { method: 'POST' });
      const data = await this.parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Phân tích thất bại');
      this.setBanner('✅ AI Analyst đã hoàn tất phân tích nhu cầu &amp; đề xuất 4 chủ đề mới!', 'ok');
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🔍 AI Phân Tích Nhu Cầu'; }
    }
  },

  async generateNewPost(overrideTopic = null) {
    const btn = document.getElementById('btn-fp-run-all');
    const topic = overrideTopic !== null ? overrideTopic : (document.getElementById('fp-custom-topic')?.value?.trim() || '');
    const pillarCode = document.getElementById('fp-pillar-select')?.value || '';
    const genImg = !!document.getElementById('fp-gen-img-chk')?.checked;
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang giao việc cho AI...'; }
    this.setBanner(`⏳ Đang khởi chạy đội ngũ AI chạy nền (Phân tích → Viết bài → Kiểm duyệt${genImg ? ' → Tạo ảnh' : ''})...`, 'info');
    try {
      const res = await fetch('/api/fanpage-ai/generate-post', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic, pillar_code: pillarCode, generate_image: genImg, async: true })
      });
      const data = await this.parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Không thể tạo bài AI');
      const inp = document.getElementById('fp-custom-topic');
      if (inp && overrideTopic === null) inp.value = '';
      if (data.async && data.workflow_run_id) {
        this.setBanner('⏳ Đội ngũ AI đã nhận việc và đang chạy nền (không bị timeout) — kết quả sẽ tự hiện sau ~15–40 giây...', 'info');
        await this.loadOverview(true);
        this.watchWorkflowRun(data.workflow_run_id);
      } else {
        this.setBanner(
          data.image_error
            ? `✅ AI đã soạn xong bài "${this.esc(data.post.title)}" (lưu ý tạo ảnh: ${this.esc(data.image_error)})`
            : `✅ AI đã soạn xong bài "${this.esc(data.post.title)}" + ảnh quảng cáo — mời bạn xem &amp; bấm Duyệt!`,
          data.image_error ? 'warn' : 'ok'
        );
        this.currentFilter = 'PENDING_APPROVAL';
        await this.loadOverview(true);
      }
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '⚡ AI Soạn Bài + Tạo Ảnh Ngay'; }
    }
  },

  renderWpCategorySelectorHtml(p, canEdit) {
    if (p.wp_post_url) return '';
    if (!canEdit && p.status !== 'PUBLISHED') return '';
    const wp = this.wpConfig || {};
    const curCat = String(p.wp_category_id || wp.default_category_id || '').trim();
    const cats = Array.isArray(wp.categories) ? wp.categories : [];
    const control = cats.length
      ? `<select id="fp-wp-cat-${p.id}" class="form-control form-control-sm" style="width:auto; min-width:190px; font-size:11.5px; padding:2px 6px;">
          <option value="">-- Mặc định (${this.esc(wp.default_category_id || 'Uncategorized')}) --</option>
          ${cats.map(c => `<option value="${this.esc(c.id)}" ${curCat === String(c.id) ? 'selected' : ''}>[${c.id}] ${this.esc(c.name)}</option>`).join('')}
        </select>`
      : `<input type="text" id="fp-wp-cat-${p.id}" class="form-control form-control-sm" value="${this.esc(curCat)}" placeholder="Nhập ID mục (VD: 1)" style="width:155px; font-size:11.5px; padding:2px 7px;">`;
    return `
      <div style="margin-top:6px; padding:6px 10px; background:rgba(14,165,233,0.07); border:1px solid rgba(56,189,248,0.25); border-radius:8px; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
        <span style="font-size:11.5px; font-weight:600; color:#38bdf8;">🌐 Chuyên mục Website WordPress:</span>
        ${control}
        ${!cats.length ? `<button type="button" class="btn btn-secondary btn-sm" style="padding:1px 7px; font-size:10.5px;" onclick="FanpageAI.testWordPressConnection()" title="Tải danh sách chuyên mục từ WordPress">↻ Tải danh sách mục</button>` : ''}
      </div>`;
  },

  renderPostTargetsHtml(p, canEdit) {
    const wpCatHtml = this.renderWpCategorySelectorHtml(p, canEdit);
    if (canEdit) {
      if (!this.fbPages || !this.fbPages.length) return wpCatHtml;
      let savedIds = [];
      try { savedIds = JSON.parse(p.target_channel_ids || '[]'); } catch (_) { savedIds = []; }
      const useAll = !Array.isArray(savedIds) || savedIds.length === 0;
      const checks = this.fbPages.map(pg => {
        const checked = useAll || savedIds.includes(pg.id);
        return `
          <label style="display:inline-flex; align-items:center; gap:5px; padding:3px 8px; border-radius:6px; background:var(--bg-card); border:1px solid var(--border-subtle); font-size:11.5px; cursor:pointer;">
            <input type="checkbox" class="fp-target-chk-${p.id}" value="${this.esc(pg.id)}" ${checked ? 'checked' : ''} style="width:14px; height:14px;">
            <span>📘 ${this.esc(pg.name)}</span>
          </label>`;
      }).join('');
      return `
        <div style="margin-top:8px; padding:7px 10px; background:rgba(99,102,241,0.07); border:1px solid rgba(99,102,241,0.25); border-radius:8px; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <span style="font-size:11.5px; font-weight:600; color:#a5b4fc;">📌 Đăng lên Fanpage (${this.fbPages.length} Page):</span>
          ${checks}
        </div>${wpCatHtml}`;
    }
    let map = {};
    try { map = JSON.parse(p.fb_post_ids_json || '{}'); } catch (_) { map = {}; }
    const entries = Object.values(map || {});
    if (!entries.length) return wpCatHtml;
    return `
      <div style="margin-top:8px; display:flex; gap:6px; flex-wrap:wrap;">
        ${entries.map(e => e.fb_post_id
          ? `<span class="badge" style="background:rgba(34,197,94,0.14); color:#4ade80; font-size:11px; padding:3px 8px;">📘 ${this.esc(e.page_name || e.page_id)}: Đã đăng${e.fb_first_comment_id ? ' • 💬 First Comment' : ''}</span>`
          : `<span class="badge" style="background:rgba(244,63,94,0.14); color:#fb7185; font-size:11px; padding:3px 8px;">📘 ${this.esc(e.page_name || e.page_id)}: Lỗi (${this.esc(e.error || 'không rõ')})</span>`
        ).join('')}
      </div>${wpCatHtml}`;
  },

  getSelectedTargetChannelIds(postId) {
    const boxes = document.querySelectorAll(`.fp-target-chk-${postId}`);
    if (!boxes.length) return [];
    return Array.from(boxes).filter(b => b.checked).map(b => b.value);
  },

  async copyPrompt(elId, label = 'Prompt') {
    const val = document.getElementById(elId)?.value?.trim() || '';
    if (!val) {
      this.setBanner(`⚠️ ${label} đang trống.`, 'warn');
      return;
    }
    try {
      await navigator.clipboard.writeText(val);
      this.setBanner(`📋 Đã copy ${label} vào bộ nhớ tạm!`, 'ok');
    } catch (_) {
      prompt(`Copy ${label}:`, val);
    }
  },

  async savePostEdits(id) {
    try {
      const targetChannelIds = this.getSelectedTargetChannelIds(id);
      const res = await fetch(`/api/fanpage-ai/posts/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: document.getElementById(`fp-title-${id}`)?.value || '',
          content: document.getElementById(`fp-content-${id}`)?.value || '',
          hashtags: document.getElementById(`fp-tags-${id}`)?.value || '',
          first_comment: document.getElementById(`fp-fc-${id}`)?.value ?? '',
          media_suggestion: document.getElementById(`fp-media-sug-${id}`)?.value ?? '',
          image_prompt: document.getElementById(`fp-img-prompt-${id}`)?.value ?? '',
          video_prompt: document.getElementById(`fp-vid-prompt-${id}`)?.value ?? '',
          scheduled_at: document.getElementById(`fp-sched-${id}`)?.value || '',
          target_channel_ids: targetChannelIds,
          wp_category_id: document.getElementById(`fp-wp-cat-${id}`)?.value?.trim() || ''
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi lưu bài');
      this.setBanner('✅ Đã lưu chỉnh sửa bài viết!', 'ok');
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
    }
  },

  async postFirstCommentNow(id) {
    const fcText = document.getElementById(`fp-fc-${id}`)?.value?.trim() || '';
    this.setBanner('💬 Đang thả Bình luận đầu tiên lên bài viết Facebook...', 'info');
    try {
      const res = await fetch(`/api/fanpage-ai/posts/${encodeURIComponent(id)}/first-comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ first_comment: fcText })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Không thả được bình luận đầu tiên');
      this.setBanner('✅ Đã thả Bình luận đầu tiên lên bài viết Facebook thành công!', 'ok');
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ Lỗi thả bình luận đầu tiên: ' + this.esc(err.message), 'err');
      await this.loadOverview(true);
    }
  },

  async autoReplyCommentsNow() {
    const btn = document.getElementById('btn-fp-reply-cmts');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang quét bình luận...'; }
    this.setBanner('💬 AI đang quét bình luận mới trên các bài đã đăng và tự động trả lời...', 'info');
    try {
      const res = await fetch('/api/fanpage-ai/comments/auto-reply', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi quét bình luận');
      if (data.skipped) {
        this.setBanner(`⚠️ ${this.esc(data.reason || 'Chưa kết nối Fanpage Facebook để quét bình luận.')}`, 'warn');
      } else if (Array.isArray(data.errors) && data.errors.length > 0 && !data.replied) {
        this.setBanner(`❌ Facebook API báo lỗi khi quét/trả lời bình luận: ${this.esc(data.errors[0])}`, 'err');
      } else {
        const msg = data.replied > 0
          ? `✅ AI đã tự động trả lời ${data.replied} bình luận mới (quét ${data.checked_posts || 0} bài đã đăng)!`
          : `✅ Đã quét ${data.checked_posts || 0} bài đã đăng (tìm thấy ${data.total_comments || 0} bình luận) — chưa có bình luận mới của khách cần trả lời.`;
        this.setBanner(msg, 'ok');
      }
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '💬 Trả Lời Bình Luận'; }
    }
  },

  async regenerateImage(id) {
    const customPrompt = document.getElementById(`fp-img-prompt-${id}`)?.value?.trim() || '';
    this.setBanner('🎨 AI Designer đang vẽ lại ảnh quảng cáo mới theo Prompt (10–20 giây)...', 'info');
    try {
      const res = await fetch(`/api/fanpage-ai/posts/${encodeURIComponent(id)}/regenerate-image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_prompt: customPrompt })
      });
      const data = await this.parseJsonSafe(res);
      if (!res.ok) throw new Error(data.error || 'Lỗi tạo ảnh AI');
      this.setBanner('✅ AI Designer đã tạo xong ảnh mới!', 'ok');
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
    }
  },

  async generateVideo(id) {
    if (!confirm('Giao AI Video Producer (Gemini Omni Flash) tạo video quảng cáo 8 giây cho bài viết này? (Quá trình chạy nền khoảng 1–3 phút)')) return;
    const customPrompt = document.getElementById(`fp-vid-prompt-${id}`)?.value?.trim() || '';
    this.setBanner('🎬 AI Video Producer đã nhận lệnh tạo video 8s theo Prompt — hệ thống sẽ tự cập nhật video lên bài viết khi hoàn tất!', 'info');
    try {
      const res = await fetch(`/api/fanpage-ai/posts/${encodeURIComponent(id)}/generate-video`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ video_prompt: customPrompt, aspect_ratio: '16:9', duration_seconds: 8 })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi khởi tạo video AI');
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
    }
  },

  async approvePost(id, publishNow = false) {
    if (publishNow && !confirm('Xác nhận DUYỆT & ĐĂNG NGAY bài viết này lên Fanpage Facebook?')) return;
    await this.savePostEdits(id);
    const sched = document.getElementById(`fp-sched-${id}`)?.value || '';
    this.setBanner(publishNow ? '🚀 AI Publisher đang đăng bài lên Fanpage Facebook...' : '⏳ Đang duyệt & lên lịch tự đăng...', 'info');
    try {
      const targetChannelIds = this.getSelectedTargetChannelIds(id);
      const wpCat = document.getElementById(`fp-wp-cat-${id}`)?.value?.trim() || '';
      const res = await fetch(`/api/fanpage-ai/posts/${encodeURIComponent(id)}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publish_now: publishNow, scheduled_at: sched, target_channel_ids: targetChannelIds, wp_category_id: wpCat })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi duyệt bài');
      this.setBanner(
        publishNow
          ? `🚀 Đã đăng thành công lên ${data.published_pages || 1}/${data.total_pages || 1} Fanpage Facebook! (Post ID: ${this.esc(data.fb_post_id || '')})`
          : `✅ Đã duyệt bài! AI Publisher sẽ tự động đăng vào lúc ${this.esc((data.scheduled_at || '').replace('T', ' '))}.`,
        'ok'
      );
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
      await this.loadOverview(true);
    }
  },

  async rejectPost(id) {
    await fetch(`/api/fanpage-ai/posts/${encodeURIComponent(id)}/reject`, { method: 'POST' });
    this.setBanner('ℹ️ Đã chuyển bài viết sang mục Từ chối.', 'info');
    await this.loadOverview(true);
  },

  async deletePost(id) {
    if (!confirm('Xóa vĩnh viễn bài viết này?')) return;
    await fetch(`/api/fanpage-ai/posts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await this.loadOverview(true);
  },

  triggerUploadMedia(id) {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/png,image/jpeg,image/webp,video/mp4,video/quicktime';
    inp.onchange = async () => {
      const file = inp.files?.[0];
      if (!file) return;
      const sizeMb = (file.size / 1024 / 1024).toFixed(1);
      if (file.size > 200 * 1024 * 1024) {
        this.setBanner(`❌ File "${this.esc(file.name)}" (${sizeMb} MB) vượt quá giới hạn 200MB!`, 'err');
        return;
      }
      this.setBanner(`⏳ Đang tải "${this.esc(file.name)}" (${sizeMb} MB) lên bài viết...`, 'info');
      try {
        const res = await fetch(`/api/fanpage-ai/posts/${encodeURIComponent(id)}/upload-media`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-File-Name': encodeURIComponent(file.name)
          },
          body: file
        });
        const rawText = await res.text();
        let data = {};
        try { data = JSON.parse(rawText); } catch (_) {
          if (res.status === 413) {
            throw new Error(`File quá lớn (${sizeMb} MB) bị chặn giới hạn dung lượng (HTTP 413). Nếu dùng Cloudflare/Nginx, hãy nén video xuống dưới 50–100MB!`);
          }
          throw new Error(`Máy chủ trả về phản hồi không hợp lệ (HTTP ${res.status}). Hãy đảm bảo đã khởi động lại server (npm start)!`);
        }
        if (!res.ok) throw new Error(data.error || `Tải file thất bại (HTTP ${res.status})`);
        const where = data.storage === 'GOOGLE_DRIVE' ? 'lên Google Drive' : 'vào bài viết';
        this.setBanner(`✅ Đã tải ${data.media_type === 'VIDEO' ? 'video' : 'ảnh'} "${this.esc(file.name)}" (${sizeMb} MB) ${where}!`, 'ok');
        await this.loadOverview(true);
      } catch (err) {
        this.setBanner('❌ ' + this.esc(err.message), 'err');
      }
    };
    inp.click();
  },

  async attachDriveLink(id) {
    const url = prompt('Dán link Google Drive (ảnh hoặc video đã mở quyền "Bất kỳ ai có đường liên kết"):');
    if (!url || !url.trim()) return;
    const isVideo = confirm('Đây là VIDEO?\n• Bấm OK nếu là VIDEO (MP4/MOV trên Drive)\n• Bấm Cancel (Hủy) nếu là ẢNH (PNG/JPG)');
    this.setBanner('⏳ Đang gắn link Google Drive vào bài viết...', 'info');
    try {
      const res = await fetch(`/api/fanpage-ai/posts/${encodeURIComponent(id)}/attach-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim(), media_type: isVideo ? 'VIDEO' : 'IMAGE' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi gắn link');
      this.setBanner(`✅ Đã gắn link ${isVideo ? 'video' : 'ảnh'} Google Drive vào bài viết!`, 'ok');
      await this.loadOverview(true);
    } catch (err) {
      this.setBanner('❌ ' + this.esc(err.message), 'err');
    }
  },

  appendContactFooter(id) {
    const footer = (document.getElementById('fp-cfg-contact-footer')?.value || this.contactFooterCache || '').trim();
    if (!footer) {
      this.toggleConfigPanel();
      this.setBanner('ℹ️ Chưa có thông tin liên hệ cố định — hãy nhập và lưu ở khung trên.', 'warn');
      return;
    }
    const ta = document.getElementById(`fp-content-${id}`);
    if (!ta) return;
    if (ta.value.includes(footer)) {
      this.setBanner('ℹ️ Bài viết này đã có sẵn khối thông tin liên hệ cố định rồi.', 'info');
      return;
    }
    ta.value = `${ta.value.trim()}\n\n${footer}`;
    this.savePostEdits(id);
  }
};
