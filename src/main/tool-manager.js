'use strict';

/**
 * 工具管理器：按需为每个工具拉起一个常驻 Python 子进程，并做生命周期托管。
 *
 * 策略：
 *   - 首次调用某工具时 spawn 对应脚本，之后复用；
 *   - 工具之间状态隔离，单个进程崩溃不影响其他工具；
 *   - 按注册表的 lifecycle 自动释放：
 *       idle        空闲超过阈值就优雅关闭，下次调用静默重启（默认 5 分钟）
 *       persistent  一直常驻（系统服务等）
 *       once        每次调用结束立即释放（纯批处理脚本）
 *   - 应用退出时统一 dispose / kill。
 *
 * 阈值语义（毫秒）：
 *     > 0   空闲超过这么久就释放
 *     0     每次调用结束立即释放（全局「立即退出」）
 *     < 0   关闭自动释放
 *
 * 环境变量 ZEPHYR_IDLE_TIMEOUT 优先于设置项：单位秒，0 = 立即，off/负数 = 关闭。
 */

const path = require('node:path');
const { EventEmitter } = require('node:events');

const { PROJECT_ROOT, APP_ROOT, getEntry } = require('./registry');
const { resolvePython } = require('./python-config');
const { PythonBridge, RpcError } = require('./python-bridge');
const { createLogger } = require('./logger');

const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MIN_SWEEP_INTERVAL_MS = 5_000;
const MAX_SWEEP_INTERVAL_MS = 60_000;

/**
 * 从环境变量读阈值（秒）。返回 undefined 表示「没设置，交给设置项决定」。
 * off / never / 负数 = 关闭（-1），0 = 立即释放。
 */
function resolveIdleTimeout() {
  const raw = process.env.ZEPHYR_IDLE_TIMEOUT;
  if (raw === undefined || raw === '') return undefined;

  const text = String(raw).trim().toLowerCase();
  if (text === 'off' || text === 'never' || text === 'disabled') return -1;

  const seconds = Number(text);
  if (!Number.isFinite(seconds)) return undefined;
  if (seconds < 0) return -1;
  return Math.round(seconds * 1000);
}

/** 把毫秒阈值转成人能看懂的说法（日志 / 调试面板共用）。 */
function describeTimeout(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '已关闭';
  if (ms === 0) return '立即释放';
  const seconds = ms / 1000;
  if (seconds < 60) return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
  const minutes = seconds / 60;
  return `${Number.isInteger(minutes) ? minutes : minutes.toFixed(1)} 分钟`;
}

class ToolManager extends EventEmitter {
  constructor({ interpreter = resolvePython(), idleTimeoutMs, sweepIntervalMs } = {}) {
    super();
    this.interpreter = interpreter;
    this.bridges = new Map(); // toolId -> PythonBridge
    this.lastUsed = new Map(); // toolId -> 最后一次调用的时间戳

    this.log = createLogger('tool-manager');

    // 环境变量优先于设置项，方便临时调试
    const fromEnv = resolveIdleTimeout();
    const fromSettings = Number.isFinite(idleTimeoutMs) ? idleTimeoutMs : DEFAULT_IDLE_TIMEOUT_MS;
    this.idleTimeoutMs = fromEnv !== undefined ? fromEnv : fromSettings;
    if (fromEnv !== undefined) {
      this.log.info(`空闲释放阈值由环境变量指定: ${describeTimeout(this.idleTimeoutMs)}`);
    }

    this.sweepIntervalMs =
      Number.isFinite(sweepIntervalMs) && sweepIntervalMs > 0
        ? sweepIntervalMs
        : Math.min(MAX_SWEEP_INTERVAL_MS, Math.max(MIN_SWEEP_INTERVAL_MS, Math.floor(Math.max(this.idleTimeoutMs, 1) / 4)));

    this.timer = null;
  }

  /** 设置页改阈值后热更新：重算清扫间隔并立即扫一次（变小可能立刻有进程到期）。 */
  setIdleTimeoutMs(ms) {
    const next = Number.isFinite(ms) ? ms : DEFAULT_IDLE_TIMEOUT_MS;
    if (next === this.idleTimeoutMs) return this.idleTimeoutMs;

    this.idleTimeoutMs = next;
    this.sweepIntervalMs = Math.min(
      MAX_SWEEP_INTERVAL_MS,
      Math.max(MIN_SWEEP_INTERVAL_MS, Math.floor(Math.max(next, 1) / 4)),
    );
    this.stopSweeper();
    this.ensureSweeper();
    this.log.info(`空闲释放阈值已更新: ${describeTimeout(next)}`);
    if (next > 0) this.sweepIdle();
    return next;
  }

  /** 该条目的生命周期策略，未声明默认 idle。 */
  lifecycleOf(toolId) {
    const entry = getEntry(toolId);
    const value = entry && entry.lifecycle;
    return value === 'persistent' || value === 'once' ? value : 'idle';
  }

  /** 记一次使用时间，并确保清扫器已启动。 */
  touch(toolId) {
    this.lastUsed.set(toolId, Date.now());
    this.ensureSweeper();
  }

  /** 只有正整数阈值才需要定时清扫；0（立即释放）走 invoke 的收尾，<0 表示关闭。 */
  ensureSweeper() {
    if (this.timer || this.idleTimeoutMs <= 0) return;
    this.timer = setInterval(() => this.sweepIdle(), this.sweepIntervalMs);
    // 不要因为这个定时器吊住进程（selftest / 脚本场景会直接退出）
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stopSweeper() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * 扫一遍空闲的 idle 进程并释放。
   * 正在处理请求（pending 非空）或尚未就绪的一律跳过，避免把在途调用打断。
   * @returns 本次释放的 toolId 列表
   */
  sweepIdle(now = Date.now()) {
    if (this.idleTimeoutMs <= 0) return []; // 立即释放 / 已关闭都不需要定时清扫

    const due = [];
    for (const [toolId, bridge] of this.bridges) {
      if (this.lifecycleOf(toolId) !== 'idle') continue;
      if (bridge.state !== 'ready') continue;
      if (bridge.pending && bridge.pending.size > 0) continue;

      const last = this.lastUsed.get(toolId);
      if (!last || now - last < this.idleTimeoutMs) continue;
      due.push(toolId);
    }

    for (const toolId of due) {
      // 不阻塞定时器：release 内部先把条目摘掉再异步关闭
      this.release(toolId, 'idle').catch((error) => {
        this.log.warn(`释放 ${toolId} 失败: ${error.message}`);
      });
    }
    return due;
  }

  /**
   * 释放某个工具的进程。条目会立即从池中摘除，后续调用走 getBridge 重新拉起。
   * @returns 是否真的释放了一个进程
   */
  async release(toolId, reason = 'idle') {
    const bridge = this.bridges.get(toolId);
    if (!bridge) return false;

    const pid = bridge.pid;
    this.bridges.delete(toolId);
    this.lastUsed.delete(toolId);

    const why =
      reason === 'once'
        ? '调用完成'
        : reason === 'immediate'
          ? '调用结束立即释放'
          : `空闲超过 ${describeTimeout(this.idleTimeoutMs)}`;
    this.log.info(`释放后端进程（${why}）: ${toolId} pid=${pid ?? '—'}`);

    // 不在这里 emit：bridge.dispose() 会在清空 child 后自己发一个 stopped（pid 为 null）
    try {
      await bridge.dispose({ graceMs: 300 });
    } catch (error) {
      this.log.warn(`优雅关闭失败，改为强杀: ${toolId} ${error.message}`);
      try {
        bridge.killSync();
      } catch {
        /* 进程可能已经没了 */
      }
    }
    return true;
  }

  /** 取（必要时创建并启动）某工具的桥接实例。 */
  async getBridge(toolId) {
    const tool = getEntry(toolId);
    if (!tool) throw new RpcError(`未注册的条目：${toolId}`, 'EUNKNOWN_TOOL');
    if (!tool.python) throw new RpcError(`条目 ${toolId} 没有后端进程`, 'ENOPROC');

    let bridge = this.bridges.get(toolId);
    if (!bridge) {
      const backendMode = this.interpreter.mode === 'backend';
      bridge = new PythonBridge({
        toolId,
        // 开发态传后端脚本路径；打包态传注册表入口 id（backend.exe <id>）
        scriptPath: backendMode ? toolId : path.join(PROJECT_ROOT, tool.python),
        interpreter: this.interpreter,
        cwd: backendMode ? APP_ROOT : PROJECT_ROOT,
      });
      bridge.on('state', (payload) => this.emit('status', payload));
      bridge.on('log', (payload) => this.emit('log', payload));
      bridge.on('notification', (payload) => this.emit('notification', payload));
      this.bridges.set(toolId, bridge);
    }

    await bridge.start();
    this.touch(toolId);
    return bridge;
  }

  /**
   * 启动并等待某个条目就绪（启动门控用，通常传常驻的 system）。
   *
   * 幂等：已 ready 立即返回；正在启动则复用同一次握手；
   * 上次失败 / 已退出的残留进程先清掉再重新拉起，供加载页「重试」使用。
   */
  async ensureReady(toolId) {
    const existing = this.bridges.get(toolId);
    if (existing && (existing.state === 'failed' || existing.state === 'stopped')) {
      // 握手超时 / 启动失败时子进程可能还活着，先整棵树收掉，避免重试叠出双进程
      try {
        existing.killSync();
      } catch {
        /* 进程可能已经不在 */
      }
      this.bridges.delete(toolId);
      this.lastUsed.delete(toolId);
    }

    const bridge = await this.getBridge(toolId);
    if (bridge.state !== 'ready') {
      throw new RpcError(`服务 ${toolId} 尚未就绪（state=${bridge.state}）`, 'ENOTREADY');
    }
    return bridge;
  }

  /** 统一调用入口：保证进程已就绪后再发请求。 */
  async invoke(toolId, method, params = {}) {
    if (typeof method !== 'string' || !method) {
      throw new RpcError('method 必须是非空字符串', 'EINVAL');
    }
    if (params !== null && typeof params !== 'object') {
      throw new RpcError('params 必须是对象', 'EINVAL');
    }
    const bridge = await this.getBridge(toolId);
    try {
      return await bridge.request(method, params || {});
    } finally {
      this.touch(toolId);
      const policy = this.lifecycleOf(toolId);
      if (policy === 'once') {
        // 不 await：调用方先拿到结果，进程在后台关掉
        void this.release(toolId, 'once');
      } else if (policy === 'idle' && this.idleTimeoutMs === 0) {
        // 全局「立即退出」：同样只作用于 idle 策略，persistent 保持常驻
        void this.release(toolId, 'immediate');
      }
    }
  }

  /** 单个工具的进程描述，用于状态展示与调试控制台。 */
  describeRuntime() {
    const now = Date.now();
    return [...this.bridges.entries()].map(([toolId, bridge]) => {
      const lifecycle = this.lifecycleOf(toolId);
      const last = this.lastUsed.get(toolId) || null;
      const idleMs = last ? now - last : null;
      return {
        toolId,
        state: bridge.state,
        pid: bridge.pid,
        lifecycle,
        // 只有 idle 策略才谈阈值；persistent / once 由自身策略决定
        idleTimeoutMs: lifecycle === 'idle' ? this.idleTimeoutMs : null,
        idleMs,
        // 仅「按时长释放」有意义；立即释放 / 已关闭时为 null
        releaseInMs:
          lifecycle === 'idle' && this.idleTimeoutMs > 0 && idleMs !== null
            ? Math.max(0, this.idleTimeoutMs - idleMs)
            : null,
      };
    });
  }

  async disposeAll() {
    this.stopSweeper();
    const all = [...this.bridges.values()];
    this.bridges.clear();
    this.lastUsed.clear();
    await Promise.allSettled(all.map((bridge) => bridge.dispose()));
  }

  killAllSync() {
    this.stopSweeper();
    for (const bridge of this.bridges.values()) bridge.killSync();
    this.bridges.clear();
    this.lastUsed.clear();
  }
}

module.exports = { ToolManager, DEFAULT_IDLE_TIMEOUT_MS, describeTimeout };
