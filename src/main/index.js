'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, shell, nativeTheme } = require('electron');

const { PROJECT_ROOT, validateRegistry } = require('./registry');
const { resolvePython } = require('./python-config');
const { ToolManager } = require('./tool-manager');
const { registerIpc } = require('./ipc');
const { createLogger, getLogFile, closeLog } = require('./logger');
const { bootOptions, createSettings } = require('./settings');

const log = createLogger('main');

const isDev = process.argv.includes('--dev');
const isSelfTest = process.argv.includes('--self-test');

// 开发便利：--screenshot=<path> 启动后截一张窗口图并退出（做 UI 回归用）；
// 配合 --page=<id> 可以先切到指定页面/工具再截图
const shotArg = process.argv.find((arg) => arg.startsWith('--screenshot='));
const screenshotPath = shotArg ? shotArg.slice('--screenshot='.length) : null;
const pageArg = process.argv.find((arg) => arg.startsWith('--page=')) || process.argv.find((arg) => arg.startsWith('--tool='));
const screenshotPage = pageArg ? pageArg.slice(pageArg.indexOf('=') + 1) : null;

const BACKGROUND = { dark: '#0f1115', light: '#f4f5f7' };

/** @type {BrowserWindow | null} */
let mainWindow = null;

const boot = bootOptions();
const interpreter = resolvePython();
const manager = new ToolManager({ interpreter });

let settings = null;

/** 把设置变化推给渲染层（主题/缩放由外壳统一下发到 iframe）。 */
function broadcast(type, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('toolkit:settings-changed', { type, payload });
  }
}

settings = createSettings({ manager, getWindow: () => mainWindow, log, broadcast });

function resolvedTheme(theme) {
  if (theme === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  return theme === 'light' ? 'light' : 'dark';
}

function createWindow() {
  const geom = boot.window;
  mainWindow = new BrowserWindow({
    width: geom.width,
    height: geom.height,
    ...(geom.x === undefined || geom.y === undefined ? {} : { x: geom.x, y: geom.y }),
    minWidth: 920,
    minHeight: 620,
    backgroundColor: BACKGROUND[resolvedTheme(boot.theme)],
    show: false,
    autoHideMenuBar: true,
    title: 'ZephyrLea Toolkit',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.loadFile(path.join(PROJECT_ROOT, 'src', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (isSelfTest) return;
    if (screenshotPath) mainWindow.showInactive();
    else mainWindow.show();
  });

  // 缩放必须等 webContents 就绪后应用，否则会被导航重置
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.setZoomFactor(boot.scale);
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });

  if (boot.rememberWindow) {
    mainWindow.on('resized', () => settings.scheduleWindowSave());
    mainWindow.on('moved', () => settings.scheduleWindowSave());
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  return mainWindow;
}

function bootstrap() {
  log.info(`启动 Electron ${process.versions.electron} · Node ${process.versions.node} · ${process.platform}/${process.arch}`);
  log.info(`Python 解释器: ${interpreter.command}（来源=${interpreter.source}）`);
  log.info(`本次日志文件: ${getLogFile()}`);
  log.info(
    `启动配置: 主题=${boot.theme} 缩放=${boot.scale} 单实例=${boot.singleInstance} ` +
      `记住窗口=${boot.rememberWindow} 恢复上次页面=${boot.restoreLastPage}`,
  );

  const problems = validateRegistry();
  if (problems.length) {
    log.warn(`注册表自检发现 ${problems.length} 个问题`);
    for (const line of problems) log.warn('  - ' + line);
  }

  registerIpc({ manager, settings, getWindow: () => mainWindow, devMode: isDev });

  const win = createWindow();

  console.log(
    `[main] Electron ${process.versions.electron} · Node ${process.versions.node} · Python(${interpreter.source}) ${interpreter.command}`,
  );
  console.log(`[main] 日志: ${getLogFile()}`);

  if (isSelfTest) {
    win.webContents.once('did-finish-load', async () => {
      try {
        const result = await manager.invoke('hello-world', 'hello.greet', { name: 'self-test' });
        const config = await settings.get();
        log.info(`自检通过: ${result && result.message}`);
        log.info(`设置服务就绪: ${config.path}（exists=${config.exists}）`);
        console.log('[self-test] python ok:', result && result.message);
        console.log('[self-test] settings:', config.path, 'exists=' + config.exists);
        console.log('[self-test] PASS');
        manager.killAllSync();
        closeLog();
        app.exit(0);
      } catch (error) {
        log.error(`自检失败: ${error && error.message ? error.message : error}`);
        console.error('[self-test] FAIL:', error && error.message ? error.message : error);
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
              active: (document.querySelector('.nav-item.active') || {}).dataset?.navId || null,
              frame: document.getElementById('tool-frame').src.split('/').slice(-2).join('/'),
            }))()`,
          );
          log.info(`截图前状态: booted=${snapshot.booted} active=${snapshot.active} frame=${snapshot.frame}`);
        }
        // 等 iframe 载入并完成首次 RPC，再抓图
        await new Promise((resolve) => setTimeout(resolve, 2800));
        const image = await win.webContents.capturePage();
        const target = path.resolve(screenshotPath);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, image.toPNG());
        log.info(`截图已保存: ${target}`);
        console.log('[screenshot] saved:', target);
        manager.killAllSync();
        closeLog();
        app.exit(0);
      } catch (error) {
        log.error(`截图失败: ${error}`);
        console.error('[screenshot] FAIL:', error);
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

// 退出前同步强杀 Python 子进程，避免 Windows 上残留孤儿进程
app.on('will-quit', () => {
  log.info('应用退出');
  manager.killAllSync();
  closeLog();
});
