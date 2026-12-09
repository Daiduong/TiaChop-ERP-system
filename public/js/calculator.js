// public/js/calculator.js - Module Tính Giá & Bình Bài (KTS / Offset / Khổ lớn)
Object.assign(App, {
  // ==========================================
  // 2. PRICING & IMPOSITION ENGINE
  // ==========================================
  setupPricingListeners() {
    this.state.pricingGroup = this.state.pricingGroup || 'DIGITAL';
    const card = document.querySelector('#tab-pricing .calculator-card');
    if (!card) return;

    let timer = null;
    const trigger = () => { clearTimeout(timer); timer = setTimeout(() => this.triggerPricingCalculation(), 150); };

    document.querySelectorAll('[data-pricing-group]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.state.erpCalcAutoCompare = false;
        this.state.erpMarginManual = false;
        this.setPricingGroup(btn.dataset.pricingGroup);
      });
    });

    document.getElementById('calc-preset').addEventListener('change', (e) => {
      this.state.erpMarginManual = false;
      const p = this.pricingPresets[this.state.pricingGroup].find(x => x.key === e.target.value);
      if (p) this.applyPricingPreset(p);
      this.updateErpSpecSummary();
      trigger();
    });

    card.querySelectorAll('input, select').forEach(el => {
      if (el.id === 'calc-preset') return;
      el.addEventListener(el.type === 'number' || el.type === 'range' ? 'input' : 'change', () => {
        if (el.id === 'calc-doc-size' || el.id === 'calc-doc-ruot-print') {
          this.updateDocRuotPriceTag();
        }
        if (el.id === 'calc-margin-slider') {
          this.state.erpMarginManual = true;
        }
        this.updateErpSpecSummary();
        trigger();
      });
    });

    document.getElementById('calc-margin-slider').addEventListener('input', (e) => {
      document.getElementById('margin-slider-value').textContent = `${e.target.value}%`;
    });

    this.state.erpCalcSpeed = 'standard';
    this.selectErpProductCard('flyer_a5');
    this.updateDocRuotPriceTag();
    this.loadPresetsFromApi();
  },

  async loadPresetsFromApi() {
    try {
      const res = await fetch('/api/presets');
      if (!res.ok) return;
      const apiPresets = await res.json();
      if (!apiPresets || !apiPresets.length) return;

      const grouped = { DIGITAL: [], OFFSET: [], LARGE_FORMAT: [], DOCUMENT_SPIRAL: [] };
      apiPresets.forEach(p => {
        if (!grouped[p.group_type]) grouped[p.group_type] = [];
        const cfg = p.config || {};
        grouped[p.group_type].push({
          key: p.code,
          name: p.name,
          w: p.width,
          h: p.height,
          qty: p.quantity,
          unit: p.unit,
          pcs: p.pcs_per_unit || 1,
          paper: cfg.paper,
          sides: cfg.printSides,
          lam: cfg.lamination,
          fin: cfg.finishing || [],
          table: cfg.table,
          variants: cfg.variants || (cfg.table ? [cfg.def || 'C150'] : []),
          def: cfg.def,
          material: cfg.material,
          size: cfg.size,
          pages: cfg.pages,
          ruotPrint: cfg.ruotPrint,
          bindingPackage: cfg.bindingPackage,
          frontPrint: cfg.frontPrint,
          backPrint: cfg.backPrint,
          custom: false
        });
      });

      ['DIGITAL', 'OFFSET', 'LARGE_FORMAT', 'DOCUMENT_SPIRAL'].forEach(g => {
        if (grouped[g] && grouped[g].length > 0) {
          grouped[g].push({ key: 'CUSTOM', name: '⚡ Tùy chỉnh tự do kích thước & quy cách', custom: true });
          this.pricingPresets[g] = grouped[g];
        }
      });

      // Render lại danh sách preset cho nhóm hiện tại
      const group = this.state.pricingGroup;
      const presets = this.pricingPresets[group] || [];
      const sel = document.getElementById('calc-preset');
      if (sel) {
        const curVal = sel.value;
        sel.innerHTML = presets.map(p => `<option value="${p.key}">${p.name}</option>`).join('');
        if (presets.some(p => p.key === curVal)) {
          sel.value = curVal;
        } else if (presets.length) {
          this.applyPricingPreset(presets[0]);
          this.triggerPricingCalculation();
        }
      }
    } catch (e) {
      console.warn('Lỗi khi nạp presets động từ API:', e);
    }
  },

  openSaveAsPresetModal() {
    const g = this.state.pricingGroup;
    const w = document.getElementById('calc-width')?.value || '';
    const h = document.getElementById('calc-height')?.value || '';
    const defName = `${this.state.pricingProductName || 'Sản phẩm mới'} (${w}x${h}mm)`;
    
    document.getElementById('quick-preset-name').value = defName;
    document.getElementById('quick-preset-code').value = '';
    document.getElementById('quick-preset-unit').value = this.state.pricingUnit || 'cái';
    document.getElementById('quick-preset-desc').value = '';
    document.getElementById('modal-save-as-preset').classList.add('active');
  },

  async saveCurrentCalculationAsPreset() {
    const name = document.getElementById('quick-preset-name').value.trim();
    if (!name) return alert('Vui lòng nhập tên sản phẩm mẫu!');

    const code = document.getElementById('quick-preset-code').value.trim();
    const unit = document.getElementById('quick-preset-unit').value.trim() || 'cái';
    const description = document.getElementById('quick-preset-desc').value.trim();

    const g = this.state.pricingGroup;
    const v = (id) => document.getElementById(id)?.value;
    const fields = document.querySelector(`.pricing-group-fields[data-group="${g}"]`);
    const finishing = [...fields.querySelectorAll('input[type="checkbox"][value]:checked')].map(c => c.value);

    const config = {};
    const width = parseFloat(v('calc-width')) || 0;
    const height = parseFloat(v('calc-height')) || 0;
    const quantity = parseInt(v('calc-quantity')) || 1;
    let pcs_per_unit = 1;

    if (g === 'DIGITAL') {
      pcs_per_unit = parseInt(v('calc-pcs-per-unit')) || 1;
      config.sheetSize = v('calc-dig-sheet');
      config.paper = v('calc-dig-paper');
      config.printSides = parseInt(v('calc-dig-sides')) || 2;
      config.lamination = v('calc-dig-lam');
      config.finishing = finishing;
    } else if (g === 'OFFSET') {
      const presetSel = document.getElementById('calc-preset')?.value;
      const curPreset = (this.pricingPresets.OFFSET || []).find(p => p.key === presetSel);
      if (curPreset && curPreset.table) {
        config.table = curPreset.table;
        config.def = v('calc-off-variant');
      } else {
        config.sheetSize = v('calc-off-sheet');
        config.paperType = v('calc-off-paper');
        config.gsm = parseFloat(v('calc-off-gsm'));
        config.colorsFront = parseInt(v('calc-off-cf'));
        config.colorsBack = parseInt(v('calc-off-cb'));
        config.lamination = v('calc-off-lam');
      }
    } else if (g === 'LARGE_FORMAT') {
      config.material = v('calc-lf-material');
      config.finishing = finishing;
    } else if (g === 'DOCUMENT_SPIRAL') {
      config.size = v('calc-doc-size') || 'A5';
      config.pages = parseInt(v('calc-doc-pages')) || 160;
      config.ruotPrint = v('calc-doc-ruot-print');
      config.bindingPackage = v('calc-doc-binding-package');
      config.frontPrint = v('calc-doc-front-print');
      config.backPrint = v('calc-doc-back-print');
    }

    const payload = {
      group_type: g,
      code,
      name,
      description,
      unit,
      width,
      height,
      quantity,
      pcs_per_unit,
      config
    };

    try {
      const res = await fetch('/api/presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi khi lưu mẫu');

      alert('✅ Đã lưu thành công sản phẩm mẫu mới vào hệ thống!');
      this.closeModals();
      await this.loadPresetsFromApi();
      if (window.Admin && window.Admin.loadPresets) {
        window.Admin.loadPresets();
      }
    } catch (e) {
      alert('Lỗi: ' + e.message);
    }
  },

  // Cập nhật tag đơn giá in ruột hiển thị trực quan ngay trên form nhập liệu
  updateDocRuotPriceTag() {
    const tag = document.getElementById('doc-ruot-price-tag');
    if (!tag) return;
    const size = (document.getElementById('calc-doc-size')?.value || 'A5').toUpperCase();
    const ruotPrint = (document.getElementById('calc-doc-ruot-print')?.value || '').toLowerCase();
    const isColor = ruotPrint.includes('màu');
    const is2S = ruotPrint.includes('2 mặt');

    let priceText = '350 đ/tờ';
    if (!isColor) {
      if (size === 'A5') priceText = is2S ? '200 đ/tờ' : '225 đ/tờ';
      else if (size === 'A3') priceText = is2S ? '700 đ/tờ' : '500 đ/tờ';
      else priceText = is2S ? '350 đ/tờ' : '250 đ/tờ'; // A4
    } else {
      if (size === 'A5') priceText = is2S ? '1.500 đ/tờ' : '1.000 đ/tờ';
      else if (size === 'A3') priceText = is2S ? '5.000 đ/tờ' : '3.500 đ/tờ';
      else priceText = is2S ? '2.800 đ/tờ' : '1.800 đ/tờ'; // A4
    }
    tag.textContent = `${priceText} (${size})`;
  },

  // Sản phẩm mẫu theo 3 nhóm (kích thước mm)
  pricingPresets: {
    DIGITAL: [
      { key: 'NAMECARD', name: 'Name card 9 x 5.4 cm (hộp 100 con)', w: 90, h: 54, qty: 5, pcs: 100, unit: 'hộp', paper: 'C300', lam: 'MATTE_2S' },
      { key: 'FLYER_A5', name: 'Tờ rơi A5', w: 148, h: 210, qty: 500, pcs: 1, unit: 'tờ', paper: 'C150' },
      { key: 'FLYER_A4', name: 'Tờ rơi / tài liệu A4', w: 210, h: 297, qty: 200, pcs: 1, unit: 'tờ', paper: 'C150' },
      { key: 'A3', name: 'Poster / tài liệu A3', w: 297, h: 420, qty: 50, pcs: 1, unit: 'tờ', paper: 'C200' },
      { key: 'MENU_A4', name: 'Menu A4 cán màng', w: 210, h: 297, qty: 30, pcs: 1, unit: 'tờ', paper: 'C300', lam: 'MATTE_2S' },
      { key: 'VOUCHER', name: 'Voucher 7 x 15 cm', w: 70, h: 150, qty: 500, pcs: 1, unit: 'phiếu', paper: 'C250' },
      { key: 'DECAL_LABEL', name: 'Tem nhãn decal 5 x 5 cm', w: 50, h: 50, qty: 1000, pcs: 1, unit: 'con', paper: 'DECAL', sides: 1, fin: ['DIE_CUT_DEMI'] },
      { key: 'CUSTOM', name: 'Kích thước tùy chỉnh', custom: true }
    ],
    OFFSET: [
      { key: 'FLYER_A5', table: 'FLYER_A5', name: 'Tờ rơi A5 (14.8x20.5cm) in 2 mặt', w: 148, h: 205, qty: 1000, unit: 'tờ', variants: ['C100', 'C150', 'C200', 'C300'], def: 'C150' },
      { key: 'FLYER_A4', table: 'FLYER_A4', name: 'Tờ rơi / Brochure A4 (20.5x29.3cm) in 2 mặt', w: 205, h: 293, qty: 1000, unit: 'tờ', variants: ['C100', 'C150', 'C200', 'C300'], def: 'C150' },
      { key: 'NAMECARD', table: 'NAMECARD', name: 'Namecard C300 cán mờ 2 mặt (hộp 100 cái)', w: 90, h: 54, qty: 5, unit: 'hộp', variants: ['C300'] },
      { key: 'FOLDER', table: 'FOLDER', name: 'Folder / Bìa hồ sơ 22x31x7 cm', w: 220, h: 310, qty: 500, unit: 'cái', variants: ['C300'] },
      { key: 'ENVELOPE_S', table: 'ENVELOPE_S', name: 'Bao thư nhỏ 12 x 22 cm', w: 120, h: 220, qty: 1000, unit: 'cái', variants: ['F100', 'F120'], def: 'F100' },
      { key: 'ENVELOPE_M', table: 'ENVELOPE_M', name: 'Bao thư trung 17 x 23 cm', w: 170, h: 230, qty: 1000, unit: 'cái', variants: ['F100', 'F120'], def: 'F100' },
      { key: 'ENVELOPE_L', table: 'ENVELOPE_L', name: 'Bao thư lớn A4 25 x 34 cm', w: 250, h: 340, qty: 1000, unit: 'cái', variants: ['F100', 'F120'], def: 'F100' },
      { key: 'LETTERHEAD', table: 'LETTERHEAD', name: 'Tiêu đề thư A4 in 1 mặt', w: 210, h: 297, qty: 1000, unit: 'tờ', variants: ['F100', 'F120'], def: 'F100' },
      { key: 'CATALOGUE', table: 'CATALOGUE', name: 'Catalogue A4 bấm ghim (8 - 52 trang)', w: 210, h: 297, qty: 500, unit: 'cuốn', variants: ['P8', 'P12', 'P16', 'P20', 'P24', 'P28', 'P32', 'P36', 'P40', 'P44', 'P48', 'P52'], def: 'P16' },
      { key: 'VOUCHER', table: 'VOUCHER', name: 'Voucher C300 cán mờ (3 kích thước)', w: 54, h: 182, qty: 1000, unit: 'cái', variants: ['5.4x18.2cm', '7x16cm', '9x20cm'], def: '5.4x18.2cm' },
      { key: 'TAG', table: 'TAG', name: 'Tag treo C300 cán mờ đục 1 lỗ (3 kích thước)', w: 45, h: 45, qty: 1000, unit: 'cái', variants: ['45x45mm', '27x90mm', '54x90mm'], def: '45x45mm' },
      { key: 'RED_ENVELOPE', table: 'RED_ENVELOPE', name: 'Bao lì xì C150 (8 x 16 nắp 2.5 cm)', w: 80, h: 160, qty: 1000, unit: 'cái', variants: ['NO_LAM', 'LAM'], def: 'NO_LAM' },
      { key: 'CUSTOM', name: 'Kích thước tùy chỉnh (tính theo công thức kẽm/giấy)', custom: true }
    ],
    LARGE_FORMAT: [
      { key: 'BANNER', name: 'Băng rôn bạt 0.8 x 5 m', w: 5000, h: 800, qty: 2, unit: 'tấm', material: 'HIFLEX', fin: ['EYELET', 'HEM'] },
      { key: 'BILLBOARD', name: 'Bạt pano 3 x 6 m', w: 6000, h: 3000, qty: 1, unit: 'tấm', material: 'HIFLEX', fin: ['EYELET', 'HEM'] },
      { key: 'STANDEE', name: 'Standee PP 0.6 x 1.6 m', w: 600, h: 1600, qty: 2, unit: 'bộ', material: 'PP', fin: ['LAMINATE', 'STANDEE'] },
      { key: 'POSTER', name: 'Poster A1 (594 x 841)', w: 594, h: 841, qty: 5, unit: 'tấm', material: 'POSTER' },
      { key: 'DECAL_GLASS', name: 'Decal dán kính 1.2 x 2 m', w: 1200, h: 2000, qty: 2, unit: 'tấm', material: 'DECAL' },
      { key: 'LIGHTBOX', name: 'Hộp đèn backlit 0.6 x 0.9 m', w: 600, h: 900, qty: 1, unit: 'hộp', material: 'BACKLIT', fin: ['LIGHTBOX'] },
      { key: 'CANVAS', name: 'Tranh canvas 0.4 x 0.6 m', w: 400, h: 600, qty: 3, unit: 'tấm', material: 'CANVAS', fin: ['FRAME'] },
      { key: 'SIGN', name: 'Bảng hiệu bạt khung 1.2 x 4 m', w: 4000, h: 1200, qty: 1, unit: 'bảng', material: 'HIFLEX', fin: ['FRAME', 'INSTALL'] },
      { key: 'CUSTOM', name: 'Kích thước tùy chỉnh', custom: true }
    ],
    DOCUMENT_SPIRAL: [
      {
        key: 'A4_BIA_CUNG_LOXO_KINH',
        name: 'Tài liệu A4 - Bìa cứng + Lò xo + Đóng kính (80 tờ F80)',
        w: 210, h: 297, qty: 10, unit: 'cuốn',
        size: 'A4', pages: 160, ruotPrint: '2 mặt Trắng Đen',
        bindingPackage: 'HARD_SPIRAL_GLASS',
        frontPrint: 'In màu 1 mặt', backPrint: 'Không in / Bìa trơn'
      },
      {
        key: 'A4_BIA_CUNG_LOXO',
        name: 'Tài liệu A4 - Bìa cứng + Đóng lò xo (80 tờ F80)',
        w: 210, h: 297, qty: 10, unit: 'cuốn',
        size: 'A4', pages: 160, ruotPrint: '2 mặt Trắng Đen',
        bindingPackage: 'HARD_SPIRAL',
        frontPrint: 'In màu 1 mặt', backPrint: 'Không in / Bìa trơn'
      },
      {
        key: 'A5_BIA_CUNG_LOXO',
        name: 'Tài liệu A5 - Bìa cứng + Đóng lò xo (80 tờ F80)',
        w: 148, h: 210, qty: 10, unit: 'cuốn',
        size: 'A5', pages: 160, ruotPrint: '2 mặt Trắng Đen',
        bindingPackage: 'HARD_SPIRAL',
        frontPrint: 'In màu 1 mặt', backPrint: 'Không in / Bìa trơn'
      },
      {
        key: 'KN_GIAO_TIEP_FEDEX',
        name: 'KN GIAO TIEP HIEU QUA_ FEDEX_FINAL (A5)',
        w: 148, h: 210, qty: 27, unit: 'cuốn',
        size: 'A5', pages: 67, ruotPrint: '1 mặt Trắng Đen',
        bindingPackage: 'HARD_SPIRAL',
        frontPrint: 'In màu 1 mặt', backPrint: 'In thêm bìa sau'
      },
      { key: 'CUSTOM', name: 'Tùy chỉnh tài liệu đóng cuốn', custom: true }
    ]
  },

  setPricingGroup(group) {
    this.state.pricingGroup = group;
    document.querySelectorAll('[data-pricing-group]').forEach(b => b.classList.toggle('active', b.dataset.pricingGroup === group));
    document.querySelectorAll('.pricing-group-fields').forEach(el => { el.style.display = el.dataset.group === group ? '' : 'none'; });
    document.getElementById('fg-pcs-per-unit').style.display = group === 'DIGITAL' ? '' : 'none';
    const isDoc = (group === 'DOCUMENT_SPIRAL');
    const widthEl = document.getElementById('calc-width');
    if (widthEl) {
      const dimRow = widthEl.closest('.form-row');
      if (dimRow) dimRow.style.display = isDoc ? 'none' : '';
    }
    const supplierDefault = { DIGITAL: 'ncc_ngocminh', OFFSET: 'ncc_thanhdanh', LARGE_FORMAT: 'ncc_sackim', DOCUMENT_SPIRAL: 'ncc_ttl' };
    const supEl = document.getElementById('calc-supplier');
    if (supEl) supEl.value = supplierDefault[group] || 'ncc_ngocminh';

    const presets = this.pricingPresets[group];
    document.getElementById('calc-preset').innerHTML = presets.map(p => `<option value="${p.key}">${p.name}</option>`).join('');
    this.applyPricingPreset(presets[0]);
    this.triggerPricingCalculation();
  },

  applyPricingPreset(p) {
    if (this.state.pricingGroup === 'OFFSET') {
      const isTable = !!(p && p.table);
      document.getElementById('fg-off-variant').style.display = isTable ? '' : 'none';
      document.getElementById('off-tech-fields').style.display = isTable ? 'none' : '';
      if (isTable) {
        const label = (k) => {
          if (k === 'NO_LAM') return 'Không cán màng';
          if (k === 'LAM') return 'Cán màng';
          if (k.startsWith('P')) return `${k.slice(1)} trang`;
          return k;
        };
        document.getElementById('calc-off-variant').innerHTML = p.variants.map(k => `<option value="${k}"${k === (p.def || p.variants[0]) ? ' selected' : ''}>${label(k)}</option>`).join('');
      }
    }
    if (!p || p.custom) return;
    const set = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined) el.value = v; };
    set('calc-width', p.w); set('calc-height', p.h); set('calc-quantity', p.qty);
    const fields = document.querySelector(`.pricing-group-fields[data-group="${this.state.pricingGroup}"]`);
    fields.querySelectorAll('input[type="checkbox"][value]').forEach(c => { c.checked = (p.fin || []).includes(c.value); });
    if (this.state.pricingGroup === 'DIGITAL') {
      set('calc-pcs-per-unit', p.pcs || 1); set('calc-dig-paper', p.paper || 'C150');
      set('calc-dig-sides', p.sides || 2); set('calc-dig-lam', p.lam || 'NONE');
    } else if (this.state.pricingGroup === 'OFFSET') {
      const offPaper = p.paper || (p.paperType === 'FORT' ? `F${p.gsm || 80}` : (p.paperType === 'IVORY' ? `I${p.gsm || 300}` : `C${p.gsm || 150}`));
      const offSel = document.getElementById('calc-off-paper');
      if (offSel && [...offSel.options].some(o => o.value === offPaper)) offSel.value = offPaper;
      set('calc-off-gsm', p.gsm || 150);
      set('calc-off-cf', p.cf ?? 4); set('calc-off-cb', p.cb ?? 4); set('calc-off-lam', p.lam || 'NONE');
      const wt = document.getElementById('calc-off-wt'); if (wt) wt.checked = false;
    } else if (this.state.pricingGroup === 'DOCUMENT_SPIRAL') {
      set('calc-doc-size', p.size || 'A5');
      set('calc-doc-pages', p.pages || 67);
      set('calc-doc-ruot-print', p.ruotPrint || '2 mặt Trắng Đen');
      set('calc-doc-binding-package', p.bindingPackage || 'HARD_SPIRAL');
      set('calc-doc-front-print', p.frontPrint || 'In màu 1 mặt');
      set('calc-doc-back-print', p.backPrint || 'Không in / Bìa trơn');
      this.updateDocRuotPriceTag();
    } else {
      set('calc-lf-material', p.material || 'HIFLEX');
    }
    const lbl = document.getElementById('calc-qty-label');
    if (lbl) lbl.textContent = `Chọn số lượng (${p.unit || 'sản phẩm'})`;
    const uLbl = document.getElementById('erp-qty-unit-label');
    if (uLbl) uLbl.textContent = p.unit || 'sản phẩm';
    this.state.pricingUnit = p.unit;
    this.state.pricingProductName = p.name;
    this.updateErpSpecSummary();
  },

  // ================= GIAO DIỆN CHỌN NHANH CHUẨN PORTAL CHO ERP =================
  ERP_PRODUCT_CARDS: {
    flyer_a5: {
      group: 'DIGITAL', presetKey: 'FLYER_A5', name: 'Tờ rơi A5', w: 148, h: 210, qty: 500, unit: 'tờ', pcs: 1,
      paper: 'C150', sides: 2, lam: 'NONE', fin: [], autoCompare: true, qtys: [100, 300, 500, 1000, 2000]
    },
    namecard: {
      group: 'DIGITAL', presetKey: 'NAMECARD', name: 'Namecard C300 (hộp 100 cái)', w: 90, h: 54, qty: 5, unit: 'hộp', pcs: 100,
      paper: 'C300', sides: 2, lam: 'MATTE_2S', fin: [], autoCompare: true, qtys: [2, 5, 10, 20, 50]
    },
    sticker: {
      group: 'DIGITAL', presetKey: 'STICKER', name: 'Tem / Sticker Decal', w: 50, h: 50, qty: 500, unit: 'cái', pcs: 1,
      paper: 'DECAL', sides: 1, lam: 'GLOSS_1S', fin: ['DIE_CUT_DEMI'], autoCompare: false, qtys: [100, 300, 500, 1000, 2000]
    },
    flyer_a4: {
      group: 'DIGITAL', presetKey: 'FLYER_A4', name: 'Tờ rơi A4', w: 210, h: 297, qty: 500, unit: 'tờ', pcs: 1,
      paper: 'C150', sides: 2, lam: 'NONE', fin: [], autoCompare: true, qtys: [100, 300, 500, 1000, 2000]
    },
    banner: {
      group: 'LARGE_FORMAT', presetKey: 'BANNER', name: 'Bạt Hiflex / Standee', w: 1000, h: 2000, qty: 2, unit: 'tấm', pcs: 1,
      material: 'HIFLEX', fin: ['EYELET', 'HEM'], autoCompare: false, qtys: [1, 2, 5, 10]
    },
    doc_spiral: {
      group: 'DOCUMENT_SPIRAL', presetKey: 'A4_BIA_CUNG_LOXO_KINH', name: 'Tài liệu A4 đóng lò xo', w: 210, h: 297, qty: 10, unit: 'cuốn', pcs: 1,
      autoCompare: false, qtys: [1, 5, 10, 20, 50]
    },
    offset_catalog: {
      group: 'OFFSET', presetKey: 'FOLDER', name: 'Folder / Bao thư / Catalogue', w: 220, h: 310, qty: 500, unit: 'cái', pcs: 1,
      autoCompare: false, qtys: [200, 500, 1000, 2000, 5000]
    },
    custom: {
      group: 'DIGITAL', presetKey: 'CUSTOM', name: 'Ấn phẩm theo yêu cầu', w: 148, h: 210, qty: 500, unit: 'tờ', pcs: 1,
      paper: 'C150', sides: 2, lam: 'NONE', fin: [], autoCompare: true, qtys: [100, 500, 1000, 2000], openAdvanced: true
    }
  },

  selectErpProductCard(cardKey) {
    const cfg = this.ERP_PRODUCT_CARDS[cardKey] || this.ERP_PRODUCT_CARDS.flyer_a5;
    this.state.erpCalcCard = cardKey;
    this.state.erpCalcAutoCompare = !!cfg.autoCompare;
    this.state.erpMarginManual = false;
    document.querySelectorAll('#erp-product-cards .erp-prod-card').forEach(el => {
      el.classList.toggle('active', el.dataset.ecard === cardKey);
    });

    // Cập nhật nhóm công nghệ mà chưa gọi tính ngay
    this.state.pricingGroup = cfg.group;
    document.querySelectorAll('[data-pricing-group]').forEach(b => b.classList.toggle('active', b.dataset.pricingGroup === cfg.group));
    document.querySelectorAll('.pricing-group-fields').forEach(el => { el.style.display = el.dataset.group === cfg.group ? '' : 'none'; });
    const pcsGrp = document.getElementById('fg-pcs-per-unit');
    if (pcsGrp) pcsGrp.style.display = cfg.group === 'DIGITAL' ? '' : 'none';
    const widthEl = document.getElementById('calc-width');
    if (widthEl) {
      const dimRow = widthEl.closest('.form-row');
      if (dimRow) dimRow.style.display = cfg.group === 'DOCUMENT_SPIRAL' ? 'none' : '';
    }
    const supplierDefault = { DIGITAL: 'ncc_ngocminh', OFFSET: 'ncc_thanhdanh', LARGE_FORMAT: 'ncc_sackim', DOCUMENT_SPIRAL: 'ncc_ttl' };
    const supEl = document.getElementById('calc-supplier');
    if (supEl) supEl.value = supplierDefault[cfg.group] || 'ncc_ngocminh';

    const presets = this.pricingPresets[cfg.group] || [];
    const presetSel = document.getElementById('calc-preset');
    if (presetSel) {
      presetSel.innerHTML = presets.map(p => `<option value="${p.key}">${p.name}</option>`).join('');
      const matched = presets.find(p => p.key === cfg.presetKey) || presets[0];
      if (matched) {
        presetSel.value = matched.key;
        this.applyPricingPreset(matched);
      }
    }

    // Ghi đè thông số chuẩn của card
    const set = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined) el.value = v; };
    set('calc-quantity', cfg.qty);
    if (cfg.group === 'DIGITAL') {
      set('calc-width', cfg.w); set('calc-height', cfg.h);
      set('calc-pcs-per-unit', cfg.pcs || 1);
      set('calc-dig-paper', cfg.paper || 'C150');
      set('calc-dig-sides', String(cfg.sides || 2));
      set('calc-dig-lam', cfg.lam || 'NONE');
      const fields = document.querySelector('.pricing-group-fields[data-group="DIGITAL"]');
      if (fields) fields.querySelectorAll('input[type="checkbox"][value]').forEach(c => { c.checked = (cfg.fin || []).includes(c.value); });
    } else if (cfg.group === 'LARGE_FORMAT') {
      set('calc-width', cfg.w); set('calc-height', cfg.h);
      set('calc-lf-material', cfg.material || 'HIFLEX');
    }

    this.state.pricingUnit = cfg.unit;
    this.state.pricingProductName = cfg.name;
    const lbl = document.getElementById('calc-qty-label');
    if (lbl) lbl.textContent = `Chọn số lượng (${cfg.unit})`;
    const uLbl = document.getElementById('erp-qty-unit-label');
    if (uLbl) uLbl.textContent = cfg.unit;

    // Ẩn thanh tốc độ giao hàng nếu là Bạt / Tài liệu / Folder Offset (không cần so sánh KTS vs Offset)
    const speedBar = document.getElementById('erp-speed-bar');
    if (speedBar) speedBar.style.display = cfg.autoCompare ? '' : 'none';

    this.renderErpQtyChips(cfg.qtys || [100, 500, 1000], cfg.unit, cfg.qty);
    this.toggleErpAdvancedSpecs(!!cfg.openAdvanced || cardKey === 'offset_catalog' || cardKey === 'doc_spiral');
    this.updateErpSpecSummary();
    this.triggerPricingCalculation();
  },

  renderErpQtyChips(qtys, unit, activeQty) {
    const wrap = document.getElementById('erp-qty-chips');
    if (!wrap) return;
    wrap.innerHTML = qtys.map(q => `
      <button type="button" class="erp-qty-chip ${q === activeQty ? 'active' : ''}" data-eq="${q}" onclick="App.pickErpQty(${q})">
        ${q.toLocaleString('vi-VN')} ${unit}
      </button>
    `).join('');
  },

  pickErpQty(q) {
    const inp = document.getElementById('calc-quantity');
    if (inp) inp.value = q;
    document.querySelectorAll('#erp-qty-chips .erp-qty-chip').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.eq) === q);
    });
    this.triggerPricingCalculation();
  },

  onErpCustomQtyInput() {
    const val = Number(document.getElementById('calc-quantity')?.value) || 0;
    document.querySelectorAll('#erp-qty-chips .erp-qty-chip').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.eq) === val);
    });
  },

  setErpDeliverySpeed(speed) {
    this.state.erpCalcSpeed = speed === 'rush' ? 'rush' : 'standard';
    document.querySelectorAll('#erp-speed-bar .erp-speed-chip').forEach(b => {
      b.classList.toggle('active', b.dataset.espeed === this.state.erpCalcSpeed);
    });
    this.triggerPricingCalculation();
  },

  toggleErpAdvancedSpecs(forceOpen) {
    const box = document.getElementById('erp-advanced-box');
    const btn = document.getElementById('btn-erp-toggle-advanced');
    if (!box) return;
    const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : (box.style.display === 'none');
    box.style.display = nextOpen ? 'block' : 'none';
    if (btn) btn.textContent = nextOpen ? '▲ Thu gọn' : '⚙️ Tùy chỉnh';
  },

  updateErpSpecSummary() {
    const el = document.getElementById('erp-spec-summary');
    if (!el) return;
    const g = this.state.pricingGroup || 'DIGITAL';
    const w = document.getElementById('calc-width')?.value || '';
    const h = document.getElementById('calc-height')?.value || '';
    if (g === 'LARGE_FORMAT') {
      const matTxt = document.getElementById('calc-lf-material')?.selectedOptions[0]?.textContent || 'Bạt Hiflex';
      el.innerHTML = `<strong>Quy cách:</strong> ${w}×${h}mm • ${matTxt}`;
    } else if (g === 'DOCUMENT_SPIRAL') {
      const sz = document.getElementById('calc-doc-size')?.value || 'A4';
      const pg = document.getElementById('calc-doc-pages')?.value || '80';
      const pkg = document.getElementById('calc-doc-binding-package')?.selectedOptions[0]?.textContent || 'Đóng lò xo';
      el.innerHTML = `<strong>Quy cách:</strong> Tài liệu ${sz} • ${pg} trang • ${pkg}`;
    } else if (g === 'OFFSET') {
      const pTxt = document.getElementById('calc-preset')?.selectedOptions[0]?.textContent || 'In Offset';
      const vTxt = document.getElementById('calc-off-variant')?.selectedOptions[0]?.textContent || '';
      const lamTxt = document.getElementById('calc-off-lam')?.selectedOptions[0]?.textContent || '';
      el.innerHTML = `<strong>Quy cách:</strong> ${pTxt}${vTxt ? ' • ' + vTxt : ''}${lamTxt && lamTxt !== 'Không cán' ? ' • ' + lamTxt : ''}`;
    } else {
      const paperTxt = document.getElementById('calc-dig-paper')?.selectedOptions[0]?.textContent || 'Couche 150gsm';
      const sidesTxt = document.getElementById('calc-dig-sides')?.value === '1' ? 'In 1 mặt' : 'In 2 mặt';
      const lamTxt = document.getElementById('calc-dig-lam')?.selectedOptions[0]?.textContent || 'Không cán';
      const fields = document.querySelector('.pricing-group-fields[data-group="DIGITAL"]');
      const checkedLabels = fields ? [...fields.querySelectorAll('input[type="checkbox"]:checked')].map(c => c.parentElement.textContent.trim()) : [];
      el.innerHTML = `<strong>Quy cách:</strong> ${w}×${h}mm • ${paperTxt} • ${sidesTxt} • ${lamTxt}${checkedLabels.length ? ' • ' + checkedLabels.join(', ') : ''}`;
    }
  },

  collectPricingInput() {
    const g = this.state.pricingGroup;
    const v = (id) => document.getElementById(id)?.value;
    const fields = document.querySelector(`.pricing-group-fields[data-group="${g}"]`);
    const finishing = [...fields.querySelectorAll('input[type="checkbox"][value]:checked')].map(c => c.value);
    const presetSel = document.getElementById('calc-preset');
    const preset = this.pricingPresets[g].find(x => x.key === presetSel.value);
    const input = {
      group: g,
      productName: preset && !preset.custom ? preset.name : `Sản phẩm ${v('calc-width')}x${v('calc-height')}mm`,
      unit: preset && !preset.custom ? preset.unit : (g === 'LARGE_FORMAT' ? 'tấm' : 'cái'),
      quantity: parseInt(v('calc-quantity')) || 1,
      width: parseFloat(v('calc-width')) || 0,
      height: parseFloat(v('calc-height')) || 0,
      overheadPercent: parseFloat(v('calc-overhead')) || 0,
      ...(this.state.erpMarginManual ? { marginPercent: parseInt(v('calc-margin-slider')) || 40 } : {}),
      finishing
    };
    if (g === 'DIGITAL') Object.assign(input, {
      pcsPerUnit: parseInt(v('calc-pcs-per-unit')) || 1, sheetSize: v('calc-dig-sheet'),
      paper: v('calc-dig-paper'), printSides: parseInt(v('calc-dig-sides')), lamination: v('calc-dig-lam')
    });
    if (g === 'OFFSET') Object.assign(input, {
      sheetSize: v('calc-off-sheet'), paper: v('calc-off-paper'), paperType: v('calc-off-paper'), gsm: parseFloat(v('calc-off-gsm')),
      colorsFront: parseInt(v('calc-off-cf')), colorsBack: parseInt(v('calc-off-cb')),
      workAndTurn: document.getElementById('calc-off-wt').checked, lamination: v('calc-off-lam'),
      offsetProduct: preset && preset.table ? preset.table : null, offsetVariant: v('calc-off-variant')
    });
    if (g === 'LARGE_FORMAT') input.material = v('calc-lf-material');
    if (g === 'DOCUMENT_SPIRAL') {
      const docSize = v('calc-doc-size') || 'A5';
      const sizeDims = { A5: { w: 148, h: 210 }, A4: { w: 210, h: 297 }, A3: { w: 297, h: 420 } };
      input.width = sizeDims[docSize]?.w || 148;
      input.height = sizeDims[docSize]?.h || 210;
      input.size = docSize;
      input.kho_thanh_pham = docSize;
      input.unit = 'cuốn';

      const pkg = v('calc-doc-binding-package') || 'HARD_SPIRAL';
      const isHard = pkg.startsWith('HARD');
      const hasGlass = pkg.endsWith('GLASS');

      input.hasGlass = hasGlass;
      input.ruot = {
        pages: parseInt(v('calc-doc-pages')) || 1,
        so_trang: parseInt(v('calc-doc-pages')) || 1,
        printMode: v('calc-doc-ruot-print'),
        che_do_in: v('calc-doc-ruot-print'),
        paper: 'F80'
      };
      input.front = {
        paper: isHard ? 'Bìa cứng' : 'Bìa mềm',
        loai_giay: isHard ? 'Bìa cứng' : 'Bìa mềm',
        printMode: v('calc-doc-front-print'),
        che_do_in: v('calc-doc-front-print')
      };
      input.back = {
        paper: 'Couche / Ivory',
        loai_giay: 'Couche / Ivory',
        printMode: v('calc-doc-back-print'),
        che_do_in: v('calc-doc-back-print')
      };
    }
    const calcCustId = document.getElementById('calc-customer-select')?.value || '';
    if (calcCustId) input.customer_id = calcCustId;
    return input;
  },

  onCalcCustomerChange() {
    this.triggerPricingCalculation();
  },

  async triggerPricingCalculation() {
    if (!document.getElementById('calc-preset') || !this.state.pricingGroup) return;
    const input = this.collectPricingInput();
    const errBox = document.getElementById('calc-error');

    try {
      let data = null;
      let autoOptNote = '';
      const isRush = this.state.erpCalcSpeed === 'rush';
      const isDecal = String(input.paper || '').toUpperCase().includes('DECAL');
      const canAutoCompare = this.state.erpCalcAutoCompare && !isRush && !isDecal && input.group === 'DIGITAL';

      if (canAutoCompare) {
        // So sánh song song In Nhanh KTS và In Offset (kể cả nấc SL cao hơn của Offset) -> chọn phương án rẻ hơn!
        const mapOffPaper = p => {
          const u = String(p || 'C150').toUpperCase();
          if (u === 'C100' || u === 'C115') return 'C100';
          if (u === 'C200' || u === 'C250') return 'C200';
          if (u === 'C300') return 'C300';
          return 'C150';
        };
        const card = this.state.erpCalcCard || 'custom';
        let offsetInput = {
          ...input,
          group: 'OFFSET',
          colorsFront: 4,
          colorsBack: Number(input.printSides) === 1 ? 0 : 4
        };
        if (card === 'namecard') {
          offsetInput = { ...input, group: 'OFFSET', offsetProduct: 'NAMECARD', offsetVariant: 'C300', unit: 'hộp' };
        } else if (card === 'flyer_a5') {
          offsetInput = { ...input, group: 'OFFSET', offsetProduct: 'FLYER_A5', offsetVariant: mapOffPaper(input.paper), unit: 'tờ' };
        } else if (card === 'flyer_a4') {
          offsetInput = { ...input, group: 'OFFSET', offsetProduct: 'FLYER_A4', offsetVariant: mapOffPaper(input.paper), unit: 'tờ' };
        }

        const [resDig, resOff] = await Promise.all([
          fetch('/api/pricing/calculate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }),
          fetch('/api/pricing/calculate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(offsetInput) })
        ]);
        const dDig = resDig.ok ? await resDig.json() : null;
        const dOff = resOff.ok ? await resOff.json() : null;
        if (!dDig && !dOff) throw new Error('Không thể tính giá với thông số hiện tại');

        if (dOff && (!dDig || Number(dOff.suggestedSellingPrice) <= Number(dDig.suggestedSellingPrice))) {
          data = dOff;
          if (dOff.billedQty && dOff.billedQty > dOff.quantity) {
            autoOptNote = `Tối ưu theo nấc Offset ${dOff.billedQty.toLocaleString('vi-VN')} ${dOff.baseUnit} (rẻ hơn In Nhanh)`;
          }
          const supEl = document.getElementById('calc-supplier');
          if (supEl) supEl.value = 'ncc_thanhdanh';
        } else {
          data = dDig;
          const supEl = document.getElementById('calc-supplier');
          if (supEl) supEl.value = 'ncc_ngocminh';
        }
      } else {
        const res = await fetch('/api/pricing/calculate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input)
        });
        data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Lỗi tính giá');
      }

      errBox.style.display = 'none';
      this.state.currentPricingCalc = data;

      // Đồng bộ thanh kéo Margin (%) theo mức lời cấu hình riêng của hạng mục (nếu người dùng chưa kéo tay)
      if (!this.state.erpMarginManual && data.appliedMarginPct !== undefined && data.appliedMarginPct !== null) {
        const mSlider = document.getElementById('calc-margin-slider');
        const mVal = document.getElementById('margin-slider-value');
        if (mSlider) mSlider.value = data.appliedMarginPct;
        if (mVal) mVal.textContent = `${data.appliedMarginPct}%`;
      }

      const methodBadge = document.getElementById('erp-method-badge');
      if (methodBadge) {
        if (data.group === 'OFFSET') {
          const txt = autoOptNote || 'In Offset công nghiệp (Giá tiết kiệm SL lớn)';
          methodBadge.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:700; padding:3px 10px; border-radius:999px; background:rgba(34,197,94,0.16); color:#4ade80; border:1px solid rgba(74,222,128,0.4);">🏭 ${txt}</span>`;
        } else if (data.group === 'DIGITAL') {
          const reason = isRush ? 'Lấy gấp trong ngày' : 'Số lượng ít • Giá tốt nhất';
          methodBadge.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:700; padding:3px 10px; border-radius:999px; background:rgba(245,158,11,0.16); color:#fbbf24; border:1px solid rgba(251,191,36,0.4);">⚡ In Nhanh KTS (${reason})</span>`;
        } else {
          methodBadge.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:700; padding:3px 10px; border-radius:999px; background:rgba(56,189,248,0.16); color:#38bdf8; border:1px solid rgba(56,189,248,0.4);">🖨️ ${data.groupLabel || data.group}</span>`;
        }
      }

      const plBadge = document.getElementById('calc-pricelist-badge');
      if (plBadge && data.priceList) {
        const isCustom = data.priceList.id && data.priceList.id !== 'DEFAULT';
        plBadge.className = isCustom ? 'badge badge-partial' : 'badge badge-draft';
        plBadge.textContent = isCustom ? `💲 ${data.priceList.name}` : '⭐ Mặc định';
      }

      const isAdmin = (this.state.currentRole === 'ADMIN');
      const isSales = (this.state.currentRole === 'SALES');

      // Với quyền không phải Admin: lọc bỏ hoặc ẩn tên xưởng, tên bảng giá xưởng (NCC)
      let metrics = data.metrics || [];
      let impositionNote = data.impositionNote || '';

      if (!isAdmin) {
        metrics = metrics
          .filter(m => {
            const lbl = (m.label || '').toLowerCase();
            return !lbl.includes('ncc') && !lbl.includes('giá gốc') && !lbl.includes('cách tính');
          })
          .map(m => {
            let val = m.value || '';
            // Ẩn tên xưởng và tên bảng giá xưởng nếu có trong nội dung
            val = val.replace(/(?:bảng giá|xưởng|nhà cung cấp|ncc)\s*(?:in\s+)?(?:thành danh|ngọc minh|sắc kim|ttl copier|đại nam)[^—\–\-\,]*/gi, 'Tiêu chuẩn kỹ thuật')
              .replace(/\(tính giá NCC\)/gi, '')
              .replace(/\s+/g, ' ')
              .trim();
            return { ...m, value: val };
          });

        impositionNote = impositionNote
          .replace(/(?:theo bảng giá|theo bảng|tại xưởng|xưởng)\s*(?:in\s+)?(?:thành danh|ngọc minh|sắc kim|ttl copier|đại nam)[^\.\,]*/gi, 'theo tiêu chuẩn sản xuất')
          .replace(/(?:thành danh|ngọc minh|sắc kim|ttl copier|đại nam)/gi, 'xưởng đối tác')
          .trim();
      }

      document.getElementById('calc-metrics').innerHTML = metrics.map(m => `
        <div class="calc-row"><span>${m.label}:</span><span style="font-weight:600; color: var(--text-main); text-align:right;">${m.value}</span></div>
      `).join('');

      document.getElementById('calc-cost-lines').innerHTML = data.lines.map(l => `
        <div class="calc-row"><span><small style="color:var(--text-dim);">[${l.group}]</small> ${l.name}</span><span>${this.formatCurrency(l.cost)}</span></div>
      `).join('') + `
        <div class="calc-row"><span>Chi phí trực tiếp:</span><span>${this.formatCurrency(data.directCost)}</span></div>
        <div class="calc-row"><span>Chi phí phân bổ (${input.overheadPercent}%):</span><span>${this.formatCurrency(data.overheadCost)}</span></div>
        <div class="calc-row highlight"><span>Tổng giá vốn:</span><span style="color: var(--accent-amber);">${this.formatCurrency(data.totalCost)} (${this.formatCurrency(data.unitCost)} / ${data.baseUnit})</span></div>
      `;

      document.getElementById('res-suggested-total').textContent = this.formatCurrency(data.suggestedSellingPrice);
      let unitTxt = `Đơn giá bán: ${this.formatCurrency(data.unitPrice)} / ${data.baseUnit}`;
      if (data.volumeDiscountPct) unitTxt += ` · đã giảm ${data.volumeDiscountPct}% theo lô`;
      if (data.minOrderApplied) unitTxt += ` · áp giá tối thiểu ${this.formatCurrency(data.minOrder)}`;
      document.getElementById('res-unit-rate').textContent = unitTxt;
      document.getElementById('res-profit-margin').textContent = `Lợi nhuận gộp dự kiến: ${this.formatCurrency(data.grossProfit)} (Margin ${data.actualMargin}%)`;
      document.getElementById('imposition-sheet-note').textContent = impositionNote;
      this.renderImpositionSvg(data.layout, data.group);

      document.querySelectorAll('.col-cost-profit').forEach(el => { el.style.display = isSales ? 'none' : ''; });
    } catch (err) {
      this.state.currentPricingCalc = null;
      errBox.textContent = `⚠️ ${err.message}`;
      errBox.style.display = 'block';
    }
  },

  // Vẽ sơ đồ bình bài theo đúng tỷ lệ (tờ in hoặc khổ cuộn)
  renderImpositionSvg(layout, group) {
    const svg = document.getElementById('imposition-svg');
    if (!svg || !layout) return;
    const tag = document.getElementById('sheet-title-tag');
    let W, H, rects = [], border = '';

    if (layout.type === 'roll') {
      W = layout.roll;
      const rowsShown = Math.min(layout.rowsNeeded, 6);
      H = rowsShown * layout.itemH;
      for (let r = 0; r < rowsShown; r++) for (let c = 0; c < layout.perRow; c++) {
        rects.push({ x: c * layout.itemW, y: r * layout.itemH, w: Math.min(layout.itemW, W), h: layout.itemH });
      }
      tag.textContent = `KHỔ CUỘN ${layout.roll} MM${layout.rowsNeeded > rowsShown ? ` (hiển thị ${rowsShown}/${layout.rowsNeeded} hàng)` : ''}`;
    } else if (group === 'DOCUMENT_SPIRAL') {
      W = layout.sheetW; H = layout.sheetH;
      tag.textContent = `TÀI LIỆU KHỔ ${document.getElementById('calc-doc-size')?.value || 'A5'} — ĐÓNG LÒ XO XOẮN`;
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      // Vẽ mô phỏng cuốn sách với gáy lò xo bên trái
      const wireCount = 12;
      const wirePitch = (H - 20) / wireCount;
      let wiresSvg = '';
      for (let i = 0; i < wireCount; i++) {
        const wy = 10 + i * wirePitch + wirePitch / 2;
        wiresSvg += `<ellipse cx="14" cy="${wy}" rx="5" ry="3.5" fill="none" stroke="#f59e0b" stroke-width="2.5"/>`;
      }
      svg.innerHTML = `
        <rect x="12" y="8" width="${W - 18}" height="${H - 16}" rx="3" fill="#ffffff" fill-opacity="0.12" stroke="#6366f1" stroke-width="2"/>
        <rect x="18" y="14" width="${W - 30}" height="${H - 28}" rx="2" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="1" stroke-dasharray="3,3"/>
        <line x1="26" y1="8" x2="26" y2="${H - 8}" stroke="#475569" stroke-width="1.5"/>
        <text x="${W / 2 + 5}" y="${H / 2 - 8}" font-size="${Math.round(W / 11)}" fill="#e2e8f0" text-anchor="middle" font-weight="600">RUỘT ${document.getElementById('calc-doc-pages')?.value || 67} TRANG</text>
        <text x="${W / 2 + 5}" y="${H / 2 + 16}" font-size="${Math.round(W / 14)}" fill="#94a3b8" text-anchor="middle">${document.getElementById('calc-doc-size')?.value || 'A5'} • LÒ XO XOẮN</text>
        ${wiresSvg}
      `;
      return;
    } else {
      W = layout.sheetW; H = layout.sheetH;
      const iw = layout.rotated ? layout.itemH : layout.itemW;
      const ih = layout.rotated ? layout.itemW : layout.itemH;
      const usedW = layout.cols * iw + (layout.cols - 1) * layout.gap;
      const usedH = layout.rows * ih + (layout.rows - 1) * layout.gap;
      const ox = (W - usedW) / 2, oy = (H - usedH) / 2;
      for (let r = 0; r < layout.rows; r++) for (let c = 0; c < layout.cols; c++) {
        rects.push({ x: ox + c * (iw + layout.gap), y: oy + r * (ih + layout.gap), w: iw, h: ih });
      }
      border = `<rect x="${layout.margin}" y="${layout.margin}" width="${W - 2 * layout.margin}" height="${H - 2 * layout.margin}" fill="none" stroke="rgba(255,255,255,0.25)" stroke-dasharray="${W / 80}" stroke-width="${W / 400}"/>`;
      tag.textContent = `${group === 'OFFSET' ? 'TỜ IN OFFSET' : 'KHỔ IN'} ${W / 10} x ${H / 10} CM — ${layout.ups} CON`;
    }

    const sw = Math.max(W, H) / 300;
    const fs = Math.min(...rects.map(r => Math.min(r.w, r.h))) / 4;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `
      <rect x="0" y="0" width="${W}" height="${H}" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.4)" stroke-width="${sw}"/>
      ${border}
      ${rects.map((r, i) => `
        <rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="rgba(99,102,241,0.35)" stroke="#a5b4fc" stroke-width="${sw}"/>
        ${rects.length <= 60 ? `<text x="${r.x + r.w / 2}" y="${r.y + r.h / 2}" font-size="${fs}" fill="#e0e7ff" text-anchor="middle" dominant-baseline="middle">${i + 1}</text>` : ''}
      `).join('')}
    `;
  },

  // Helper: Lọc bỏ thông tin kỹ thuật nội bộ xưởng (khổ in, lượt in, màu kẽm...) để không lộ cho khách
  cleanSpecsForCustomer(specs) {
    if (!specs) return '';
    return specs
      .replace(/,?\s*in\s+(?:4\/[04]|1\/[01]|2\/[02]|trở nhíp|\d+\s*màu[^\,\;]*)/gi, '')
      .replace(/,?\s*(?:tờ in\s*)?Khổ\s*[\d\.\,x\s]+(?:cm|mm)/gi, '')
      .replace(/,?\s*khổ cuộn\s*[\d\.\,x\s]+(?:cm|mm)/gi, '')
      .replace(/\s*,\s*,+/g, ', ')
      .replace(/^\s*,\s*|\s*,\s*$/g, '')
      .trim();
  },

  // Tạo đối tượng item từ kết quả tính giá hiện tại
  buildCurrentPricingItem() {
    if (!this.state.currentPricingCalc) return null;
    const p = this.state.currentPricingCalc;
    const input = this.collectPricingInput();
    const supplierSelect = document.getElementById('calc-supplier');
    const supplierId = supplierSelect ? supplierSelect.value : '';
    const supplierName = supplierSelect && supplierSelect.selectedOptions[0] ? supplierSelect.selectedOptions[0].text : '';

    let paper = '';
    if (input.group === 'DIGITAL') paper = input.paper;
    else if (input.group === 'OFFSET') paper = input.offsetProduct ? input.offsetVariant : `${input.paperType} ${input.gsm}gsm`;
    else if (input.group === 'DOCUMENT_SPIRAL') paper = `Bìa: ${input.front?.paper || 'Ivory'} / Ruột: Fort 80gsm`;
    else paper = input.material;

    // Quy cách gửi khách hàng: loại bỏ thông tin kỹ thuật xưởng
    let specs = `[${p.groupLabel}] ${this.cleanSpecsForCustomer(p.specs) || p.specs}`;
    if (input.lamination && input.lamination !== 'NONE') specs += `, cán ${input.lamination.startsWith('MATTE') ? 'mờ' : 'bóng'} ${input.lamination.endsWith('_1S') ? '1' : '2'} mặt`;
    if (input.finishing && input.finishing.length) specs += `, gia công: ${input.finishing.join(', ')}`;

    // Thông tin kỹ thuật nội bộ xưởng & bình bài
    const technicalWorkshopInfo = `[${p.specs}] | ${p.impositionNote || ''}`;

    return {
      id: 'cart_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
      item_name: p.productName || 'Ấn phẩm in',
      size: `${input.width || 0}x${input.height || 0}mm`,
      quantity: p.quantity || 1,
      unit: p.baseUnit || 'cái',
      paper_gsm: paper,
      specs,
      imposition_info: technicalWorkshopInfo,
      supplier_id: supplierId,
      supplier_name: supplierName,
      unit_cost: p.unitCost || 0,
      total_cost: p.totalCost || 0,
      unit_price: p.unitPrice || 0,
      total_selling: p.suggestedSellingPrice || 0,
      gross_profit: p.grossProfit || 0,
      file_url: ''
    };
  },

  // Thêm món hiện tại vào giỏ tính giá nhiều món
  addCurrentItemToMultiCart() {
    const item = this.buildCurrentPricingItem();
    if (!item) {
      alert('Vui lòng tính giá sản phẩm trước khi thêm vào giỏ!');
      return;
    }

    this.state.multiPricingCart.push(item);
    this.renderMultiPricingCart();

    // Hiệu ứng cuộn nhẹ xuống giỏ nhiều món để người dùng thấy rõ
    const cartEl = document.getElementById('multi-pricing-card');
    if (cartEl) {
      cartEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  },

  // Xóa món khỏi giỏ tính giá
  removeMultiCartItem(itemId) {
    this.state.multiPricingCart = this.state.multiPricingCart.filter(it => it.id !== itemId);
    this.renderMultiPricingCart();
  },

  // Xóa toàn bộ giỏ tính giá
  clearMultiCart() {
    if (this.state.multiPricingCart.length === 0) return;
    if (confirm('Bạn có chắc chắn muốn xóa toàn bộ danh sách tính giá nhiều món này?')) {
      this.state.multiPricingCart = [];
      this.renderMultiPricingCart();
    }
  },

  // Render bảng danh sách nhiều món
  renderMultiPricingCart() {
    const tbody = document.getElementById('multi-pricing-tbody');
    const badge = document.getElementById('multi-calc-badge-count');
    const totalCostEl = document.getElementById('multi-total-cost');
    const totalProfitEl = document.getElementById('multi-total-profit');
    const totalSellingEl = document.getElementById('multi-total-selling');

    const items = this.state.multiPricingCart || [];
    if (badge) badge.textContent = `${items.length} món`;

    const isSales = (this.state.currentRole === 'SALES');

    if (!items.length) {
      if (tbody) {
        tbody.innerHTML = `
          <tr>
            <td colspan="9" style="text-align: center; padding: 24px; color: var(--text-muted);">
              Chưa có món nào trong giỏ tính giá. Hãy điều chỉnh thông số ở trên và bấm <strong>"➕ THÊM VÀO GIỎ TÍNH GIÁ"</strong>.
            </td>
          </tr>
        `;
      }
      if (totalCostEl) totalCostEl.textContent = '0 đ';
      if (totalProfitEl) totalProfitEl.textContent = '0 đ';
      if (totalSellingEl) totalSellingEl.textContent = '0 đ';
      return;
    }

    let sumCost = 0;
    let sumSelling = 0;
    let sumProfit = 0;

    tbody.innerHTML = items.map((it, idx) => {
      sumCost += (it.total_cost || (it.unit_cost * it.quantity));
      sumSelling += (it.total_selling || (it.unit_price * it.quantity));
      sumProfit += (it.gross_profit || (sumSelling - sumCost));

      return `
        <tr>
          <td style="text-align: center; font-weight: 700; color: var(--text-dim);">${idx + 1}</td>
          <td style="max-width: 280px;" class="cell-wrap">
            <strong style="color: var(--text-main); font-size: 13.5px;">${it.item_name}</strong>
            <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">${it.specs || ''}</div>
          </td>
          <td style="text-align: center; font-weight: 700;" class="cell-nowrap">
            ${this.formatNumber(it.quantity)}
          </td>
          <td style="text-align: center; color: var(--text-dim);" class="cell-nowrap">
            ${it.unit}
          </td>
          <td class="col-cost-profit cell-nowrap" style="${isSales ? 'display:none;' : ''} text-align: right; color: var(--accent-amber); font-weight: 600;">
            ${this.formatCurrency(it.total_cost || (it.unit_cost * it.quantity))}
            <div style="font-size: 10.5px; color: var(--text-dim);">${this.formatCurrency(it.unit_cost)}/${it.unit}</div>
          </td>
          <td class="cell-nowrap" style="text-align: right; color: var(--primary-light); font-weight: 700;">
            ${this.formatCurrency(it.total_selling || (it.unit_price * it.quantity))}
            <div style="font-size: 10.5px; color: var(--text-dim);">${this.formatCurrency(it.unit_price)}/${it.unit}</div>
          </td>
          <td class="col-cost-profit cell-nowrap" style="${isSales ? 'display:none;' : ''} text-align: right; color: var(--accent-green); font-weight: 700;">
            ${this.formatCurrency(it.gross_profit || ((it.unit_price - it.unit_cost) * it.quantity))}
          </td>
          <td class="rbac-admin-only cell-ellipsis" style="max-width: 140px;" title="${it.supplier_name || ''}">
            <span style="font-size: 12px; color: var(--text-muted);">${it.supplier_name || 'Chưa gán'}</span>
          </td>
          <td style="text-align: center;" class="cell-nowrap">
            <button type="button" class="btn btn-secondary btn-sm" onclick="App.removeMultiCartItem('${it.id}')" style="color: var(--accent-rose); padding: 2px 7px;" title="Xóa món này khỏi giỏ">✕</button>
          </td>
        </tr>
      `;
    }).join('');

    if (totalCostEl) totalCostEl.textContent = this.formatCurrency(sumCost);
    if (totalProfitEl) totalProfitEl.textContent = this.formatCurrency(sumProfit);
    if (totalSellingEl) totalSellingEl.textContent = this.formatCurrency(sumSelling);
  },

  // Chuyển toàn bộ danh sách nhiều món sang Modal tạo đơn hàng
  transferMultiToOrder() {
    if (!this.state.multiPricingCart || this.state.multiPricingCart.length === 0) {
      alert('Chưa có món nào trong giỏ tính giá. Vui lòng bấm "➕ THÊM VÀO GIỎ TÍNH GIÁ" ít nhất 1 sản phẩm!');
      return;
    }

    const orderItems = this.state.multiPricingCart.map(it => ({
      item_name: it.item_name,
      size: it.size,
      quantity: it.quantity,
      unit: it.unit,
      paper_gsm: it.paper_gsm,
      specs: it.specs,
      imposition_info: it.imposition_info,
      supplier_id: it.supplier_id,
      unit_cost: it.unit_cost,
      unit_price: it.unit_price,
      file_url: it.file_url || ''
    }));

    this.openNewOrderModal({ items: orderItems });
  },

  // Copy báo giá tổng hợp nhiều món để gửi cho khách hàng qua Zalo
  async copyMultiPricingQuote() {
    const items = this.state.multiPricingCart || [];
    if (!items.length) {
      alert('Giỏ tính giá đang trống, chưa có món nào để copy!');
      return;
    }

    const settings = this.state.settings || (window.Admin && Admin.settings) || {};
    const companyName = settings.company_name || 'IN TIA CHỚP';
    const currentUserPhone = this.state.currentUser?.phone;
    const currentUserName = this.state.currentUser?.full_name;
    const hotline = currentUserPhone || settings.company_hotline || '0917 667 937';
    const supportContactText = currentUserPhone
      ? `${currentUserPhone} (${currentUserName || 'Tư vấn viên'})`
      : hotline;

    let itemsText = items.map((it, idx) => {
      const lineTotal = it.total_selling || (it.unit_price * it.quantity);
      return `${idx + 1}. ${it.item_name.toUpperCase()}
• Quy cách: ${it.specs}
• Số lượng: ${this.formatNumber(it.quantity)} ${it.unit}
• Đơn giá: ${this.formatCurrency(it.unit_price)} / ${it.unit}
➔ Thành tiền: ${this.formatCurrency(lineTotal)}`;
    }).join('\n\n');

    let grandTotal = items.reduce((sum, it) => sum + (it.total_selling || (it.unit_price * it.quantity)), 0);

    const quoteText = `BÁO GIÁ IN ẤN - ${companyName}
━━━━━━━━━━━━━━━━━━━━━━
Kính gửi Quý khách hàng,
Dưới đây là chi tiết báo giá ${items.length} hạng mục in ấn:

${itemsText}

━━━━━━━━━━━━━━━━━━━━━━
💵 TỔNG CỘNG (${items.length} MÓN): ${this.formatCurrency(grandTotal)} (chưa gồm VAT & ship)
━━━━━━━━━━━━━━━━━━━━━━
⏱️ Thời gian sản xuất: 1 - 2 ngày làm việc
📞 Hotline / Zalo hỗ trợ: ${supportContactText}
Cảm ơn Quý khách đã tin tưởng đồng hành cùng ${companyName}!`;

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(quoteText);
      } else {
        const ta = document.createElement('textarea');
        ta.value = quoteText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      alert('✅ ĐÃ COPY BÁO GIÁ TỔNG HỢP NHIỀU MÓN!\nBạn có thể dán (Paste/Ctrl+V) gửi ngay cho khách hàng qua Zalo/Email.');
    } catch (e) {
      alert('Không thể copy tự động: ' + e.message + '\n\nNội dung:\n' + quoteText);
    }
  },

  // Chuyển kết quả tính giá sang modal tạo đơn hàng (1 click)
  transferPricingToOrder() {
    if (!this.state.currentPricingCalc) return;
    const p = this.state.currentPricingCalc;
    const input = this.collectPricingInput();
    const supplierId = document.getElementById('calc-supplier').value;

    let paper = '';
    if (input.group === 'DIGITAL') paper = input.paper;
    else if (input.group === 'OFFSET') paper = input.offsetProduct ? input.offsetVariant : `${input.paperType} ${input.gsm}gsm`;
    else if (input.group === 'DOCUMENT_SPIRAL') paper = `Bìa: ${input.front?.paper || 'Ivory'} / Ruột: Fort 80gsm`;
    else paper = input.material;

    // Quy cách gửi khách hàng: loại bỏ thông tin kỹ thuật xưởng
    let specs = `[${p.groupLabel}] ${this.cleanSpecsForCustomer(p.specs) || p.specs}`;
    if (input.lamination && input.lamination !== 'NONE') specs += `, cán ${input.lamination.startsWith('MATTE') ? 'mờ' : 'bóng'} ${input.lamination.endsWith('_1S') ? '1' : '2'} mặt`;
    if (input.finishing.length) specs += `, gia công: ${input.finishing.join(', ')}`;

    // Thông tin kỹ thuật nội bộ xưởng & bình bài
    const technicalWorkshopInfo = `[${p.specs}] | ${p.impositionNote || ''}`;

    this.openNewOrderModal({
      items: [{
        item_name: p.productName,
        size: `${input.width}x${input.height}mm`,
        quantity: p.quantity,
        unit: p.baseUnit,
        paper_gsm: paper,
        specs,
        imposition_info: technicalWorkshopInfo,
        supplier_id: supplierId,
        unit_cost: p.unitCost,
        unit_price: p.unitPrice,
        file_url: ''
      }]
    });
  },

  // Copy nội dung báo giá nhanh để gửi khách hàng qua Zalo / Tin nhắn / Email
  async copyPricingQuote() {
    if (!this.state.currentPricingCalc) {
      return alert('Chưa có kết quả tính giá để copy!');
    }

    const p = this.state.currentPricingCalc;
    const input = this.collectPricingInput();
    const settings = this.state.settings || (window.Admin && Admin.settings) || {};
    const companyName = settings.company_name || 'IN TIA CHỚP';

    // Ưu tiên SĐT của user đang đăng nhập (nhân viên kinh doanh/tư vấn), nếu không có thì lấy hotline công ty
    const currentUserPhone = this.state.currentUser?.phone;
    const currentUserName = this.state.currentUser?.full_name;
    const hotline = currentUserPhone || settings.company_hotline || '0917 667 937';
    const supportContactText = currentUserPhone
      ? `${currentUserPhone} (${currentUserName || 'Tư vấn viên'})`
      : hotline;

    const normCmp = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
    const prodName = String(p.productName || 'Ấn phẩm in').trim();
    const prodNorm = normCmp(prodName);

    // 1. Kích thước: chỉ hiện nếu có số đo hợp lệ và chưa ghi sẵn trong tên sản phẩm (VD: 8 x 16, 80x160...)
    const wMm = Number(input.width) || 0;
    const hMm = Number(input.height) || 0;
    const sizeAlreadyInName = wMm > 0 && hMm > 0 && (
      prodNorm.includes(`${wMm}x${hMm}`) || prodNorm.includes(`${wMm} x ${hMm}`) ||
      prodNorm.includes(`${wMm / 10}x${hMm / 10}`) || prodNorm.includes(`${wMm / 10} x ${hMm / 10}`)
    );
    const sizeLine = (wMm > 0 && hMm > 0 && !sizeAlreadyInName && input.group !== 'DOCUMENT_SPIRAL')
      ? `📐 Kích thước: ${wMm} × ${hMm} mm`
      : '';

    // 2. Chất liệu: bỏ qua mã nội bộ như LAM / NO_LAM / STD và tránh lặp nếu tên sản phẩm đã ghi giấy
    let paperText = '';
    if (input.group === 'DIGITAL') {
      paperText = input.paper ? `Giấy ${input.paper}` : '';
    } else if (input.group === 'OFFSET') {
      if (!input.offsetProduct) {
        paperText = `${input.paperType || 'Couche'} ${input.gsm || 150}gsm`;
      } else {
        const rawVar = String(input.offsetVariant || '').trim();
        // Chỉ dùng nếu không phải mã nội bộ (LAM, NO_LAM, STD, NONE, 1S, 2S...)
        if (rawVar && !/^(LAM|NO_LAM|NONE|STD|DEFAULT|1S|2S|MATTE|GLOSS)$/i.test(rawVar)) {
          paperText = rawVar;
        }
      }
    } else if (input.group === 'DOCUMENT_SPIRAL') {
      paperText = `Bìa trước: ${input.front?.paper || 'Ivory 300gsm'} • Bìa sau: ${input.back?.paper || 'Couche/Ivory'} • Ruột: ${input.ruot?.pages || 67} trang (${input.ruot?.printMode || '1 mặt Trắng Đen'})`;
    } else {
      paperText = input.material || '';
    }
    if (paperText && prodNorm.includes(normCmp(paperText.replace(/^giấy\s+/i, '')))) {
      paperText = '';
    }

    // 3. Quy cách sạch: loại bỏ các đoạn trùng lặp với tên sản phẩm hoặc chất liệu
    const rawCleanSpecs = this.cleanSpecsForCustomer(p.specs) || '';
    const specParts = rawCleanSpecs
      .split(/[,•|]+/)
      .map(s => s.trim())
      .filter(Boolean)
      .filter(part => {
        const pn = normCmp(part);
        if (!pn) return false;
        if (prodNorm.includes(pn)) return false;
        if (paperText && normCmp(paperText).includes(pn)) return false;
        return true;
      });
    // Chuẩn hóa nhãn "Offset" -> "In Offset"
    const dedupSpecs = [...new Set(specParts.map(s => /^offset$/i.test(s) ? 'In Offset' : s))].join(', ');

    // 4. Cán màng & gia công: chỉ hiện nếu có chọn và chưa xuất hiện trong tên sản phẩm / quy cách
    const combinedNorm = normCmp(`${prodName} ${dedupSpecs}`);
    let lamText = '';
    if (input.lamination && input.lamination !== 'NONE') {
      const type = input.lamination.startsWith('MATTE') ? 'màng mờ' : 'màng bóng';
      const side = input.lamination.endsWith('_1S') ? '1 mặt' : '2 mặt';
      const cand = `Cán ${type} ${side}`;
      if (!combinedNorm.includes('can mang')) lamText = cand;
    }
    const extraFinishes = (input.finishing || []).filter(f => !combinedNorm.includes(normCmp(f)));
    const finishParts = [lamText, ...extraFinishes].filter(Boolean);

    const detailLines = [
      `📦 Sản phẩm: ${prodName}`,
      sizeLine,
      `🔢 Số lượng: ${this.formatNumber(p.quantity)} ${p.baseUnit}`,
      paperText ? `📄 Chất liệu: ${paperText}` : '',
      dedupSpecs ? `✨ Quy cách: ${dedupSpecs}` : '',
      finishParts.length ? `🛡️ Gia công: ${finishParts.join(', ')}` : ''
    ].filter(Boolean).join('\n');

    const leadTimeText = (p.group === 'OFFSET' || input.group === 'OFFSET')
      ? '5 - 6 ngày làm việc'
      : '1 - 2 ngày làm việc';

    const quoteText =
      `⚡ BÁO GIÁ IN ẤN - ${companyName.toUpperCase()}
━━━━━━━━━━━━━━━━━━━━━━
${detailLines}
━━━━━━━━━━━━━━━━━━━━━━
💰 Đơn giá: ${this.formatCurrency(p.unitPrice)} / ${p.baseUnit}
💵 TỔNG TIỀN: ${this.formatCurrency(p.suggestedSellingPrice)} (chưa gồm VAT)
━━━━━━━━━━━━━━━━━━━━━━
⏱️ Thời gian sản xuất: ${leadTimeText}
📞 Hotline / Zalo hỗ trợ: ${supportContactText}
Cảm ơn Quý khách đã tin tưởng đồng hành cùng ${companyName}!`;

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(quoteText);
      } else {
        // Fallback cho trình duyệt cũ
        const ta = document.createElement('textarea');
        ta.value = quoteText;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }

      // Hiệu ứng đổi nhãn nút tạm thời
      const btn = document.getElementById('btn-copy-pricing-quote');
      if (btn) {
        const originalText = btn.innerHTML;
        btn.innerHTML = '✅ ĐÃ COPY BÁO GIÁ!';
        btn.classList.remove('btn-secondary');
        btn.classList.add('btn-accent');
        setTimeout(() => {
          btn.innerHTML = originalText;
          btn.classList.remove('btn-accent');
          btn.classList.add('btn-secondary');
        }, 2200);
      }
    } catch (err) {
      alert('Không thể tự động copy: ' + err.message + '\n\nNội dung:\n' + quoteText);
    }
  },

  // Bấm nhanh từ Dashboard sang Tab Quản lý Đơn hàng với bộ lọc cảnh báo
  filterOrdersAlert(alertType) {
    this.state.filters.alert = alertType;
    this.state.filters.status = 'ALL';
    this.state.filters.type = null;

    // Cập nhật giao diện nút filter tab trong Quản lý đơn hàng
    document.querySelectorAll('#tab-orders .filter-btn').forEach(btn => {
      btn.classList.remove('active');
      if (btn.getAttribute('data-filter-alert') === alertType) {
        btn.classList.add('active');
      }
    });

    this.switchTab('orders');
    this.loadOrders();
  }
});
