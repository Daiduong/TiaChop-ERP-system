// public/js/referrer-picker.js - Smart Searchable Referrer / Partner Combobox (cho phép chọn đối tác/người GT có sẵn HOẶC nhập tên mới tự do)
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

  function getDefaultReferrerPct() {
    const def = window.App && window.App.state && window.App.state.commissionDefaults
      ? Number(window.App.state.commissionDefaults.default_referrer_commission_pct)
      : NaN;
    return Number.isFinite(def) && def >= 0 ? def : 5;
  }

  function resolveCommissionPct(item) {
    if (!item) return 0;
    const rawPct = item.commission_pct;
    const numPct = Number(rawPct);
    if (item.source === 'PARTNER') {
      return Number.isFinite(numPct) && numPct >= 0 ? numPct : 0;
    }
    if (rawPct !== undefined && rawPct !== null && rawPct !== '' && Number.isFinite(numPct) && numPct > 0) {
      return numPct;
    }
    return getDefaultReferrerPct();
  }

  function getReferrersSource() {
    const raw = (window.App && window.App.state && Array.isArray(window.App.state.referrers))
      ? window.App.state.referrers
      : [];
    return raw
      .filter(r => r && String(r.name || '').trim())
      .map(r => ({
        partner_id: r.partner_id || null,
        name: String(r.name || '').trim(),
        phone: String(r.phone || '').trim(),
        bank_info: String(r.bank_info || '').trim(),
        company_name: String(r.company_name || '').trim(),
        commission_pct: resolveCommissionPct(r),
        source: r.source || (r.partner_id ? 'PARTNER' : 'ORDER'),
        searchText: norm([r.name, r.phone, r.company_name, r.bank_info].join(' '))
      }));
  }

  function attach(inputId, opts = {}) {
    const input = document.getElementById(inputId);
    if (!input) return null;

    if (instances.has(inputId)) {
      const existing = instances.get(inputId);
      if (opts && typeof opts === 'object') {
        if (typeof opts.onSelect === 'function') existing.opts.onSelect = opts.onSelect;
        if (typeof opts.onClear === 'function') existing.opts.onClear = opts.onClear;
        if (opts.placeholder) existing.input.placeholder = opts.placeholder;
      }
      existing.sync();
      return existing;
    }

    const wrap = document.createElement('div');
    wrap.className = 'rp-wrap';

    const inputWrap = document.createElement('div');
    inputWrap.className = 'rp-input-wrap';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'rp-clear';
    clearBtn.title = 'Xóa người giới thiệu';
    clearBtn.setAttribute('aria-label', 'Xóa người giới thiệu');
    clearBtn.textContent = '×';
    clearBtn.style.display = 'none';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'rp-toggle';
    toggleBtn.title = 'Chọn từ danh sách người giới thiệu';
    toggleBtn.setAttribute('aria-label', 'Mở danh sách người giới thiệu');
    toggleBtn.textContent = '▾';

    const dropdown = document.createElement('div');
    dropdown.className = 'rp-dropdown';

    const parent = input.parentNode;
    parent.insertBefore(wrap, input);
    input.classList.add('rp-input');
    input.autocomplete = 'off';
    if (opts.placeholder) input.placeholder = opts.placeholder;

    inputWrap.appendChild(input);
    inputWrap.appendChild(clearBtn);
    inputWrap.appendChild(toggleBtn);
    wrap.appendChild(inputWrap);
    wrap.appendChild(dropdown);

    const inst = {
      inputId,
      input,
      wrap,
      inputWrap,
      clearBtn,
      toggleBtn,
      dropdown,
      opts: { ...opts },
      open: false,
      activeIdx: -1,
      filtered: []
    };

    function updateClearButton() {
      clearBtn.style.display = String(input.value || '').trim() ? 'flex' : 'none';
    }

    function positionDropdown() {
      if (typeof inputWrap.getBoundingClientRect !== 'function') return;
      const rect = inputWrap.getBoundingClientRect();
      const modalBody = wrap.closest ? wrap.closest('.modal-body') : null;
      const boundsRect = modalBody && typeof modalBody.getBoundingClientRect === 'function'
        ? modalBody.getBoundingClientRect()
        : { top: 0, bottom: window.innerHeight || 768 };

      const viewportH = window.innerHeight || 768;
      const effectiveTop = Math.max(0, boundsRect.top || 0);
      const effectiveBottom = Math.min(viewportH, boundsRect.bottom || viewportH);

      const spaceBelow = Math.max(0, effectiveBottom - rect.bottom);
      const spaceAbove = Math.max(0, rect.top - effectiveTop);
      const needed = Math.min(dropdown.scrollHeight || 240, 260);

      if (spaceBelow < needed && spaceAbove > spaceBelow) {
        dropdown.classList.add('open-up');
        if (spaceAbove > 100 && spaceAbove < 260) {
          dropdown.style.maxHeight = `${Math.max(120, Math.floor(spaceAbove - 8))}px`;
        } else {
          dropdown.style.maxHeight = '';
        }
      } else {
        dropdown.classList.remove('open-up');
        if (spaceBelow > 100 && spaceBelow < 260) {
          dropdown.style.maxHeight = `${Math.max(120, Math.floor(spaceBelow - 8))}px`;
        } else {
          dropdown.style.maxHeight = '';
        }
      }
    }

    function renderList(queryText) {
      const items = getReferrersSource();
      const qRaw = String(queryText || '').trim();
      const qNorm = norm(qRaw);
      const tokens = qNorm ? qNorm.split(/\s+/).filter(Boolean) : [];
      const matched = tokens.length
        ? items.filter(it => tokens.every(t => it.searchText.includes(t)))
        : items;

      const MAX_SHOW = 30;
      const shown = matched.slice(0, MAX_SHOW);
      inst.filtered = shown;

      const curNorm = norm(input.value);
      const hasExactMatch = qNorm && items.some(it => norm(it.name) === qNorm);

      let html = '';
      if (String(input.value || '').trim()) {
        html += `<div class="rp-item rp-item-clear" data-clear="1">
          <span>✕ Xóa người giới thiệu</span>
        </div>`;
      }

      if (shown.length) {
        html += shown.map((it, idx) => {
          const isSel = curNorm && norm(it.name) === curNorm;
          const badge = it.source === 'PARTNER'
            ? '<span class="rp-badge rp-badge-partner">🤝 Đối tác</span>'
            : '<span class="rp-badge rp-badge-ref">👤 Đã GT</span>';
          const pctStr = `${it.commission_pct}% HH`;
          const subParts = [];
          if (it.phone) subParts.push(`📞 ${it.phone}`);
          if (it.company_name) subParts.push(it.company_name);
          if (!it.phone && it.bank_info) subParts.push(`🏦 ${it.bank_info}`);
          return `
            <div class="rp-item ${isSel ? 'selected' : ''}" data-idx="${idx}">
              <div class="rp-item-top">
                <span class="rp-item-name">${esc(it.name)}</span>
                <span class="rp-item-badges">${badge}<span class="rp-pct">${esc(pctStr)}</span></span>
              </div>
              ${subParts.length ? `<div class="rp-item-sub">${esc(subParts.join(' • '))}</div>` : ''}
            </div>
          `;
        }).join('');

        if (matched.length > MAX_SHOW) {
          html += `<div class="rp-more">Đang hiện ${MAX_SHOW}/${matched.length} người GT — gõ thêm tên hoặc SĐT...</div>`;
        }
      } else if (!qRaw) {
        html += '<div class="rp-empty">Chưa có người giới thiệu nào — hãy nhập tên mới trực tiếp.</div>';
      }

      if (qRaw && !hasExactMatch) {
        html += `<div class="rp-item rp-item-new" data-new="1">
          <span>✨ Sử dụng tên mới: "<strong>${esc(qRaw)}</strong>"</span>
        </div>`;
      }

      dropdown.innerHTML = html;

      const selectable = dropdown.querySelectorAll('.rp-item[data-idx], .rp-item[data-new]');
      inst.activeIdx = selectable.length ? 0 : -1;
      if (inst.activeIdx >= 0) {
        selectable[0].classList.add('active');
      }
    }

    function openDropdown(filterText) {
      inst.open = true;
      renderList(filterText !== undefined ? filterText : '');
      dropdown.classList.add('open');
      positionDropdown();
    }

    function closeDropdown() {
      inst.open = false;
      dropdown.classList.remove('open');
      dropdown.classList.remove('open-up');
      dropdown.style.maxHeight = '';
      updateClearButton();
    }

    function selectItem(item) {
      input.value = item.name || '';
      closeDropdown();
      if (typeof inst.opts.onSelect === 'function') {
        inst.opts.onSelect(item);
      } else {
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }

    function clearSelection() {
      input.value = '';
      closeDropdown();
      if (typeof inst.opts.onClear === 'function') {
        inst.opts.onClear();
      } else {
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }

    function acceptNewText() {
      closeDropdown();
      updateClearButton();
    }

    function highlightIdx(idx) {
      const els = dropdown.querySelectorAll('.rp-item[data-idx], .rp-item[data-new]');
      if (!els.length) return;
      inst.activeIdx = ((idx % els.length) + els.length) % els.length;
      els.forEach((el, i) => {
        el.classList.toggle('active', i === inst.activeIdx);
        if (i === inst.activeIdx && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest' });
        }
      });
    }

    input.addEventListener('focus', () => {
      openDropdown('');
    });

    input.addEventListener('input', () => {
      updateClearButton();
      openDropdown(input.value);
    });

    input.addEventListener('blur', () => {
      setTimeout(() => {
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        if (inst.open && (!activeEl || typeof wrap.contains !== 'function' || !wrap.contains(activeEl))) {
          closeDropdown();
        }
      }, 0);
    });

    input.addEventListener('keydown', (e) => {
      if (!inst.open) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          openDropdown(input.value);
        }
        return;
      }

      if (e.key === 'Tab') {
        closeDropdown();
        return;
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        highlightIdx(inst.activeIdx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        highlightIdx(inst.activeIdx - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const act = dropdown.querySelector('.rp-item.active');
        if (act) {
          if (act.dataset.clear === '1') {
            clearSelection();
          } else if (act.dataset.new === '1') {
            acceptNewText();
          } else if (act.dataset.idx !== undefined) {
            const picked = inst.filtered[Number(act.dataset.idx)];
            if (picked) selectItem(picked);
            else acceptNewText();
          }
        } else {
          acceptNewText();
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeDropdown();
      }
    });

    toggleBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (inst.open) {
        closeDropdown();
      } else {
        input.focus();
        openDropdown('');
      }
    });

    clearBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearSelection();
    });

    dropdown.addEventListener('mousedown', (e) => {
      const itemEl = e.target && typeof e.target.closest === 'function' ? e.target.closest('.rp-item') : null;
      if (!itemEl) return;
      e.preventDefault();
      if (itemEl.dataset.clear === '1') {
        clearSelection();
      } else if (itemEl.dataset.new === '1') {
        acceptNewText();
      } else if (itemEl.dataset.idx !== undefined) {
        const picked = inst.filtered[Number(itemEl.dataset.idx)];
        if (picked) selectItem(picked);
      }
    });

    document.addEventListener('mousedown', (e) => {
      if (inst.open && (typeof wrap.contains !== 'function' || !wrap.contains(e.target))) {
        closeDropdown();
      }
    });

    inst.sync = function () {
      updateClearButton();
      if (inst.open) {
        renderList(input.value);
        positionDropdown();
      }
    };

    inst.close = closeDropdown;
    inst.openDropdown = openDropdown;

    instances.set(inputId, inst);
    updateClearButton();
    return inst;
  }

  function sync(inputId) {
    if (inputId) {
      const inst = instances.get(inputId);
      if (inst) inst.sync();
      return;
    }
    instances.forEach(inst => inst.sync());
  }

  function syncAll() {
    sync();
  }

  function closeAll() {
    instances.forEach(inst => {
      if (inst.open) inst.close();
    });
  }

  window.ReferrerPicker = { attach, sync, syncAll, closeAll, norm, resolveCommissionPct };
})();
