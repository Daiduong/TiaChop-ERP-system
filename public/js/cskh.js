// public/js/cskh.js - Giao diện CSKH đa kênh & Trợ lý AI (tối ưu tốc độ, thân thiện & dễ dùng)
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toDate = s => (s ? new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + 'Z') : null);
  const hhmm = s => { const d = toDate(s); return d ? d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : ''; };
  const dayKey = s => {
    const d = toDate(s);
    if (!d) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const dayLabel = key => {
    if (!key) return '';
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const yestDate = new Date(now.getTime() - 86400000);
    const yesterday = `${yestDate.getFullYear()}-${String(yestDate.getMonth() + 1).padStart(2, '0')}-${String(yestDate.getDate()).padStart(2, '0')}`;
    if (key === today) return 'Hôm nay';
    if (key === yesterday) return 'Hôm qua';
    return key.split('-').reverse().join('/');
  };
  const linkifyEscaped = text => esc(text).replace(
    /(https?:\/\/[^\s<>"']+)/gi,
    '<a href="$1" target="_blank" rel="noopener" style="color:inherit; text-decoration:underline; font-weight:600;">$1</a>'
  );

  const ORDER_ST_VN = {
    PENDING_REVIEW: 'Chờ duyệt', ORDER_CONFIRMED: 'Đã xác nhận', IN_PRODUCTION: 'Đang in',
    PRODUCED: 'Đã có hàng', DELIVERING: 'Đang giao', DELIVERED: 'Đã giao', COMPLETED: 'Hoàn tất'
  };

  Object.assign(App, {
    stateCSKH: {
      conversations: [], currentConvId: null, currentConv: null, currentMessages: [],
      quoteRequests: [], quoteFilterMode: 'ACTIVE', activeQuoteRequest: null, lastRenderedQuoteKey: null,
      filterPlatform: 'ALL', filterChannelId: 'ALL', searchQuery: '', latestAiExtracted: null,
      aiCache: {}, // { [convId]: { lastMsgId, resp } } - tránh gọi AI lặp lại khi chuyển qua lại giữa các chat
      pollingTimer: null, searchTimer: null, toastTimer: null, lastChannelCheckAt: 0
    },

    async cskhFetch(url, opts) {
      const res = await fetch(url, opts);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Lỗi ${res.status}`);
      return data;
    },

    showCSKHToast(msg, type = 'info') {
      const el = document.getElementById('cskh-toast');
      if (!el) return;
      const styles = {
        ok: 'background:rgba(34,197,94,0.14); border:1px solid rgba(34,197,94,0.4); color:#4ade80;',
        warn: 'background:rgba(245,158,11,0.14); border:1px solid rgba(245,158,11,0.4); color:#fbbf24;',
        err: 'background:rgba(244,63,94,0.14); border:1px solid rgba(244,63,94,0.4); color:#fb7185;',
        info: 'background:rgba(14,165,233,0.14); border:1px solid rgba(56,189,248,0.4); color:#38bdf8;'
      };
      el.setAttribute('style', `display:block; font-size:11.5px; padding:6px 8px; border-radius:6px; margin-bottom:8px; ${styles[type] || styles.info}`);
      el.textContent = msg;
      clearTimeout(this.stateCSKH.toastTimer);
      this.stateCSKH.toastTimer = setTimeout(() => { el.style.display = 'none'; }, 4200);
    },

    async loadCSKHConversations(isBackground = false) {
      const S = this.stateCSKH;
      try {
        if (!isBackground && !S.initialSynced) {
          S.initialSynced = true;
          this.syncFacebookMessages(false);
        }
        const platformParam = S.filterPlatform === 'UNREAD' ? 'ALL' : S.filterPlatform;
        let url = `/api/cskh/conversations?platform=${encodeURIComponent(platformParam)}`;
        if (S.filterPlatform === 'UNREAD') url += '&unread_only=1';
        if (S.filterChannelId && S.filterChannelId !== 'ALL') url += `&channel_id=${encodeURIComponent(S.filterChannelId)}`;
        if (S.searchQuery) url += `&q=${encodeURIComponent(S.searchQuery)}`;
        S.conversations = await this.cskhFetch(url);
        if (S.currentConvId) {
          S.currentConv = S.conversations.find(c => c.id === S.currentConvId) || S.currentConv;
          this.updateCSKHAIPauseButton(S.currentConv);
          if (!S.latestAiExtracted) this.refreshCskhVatLabel(S.currentConv);
        }
        this.renderCSKHConversations();
        this.updateCSKHBadge();
        if (!isBackground) this.loadCSKHQuoteRequests(false);

        // Chỉ kiểm tra trạng thái kênh FB + Zalo lúc mới mở hoặc sau mỗi 60 giây (không spam mỗi 4 giây)
        if (!isBackground || Date.now() - S.lastChannelCheckAt > 60000) {
          this.refreshCSKHChannelBadge();
        }

        if (!S.currentConvId && S.conversations.length && !isBackground) {
          this.selectCSKHConversation(S.conversations[0].id);
        }
        this.startCSKHPolling();
      } catch (err) {
        if (!isBackground) console.error('Lỗi tải hội thoại CSKH:', err.message);
      }
    },

    async syncFacebookMessages(manual = true) {
      const btn = document.getElementById('btn-cskh-sync-fb');
      if (manual && btn) { btn.disabled = true; btn.textContent = '⏳ Đang đồng bộ...'; }
      try {
        const r = await this.cskhFetch('/api/cskh/sync/facebook', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ force: manual })
        });
        if (!r.skipped && (r.new_messages > 0 || manual)) {
          await this.loadCSKHConversations(true);
          if (this.stateCSKH.currentConvId) await this.refreshCurrentCSKHMessages();
        }
        if (manual) {
          this.showCSKHToast(`✅ Đã đồng bộ FB: ${r.synced_conversations || 0} hội thoại • ${r.new_messages || 0} tin mới`, 'ok');
        }
      } catch (err) {
        if (manual) this.showCSKHToast('❌ Đồng bộ FB: ' + err.message, 'err');
      } finally {
        if (manual && btn) { btn.disabled = false; btn.textContent = '🔄 Đồng bộ tin mới'; }
      }
    },

    startCSKHPolling() {
      const S = this.stateCSKH;
      if (S.pollingTimer) return;
      S.pollTick = 0;
      S.pollingTimer = setInterval(() => {
        if (document.hidden || this.state.activeTab !== 'cskh') return;
        S.pollTick++;
        if (S.pollTick % 3 === 0) this.syncFacebookMessages(false);
        this.loadCSKHConversations(true);
        this.refreshCurrentCSKHMessages();
        this.loadCSKHQuoteRequests(true);
      }, 5000);
    },

    updateCSKHBadge() {
      const total = this.stateCSKH.conversations.reduce((s, c) => s + (c.unread_count || 0), 0);
      const el = document.getElementById('badge-cskh-count');
      if (!el) return;
      el.textContent = total;
      el.style.display = total > 0 ? 'inline-block' : 'none';
    },

    async refreshCSKHChannelBadge() {
      const el = document.getElementById('cskh-channel-status-badge');
      if (!el) return;
      this.stateCSKH.lastChannelCheckAt = Date.now();
      try {
        const [channels, zalo] = await Promise.all([
          this.cskhFetch('/api/cskh/channels').catch(() => []),
          this.cskhFetch('/api/cskh/zalo/status').catch(() => ({ connected: false }))
        ]);
        const fbPages = (channels || []).filter(c => c.platform === 'FACEBOOK' && c.connected);
        const fbOk = fbPages.length > 0;
        const zaloOk = !!zalo?.connected;
        const fbLabel = fbPages.length > 1 ? `FB (${fbPages.length} Page)` : 'FB';
        el.textContent = `${fbOk ? '🟢' : '⚪'} ${fbLabel} • ${zaloOk ? '🟢' : '⚪'} Zalo`;
        const anyOk = fbOk || zaloOk;
        el.style.background = anyOk ? 'rgba(34,197,94,0.16)' : 'rgba(244,63,94,0.16)';
        el.style.color = anyOk ? '#4ade80' : '#fb7185';
        el.title = `Facebook: ${fbOk ? fbPages.map(p => p.name).join(', ') : 'Chưa kết nối'} | Zalo Cá Nhân: ${zaloOk ? 'Đã kết nối' : 'Chưa kết nối'}`;

        const sel = document.getElementById('cskh-channel-filter');
        if (sel) {
          if (fbPages.length > 1) {
            const cur = this.stateCSKH.filterChannelId || 'ALL';
            sel.style.display = 'block';
            sel.innerHTML = `<option value="ALL">📘 Tất cả ${fbPages.length} Fanpage Facebook</option>` +
              fbPages.map(p => `<option value="${esc(p.id)}" ${cur === p.id ? 'selected' : ''}>📘 ${esc(p.name)}</option>`).join('');
          } else {
            sel.style.display = 'none';
            this.stateCSKH.filterChannelId = 'ALL';
          }
        }
      } catch (_) {}
    },

    async refreshCurrentCSKHMessages() {
      const S = this.stateCSKH;
      if (!S.currentConvId) return;
      try {
        const msgs = await this.cskhFetch(`/api/cskh/conversations/${S.currentConvId}/messages`);
        const last = m => m.length ? m[m.length - 1].id : null;
        if (msgs.length !== S.currentMessages.length || last(msgs) !== last(S.currentMessages)) {
          S.currentMessages = msgs;
          this.renderCSKHMessages();
        }
      } catch (_) {}
    },

    renderCSKHConversations() {
      const S = this.stateCSKH;
      const listEl = document.getElementById('cskh-conv-list');
      const countEl = document.getElementById('cskh-conv-count');
      if (!listEl) return;
      if (countEl) countEl.textContent = S.conversations.length;

      if (!S.conversations.length) {
        const emptyMsg = S.filterPlatform === 'UNREAD'
          ? '🎉 Tuyệt vời! Không còn hội thoại nào chưa đọc.'
          : 'Chưa có cuộc hội thoại nào khớp bộ lọc.';
        listEl.innerHTML = `<div style="text-align:center; padding:30px 10px; color:var(--text-muted); font-size:12px;">${emptyMsg}</div>`;
        return;
      }

      listEl.innerHTML = S.conversations.map(c => {
        const sel = c.id === S.currentConvId;
        const unread = (c.unread_count || 0) > 0;
        const isPendingPrice = c.pending_quote_status === 'PENDING_PRICE';
        const isSendFailed = c.pending_quote_status === 'SEND_FAILED';
        const isPaused = c.ai_paused === 1 || c.ai_paused === true;
        const isGroup = String(c.sender_id || '').startsWith('grp_') || c.tags === 'GROUP';
        const icon = c.platform === 'FACEBOOK' ? '🔵' : (c.platform === 'ZALO' ? (isGroup ? '👥' : '💬') : '🌐');
        const avatarBg = c.platform === 'ZALO' ? '#0284c7' : '#2563eb';
        const bgColor = sel
          ? 'rgba(2,132,199,0.16)'
          : (isPendingPrice ? 'rgba(245,158,11,0.09)' : (isSendFailed ? 'rgba(244,63,94,0.09)' : (unread ? 'rgba(244,63,94,0.06)' : 'var(--bg-card-secondary)')));
        const borderColor = sel
          ? 'var(--primary)'
          : (isPendingPrice ? 'rgba(245,158,11,0.48)' : (isSendFailed ? 'rgba(244,63,94,0.48)' : (unread ? 'rgba(244,63,94,0.3)' : 'transparent')));
        const quoteBadgeHtml = isPendingPrice
          ? `<span class="cskh-quote-badge" style="display:inline-block; font-size:10px; font-weight:700; padding:1px 6px; border-radius:999px; background:rgba(245,158,11,0.2); color:#fbbf24; border:1px solid rgba(245,158,11,0.45); margin-top:3px;">⏳ Chờ báo giá${c.pending_quote_code ? ' #' + esc(c.pending_quote_code) : ''}</span>`
          : (isSendFailed
            ? `<span class="cskh-quote-badge" style="display:inline-block; font-size:10px; font-weight:700; padding:1px 6px; border-radius:999px; background:rgba(244,63,94,0.2); color:#fb7185; border:1px solid rgba(244,63,94,0.45); margin-top:3px;">⚠️ Gửi lỗi${c.pending_quote_code ? ' #' + esc(c.pending_quote_code) : ''}</span>`
            : '');
        const pausedBadgeHtml = isPaused
          ? `<span style="display:inline-block; font-size:10px; padding:1px 6px; border-radius:999px; background:rgba(148,163,184,0.18); color:var(--text-muted); margin-top:3px; margin-left:3px;">⏸ AI tắt</span>`
          : '';
        return `
          <div data-conv="${esc(c.id)}" class="cskh-conv-item"
            style="padding:9px 10px; border-radius:8px; cursor:pointer; display:flex; gap:9px; align-items:center;
                   background:${bgColor};
                   border:1px solid ${borderColor}; transition:background 0.15s;">
            <div style="width:36px; height:36px; border-radius:50%; background:${avatarBg}; color:#fff; display:flex; align-items:center; justify-content:center; font-weight:700; flex-shrink:0;">
              ${esc((c.sender_name || 'K').charAt(0).toUpperCase())}
            </div>
            <div style="flex:1; min-width:0;">
              <div style="display:flex; justify-content:space-between; gap:6px; align-items:center;">
                <span style="font-weight:${unread || isPendingPrice ? '800' : '600'}; font-size:13px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                  ${icon} ${esc(c.sender_name || 'Khách vãng lai')}
                </span>
                <span style="font-size:10.5px; color:var(--text-muted); flex-shrink:0;">${hhmm(c.last_message_at)}</span>
              </div>
              <div style="font-size:11.8px; color:${unread ? 'var(--text-main)' : 'var(--text-muted)'}; font-weight:${unread ? '600' : '400'}; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; margin-top:2px;">
                ${c.customer_id ? '<span style="color:#4ade80;">✓ </span>' : ''}${esc(c.last_message || '')}
              </div>
              ${quoteBadgeHtml || pausedBadgeHtml ? `<div style="display:flex; flex-wrap:wrap; align-items:center;">${quoteBadgeHtml}${pausedBadgeHtml}</div>` : ''}
              ${c.platform === 'FACEBOOK' && c.channel_name ? `<div style="font-size:10px; color:#38bdf8; margin-top:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">📘 ${esc(c.channel_name)}</div>` : ''}
            </div>
            ${unread ? `<span style="background:var(--accent-rose); color:#fff; font-size:10px; font-weight:800; border-radius:10px; padding:2px 6px; flex-shrink:0;">${c.unread_count}</span>` : ''}
          </div>`;
      }).join('');

      listEl.querySelectorAll('.cskh-conv-item').forEach(el =>
        el.addEventListener('click', () => this.selectCSKHConversation(el.dataset.conv)));
    },

    updateCSKHAIPauseButton(conv) {
      const btn = document.getElementById('btn-cskh-ai-pause');
      if (!btn || !conv) return;
      const paused = conv.ai_paused === 1 || conv.ai_paused === true;
      btn.textContent = paused ? '▶️ Bật lại AI' : '⏸️ Tạm dừng AI';
      btn.style.borderColor = paused ? 'rgba(245,158,11,0.55)' : '';
      btn.style.color = paused ? '#fbbf24' : '';
      btn.title = paused
        ? 'AI tự động đang tạm dừng cho hội thoại này — bấm để bật lại'
        : 'Tạm dừng AI tự động chào & hỏi thông tin cho hội thoại này';
    },

    async toggleCSKHAIPause() {
      const S = this.stateCSKH;
      if (!S.currentConvId || !S.currentConv) return;
      const nextPaused = !(S.currentConv.ai_paused === 1 || S.currentConv.ai_paused === true);
      const btn = document.getElementById('btn-cskh-ai-pause');
      if (btn) btn.disabled = true;
      try {
        await this.cskhFetch(`/api/cskh/conversations/${encodeURIComponent(S.currentConvId)}/ai-pause`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paused: nextPaused })
        });
        S.currentConv.ai_paused = nextPaused ? 1 : 0;
        const inList = S.conversations.find(c => c.id === S.currentConvId);
        if (inList) inList.ai_paused = S.currentConv.ai_paused;
        this.updateCSKHAIPauseButton(S.currentConv);
        this.renderCSKHConversations();
        this.showCSKHToast(nextPaused ? '⏸️ Đã tạm dừng AI tự động cho hội thoại này.' : '▶️ Đã bật lại AI tự động cho hội thoại này.', 'info');
      } catch (err) {
        this.showCSKHToast('❌ ' + err.message, 'err');
      } finally {
        if (btn) btn.disabled = false;
      }
    },

    async loadCSKHQuoteRequests(isBackground = false) {
      const S = this.stateCSKH;
      try {
        const rows = await this.cskhFetch('/api/cskh/quote-requests?status=ALL');
        S.quoteRequests = Array.isArray(rows) ? rows : [];
        this.renderCSKHQuoteRequestsPanel();
        this.renderActiveCSKHQuotePanel(isBackground);
      } catch (err) {
        if (!isBackground) console.error('Lỗi tải danh sách yêu cầu báo giá:', err.message);
      }
    },

    toggleCSKHQuoteFilter(mode) {
      this.stateCSKH.quoteFilterMode = mode === 'ALL' ? 'ALL' : 'ACTIVE';
      const btnActive = document.getElementById('btn-cskh-qr-filter-active');
      const btnAll = document.getElementById('btn-cskh-qr-filter-all');
      if (btnActive && btnAll) {
        btnActive.className = `btn btn-sm ${this.stateCSKH.quoteFilterMode === 'ACTIVE' ? 'btn-primary' : 'btn-secondary'}`;
        btnAll.className = `btn btn-sm ${this.stateCSKH.quoteFilterMode === 'ALL' ? 'btn-primary' : 'btn-secondary'}`;
      }
      this.renderCSKHQuoteRequestsPanel();
    },

    renderCSKHQuoteRequestsPanel() {
      const S = this.stateCSKH;
      const panel = document.getElementById('cskh-pending-quotes-panel');
      const countEl = document.getElementById('cskh-pending-quotes-count');
      const listEl = document.getElementById('cskh-pending-quotes-list');
      if (!panel || !listEl) return;

      const rows = S.quoteRequests || [];
      const pendingRows = rows.filter(q => q.status === 'PENDING_PRICE' || q.status === 'SEND_FAILED');
      if (countEl) countEl.textContent = pendingRows.length;

      const displayed = S.quoteFilterMode === 'ALL'
        ? rows.filter(q => ['PENDING_PRICE', 'SEND_FAILED', 'COLLECTING', 'QUOTED'].includes(q.status)).slice(0, 20)
        : pendingRows;

      if (displayed.length === 0 && S.quoteFilterMode === 'ACTIVE') {
        panel.style.display = 'none';
        listEl.innerHTML = '';
        return;
      }

      panel.style.display = 'block';
      if (displayed.length === 0) {
        listEl.innerHTML = '<div style="font-size:12px; color:var(--text-muted); padding:4px 2px;">Chưa có yêu cầu báo giá nào.</div>';
        return;
      }

      const stBadge = q => {
        if (q.status === 'PENDING_PRICE') return '<span style="color:#fbbf24; font-weight:700;">⏳ Chờ báo giá</span>';
        if (q.status === 'SEND_FAILED') return '<span style="color:#fb7185; font-weight:700;">⚠️ Gửi lỗi</span>';
        if (q.status === 'COLLECTING') return '<span style="color:#38bdf8; font-weight:700;">🔍 Đang hỏi</span>';
        if (q.status === 'QUOTED') return `<span style="color:#4ade80; font-weight:700;">✅ ${this.formatCurrency(q.admin_price || 0)}</span>`;
        return esc(q.status);
      };

      listEl.innerHTML = displayed.map(q => {
        const icon = q.platform === 'ZALO' ? '💬' : '🔵';
        const active = q.conversation_id === S.currentConvId;
        const borderCol = active
          ? 'var(--primary)'
          : (q.status === 'SEND_FAILED' ? 'rgba(244,63,94,0.45)' : (q.status === 'PENDING_PRICE' ? 'rgba(245,158,11,0.45)' : 'var(--border-subtle)'));
        return `
          <div class="cskh-pending-quote-card" data-quote-id="${esc(q.id)}" data-conv-id="${esc(q.conversation_id)}"
            style="min-width:230px; max-width:290px; flex-shrink:0; padding:8px 10px; border-radius:8px; cursor:pointer;
                   background:${active ? 'rgba(2,132,199,0.16)' : 'var(--bg-card)'}; border:1px solid ${borderCol};">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; font-size:11px; margin-bottom:3px;">
              <strong style="color:var(--primary-light);">#${esc(q.quote_code || q.id)}</strong>
              ${stBadge(q)}
            </div>
            <div style="font-size:12px; font-weight:700; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
              ${icon} ${esc(q.sender_name || 'Khách hàng')} — ${esc(q.product_name || 'Ấn phẩm in')}
            </div>
            <div style="font-size:11px; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; margin-top:2px;">
              ${esc(q.specs_summary || '')}
            </div>
          </div>`;
      }).join('');

      listEl.querySelectorAll('.cskh-pending-quote-card').forEach(card => {
        card.addEventListener('click', () => this.selectCSKHQuoteRequest(card.dataset.quoteId, card.dataset.convId));
      });
    },

    async selectCSKHQuoteRequest(quoteId, convId) {
      const S = this.stateCSKH;
      if (!convId) return;
      if (!S.conversations.some(c => c.id === convId)) {
        S.filterPlatform = 'ALL';
        S.filterChannelId = 'ALL';
        S.searchQuery = '';
        const searchEl = document.getElementById('cskh-search-input');
        if (searchEl) searchEl.value = '';
        document.querySelectorAll('.cskh-filter-btn').forEach(b => b.classList.toggle('active', b.dataset.filter === 'ALL'));
        await this.loadCSKHConversations(true);
      }
      await this.selectCSKHConversation(convId);
      if (this.state.currentRole === 'ADMIN') {
        const priceEl = document.getElementById('cskh-aq-price');
        if (priceEl) priceEl.focus();
      }
    },

    parseCSKHPriceInput(raw) {
      if (typeof raw === 'number') {
        return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
      }
      const str = String(raw ?? '').trim();
      if (!str) return 0;

      const pipeIdx = str.indexOf('|');
      const pricePart = (pipeIdx >= 0 ? str.slice(0, pipeIdx) : str).trim();
      if (!pricePart) return 0;

      const m = pricePart.match(/^([+-]?\d[\d.,]*)\s*(k|ngàn|nghìn|tr|triệu|trieu|củ|đ|đồng|vnd|vnđ)?(?=$|\s|[|,;])/iu);
      if (!m) return 0;

      const numStr = m[1].trim();
      if (!numStr || /^-/.test(numStr)) return 0;
      const clean = numStr.replace(/^\+/, '');
      if (!/^\d[\d.,]*$/.test(clean)) return 0;

      const unitToken = (m[2] || '').toLowerCase();
      let multType = null;
      let multiplier = 1;
      if (unitToken === 'k' || unitToken === 'ngàn' || unitToken === 'nghìn') {
        multType = 'k';
        multiplier = 1000;
      } else if (unitToken === 'tr' || unitToken === 'triệu' || unitToken === 'trieu' || unitToken === 'củ') {
        multType = 'tr';
        multiplier = 1000000;
      }

      let base = null;
      if (multType) {
        if (/^\d{1,3}(?:\.\d{3})+$/.test(clean) && !/,/.test(clean) && multType === 'k') {
          base = Number(clean.replace(/\./g, ''));
        } else if (/^\d{1,3}(?:,\d{3})+$/.test(clean) && !/\./.test(clean) && multType === 'k') {
          base = Number(clean.replace(/,/g, ''));
        } else {
          const normalized = clean.replace(/,/g, '.');
          if ((normalized.match(/\./g) || []).length > 1) return 0;
          base = Number(normalized);
        }
      } else if (/^\d{1,3}(?:\.\d{3})+$/.test(clean)) {
        base = Number(clean.replace(/\./g, ''));
      } else if (/^\d{1,3}(?:,\d{3})+$/.test(clean)) {
        base = Number(clean.replace(/,/g, ''));
      } else if (/[.,]/.test(clean)) {
        const normalized = clean.replace(/,/g, '.');
        if ((normalized.match(/\./g) || []).length > 1) return 0;
        base = Number(normalized);
      } else {
        base = Number(clean);
      }

      if (!Number.isFinite(base) || base <= 0) return 0;
      const finalPrice = Math.round(base * multiplier);
      return Number.isFinite(finalPrice) && finalPrice > 0 ? finalPrice : 0;
    },

    previewCSKHAdminPrice() {
      const inputEl = document.getElementById('cskh-aq-price');
      const prevEl = document.getElementById('cskh-aq-price-preview');
      if (!inputEl || !prevEl) return;
      const val = this.parseCSKHPriceInput(inputEl.value);
      prevEl.textContent = val > 0 ? `= ${this.formatCurrency(val)}` : '';
    },

    renderActiveCSKHQuotePanel(preserveInputs = false) {
      const S = this.stateCSKH;
      const panel = document.getElementById('cskh-active-quote-panel');
      if (!panel) return;
      if (!S.currentConvId) {
        panel.style.display = 'none';
        S.activeQuoteRequest = null;
        S.lastRenderedQuoteKey = null;
        return;
      }

      const convQuotes = (S.quoteRequests || []).filter(q => q.conversation_id === S.currentConvId);
      const activeQ = convQuotes.find(q => q.status === 'PENDING_PRICE' || q.status === 'SEND_FAILED')
        || convQuotes.find(q => q.status === 'COLLECTING');

      if (!activeQ) {
        panel.style.display = 'none';
        S.activeQuoteRequest = null;
        S.lastRenderedQuoteKey = null;
        return;
      }

      S.activeQuoteRequest = activeQ;
      panel.style.display = 'block';

      const codeEl = document.getElementById('cskh-aq-code');
      const statusEl = document.getElementById('cskh-aq-status');
      const prodEl = document.getElementById('cskh-aq-product');
      const specsEl = document.getElementById('cskh-aq-specs');
      const errEl = document.getElementById('cskh-aq-error');
      const adminForm = document.getElementById('cskh-aq-admin-form');
      const salesReadonly = document.getElementById('cskh-aq-sales-readonly');

      if (codeEl) codeEl.textContent = `#${activeQ.quote_code || activeQ.id}`;
      if (statusEl) {
        if (activeQ.status === 'PENDING_PRICE') {
          statusEl.textContent = '⏳ Chờ Admin báo giá';
          statusEl.style.background = 'rgba(245,158,11,0.2)';
          statusEl.style.color = '#fbbf24';
        } else if (activeQ.status === 'SEND_FAILED') {
          statusEl.textContent = '⚠️ Gửi khách lỗi — thử lại';
          statusEl.style.background = 'rgba(244,63,94,0.2)';
          statusEl.style.color = '#fb7185';
        } else {
          statusEl.textContent = '🔍 Đang thu thập thông tin';
          statusEl.style.background = 'rgba(56,189,248,0.2)';
          statusEl.style.color = '#38bdf8';
        }
      }
      if (prodEl) prodEl.textContent = activeQ.product_name || 'Yêu cầu báo giá in ấn';

      let specsDisplay = activeQ.specs_summary || '';
      if (!specsDisplay && activeQ.extracted) {
        const ext = activeQ.extracted;
        const parts = [];
        if (ext.width_mm > 0 && ext.height_mm > 0) parts.push(`Kích thước: ${ext.width_mm}×${ext.height_mm}mm`);
        if (ext.quantity > 0) parts.push(`Số lượng: ${this.formatNumber(ext.quantity)} ${ext.unit || 'cái'}`);
        if (ext.specs) parts.push(`Quy cách: ${ext.specs}`);
        specsDisplay = parts.join('\n');
      }
      if (activeQ.status === 'COLLECTING' && Array.isArray(activeQ.missing_info) && activeQ.missing_info.length) {
        specsDisplay = `${specsDisplay ? specsDisplay + '\n' : ''}Còn thiếu: ${activeQ.missing_info.join(', ')}`;
      }
      if (specsEl) specsEl.textContent = specsDisplay || 'Chưa có tóm tắt thông số.';

      if (errEl) {
        if (activeQ.status === 'SEND_FAILED' && activeQ.send_error) {
          errEl.style.display = 'block';
          errEl.textContent = `Lỗi gửi tin trước đó: ${activeQ.send_error}`;
        } else {
          errEl.style.display = 'none';
          errEl.textContent = '';
        }
      }

      const isAdmin = this.state.currentRole === 'ADMIN';
      if (adminForm) adminForm.style.display = isAdmin ? 'block' : 'none';
      if (salesReadonly) {
        salesReadonly.style.display = isAdmin ? 'none' : 'block';
        salesReadonly.textContent = activeQ.status === 'COLLECTING'
          ? '🤖 AI đang hỏi thêm thông tin khách hàng'
          : '⏳ Đang chờ Admin báo giá';
      }

      const renderKey = `${activeQ.id}:${activeQ.status}`;
      if (!preserveInputs || S.lastRenderedQuoteKey !== renderKey) {
        S.lastRenderedQuoteKey = renderKey;
        const priceEl = document.getElementById('cskh-aq-price');
        const noteEl = document.getElementById('cskh-aq-note');
        const msgEl = document.getElementById('cskh-aq-custom-msg');
        const prevEl = document.getElementById('cskh-aq-price-preview');
        if (priceEl) priceEl.value = activeQ.admin_price > 0 ? String(Math.round(activeQ.admin_price)) : '';
        if (noteEl) noteEl.value = activeQ.admin_note || '';
        if (msgEl) msgEl.value = '';
        if (prevEl) prevEl.textContent = activeQ.admin_price > 0 ? `= ${this.formatCurrency(activeQ.admin_price)}` : '';
      }
    },

    async submitCSKHQuotePrice() {
      const S = this.stateCSKH;
      const q = S.activeQuoteRequest;
      if (!q || !q.id) return;
      const rawPrice = document.getElementById('cskh-aq-price')?.value?.trim() || '';
      const adminNote = document.getElementById('cskh-aq-note')?.value?.trim() || '';
      const customMsg = document.getElementById('cskh-aq-custom-msg')?.value?.trim() || '';

      const parsed = this.parseCSKHPriceInput(rawPrice);
      if (!rawPrice || parsed <= 0) {
        this.showCSKHToast('⚠️ Vui lòng nhập giá báo hợp lệ (> 0 đ), VD: 550000 hoặc 550k.', 'warn');
        document.getElementById('cskh-aq-price')?.focus();
        return;
      }

      const btn = document.getElementById('btn-cskh-aq-submit');
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang gửi...'; }
      try {
        const resp = await this.cskhFetch(`/api/cskh/quote-requests/${encodeURIComponent(q.id)}/quote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            admin_price: rawPrice,
            admin_note: adminNote,
            custom_message: customMsg
          })
        });
        if (resp.warning || resp.delivered === false) {
          this.showCSKHToast(`⚠ Đã lưu giá nhưng gửi khách bị lỗi: ${resp.warning || 'Không gửi được'}`, 'warn');
        } else {
          this.showCSKHToast(`✅ Đã gửi báo giá #${q.quote_code || ''} (${this.formatCurrency(parsed)}) cho khách!`, 'ok');
        }
        S.lastRenderedQuoteKey = null;
        if (S.currentConvId) {
          S.currentMessages = await this.cskhFetch(`/api/cskh/conversations/${S.currentConvId}/messages`);
          this.renderCSKHMessages(true);
        }
        await Promise.all([this.loadCSKHQuoteRequests(false), this.loadCSKHConversations(true)]);
      } catch (err) {
        this.showCSKHToast('❌ Lỗi gửi báo giá: ' + err.message, 'err');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '📨 Gửi báo giá cho khách'; }
      }
    },

    async cancelCSKHQuoteRequest() {
      const S = this.stateCSKH;
      const q = S.activeQuoteRequest;
      if (!q || !q.id) return;
      if (!confirm(`Hủy yêu cầu báo giá #${q.quote_code || q.id}?`)) return;
      const btn = document.getElementById('btn-cskh-aq-cancel');
      if (btn) btn.disabled = true;
      try {
        await this.cskhFetch(`/api/cskh/quote-requests/${encodeURIComponent(q.id)}/cancel`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        S.lastRenderedQuoteKey = null;
        this.showCSKHToast(`ℹ️ Đã hủy yêu cầu #${q.quote_code || ''}.`, 'info');
        await Promise.all([this.loadCSKHQuoteRequests(false), this.loadCSKHConversations(true)]);
      } catch (err) {
        this.showCSKHToast('❌ Lỗi hủy yêu cầu: ' + err.message, 'err');
      } finally {
        if (btn) btn.disabled = false;
      }
    },

    getCSKHResolvedVat(conv = this.stateCSKH.currentConv, aiData = null) {
      if (aiData && aiData.vat_rate !== undefined && aiData.vat_rate !== null && Number.isFinite(Number(aiData.vat_rate))) {
        return {
          vat_rate: Number(aiData.vat_rate),
          policy_id: aiData.vat_policy_id || null
        };
      }
      if (typeof this.resolveVatLocal === 'function') {
        return this.resolveVatLocal({ customerId: conv?.customer_id || '' });
      }
      return { vat_rate: 8, policy_id: null };
    },

    refreshCskhVatLabel(conv = this.stateCSKH.currentConv, aiData = null) {
      const resolved = this.getCSKHResolvedVat(conv, aiData);
      const rate = Number.isFinite(Number(resolved?.vat_rate)) ? Number(resolved.vat_rate) : 8;
      this.stateCSKH.activeVatRate = rate;
      this.stateCSKH.activeVatPolicyId = resolved?.policy_id || null;
      const lbl = document.getElementById('cskh-qr-vat-label');
      if (lbl) lbl.textContent = `VAT ${rate}%`;
      const chk = document.getElementById('cskh-qr-vat-chk');
      if (chk) {
        chk.checked = rate > 0;
        if (chk.dataset) chk.dataset.vatRate = String(rate);
      }
      return rate;
    },

    async selectCSKHConversation(convId) {
      const S = this.stateCSKH;
      S.currentConvId = convId;
      S.currentConv = S.conversations.find(c => c.id === convId) || null;
      S.latestAiExtracted = null;
      this.renderCSKHConversations();

      const conv = S.currentConv;
      const sendDraftBtn = document.getElementById('btn-send-ai-draft');
      const chName = conv?.platform === 'ZALO' ? 'Zalo' : 'Messenger';
      if (sendDraftBtn) sendDraftBtn.textContent = `📨 Gửi Qua ${chName}`;

      if (conv) {
        document.getElementById('cskh-current-name').textContent = conv.sender_name || 'Khách hàng';
        document.getElementById('cskh-current-avatar').textContent = (conv.sender_name || 'K').charAt(0).toUpperCase();
        document.getElementById('cskh-current-platform').textContent = `Kênh: ${conv.platform}${conv.channel_name ? ' (' + conv.channel_name + ')' : ''}${String(conv.sender_id || '').startsWith('grp_') ? ' (Nhóm Chat)' : ''}${conv.customer_name ? ' • KH ERP: ' + conv.customer_name : ''}`;
        document.getElementById('cskh-chat-actions').style.display = 'flex';
        document.getElementById('cskh-reply-box').style.display = 'block';
        this.updateCSKHAIPauseButton(conv);
        this.renderCSKHCustomerProfile(conv);
      }
      this.refreshCskhVatLabel(conv);
      this.renderCSKHQuoteRequestsPanel();
      this.renderActiveCSKHQuotePanel(false);

      // Khôi phục kết quả AI đã cache (nếu có) hoặc reset gọn gàng — KHÔNG spam gọi Gemini tự động mỗi lần click!
      const cached = S.aiCache[convId];
      if (cached) {
        this.applyAIResultToUI(cached.resp);
      } else {
        const box = document.getElementById('cskh-ai-analysis-text');
        const badge = document.getElementById('cskh-ai-source-badge');
        const draftBox = document.getElementById('cskh-ai-draft-box');
        const orderBtn = document.getElementById('btn-quick-create-order');
        if (badge) badge.textContent = '';
        if (box) box.innerHTML = 'Bấm nút <strong>"🤖 AI Đọc Chat &amp; Soạn Báo Giá Ngay"</strong> ở trên khi khách hỏi giá hoặc đặt in.';
        if (draftBox) draftBox.style.display = 'none';
        if (orderBtn) orderBtn.style.display = 'none';
      }

      try {
        if (window.innerWidth <= 900) this.switchCSKHMobilePane('chat');
        S.currentMessages = await this.cskhFetch(`/api/cskh/conversations/${convId}/messages`);
        this.renderCSKHMessages(true);
        this.loadCSKHConversations(true);
      } catch (err) {
        this.showCSKHToast('Lỗi tải tin nhắn: ' + err.message, 'err');
      }
    },

    async renderCSKHCustomerProfile(conv) {
      const profile = document.getElementById('cskh-customer-profile');
      if (!profile || !conv) return;

      if (conv.customer_id) {
        profile.innerHTML = `<div style="color:var(--text-muted);">⏳ Đang tải lịch sử đơn hàng...</div>`;
        try {
          const sum = await this.cskhFetch(`/api/cskh/conversations/${conv.id}/customer-summary`);
          if (!sum.linked) {
            this.renderCSKHUnlinkedProfile(conv);
            return;
          }
          const ordersHtml = (sum.recent_orders || []).map(o => `
            <div style="display:flex; justify-content:space-between; gap:6px; padding:5px 7px; border-radius:6px; background:rgba(15,23,42,0.35); margin-top:4px; font-size:11.5px;">
              <div>
                <strong style="color:var(--primary-light);">${esc(o.code)}</strong>
                <div style="font-size:10.5px; color:var(--text-muted);">${esc(ORDER_ST_VN[o.status] || o.status)}</div>
              </div>
              <div style="text-align:right;">
                <strong>${this.formatCurrency(o.total_selling)}</strong>
                <div style="font-size:10.5px; color:${o.remaining_amount > 0 ? '#fbbf24' : '#4ade80'};">
                  ${o.remaining_amount > 0 ? 'Nợ: ' + this.formatCurrency(o.remaining_amount) : 'Đã TT đủ'}
                </div>
              </div>
            </div>`).join('');

          const resolvedBank = sum.resolved_bank_account
            || (this.state.customers || []).find(c => c.id === (sum.customer?.id || conv.customer_id))?.resolved_bank_account
            || null;
          const bankSummaryHtml = resolvedBank && (resolvedBank.account_no || resolvedBank.bank_name)
            ? `<div style="margin-top:8px; padding:6px 8px; border-radius:6px; background:rgba(56,189,248,0.08); border:1px solid rgba(56,189,248,0.25); font-size:11.5px;">
                🏦 <strong>TK nhận TT:</strong> ${esc(resolvedBank.bank_name || '')} • <code>${esc(resolvedBank.account_no || '')}</code>
                <span class="badge ${resolvedBank.is_customer_specific ? 'badge-confirmed' : 'badge-draft'}" style="font-size:10px; margin-left:4px;">${resolvedBank.is_customer_specific ? 'Riêng KH' : 'Mặc định'}</span>
              </div>`
            : '';

          profile.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:6px;">
              <div>
                <strong style="color:var(--text-main); font-size:13px;">${esc(sum.customer.name)}</strong>
                <div style="font-size:11px; color:var(--text-muted);">Mã: ${esc(sum.customer.code || '')} • SĐT: ${esc(sum.customer.phone || 'Chưa có')}</div>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" style="padding:2px 6px; font-size:10.5px;" onclick="App.linkCSKHCustomer('')" title="Gỡ liên kết khách hàng">✕</button>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:6px; margin-top:8px;">
              <div style="background:rgba(14,165,233,0.1); border-radius:6px; padding:6px 8px;">
                <div style="font-size:10.5px; color:var(--text-muted);">Tổng đơn</div>
                <strong style="font-size:13px; color:var(--primary-light);">${sum.orders_count} đơn</strong>
              </div>
              <div style="background:${sum.total_debt > 0 ? 'rgba(244,63,94,0.12)' : 'rgba(34,197,94,0.12)'}; border-radius:6px; padding:6px 8px;">
                <div style="font-size:10.5px; color:var(--text-muted);">Công nợ hiện tại</div>
                <strong style="font-size:13px; color:${sum.total_debt > 0 ? '#fb7185' : '#4ade80'};">${this.formatCurrency(sum.total_debt)}</strong>
              </div>
            </div>
            ${bankSummaryHtml}
            ${ordersHtml ? `<div style="margin-top:8px;"><div style="font-size:11px; font-weight:700; color:var(--text-muted);">📦 3 đơn gần nhất:</div>${ordersHtml}</div>` : ''}
          `;
        } catch (_) {
          profile.innerHTML = `<strong>${esc(conv.customer_name || 'Đã liên kết')}</strong> (${esc(conv.customer_code || '')})`;
        }
      } else {
        this.renderCSKHUnlinkedProfile(conv);
      }
    },

    renderCSKHUnlinkedProfile(conv) {
      const profile = document.getElementById('cskh-customer-profile');
      if (!profile) return;
      const customers = this.state.customers || [];
      const opts = customers.slice(0, 200).map(c =>
        `<option value="${esc(c.id)}">${esc(c.name)}${c.phone ? ' (' + esc(c.phone) + ')' : ''}</option>`
      ).join('');
      profile.innerHTML = `
        <div style="margin-bottom:6px;">
          Khách vãng lai từ <strong>${esc(conv.platform)}</strong>.${conv.sender_phone ? `<br>SĐT: <strong>${esc(conv.sender_phone)}</strong>` : ''}
        </div>
        ${customers.length ? `
          <div style="display:flex; gap:5px; margin-bottom:6px;">
            <select id="cskh-link-cust-select" class="form-control form-control-sm" style="flex:1; font-size:11.5px;">
              <option value="">-- Chọn khách cũ để liên kết --</option>
              ${opts}
            </select>
            <button type="button" class="btn btn-primary btn-sm" style="padding:3px 8px; font-size:11.5px;" onclick="App.linkCSKHCustomer(document.getElementById('cskh-link-cust-select').value)">🔗 Gắn</button>
          </div>` : ''}
        <button class="btn btn-secondary btn-sm" style="width:100%;" onclick="App.saveCSKHAsCustomer()">+ Tạo Mới Khách Hàng ERP</button>
      `;
    },

    async linkCSKHCustomer(customerId) {
      const S = this.stateCSKH;
      if (!S.currentConvId) return;
      try {
        await this.cskhFetch(`/api/cskh/conversations/${S.currentConvId}/link-customer`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ customer_id: customerId || null })
        });
        await this.loadCSKHConversations(true);
        S.currentConv = S.conversations.find(c => c.id === S.currentConvId) || S.currentConv;
        if (S.currentConv) this.renderCSKHCustomerProfile(S.currentConv);
        this.refreshCskhVatLabel(S.currentConv);
        this.showCSKHToast(customerId ? '✅ Đã liên kết khách hàng ERP!' : 'ℹ️ Đã gỡ liên kết khách hàng.', 'ok');
      } catch (err) {
        this.showCSKHToast('❌ ' + err.message, 'err');
      }
    },

    switchCSKHMobilePane(pane) {
      const target = ['list', 'chat', 'ai'].includes(pane) ? pane : 'list';
      document.querySelectorAll('#cskh-mobile-tabs .cskh-mtab').forEach(b => {
        b.classList.toggle('active', b.dataset.mpane === target);
      });
      document.querySelectorAll('#tab-cskh .cskh-pane').forEach(el => {
        el.classList.toggle('active-mobile', el.classList.contains(`cskh-pane-${target}`));
      });
      if (target === 'chat') {
        const box = document.getElementById('cskh-messages-box');
        if (box) setTimeout(() => { box.scrollTop = box.scrollHeight; }, 40);
      }
    },

    saveCSKHAsCustomer() {
      const c = this.stateCSKH.currentConv;
      if (!c) return;
      this.switchTab('customers');
      this.openNewCustomerModal({ name: c.sender_name || '', phone: c.sender_phone || this.stateCSKH.latestAiExtracted?.customer_phone || '' });
    },

    insertCSKHQuickReply(type) {
      const input = document.getElementById('cskh-reply-input');
      if (!input) return;
      const portalUrl = `${window.location.origin}/portal`;
      const templates = {
        quote_info: 'Dạ em chào anh/chị ạ! Anh/chị cho em xin kích thước, số lượng, chất liệu giấy (và in 1 mặt hay 2 mặt) để em tính giá tốt nhất gửi mình ngay nhé.',
        ask_file: 'Dạ anh/chị gửi giúp em file thiết kế (PDF / AI / PNG nét) qua đây hoặc dán link Google Drive/Canva để bên em kiểm tra file miễn phí trước khi in ạ.',
        lead_time: 'Dạ bên em đã ghi nhận thông tin ạ. Thời gian in tiêu chuẩn khoảng 2 - 3 ngày làm việc (nếu cần lấy gấp trong ngày bên em hỗ trợ in nhanh KTS ạ).',
        portal_link: `Dạ anh/chị có thể xem giá tự động & đặt in trực tiếp (tự kiểm tra file in 24/7) tại cổng đặt in của In Tia Chớp:\n${portalUrl}`
      };
      input.value = templates[type] || '';
      input.focus();
    },

    copyAIDraftToReply() {
      const draft = document.getElementById('cskh-ai-draft-text')?.value?.trim();
      const input = document.getElementById('cskh-reply-input');
      if (!draft || !input) return;
      input.value = draft;
      if (window.innerWidth <= 900) this.switchCSKHMobilePane('chat');
      input.focus();
      this.showCSKHToast('📋 Đã chép nội dung AI vào ô trả lời — bạn có thể sửa rồi bấm Gửi!', 'info');
    },

    renderCSKHMessages(forceScrollBottom = false) {
      const box = document.getElementById('cskh-messages-box');
      if (!box) return;
      const msgs = this.stateCSKH.currentMessages;
      if (!msgs.length) {
        box.innerHTML = '<div style="text-align:center; color:var(--text-muted); padding-top:30px; font-size:12px;">Chưa có tin nhắn.</div>';
        return;
      }
      const nearBottom = forceScrollBottom || (box.scrollHeight - box.scrollTop - box.clientHeight < 100);
      let lastDay = '';

      box.innerHTML = msgs.map(m => {
        const agent = m.sender_type === 'AGENT';
        const failed = m.status === 'FAILED';
        const dk = dayKey(m.created_at);
        let divider = '';
        if (dk && dk !== lastDay) {
          lastDay = dk;
          divider = `<div style="text-align:center; margin:6px 0;"><span style="font-size:10.5px; padding:2px 10px; border-radius:999px; background:rgba(148,163,184,0.16); color:var(--text-muted); font-weight:600;">${dayLabel(dk)}</span></div>`;
        }
        let attHtml = '';
        try {
          const atts = typeof m.attachments === 'string' ? JSON.parse(m.attachments || '[]') : (Array.isArray(m.attachments) ? m.attachments : []);
          const imgs = atts.filter(a => a && (a.payload?.url || a.url));
          if (imgs.length) {
            attHtml = imgs.map(a => {
              const u = a.payload?.url || a.url;
              return `<div style="margin-top:6px;"><a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="${esc(a.title || 'Ảnh đính kèm')}" style="max-width:220px; border-radius:8px; border:1px solid var(--border-subtle); background:#fff; padding:4px;"></a></div>`;
            }).join('');
          }
        } catch (_) {}
        return `${divider}
          <div style="display:flex; justify-content:${agent ? 'flex-end' : 'flex-start'}; align-items:flex-end; gap:8px;">
            <div style="max-width:74%;">
              <div style="font-size:10.5px; color:var(--text-muted); margin-bottom:2px; ${agent ? 'text-align:right;' : ''}">
                ${esc(m.sender_name || (agent ? 'Nhân viên' : 'Khách'))} • ${hhmm(m.created_at)}
              </div>
              <div style="padding:9px 13px; border-radius:${agent ? '14px 14px 3px 14px' : '14px 14px 14px 3px'}; font-size:13px; line-height:1.48; word-break:break-word; white-space:pre-wrap;
                          background:${agent ? 'var(--primary)' : 'var(--bg-card-secondary)'}; color:${agent ? '#fff' : 'var(--text-primary)'};
                          border:1px solid ${agent ? 'transparent' : 'var(--border-subtle)'};">${linkifyEscaped(m.message_text)}${attHtml}</div>
              ${failed ? '<div style="font-size:11px; color:#fb7185; text-align:right; margin-top:2px;">⚠ Chưa gửi được tới khách</div>' : ''}
            </div>
          </div>`;
      }).join('');
      if (nearBottom || msgs.length <= 1) box.scrollTop = box.scrollHeight;
    },

    async sendCSKHReply() {
      const S = this.stateCSKH;
      const input = document.getElementById('cskh-reply-input');
      const btn = document.getElementById('btn-cskh-send-reply');
      if (!input || !S.currentConvId) return;
      const text = input.value.trim();
      if (!text) return;
      input.disabled = true;
      if (btn) { btn.disabled = true; btn.textContent = '⏳...'; }
      try {
        const data = await this.cskhFetch(`/api/cskh/conversations/${S.currentConvId}/reply`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message_text: text })
        });
        input.value = '';
        if (data.warning) this.showCSKHToast('⚠ Đã lưu nhưng chưa gửi được: ' + data.warning, 'warn');
        S.currentMessages = await this.cskhFetch(`/api/cskh/conversations/${S.currentConvId}/messages`);
        this.renderCSKHMessages(true);
        this.loadCSKHConversations(true);
      } catch (err) {
        this.showCSKHToast('❌ Lỗi gửi tin: ' + err.message, 'err');
      } finally {
        input.disabled = false;
        if (btn) { btn.disabled = false; btn.textContent = 'Gửi 📨'; }
        input.focus();
      }
    },

    applyAIResultToUI(resp) {
      const S = this.stateCSKH;
      const box = document.getElementById('cskh-ai-analysis-text');
      const badge = document.getElementById('cskh-ai-source-badge');
      const draftBox = document.getElementById('cskh-ai-draft-box');
      const draftText = document.getElementById('cskh-ai-draft-text');
      const btn = document.getElementById('btn-quick-create-order');
      const data = resp?.data;
      S.latestAiExtracted = data || null;
      const vatRate = this.refreshCskhVatLabel(S.currentConv, data);

      if (badge) {
        badge.textContent = resp?.source === 'GEMINI'
          ? `✨ ${resp.model || 'Gemini AI'}`
          : (resp?.ai_configured ? '⚙️ Fallback' : '⚙️ Rule cơ bản');
      }

      if (data && data.detected) {
        const itemsList = (Array.isArray(data.items) && data.items.length > 0) ? data.items : null;
        const sizeStr = (data.width_mm > 0 && data.height_mm > 0) ? `${data.width_mm} × ${data.height_mm} mm` : '';
        const missing = Array.isArray(data.missing_info) && data.missing_info.length
          ? `<div style="margin-top:4px; color:#fbbf24;"><strong>Cần hỏi thêm:</strong> ${esc(data.missing_info.join(', '))}</div>`
          : '';
        const methodTag = data.calc_group === 'OFFSET'
          ? '🏭 In Offset'
          : (data.calc_group === 'DIGITAL' ? '⚡ In Nhanh KTS' : '🖨️ ERP');
        const estVatTotal = data.estimated_total_with_vat !== undefined && data.estimated_total_with_vat !== null
          ? data.estimated_total_with_vat
          : (data.estimated_total + Math.round((data.estimated_total * vatRate) / 100));
        const vatLineHtml = vatRate > 0
          ? `<span style="font-size:11.5px; font-weight:600; color:#4ade80;">Tổng gồm VAT (${vatRate}%): ${this.formatCurrency(estVatTotal)}</span>`
          : `<span style="font-size:11.5px; font-weight:600; color:#4ade80;">VAT 0% (Không tính VAT): ${this.formatCurrency(estVatTotal)}</span>`;
        const priceHtml = data.estimated_total > 0
          ? `<div style="margin-top:6px; padding:7px 9px; background:rgba(22,163,74,0.12); border:1px solid rgba(22,163,74,0.35); border-radius:6px; color:#22c55e; font-weight:700;">
              <div style="font-size:11px; color:#86efac; margin-bottom:2px;">${methodTag}${data.price_list_name ? ` • ${esc(data.price_list_name)}` : ''}</div>
              💰 Tổng Giá ERP: ${this.formatCurrency(data.estimated_total)} <span style="font-size:11px; font-weight:500;">(chưa VAT)</span><br>
              ${vatLineHtml}
              ${(!itemsList || itemsList.length <= 1) && data.estimated_unit_price > 0 ? `<br><span style="font-size:11px; font-weight:500;">Đơn giá: ${this.formatCurrency(data.estimated_unit_price)} / ${esc(data.unit || 'cái')}</span>` : ''}
            </div>`
          : '';

        if (box) {
          if (itemsList && itemsList.length > 1) {
            const rowsHtml = itemsList.map((it, idx) => {
              const sz = (it.width_mm > 0 && it.height_mm > 0) ? ` (${it.width_mm}×${it.height_mm}mm)` : '';
              const pStr = it.estimated_total > 0
                ? `<span style="color:#4ade80; font-weight:700;"> • ${this.formatCurrency(it.estimated_total)}</span>`
                : '';
              return `<div style="padding:4px 6px; margin-top:4px; background:rgba(15,23,42,0.35); border-radius:5px; font-size:11.5px;">
                <strong>${idx + 1}. ${esc(it.product_name)}</strong>${esc(sz)} — <strong>${this.formatNumber(it.quantity || 0)} ${esc(it.unit || 'cái')}</strong>${pStr}
                ${it.specs ? `<div style="font-size:10.5px; color:var(--text-muted);">${esc(it.calc_specs || it.specs)}</div>` : ''}
              </div>`;
            }).join('');
            box.innerHTML = `
              <div style="font-weight:700; color:#38bdf8; margin-bottom:2px;">📦 Phát hiện ${itemsList.length} hạng mục (sẽ tách thành ${itemsList.length} dòng khi tạo đơn):</div>
              ${rowsHtml}
              ${data.customer_phone ? `<div style="margin-top:4px;"><strong>SĐT:</strong> ${esc(data.customer_phone)}</div>` : ''}
              ${data.customer_address ? `<div><strong>Địa chỉ:</strong> ${esc(data.customer_address)}</div>` : ''}
              ${priceHtml}
              ${missing}`;
          } else {
            box.innerHTML = `
              <strong>Sản phẩm:</strong> ${esc(data.product_name)}<br>
              ${sizeStr ? `<strong>Kích thước:</strong> ${esc(sizeStr)}<br>` : ''}
              ${data.quantity > 0 ? `<strong>Số lượng:</strong> ${this.formatNumber(data.quantity)} ${esc(data.unit || 'cái')}<br>` : ''}
              <strong>Quy cách:</strong> ${esc(data.specs || 'Chưa rõ — hỏi thêm khách')}<br>
              ${data.customer_phone ? `<strong>SĐT:</strong> ${esc(data.customer_phone)}<br>` : ''}
              ${data.customer_address ? `<strong>Địa chỉ:</strong> ${esc(data.customer_address)}<br>` : ''}
              ${priceHtml}
              ${missing}`;
          }
        }
        if (draftBox && draftText && data.reply_draft) {
          draftText.value = data.reply_draft;
          draftBox.style.display = 'block';
        } else if (draftBox) {
          draftBox.style.display = 'none';
        }
        if (btn) btn.style.display = 'block';
      } else {
        if (draftBox && draftText && data?.reply_draft) {
          draftText.value = data.reply_draft;
          draftBox.style.display = 'block';
        } else if (draftBox) {
          draftBox.style.display = 'none';
        }
        if (box) box.textContent = 'Chưa nhận diện được yêu cầu báo giá / đặt in cụ thể trong đoạn chat này.';
        if (btn) btn.style.display = 'none';
      }
    },

    async aiAnalyzeCurrentChat(showAlert = true) {
      const S = this.stateCSKH;
      if (!S.currentConvId) {
        if (showAlert) this.showCSKHToast('Vui lòng chọn 1 cuộc hội thoại trước!', 'warn');
        return;
      }
      const convId = S.currentConvId;
      const box = document.getElementById('cskh-ai-analysis-text');

      if (showAlert && window.innerWidth <= 900) this.switchCSKHMobilePane('ai');
      if (box) box.textContent = '⏳ Trợ lý AI đang đọc đoạn chat, tính giá ERP và soạn tin báo giá...';

      try {
        const resp = await this.cskhFetch(`/api/cskh/conversations/${convId}/ai-analyze`, { method: 'POST' });
        if (convId !== S.currentConvId) return;
        const lastMsgId = S.currentMessages.length ? S.currentMessages[S.currentMessages.length - 1].id : null;
        S.aiCache[convId] = { lastMsgId, resp };
        this.applyAIResultToUI(resp);
      } catch (err) {
        if (box) box.textContent = 'Lỗi phân tích AI: ' + err.message;
      }
    },

    async sendAIDraftToCustomer() {
      const S = this.stateCSKH;
      const draftEl = document.getElementById('cskh-ai-draft-text');
      const btn = document.getElementById('btn-send-ai-draft');
      if (!S.currentConvId || !draftEl) return;
      const text = draftEl.value.trim();
      if (!text) return;
      const chName = S.currentConv?.platform === 'ZALO' ? 'Zalo' : 'Messenger';
      if (!confirm(`Gửi nội dung báo giá này tới khách hàng qua ${chName}?`)) return;

      if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang gửi...'; }
      try {
        const data = await this.cskhFetch(`/api/cskh/conversations/${S.currentConvId}/reply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message_text: text })
        });
        if (data.warning) {
          this.showCSKHToast('⚠ Đã lưu nhưng chưa gửi được: ' + data.warning, 'warn');
        } else {
          this.showCSKHToast(`✅ Đã gửi báo giá tới khách trên ${chName}!`, 'ok');
        }
        S.currentMessages = await this.cskhFetch(`/api/cskh/conversations/${S.currentConvId}/messages`);
        this.renderCSKHMessages(true);
        this.loadCSKHConversations(true);
      } catch (err) {
        this.showCSKHToast('❌ Lỗi gửi báo giá: ' + err.message, 'err');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = `📨 Gửi Qua ${chName}`; }
      }
    },

    async sendAIQuoteWithVietQR() {
      const S = this.stateCSKH;
      const d = S.latestAiExtracted;
      if (!S.currentConvId) return;
      if (!d || !(d.estimated_total > 0 || d.estimated_unit_price > 0)) {
        this.showCSKHToast('⚠️ AI chưa tính được giá từ đoạn chat này — hãy bấm "AI Đọc Chat & Soạn Báo Giá" hoặc nhập đủ số lượng/quy cách trước!', 'warn');
        return;
      }
      const chName = S.currentConv?.platform === 'ZALO' ? 'Zalo' : 'Messenger';
      const depPct = Number(document.getElementById('cskh-qr-deposit-pct')?.value) || 50;
      const resolvedVat = this.getCSKHResolvedVat(S.currentConv, d);
      const resolvedRate = Number.isFinite(Number(resolvedVat?.vat_rate)) ? Number(resolvedVat.vat_rate) : 8;
      const vatRate = document.getElementById('cskh-qr-vat-chk')?.checked ? resolvedRate : 0;
      const draftText = document.getElementById('cskh-ai-draft-text')?.value?.trim() || '';
      const estTotal = Number(d.estimated_total) || Math.round((Number(d.estimated_unit_price) || 0) * (Number(d.quantity) || 1));
      const grand = estTotal + Math.round((estTotal * vatRate) / 100);
      const qrAmt = Math.round(grand * depPct / 100);

      if (!confirm(`Tạo phiếu Báo Giá ERP (${this.formatCurrency(grand)}) + xuất mã VietQR (${depPct}% = ${this.formatCurrency(qrAmt)}) và gửi ngay cho khách qua ${chName}?`)) return;

      const btn = document.getElementById('btn-ai-quote-vietqr');
      const preview = document.getElementById('cskh-vietqr-preview');
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang tạo phiếu & gửi VietQR...'; }
      try {
        const resp = await this.cskhFetch(`/api/cskh/conversations/${S.currentConvId}/ai-quote-vietqr`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: (Array.isArray(d.items) && d.items.length > 0) ? d.items : undefined,
            product_name: d.product_name || 'Ấn phẩm in ấn',
            quantity: d.quantity || 100,
            unit: d.unit || 'cái',
            specs: d.calc_specs || d.specs || '',
            unit_price: d.estimated_unit_price || 0,
            unit_cost: d.estimated_unit_cost || 0,
            total_selling: estTotal,
            vat_rate: vatRate,
            vat_policy_id: d.vat_policy_id || resolvedVat?.policy_id || undefined,
            deposit_percent: depPct,
            customer_phone: d.customer_phone || S.currentConv?.sender_phone || '',
            customer_address: d.customer_address || '',
            reply_text: draftText,
            send_to_customer: true
          })
        });

        if (preview && resp.vietqr?.qr_url) {
          const bankTag = resp.vietqr.is_customer_specific ? ' (Riêng KH)' : '';
          const bankInfoLine = (resp.vietqr.bank_name || resp.vietqr.account_no)
            ? `TK: <strong>${esc(resp.vietqr.bank_name || '')}</strong> • <code>${esc(resp.vietqr.account_no || '')}</code>${esc(bankTag)}<br>`
            : '';
          preview.style.display = 'block';
          preview.innerHTML = `
            <div style="font-size:11.5px; font-weight:700; color:#4ade80; margin-bottom:4px;">✅ Đã tạo phiếu ${esc(resp.order_code)} &amp; xuất VietQR</div>
            <img src="${esc(resp.vietqr.qr_url)}" alt="VietQR" style="max-width:170px; border-radius:8px; background:#fff; padding:4px; margin:4px auto; display:block;">
            <div style="font-size:11px; color:var(--text-muted);">
              ${bankInfoLine}Số tiền QR (${resp.deposit_percent}%): <strong style="color:#38bdf8;">${this.formatCurrency(resp.qr_amount)}</strong><br>
              Nội dung CK: <code>${esc(resp.vietqr.transfer_content)}</code>
            </div>`;
        }

        if (resp.warning) {
          this.showCSKHToast(`⚠ Đã tạo phiếu ${resp.order_code} nhưng gửi chat bị lỗi: ${resp.warning}`, 'warn');
        } else {
          this.showCSKHToast(`🚀 Đã tạo phiếu ${resp.order_code} & gửi Báo giá + VietQR cho khách trên ${chName}!`, 'ok');
        }
        S.currentMessages = await this.cskhFetch(`/api/cskh/conversations/${S.currentConvId}/messages`);
        this.renderCSKHMessages(true);
        await this.loadCSKHConversations(true);
        if (S.currentConv) this.renderCSKHCustomerProfile(S.currentConv);
        if (this.loadOrders) this.loadOrders();
      } catch (err) {
        this.showCSKHToast('❌ ' + err.message, 'err');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '⚡ Tạo Báo Giá & Gửi Kèm Ảnh VietQR'; }
      }
    },

    createOrderFromCSKH() {
      const S = this.stateCSKH;
      const d = S.latestAiExtracted;
      const conv = S.currentConv;
      if (!d) return;

      const orderItems = (Array.isArray(d.items) && d.items.length > 0)
        ? d.items.map(it => {
            const sz = (it.width_mm > 0 && it.height_mm > 0) ? `${it.width_mm}×${it.height_mm}mm` : '';
            const sp = [sz, it.calc_specs || it.specs || ''].filter(Boolean).join(' • ');
            return {
              item_name: it.product_name || 'Ấn phẩm in',
              quantity: Math.max(1, Number(it.quantity) || 1),
              unit: it.unit || 'cái',
              specs: sp,
              unit_price: it.estimated_unit_price || 0,
              unit_cost: it.estimated_unit_cost || 0
            };
          })
        : [{
            item_name: d.product_name || 'Ấn phẩm in',
            quantity: d.quantity || 100,
            unit: d.unit || 'cái',
            specs: d.specs || '',
            unit_price: d.estimated_unit_price || 0,
            unit_cost: d.estimated_unit_cost || 0
          }];

      this.switchTab('orders');
      this.openNewOrderModal({ items: orderItems });

      if (conv?.customer_id) {
        const sel = document.getElementById('form-order-customer');
        if (sel) { sel.value = conv.customer_id; this.onCustomerSelected(conv.customer_id); }
      }
      const nameEl = document.getElementById('form-order-recipient-name');
      const phoneEl = document.getElementById('form-order-recipient-phone');
      const addrEl = document.getElementById('form-order-address');
      if (nameEl && conv?.sender_name) nameEl.value = conv.sender_name;
      if (phoneEl) phoneEl.value = d.customer_phone || conv?.sender_phone || '';
      if (addrEl && d.customer_address) addrEl.value = d.customer_address;
      this.calculateOrderTotals();
    },

    setCSKHFilter(platform, btn) {
      this.stateCSKH.filterPlatform = platform;
      document.querySelectorAll('.cskh-filter-btn').forEach(b => b.classList.remove('active'));
      if (btn) btn.classList.add('active');
      this.loadCSKHConversations();
    },

    setCSKHChannelFilter(channelId) {
      this.stateCSKH.filterChannelId = channelId || 'ALL';
      this.loadCSKHConversations();
    },

    filterCSKHConversations() {
      const S = this.stateCSKH;
      clearTimeout(S.searchTimer);
      S.searchTimer = setTimeout(() => {
        S.searchQuery = document.getElementById('cskh-search-input')?.value.trim() || '';
        this.loadCSKHConversations();
      }, 280);
    },

    async simulateTestChat() {
      const prompts = [
        'Shop ơi báo giá giúp mình in 2.000 con tem decal giấy 6x6cm cán màng bóng bế demi, sđt mình 0909123456',
        'Mình cần in 5 hộp namecard giấy C300 cán màng mờ 2 mặt cho công ty',
        'Bên bạn có in tờ rơi A5 giấy C150 in màu 2 mặt không? Mình cần 1.000 tờ'
      ];
      try {
        const data = await this.cskhFetch('/api/cskh/conversations/simulate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message_text: prompts[Math.floor(Math.random() * prompts.length)] })
        });
        await this.loadCSKHConversations(true);
        this.selectCSKHConversation(data.conversation_id);
        this.showCSKHToast('✅ Đã tạo hội thoại mẫu!', 'ok');
      } catch (err) {
        this.showCSKHToast('❌ Chỉ Admin được tạo hội thoại thử: ' + err.message, 'err');
      }
    }
  });
})();
