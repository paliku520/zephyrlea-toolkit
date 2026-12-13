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

// 后端进程空闲释放的档位（分钟）：0 = 每次调用结束立即释放
const IDLE_RELEASE_CHOICES = [0, 1, 5, 15, 30];
const DEFAULT_IDLE_RELEASE_MINUTES = 5;

const FALLBACK = {
  appearance: { theme: 'dark', scale: 1.0 },
  startup: {
    rememberWindow: true,
    singleInstance: true,
    restoreLastPage: false,
    lastPage: 'home',
    window: { width: 1180, height: 780, x: null, y: null },
  },
  runtime: { idleReleaseMinutes: DEFAULT_IDLE_RELEASE_MINUTES },
};

/** 把设置里的档位换算成毫秒；非法值回退默认。 */
function idleReleaseMs(data) {
  const minutes = data?.runtime?.idleReleaseMinutes;
  return (IDLE_RELEASE_CHOICES.includes(minutes) ? minutes : DEFAULT_IDLE_RELEASE_MINUTES) * 60_000;
}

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
  const runtime = (raw.runtime && typeof raw.runtime === 'object' ? raw.runtime : {}) || {};
  const scale = Number(appearance.scale);
  const idleMinutes = Number(runtime.idleReleaseMinutes);

  return {
    singleInstance: startup.singleInstance !== false,
    restoreLastPage: Boolean(startup.restoreLastPage),
    lastPage: typeof startup.lastPage === 'string' && startup.lastPage ? startup.lastPage : 'home',
    rememberWindow: startup.rememberWindow !== false,
    theme: ['dark', 'light', 'system'].includes(appearance.theme) ? appearance.theme : FALLBACK.appearance.theme,
    scale: Number.isFinite(scale) ? Math.min(1.5, Math.max(0.8, scale)) : FALLBACK.appearance.scale,
    idleReleaseMinutes: IDLE_RELEASE_CHOICES.includes(idleMinutes) ? idleMinutes : DEFAULT_IDLE_RELEASE_MINUTES,
    window: {
      width: Number.isFinite(window.width) ? window.width : FALLBACK.startup.window.width,
      height: Number.isFinite(window.height) ? window.height : FALLBACK.startup.window.height,
      x: Number.isFinite(window.x) ? window.x : undefined,
      y: Number.isFinite(window.y) ? window.y : undefined,
    },
  };
}

function createSettings({ manager, getWindow, log, broadcast }) {
  // 会话内暂存：切页面 / 拖窗口只写内存，退出时若有变化才合并落盘一次。
  const pending = { window: null, lastPage: null };
  let cachedData = null;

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

  /** 把空闲释放档位应用到进程管理器（改完立即生效，不用重启）。 */
  function applyRuntime(data) {
    if (typeof manager.setIdleTimeoutMs === 'function') {
      manager.setIdleTimeoutMs(idleReleaseMs(data));
    }
  }

  async function get() {
    const result = await invoke('settings.get');
    cachedData = result.data;
    return result;
  }

  async function set(patch) {
    const result = await invoke('settings.set', { patch });
    cachedData = result.data;
    applyAppearance(result.data);
    applyRuntime(result.data);
    broadcast('settings-changed', result.data);
    log.info(`设置已更新并写入 setting.json（${Object.keys(patch || {}).join(',') || '-'}）`);
    return result;
  }

  async function reset() {
    const result = await invoke('settings.reset');
    cachedData = result.data;
    applyAppearance(result.data);
    applyRuntime(result.data);
    broadcast('settings-changed', result.data);
    log.info('设置已恢复默认并写入 setting.json');
    return result;
  }

  /** 切页面只记在内存里，不写盘。 */
  function rememberPage(pageId) {
    if (!pageId) return;
    pending.lastPage = pageId;
  }

  // 兼容旧调用点：窗口尺寸改为退出时统一读取，不再监听 resize/move
  function scheduleWindowSave() {
    /* no-op：退出时由 flushPending 读取当前窗口尺寸 */
  }

  function sameWindow(a, b) {
    if (!a || !b) return false;
    return a.width === b.width && a.height === b.height && a.x === b.x && a.y === b.y;
  }

  /** 退出前调用：仅在值确实变化且对应设置项开启时写一次。 */
  async function flushPending() {
    const win = getWindow();
    const bounds = win && !win.isDestroyed() ? win.getNormalBounds() : null;
    if (bounds) pending.window = bounds;

    let data = cachedData;
    if (!data) {
      try {
        data = (await get()).data;
      } catch (error) {
        log.warn(`退出前读取设置失败，跳过补写: ${error.message}`);
        return;
      }
    }

    const startup = data.startup || {};
    const patch = { startup: {} };

    if (startup.rememberWindow !== false && pending.window && !sameWindow(pending.window, startup.window)) {
      patch.startup.window = pending.window;
    }
    if (startup.restoreLastPage && pending.lastPage && pending.lastPage !== startup.lastPage) {
      patch.startup.lastPage = pending.lastPage;
    }

    if (!Object.keys(patch.startup).length) return;

    try {
      await set(patch);
      log.info(`退出前补写会话状态: ${Object.keys(patch.startup).join(',')}`);
    } catch (error) {
      log.warn(`退出前补写失败: ${error.message}`);
    }
  }

  function hasPending() {
    if (!cachedData) return Boolean(pending.window || pending.lastPage);
    const startup = cachedData.startup || {};
    if (startup.rememberWindow !== false && pending.window && !sameWindow(pending.window, startup.window)) return true;
    if (startup.restoreLastPage && pending.lastPage && pending.lastPage !== startup.lastPage) return true;
    return false;
  }

  return { get, set, reset, applyAppearance, applyRuntime, scheduleWindowSave, rememberPage, flushPending, hasPending };
}

module.exports = { DATA_DIR, SETTINGS_FILE, IDLE_RELEASE_CHOICES, bootOptions, readBootSettings, createSettings };
