'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, shell, nativeTheme } = require('electron');

const { PROJECT_ROOT, validateRegistry } = require('./registry');
const { resolvePython } = require('./python-config');
const { ToolManager } = require('./tool-manager');
const { registerIpc, markQuitting } = require('./ipc');
const { attachWindowChrome, registerWindowChromeIpc } = require('./window-chrome');
const { lockWindowZoom } = require('./zoom-lock');
const { createLogger, getLogFile, closeLog } = require('./logger');
const { bootOptions, createSettings } = require('./settings');
const { APP_VERSION, VERSION_ERROR } = require('./version');
const debugWindow = require('./debug-window');

const log = createLogger('main');

const isDev = process.argv.includes('--dev');
const isSelfTest = process.argv.includes('--self-test');

// 开发便利：--screenshot=<path> 启动后截一张窗口图并退出（做 UI 回归用）；
// 配合 --page=<id> 可以先切到指定页面/工具再截图
const shotArg = process.argv.find((arg) => arg.startsWith('--screenshot='));
const screenshotPath = shotArg ? shotArg.slice('--screenshot='.length) : null;
const pageArg = process.argv.find((arg) => arg.startsWith('--page=')) || process.argv.find((arg) => arg.startsWith('--tool='));
const screenshotPage = pageArg ? pageArg.slice(pageArg.indexOf('=') + 1) : null;
const debugShotArg = process.argv.find((arg) => arg.startsWith('--screenshot-debug='));
const debugShotPath = debugShotArg ? debugShotArg.slice('--screenshot-debug='.length) : null;
const clickArg = process.argv.find((arg) => arg.startsWith('--click='));
const screenshotClick = clickArg ? clickArg.slice('--click='.length) : null;

const BACKGROUND = { dark: '#0f1115', light: '#f4f5f7' };

/** @type {BrowserWindow | null} */
let mainWindow = null;

const boot = bootOptions();
const interpreter = resolvePython();
const manager = new ToolManager({ interpreter, idleTimeoutMs: boot.idleReleaseMinutes * 60_000 });

let settings = null;

// 调试模式：仅本次运行有效，不写配置文件；每次启动都从关闭开始（--dev 除外）
let debugAllowed = isDev;
let themeName = resolvedTheme(boot.theme);

/** 把设置变化推给渲染层（主题由外壳统一下发到 iframe；页面缩放固定 100%）。 */
function broadcast(type, payload) {
  if (type === 'appearance' && payload && payload.theme) {
    themeName = resolvedTheme(payload.theme);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('toolkit:settings-changed', { type, payload });
  }
}

settings = createSettings({ manager, getWindow: () => mainWindow, log, broadcast });

/** 调试模式只在本次运行有效：切到开启/关闭后立刻广播给外壳，关闭时顺手关掉控制台 */
function setDebugEnabled(enabled) {
  const next = Boolean(enabled);
  if (debugAllowed === next) return next;

  debugAllowed = next;
  log.info(`调试模式${next ? '已开启' : '已关闭'}（仅本次运行有效）`);

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('toolkit:settings-changed', { type: 'debug-mode', payload: { enabled: next } });
  }
  if (!next) debugWindow.closeDebugWindow();
  return next;
}

/** Ctrl+Shift+D 开关调试控制台（仅在调试模式开启时可用） */
function attachDebugShortcut(win) {
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const withCtrl = process.platform === 'darwin' ? input.meta : input.control;
    if (!withCtrl || !input.shift) return;
    if (String(input.key).toLowerCase() !== 'd') return;

    event.preventDefault();
    if (!debugAllowed) {
      log.warn('调试模式未开启，忽略 Ctrl+Shift+D（可在「设置 → 调试」中开启）');
      return;
    }
    debugWindow.toggleDebugWindow({ currentTheme: themeName });
  });
}

function resolvedTheme(theme) {
  if (theme === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return theme === 'light' ? 'light' : 'dark';
}

function createWindow() {
  const geom = boot.window;
  const initialTheme = resolvedTheme(boot.theme);
  mainWindow = new BrowserWindow({
    width: geom.width,
    height: geom.height,
    ...(geom.x === undefined || geom.y === undefined ? {} : { x: geom.x, y: geom.y }),
    minWidth: 920,
    minHeight: 620,
    backgroundColor: BACKGROUND[initialTheme],
    icon: path.join(PROJECT_ROOT, 'assets', 'iron-origin.ico'),
    show: false,
    // 自绘标题栏：去掉系统边框，三枚按钮由渲染层绘制。
    // Windows 上 thickFrame 默认开启，所以边缘拖拽缩放、贴边吸附仍然可用。
    frame: false,
    autoHideMenuBar: true,
    title: `ZephyrLea Toolkit v${APP_VERSION}`,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      // 启动加载页首屏需要正确主题（此时还不能走设置接口，由主进程按设置算好传入）
      additionalArguments: [`--zephyr-theme=${initialTheme}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  attachWindowChrome(mainWindow);
  lockWindowZoom(mainWindow);

  mainWindow.loadFile(path.join(PROJECT_ROOT, 'src', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (isSelfTest) return;
    if (screenshotPath) mainWindow.showInactive();
    else mainWindow.show();
  });

  attachDebugShortcut(mainWindow);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });

  mainWindow.on('closed', () => {
    // 控制台不再是主窗口的子窗口（那样会被 Windows 当「拥有者窗口」恒定置顶），
    // 所以主窗口关闭时手动收掉，避免只剩一个控制台窗口吊着应用。
    debugWindow.closeDebugWindow();
    mainWindow = null;
  });

  return mainWindow;
}

/** 进入退出流程：先停掉窗口推送，再杀子进程，避免已销毁窗口的发送噪声 */
function beginShutdown() {
  markQuitting();
  debugWindow.markShuttingDown();
}

function bootstrap() {
  log.info(`启动 ZephyrLea Toolkit v${APP_VERSION} · Electron ${process.versions.electron} · Node ${process.versions.node} · ${process.platform}/${process.arch}`);
  if (VERSION_ERROR) log.warn(VERSION_ERROR);
  log.info(`Python 解释器: ${interpreter.command}（来源=${interpreter.source}）`);
  log.info(`本次日志文件: ${getLogFile()}`);
  log.info(
    `启动配置: 主题=${boot.theme} 单实例=${boot.singleInstance} ` +
      `记住窗口=${boot.rememberWindow} 恢复上次页面=${boot.restoreLastPage} 调试=${debugAllowed}`,
  );

  const problems = validateRegistry();
  if (problems.length) {
    log.warn(`注册表自检发现 ${problems.length} 个问题`);
    for (const line of problems) log.warn('  - ' + line);
  }

  registerWindowChromeIpc();

  registerIpc({
    manager,
    settings,
    getWindow: () => mainWindow,
    devMode: isDev,
    isDebugEnabled: () => debugAllowed,
    setDebugEnabled,
    getTheme: () => themeName,
  });

  const win = createWindow();

  // 启动门控：窗口创建的同一时间预热常驻系统服务，渲染层加载页等同一个握手
  // （失败由加载页展示原因并允许重试，这里只记日志，避免未处理的 Promise 拒绝）
  manager.ensureReady('system').catch((error) => {
    log.warn(`系统服务预热失败: ${error.message || error}`);
  });

  // 调试模式开启时，启动后自动弹出一次控制台（关闭后本次会话不再自动弹）
  if (debugAllowed && !isSelfTest && !screenshotPath) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        if (!debugWindow.isDebugOpen()) {
          debugWindow.openDebugWindow({ currentTheme: themeName });
          log.info('调试模式已开启，自动打开控制台');
        }
      }, 900);
    });
  }

  console.log(
    `[main] Electron ${process.versions.electron} · Node ${process.versions.node} · Python(${interpreter.source}) ${interpreter.command}`,
  );
  console.log(`[main] 日志: ${getLogFile()}`);

  if (isSelfTest) {
    win.webContents.once('did-finish-load', async () => {
      try {
        const config = await settings.get();
        const caps = await manager.invoke('bpm-analyzer', 'bpm.capabilities', {});
        const deps = caps && caps.ready ? 'ready' : 'missing';
        log.info(`自检通过: 系统服务设置读写正常，bpm-analyzer 响应正常（deps=${deps}）`);
        log.info(`设置服务就绪: ${config.path}（exists=${config.exists}）`);
        console.log('[self-test] settings:', config.path, 'exists=' + config.exists);
        console.log('[self-test] bpm.capabilities:', JSON.stringify(caps));
        console.log('[self-test] PASS');
        beginShutdown();
        manager.killAllSync();
        closeLog();
        app.exit(0);
      } catch (error) {
        log.error(`自检失败: ${error && error.message ? error.message : error}`);
        console.error('[self-test] FAIL:', error && error.message ? error.message : error);
        beginShutdown();
        manager.killAllSync();
        closeLog();
        app.exit(1);
      }
    });
  }

  if (screenshotPath) {
    win.webContents.once('did-finish-load', async () => {
      try {
        if (screenshotPage) {
          // 等外壳跑完启动流程（data-booted）且菜单渲染出来，再切换页面
          const clicked = await win.webContents.executeJavaScript(
            `new Promise((resolve) => {
              const attempt = (left) => {
                const ready = document.documentElement.dataset.booted === '1';
                const el = ready && document.querySelector('[data-nav-id="${screenshotPage}"]');
                if (el) { el.click(); resolve(true); return; }
                if (left <= 0) { resolve(false); return; }
                setTimeout(() => attempt(left - 1), 100);
              };
              attempt(60);
            })`,
          );
          log.info(`截图切换到 ${screenshotPage}: ${clicked ? '成功' : '未找到该页面'}`);
          await new Promise((resolve) => setTimeout(resolve, 400));
          const snapshot = await win.webContents.executeJavaScript(
            `(() => ({
              booted: document.documentElement.dataset.booted || null,
              debug: document.documentElement.dataset.debug || null,
              active: (document.querySelector('.nav-item.active') || {}).dataset?.navId || null,
              frame: document.getElementById('tool-frame').src.split('/').slice(-2).join('/'),
            }))()`,
          );
          log.info(`截图前状态: booted=${snapshot.booted} debug=${snapshot.debug} active=${snapshot.active} frame=${snapshot.frame}`);
        }

        if (screenshotClick) {
          // 开发便利：截图前依次点击若干元素（逗号分隔，可穿透 iframe）
          // 必须等目标 frame 的 readyState=complete，否则页面脚本尚未绑定事件，点击无效
          // mainFrame 里通常没有页面元素（元素在 iframe 里），只给它 1 秒；
          // 目标 frame 可能有异步渲染，给足 6 秒。
          const selectorScript = (selector, tries) => `new Promise((resolve) => {
            let left = ${tries};
            const attempt = () => {
              const el = document.readyState === 'complete' ? document.querySelector(${selector}) : null;
              if (el) { el.click(); resolve(true); return; }
              if (--left <= 0) { resolve(false); return; }
              setTimeout(attempt, 100);
            };
            attempt();
          })`;

          const tryClick = async (selector) => {
            const json = JSON.stringify(selector);
            const mainHit = await win.webContents.executeJavaScript(selectorScript(json, 10)).catch(() => false);
            if (mainHit) return true;

            const subFrames = win.webContents.mainFrame.framesInSubtree.filter(
              (frame) => frame !== win.webContents.mainFrame,
            );
            for (const frame of subFrames) {
              const ok = await frame.executeJavaScript(selectorScript(json, 60)).catch(() => false);
              if (ok) return true;
            }
            return false;
          };

          for (const selector of screenshotClick.split(',').map((item) => item.trim()).filter(Boolean)) {
            const hit = await tryClick(selector);
            log.info(`截图点击 ${selector}: ${hit ? '成功' : '未找到元素'}`);
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
          await new Promise((resolve) => setTimeout(resolve, 400));
        }

        // 等 iframe 载入并完成首次 RPC，再抓图
        await new Promise((resolve) => setTimeout(resolve, 2800));
        const image = await win.webContents.capturePage();
        const target = path.resolve(screenshotPath);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, image.toPNG());
        log.info(`截图已保存: ${target}`);
        console.log('[screenshot] saved:', target);

        if (debugShotPath) {
          const dbg = debugWindow.openDebugWindow({ currentTheme: themeName });
          await new Promise((resolve) => setTimeout(resolve, 2200));
          const debugImage = await dbg.webContents.capturePage();
          const debugTarget = path.resolve(debugShotPath);
          fs.mkdirSync(path.dirname(debugTarget), { recursive: true });
          fs.writeFileSync(debugTarget, debugImage.toPNG());
          log.info(`调试控制台截图已保存: ${debugTarget}`);
          console.log('[screenshot] debug saved:', debugTarget);
        }
        beginShutdown();
        manager.killAllSync();
        closeLog();
        app.exit(0);
      } catch (error) {
        log.error(`截图失败: ${error}`);
        console.error('[screenshot] FAIL:', error);
        beginShutdown();
        manager.killAllSync();
        closeLog();
        app.exit(1);
      }
    });
  }
}

// 单实例：第二次启动直接把已有窗口拉到前台
if (boot.singleInstance && !isSelfTest && !screenshotPath) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    log.warn('已有实例在运行，本次启动退出');
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (!mainWindow) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    });
  }
}

app.whenReady().then(bootstrap);

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

app.on('window-all-closed', () => {
  app.quit();
});

// 退出前补写会话状态（窗口尺寸 / 上次页面）：仅在确实变化时写一次，
// 平时切页面、拖窗口都不碰 setting.json。
let flushStarted = false;
app.on('before-quit', (event) => {
  if (flushStarted || !settings || !settings.hasPending()) return;
  event.preventDefault();
  flushStarted = true;
  settings
    .flushPending()
    .catch((error) => log.warn(`退出前补写异常: ${error.message}`))
    .finally(() => app.quit());
});

// 退出前同步强杀 Python 子进程，避免 Windows 上残留孤儿进程
app.on('will-quit', () => {
  beginShutdown();
  log.info('应用退出');
  manager.killAllSync();
  closeLog();
});
