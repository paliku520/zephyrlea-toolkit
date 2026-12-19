'use strict';

/**
 * 单个工具的 Python 子进程客户端。
 *
 * 传输：JSON-RPC 2.0，一行一条 JSON（UTF-8），
 *   stdin  ← 请求 / 通知
 *   stdout → 响应 / 通知
 *   stderr → 日志（转发给 main 打日志，不参与协议）
 *
 * 每个工具一个常驻进程，由 ToolManager 统一托管。
 */

const { spawn, spawnSync } = require('node:child_process');
const readline = require('node:readline');
const { EventEmitter } = require('node:events');
const { getLogFile, createLogger } = require('./logger');
const { APP_ROOT } = require('./registry');

const DEFAULT_TIMEOUT = 20000;

class RpcError extends Error {
  constructor(message, code = null, data = null) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
  }
}

class PythonBridge extends EventEmitter {
  constructor({ toolId, scriptPath, interpreter, cwd, timeout = DEFAULT_TIMEOUT }) {
    super();
    this.toolId = toolId;
    this.scriptPath = scriptPath;
    this.interpreter = interpreter;
    this.cwd = cwd;
    this.timeout = timeout;

    this.child = null;
    this.state = 'idle'; // idle | starting | ready | stopped | failed
    this.seq = 0;
    this.pending = new Map();
    this.stderrTail = [];
    this.info = null;
    this.starting = null;
    this.disposing = false;
    this.log = createLogger(`bridge:${toolId}`);
  }

  /**
   * 对外暴露的 pid。
   *
   * Windows 上 .venv/Scripts/python.exe 只是转发层，真正执行脚本的是它
   * 拉起的子进程；打包态的 PyInstaller onefile backend.exe 同样有引导进程
   * 再拉真实 Python 子进程，所以 spawn 拿到的 pid 与 Python 自报的 pid 不同。
   * 握手完成后优先用 initialize 返回的真实 pid，避免用户看到两个对不上的数字。
   */
  get pid() {
    if (this.info && this.info.pid) return this.info.pid;
    return this.child ? this.child.pid : null;
  }

  /** 启动子进程并完成 initialize 握手。可重复调用（幂等）。 */
  start() {
    if (this.state === 'ready') return Promise.resolve(this.info);
    if (this.starting) return this.starting;

    this.starting = this._spawnAndHandshake()
      .then((info) => {
        this.info = info;
        this._setState('ready');
        this.starting = null;
        this.log.info(
          `握手成功 pid=${info.pid ?? '?'} 版本=${info.python ?? '?'} 方法=${(info.methods || []).join(',')}`,
        );
        return info;
      })
      .catch((error) => {
        this._setState('failed');
        this.starting = null;
        this.log.error(`启动失败: ${error.message}`);
        throw error;
      });

    return this.starting;
  }

  _setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.emit('state', { toolId: this.toolId, state, pid: this.pid });
  }

  _spawnAndHandshake() {
    return new Promise((resolve, reject) => {
      this._setState('starting');

      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };

      this.log.info(`启动后端进程: ${this.interpreter.command} ${this.scriptPath}`);

      const child = spawn(
        this.interpreter.command,
        [...this.interpreter.args, this.scriptPath],
        {
          cwd: this.cwd,
          env: {
            ...process.env,
            // 后端据此定位 data/ 与 logs/（开发态=项目根，打包态=安装目录）
            ZEPHYR_APP_ROOT: APP_ROOT,
            PYTHONUTF8: '1',
            PYTHONIOENCODING: 'utf-8',
            PYTHONUNBUFFERED: '1',
            PYTHONDONTWRITEBYTECODE: '1',
            // 与主进程共用同一份日志文件；工具名用于行首来源标签
            ZEPHYR_LOG_FILE: getLogFile(),
            ZEPHYR_TOOL_ID: this.toolId,
          },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );

      this.child = child;

      child.on('error', (error) => {
        const backendMode = this.interpreter && this.interpreter.mode === 'backend';
        const hint =
          error.code === 'ENOENT'
            ? backendMode
              ? `找不到后端程序：${this.interpreter.command}（应为安装目录下的 backend.exe，可用 ZEPHYR_BACKEND 指定路径）`
              : `找不到 Python 解释器：${this.interpreter.command}（可用 ZEPHYR_PYTHON 指定路径）`
            : error.message;
        this._setState('failed');
        finish(reject, new RpcError(hint, 'ESPAWN'));
      });

      child.on('exit', (code, signal) => {
        const tail = this.stderrTail.slice(-12).join('\n');
        const note = `进程退出 code=${code} signal=${signal}`;
        if (this.disposing) this.log.info(note);
        else this.log.warn(`${note}${tail ? '\n' + tail : ''}`);

        this._failPending(
          new RpcError(
            `工具 ${this.toolId} 的 Python 进程已退出（code=${code}, signal=${signal}）${tail ? '\n' + tail : ''}`,
            'EEXIT',
          ),
        );
        if (this.state !== 'failed') this._setState('stopped');
      });

      readline
        .createInterface({ input: child.stdout, crlfDelay: Infinity })
        .on('line', (line) => {
          const text = line.trim();
          if (text) this._onLine(text);
        });

      readline
        .createInterface({ input: child.stderr, crlfDelay: Infinity })
        .on('line', (line) => {
          const text = line.trimEnd();
          if (!text) return;
          this.stderrTail.push(text);
          if (this.stderrTail.length > 40) this.stderrTail.shift();
          this.emit('log', { toolId: this.toolId, line: text });
        });

      this.request('initialize', { client: 'zephyrlea-toolkit', protocolVersion: '2.0' })
        .then((info) => finish(resolve, info || {}))
        .catch((error) => finish(reject, error));
    });
  }

  _onLine(text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      this.emit('log', { toolId: this.toolId, line: `[stdout 非 JSON] ${text}` });
      return;
    }

    const hasId = message && Object.prototype.hasOwnProperty.call(message, 'id') && message.id !== null;

    if (hasId) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) {
        entry.reject(new RpcError(message.error.message || 'RPC 调用失败', message.error.code, message.error.data));
      } else {
        entry.resolve(message.result);
      }
      return;
    }

    if (message && typeof message.method === 'string') {
      this.emit('notification', { toolId: this.toolId, method: message.method, params: message.params });
    }
  }

  /** 发起 JSON-RPC 调用。 */
  request(method, params = {}, { timeout = this.timeout } = {}) {
    if (!this.child || this.state === 'stopped' || this.state === 'failed') {
      return Promise.reject(new RpcError(`工具 ${this.toolId} 的 Python 进程未运行`, 'ENOPROC'));
    }

    const id = ++this.seq;
    const line = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.log.error(`调用 ${method} 超时（${timeout}ms）`);
        reject(new RpcError(`调用 ${method} 超时（${timeout}ms）`, 'ETIMEOUT'));
      }, timeout);

      this.pending.set(id, { resolve, reject, timer, method });

      this.child.stdin.write(line, 'utf8', (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new RpcError(`写入 Python stdin 失败：${error.message}`, 'EWRITE'));
      });
    });
  }

  /** 发送通知（无响应），用于 shutdown。 */
  notify(method, params = {}) {
    if (!this.child || !this.child.stdin.writable) return;
    try {
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    } catch {
      /* 忽略：进程可能已在退出 */
    }
  }

  _failPending(error) {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  /** 强制结束整个进程树：onefile backend.exe / venv 转发层都会再拉一个真实 Python 子进程。 */
  _killTree(child) {
    if (!child) return;
    const infoPid = this.info && this.info.pid;

    if (process.platform === 'win32' && child.pid) {
      try {
        const result = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        if (!result.error) return;
      } catch {
        /* 退回下面的直接 kill */
      }
    }

    try {
      if (infoPid && infoPid !== child.pid) process.kill(infoPid);
    } catch {
      /* 子进程可能已退出 */
    }
    try {
      child.kill();
    } catch {
      /* ignore */
    }
  }

  /** 优雅关闭：先 shutdown 通知，超时后强杀整个进程树。 */
  async dispose({ graceMs = 800 } = {}) {
    const child = this.child;
    if (!child) return;
    this.disposing = true;

    // onefile backend.exe 退出后引导进程还要清理临时解包目录，多给一点时间
    const waitMs = this.interpreter && this.interpreter.mode === 'backend' ? Math.max(graceMs, 2500) : graceMs;

    this.notify('shutdown');
    const exited = new Promise((resolve) => child.once('exit', resolve));
    const killer = setTimeout(() => this._killTree(child), waitMs);

    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, waitMs + 600))]);
    clearTimeout(killer);
    this.child = null;
    this._setState('stopped');
  }

  /** 同步强杀（用于 app will-quit，不能等异步）。 */
  killSync() {
    if (!this.child) return;
    this.disposing = true;
    this._killTree(this.child);
    this.child = null;
  }
}

module.exports = { PythonBridge, RpcError, DEFAULT_TIMEOUT };
