'use strict';

/**
 * IPC 通道。渲染层只能通过预加载脚本暴露的 window.toolkit 访问这里。
 *
 * 所有 handler 统一返回信封：{ ok: true, result } 或 { ok: false, error: { message, code } }，
 * 由 preload 解包成 Promise 的 resolve / reject，避免 Electron 包装后的
 * "Error invoking remote method ..." 噪声。
 */

const { ipcMain } = require('electron');
const { publicToolList, publicPageList, routeTable, getEntry } = require('./registry');
const { probeVersion } = require('./python-config');
const { createLogger } = require('./logger');
const { DATA_DIR, SETTINGS_FILE } = require('./settings');

const log = createLogger('ipc');

const ok = (result) => ({ ok: true, result });
const fail = (error) => ({
  ok: false,
  error: { message: error?.message || String(error), code: error?.code || null },
});

function registerIpc({ manager, settings, getWindow, devMode }) {
  // 外壳启动时一次性拿到全部静态结构（工具、页面、路由）
  ipcMain.handle('toolkit:registry', () =>
    ok({
      tools: publicToolList(),
      pages: publicPageList(),
      routes: routeTable(),
    }),
  );

  ipcMain.handle('toolkit:runtime', async () => {
    const interpreter = manager.interpreter;
    const probe = await probeVersion(interpreter);
    return ok({
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome,
      platform: `${process.platform}/${process.arch}`,
      devMode: Boolean(devMode),
      paths: { dataDir: DATA_DIR, settingFile: SETTINGS_FILE },
      python: {
        source: interpreter.source,
        command: interpreter.command,
        ok: probe.ok,
        version: probe.version,
        error: probe.error || null,
      },
      processes: manager.describeRuntime(),
    });
  });

  ipcMain.handle('toolkit:invoke', async (_event, payload) => {
    const { toolId, method, params } = payload || {};
    if (!getEntry(toolId)) {
      return fail({ message: `未注册的条目：${toolId}`, code: 'EUNKNOWN_TOOL' });
    }
    try {
      return ok(await manager.invoke(toolId, method, params || {}));
    } catch (error) {
      log.warn(`调用失败 ${toolId}.${method}: ${error.message || error}`);
      return fail(error);
    }
  });

  ipcMain.handle('toolkit:tool-info', async (_event, payload) => {
    const { toolId } = payload || {};
    try {
      const bridge = await manager.getBridge(toolId);
      const info = bridge.info || {};
      return ok({ toolId, pid: bridge.pid, name: info.name, methods: info.methods || [] });
    } catch (error) {
      return fail(error);
    }
  });

  // 开发便利：单个条目挂掉后可在不重启应用的情况下重新拉起
  ipcMain.handle('toolkit:restart-tool', async (_event, payload) => {
    const { toolId } = payload || {};
    const bridge = manager.bridges.get(toolId);
    log.info(`收到重启请求: ${toolId}`);
    if (bridge) await bridge.dispose({ graceMs: 200 });
    manager.bridges.delete(toolId);
    try {
      const fresh = await manager.getBridge(toolId);
      return ok({ toolId, pid: fresh.pid });
    } catch (error) {
      return fail(error);
    }
  });

  ipcMain.handle('toolkit:restart-all', async () => {
    const toolIds = [...manager.bridges.keys()];
    log.info(`收到全部重启请求: ${toolIds.join(',') || '(无运行中进程)'}`);
    await manager.disposeAll();
    return ok({ restarted: toolIds });
  });

  // ---------------- 设置（读写都由系统服务进程负责） ----------------
  ipcMain.handle('toolkit:settings-get', async () => {
    try {
      return ok(await settings.get());
    } catch (error) {
      log.error(`读取设置失败: ${error.message || error}`);
      return fail(error);
    }
  });

  ipcMain.handle('toolkit:settings-set', async (_event, payload) => {
    try {
      return ok(await settings.set(payload?.patch || {}));
    } catch (error) {
      log.warn(`写入设置失败: ${error.message || error}`);
      return fail(error);
    }
  });

  ipcMain.handle('toolkit:settings-reset', async () => {
    try {
      return ok(await settings.reset());
    } catch (error) {
      log.warn(`重置设置失败: ${error.message || error}`);
      return fail(error);
    }
  });

  ipcMain.handle('toolkit:remember-page', (_event, payload) => {
    settings.rememberPage(payload?.pageId);
    return ok({ remembered: payload?.pageId || null });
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
