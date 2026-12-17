// ===== PUP-CRS Custom Modal System =====
// Replaces native browser alert() with styled modals matching the CRS design system.

(function () {
  'use strict';

  // ── Icon SVG templates ──
  const ICONS = {
    success: `<svg xmlns="http://www.w3.org/2000/svg" class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
      <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/>
    </svg>`,
    error: `<svg xmlns="http://www.w3.org/2000/svg" class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
      <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/>
    </svg>`,
    warning: `<svg xmlns="http://www.w3.org/2000/svg" class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
      <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/>
    </svg>`,
    info: `<svg xmlns="http://www.w3.org/2000/svg" class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
      <path stroke-linecap="round" stroke-linejoin="round" d="M13 16h-1v-4h-1m1-4h.01M12 20a8 8 0 100-16 8 8 0 000 16z"/>
    </svg>`,
  };

  // ── Theme definitions matching PUP Brand & CRS design system ──
  const THEMES = {
    success: {
      iconColor: '#15803d',
      iconBg: '#f0fdf4',
      iconBorder: '#bbf7d0',
      badgeClass: 'crs-modal-icon-success',
      btnClass: 'crs-modal-btn-primary'
    },
    error: {
      iconColor: '#b91c1c',
      iconBg: '#fef2f2',
      iconBorder: '#fecaca',
      badgeClass: 'crs-modal-icon-error',
      btnClass: 'crs-modal-btn-primary'
    },
    warning: {
      iconColor: '#b45309',
      iconBg: '#fffbeb',
      iconBorder: '#fde68a',
      badgeClass: 'crs-modal-icon-warning',
      btnClass: 'crs-modal-btn-primary'
    },
    info: {
      iconColor: '#1d4ed8',
      iconBg: '#eff6ff',
      iconBorder: '#bfdbfe',
      badgeClass: 'crs-modal-icon-info',
      btnClass: 'crs-modal-btn-primary'
    },
  };

  // ── Title defaults per type ──
  const TITLES = {
    success: 'Success',
    error: 'Notice',
    warning: 'Attention Needed',
    info: 'System Information',
  };

  /**
   * Show a styled CRS modal dialog matching the PUP Canlalay CRS theme.
   * @param {string} message  — the body text
   * @param {object} [opts]   — optional overrides
   * @param {'success'|'error'|'warning'|'info'} [opts.type='info']
   * @param {string}   [opts.title]       — custom title
   * @param {string}   [opts.buttonText]  — label for the button (default: "Acknowledge" or "OK")
   * @param {function} [opts.onClose]     — callback after modal is dismissed
   * @returns {Promise<void>}             — resolves when user clicks the button or presses Esc
   */
  function crsModal(message, opts) {
    const o = Object.assign({ type: 'info', buttonText: 'OK' }, opts);
    const type = THEMES[o.type] ? o.type : 'info';
    const theme = THEMES[type];
    const title = o.title || TITLES[type];

    return new Promise(function (resolve) {
      const targetParent = document.body || document.documentElement;

      // Overlay
      const overlay = document.createElement('div');
      overlay.className = 'crs-modal-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-label', title);

      // Safe HTML escaping for message & title
      function escapeHtml(str) {
        if (!str) return '';
        return String(str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      // Dialog panel
      overlay.innerHTML = `
        <div class="crs-modal-panel">
          <div class="crs-modal-header-strip"></div>
          <div class="crs-modal-body">
            <div class="crs-modal-icon-wrap ${theme.badgeClass}" style="color:${theme.iconColor}; background:${theme.iconBg}; border: 1.5px solid ${theme.iconBorder};">
              ${ICONS[type]}
            </div>
            <div class="crs-modal-pup-tag">PUP CANLALAY CAMPUS CRS</div>
            <h3 class="crs-modal-title">${escapeHtml(title)}</h3>
            <p class="crs-modal-message">${escapeHtml(message)}</p>
            <button type="button" class="crs-modal-btn ${theme.btnClass}">
              <span>${escapeHtml(o.buttonText)}</span>
            </button>
          </div>
        </div>
      `;

      targetParent.appendChild(overlay);

      // Trigger animation smoothly
      requestAnimationFrame(function () {
        overlay.classList.add('crs-modal-visible');
      });

      const okBtn = overlay.querySelector('.crs-modal-btn');

      let closed = false;
      function close() {
        if (closed) return;
        closed = true;

        document.removeEventListener('keydown', keyHandler);
        overlay.classList.remove('crs-modal-visible');

        overlay.addEventListener('transitionend', function handler() {
          overlay.removeEventListener('transitionend', handler);
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          if (typeof o.onClose === 'function') o.onClose();
          resolve();
        });

        // Fallback cleanup if transition doesn't fire
        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          if (typeof o.onClose === 'function') o.onClose();
          resolve();
        }, 320);
      }

      function keyHandler(e) {
        if (e.key === 'Escape' || e.key === 'Enter') {
          e.preventDefault();
          close();
        }
      }

      if (okBtn) {
        okBtn.addEventListener('click', close);
        // Focus the button immediately
        setTimeout(function () {
          try { okBtn.focus(); } catch (_) {}
        }, 50);
      }

      document.addEventListener('keydown', keyHandler);

      // Close if user clicks background outside panel
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) {
          close();
        }
      });
    });
  }

  // ── Convenience helpers ──
  crsModal.success = function (msg, opts) { return crsModal(msg, Object.assign({ type: 'success' }, opts)); };
  crsModal.error   = function (msg, opts) { return crsModal(msg, Object.assign({ type: 'error' }, opts)); };
  crsModal.warning = function (msg, opts) { return crsModal(msg, Object.assign({ type: 'warning' }, opts)); };
  crsModal.info    = function (msg, opts) { return crsModal(msg, Object.assign({ type: 'info' }, opts)); };

  /**
   * Show a styled CRS confirmation dialog matching the PUP Canlalay CRS theme.
   * @param {string} message  — the body text / question
   * @param {object} [opts]   — optional overrides
   * @param {'warning'|'error'|'info'|'success'} [opts.type='warning']
   * @param {string}   [opts.title]        — custom title
   * @param {string}   [opts.confirmText]  — label for confirm button (default: "Confirm")
   * @param {string}   [opts.cancelText]   — label for cancel button (default: "Cancel")
   * @param {boolean}  [opts.danger]       — if true, uses danger red button for confirm
   * @returns {Promise<boolean>}           — resolves to true if confirmed, false if cancelled
   */
  function crsConfirm(message, opts) {
    const o = Object.assign({
      type: 'warning',
      confirmText: 'Confirm',
      cancelText: 'Cancel',
      danger: false
    }, opts);

    const type = THEMES[o.type] ? o.type : 'warning';
    const theme = THEMES[type];
    const title = o.title || 'Confirm Action';

    return new Promise(function (resolve) {
      const targetParent = document.body || document.documentElement;

      const overlay = document.createElement('div');
      overlay.className = 'crs-modal-overlay';
      overlay.setAttribute('role', 'alertdialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-label', title);

      function escapeHtml(str) {
        if (!str) return '';
        return String(str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      const confirmBtnClass = o.danger ? 'crs-modal-btn-danger' : 'crs-modal-btn-primary';

      overlay.innerHTML = `
        <div class="crs-modal-panel">
          <div class="crs-modal-header-strip"></div>
          <div class="crs-modal-body">
            <div class="crs-modal-icon-wrap ${theme.badgeClass}" style="color:${theme.iconColor}; background:${theme.iconBg}; border: 1.5px solid ${theme.iconBorder};">
              ${ICONS[type]}
            </div>
            <div class="crs-modal-pup-tag">PUP CANLALAY CAMPUS CRS</div>
            <h3 class="crs-modal-title">${escapeHtml(title)}</h3>
            <p class="crs-modal-message">${escapeHtml(message)}</p>
            <div class="crs-modal-btn-group">
              <button type="button" class="crs-modal-btn crs-modal-btn-secondary crs-modal-cancel-btn">
                <span>${escapeHtml(o.cancelText)}</span>
              </button>
              <button type="button" class="crs-modal-btn ${confirmBtnClass} crs-modal-confirm-btn">
                <span>${escapeHtml(o.confirmText)}</span>
              </button>
            </div>
          </div>
        </div>
      `;

      targetParent.appendChild(overlay);

      requestAnimationFrame(function () {
        overlay.classList.add('crs-modal-visible');
      });

      const confirmBtn = overlay.querySelector('.crs-modal-confirm-btn');
      const cancelBtn = overlay.querySelector('.crs-modal-cancel-btn');

      let closed = false;
      function close(result) {
        if (closed) return;
        closed = true;

        document.removeEventListener('keydown', keyHandler);
        overlay.classList.remove('crs-modal-visible');

        overlay.addEventListener('transitionend', function handler() {
          overlay.removeEventListener('transitionend', handler);
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          resolve(result);
        });

        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          resolve(result);
        }, 320);
      }

      function keyHandler(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          close(false);
        }
      }

      if (confirmBtn) {
        confirmBtn.addEventListener('click', function () { close(true); });
      }
      if (cancelBtn) {
        cancelBtn.addEventListener('click', function () { close(false); });
      }

      // Default focus on confirm button
      setTimeout(function () {
        try {
          if (confirmBtn) confirmBtn.focus();
        } catch (_) {}
      }, 50);

      document.addEventListener('keydown', keyHandler);

      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) {
          close(false);
        }
      });
    });
  }

  crsModal.confirm = crsConfirm;
  window.crsConfirm = crsConfirm;

  /**
   * Show a styled CRS cancellation dialog with an optional remarks textarea.
   * Resolves to { remarks } if confirmed, or null if dismissed.
   */
  function crsCancelPrompt(message, opts) {
    const o = Object.assign({
      type: 'warning',
      title: 'Confirm Cancellation',
      confirmText: 'Yes, Cancel',
      cancelText: 'Keep',
      required: true,
      remarksLabel: 'Cancellation Remarks *',
      remarksPlaceholder: 'e.g. Faculty unavailable, class suspended, room no longer needed...'
    }, opts);

    const type = THEMES[o.type] ? o.type : 'warning';
    const theme = THEMES[type];

    return new Promise(function (resolve) {
      const targetParent = document.body || document.documentElement;
      const overlay = document.createElement('div');
      overlay.className = 'crs-modal-overlay';
      overlay.setAttribute('role', 'alertdialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-label', o.title);

      function escapeHtml(str) {
        if (!str) return '';
        return String(str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      overlay.innerHTML = `
        <div class="crs-modal-panel">
          <div class="crs-modal-header-strip"></div>
          <div class="crs-modal-body">
            <div class="crs-modal-icon-wrap ${theme.badgeClass}" style="color:${theme.iconColor}; background:${theme.iconBg}; border: 1.5px solid ${theme.iconBorder};">
              ${ICONS[type]}
            </div>
            <div class="crs-modal-pup-tag">PUP CANLALAY CAMPUS CRS</div>
            <h3 class="crs-modal-title">${escapeHtml(o.title)}</h3>
            <p class="crs-modal-message">${escapeHtml(message)}</p>
            <div style="width:100%; text-align:left; margin: 12px 0 16px;">
              <label for="crsCancelRemarksInput" style="display:block; font-size:11px; font-weight:700; color:#374151; margin-bottom:6px;">
                ${escapeHtml(o.remarksLabel)}
              </label>
              <textarea id="crsCancelRemarksInput" rows="3" maxlength="500"
                placeholder="${escapeHtml(o.remarksPlaceholder)}"
                style="width:100%; padding:8px 10px; border:1px solid #d1d5db; border-radius:6px; font-size:12px; color:#111827; resize:vertical; outline:none; font-family:inherit;"></textarea>
              <p id="crsCancelRemarksErr" style="display:none; margin-top:4px; font-size:11px; font-weight:600; color:#dc2626;">Cancellation remarks are required.</p>
            </div>
            <div class="crs-modal-btn-group">
              <button type="button" class="crs-modal-btn crs-modal-btn-secondary crs-modal-cancel-btn">
                <span>${escapeHtml(o.cancelText)}</span>
              </button>
              <button type="button" class="crs-modal-btn crs-modal-btn-danger crs-modal-confirm-btn">
                <span>${escapeHtml(o.confirmText)}</span>
              </button>
            </div>
          </div>
        </div>
      `;

      targetParent.appendChild(overlay);
      requestAnimationFrame(function () {
        overlay.classList.add('crs-modal-visible');
      });

      const remarksEl = overlay.querySelector('#crsCancelRemarksInput');
      const remarksErrEl = overlay.querySelector('#crsCancelRemarksErr');
      const confirmBtn = overlay.querySelector('.crs-modal-confirm-btn');
      const cancelBtn = overlay.querySelector('.crs-modal-cancel-btn');

      if (remarksEl) {
        remarksEl.addEventListener('input', function () {
          if (remarksEl.value.trim() !== '') {
            remarksEl.style.borderColor = '#d1d5db';
            if (remarksErrEl) remarksErrEl.style.display = 'none';
          }
        });
      }

      let closed = false;
      function close(confirmed) {
        if (closed) return;
        if (confirmed && o.required && (!remarksEl || remarksEl.value.trim() === '')) {
          if (remarksEl) {
            remarksEl.style.borderColor = '#dc2626';
            try { remarksEl.focus(); } catch (_) {}
          }
          if (remarksErrEl) remarksErrEl.style.display = 'block';
          return;
        }
        closed = true;
        const result = confirmed ? { remarks: (remarksEl ? remarksEl.value.trim() : '') } : null;

        document.removeEventListener('keydown', keyHandler);
        overlay.classList.remove('crs-modal-visible');

        overlay.addEventListener('transitionend', function handler() {
          overlay.removeEventListener('transitionend', handler);
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          resolve(result);
        });

        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          resolve(result);
        }, 320);
      }

      function keyHandler(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          close(false);
        }
      }

      if (confirmBtn) confirmBtn.addEventListener('click', function () { close(true); });
      if (cancelBtn) cancelBtn.addEventListener('click', function () { close(false); });

      setTimeout(function () {
        try { if (remarksEl) remarksEl.focus(); } catch (_) {}
      }, 50);

      document.addEventListener('keydown', keyHandler);
      overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close(false);
      });
    });
  }

  crsModal.cancelPrompt = crsCancelPrompt;
  window.crsCancelPrompt = crsCancelPrompt;

  // ── Person Name Formatter (Proper Case + Middle Initial) ──
  const ROMAN_SUFFIXES = new Set(['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'XI', 'XII']);

  function toProperToken(token) {
    if (!token) return '';
    const upper = token.toUpperCase();
    const cleanAlpha = upper.replace(/[.,]+$/g, '');
    if (ROMAN_SUFFIXES.has(cleanAlpha)) {
      return upper;
    }
    if (token === upper && /[A-Za-z\u00C0-\u024F]/.test(token)) {
      return token.replace(/[A-Za-z\u00C0-\u024F]+/g, function (w) {
        return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      });
    }
    return token;
  }

  function formatPersonName(input, fallback) {
    const fb = fallback !== undefined ? fallback : '';
    if (!input) return fb;

    if (typeof input === 'object') {
      const last = String(input.last_name || '').trim();
      const first = String(input.first_name || '').trim();
      if (last && first) {
        const mid = String(input.middle_name || '').trim();
        const sfx = String(input.suffix || '').trim();
        const midInit = mid ? mid.charAt(0).toUpperCase() + '.' : '';
        const fLast = last.split(/\s+/).map(toProperToken).join(' ');
        const fFirst = first.split(/\s+/).map(toProperToken).join(' ');
        const fSfx = sfx ? toProperToken(sfx) : '';
        return `${fLast}, ${fFirst}${midInit ? ' ' + midInit : ''}${fSfx ? ', ' + fSfx : ''}`;
      }
      input = input.full_name || '';
    }

    const raw = String(input).trim().replace(/\s+/g, ' ');
    if (!raw) return fb;
    return raw.split(' ').map(toProperToken).join(' ');
  }

  function formatPersonInitials(input) {
    const formatted = formatPersonName(input, '');
    if (!formatted) return 'PU';
    const skip = new Set(['JR', 'JR.', 'SR', 'SR.', 'II', 'III', 'IV', 'V', 'VI']);
    const words = formatted
      .replace(/[^A-Za-z\u00C0-\u024F\s,]/g, '')
      .split(/[\s,]+/)
      .filter(function (w) { return w && !skip.has(w.toUpperCase()); });
    if (words.length === 0) return 'PU';
    return words.slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join('');
  }

  window.formatPersonName = formatPersonName;
  window.formatPersonInitials = formatPersonInitials;

  // ── Polyfill / Override window.alert as safety net ──
  const _nativeAlert = window.alert;
  window.crsModal = crsModal;
  window.alert = function (message) {
    return crsModal(String(message));
  };
})();
