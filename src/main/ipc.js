'use strict';

/**
 * IPC 通道。渲染层只能通过预加载脚本暴露的 window.toolkit 访问这里。
 *
 * 所有 handler 统一返回信封：{ ok: true, result } 或 { ok: false, error: { message, code } }，
 * 由 preload 解包成 Promise 的 resolve / reject，避免 Electron 包装后的
 * "Error invoking remote method ..." 噪声。
 */

const { ipcMain, BrowserWindow, clipboard, shell, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { publicToolList, publicPageList, routeTable, getEntry, APP_ROOT } = require('./registry');
const { probeVersion } = require('./python-config');
const { createLogger, getLogFile, getLogDir } = require('./logger');
const { DATA_DIR, SETTINGS_FILE } = require('./settings');
const debugWindow = require('./debug-window');
const { APP_VERSION } = require('./version');

const log = createLogger('ipc');

const ok = (result) => ({ ok: true, result });
const fail = (error) => ({
  ok: false,
  error: { message: error?.message || String(error), code: error?.code || null },
});

/** 应用退出中：停止向窗口推送，避免"Render frame was disposed"噪声 */
let quitting = false;
function markQuitting() {
  quitting = true;
}

/** 把事件推给所有窗口（主窗口 + 调试控制台），跳过正在销毁的窗口 */
function broadcast(channel, payload) {
  if (quitting) return;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    const contents = win.webContents;
    if (!contents || contents.isDestroyed()) continue;
    try {
      contents.send(channel, payload);
    } catch {
      /* 窗口正在销毁，忽略这一次推送 */
    }
  }
}

function registerIpc({ manager, settings, getWindow, devMode, isDebugEnabled, setDebugEnabled, getTheme }) {
  // 外壳启动时一次性拿到全部静态结构（工具、页面、路由）
  ipcMain.handle('toolkit:registry', () =>
    ok({
      tools: publicToolList(),
      pages: publicPageList(),
      routes: routeTable(),
      version: APP_VERSION,
    }),
  );

  /* ---------------- 文件对话框 ---------------- */

  /**
   * 打开 / 保存对话框只负责「弹原生窗口 + 拿路径」。
   * 路径能不能用（存在性、扩展名）与内容怎么写，统一交给 Python 的 system.file_*，
   * 保证页面看到的结论与后端完全一致，不在 JS 侧另写一套校验。
   */
  function fileFilters(extensions) {
    const exts = (Array.isArray(extensions) ? extensions : [])
      .map((item) => String(item).trim().replace(/^\./, '').toLowerCase())
      .filter(Boolean);
    if (!exts.length) return undefined;
    return [
      { name: '支持的文件', extensions: exts },
      { name: '所有文件', extensions: ['*'] },
    ];
  }

  ipcMain.handle('toolkit:files-open', async (_event, payload) => {
    const { title, extensions, defaultPath } = payload || {};
    const win = getWindow();
    const options = {
      title: title || '打开文件',
      defaultPath: defaultPath || undefined,
      filters: fileFilters(extensions),
      properties: ['openFile'],
    };
    try {
      const result =
        win && !win.isDestroyed() ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      if (result.canceled || !result.filePaths.length) return ok({ canceled: true });
      return ok({ canceled: false, path: result.filePaths[0] });
    } catch (error) {
      log.warn(`打开文件对话框失败: ${error.message || error}`);
      return fail(error);
    }
  });

  ipcMain.handle('toolkit:files-save', async (_event, payload) => {
    const { title, extensions, suggestedName, defaultPath } = payload || {};
    const win = getWindow();
    const options = {
      title: title || '导出文件',
      defaultPath: defaultPath || suggestedName || undefined,
      filters: fileFilters(extensions),
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    };
    try {
      const result =
        win && !win.isDestroyed() ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return ok({ canceled: true });
      return ok({ canceled: false, path: result.filePath });
    } catch (error) {
      log.warn(`保存文件对话框失败: ${error.message || error}`);
      return fail(error);
    }
  });

  /* ---------------- 剪贴板 ---------------- */

  // 工具页只写文本：统一走主进程 clipboard，页面不需要焦点，也不依赖浏览器权限
  ipcMain.handle('toolkit:clipboard-write', (_event, payload) => {
    const text = payload && typeof payload.text === 'string' ? payload.text : '';
    if (!text) return fail({ message: '没有可复制的内容', code: 'EEMPTY' });
    clipboard.writeText(text);
    return ok({ copied: true, length: text.length });
  });

  ipcMain.handle('toolkit:runtime', async () => {
    const interpreter = manager.interpreter;
    const probe = await probeVersion(interpreter);
    return ok({
      version: APP_VERSION,
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome,
      platform: `${process.platform}/${process.arch}`,
      devMode: Boolean(devMode),
      paths: { dataDir: DATA_DIR, settingFile: SETTINGS_FILE },
      python: {
        mode: interpreter.mode || 'python',
        source: interpreter.source,
        command: interpreter.command,
        ok: probe.ok,
        version: probe.version,
        error: probe.error || null,
      },
      processes: manager.describeRuntime(),
    });
  });

  // 启动门控：等常驻系统服务握手就绪；失败时加载页展示原因并可重试
  ipcMain.handle('toolkit:backend-ready', async () => {
    try {
      const bridge = await manager.ensureReady('system');
      return ok({ ready: true, pid: bridge.pid });
    } catch (error) {
      log.warn(`系统服务启动失败: ${error.message || error}`);
      return fail(error);
    }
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

  ipcMain.handle('toolkit:processes', () => ok({ processes: manager.describeRuntime() }));

  // ---------------- 调试控制台 ----------------
  ipcMain.handle('debug:info', async () => {
    const interpreter = manager.interpreter;
    const probe = await probeVersion(interpreter);
    let current = null;
    try {
      const loaded = await settings.get();
      current = { path: loaded.path, data: loaded.data, file: loaded.file, exists: loaded.exists };
    } catch (error) {
      current = { path: SETTINGS_FILE, error: error.message };
    }

    return ok({
      version: APP_VERSION,
      runtime: {
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
        platform: `${process.platform}/${process.arch}`,
        python: {
          mode: interpreter.mode || 'python',
          source: interpreter.source,
          command: interpreter.command,
          ok: probe.ok,
          version: probe.version,
          error: probe.error || null,
        },
      },
      paths: {
        projectRoot: APP_ROOT,
        logFile: getLogFile(),
        logDir: getLogDir(),
        dataDir: DATA_DIR,
        settingFile: SETTINGS_FILE,
      },
      settings: current,
      processes: manager.describeRuntime(),
      debugEnabled: Boolean(isDebugEnabled && isDebugEnabled()),
    });
  });

  ipcMain.handle('debug:pages', () =>
    ok({ tools: publicToolList(), pages: publicPageList() }),
  );

  ipcMain.handle('debug:history', () => ok({ lines: debugWindow.getHistory() }));

  ipcMain.handle('debug:navigate', (_event, payload) => {
    const { id } = payload || {};
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('debug:navigate', { id });
    return ok({ id });
  });

  ipcMain.handle('debug:reload', () => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('debug:reload');
    return ok({ reloaded: true });
  });

  ipcMain.handle('debug:open-path', async (_event, payload) => {
    const which = payload?.which || 'logDir';
    const targets = {
      logDir: getLogDir(),
      logFile: getLogFile(),
      dataDir: DATA_DIR,
      settingFile: SETTINGS_FILE,
    };
    const target = targets[which];
    if (!target) return fail({ message: `未知路径: ${which}` });

    // 文件用「在文件夹中显示」，目录直接打开；文件不存在时退回到父目录
    if (which === 'logFile' || which === 'settingFile') {
      if (fs.existsSync(target)) {
        shell.showItemInFolder(target);
        return ok({ opened: target });
      }
      shell.openPath(path.dirname(target));
      return ok({ opened: path.dirname(target) });
    }
    shell.openPath(target);
    return ok({ opened: target });
  });

  ipcMain.handle('debug:copy', (_event, payload) => {
    clipboard.writeText(String(payload?.text ?? ''));
    return ok({ copied: true });
  });

  ipcMain.handle('debug:clear', () => {
    debugWindow.clearHistory();
    return ok({ cleared: true });
  });

  ipcMain.handle('toolkit:debug-open', () => {
    if (isDebugEnabled && !isDebugEnabled()) {
      return fail({ message: '调试模式未开启，请到「设置 → 调试」中开启', code: 'EDEBUG_OFF' });
    }
    debugWindow.openDebugWindow({ currentTheme: currentTheme() });
    log.info('调试控制台已打开');
    return ok({ open: true });
  });

  ipcMain.handle('toolkit:debug-toggle', () => {
    if (isDebugEnabled && !isDebugEnabled()) {
      return fail({ message: '调试模式未开启，请到「设置 → 调试」中开启', code: 'EDEBUG_OFF' });
    }
    const opened = debugWindow.toggleDebugWindow({ currentTheme: currentTheme() });
    log.info(opened ? '调试控制台已打开' : '调试控制台已关闭');
    return ok({ open: opened });
  });

  ipcMain.handle('toolkit:debug-set-enabled', (_event, payload) => {
    const enabled = typeof setDebugEnabled === 'function' ? setDebugEnabled(payload?.enabled) : false;
    return ok({ enabled });
  });

  ipcMain.handle('toolkit:debug-close', () => {
    debugWindow.closeDebugWindow();
    return ok({ open: false });
  });

  function currentTheme() {
    return typeof getTheme === 'function' ? getTheme() : 'dark';
  }

  // ---------------- 设置（读写都由系统服务进程负责） ----------------
  ipcMain.handle('toolkit:settings-get', async () => {
    try {
      const result = await settings.get();
      // debug 不进配置文件，这里把会话状态补上，页面拿到的结构保持不变
      return ok({
        ...result,
        data: { ...result.data, debug: { enabled: Boolean(isDebugEnabled && isDebugEnabled()) } },
      });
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

  // 状态与通知推给所有窗口（主窗口看导航点，调试控制台看进程列表）
  manager.on('status', (payload) => broadcast('toolkit:status', payload));
  manager.on('notification', (payload) => broadcast('toolkit:notification', payload));
  manager.on('log', (payload) => {
    broadcast('toolkit:log', payload);
    if (payload && payload.line) debugWindow.pushPythonLine(payload.toolId, payload.line);
  });
}

module.exports = { registerIpc, markQuitting };
