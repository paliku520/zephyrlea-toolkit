'use strict';

/**
 * 自绘标题栏支撑：窗口最小化 / 最大化 / 关闭 / 置顶，以及最大化状态回传。
 *
 * 窗口都是 frameless（frame: false），系统标题栏不存在，三枚按钮由渲染层画。
 * Windows 上 thickFrame 默认开启，所以拖动边缘仍可缩放、系统阴影与贴边吸附都还在。
 *
 * 渲染层只拿到「对当前窗口操作」的能力：处理函数一律用 event.sender 反查窗口，
 * 不暴露 BrowserWindow 本身，也不允许指定别的窗口。
 */

const { ipcMain, BrowserWindow } = require('electron');
const { createLogger } = require('./logger');

const log = createLogger('window');

let registered = false;

/**
 * 置顶状态变化的订阅者（目前只有调试控制台用它做会话内记忆）。
 * 置顶是窗口自身状态，主进程这边不落盘，谁需要谁订阅。
 */
const topWatchers = new Set();

function onAlwaysOnTopChange(callback) {
  if (typeof callback !== 'function') return () => {};
  topWatchers.add(callback);
  return () => topWatchers.delete(callback);
}

function emitAlwaysOnTopChange(win, onTop) {
  for (const callback of topWatchers) {
    try {
      callback(win, onTop);
    } catch (error) {
      log.warn(`置顶状态回调异常: ${error?.message || error}`);
    }
  }
}

const ok = (result) => ({ ok: true, result });
const fail = (error) => ({
  ok: false,
  error: { message: error?.message || String(error), code: error?.code || null },
});

/** 从 IPC 事件反查发起的窗口。 */
function windowOf(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

/** 把最大化状态推给该窗口的渲染层（图标要在「最大化 / 还原」之间切换）。 */
function broadcastMaximized(win) {
  if (!win || win.isDestroyed()) return;
  const contents = win.webContents;
  if (!contents || contents.isDestroyed()) return;
  contents.send('window:maximized-changed', { maximized: win.isMaximized() });
}

/**
 * 给窗口挂上状态监听：只有自己触发的最大化/还原才会通知自己。
 * 主窗口与调试控制台各挂一次。
 */
function attachWindowChrome(win) {
  if (!win) return win;

  const notify = () => broadcastMaximized(win);
  win.on('maximize', () => {
    notify();
    log.debug(`窗口已最大化: ${win.getTitle()}`);
  });
  win.on('unmaximize', () => {
    notify();
    log.debug(`窗口已还原: ${win.getTitle()}`);
  });

  // 全屏（F11）时也要让按钮图标跟上
  win.on('enter-full-screen', notify);
  win.on('leave-full-screen', notify);

  return win;
}

/** 注册 IPC 处理函数（进程内只注册一次）。 */
function registerWindowChromeIpc() {
  if (registered) return;
  registered = true;

  ipcMain.handle('window:minimize', (event) => {
    const win = windowOf(event);
    if (!win || win.isDestroyed()) return fail({ message: '窗口不可用', code: 'ENOWINDOW' });
    win.minimize();
    return ok({ minimized: true });
  });

  ipcMain.handle('window:toggle-maximize', (event) => {
    const win = windowOf(event);
    if (!win || win.isDestroyed()) return fail({ message: '窗口不可用', code: 'ENOWINDOW' });

    if (win.isMaximized()) {
      win.unmaximize();
      log.info('窗口还原');
    } else {
      win.maximize();
      log.info('窗口最大化');
    }
    return ok({ maximized: win.isMaximized() });
  });

  ipcMain.handle('window:close', (event) => {
    const win = windowOf(event);
    if (!win || win.isDestroyed()) return fail({ message: '窗口不可用', code: 'ENOWINDOW' });

    log.info(`关闭窗口: ${win.getTitle()}`);
    win.close();
    return ok({ closed: true });
  });

  ipcMain.handle('window:state', (event) => {
    const win = windowOf(event);
    if (!win || win.isDestroyed()) return fail({ message: '窗口不可用', code: 'ENOWINDOW' });
    return ok({
      maximized: win.isMaximized(),
      fullScreen: win.isFullScreen(),
      alwaysOnTop: win.isAlwaysOnTop(),
    });
  });

  /**
   * 置顶开关：normal 级别浮在普通窗口之上，全屏应用仍可盖住它。
   * 只有带图钉按钮的窗口（调试控制台）会调用，状态由渲染层自己画。
   */
  ipcMain.handle('window:toggle-always-on-top', (event) => {
    const win = windowOf(event);
    if (!win || win.isDestroyed()) return fail({ message: '窗口不可用', code: 'ENOWINDOW' });

    const next = !win.isAlwaysOnTop();
    win.setAlwaysOnTop(next, 'normal');
    log.info(`窗口置顶${next ? '开启' : '关闭'}: ${win.getTitle()}`);
    emitAlwaysOnTopChange(win, next);
    return ok({ onTop: next });
  });
}

module.exports = { attachWindowChrome, registerWindowChromeIpc, onAlwaysOnTopChange };
