'use strict';

/**
 * 主进程侧设置门面。
 *
 * 分工：
 *   - **读**：启动期（单实例、窗口尺寸、主题、缩放）必须同步拿到，直接读盘；
 *   - **写**：全部交给系统服务进程（python/system/settings_service.py）持久化，
 *     主进程只负责「写完之后的副作用」——应用缩放、广播主题、保存窗口尺寸；
 *   - 窗口尺寸/位置与上次页面用防抖写入，避免拖拽时疯狂写文件。
 */

const fs = require('node:fs');
const path = require('node:path');

const { PROJECT_ROOT } = require('./registry');

const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'setting.json');

const FALLBACK = {
  appearance: { theme: 'dark', scale: 1.0 },
  startup: {
    rememberWindow: true,
    singleInstance: true,
    restoreLastPage: false,
    lastPage: 'home',
    window: { width: 1180, height: 780, x: null, y: null },
  },
  debug: { enabled: false },
};

/** 启动期同步读取（文件缺失/损坏时返回空对象，由调用方回退默认值）。 */
function readBootSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** 启动期取值：只关心几个决定窗口形态的字段。 */
function bootOptions() {
  const raw = readBootSettings();
  const startup = (raw.startup && typeof raw.startup === 'object' ? raw.startup : {}) || {};
  const appearance = (raw.appearance && typeof raw.appearance === 'object' ? raw.appearance : {}) || {};
  const window = (startup.window && typeof startup.window === 'object' ? startup.window : {}) || {};
  const scale = Number(appearance.scale);

  return {
    singleInstance: startup.singleInstance !== false,
    restoreLastPage: Boolean(startup.restoreLastPage),
    lastPage: typeof startup.lastPage === 'string' && startup.lastPage ? startup.lastPage : 'home',
    rememberWindow: startup.rememberWindow !== false,
    debug: Boolean((raw.debug && typeof raw.debug === 'object' ? raw.debug.enabled : false) === true),
    theme: ['dark', 'light', 'system'].includes(appearance.theme) ? appearance.theme : FALLBACK.appearance.theme,
    scale: Number.isFinite(scale) ? Math.min(1.5, Math.max(0.8, scale)) : FALLBACK.appearance.scale,
    window: {
      width: Number.isFinite(window.width) ? window.width : FALLBACK.startup.window.width,
      height: Number.isFinite(window.height) ? window.height : FALLBACK.startup.window.height,
      x: Number.isFinite(window.x) ? window.x : undefined,
      y: Number.isFinite(window.y) ? window.y : undefined,
    },
  };
}

function createSettings({ manager, getWindow, log, broadcast }) {
  let windowTimer = null;
  let pageTimer = null;

  async function invoke(method, params) {
    return manager.invoke('system', method, params || {});
  }

  /** 把设置里的外观项应用到窗口（缩放走 webContents，主题交给渲染层）。 */
  function applyAppearance(data) {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;

    const scale = Number(data?.appearance?.scale);
    if (Number.isFinite(scale)) {
      win.webContents.setZoomFactor(Math.min(1.5, Math.max(0.8, scale)));
    }
    broadcast('appearance', { theme: data?.appearance?.theme || 'dark', scale: Number.isFinite(scale) ? scale : 1 });
  }

  async function get() {
    const result = await invoke('settings.get');
    return result;
  }

  async function set(patch) {
    const result = await invoke('settings.set', { patch });
    applyAppearance(result.data);
    broadcast('settings-changed', result.data);
    return result;
  }

  async function reset() {
    const result = await invoke('settings.reset');
    applyAppearance(result.data);
    broadcast('settings-changed', result.data);
    return result;
  }

  /** 防抖保存窗口尺寸/位置（仅在 startup.rememberWindow 为真时）。 */
  function scheduleWindowSave() {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;

    clearTimeout(windowTimer);
    windowTimer = setTimeout(() => {
      const bounds = win.getNormalBounds();
      set({ startup: { window: bounds } })
        .then(() => log.debug(`窗口尺寸已保存 ${bounds.width}x${bounds.height}@${bounds.x},${bounds.y}`))
        .catch((error) => log.warn(`窗口尺寸保存失败: ${error.message}`));
    }, 700);
  }

  /** 记住最后停留的页面（用于「启动时恢复上次页面」）。 */
  function rememberPage(pageId) {
    if (!pageId) return;
    clearTimeout(pageTimer);
    pageTimer = setTimeout(() => {
      set({ startup: { lastPage: pageId } }).catch(() => {
        /* 静默：页面切换失败不值得打扰用户 */
      });
    }, 400);
  }

  return { get, set, reset, applyAppearance, scheduleWindowSave, rememberPage };
}

module.exports = { DATA_DIR, SETTINGS_FILE, bootOptions, readBootSettings, createSettings };
