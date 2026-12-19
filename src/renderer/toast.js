'use strict';

/**
 * Toast 提示框（外壳层）：右下角堆叠卡片，底部倒计时细线。
 *
 * 设计：
 *   - 统一在外壳渲染，覆盖在 iframe 之上：工具页用 ToolBridge.toast() 请求，外壳转发到 app.toast；
 *   - 最多同屏 4 条，超出时立即顶掉最旧的一条；
 *   - 默认 4 秒自动消失；悬停 / 聚焦时暂停计时，移开继续；duration: 0 表示常驻（不画倒计时）；
 *   - 倒计时用 rAF + transform 驱动，不走 CSS animation —— 避免被 prefers-reduced-motion
 *     的全局「动画时长归零」误伤（那样提示会一闪而过）。
 *
 * API（仅外壳 window.Toast；页内请用 ToolBridge.toast）：
 *   Toast.show({ type: 'success' | 'error' | 'warning' | 'info', title, message, duration })
 *   Toast.success(title, message, options) / error / warning / info
 *   Toast.dismissAll()
 * 返回值：{ dismiss(), el }（传空内容时返回 null）
 */
(function () {
  const MAX_VISIBLE = 4;
  const DEFAULT_DURATION = 4000;
  const TYPES = ['success', 'error', 'warning', 'info'];

  const ICONS = {
    success:
      '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M2.6 7.4l2.9 2.9 5.9-6.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    error:
      '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M3.2 3.2l7.6 7.6M10.8 3.2l-7.6 7.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    warning:
      '<svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 2.2l5.4 9.6H1.6L7 2.2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M7 5.6v2.6M7 10v.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
    info: '<svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.1" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M7 6.3v3.1M7 4.3v.3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  };

  const CLOSE_ICON =
    '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1.7 1.7l6.6 6.6M8.3 1.7L1.7 8.3"/></svg>';

  /** @type {HTMLElement | null} */
  let layer = null;
  /** 按出现顺序保存当前活动的 toast（最旧在前，最旧的在堆叠最上方） */
  const active = new Set();

  function ensureLayer() {
    if (layer && document.body.contains(layer)) return layer;
    layer = document.getElementById('toast-layer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'toast-layer';
      layer.className = 'toast-layer';
      document.body.appendChild(layer);
    }
    layer.setAttribute('role', 'region');
    layer.setAttribute('aria-label', '通知');
    layer.setAttribute('aria-live', 'polite');
    return layer;
  }

  function normalizeType(value) {
    const raw = String(value || 'info').toLowerCase();
    if (raw === 'warn') return 'warning';
    if (raw === 'danger') return 'error';
    return TYPES.includes(raw) ? raw : 'info';
  }

  function paintTimer(entry, ratio) {
    if (!entry.bar) return;
    const clamped = Math.min(1, Math.max(0, ratio));
    entry.bar.style.transform = `scaleX(${clamped})`;
  }

  function tick(entry, now) {
    entry.remaining = Math.max(0, entry.leftAtStart - (now - entry.startedAt));
    paintTimer(entry, entry.remaining / entry.duration);
    if (entry.remaining <= 0) {
      dismiss(entry);
      return;
    }
    entry.raf = requestAnimationFrame((ts) => tick(entry, ts));
  }

  function pauseTimer(entry) {
    if (!entry.raf) return;
    cancelAnimationFrame(entry.raf);
    entry.raf = 0;
  }

  function resumeTimer(entry) {
    if (entry.closed || entry.duration <= 0 || entry.raf) return;
    if (entry.hover || entry.focus) return;
    entry.startedAt = performance.now();
    entry.leftAtStart = entry.remaining;
    entry.raf = requestAnimationFrame((ts) => tick(entry, ts));
  }

  /** 悬停 / 聚焦任一成立就暂停，两个都结束才继续 */
  function syncPause(entry) {
    if (entry.hover || entry.focus) pauseTimer(entry);
    else resumeTimer(entry);
  }

  function dismiss(entry, { immediate = false } = {}) {
    if (!entry || entry.closed) return;
    entry.closed = true;
    pauseTimer(entry);
    active.delete(entry);

    const el = entry.el;
    if (!el || !el.parentNode) return;
    if (immediate) {
      el.remove();
      return;
    }
    el.classList.add('is-leaving');
    // 动画优先，另有定时兜底（某些环境 animationend 可能不触发）
    const remove = () => el.remove();
    el.addEventListener('animationend', remove, { once: true });
    setTimeout(remove, 400);
  }

  function enforceLimit() {
    while (active.size > MAX_VISIBLE) {
      const oldest = active.values().next().value;
      if (!oldest) break;
      dismiss(oldest, { immediate: true });
    }
  }

  function show(options) {
    const opts = typeof options === 'string' ? { title: options } : options || {};
    const type = normalizeType(opts.type);
    const title = opts.title == null ? '' : String(opts.title);
    const message = opts.message == null ? '' : String(opts.message);
    if (!title && !message) return null;

    const rawDuration = opts.duration === undefined ? DEFAULT_DURATION : Number(opts.duration);
    const duration = Number.isFinite(rawDuration) ? Math.max(0, rawDuration) : DEFAULT_DURATION;

    const el = document.createElement('div');
    el.className = `toast toast--${type}` + (duration === 0 ? ' is-sticky' : '');
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');

    const icon = document.createElement('span');
    icon.className = 'toast-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = ICONS[type];

    const body = document.createElement('div');
    body.className = 'toast-body';

    if (title) {
      const titleEl = document.createElement('div');
      titleEl.className = 'toast-title';
      titleEl.textContent = title;
      body.appendChild(titleEl);
    }
    if (message) {
      const messageEl = document.createElement('div');
      messageEl.className = 'toast-message';
      messageEl.textContent = message;
      body.appendChild(messageEl);
    }

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.title = '关闭提示';
    close.setAttribute('aria-label', '关闭提示');
    close.innerHTML = CLOSE_ICON;

    const timer = document.createElement('span');
    timer.className = 'toast-timer';
    timer.setAttribute('aria-hidden', 'true');
    const bar = document.createElement('i');
    timer.appendChild(bar);

    el.append(icon, body, close, timer);

    const entry = {
      el,
      type,
      duration,
      remaining: duration,
      startedAt: 0,
      leftAtStart: duration,
      raf: 0,
      closed: false,
      hover: false,
      focus: false,
      bar,
    };

    close.addEventListener('click', () => dismiss(entry));
    el.addEventListener('mouseenter', () => {
      entry.hover = true;
      syncPause(entry);
    });
    el.addEventListener('mouseleave', () => {
      entry.hover = false;
      syncPause(entry);
    });
    el.addEventListener('focusin', () => {
      entry.focus = true;
      syncPause(entry);
    });
    el.addEventListener('focusout', () => {
      entry.focus = false;
      syncPause(entry);
    });

    ensureLayer().appendChild(el);
    active.add(entry);
    enforceLimit();

    if (duration > 0) {
      entry.startedAt = performance.now();
      entry.leftAtStart = duration;
      entry.raf = requestAnimationFrame((ts) => tick(entry, ts));
    }

    return {
      el,
      dismiss: () => dismiss(entry),
    };
  }

  function shortcut(type) {
    return (title, message, options) =>
      show(Object.assign({}, options || {}, { type, title, message }));
  }

  window.Toast = {
    show,
    success: shortcut('success'),
    error: shortcut('error'),
    warning: shortcut('warning'),
    info: shortcut('info'),
    dismissAll() {
      for (const entry of [...active]) dismiss(entry, { immediate: true });
    },
    get count() {
      return active.size;
    },
  };
})();
