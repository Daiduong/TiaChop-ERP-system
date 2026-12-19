// public/js/customer-picker.js - Smart Searchable Customer Combobox (chịu tải 5.000+ khách, hỗ trợ tìm không dấu & bàn phím)
(function () {
  const instances = new Map();

  function norm(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/gi, 'd')
      .toLowerCase()
      .trim();
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtMoney(n) {
    return new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ';
  }

  function getCustomersSource(selectEl) {
    const appCusts = (window.App && window.App.state && Array.isArray(window.App.state.customers))
      ? window.App.state.customers
      : [];
    // Ánh xạ nhanh theo id để bổ sung SĐT, Công ty, MST, Công nợ, Người đặt (contacts)
    const byId = new Map();
    appCusts.forEach(c => byId.set(String(c.id), c));

    const items = [];
    Array.from(selectEl.options || []).forEach(opt => {
      if (!opt.value) return;
      const c = byId.get(String(opt.value));
      if (c) {
        const contactsText = Array.isArray(c.contacts)
          ? c.contacts.map(ct => `${ct.name || ''} ${ct.phone || ''}`).join(' ')
          : '';
        items.push({
          id: String(c.id),
          name: c.name || opt.textContent,
          code: c.code || '',
          phone: c.phone || '',
          tax_company: c.tax_company || '',
          tax_code: c.tax_code || '',
          debt: Number(c.current_debt) || 0,
          contactsText,
          searchText: norm([c.name, c.code, c.phone, c.tax_company, c.tax_code, c.referrer_name, contactsText].join(' '))
        });
      } else {
        items.push({
          id: String(opt.value),
          name: opt.textContent.trim(),
          code: '',
          phone: '',
          tax_company: '',
          tax_code: '',
          debt: 0,
          contactsText: '',
          searchText: norm(opt.textContent)
        });
      }
    });
    return items;
  }

  function attach(selectId, opts = {}) {
    const sel = document.getElementById(selectId);
    if (!sel) return null;
    if (instances.has(selectId)) {
      sync(selectId);
      return instances.get(selectId);
    }

    const emptyOpt = sel.querySelector('option[value=""]');
    const config = {
      emptyLabel: opts.emptyLabel || (emptyOpt ? emptyOpt.textContent.trim() : '-- Chọn khách hàng --'),
      placeholder: opts.placeholder || '🔍 Gõ tên, SĐT, mã KH, công ty...',
      allowEmpty: opts.allowEmpty !== undefined ? opts.allowEmpty : !!emptyOpt,
      showDebt: opts.showDebt !== false,
      compact: !!opts.compact
    };

    const wrap = document.createElement('div');
    wrap.className = 'cp-wrap' + (config.compact ? ' cp-compact' : '');
    if (sel.style.flex) wrap.style.flex = sel.style.flex;
    if (sel.style.minWidth) wrap.style.minWidth = sel.style.minWidth;
    if (sel.style.width && sel.style.width !== 'auto') wrap.style.width = sel.style.width;

    const inputWrap = document.createElement('div');
    inputWrap.className = 'cp-input-wrap';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-control cp-input' + (config.compact ? ' form-control-sm' : '');
    input.placeholder = config.placeholder;
    input.autocomplete = 'off';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'cp-clear';
    clearBtn.title = 'Xóa lựa chọn';
    clearBtn.textContent = '×';
    clearBtn.style.display = 'none';

    const dropdown = document.createElement('div');
    dropdown.className = 'cp-dropdown';

    inputWrap.appendChild(input);
    inputWrap.appendChild(clearBtn);
    wrap.appendChild(inputWrap);
    wrap.appendChild(dropdown);

    sel.style.display = 'none';
    sel.parentNode.insertBefore(wrap, sel.nextSibling);

    const inst = {
      selectId,
      sel,
      wrap,
      input,
      clearBtn,
      dropdown,
      config,
      open: false,
      activeIdx: -1,
      filtered: []
    };

    function getDisplayLabel() {
      const val = sel.value;
      if (!val) return '';
      const items = getCustomersSource(sel);
      const found = items.find(x => x.id === String(val));
      if (found) {
        return `${found.name}${found.code ? ' (' + found.code + ')' : ''}${found.phone ? ' - ' + found.phone : ''}`;
      }
      const opt = sel.selectedOptions && sel.selectedOptions[0];
      return opt && opt.value ? opt.textContent.trim() : '';
    }

    function updateInputFromSelect() {
      const lbl = getDisplayLabel();
      input.value = lbl;
      input.placeholder = config.emptyLabel || config.placeholder;
      clearBtn.style.display = (sel.value && config.allowEmpty) ? 'flex' : 'none';
    }

    function renderList(queryText) {
      const items = getCustomersSource(sel);
      const qNorm = norm(queryText);
      const tokens = qNorm ? qNorm.split(/\s+/).filter(Boolean) : [];
      const matched = tokens.length
        ? items.filter(it => tokens.every(t => it.searchText.includes(t)))
        : items;

      const MAX_SHOW = 30;
      const shown = matched.slice(0, MAX_SHOW);
      inst.filtered = shown;
      inst.activeIdx = shown.length ? 0 : -1;

      const curVal = String(sel.value || '');
      let html = '';

      if (config.allowEmpty) {
        html += `<div class="cp-item cp-item-empty ${!curVal ? 'selected' : ''}" data-val="">
          <span>${esc(config.emptyLabel)}</span>
        </div>`;
      }

      if (!shown.length) {
        html += `<div class="cp-empty">Không tìm thấy khách hàng khớp "<strong>${esc(queryText)}</strong>"</div>`;
      } else {
        html += shown.map((it, idx) => {
          const isSel = it.id === curVal;
          const isAct = idx === inst.activeIdx;
          const subParts = [];
          if (it.code) subParts.push(`[${it.code}]`);
          if (it.phone) subParts.push(`📞 ${it.phone}`);
          if (it.tax_company) subParts.push(`🏢 ${it.tax_company}`);
          else if (it.tax_code) subParts.push(`MST: ${it.tax_code}`);
          const debtBadge = (config.showDebt && it.debt > 0)
            ? `<span class="cp-debt">Nợ ${fmtMoney(it.debt)}</span>`
            : '';
          return `
            <div class="cp-item ${isSel ? 'selected' : ''} ${isAct ? 'active' : ''}" data-val="${esc(it.id)}" data-idx="${idx}">
              <div class="cp-item-top">
                <span class="cp-item-name">${esc(it.name)}</span>
                ${debtBadge}
              </div>
              ${subParts.length ? `<div class="cp-item-sub">${esc(subParts.join(' • '))}</div>` : ''}
            </div>
          `;
        }).join('');
        if (matched.length > MAX_SHOW) {
          html += `<div class="cp-more">Đang hiện ${MAX_SHOW}/${matched.length} khách — gõ thêm tên hoặc SĐT để thu hẹp...</div>`;
        }
      }
      dropdown.innerHTML = html;
    }

    function openDropdown(filterText) {
      inst.open = true;
      renderList(filterText !== undefined ? filterText : '');
      dropdown.classList.add('open');
    }

    function closeDropdown(restoreLabel = true) {
      inst.open = false;
      dropdown.classList.remove('open');
      if (restoreLabel) updateInputFromSelect();
    }

    function selectValue(val) {
      const nextVal = String(val || '');
      const changed = String(sel.value || '') !== nextVal;
      sel.value = nextVal;
      closeDropdown(true);
      if (changed) {
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }

    function highlightIdx(idx) {
      const els = dropdown.querySelectorAll('.cp-item[data-idx]');
      if (!els.length) return;
      inst.activeIdx = ((idx % els.length) + els.length) % els.length;
      els.forEach((el, i) => {
        el.classList.toggle('active', i === inst.activeIdx);
        if (i === inst.activeIdx) el.scrollIntoView({ block: 'nearest' });
      });
    }

    input.addEventListener('focus', () => {
      input.select();
      openDropdown('');
    });

    input.addEventListener('input', () => {
      openDropdown(input.value);
    });

    input.addEventListener('keydown', (e) => {
      if (!inst.open && (e.key === 'ArrowDown' || e.key === 'Enter')) {
        e.preventDefault();
        openDropdown(input.value);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        highlightIdx(inst.activeIdx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        highlightIdx(inst.activeIdx - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const act = dropdown.querySelector('.cp-item.active');
        if (act) selectValue(act.dataset.val);
        else if (inst.filtered.length === 1) selectValue(inst.filtered[0].id);
        else closeDropdown(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeDropdown(true);
        input.blur();
      }
    });

    dropdown.addEventListener('mousedown', (e) => {
      const item = e.target.closest('.cp-item');
      if (!item) return;
      e.preventDefault();
      selectValue(item.dataset.val);
    });

    clearBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      selectValue('');
    });

    document.addEventListener('mousedown', (e) => {
      if (inst.open && !wrap.contains(e.target)) closeDropdown(true);
    });

    // Tự đồng bộ khi code bên ngoài thay đổi danh sách option
    const mo = new MutationObserver(() => {
      if (!inst.open) updateInputFromSelect();
    });
    mo.observe(sel, { childList: true });

    inst.sync = updateInputFromSelect;
    instances.set(selectId, inst);
    updateInputFromSelect();
    return inst;
  }

  function sync(selectId) {
    if (selectId) {
      const inst = instances.get(selectId);
      if (inst) inst.sync();
      return;
    }
    instances.forEach(inst => inst.sync());
  }

  window.CustomerPicker = { attach, sync, norm };
})();
