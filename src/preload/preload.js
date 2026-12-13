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

contextBridge.exposeInMainWorld('toolkit', {
  /** 工具注册表（用于渲染侧边栏） */
  listTools: () => unwrap('toolkit:list-tools'),

  /** 运行时信息：Electron/Node 版本、Python 解释器与版本 */
  runtime: () => unwrap('toolkit:runtime'),

  /** 调用某工具的 Python 方法 */
  invoke: (toolId, method, params) => unwrap('toolkit:invoke', { toolId, method, params }),

  /** 某工具进程的握手信息（名称、可用方法、pid） */
  toolInfo: (toolId) => unwrap('toolkit:tool-info', { toolId }),

  /** 重启某工具的 Python 进程 */
  restartTool: (toolId) => unwrap('toolkit:restart-tool', { toolId }),

  /** 订阅：进程状态变化 { toolId, state, pid } */
  onStatus: (cb) => subscribe('toolkit:status', cb),

  /** 订阅：Python stderr 日志 { toolId, line } */
  onLog: (cb) => subscribe('toolkit:log', cb),

  /** 订阅：Python 主动推送的通知 { toolId, method, params } */
  onNotification: (cb) => subscribe('toolkit:notification', cb),
});
