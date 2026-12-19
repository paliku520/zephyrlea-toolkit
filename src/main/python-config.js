'use strict';

/**
 * 后端解释器 / 可执行程序解析。
 *
 * 开发态（electron . / 纯 Node）：走 Python 解释器，优先级：
 *   1. 环境变量 ZEPHYR_PYTHON（绝对路径，便于临时切换版本）
 *   2. 项目内 .venv（推荐：用 Python 3.14 创建）
 *   3. 系统 python / python3
 *
 * 打包态：统一用安装目录下的 backend.exe（由 electron-builder 的 extraFiles 放入），
 *   可用环境变量 ZEPHYR_BACKEND 指定其它路径；按入口 id 拉起对应后端进程。
 *
 * 返回结构 { command, args, source, mode }，mode 为 'python' | 'backend'。
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { PROJECT_ROOT, BACKEND_EXE, isPackaged } = require('./registry');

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

/** 返回 { command, args, source, mode }。 */
function resolvePython() {
  if (cached) return cached;

  if (isPackaged) {
    const fromEnv = process.env.ZEPHYR_BACKEND ? path.resolve(process.env.ZEPHYR_BACKEND) : null;
    cached = {
      command: fromEnv || BACKEND_EXE,
      args: [],
      source: fromEnv ? 'ZEPHYR_BACKEND' : 'backend.exe',
      mode: 'backend',
    };
    return cached;
  }

  const list = candidates();
  for (const item of list) {
    if (item.source === 'ZEPHYR_PYTHON') {
      cached = { ...item, mode: 'python' };
      return cached;
    }
    if (item.source === 'venv' && fs.existsSync(item.command)) {
      cached = { ...item, mode: 'python' };
      return cached;
    }
  }
  cached = { ...list[list.length - 1], mode: 'python' };
  return cached;
}

/** 探测后端版本 / 可用性，失败时返回 ok:false 而不是抛异常。 */
function probeVersion(interpreter = resolvePython()) {
  if (interpreter.mode === 'backend') {
    return new Promise((resolve) => {
      execFile(
        interpreter.command,
        [...interpreter.args, '--version'],
        { timeout: 20000, windowsHide: true },
        (error, stdout, stderr) => {
          if (error) {
            resolve({
              ok: false,
              version: null,
              mode: 'backend',
              error:
                error.code === 'ENOENT'
                  ? `找不到后端程序：${interpreter.command}`
                  : error.message,
            });
            return;
          }
          const raw = `${stdout || ''}${stderr || ''}`.trim();
          const match = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(raw);
          resolve({ ok: true, version: match ? match[1] : raw, mode: 'backend', raw });
        },
      );
    });
  }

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
            mode: 'python',
            error: error.code === 'ENOENT'
              ? `找不到 Python 解释器：${interpreter.command}`
              : error.message,
          });
          return;
        }
        resolve({ ok: true, version: String(stdout || stderr).trim(), mode: 'python' });
      },
    );
  });
}

module.exports = { resolvePython, probeVersion };
