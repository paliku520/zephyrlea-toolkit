'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, shell } = require('electron');

const { PROJECT_ROOT, validateRegistry } = require('./registry');
const { resolvePython } = require('./python-config');
const { ToolManager } = require('./tool-manager');
const { registerIpc } = require('./ipc');
const { createLogger, getLogFile, closeLog } = require('./logger');

const log = createLogger('main');

const isDev = process.argv.includes('--dev');
const isSelfTest = process.argv.includes('--self-test');

// 开发便利：--screenshot=<path> 启动后截一张窗口图并退出（做 UI 回归用）；
// 配合 --tool=<id> 可以先切到指定工具再截图
const shotArg = process.argv.find((arg) => arg.startsWith('--screenshot='));
const screenshotPath = shotArg ? shotArg.slice('--screenshot='.length) : null;
const toolArg = process.argv.find((arg) => arg.startsWith('--tool='));
const screenshotTool = toolArg ? toolArg.slice('--tool='.length) : null;

/** @type {BrowserWindow | null} */
let mainWindow = null;

const interpreter = resolvePython();
const manager = new ToolManager({ interpreter });

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 920,
    minHeight: 620,
    backgroundColor: '#0f1115',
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

  // 外链走系统浏览器，不在应用内导航
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  return mainWindow;
}

function bootstrap() {
  log.info(`启动 Electron ${process.versions.electron} · Node ${process.versions.node} · ${process.platform}/${process.arch}`);
  log.info(`Python 解释器: ${interpreter.command}（来源=${interpreter.source}）`);
  log.info(`本次日志文件: ${getLogFile()}`);

  const problems = validateRegistry();
  if (problems.length) {
    log.warn(`注册表自检发现 ${problems.length} 个问题`);
    for (const line of problems) log.warn('  - ' + line);
  }

  registerIpc({ manager, getWindow: () => mainWindow, devMode: isDev });

  const win = createWindow();

  console.log(
    `[main] Electron ${process.versions.electron} · Node ${process.versions.node} · Python(${interpreter.source}) ${interpreter.command}`,
  );
  console.log(`[main] 日志: ${getLogFile()}`);

  if (isSelfTest) {
    win.webContents.once('did-finish-load', async () => {
      try {
        const result = await manager.invoke('hello-world', 'hello.greet', { name: 'self-test' });
        log.info(`自检通过: ${result && result.message}`);
        console.log('[self-test] python ok:', result && result.message);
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
        if (screenshotTool) {
          await win.webContents.executeJavaScript(
            `(() => { const el = document.querySelector('.nav-item[data-tool-id="${screenshotTool}"]'); if (el) el.click(); return Boolean(el); })()`,
          );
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
