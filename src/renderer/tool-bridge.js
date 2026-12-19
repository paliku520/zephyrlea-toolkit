'use strict';

/**
 * 页面桥接层（每个页面通过 <script src=".../tool-bridge.js"> 引入）。
 *
 * 页面只能通过这里访问外部能力：
 *   ToolBridge.call(method, params)    → 走 Python 后端（JSON-RPC）
 *   ToolBridge.shell(method, params)   → 走外壳白名单能力（工具列表、设置、导航等）
 *   ToolBridge.toast(type|options, title?, message?) → 外壳右下角弹提示
 *   ToolBridge.onVisibility(handler)   → 页面被切走/切回（保活 iframe）时回调 visible
 *
 * 主题由外壳下发，桥接层负责写到 <html data-theme>，页面 CSS 只需引用变量。
 */

(function () {
  const pending = new Map();
  const shellPending = new Map();
  const notificationHandlers = new Set();
  const statusHandlers = new Set();
  const themeHandlers = new Set();
  const debugHandlers = new Set();
  const visibilityHandlers = new Set();
  let seq = 0;
  let toolMeta = null;
  let debugEnabled = false;
  let appVersion = '';

  let resolveReady;
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });

  function applyTheme(theme) {
    if (theme !== 'light' && theme !== 'dark') return;
    document.documentElement.dataset.theme = theme;
    for (const handler of themeHandlers) {
      try {
        handler(theme);
      } catch (error) {
        console.error('[ToolBridge] theme handler 异常', error);
      }
    }
  }

  function setDebugMode(enabled) {
    const next = Boolean(enabled);
    if (next === debugEnabled) return;
    debugEnabled = next;
    for (const handler of debugHandlers) {
      try {
        handler(next);
      } catch (error) {
        console.error('[ToolBridge] debug handler 异常', error);
      }
    }
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'toolkit:init') {
      toolMeta = data.tool || null;
      appVersion = data.appVersion || '';
      applyTheme(data.theme);
      setDebugMode(data.debug);
      resolveReady(toolMeta);
      return;
    }

    if (data.type === 'toolkit:debug-mode') {
      setDebugMode(data.enabled);
      return;
    }

    if (data.type === 'toolkit:theme') {
      applyTheme(data.theme);
      return;
    }

    if (data.type === 'toolkit:visibility') {
      const visible = Boolean(data.visible);
      for (const handler of visibilityHandlers) {
        try {
          handler(visible);
        } catch (error) {
          console.error('[ToolBridge] visibility handler 异常', error);
        }
      }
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

    if (data.type === 'toolkit:shell:result') {
      const entry = shellPending.get(data.rid);
      if (!entry) return;
      shellPending.delete(data.rid);
      if (data.ok) entry.resolve(data.result);
      else entry.reject(new Error((data.error && data.error.message) || '外壳调用失败'));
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
      return;
    }

    if (data.type === 'toolkit:status') {
      for (const handler of statusHandlers) {
        try {
          handler(data.procs || []);
        } catch (error) {
          console.error('[ToolBridge] status handler 异常', error);
        }
      }
    }
  });

  function call(method, params) {
    const rid = ++seq;
    window.parent.postMessage({ type: 'toolkit:rpc', rid, method, params: params || {} }, '*');
    return new Promise((resolve, reject) => {
      pending.set(rid, { resolve, reject });
    });
  }

  function shell(method, params) {
    const rid = ++seq;
    window.parent.postMessage({ type: 'toolkit:shell', rid, method, params: params || {} }, '*');
    return new Promise((resolve, reject) => {
      shellPending.set(rid, { resolve, reject });
    });
  }

  /**
   * 弹一条 Toast（实际画在外壳右下角，页面不需要自己的容器）。
   *   ToolBridge.toast('success', '已保存', '设置已写入')
   *   ToolBridge.toast({ type: 'error', title: '失败', message: '…', duration: 6000 })
   * duration 缺省 4000ms，传 0 为常驻（不自动消失）。
   */
  function toast(input, title, message) {
    const payload = typeof input === 'string' ? { type: input, title, message } : Object.assign({}, input || {});
    return shell('app.toast', payload);
  }

  function subscribe(set, handler) {
    if (typeof handler !== 'function') return () => {};
    set.add(handler);
    return () => set.delete(handler);
  }

  window.ToolBridge = {
    ready,
    call,
    shell,
    toast,
    onNotification: (handler) => subscribe(notificationHandlers, handler),
    onStatus: (handler) => subscribe(statusHandlers, handler),
    onTheme: (handler) => subscribe(themeHandlers, handler),
    onDebugMode: (handler) => subscribe(debugHandlers, handler),
    onVisibility: (handler) => subscribe(visibilityHandlers, handler),
    get debugEnabled() {
      return debugEnabled;
    },
    get appVersion() {
      return appVersion;
    },
    get theme() {
      return document.documentElement.dataset.theme || 'dark';
    },
    get tool() {
      return toolMeta;
    },
  };

  // 滚动时打标记，让自绘滚动条短暂加亮加宽（与外壳、调试控制台同一套）
  (() => {
    const root = document.documentElement;
    let timer = null;
    window.addEventListener(
      'scroll',
      () => {
        if (root.dataset.scrolling !== '1') root.dataset.scrolling = '1';
        clearTimeout(timer);
        timer = setTimeout(() => {
          delete root.dataset.scrolling;
        }, 900);
      },
      { passive: true, capture: true },
    );
  })();

  // 告诉外壳"我准备好了，请把上下文发过来"
  window.parent.postMessage({ type: 'toolkit:hello' }, '*');
})();
