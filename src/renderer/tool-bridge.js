'use strict';

/**
 * 工具页面用的桥接层（被每个 tools/<id>/index.html 引入）。
 *
 * 页面只能通过 window.ToolBridge.call(method, params) 向后端要数据，
 * 不允许自己加载 Node/Electron 能力 —— 真正的执行发生在 Python 子进程里。
 */

(function () {
  const pending = new Map();
  let seq = 0;
  let toolMeta = null;
  const notificationHandlers = new Set();

  let resolveReady;
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'toolkit:init') {
      toolMeta = data.tool || null;
      resolveReady(toolMeta);
      return;
    }

    if (data.type === 'toolkit:rpc:result') {
      const entry = pending.get(data.rid);
      if (!entry) return;
      pending.delete(data.rid);
      if (data.ok) {
        entry.resolve(data.result);
      } else {
        const error = new Error((data.error && data.error.message) || '调用失败');
        if (data.error && data.error.code) error.code = data.error.code;
        entry.reject(error);
      }
      return;
    }

    if (data.type === 'toolkit:notification') {
      for (const handler of notificationHandlers) {
        try {
          handler({ method: data.method, params: data.params });
        } catch (error) {
          console.error('[ToolBridge] notification handler 异常', error);
        }
      }
    }
  });

  function call(method, params) {
    const rid = ++seq;
    window.parent.postMessage(
      { type: 'toolkit:rpc', rid, method, params: params || {} },
      '*',
    );
    return new Promise((resolve, reject) => {
      pending.set(rid, { resolve, reject });
    });
  }

  function onNotification(handler) {
    if (typeof handler !== 'function') return () => {};
    notificationHandlers.add(handler);
    return () => notificationHandlers.delete(handler);
  }

  window.ToolBridge = {
    ready,
    call,
    onNotification,
    get tool() {
      return toolMeta;
    },
  };

  // 告诉外壳"我准备好了，请把上下文发过来"
  window.parent.postMessage({ type: 'toolkit:hello' }, '*');
})();
