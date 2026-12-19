'use strict';

/**
 * 固定页面缩放为 100%。
 *
 * 应用不提供界面缩放调节：主窗口与调试控制台始终保持 1:1，避免临时缩放把
 * 自绘标题栏、设置页布局或工具页挤乱。三层兜底：
 *   1. 页面加载完成强制 setZoomFactor(1)；
 *   2. 拦截 Ctrl/Cmd + 加号 / 减号 / 0 缩放快捷键；
 *   3. 拦截 Ctrl+滚轮 / 触控板捏合（zoom-changed）并关闭 visual zoom；
 *      同时移除窗口菜单，避免 Alt 唤出菜单里的 Zoom In / Out / Reset。
 */

function enforceZoom(contents) {
  if (!contents || contents.isDestroyed()) return;
  try {
    contents.setZoomFactor(1);
  } catch {
    /* 窗口销毁过程中忽略 */
  }
}

function lockWindowZoom(win) {
  const contents = win.webContents;
  if (!contents) return win;

  // 自绘标题栏不需要菜单；去掉后也不会出现 View → Zoom In / Out / Reset
  if (process.platform !== 'darwin' && typeof win.removeMenu === 'function') {
    try {
      win.removeMenu();
    } catch {
      /* ignore */
    }
  }

  const applyFixedZoom = () => {
    if (contents.isDestroyed()) return;
    try {
      const pending = contents.setVisualZoomLevelLimits(1, 1);
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
      /* ignore */
    }
    enforceZoom(contents);
  };

  contents.on('dom-ready', applyFixedZoom);
  contents.on('did-finish-load', applyFixedZoom);

  contents.on('zoom-changed', (event) => {
    if (typeof event.preventDefault === 'function') event.preventDefault();
    enforceZoom(contents);
  });

  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' && input.type !== 'rawKeyDown') return;
    const withModifier = process.platform === 'darwin' ? input.meta : input.control;
    if (!withModifier || input.alt) return;

    const code = String(input.code || '');
    const key = String(input.key || '');
    const isZoomKey =
      code === 'Equal' ||
      code === 'NumpadAdd' ||
      key === '+' ||
      key === '=' ||
      code === 'Minus' ||
      code === 'NumpadSubtract' ||
      key === '-' ||
      key === '_' ||
      code === 'Digit0' ||
      code === 'Numpad0' ||
      key === '0';
    if (!isZoomKey) return;

    event.preventDefault();
    enforceZoom(contents);
  });

  // 注意：页面首次导航前不能调 setZoomFactor，否则 Electron 会把加载中断成 ERR_FAILED；
  // 100% 由 dom-ready / did-finish-load 的 applyFixedZoom 统一施加。
  return win;
}

module.exports = { lockWindowZoom, enforceZoom };
