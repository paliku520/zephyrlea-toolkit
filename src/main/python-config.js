'use strict';

/**
 * Python 解释器解析。
 *
 * 优先级：
 *   1. 环境变量 ZEPHYR_PYTHON（绝对路径，便于临时切换版本）
 *   2. 项目内 .venv（推荐：用 Python 3.14 创建）
 *   3. 系统 python / python3
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { PROJECT_ROOT } = require('./registry');

function candidates() {
  const list = [];

  if (process.env.ZEPHYR_PYTHON) {
    list.push({ command: process.env.ZEPHYR_PYTHON, args: [], source: 'ZEPHYR_PYTHON' });
  }

  if (process.platform === 'win32') {
    list.push({
      command: path.join(PROJECT_ROOT, '.venv', 'Scripts', 'python.exe'),
      args: [],
      source: 'venv',
    });
  } else {
    list.push({ command: path.join(PROJECT_ROOT, '.venv', 'bin', 'python3'), args: [], source: 'venv' });
    list.push({ command: path.join(PROJECT_ROOT, '.venv', 'bin', 'python'), args: [], source: 'venv' });
  }

  list.push({
    command: process.platform === 'win32' ? 'python' : 'python3',
    args: [],
    source: 'system',
  });

  return list;
}

let cached = null;

/** 返回 { command, args, source }。 */
function resolvePython() {
  if (cached) return cached;
  const list = candidates();
  for (const item of list) {
    if (item.source !== 'venv') continue;
    if (fs.existsSync(item.command)) {
      cached = item;
      return cached;
    }
  }
  cached = list[list.length - 1];
  return cached;
}

/** 探测解释器版本，失败时返回 ok:false 而不是抛异常。 */
function probeVersion(interpreter = resolvePython()) {
  return new Promise((resolve) => {
    execFile(
      interpreter.command,
      [...interpreter.args, '-c', 'import sys;print(sys.version.split()[0])'],
      { timeout: 8000, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          resolve({
            ok: false,
            version: null,
            error: error.code === 'ENOENT'
              ? `找不到 Python 解释器：${interpreter.command}`
              : error.message,
          });
          return;
        }
        resolve({ ok: true, version: String(stdout || stderr).trim() });
      },
    );
  });
}

module.exports = { resolvePython, probeVersion };
