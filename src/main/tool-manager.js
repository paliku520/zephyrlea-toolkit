'use strict';

/**
 * 工具管理器：按需为每个工具拉起一个常驻 Python 子进程，并做生命周期托管。
 *
 * 策略（与用户约定一致）：
 *   - 首次调用某工具时 spawn 对应脚本，之后复用；
 *   - 工具之间状态隔离，单个进程崩溃不影响其他工具；
 *   - 应用退出时统一 dispose / kill。
 */

const path = require('node:path');
const { EventEmitter } = require('node:events');

const { PROJECT_ROOT, getEntry } = require('./registry');
const { resolvePython } = require('./python-config');
const { PythonBridge, RpcError } = require('./python-bridge');

class ToolManager extends EventEmitter {
  constructor({ interpreter = resolvePython() } = {}) {
    super();
    this.interpreter = interpreter;
    this.bridges = new Map(); // toolId -> PythonBridge
  }

  /** 取（必要时创建并启动）某工具的桥接实例。 */
  async getBridge(toolId) {
    const tool = getEntry(toolId);
    if (!tool) throw new RpcError(`未注册的条目：${toolId}`, 'EUNKNOWN_TOOL');
    if (!tool.python) throw new RpcError(`条目 ${toolId} 没有后端进程`, 'ENOPROC');

    let bridge = this.bridges.get(toolId);
    if (!bridge) {
      bridge = new PythonBridge({
        toolId,
        scriptPath: path.join(PROJECT_ROOT, tool.python),
        interpreter: this.interpreter,
        cwd: PROJECT_ROOT,
      });
      bridge.on('state', (payload) => this.emit('status', payload));
      bridge.on('log', (payload) => this.emit('log', payload));
      bridge.on('notification', (payload) => this.emit('notification', payload));
      this.bridges.set(toolId, bridge);
    }

    await bridge.start();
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
    return bridge.request(method, params || {});
  }

  /** 单个工具的进程描述，用于状态栏展示。 */
  describeRuntime() {
    return [...this.bridges.entries()].map(([toolId, bridge]) => ({
      toolId,
      state: bridge.state,
      pid: bridge.pid,
    }));
  }

  async disposeAll() {
    const all = [...this.bridges.values()];
    this.bridges.clear();
    await Promise.allSettled(all.map((bridge) => bridge.dispose()));
  }

  killAllSync() {
    for (const bridge of this.bridges.values()) bridge.killSync();
    this.bridges.clear();
  }
}

module.exports = { ToolManager };
