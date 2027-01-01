// public/js/portal.js - Logic Cổng Đặt In Tự Động Web-to-Print & Phân Hạng Khách Hàng
window.Portal = {
  state: {
    customer: null,
    catalog: { papers: [], presets: [], tiers: [], company: {} },
    tierEnabled: true,
    currentQuote: null,
    quoteTimer: null,
    activePresetId: null,
    activeCard: 'flyer_a5',
    deliverySpeed: 'standard', // 'standard' | 'rush'
    pcsPerUnit: 1,
    unit: 'tờ',
    activeSection: 'order',
    pollTimer: null
  },

  esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  vnd: n => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ',
  fmtDate: d => {
    if (!d) return '';
    const s = String(d);
    const dt = new Date(s.includes('T') ? s : s.replace(' ', 'T') + (s.length <= 10 ? '' : 'Z'));
    return isNaN(dt) ? s : dt.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  },

  PRODUCT_CARDS: {
    flyer_a5: {
      name: 'Tờ rơi A5', group: 'DIGITAL', w: 148, h: 210, qty: 500, unit: 'tờ', pcs: 1,
      paper: 'C150', sides: 2, lam: 'NONE', diecut: false, fold: false,
      qtys: [100, 300, 500, 1000, 2000]
    },
    namecard: {
      name: 'Namecard C300 (hộp 100 cái)', group: 'DIGITAL', w: 90, h: 54, qty: 5, unit: 'hộp', pcs: 100,
      paper: 'C300', sides: 2, lam: 'MATTE_2S', diecut: false, fold: false,
      qtys: [2, 5, 10, 20, 50]
    },
    sticker: {
      name: 'Tem Decal / Sticker 6x6cm', group: 'DIGITAL', w: 60, h: 60, qty: 500, unit: 'tem', pcs: 1,
      paper: 'DECAL', sides: 1, lam: 'MATTE_1S', diecut: true, fold: false,
      qtys: [100, 300, 500, 1000, 2000]
    },
    flyer_a4: {
      name: 'Tờ rơi A4', group: 'DIGITAL', w: 210, h: 297, qty: 500, unit: 'tờ', pcs: 1,
      paper: 'C150', sides: 2, lam: 'NONE', diecut: false, fold: false,
      qtys: [100, 300, 500, 1000, 2000]
    },
    banner: {
      name: 'Bạt Hiflex / Standee', group: 'LARGE_FORMAT', w: 2000, h: 1000, qty: 1, unit: 'tấm', pcs: 1,
      material: 'HIFLEX',
      qtys: [1, 2, 5, 10, 20]
    },
    custom: {
      name: 'Ấn phẩm tùy chỉnh', group: 'DIGITAL', w: 148, h: 210, qty: 200, unit: 'tờ', pcs: 1,
      paper: 'C150', sides: 2, lam: 'NONE', diecut: false, fold: false,
      qtys: [100, 200, 500, 1000], openAdvanced: true
    }
  },

  async init() {
    this.setupDragDrop();
    await Promise.all([this.loadCatalog(), this.loadMe()]);
    this.selectProductCard('flyer_a5');
    // Tự động cập nhật trạng thái đơn hàng mỗi 15 giây khi đang ở tab Đơn Hàng
    this.state.pollTimer = setInterval(() => {
      if (!document.hidden && this.state.activeSection === 'orders' && this.state.customer) {
        this.loadMyOrders(true);
      }
    }, 15000);
  },

  selectProductCard(cardKey) {
    const cfg = this.PRODUCT_CARDS[cardKey] || this.PRODUCT_CARDS.flyer_a5;
    this.state.activeCard = cardKey;
    document.querySelectorAll('#portal-product-cards .prod-card').forEach(b => {
      b.classList.toggle('active', b.dataset.card === cardKey);
    });

    document.getElementById('wp-group').value = cfg.group;
    this.onGroupChange(false);
    document.getElementById('wp-name').value = cfg.name;
    document.getElementById('wp-width').value = cfg.w;
    document.getElementById('wp-height').value = cfg.h;
    document.getElementById('wp-qty').value = cfg.qty;
    this.state.unit = cfg.unit;
    this.state.pcsPerUnit = cfg.pcs || 1;
    const unitLbl = document.getElementById('wp-qty-unit-label');
    if (unitLbl) unitLbl.textContent = cfg.unit;

    if (cfg.group === 'DIGITAL') {
      const pSel = document.getElementById('wp-paper');
      if (pSel && [...pSel.options].some(o => o.value === cfg.paper)) pSel.value = cfg.paper;
      document.getElementById('wp-sides').value = String(cfg.sides || 2);
      document.getElementById('wp-lam').value = cfg.lam || 'NONE';
      document.getElementById('wp-diecut').checked = !!cfg.diecut;
      document.getElementById('wp-fold').checked = !!cfg.fold;
    } else if (cfg.group === 'LARGE_FORMAT') {
      const lfSel = document.getElementById('wp-lf-material');
      if (lfSel && cfg.material) lfSel.value = cfg.material;
    }

    this.renderQtyChips(cfg.qtys || [100, 300, 500, 1000], cfg.unit, cfg.qty);
    this.toggleAdvancedSpecs(!!cfg.openAdvanced);
    this.updateSpecSummary();
    this.triggerQuote();
  },

  quickAutoFill() {
    const inputEl = document.getElementById('wp-quick-input');
    const statusEl = document.getElementById('wp-quick-status');
    const raw = (inputEl?.value || '').trim();
    if (!raw) {
      if (statusEl) statusEl.style.display = 'none';
      return;
    }

    if (window.PrintParser && typeof window.PrintParser.parse === 'function') {
      const p = window.PrintParser.parse(raw);
      this.selectProductCard(p.portalCard || 'custom');
      if (p.group === 'DOCUMENT_SPIRAL') {
        document.getElementById('wp-group').value = 'DOCUMENT_SPIRAL';
        this.onGroupChange(false);
        this.state.unit = 'cuốn';
        const uLbl = document.getElementById('wp-qty-unit-label');
        if (uLbl) uLbl.textContent = 'cuốn';
      }
      if (p.productName && p.portalCard === 'custom') document.getElementById('wp-name').value = p.productName;
      if (p.group === 'LARGE_FORMAT') {
        const lfSel = document.getElementById('wp-lf-material');
        if (lfSel && [...lfSel.options].some(o => o.value === p.material)) lfSel.value = p.material;
      }
      document.getElementById('wp-width').value = p.wMm;
      document.getElementById('wp-height').value = p.hMm;
      document.getElementById('wp-qty').value = p.qty;
      if (p.group === 'DIGITAL') {
        const pSel = document.getElementById('wp-paper');
        const setPaper = code => {
          if (!pSel) return false;
          const opt = [...pSel.options].find(o => o.value.toUpperCase() === String(code).toUpperCase());
          if (opt) { pSel.value = opt.value; return true; }
          return false;
        };
        if (!setPaper(p.paper) && String(p.paper).includes('DECAL')) setPaper('DECAL');
        if (p.hasExplicitSides) document.getElementById('wp-sides').value = String(p.sides);
        if (p.hasExplicitLam) document.getElementById('wp-lam').value = p.lamination;
        if (p.finishing.includes('DIE_CUT_DEMI')) document.getElementById('wp-diecut').checked = true;
        if (p.finishing.includes('FOLD')) document.getElementById('wp-fold').checked = true;
      }
      this.setDeliverySpeed(p.isRush ? 'rush' : 'standard');
      this.toggleAdvancedSpecs(false);
      this.onCustomQtyInput();
      this.updateSpecSummary();
      if (statusEl) {
        statusEl.textContent = `✅ Đã tự điền: ${[p.productName, ...p.picked].join(' • ')}`;
        statusEl.style.display = 'block';
      }
      return;
    }

    const s = raw.toLowerCase();
    const picked = [];

    // 1. Nhận diện loại sản phẩm & chọn card tương ứng
    let cardKey = 'custom';
    let customName = '';
    let lfMat = null;
    let decalPref = null;
    let isDocSpiral = false;

    if (/namecard|danh thiếp|card visit/.test(s)) {
      cardKey = 'namecard'; picked.push('Namecard');
    } else if (/tem|sticker|decal|nhãn/.test(s) && !/khổ lớn|bạt|standee|formex/.test(s)) {
      cardKey = 'sticker';
      if (/vỡ|bảo hành/.test(s)) { decalPref = 'DECAL_VO'; picked.push('Decal Vỡ'); }
      else if (/7 màu|bảy màu|hologram/.test(s)) { decalPref = 'DECAL_7MAU'; picked.push('Decal 7 Màu'); }
      else if (/xi bạc/.test(s)) { decalPref = 'DECAL_XIBAC'; picked.push('Decal Xi Bạc'); }
      else if (/decal trong/.test(s)) { decalPref = 'DECAL_TRONG'; picked.push('Decal Trong'); }
      else if (/sữa|nhựa/.test(s)) { decalPref = 'DECAL_SUA'; picked.push('Decal Nhựa Sữa'); }
      else { decalPref = 'DECAL_GIAY'; picked.push('Tem Decal'); }
    } else if (/standee|hiflex|bạt|\bpp\b|backdrop|canvas|backlit|hộp đèn|vải silk|poster/.test(s)) {
      cardKey = 'banner';
      if (/standee/.test(s)) { lfMat = 'PP'; customName = 'Standee PP'; picked.push('Standee PP'); }
      else if (/pp ngoài trời/.test(s)) { lfMat = 'PP_OUTDOOR'; customName = 'PP Ngoài trời'; picked.push('PP Ngoài trời'); }
      else if (/\bpp\b/.test(s)) { lfMat = 'PP'; customName = 'In PP'; picked.push('PP'); }
      else if (/đế xám/.test(s)) { lfMat = 'HIFLEX_GRAY'; customName = 'Bạt Hiflex Đế Xám'; picked.push('Hiflex Đế Xám'); }
      else if (/backlit|hộp đèn/.test(s)) { lfMat = 'BACKLIT'; customName = 'Backlit Film'; picked.push('Backlit Film'); }
      else if (/canvas/.test(s)) { lfMat = 'CANVAS'; customName = 'Tranh Canvas'; picked.push('Canvas'); }
      else if (/silk/.test(s)) { lfMat = 'SILK'; customName = 'Vải Silk'; picked.push('Vải Silk'); }
      else if (/poster/.test(s)) { lfMat = 'POSTER'; customName = 'Poster'; picked.push('Poster'); }
      else { lfMat = 'HIFLEX'; customName = 'Bạt Hiflex'; picked.push('Bạt Hiflex'); }
    } else if (/lò xo|tài liệu|đóng cuốn/.test(s)) {
      cardKey = 'custom'; isDocSpiral = true; customName = 'Tài liệu đóng lò xo'; picked.push('Tài liệu lò xo');
    } else if (/menu/.test(s)) {
      cardKey = 'custom'; customName = 'Menu'; picked.push('Menu');
    } else if (/voucher|phiếu/.test(s)) {
      cardKey = 'custom'; customName = 'Voucher / Phiếu'; picked.push('Voucher');
    } else if (/\ba4\b/.test(s)) {
      cardKey = 'flyer_a4'; picked.push('Tờ rơi A4');
    } else if (/\ba5\b/.test(s)) {
      cardKey = 'flyer_a5'; picked.push('Tờ rơi A5');
    } else {
      cardKey = 'custom'; customName = raw.slice(0, 40);
    }

    this.selectProductCard(cardKey);
    if (isDocSpiral) {
      document.getElementById('wp-group').value = 'DOCUMENT_SPIRAL';
      this.onGroupChange(false);
      this.state.unit = 'cuốn';
      const uLbl = document.getElementById('wp-qty-unit-label');
      if (uLbl) uLbl.textContent = 'cuốn';
    }
    if (customName) document.getElementById('wp-name').value = customName;
    if (lfMat) {
      const lfSel = document.getElementById('wp-lf-material');
      if (lfSel) lfSel.value = lfMat;
      if (/standee/.test(s)) {
        document.getElementById('wp-width').value = 800;
        document.getElementById('wp-height').value = 1800;
      }
    }

    // 2. Nhận diện kích thước (5x5cm, 8.5x12cm, 90x54mm, 2x1m, A3/A4/A5/A6)
    const dimMatch = s.match(/(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m\b)?/i);
    if (dimMatch) {
      const n1 = parseFloat(dimMatch[1].replace(',', '.'));
      const n2 = parseFloat(dimMatch[2].replace(',', '.'));
      const u = (dimMatch[3] || '').toLowerCase();
      let wMm, hMm;
      if (u === 'mm') { wMm = Math.round(n1); hMm = Math.round(n2); }
      else if (u === 'm') { wMm = Math.round(n1 * 1000); hMm = Math.round(n2 * 1000); }
      else if (u === 'cm' || (n1 <= 60 && n2 <= 60)) { wMm = Math.round(n1 * 10); hMm = Math.round(n2 * 10); }
      else { wMm = Math.round(n1); hMm = Math.round(n2); }
      if (wMm > 0 && hMm > 0) {
        document.getElementById('wp-width').value = wMm;
        document.getElementById('wp-height').value = hMm;
        picked.push(`${wMm}×${hMm}mm`);
        if (document.getElementById('wp-group').value === 'DIGITAL' && (Math.min(wMm, hMm) > 325 || Math.max(wMm, hMm) > 430)) {
          document.getElementById('wp-group').value = 'LARGE_FORMAT';
          this.onGroupChange(false);
        }
      }
    } else if (/\ba6\b/.test(s)) {
      document.getElementById('wp-width').value = 105; document.getElementById('wp-height').value = 148; picked.push('A6');
    } else if (/\ba3\b/.test(s)) {
      document.getElementById('wp-width').value = 297; document.getElementById('wp-height').value = 420; picked.push('A3');
    }

    // 3. Nhận diện số lượng
    const cleaned = s
      .replace(/(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m\b)?/gi, ' ')
      .replace(/\b(?:[cfi]\s*\d{2,3}|iv\s*\d{2,3}|b\s*300)\b/gi, ' ')
      .replace(/\b[12]\s*mặt\b/gi, ' ')
      .replace(/\ba[3456]\b/gi, ' ');
    const qtyMatch = cleaned.match(/(\d+(?:[.,]\d{3})+|\d+)\s*(tờ|con|cái|hộp|cuốn|bộ|tấm|tem|phiếu|chiếc)?/);
    if (qtyMatch) {
      const q = parseInt(qtyMatch[1].replace(/[.,]/g, ''), 10);
      if (q > 0) {
        document.getElementById('wp-qty').value = q;
        picked.push(`SL ${q.toLocaleString('vi-VN')}`);
      }
    }

    // 4. Nhận diện chất liệu giấy / decal, số mặt, cán màng, gia công & tốc độ giao
    const grp = document.getElementById('wp-group').value;
    if (grp === 'DIGITAL') {
      const pSel = document.getElementById('wp-paper');
      const setPaperIfExists = code => {
        if (!pSel) return false;
        const opt = [...pSel.options].find(o => o.value === code || o.value.toUpperCase() === code.toUpperCase());
        if (opt) { pSel.value = opt.value; return true; }
        return false;
      };
      if (decalPref) {
        if (!setPaperIfExists(decalPref)) setPaperIfExists('DECAL');
      } else {
        const pMap = [
          [/\bc\s*100\b/, 'C100'], [/\bc\s*150\b/, 'C150'], [/\bc\s*200\b/, 'C200'],
          [/\bc\s*250\b/, 'C250'], [/\bc\s*300\b/, 'C300'], [/\bf\s*80\b/, 'F80'],
          [/\bf\s*100\b/, 'F100'], [/\bf\s*120\b/, 'F120'], [/ivory|i\s*300/, 'I300'], [/kraft/, 'KRAFT250']
        ];
        for (const [rx, code] of pMap) {
          if (rx.test(s) && setPaperIfExists(code)) { picked.push(code); break; }
        }
      }
      if (/1\s*mặt/.test(s)) { document.getElementById('wp-sides').value = '1'; picked.push('1 mặt'); }
      else if (/2\s*mặt/.test(s)) { document.getElementById('wp-sides').value = '2'; picked.push('2 mặt'); }

      if (/cán mờ\s*2|mờ\s*2\s*m/.test(s)) { document.getElementById('wp-lam').value = 'MATTE_2S'; picked.push('Cán mờ 2M'); }
      else if (/cán mờ/.test(s)) { document.getElementById('wp-lam').value = 'MATTE_1S'; picked.push('Cán mờ 1M'); }
      else if (/cán bóng\s*2|bóng\s*2\s*m/.test(s)) { document.getElementById('wp-lam').value = 'GLOSS_2S'; picked.push('Cán bóng 2M'); }
      else if (/cán bóng/.test(s)) { document.getElementById('wp-lam').value = 'GLOSS_1S'; picked.push('Cán bóng 1M'); }

      if (/bế|demi/.test(s)) { document.getElementById('wp-diecut').checked = true; picked.push('Bế demi'); }
      if (/cấn|gấp/.test(s) && !/lấy gấp|in gấp/.test(s)) { document.getElementById('wp-fold').checked = true; picked.push('Cấn gấp'); }
    }

    if (/lấy gấp|in gấp|trong ngày|lấy liền/.test(s)) {
      this.setDeliverySpeed('rush');
      picked.push('⚡ Lấy gấp');
    } else {
      this.setDeliverySpeed('standard');
    }

    this.toggleAdvancedSpecs(false);
    this.onCustomQtyInput();
    this.updateSpecSummary();

    if (statusEl) {
      statusEl.textContent = `✅ Đã tự điền: ${picked.join(' • ')}`;
      statusEl.style.display = 'block';
    }
  },

  renderQtyChips(qtys, unit, activeQty) {
    const el = document.getElementById('portal-qty-chips');
    if (!el) return;
    el.innerHTML = qtys.map(q => `
      <button type="button" class="qty-chip ${Number(q) === Number(activeQty) ? 'active' : ''}" data-q="${q}" onclick="Portal.pickQuickQty(${q})">
        ${Number(q).toLocaleString('vi-VN')} ${this.esc(unit)}
      </button>
    `).join('');
  },

  pickQuickQty(qty) {
    document.getElementById('wp-qty').value = qty;
    document.querySelectorAll('#portal-qty-chips .qty-chip').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.q) === Number(qty));
    });
    this.triggerQuote();
  },

  onCustomQtyInput() {
    const val = Number(document.getElementById('wp-qty').value) || 0;
    document.querySelectorAll('#portal-qty-chips .qty-chip').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.q) === val);
    });
    this.triggerQuote();
  },

  setDeliverySpeed(speed) {
    this.state.deliverySpeed = speed === 'rush' ? 'rush' : 'standard';
    document.querySelectorAll('#portal-speed-bar .speed-chip').forEach(b => {
      b.classList.toggle('active', b.dataset.speed === this.state.deliverySpeed);
    });
    this.triggerQuote();
  },

  renderSpeedButtons() {
    const pd = this.state.portalDelivery || { standard_text: '5 - 6 ngày làm việc', rush_text: 'Trong ngày / 24h' };
    const bStd = document.getElementById('btn-speed-standard');
    const bRush = document.getElementById('btn-speed-rush');
    if (bStd) {
      bStd.innerHTML = `<span class="speed-chip-title">📦 Giao tiêu chuẩn</span><span class="speed-chip-sub">${this.esc(pd.standard_text)} • Giá tốt</span>`;
    }
    if (bRush) {
      bRush.innerHTML = `<span class="speed-chip-title">⚡ Lấy gấp</span><span class="speed-chip-sub">${this.esc(pd.rush_text)} • In Nhanh KTS</span>`;
    }
  },

  toggleAdvancedSpecs(forceOpen) {
    const box = document.getElementById('wp-advanced-box');
    const btn = document.getElementById('btn-toggle-advanced');
    if (!box) return;
    const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : (box.style.display === 'none');
    box.style.display = nextOpen ? 'block' : 'none';
    if (btn) btn.textContent = nextOpen ? '▲ Thu gọn' : '⚙️ Tùy chỉnh';
  },

  updateSpecSummary() {
    const el = document.getElementById('wp-spec-summary');
    if (!el) return;
    const g = document.getElementById('wp-group')?.value || 'DIGITAL';
    const w = document.getElementById('wp-width')?.value || '';
    const h = document.getElementById('wp-height')?.value || '';
    if (g === 'LARGE_FORMAT') {
      const matTxt = document.getElementById('wp-lf-material')?.selectedOptions[0]?.textContent || 'Bạt Hiflex';
      el.innerHTML = `<strong>Quy cách:</strong> ${w}×${h}mm • ${this.esc(matTxt)}`;
    } else if (g === 'DOCUMENT_SPIRAL') {
      el.innerHTML = `<strong>Quy cách:</strong> Tài liệu A4 • Đóng lò xo`;
    } else {
      const paperTxt = document.getElementById('wp-paper')?.selectedOptions[0]?.textContent || 'Couche 150gsm';
      const sidesTxt = document.getElementById('wp-sides')?.value === '1' ? 'In 1 mặt' : 'In 2 mặt';
      const lamTxt = document.getElementById('wp-lam')?.selectedOptions[0]?.textContent || 'Không cán màng';
      const extras = [];
      if (document.getElementById('wp-diecut')?.checked) extras.push('Bế demi');
      if (document.getElementById('wp-fold')?.checked) extras.push('Cấn gấp');
      el.innerHTML = `<strong>Quy cách:</strong> ${w}×${h}mm • ${this.esc(paperTxt)} • ${sidesTxt} • ${this.esc(lamTxt)}${extras.length ? ' • ' + extras.join(', ') : ''}`;
    }
  },

  setupDragDrop() {
    const dz = document.getElementById('wp-dropzone');
    if (!dz) return;
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', e => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        this.uploadDesignFile(e.dataTransfer.files[0]);
      }
    });
  },

  async loadCatalog() {
    try {
      const res = await fetch('/api/portal/catalog');
      const data = await res.json();
      this.state.catalog = data;
      this.state.tierEnabled = data.tier_system_enabled !== false;
      this.state.portalDelivery = data.portal_delivery || {
        standard_text: '5 - 6 ngày làm việc', standard_days: 6,
        rush_text: 'Trong ngày / 24h', rush_days: 1
      };
      this.applyTierVisibility();
      this.renderSpeedButtons();

      if (data.company?.company_name) {
        document.getElementById('portal-company-name').textContent = `${data.company.company_name} — WEB-TO-PRINT`;
      }

      // Nạp danh sách giấy
      const paperSel = document.getElementById('wp-paper');
      if (paperSel && Array.isArray(data.papers) && data.papers.length > 0) {
        paperSel.innerHTML = data.papers.map(p => `<option value="${this.esc(p.code)}">${this.esc(p.name)}</option>`).join('');
      }

      // Nạp sản phẩm mẫu (Preset chips)
      const chipsEl = document.getElementById('portal-preset-chips');
      const presets = (data.presets || []).slice(0, 10);
      if (chipsEl) {
        if (presets.length === 0) {
          chipsEl.innerHTML = `
            <button type="button" class="preset-chip" onclick="Portal.applyQuickPreset('Namecard C300','DIGITAL',90,54,5,'hộp',100,'C300',2,'MATTE_2S',false)">💼 Namecard C300</button>
            <button type="button" class="preset-chip" onclick="Portal.applyQuickPreset('Tờ rơi A5','DIGITAL',148,210,500,'tờ',1,'C150',2,'NONE',false)">📄 Tờ rơi A5</button>
            <button type="button" class="preset-chip" onclick="Portal.applyQuickPreset('Sticker Decal 6x6cm','DIGITAL',60,60,500,'con',1,'DECAL',1,'NONE',true)">🏷️ Sticker Decal 6x6cm</button>
            <button type="button" class="preset-chip" onclick="Portal.applyQuickPreset('Bạt Hiflex 2x1m','LARGE_FORMAT',2000,1000,1,'tấm',1,'HIFLEX',1,'NONE',false)">🪧 Bạt Hiflex</button>
          `;
        } else {
          chipsEl.innerHTML = presets.map(p => `
            <button type="button" class="preset-chip" data-pid="${this.esc(p.id)}" onclick="Portal.applyPreset('${this.esc(p.id)}')">
              ${this.esc(p.name)}
            </button>
          `).join('');
        }
      }

      this.renderTiersGrid();
    } catch (e) {
      console.error('Lỗi tải catalog portal:', e);
    }
  },

  applyTierVisibility() {
    const enabled = this.state.tierEnabled !== false;
    const tierPill = document.querySelector('.nav-pills .pill[data-sec="tiers"]');
    if (tierPill) tierPill.style.display = enabled ? '' : 'none';
    const tierSec = document.getElementById('sec-tiers');
    if (tierSec && !enabled) {
      tierSec.classList.remove('active');
      if (this.state.activeSection === 'tiers') this.switchSection('order');
    }
    const qTier = document.getElementById('wp-quote-tier');
    if (qTier) qTier.style.display = enabled ? '' : 'none';
    const qPrio = document.getElementById('wp-priority-note');
    if (qPrio) qPrio.style.display = enabled ? '' : 'none';
    const banner = document.getElementById('portal-member-banner');
    if (banner && !enabled) banner.style.display = 'none';
  },

  applyQuickPreset(name, group, w, h, qty, unit, pcsPerUnit, paper, sides, lam, diecut) {
    document.getElementById('wp-group').value = group;
    this.onGroupChange(false);
    document.getElementById('wp-name').value = name;
    document.getElementById('wp-width').value = w;
    document.getElementById('wp-height').value = h;
    document.getElementById('wp-qty').value = qty;
    this.state.unit = unit;
    this.state.pcsPerUnit = pcsPerUnit || 1;
    if (group === 'DIGITAL') {
      const pSel = document.getElementById('wp-paper');
      if ([...pSel.options].some(o => o.value === paper)) pSel.value = paper;
      document.getElementById('wp-sides').value = String(sides || 2);
      document.getElementById('wp-lam').value = lam || 'NONE';
      document.getElementById('wp-diecut').checked = !!diecut;
    } else if (group === 'LARGE_FORMAT') {
      document.getElementById('wp-lf-material').value = paper || 'HIFLEX';
    }
    this.triggerQuote();
  },

  applyPreset(id) {
    const p = (this.state.catalog.presets || []).find(x => x.id === id);
    if (!p) return;
    this.state.activePresetId = id;
    document.querySelectorAll('.preset-chip').forEach(el => el.classList.toggle('active', el.dataset.pid === id));

    const group = ['DIGITAL', 'LARGE_FORMAT', 'DOCUMENT_SPIRAL'].includes(p.group_type) ? p.group_type : 'DIGITAL';
    document.getElementById('wp-group').value = group;
    this.onGroupChange(false);
    document.getElementById('wp-name').value = p.name;
    if (p.width > 0) document.getElementById('wp-width').value = p.width;
    if (p.height > 0) document.getElementById('wp-height').value = p.height;
    if (p.quantity > 0) document.getElementById('wp-qty').value = p.quantity;
    this.state.unit = p.unit || 'cái';
    this.state.pcsPerUnit = Number(p.pcs_per_unit) || 1;

    const cfg = p.config || {};
    if (group === 'DIGITAL') {
      const pSel = document.getElementById('wp-paper');
      if (cfg.paper && [...pSel.options].some(o => o.value === cfg.paper)) pSel.value = cfg.paper;
      if (cfg.printSides) document.getElementById('wp-sides').value = String(cfg.printSides);
      if (cfg.lamination) document.getElementById('wp-lam').value = cfg.lamination;
      document.getElementById('wp-diecut').checked = Array.isArray(cfg.finishing) && cfg.finishing.includes('DIE_CUT_DEMI');
      document.getElementById('wp-fold').checked = Array.isArray(cfg.finishing) && cfg.finishing.includes('FOLD');
    } else if (group === 'LARGE_FORMAT' && cfg.material) {
      document.getElementById('wp-lf-material').value = cfg.material;
    }
    this.triggerQuote();
  },

  onGroupChange(recalc = true) {
    const g = document.getElementById('wp-group').value;
    document.getElementById('wp-digital-opts').style.display = g === 'DIGITAL' ? '' : 'none';
    document.getElementById('wp-lf-opts').style.display = g === 'LARGE_FORMAT' ? '' : 'none';
    if (g === 'LARGE_FORMAT') {
      this.state.unit = 'tấm';
      this.state.pcsPerUnit = 1;
      if (Number(document.getElementById('wp-width').value) < 300) {
        document.getElementById('wp-width').value = 1000;
        document.getElementById('wp-height').value = 2000;
        document.getElementById('wp-qty').value = 1;
      }
    } else if (g === 'DOCUMENT_SPIRAL') {
      this.state.unit = 'cuốn';
      this.state.pcsPerUnit = 1;
      document.getElementById('wp-width').value = 210;
      document.getElementById('wp-height').value = 297;
    }
    if (recalc) this.triggerQuote();
  },

  collectPricingInput() {
    const baseGroup = document.getElementById('wp-group').value;
    const width = Number(document.getElementById('wp-width').value) || 148;
    const height = Number(document.getElementById('wp-height').value) || 210;
    const quantity = Math.max(1, Number(document.getElementById('wp-qty').value) || 1);
    const productName = document.getElementById('wp-name').value.trim() || 'Ấn phẩm in';
    const isRush = this.state.deliverySpeed === 'rush';

    if (baseGroup === 'LARGE_FORMAT') {
      return {
        group: 'LARGE_FORMAT', productName, width, height, quantity,
        material: document.getElementById('wp-lf-material').value,
        unit: this.state.unit || 'tấm',
        is_rush: isRush,
        include_vat: true
      };
    }
    if (baseGroup === 'DOCUMENT_SPIRAL') {
      return {
        group: 'DOCUMENT_SPIRAL', productName, width, height, quantity,
        so_luong_cuon: quantity, so_to_ruot: 50,
        unit: 'cuốn',
        is_rush: isRush,
        include_vat: true
      };
    }

    const paper = document.getElementById('wp-paper').value || 'C150';
    const sides = Number(document.getElementById('wp-sides').value) || 2;
    const lam = document.getElementById('wp-lam').value || 'NONE';
    const finishing = [];
    if (document.getElementById('wp-diecut').checked) finishing.push('DIE_CUT_DEMI');
    if (document.getElementById('wp-fold').checked) finishing.push('FOLD');

    // Gửi đầy đủ thông số để hệ thống tự động so sánh giá tốt nhất giữa In Nhanh KTS và In Offset (kể cả nấc SL cao hơn của Offset)
    return {
      group: 'DIGITAL',
      portal_card: this.state.activeCard || 'custom',
      productName, width, height, quantity,
      pcsPerUnit: this.state.pcsPerUnit || 1,
      unit: this.state.unit || 'tờ',
      paper, printSides: sides, lamination: lam, finishing,
      is_rush: isRush,
      include_vat: true
    };
  },

  triggerQuote() {
    this.updateSpecSummary();
    clearTimeout(this.state.quoteTimer);
    this.state.quoteTimer = setTimeout(() => this.fetchQuote(), 180);
  },

  async fetchQuote() {
    const input = this.collectPricingInput();
    try {
      const res = await fetch('/api/portal/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      });
      const q = await res.json();
      if (!res.ok) {
        document.getElementById('wp-quote-specs').innerHTML = `<span style="color:var(--rose);">⚠ ${this.esc(q.error || 'Thông số chưa hợp lệ')}</span>`;
        this.state.currentQuote = null;
        return;
      }
      this.state.currentQuote = { ...q, input };
      document.getElementById('wp-quote-specs').textContent = `${q.productName} • ${q.quantity} ${q.unit}${q.specs ? ' • ' + q.specs : ''}`;
      document.getElementById('wp-list-price').textContent = this.vnd(q.list_price);
      document.getElementById('wp-unit-price').textContent = `${this.vnd(q.unit_price)} / ${q.unit}`;
      document.getElementById('wp-final-total').textContent = this.vnd(q.final_total);

      const discRow = document.getElementById('wp-discount-row');
      if (q.tier_discount_pct > 0) {
        discRow.style.display = 'flex';
        document.getElementById('wp-discount-pct').textContent = q.tier_discount_pct;
        document.getElementById('wp-discount-amt').textContent = '-' + this.vnd(q.tier_discount_amount);
      } else {
        discRow.style.display = 'none';
      }

      const vatRow = document.getElementById('wp-vat-row');
      const vatLabel = document.getElementById('wp-vat-label');
      const vatRate = (q.vat_rate !== undefined && q.vat_rate !== null && Number.isFinite(Number(q.vat_rate)))
        ? Number(q.vat_rate)
        : 8;
      if (vatLabel) vatLabel.textContent = `Thuế VAT (${vatRate}%):`;
      if (vatRow) {
        if (q.vat_amount > 0 || (q.input?.include_vat !== false && vatRate === 0 && q.vat_rate !== undefined)) {
          vatRow.style.display = 'flex';
          document.getElementById('wp-vat-amt').textContent = this.vnd(q.vat_amount || 0);
        } else {
          vatRow.style.display = 'none';
        }
      }

      const methodBadge = document.getElementById('wp-method-badge');
      if (methodBadge) {
        if (q.group === 'OFFSET') {
          const optText = q.price_optimization_note
            ? this.esc(q.price_optimization_note)
            : 'Giá tiết kiệm SL lớn';
          methodBadge.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:700; padding:3px 9px; border-radius:999px; background:#dcfce7; color:#15803d; border:1px solid #86efac;">🏭 In Offset (${optText})</span>`;
        } else if (q.group === 'DIGITAL') {
          const reason = input.is_rush ? 'Lấy gấp trong ngày' : 'Số lượng ít • Giá tốt nhất';
          methodBadge.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:700; padding:3px 9px; border-radius:999px; background:#fef3c7; color:#b45309; border:1px solid #fcd34d;">⚡ In Nhanh KTS (${reason})</span>`;
        } else {
          methodBadge.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:700; padding:3px 9px; border-radius:999px; background:#e0f2fe; color:#0369a1; border:1px solid #7dd3fc;">🖨️ ${this.esc(q.groupLabel || q.group)}</span>`;
        }
      }

      const tierOn = q.tier_system_enabled !== false && !!q.tier;
      const qTierEl = document.getElementById('wp-quote-tier');
      const qPrioEl = document.getElementById('wp-priority-note');
      if (tierOn) {
        if (qTierEl) { qTierEl.style.display = ''; qTierEl.textContent = `${q.tier.icon} ${q.tier.name}`; }
        if (qPrioEl) { qPrioEl.style.display = ''; qPrioEl.textContent = `⏱ Ưu tiên ${q.tier.name}: ${q.tier.priority_label} — ${q.tier.rush_slot}`; }
      } else {
        if (qTierEl) qTierEl.style.display = 'none';
        if (qPrioEl) {
          const pd = this.state.portalDelivery || { standard_text: '5 - 6 ngày làm việc', rush_text: 'Trong ngày / 24h' };
          qPrioEl.style.display = '';
          qPrioEl.textContent = input.is_rush
            ? `⚡ Tiến độ dự kiến: ${pd.rush_text} (In Nhanh KTS)`
            : `⏱ Tiến độ dự kiến: ${pd.standard_text} (${q.group === 'OFFSET' ? 'In Offset' : 'In Nhanh KTS'})`;
        }
      }
    } catch (e) {
      console.error('Quote error:', e);
    }
  },

  async uploadDesignFile(file) {
    if (!file) return;
    if (!this.state.customer) {
      alert('Vui lòng đăng nhập tài khoản khách hàng trước khi tải file thiết kế lên hệ thống!');
      this.openAuthModal('login');
      return;
    }
    const label = document.getElementById('wp-upload-label');
    const pfBox = document.getElementById('wp-preflight-box');
    label.textContent = `⏳ Đang tải lên & chạy AI Preflight kiểm tra "${file.name}" (${(file.size / 1024 / 1024).toFixed(2)} MB)...`;
    if (pfBox) pfBox.style.display = 'none';
    this.state.lastPreflight = null;

    const qInput = this.state.currentQuote?.input || {};
    try {
      const res = await fetch('/api/portal/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
          'X-Target-Width': String(qInput.width || qInput.widthMm || ''),
          'X-Target-Height': String(qInput.height || qInput.heightMm || ''),
          'X-Expected-Sides': String(qInput.sides || '')
        },
        body: file
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Tải file thất bại');
      const finalUrl = /^https?:\/\//i.test(data.file_url) ? data.file_url : (window.location.origin + data.file_url);
      document.getElementById('wp-file-url').value = finalUrl;
      label.innerHTML = `<span style="color:#16a34a; font-weight:600;">✅ Đã tải file thành công${data.storage === 'GOOGLE_DRIVE' ? ' (lưu trên Google Drive)' : ''}: <strong>${this.esc(data.file_name)}</strong></span>`;
      if (data.preflight) {
        this.state.lastPreflight = data.preflight;
        this.renderPreflightReport(data.preflight);
      }
    } catch (err) {
      label.innerHTML = `<span style="color:var(--rose);">❌ ${this.esc(err.message)}</span>`;
    }
  },

  renderPreflightReport(pf) {
    const box = document.getElementById('wp-preflight-box');
    if (!box || !pf) return;
    const isPass = pf.status === 'PASS';
    const isWarn = pf.status === 'WARN';
    const bg = isPass ? '#f0fdf4' : (isWarn ? '#fffbeb' : '#fef2f2');
    const bd = isPass ? '#86efac' : (isWarn ? '#fcd34d' : '#fca5a5');
    const titleColor = isPass ? '#15803d' : (isWarn ? '#b45309' : '#b91c1c');
    const badge = isPass ? '✅ ĐẠT CHUẨN IN' : (isWarn ? '⚠️ CẦN LƯU Ý NHẸ' : '❌ PHÁT HIỆN LỖI FILE');

    const checksHtml = (pf.checks || []).map(c => {
      const ico = c.status === 'pass' ? '✅' : (c.status === 'warn' ? '⚠️' : '❌');
      const clr = c.status === 'pass' ? '#166534' : (c.status === 'warn' ? '#92400e' : '#991b1b');
      return `<div style="margin-top:4px; color:${clr};">${ico} <strong>${this.esc(c.label)}:</strong> ${this.esc(c.detail)}</div>`;
    }).join('');

    box.style.background = bg;
    box.style.border = `1px solid ${bd}`;
    box.style.display = 'block';
    box.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:6px;">
        <strong style="color:${titleColor}; font-size:13px;">🤖 AI Preflight: ${badge}</strong>
        <span style="font-size:11.5px; font-weight:700; color:${titleColor};">Điểm chất lượng: ${pf.score}/100</span>
      </div>
      <div style="font-size:11.5px; color:#475569; margin-bottom:4px;">
        ${this.esc(pf.file_type)} • ${pf.file_size_mb} MB${pf.detected_width_mm ? ` • ${pf.detected_width_mm}×${pf.detected_height_mm}mm` : ''}${pf.dpi ? ` • ${pf.dpi} DPI` : ''}${pf.pages > 1 ? ` • ${pf.pages} trang` : ''}
      </div>
      ${checksHtml}
    `;
  },

  async submitOrder() {
    if (!this.state.customer) {
      this.openAuthModal('login');
      return;
    }
    if (!this.state.currentQuote) {
      alert('Vui lòng kiểm tra lại thông số báo giá hợp lệ trước khi đặt in!');
      return;
    }
    const fileUrl = document.getElementById('wp-file-url').value.trim();
    const address = document.getElementById('wp-address').value.trim();
    const notes = document.getElementById('wp-notes').value.trim();
    const fb = document.getElementById('wp-order-feedback');
    const btn = document.getElementById('btn-submit-wp-order');

    btn.disabled = true;
    btn.textContent = '⏳ Đang gửi đơn vào xưởng...';
    fb.innerHTML = '';

    try {
      const res = await fetch('/api/portal/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pricing_input: this.state.currentQuote.input,
          productName: this.state.currentQuote.productName,
          include_vat: this.state.currentQuote.input.include_vat,
          file_url: fileUrl,
          preflight_summary: this.state.lastPreflight?.summary || '',
          shipping_address: address,
          notes
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Đặt in thất bại');

      fb.innerHTML = `<div style="background:#f0fdf4; border:1px solid #86efac; padding:10px; border-radius:8px; color:#166534;">
        ✅ <strong>Đặt in thành công!</strong> Mã đơn: <strong>${this.esc(data.code)}</strong><br>
        Tổng cộng: <strong>${this.vnd(data.total_selling)}</strong> • Dự kiến giao: <strong>${this.esc(data.delivery_deadline)}</strong>
      </div>`;

      await this.loadMe();
      if (data.vietqr && data.vietqr.qr_url && data.total_selling > 0) {
        this.openVietQrModal(data.order_id, data.code, data.vietqr);
      } else {
        setTimeout(() => this.switchSection('orders'), 1200);
      }
    } catch (err) {
      fb.innerHTML = `<span style="color:var(--rose);">❌ ${this.esc(err.message)}</span>`;
    } finally {
      btn.disabled = false;
      btn.textContent = '🚀 ĐẶT IN NGAY';
    }
  },

  vietQrPollTimer: null,

  async openVietQrModal(orderId, orderCode = '', preloadedQr = null) {
    const modal = document.getElementById('portal-vietqr-modal');
    const body = document.getElementById('portal-vietqr-body');
    const statusEl = document.getElementById('portal-vietqr-status');
    if (!modal || !body) return;
    if (this.vietQrPollTimer) clearInterval(this.vietQrPollTimer);

    body.innerHTML = '<div style="padding:24px; color:var(--muted);">⏳ Đang tạo mã VietQR...</div>';
    statusEl.innerHTML = '🔄 Hệ thống đang chờ xác nhận chuyển khoản tự động (kiểm tra mỗi 5 giây)...';
    modal.classList.add('active');

    let qr = preloadedQr;
    let code = orderCode;
    if (!qr) {
      try {
        const res = await fetch(`/api/portal/orders/${encodeURIComponent(orderId)}/vietqr`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Không tải được mã VietQR');
        qr = data.vietqr;
        code = data.order.code;
      } catch (err) {
        body.innerHTML = `<div style="color:var(--rose); padding:14px;">❌ ${this.esc(err.message)}</div>`;
        return;
      }
    }

    body.innerHTML = `
      <div style="font-size:13px; color:#334155; margin-bottom:8px;">
        Quét mã QR bằng ứng dụng ngân hàng để thanh toán đơn <strong style="color:#0284c7;">${this.esc(code)}</strong>
      </div>
      ${qr.qr_url
        ? `<img src="${this.esc(qr.qr_url)}" alt="VietQR" style="width:240px; max-width:100%; border-radius:12px; border:1px solid #e2e8f0; margin:6px auto; display:block;">`
        : '<div style="color:var(--rose);">Chưa cấu hình số tài khoản ngân hàng.</div>'}
      <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:10px 12px; text-align:left; font-size:12.5px; margin-top:8px; line-height:1.6;">
        <div><strong>Ngân hàng:</strong> ${this.esc(qr.bank_name)}</div>
        <div><strong>Số tài khoản:</strong> <code style="font-weight:700; color:#0f172a;">${this.esc(qr.account_no)}</code></div>
        <div><strong>Chủ tài khoản:</strong> ${this.esc(qr.account_name)}</div>
        <div><strong>Số tiền:</strong> <strong style="color:#0284c7; font-size:14px;">${this.vnd(qr.amount)}</strong></div>
        <div><strong>Nội dung CK:</strong> <code style="font-weight:700; color:#dc2626;">${this.esc(qr.transfer_content)}</code></div>
      </div>
    `;

    // Tự động kiểm tra trạng thái thanh toán mỗi 5 giây
    this.vietQrPollTimer = setInterval(async () => {
      try {
        const r = await fetch(`/api/portal/orders/${encodeURIComponent(orderId)}/vietqr`);
        if (!r.ok) return;
        const d = await r.json();
        if (d.order && (d.order.payment_status === 'PAID' || d.order.payment_status === 'PARTIAL')) {
          clearInterval(this.vietQrPollTimer);
          this.vietQrPollTimer = null;
          statusEl.innerHTML = `<div style="background:#f0fdf4; border:1px solid #86efac; padding:10px; border-radius:8px; color:#15803d; font-weight:700;">
            🎉 Đã nhận thanh toán thành công! Đơn hàng đã được tự động xác nhận.
          </div>`;
          this.loadMyOrders(true);
        }
      } catch (_) {}
    }, 5000);
  },

  closeVietQrModal() {
    if (this.vietQrPollTimer) {
      clearInterval(this.vietQrPollTimer);
      this.vietQrPollTimer = null;
    }
    document.getElementById('portal-vietqr-modal')?.classList.remove('active');
    if (this.state.activeSection === 'order') this.switchSection('orders');
  },

  // ==================== AUTH ====================
  async loadMe() {
    try {
      const res = await fetch('/api/portal/auth/me');
      const data = await res.json();
      this.state.customer = data.authenticated ? data.customer : null;
      this.renderUserBar();
      this.renderTiersGrid();
      if (this.state.customer) {
        const addrEl = document.getElementById('wp-address');
        if (addrEl && !addrEl.value && this.state.customer.address) addrEl.value = this.state.customer.address;
      }
      this.fetchQuote();
    } catch (e) { console.error(e); }
  },

  renderUserBar() {
    const bar = document.getElementById('portal-user-bar');
    const banner = document.getElementById('portal-member-banner');
    const c = this.state.customer;
    if (!c) {
      bar.innerHTML = `<button class="btn btn-primary btn-sm" onclick="Portal.openAuthModal('login')">👤 Đăng Nhập / Đăng Ký</button>`;
      banner.style.display = 'none';
      return;
    }
    const t = c.tier;
    const tierOn = this.state.tierEnabled !== false && c.tier_system_enabled !== false && !!t;
    bar.innerHTML = `
      ${tierOn ? `<span class="tier-badge">${t.icon} ${this.esc(t.name)}</span>` : ''}
      <span style="font-size:13px; font-weight:600;">${this.esc(c.name)}</span>
      <button class="btn btn-secondary btn-sm" onclick="Portal.logout()">Đăng xuất</button>
    `;
    if (!tierOn) {
      banner.style.display = 'none';
      return;
    }
    banner.style.display = 'block';
    document.getElementById('mb-name').textContent = `${c.name} (${c.code || c.phone})`;
    document.getElementById('mb-tier-badge').textContent = `${t.icon} ${t.name}`;
    document.getElementById('mb-discount').textContent = t.effective_discount_pct > 0 ? `Ưu đãi giảm ${t.effective_discount_pct}%` : 'Giá chuẩn niêm yết';
    document.getElementById('mb-perk').textContent = `⚡ Quyền lợi: ${t.priority_label} — ${t.rush_slot}`;
    document.getElementById('mb-month').textContent = t.current_month;
    document.getElementById('mb-rev').textContent = this.vnd(t.monthly_revenue);

    if (t.next_tier) {
      const pct = Math.min(100, Math.round((t.monthly_revenue / (t.next_tier.min_monthly_revenue || 1)) * 100));
      document.getElementById('mb-progress').style.width = pct + '%';
      document.getElementById('mb-next-hint').textContent = `Cần thêm ${this.vnd(t.amount_to_next_tier)} để lên ${t.next_tier.icon} ${t.next_tier.name} (giảm ${t.next_tier.discount_pct}%)`;
    } else {
      document.getElementById('mb-progress').style.width = '100%';
      document.getElementById('mb-next-hint').textContent = '🎉 Bạn đang ở hạng cao nhất với ưu tiên hỏa tốc tối đa!';
    }
  },

  openAuthModal(mode = 'login') {
    this.setAuthMode(mode);
    document.getElementById('auth-feedback').textContent = '';
    document.getElementById('portal-auth-modal').classList.add('active');
  },

  closeAuthModal() {
    document.getElementById('portal-auth-modal').classList.remove('active');
  },

  setAuthMode(mode) {
    document.getElementById('tab-btn-login').classList.toggle('active', mode === 'login');
    document.getElementById('tab-btn-register').classList.toggle('active', mode === 'register');
    document.getElementById('auth-login-form').style.display = mode === 'login' ? '' : 'none';
    document.getElementById('auth-register-form').style.display = mode === 'register' ? '' : 'none';
    document.getElementById('auth-feedback').textContent = '';
  },

  async submitLogin() {
    const identifier = document.getElementById('login-identifier').value.trim();
    const pin = document.getElementById('login-pin').value.trim();
    const fb = document.getElementById('auth-feedback');
    try {
      const res = await fetch('/api/portal/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, pin })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Đăng nhập thất bại');
      this.closeAuthModal();
      await this.loadMe();
      if (this.state.activeSection === 'orders') this.loadMyOrders();
    } catch (err) {
      fb.textContent = '❌ ' + err.message;
    }
  },

  async submitRegister() {
    const name = document.getElementById('reg-name').value.trim();
    const phone = document.getElementById('reg-phone').value.trim();
    const address = document.getElementById('reg-address').value.trim();
    const pin = document.getElementById('reg-pin').value.trim();
    const fb = document.getElementById('auth-feedback');
    try {
      const res = await fetch('/api/portal/auth/register', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, phone, address, pin })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Đăng ký thất bại');
      this.closeAuthModal();
      await this.loadMe();
    } catch (err) {
      fb.textContent = '❌ ' + err.message;
    }
  },

  async logout() {
    await fetch('/api/portal/auth/logout', { method: 'POST' });
    this.state.customer = null;
    this.renderUserBar();
    this.fetchQuote();
    if (this.state.activeSection === 'orders') this.renderOrdersEmpty();
  },

  // ==================== ORDERS & TRACKING ====================
  switchSection(sec) {
    this.state.activeSection = sec;
    document.querySelectorAll('.nav-pills .pill').forEach(p => p.classList.toggle('active', p.dataset.sec === sec));
    document.querySelectorAll('.section').forEach(s => s.classList.toggle('active', s.id === `sec-${sec}`));
    if (sec === 'orders') this.loadMyOrders();
    if (sec === 'tiers') this.renderTiersGrid();
  },

  renderTrackerHtml(tracking) {
    const step = tracking?.step || 1;
    const steps = [
      { n: 1, ico: '📩', title: 'Gửi đặt in' },
      { n: 2, ico: '🔍', title: 'Kiểm tra & Xác nhận' },
      { n: 3, ico: '🖨️', title: 'Đang in' },
      { n: 4, ico: '📦', title: 'Đã có hàng' },
      { n: 5, ico: step >= 6 ? '✅' : '🚚', title: step >= 6 ? 'Hoàn tất giao' : 'Đang giao' }
    ];
    if (step === 0) {
      return `<div style="margin-top:10px; color:var(--rose); font-weight:700;">❌ Đơn hàng đã hủy</div>`;
    }
    return `<div class="tracker">${steps.map(st => {
      const cls = step > st.n || (step >= 6 && st.n === 5) ? 'done' : (step === st.n ? 'current' : '');
      return `<div class="track-step ${cls}"><span class="ico">${st.ico}</span><strong>${st.title}</strong></div>`;
    }).join('')}</div>`;
  },

  renderOrdersEmpty() {
    document.getElementById('portal-orders-list').innerHTML = `
      <div class="card" style="text-align:center; padding:36px;">
        <div style="font-size:32px; margin-bottom:8px;">🔐</div>
        <div style="font-size:15px; font-weight:700; margin-bottom:6px;">Đăng nhập để xem toàn bộ đơn hàng của bạn</div>
        <p style="font-size:13px; color:var(--muted); margin-bottom:14px;">Theo dõi tiến độ thời gian thực và tích lũy doanh số lên hạng Bạc / Vàng / Kim Cương.</p>
        <button class="btn btn-primary" onclick="Portal.openAuthModal('login')">👤 Đăng Nhập Ngay</button>
      </div>`;
  },

  async loadMyOrders(silent = false) {
    const el = document.getElementById('portal-orders-list');
    if (!this.state.customer) { this.renderOrdersEmpty(); return; }
    if (!silent) el.innerHTML = '<div class="card" style="color:var(--muted);">⏳ Đang tải danh sách đơn hàng...</div>';
    try {
      const res = await fetch('/api/portal/orders');
      const orders = await res.json();
      if (!res.ok) throw new Error(orders.error || 'Lỗi tải đơn hàng');
      if (!orders.length) {
        el.innerHTML = `<div class="card" style="text-align:center; padding:30px; color:var(--muted);">Bạn chưa có đơn hàng nào. Hãy chuyển sang mục <strong>⚡ Báo Giá &amp; Đặt In</strong> để lên đơn đầu tiên!</div>`;
        return;
      }
      el.innerHTML = orders.map(o => `
        <div class="order-item-card">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:10px;">
            <div>
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <strong style="font-size:15px; color:#38bdf8;">${this.esc(o.code)}</strong>
                <span class="tier-badge">${this.esc(o.tracking.label)}</span>
                ${o.priority_level && o.priority_level !== 'NORMAL' ? `<span style="font-size:11px; padding:2px 8px; border-radius:999px; background:rgba(245,158,11,0.18); color:#fbbf24; font-weight:700;">⚡ Ưu tiên</span>` : ''}
              </div>
              <div style="font-size:12px; color:var(--muted); margin-top:4px;">
                Ngày đặt: ${this.fmtDate(o.created_at)} • Dự kiến giao: <strong>${this.esc(o.delivery_deadline || 'Theo thỏa thuận')}</strong>
                ${o.tracking_code ? ` • Vận đơn: <strong>${this.esc(o.tracking_code)}</strong>` : ''}
              </div>
            </div>
            <div class="order-price-box" style="text-align:right;">
              <div style="font-size:16px; font-weight:800; color:var(--text);">${this.vnd(o.total_selling)}</div>
              <div style="font-size:11.5px; font-weight:600; color:${o.remaining_amount > 0 ? '#d97706' : '#16a34a'};">
                ${o.remaining_amount > 0 ? `Còn thanh toán: ${this.vnd(o.remaining_amount)}` : '✓ Đã thanh toán đủ'}
              </div>
              ${o.remaining_amount > 0 && o.status !== 'CANCELLED' ? `<button class="btn btn-primary btn-sm" style="margin-top:6px; padding:4px 10px; font-size:11.5px;" onclick="Portal.openVietQrModal('${o.id}', '${this.esc(o.code)}')">💳 Thanh Toán VietQR</button>` : ''}
            </div>
          </div>
          <div style="margin-top:10px; font-size:13px; color:var(--text);">
            ${(o.items || []).map(it => `
              <div style="padding:6px 10px; background:var(--surface); border-radius:8px; margin-bottom:4px;">
                <strong>${this.esc(it.item_name)}</strong> — SL: <strong>${it.quantity} ${this.esc(it.unit)}</strong>
                ${it.specs ? `<div style="font-size:11.5px; color:var(--muted);">${this.esc(it.specs)}</div>` : ''}
                ${it.file_url ? `<div style="font-size:11.5px; margin-top:2px;">📎 <a href="${this.esc(it.file_url)}" target="_blank" rel="noopener">Xem file thiết kế đã gửi</a></div>` : ''}
              </div>
            `).join('')}
          </div>
          ${this.renderTrackerHtml(o.tracking)}
        </div>
      `).join('');
    } catch (err) {
      el.innerHTML = `<div class="card" style="color:var(--rose);">❌ ${this.esc(err.message)}</div>`;
    }
  },

  async trackPublicOrder() {
    const code = document.getElementById('track-code').value.trim();
    const phone = document.getElementById('track-phone').value.trim();
    const out = document.getElementById('track-result');
    out.innerHTML = '<span style="color:var(--muted);">⏳ Đang tra cứu...</span>';
    try {
      const res = await fetch(`/api/portal/track?code=${encodeURIComponent(code)}&phone=${encodeURIComponent(phone)}`);
      const o = await res.json();
      if (!res.ok) throw new Error(o.error || 'Không tìm thấy đơn hàng');
      out.innerHTML = `
        <div class="order-item-card" style="margin-bottom:0;">
          <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px;">
            <div>
              <strong style="font-size:16px; color:#38bdf8;">${this.esc(o.code)}</strong> — ${this.esc(o.customer_name)}
              <div style="font-size:12px; color:var(--muted);">Trạng thái: <strong style="color:#fff;">${this.esc(o.tracking.label)}</strong> • Hạn giao: ${this.esc(o.delivery_deadline || 'Theo thỏa thuận')}</div>
            </div>
            <strong style="font-size:16px;">${this.vnd(o.total_selling)}</strong>
          </div>
          ${this.renderTrackerHtml(o.tracking)}
        </div>`;
    } catch (err) {
      out.innerHTML = `<div style="color:var(--rose);">❌ ${this.esc(err.message)}</div>`;
    }
  },

  renderTiersGrid() {
    const grid = document.getElementById('portal-tiers-grid');
    if (!grid) return;
    const tiers = this.state.catalog.tiers || [];
    const currentCode = this.state.customer?.tier?.code || '';
    grid.innerHTML = tiers.map(t => `
      <div class="tier-card ${t.code === currentCode ? 'active-tier' : ''}">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <span style="font-size:26px;">${t.icon}</span>
          ${t.code === currentCode ? '<span class="tier-badge">Hạng của bạn</span>' : ''}
        </div>
        <h3 style="font-size:17px; font-weight:800; color:${t.color};">${this.esc(t.name)}</h3>
        <div style="font-size:12.5px; color:var(--muted);">
          Doanh số tháng: <strong style="color:var(--text);">${t.min_monthly_revenue > 0 ? '≥ ' + this.vnd(t.min_monthly_revenue) : 'Mọi khách hàng'}</strong>
        </div>
        <div style="font-size:22px; font-weight:800; color:#22c55e;">Giảm ${t.discount_pct}%</div>
        <div style="font-size:12.5px; color:var(--text); margin-top:4px;">⚡ ${this.esc(t.priority_label)}</div>
        <div style="font-size:12px; color:var(--muted);">${this.esc(t.rush_slot)}</div>
      </div>
    `).join('');
  }
};

document.addEventListener('DOMContentLoaded', () => Portal.init());

