'use strict';

/**
 * 自绘标题栏的渲染层逻辑（主窗口与调试控制台共用）。
 *
 * 窗口是 frameless，标题栏与三枚按钮都是普通 DOM：
 *   - 拖动由 CSS 的 -webkit-app-region: drag 交给系统处理（双击最大化、
 *     边缘贴边吸附、Win+方向键都由系统接管，不用自己写鼠标跟随）；
 *   - 这里只负责按钮点击，以及「最大化 ↔ 还原」的图标同步。
 *
 * 使用方式：引入本文件后调用 window.WindowChrome.init()。
 */
(function () {
  function initWindowControls() {
    const box = document.getElementById('window-controls');
    const api = window.toolkit && window.toolkit.win;
    if (!box || !api) return;

    const maxButton = box.querySelector('[data-win="maximize"]');

    const paintMaximized = (maximized) => {
      if (!maxButton) return;
      maxButton.classList.toggle('is-maximized', Boolean(maximized));
      maxButton.title = maximized ? '还原' : '最大化';
      maxButton.setAttribute('aria-label', maxButton.title);
    };

    box.addEventListener('click', (event) => {
      const button = event.target.closest('[data-win]');
      if (!button) return;

      const action = button.dataset.win;
      if (action === 'minimize') {
        api.minimize().catch(() => {});
      } else if (action === 'maximize') {
        api.toggleMaximize()
          .then((result) => paintMaximized(result && result.maximized))
          .catch(() => {});
      } else if (action === 'close') {
        api.close().catch(() => {});
      }
    });

    api.onMaximizeChange((payload) => paintMaximized(payload && payload.maximized));
    api.state()
      .then((info) => paintMaximized(info && info.maximized))
      .catch(() => {});
  }

  /**
   * 滚动条状态标记：滚动时给 html 打 data-scrolling，停下 900ms 后摘掉，
   * 配合 CSS 让滑块「滚动时短暂加亮加宽、静止后淡回」。
   * scroll 不冒泡，但捕获阶段能收到内部滚动容器的事件，所以用 capture。
   */
  function watchScrolling() {
    const root = document.documentElement;
    let timer = null;

    window.addEventListener(
      'scroll',
      () => {
        if (root.dataset.scrolling !== '1') root.dataset.scrolling = '1';
        clearTimeout(timer);
        timer = setTimeout(() => {
          delete root.dataset.scrolling;
        }, 900);
      },
      { passive: true, capture: true },
    );
  }

  window.WindowChrome = {
    init() {
      initWindowControls();
      watchScrolling();
    },
  };
})();
