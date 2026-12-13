'use strict';

/**
 * 主进程日志（与 Python 侧 python/logger.py 共用同一份日志文件）。
 *
 * 分工：
 *   - 文件名（含启动时间戳）由主进程唯一决定，并通过 ZEPHYR_LOG_FILE
 *     传给每个 Python 子进程，因此"一次启动 = 一个日志文件"；
 *   - 每行都带来源：main / bridge:<tool-id> / ipc；
 *   - 写入用追加模式单次 write，不会覆盖或截断历史内容。
 */

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PROJECT_ROOT } = require('./registry');

const LOG_DIR_ENV = 'ZEPHYR_LOG_DIR';
const LOG_FILE_ENV = 'ZEPHYR_LOG_FILE';
const LOG_LEVEL_ENV = 'ZEPHYR_LOG_LEVEL';

const LOG_DIR = process.env[LOG_DIR_ENV]
  ? path.resolve(process.env[LOG_DIR_ENV])
  : path.join(PROJECT_ROOT, 'logs');

const LEVEL_ORDER = { debug: 10, info: 20, warn: 30, error: 40 };
const LEVEL_LABEL = { debug: 'DEBUG', info: 'INFO', warn: 'WARN', error: 'ERROR' };

const threshold = LEVEL_ORDER[String(process.env[LOG_LEVEL_ENV] || 'info').toLowerCase()] || 20;

let currentFile = process.env[LOG_FILE_ENV] ? path.resolve(process.env[LOG_FILE_ENV]) : null;
let stream = null; // 常驻追加流，减少反复 open/close

// 调试控制台订阅用：主进程每写一行都会广播一份结构化数据
const emitter = new EventEmitter();
emitter.setMaxListeners(50);

function onLine(callback) {
  if (typeof callback !== 'function') return () => {};
  emitter.on('line', callback);
  return () => emitter.off('line', callback);
}

const pad = (value, width = 2) => String(value).padStart(width, '0');

function timeLabel(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function ensureLogDir() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  return LOG_DIR;
}

/** 生成 logs/app-YYYYMMDD-HHMMSS.log；多实例并发时自动加序号。 */
function createLogFile() {
  ensureLogDir();
  const now = new Date();
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(
    now.getMinutes(),
  )}${pad(now.getSeconds())}`;

  let candidate = path.join(LOG_DIR, `app-${stamp}.log`);
  let index = 1;
  while (true) {
    try {
      fs.writeFileSync(candidate, '', { flag: 'wx' }); // 独占创建，绝不覆盖已有文件
      return candidate;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      candidate = path.join(LOG_DIR, `app-${stamp}-${index++}.log`);
    }
  }
}

/** 本次启动的日志文件路径（首次调用时创建）。 */
function getLogFile() {
  if (!currentFile) currentFile = createLogFile();
  return currentFile;
}

function getStream() {
  if (!stream) stream = fs.createWriteStream(getLogFile(), { flags: 'a', encoding: 'utf8' });
  return stream;
}

function writeLine(level, source, message) {
  if ((LEVEL_ORDER[level] || 20) < threshold) return;

  const now = new Date();
  const sourceLabel = String(source || 'main');
  const head = `[${timeLabel(now)}][${sourceLabel}][${LEVEL_LABEL[level]}] `;

  const lines = String(message).split(/\r?\n/);
  const block = [head + lines[0]].concat(lines.slice(1).map((line) => '    ' + line)).join('\n');

  try {
    getStream().write(block + '\n');
  } catch {
    /* 日志失败不应影响主流程 */
  }

  // 控制台同步输出（stderr，不干扰可能被解析的 stdout）
  process.stderr.write(block + '\n');

  // 推给调试控制台（若已打开）
  emitter.emit('line', {
    time: timeLabel(now),
    level,
    source: sourceLabel,
    message: String(message),
    toolId: sourceLabel.startsWith('bridge:') ? sourceLabel.slice(7) : null,
  });
}

function createLogger(source) {
  return {
    source,
    debug: (message) => writeLine('debug', source, message),
    info: (message) => writeLine('info', source, message),
    warn: (message) => writeLine('warn', source, message),
    error: (message) => writeLine('error', source, message),
  };
}

/** 关闭写入流（应用退出前调用，确保缓冲区落盘）。 */
function closeLog() {
  if (!stream) return;
  try {
    stream.end();
  } catch {
    /* ignore */
  }
  stream = null;
}

module.exports = {
  createLogger,
  getLogFile,
  getLogDir: () => LOG_DIR,
  closeLog,
  onLine,
  LOG_FILE_ENV,
};
