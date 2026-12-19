'use strict';

/**
 * 调试控制台窗口。
 *
 * 设计：
 *   - 独立窗口，关掉不影响主窗口；
 *   - **不设 parent**：Windows 上 parent 会成为「拥有者窗口」，拥有者窗口恒定浮在主窗口
 *     之上，图钉的置顶开关就永远关不掉——想要「可选置顶」必须让它做普通顶层窗口，
 *     主窗口关闭时由 index.js 显式联动关闭；
 *   - 主进程与 Python 的日志都汇到这里，主窗口不再显示任何调试信息；
 *   - 保留最近若干行历史，窗口打开后先把历史补齐再继续追加；
 *   - 是否允许打开由设置项 debug.enabled 控制（--dev 视为开启）。
 */

const path = require('node:path');
const { BrowserWindow } = require('electron');

const { PROJECT_ROOT } = require('./registry');
const { onLine } = require('./logger');
const { attachWindowChrome, onAlwaysOnTopChange } = require('./window-chrome');
const { lockWindowZoom } = require('./zoom-lock');

const HISTORY_LIMIT = 800;

/** @type {BrowserWindow | null} */
let debugWindow = null;
const history = [];
let theme = 'dark';
let shuttingDown = false;

/**
 * 置顶是会话级状态：不写 setting.json，但关掉控制台再打开要保持（同一进程内记住）。
 * 默认不置顶，由标题栏的图钉按钮切换。
 */
let alwaysOnTop = false;

onAlwaysOnTopChange((win, onTop) => {
  if (win === debugWindow) alwaysOnTop = onTop;
});

/** 退出阶段停止推送，避免"Render frame was disposed"噪声 */
function markShuttingDown() {
  shuttingDown = true;
}

function push(entry) {
  history.push(entry);
  if (history.length > HISTORY_LIMIT) history.shift();

  if (shuttingDown) return;
  if (!debugWindow || debugWindow.isDestroyed()) return;
  const contents = debugWindow.webContents;
  if (!contents || contents.isDestroyed()) return;
  contents.send('debug:log', entry);
}

/** 主进程日志 */
onLine((entry) => push(entry));

/** Python 的 stderr 行已经是 "[时][来源][等级] 消息" 形式，这里解析成结构化数据 */
function pushPythonLine(toolId, line) {
  const match = /^\[(\d{2}:\d{2}:\d{2})\]\[([^\]]+)\]\[([A-Z]+)\]\s?(.*)$/.exec(String(line));
  if (!match) {
    push({ time: '', level: 'info', source: `py:${toolId}`, message: String(line), toolId });
    return;
  }
  push({
    time: match[1],
    source: match[2],
    level: match[3].toLowerCase(),
    message: match[4],
    toolId,
  });
}

function send(channel, payload) {
  if (shuttingDown) return;
  if (!debugWindow || debugWindow.isDestroyed()) return;
  const contents = debugWindow.webContents;
  if (!contents || contents.isDestroyed()) return;
  contents.send(channel, payload);
}

function getHistory(limit = HISTORY_LIMIT) {
  return history.slice(-limit);
}

function clearHistory() {
  history.length = 0;
}

function isDebugOpen() {
  return Boolean(debugWindow && !debugWindow.isDestroyed());
}

function getDebugWindow() {
  return isDebugOpen() ? debugWindow : null;
}

function openDebugWindow({ currentTheme = 'dark' } = {}) {
  theme = currentTheme;
  if (isDebugOpen()) {
    if (debugWindow.isMinimized()) debugWindow.restore();
    debugWindow.focus();
    return debugWindow;
  }

  debugWindow = new BrowserWindow({
    width: 920,
    height: 640,
    minWidth: 660,
    minHeight: 420,
    backgroundColor: theme === 'light' ? '#ffffff' : '#0f1115',
    icon: path.join(PROJECT_ROOT, 'assets', 'iron-origin.ico'),
    title: '调试控制台',
    // 会话内记忆：上次置顶了，重新打开也保持置顶（默认不置顶）
    alwaysOnTop,
    autoHideMenuBar: true,
    show: false,
    // 与主窗口一致：自绘标题栏
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  attachWindowChrome(debugWindow);
  lockWindowZoom(debugWindow);

  debugWindow.loadFile(path.join(PROJECT_ROOT, 'src', 'renderer', 'debug.html'));
  debugWindow.once('ready-to-show', () => debugWindow.show());
  debugWindow.on('closed', () => {
    debugWindow = null;
  });

  return debugWindow;
}

function closeDebugWindow() {
  if (isDebugOpen()) debugWindow.close();
}

function toggleDebugWindow(options) {
  if (isDebugOpen()) {
    closeDebugWindow();
    return false;
  }
  openDebugWindow(options);
  return true;
}

module.exports = {
  openDebugWindow,
  closeDebugWindow,
  toggleDebugWindow,
  isDebugOpen,
  getDebugWindow,
  getHistory,
  clearHistory,
  pushPythonLine,
  send,
  markShuttingDown,
};
