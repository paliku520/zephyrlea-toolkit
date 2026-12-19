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
    const pinButton = box.querySelector('[data-win="pin"]');

    const paintMaximized = (maximized) => {
      if (!maxButton) return;
      maxButton.classList.toggle('is-maximized', Boolean(maximized));
      maxButton.title = maximized ? '还原' : '最大化';
      maxButton.setAttribute('aria-label', maxButton.title);
    };

    /** 图钉：只有调试控制台有这个按钮，主窗口没有就是空操作 */
    const paintPinned = (onTop) => {
      if (!pinButton) return;
      pinButton.classList.toggle('is-active', Boolean(onTop));
      pinButton.title = onTop ? '取消置顶' : '置顶窗口';
      pinButton.setAttribute('aria-label', pinButton.title);
      pinButton.setAttribute('aria-pressed', onTop ? 'true' : 'false');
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
      } else if (action === 'pin') {
        api.toggleAlwaysOnTop()
          .then((result) => paintPinned(result && result.onTop))
          .catch(() => {});
      } else if (action === 'close') {
        api.close().catch(() => {});
      }
    });

    api.onMaximizeChange((payload) => paintMaximized(payload && payload.maximized));
    // 状态一次性拉齐：最大化图标 + 置顶按钮（会话内记住的置顶要画成按下态）
    api.state()
      .then((info) => {
        paintMaximized(info && info.maximized);
        paintPinned(info && info.alwaysOnTop);
      })
      .catch(() => {});
  }

  /**
   * 标题栏的「打开调试控制台」按钮。
   * 调试模式是会话级的、默认关闭，所以点这里直接开启再打开控制台，
   * 不用先跳设置页——它本来就是个快捷入口。
   */
  function initConsoleButton() {
    const button = document.querySelector('[data-action="console"]');
    const debug = window.toolkit && window.toolkit.debug;
    if (!button || !debug) return;

    button.addEventListener('click', async () => {
      if (button.dataset.busy === '1') return;
      button.dataset.busy = '1';
      try {
        await debug.setEnabled(true);
        await debug.open();
        button.classList.add('is-active');
        setTimeout(() => button.classList.remove('is-active'), 1200);
        if (window.Toast) window.Toast.info('调试控制台已打开', '按 Ctrl+Shift+D 可随时开关');
      } catch (error) {
        console.error('[shell] 打开调试控制台失败', error);
        if (window.Toast) window.Toast.error('打开调试控制台失败', error && error.message);
      } finally {
        delete button.dataset.busy;
      }
    });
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
      initConsoleButton();
      watchScrolling();
    },
  };
})();
