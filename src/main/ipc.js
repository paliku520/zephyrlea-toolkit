'use strict';

/**
 * IPC 通道。渲染层只能通过预加载脚本暴露的 window.toolkit 访问这里。
 *
 * 所有 handler 统一返回信封：{ ok: true, result } 或 { ok: false, error: { message, code } }，
 * 由 preload 解包成 Promise 的 resolve / reject，避免 Electron 包装后的
 * "Error invoking remote method ..." 噪声。
 */

const { ipcMain } = require('electron');
const { publicToolList, getTool } = require('./registry');
const { probeVersion } = require('./python-config');
const { createLogger } = require('./logger');

const log = createLogger('ipc');

function registerIpc({ manager, getWindow, devMode }) {
  ipcMain.handle('toolkit:list-tools', () => ({
    ok: true,
    result: publicToolList(),
  }));

  ipcMain.handle('toolkit:runtime', async () => {
    const interpreter = manager.interpreter;
    const probe = await probeVersion(interpreter);
    return {
      ok: true,
      result: {
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
        platform: `${process.platform}/${process.arch}`,
        devMode: Boolean(devMode),
        python: {
          source: interpreter.source,
          command: interpreter.command,
          ok: probe.ok,
          version: probe.version,
          error: probe.error || null,
        },
        processes: manager.describeRuntime(),
      },
    };
  });

  ipcMain.handle('toolkit:invoke', async (_event, payload) => {
    const { toolId, method, params } = payload || {};
    if (!getTool(toolId)) {
      return { ok: false, error: { message: `未注册的工具：${toolId}`, code: 'EUNKNOWN_TOOL' } };
    }
    try {
      const result = await manager.invoke(toolId, method, params || {});
      return { ok: true, result };
    } catch (error) {
      log.warn(`调用失败 ${toolId}.${method}: ${error.message || error}`);
      return {
        ok: false,
        error: { message: error.message || String(error), code: error.code || null },
      };
    }
  });

  ipcMain.handle('toolkit:tool-info', async (_event, payload) => {
    const { toolId } = payload || {};
    try {
      const bridge = await manager.getBridge(toolId);
      const info = bridge.info || {};
      return {
        ok: true,
        result: { toolId, pid: bridge.pid, name: info.name, methods: info.methods || [] },
      };
    } catch (error) {
      return { ok: false, error: { message: error.message || String(error), code: error.code || null } };
    }
  });

  // 开发便利：单个工具挂掉后可在不重启应用的情况下重新拉起
  ipcMain.handle('toolkit:restart-tool', async (_event, payload) => {
    const { toolId } = payload || {};
    const bridge = manager.bridges.get(toolId);
    log.info(`收到重启请求: ${toolId}`);
    if (bridge) await bridge.dispose({ graceMs: 200 });
    manager.bridges.delete(toolId);
    try {
      const fresh = await manager.getBridge(toolId);
      return { ok: true, result: { toolId, pid: fresh.pid } };
    } catch (error) {
      return { ok: false, error: { message: error.message || String(error), code: error.code || null } };
    }
  });

  const forward = (channel) => (payload) => {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  };

  manager.on('status', forward('toolkit:status'));
  manager.on('log', forward('toolkit:log'));
  manager.on('notification', forward('toolkit:notification'));
}

module.exports = { registerIpc };
