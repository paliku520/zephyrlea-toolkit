'use strict';

/**
 * 预加载脚本：唯一的渲染层 ↔ 主进程通道。
 * 渲染层不接触 Node / Electron API，只能调用这里显式暴露的方法。
 */

const { contextBridge, ipcRenderer } = require('electron');

/** 把主进程的信封解包成 Promise 语义。 */
async function unwrap(channel, payload) {
  const reply = await ipcRenderer.invoke(channel, payload);
  if (reply && reply.ok) return reply.result;
  const error = new Error((reply && reply.error && reply.error.message) || '调用失败');
  if (reply && reply.error && reply.error.code) error.code = reply.error.code;
  throw error;
}

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

/** 启动期主题：主进程按设置算好经 additionalArguments 传入，加载页不等设置接口就能用对颜色 */
const themeArg = process.argv.find((arg) => arg.startsWith('--zephyr-theme='));
const initialTheme = themeArg && themeArg.slice('--zephyr-theme='.length) === 'light' ? 'light' : 'dark';

contextBridge.exposeInMainWorld('toolkit', {
  /** 启动期主题（'dark' | 'light'），供首屏加载页使用 */
  initialTheme,

  /**
   * 自绘标题栏：窗口控制（始终作用于发起调用的那个窗口）。
   * 渲染层拿不到 BrowserWindow，只能操作自己所在的窗口。
   */
  win: {
    minimize: () => unwrap('window:minimize'),
    toggleMaximize: () => unwrap('window:toggle-maximize'),
    close: () => unwrap('window:close'),
    state: () => unwrap('window:state'),
    /** 置顶开关（只有调试控制台的标题栏有这枚按钮） */
    toggleAlwaysOnTop: () => unwrap('window:toggle-always-on-top'),
    onMaximizeChange: (cb) => subscribe('window:maximized-changed', cb),
  },

  /** 注册表：{ tools, pages, routes } */
  registry: () => unwrap('toolkit:registry'),

  /** 启动门控：等待常驻系统服务（system）握手就绪，失败时 reject 出原因 */
  backendReady: () => unwrap('toolkit:backend-ready'),

  /** 工具列表（等价于 registry().tools） */
  listTools: () => unwrap('toolkit:registry').then((data) => data.tools),

  /** 运行时信息：Electron/Node 版本、Python 解释器与版本、数据目录 */
  runtime: () => unwrap('toolkit:runtime'),

  /** 调用某条目的 Python 方法 */
  invoke: (toolId, method, params) => unwrap('toolkit:invoke', { toolId, method, params }),

  /** 某条目进程的握手信息（名称、可用方法、pid） */
  toolInfo: (toolId) => unwrap('toolkit:tool-info', { toolId }),

  /** 重启某条目的 Python 进程 */
  restartTool: (toolId) => unwrap('toolkit:restart-tool', { toolId }),

  /** 重启全部后端进程 */
  restartAll: () => unwrap('toolkit:restart-all'),

  /** 当前各后端进程状态 */
  processes: () => unwrap('toolkit:processes'),

  /** 设置（持久化在 data/setting.json，由系统服务进程读写） */
  settings: {
    get: () => unwrap('toolkit:settings-get'),
    set: (patch) => unwrap('toolkit:settings-set', { patch }),
    reset: () => unwrap('toolkit:settings-reset'),
  },

  /**
   * 文件对话框（原生，模态到主窗口）。
   * 只返回路径；路径校验与写入走系统服务的 file.inspect / file.write，
   * 页面通过外壳白名单 files.* 一步拿到结论。
   */
  files: {
    open: (options) => unwrap('toolkit:files-open', options || {}),
    save: (options) => unwrap('toolkit:files-save', options || {}),
  },

  /** 剪贴板：只开放写文本，页面通过外壳白名单 clipboard.write 调用 */
  clipboard: {
    write: (text) => unwrap('toolkit:clipboard-write', { text }),
  },

  /** 调试控制台（独立子窗口） */
  debug: {
    open: () => unwrap('toolkit:debug-open'),
    setEnabled: (enabled) => unwrap('toolkit:debug-set-enabled', { enabled }),
    toggle: () => unwrap('toolkit:debug-toggle'),
    close: () => unwrap('toolkit:debug-close'),
    info: () => unwrap('debug:info'),
    pages: () => unwrap('debug:pages'),
    history: () => unwrap('debug:history'),
    clear: () => unwrap('debug:clear'),
    navigate: (id) => unwrap('debug:navigate', { id }),
    reload: () => unwrap('debug:reload'),
    openPath: (which) => unwrap('debug:open-path', { which }),
    copy: (text) => unwrap('debug:copy', { text }),
    onLog: (cb) => subscribe('debug:log', cb),
  },

  /** 记住最后停留的页面（用于「启动时恢复上次页面」） */
  rememberPage: (pageId) => unwrap('toolkit:remember-page', { pageId }),

  /** 订阅：进程状态变化 { toolId, state, pid } */
  onStatus: (cb) => subscribe('toolkit:status', cb),

  /** 订阅：Python stderr 日志 { toolId, line } */
  onLog: (cb) => subscribe('toolkit:log', cb),

  /** 订阅：Python 主动推送的通知 { toolId, method, params } */
  onNotification: (cb) => subscribe('toolkit:notification', cb),

  /** 订阅：设置变化 { type: 'settings-changed' | 'appearance', payload } */
  onSettingsChanged: (cb) => subscribe('toolkit:settings-changed', cb),

  /** 订阅：调试控制台发起的页面跳转 { id } */
  onDebugNavigate: (cb) => subscribe('debug:navigate', cb),

  /** 订阅：调试控制台发起的当前页重载 */
  onDebugReload: (cb) => subscribe('debug:reload', cb),
});
