// public/js/admin-integrations.js - Cấu hình Telegram, AI Gemini, CSKH FB/Zalo, Phân Hạng KH, VietQR & WordPress
Object.assign(Admin, {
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
      const esc = (s) => (window.App?.escapeHtml ? window.App.escapeHtml(s) : String(s ?? ''));
      if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ ${esc(data.message)}</span>`;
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

      const orKeyEl = document.getElementById('ai-conf-or-key');
      if (orKeyEl) {
        orKeyEl.value = '';
        orKeyEl.placeholder = cfg.has_openrouter_key
          ? `Đã lưu (${cfg.openrouter_key_masked}) — để trống nếu giữ nguyên`
          : 'Dán mã OpenRouter API Key (sk-or-v1-...)';
      }
      const orModelEl = document.getElementById('ai-conf-or-model');
      if (orModelEl) orModelEl.value = cfg.openrouter_model || 'openrouter/auto';
      const orImgEl = document.getElementById('ai-conf-or-image-model');
      if (orImgEl) orImgEl.value = cfg.openrouter_image_model || 'google/gemini-3.1-flash-image';
      const orFbEl = document.getElementById('ai-conf-or-fallback');
      if (orFbEl) orFbEl.checked = cfg.openrouter_fallback_enabled !== false;
      const primEl = document.getElementById('ai-conf-primary-provider');
      if (primEl) primEl.value = cfg.ai_primary_provider || 'GEMINI';

      const badge = document.getElementById('admin-ai-status-badge');
      if (badge) {
        if (cfg.has_api_key && cfg.has_openrouter_key) {
          badge.textContent = cfg.ai_primary_provider === 'OPENROUTER'
            ? `🟣 OpenRouter Chính (${cfg.openrouter_model})`
            : `🟢 Gemini + 🔄 OpenRouter Fallback`;
          badge.style.background = '#dcfce7';
          badge.style.color = '#166534';
        } else if (cfg.has_openrouter_key) {
          badge.textContent = `🟣 OpenRouter (${cfg.openrouter_model})`;
          badge.style.background = '#f3e8ff';
          badge.style.color = '#6b21a8';
        } else if (cfg.has_api_key) {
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
        gemini_system_prompt: document.getElementById('ai-conf-prompt')?.value.trim() || '',
        openrouter_api_key: document.getElementById('ai-conf-or-key')?.value.trim() || '',
        openrouter_model: document.getElementById('ai-conf-or-model')?.value.trim() || 'openrouter/auto',
        openrouter_image_model: document.getElementById('ai-conf-or-image-model')?.value.trim() || 'google/gemini-3.1-flash-image',
        openrouter_fallback_enabled: document.getElementById('ai-conf-or-fallback')?.checked !== false,
        ai_primary_provider: document.getElementById('ai-conf-primary-provider')?.value || 'GEMINI'
      });
      if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ Đã lưu cấu hình AI (Gemini &amp; OpenRouter) thành công!</span>`;
      await this.loadAIConfig();
    } catch (err) {
      const esc = (s) => (window.App?.escapeHtml ? window.App.escapeHtml(s) : String(s ?? ''));
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${esc(err.message)}</span>`;
    }
  },

  async testAIConfig() {
    const feedback = document.getElementById('ai-conf-feedback');
    if (feedback) feedback.innerHTML = `<span style="color:var(--primary-light);">⏳ Đang gọi thử Google Gemini API...</span>`;
    try {
      const data = await this.api('/ai-test', 'POST', {
        provider: 'GEMINI',
        gemini_api_key: document.getElementById('ai-conf-api-key')?.value.trim() || '',
        gemini_model: document.getElementById('ai-conf-model')?.value || 'gemini-4-hydrogen'
      });
      const esc = (s) => (window.App?.escapeHtml ? window.App.escapeHtml(s) : String(s ?? ''));
      if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ Kết nối Gemini thành công (${esc(data.model)}):</span> <em>"${esc(data.reply)}"</em>`;
    } catch (err) {
      const esc = (s) => (window.App?.escapeHtml ? window.App.escapeHtml(s) : String(s ?? ''));
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${esc(err.message)}</span>`;
    }
  },

  async testOpenRouterConfig() {
    const feedback = document.getElementById('ai-conf-feedback');
    if (feedback) feedback.innerHTML = `<span style="color:#c084fc;">⏳ Đang gọi thử OpenRouter API...</span>`;
    try {
      const data = await this.api('/ai-test', 'POST', {
        provider: 'OPENROUTER',
        openrouter_api_key: document.getElementById('ai-conf-or-key')?.value.trim() || '',
        openrouter_model: document.getElementById('ai-conf-or-model')?.value.trim() || 'openrouter/auto'
      });
      const esc = (s) => (window.App?.escapeHtml ? window.App.escapeHtml(s) : String(s ?? ''));
      if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ Kết nối OpenRouter thành công (${esc(data.model)}):</span> <em>"${esc(data.reply)}"</em>`;
    } catch (err) {
      const esc = (s) => (window.App?.escapeHtml ? window.App.escapeHtml(s) : String(s ?? ''));
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ OpenRouter: ${esc(err.message)}</span>`;
    }
  },

  async refreshOpenRouterModels() {
    const feedback = document.getElementById('ai-conf-feedback');
    if (feedback) feedback.innerHTML = `<span style="color:#c084fc;">⏳ Đang tải danh sách model đang hoạt động từ OpenRouter...</span>`;
    try {
      const data = await this.api('/openrouter-models');
      const esc = (s) => (window.App?.escapeHtml ? window.App.escapeHtml(s) : String(s ?? ''));
      const dlText = document.getElementById('ai-or-model-suggestions');
      if (dlText && Array.isArray(data.text_models)) {
        dlText.innerHTML = data.text_models.map(m => `<option value="${esc(m.id)}">${esc(m.name || m.id)}</option>`).join('');
      }
      const dlImg = document.getElementById('ai-or-image-model-suggestions');
      if (dlImg && Array.isArray(data.image_models)) {
        dlImg.innerHTML = data.image_models.map(m => `<option value="${esc(m.id)}">${esc(m.name || m.id)}</option>`).join('');
      }
      if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ Đã cập nhật ${(data.text_models || []).length} model Text/Vision &amp; ${(data.image_models || []).length} model Tạo ảnh mới nhất từ OpenRouter (bấm vào ô Model để chọn).</span>`;
    } catch (err) {
      const esc = (s) => (window.App?.escapeHtml ? window.App.escapeHtml(s) : String(s ?? ''));
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${esc(err.message)}</span>`;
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
      await this.loadCSKHAIIntakeConfig();
    } catch (err) {
      console.error('Lỗi tải cấu hình kênh CSKH:', err);
    }
  },

  renderCSKHAIIntakeTelegramBadge(configured) {
    const tgBadge = document.getElementById('admin-cskh-ai-tg-badge');
    if (!tgBadge) return;
    if (configured) {
      tgBadge.textContent = '🟢 Telegram Admin: Đã cấu hình';
      tgBadge.style.background = '#dcfce7';
      tgBadge.style.color = '#166534';
    } else {
      tgBadge.textContent = '⚠️ Telegram Admin: Chưa cấu hình';
      tgBadge.style.background = '#fef9c3';
      tgBadge.style.color = '#854d0e';
    }
  },

  async loadCSKHAIIntakeConfig() {
    try {
      const res = await fetch('/api/cskh/ai-intake/config');
      const cfg = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(cfg.error || 'Không thể tải cấu hình AI Auto-Intake');

      const fbChk = document.getElementById('cskh-ai-messenger-enabled');
      const zaloChk = document.getElementById('cskh-ai-zalo-enabled');
      if (fbChk) fbChk.checked = !!cfg.cskh_ai_messenger_enabled;
      if (zaloChk) zaloChk.checked = !!cfg.cskh_ai_zalo_enabled;
      this.renderCSKHAIIntakeTelegramBadge(!!cfg.telegram_configured);
    } catch (err) {
      const tgBadge = document.getElementById('admin-cskh-ai-tg-badge');
      if (tgBadge) {
        tgBadge.textContent = '⚪ Chưa kiểm tra được Telegram';
        tgBadge.style.background = 'rgba(148,163,184,0.18)';
        tgBadge.style.color = 'var(--text-muted)';
      }
      console.error('Lỗi tải cấu hình CSKH AI Auto-Intake:', err);
    }
  },

  async saveCSKHAIIntakeConfig() {
    const fbChk = document.getElementById('cskh-ai-messenger-enabled');
    const zaloChk = document.getElementById('cskh-ai-zalo-enabled');
    const feedback = document.getElementById('cskh-ai-intake-feedback');
    const btn = document.getElementById('btn-save-cskh-ai-intake');
    const payload = {
      cskh_ai_messenger_enabled: !!fbChk?.checked,
      cskh_ai_zalo_enabled: !!zaloChk?.checked
    };
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('/api/cskh/ai-intake/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Không thể lưu cấu hình AI Auto-Intake');

      if (fbChk) fbChk.checked = !!data.cskh_ai_messenger_enabled;
      if (zaloChk) zaloChk.checked = !!data.cskh_ai_zalo_enabled;
      this.renderCSKHAIIntakeTelegramBadge(!!data.telegram_configured);

      const msg = `✅ Đã lưu AI Auto-Chào (Messenger: ${data.cskh_ai_messenger_enabled ? 'BẬT' : 'TẮT'} • Zalo: ${data.cskh_ai_zalo_enabled ? 'BẬT' : 'TẮT'})`;
      if (feedback) feedback.innerHTML = `<span style="color:#16a34a; font-weight:600;">${this.esc(msg)}</span>`;
      if (window.App?.toast) App.toast(msg, 'success');
    } catch (err) {
      if (feedback) feedback.innerHTML = `<span style="color:#dc2626; font-weight:600;">❌ ${this.esc(err.message)}</span>`;
      if (window.App?.toast) App.toast('❌ ' + err.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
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
});
