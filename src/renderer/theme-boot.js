'use strict';

/**
 * 首屏主题（启动加载页用）。
 *
 * 正常主题要等系统服务就绪后读设置才知道；加载页展示时后端还没起来，
 * 所以主进程按设置文件算好主题经 preload（window.toolkit.initialTheme）提前传入，
 * 在 body 绘制前把 data-theme 打上，避免加载页深浅色闪一下。
 */
(function () {
  const theme = window.toolkit && window.toolkit.initialTheme;
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.dataset.theme = theme;
  }
})();
