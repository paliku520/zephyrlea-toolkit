'use strict';

/**
 * 共享悬停提示：任意带 data-tip 的元素，鼠标悬停或键盘聚焦时显示。
 *
 * 用法：页面先引入 tooltip.css，再加载本脚本
 *
 * 声明式：
 *   <button type="button" data-tip="第一行&#10;第二行">?</button>
 * 脚本挂载 / 更新：
 *   window.Tooltip.attach(el, '提示文案');
 *   window.Tooltip.hide();
 *
 * 行为：
 *   - 内容按纯文本写入，\n 由 CSS white-space: pre-line 呈现为换行；
 *   - 默认显示在锚点上方，空间不足时翻到下方，左右夹在视口边缘内；
 *   - 鼠标移出 / 失焦后 80ms 收起（留出跨过子节点的时间）；
 *     滚动、窗口缩放、Esc 立即收起；
 *   - 浮层 pointer-events: none 不拦截鼠标，显示期间给锚点补 aria-describedby。
 */

(function () {
  const GAP = 8;
  const MARGIN = 8;
  const HIDE_DELAY = 80;

  let tipEl = null;
  let textEl = null;
  let anchor = null;
  let hideTimer = 0;

  function ensureTip() {
    if (tipEl) return tipEl;
    tipEl = document.createElement('div');
    tipEl.className = 'ui-tooltip';
    tipEl.id = 'ui-tooltip';
    tipEl.setAttribute('role', 'tooltip');
    tipEl.hidden = true;

    const arrow = document.createElement('span');
    arrow.className = 'ui-tooltip-arrow';
    arrow.setAttribute('aria-hidden', 'true');

    textEl = document.createElement('span');
    textEl.className = 'ui-tooltip-text';

    tipEl.append(arrow, textEl);
    document.body.appendChild(tipEl);
    return tipEl;
  }

  function position(anchorEl) {
    const el = ensureTip();
    const a = anchorEl.getBoundingClientRect();
    el.hidden = false;
    const rect = el.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;

    let side = 'top';
    let top = a.top - height - GAP;
    if (top < MARGIN) {
      side = 'bottom';
      top = a.bottom + GAP;
    }
    let left = a.left + a.width / 2 - width / 2;
    left = Math.min(window.innerWidth - width - MARGIN, Math.max(MARGIN, left));

    el.dataset.side = side;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(Math.max(MARGIN, top))}px`;
    const arrowX = Math.min(width - 12, Math.max(12, a.left + a.width / 2 - left));
    el.style.setProperty('--arrow-x', `${Math.round(arrowX)}px`);
  }

  function show(anchorEl) {
    const text = anchorEl && anchorEl.dataset ? anchorEl.dataset.tip : '';
    if (!text) return;
    clearTimeout(hideTimer);
    if (anchor && anchor !== anchorEl) anchor.removeAttribute('aria-describedby');
    anchor = anchorEl;
    ensureTip();
    textEl.textContent = text;
    position(anchorEl);
    void tipEl.offsetWidth;
    tipEl.classList.add('is-visible');
    anchorEl.setAttribute('aria-describedby', tipEl.id);
  }

  function hide() {
    clearTimeout(hideTimer);
    if (anchor) anchor.removeAttribute('aria-describedby');
    anchor = null;
    if (!tipEl) return;
    tipEl.classList.remove('is-visible');
    tipEl.hidden = true;
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, HIDE_DELAY);
  }

  function findAnchor(target) {
    return target instanceof Element ? target.closest('[data-tip]') : null;
  }

  document.addEventListener('mouseover', (event) => {
    const el = findAnchor(event.target);
    if (!el) return;
    if (el === anchor) {
      clearTimeout(hideTimer);
      return;
    }
    show(el);
  });

  document.addEventListener('mouseout', (event) => {
    if (!anchor) return;
    const to = event.relatedTarget;
    if (to instanceof Node && anchor.contains(to)) return;
    scheduleHide();
  });

  document.addEventListener('focusin', (event) => {
    const el = findAnchor(event.target);
    if (el) show(el);
  });

  document.addEventListener('focusout', (event) => {
    const el = findAnchor(event.target);
    if (el && el === anchor) scheduleHide();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide();
  });

  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);

  window.Tooltip = {
    attach(el, text) {
      if (!el) return;
      if (text) el.dataset.tip = text;
      else delete el.dataset.tip;
      if (anchor === el) {
        if (el.dataset.tip) show(el);
        else hide();
      }
    },
    hide,
  };
})();
