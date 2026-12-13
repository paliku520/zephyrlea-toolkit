'use strict';

/**
 * 渲染层外壳。
 *
 * 职责边界：只做「渲染 + 路由 + 转发」。
 *   - 侧边栏 / 主页数据来自主进程注册表，不在前端硬编码；
 *   - 内容区一律是 iframe（内置页面或工具页），页面内的计算全部交回 Python；
 *   - 主题由设置驱动、由外壳统一下发，页面自己不做判断。
 */

const state = {
  tools: [],
  pages: [],
  routes: {},
  currentId: null,
  procs: new Map(), // toolId -> { state, pid }
  settings: null,
  settingPath: null,
  theme: 'dark',
};

const els = {
  pageNavTop: document.getElementById('page-nav-top'),
  pageNavBottom: document.getElementById('page-nav-bottom'),
  toolNav: document.getElementById('tool-nav'),
  frame: document.getElementById('tool-frame'),
  title: document.getElementById('tool-title'),
  desc: document.getElementById('tool-desc'),
  runtime: document.getElementById('runtime'),
  statusSummary: document.getElementById('status-summary'),
  statusProcs: document.getElementById('status-procs'),
  placeholder: document.getElementById('placeholder'),
  btnReload: document.getElementById('btn-reload'),
  btnRestart: document.getElementById('btn-restart'),
};

/* ---------------- 侧边栏 ---------------- */

function makeNavButton(entry, { withDot = false } = {}) {
  const button = document.createElement('button');
  button.className = 'nav-item';
  button.type = 'button';
  button.dataset.navId = entry.id;
  button.title = entry.description || entry.name;

  const icon = document.createElement('span');
  icon.className = 'nav-icon';
  icon.textContent = entry.icon || '•';

  const name = document.createElement('span');
  name.className = 'nav-name';
  name.textContent = entry.name;

  button.append(icon, name);

  // 只有工具才有后端进程，内置页面不显示状态点
  if (withDot) {
    const dot = document.createElement('span');
    dot.className = 'nav-dot';
    dot.dataset.role = 'dot';
    button.appendChild(dot);
  }

  button.addEventListener('click', () => selectPage(entry.id));
  return button;
}

function renderNav() {
  const primary = state.pages.filter((page) => page.slot === 'primary');
  const footer = state.pages.filter((page) => page.slot !== 'primary');

  els.pageNavTop.textContent = '';
  els.pageNavBottom.textContent = '';
  els.toolNav.textContent = '';

  for (const page of primary) els.pageNavTop.appendChild(makeNavButton(page));
  for (const tool of state.tools) els.toolNav.appendChild(makeNavButton(tool, { withDot: true }));
  for (const page of footer) els.pageNavBottom.appendChild(makeNavButton(page));
}

function highlightNav(id) {
  for (const button of document.querySelectorAll('.nav-item')) {
    button.classList.toggle('active', button.dataset.navId === id);
  }
}

function updateNavDot(entryId, procState) {
  const button = document.querySelector(`.nav-item[data-nav-id="${entryId}"]`);
  if (!button) return;
  const dot = button.querySelector('[data-role="dot"]');
  if (!dot) return;
  dot.className = 'nav-dot';
  if (procState === 'ready') dot.classList.add('running');
  if (procState === 'failed') dot.classList.add('failed');
}

/* ---------------- 路由 ---------------- */

function describeEntry(id) {
  return (
    state.pages.find((page) => page.id === id) ||
    state.tools.find((tool) => tool.id === id) || { id, name: id, description: '' }
  );
}

function resolveUrl(rootRelative) {
  // 外壳在 <项目根>/src/renderer/，页面路径都相对项目根
  return new URL('../../' + rootRelative, window.location.href).href;
}

function selectPage(id) {
  const route = state.routes[id];
  if (!route) return;

  state.currentId = id;
  const entry = describeEntry(id);

  highlightNav(id);
  els.title.textContent = entry.name;
  els.desc.textContent = entry.description || '';
  els.placeholder.classList.remove('show');
  els.frame.src = resolveUrl(route);

  window.toolkit.rememberPage(id).catch(() => {});
}

/* ---------------- 主题 ---------------- */

function resolveTheme(theme) {
  if (theme === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return theme === 'light' ? 'light' : 'dark';
}

function pushThemeToFrame() {
  els.frame.contentWindow?.postMessage(
    { type: 'toolkit:theme', theme: state.theme, scale: state.settings?.appearance?.scale ?? 1 },
    '*',
  );
}

function applyTheme(theme) {
  state.theme = resolveTheme(theme);
  document.documentElement.dataset.theme = state.theme;
  pushThemeToFrame();
}

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (state.settings?.appearance?.theme === 'system') applyTheme('system');
});

/* ---------------- iframe ↔ 主进程 桥接 ---------------- */

/**
 * 暴露给页面的少量外壳能力（白名单）。
 * 只开放只读信息与导航类操作，页面无法直接触碰主进程任意接口。
 */
const shellApi = {
  'app.tools': () => state.tools,
  'app.pages': () => state.pages,
  'app.runtime': () => window.toolkit.runtime(),
  'app.settings.get': () => window.toolkit.settings.get(),
  'app.settings.set': ({ patch }) => window.toolkit.settings.set(patch || {}),
  'app.settings.reset': () => window.toolkit.settings.reset(),
  'app.restartAll': () => window.toolkit.restartAll(),
  'app.open': ({ id }) => {
    selectPage(id);
    return { opened: id };
  },
  'app.status': () => ({
    procs: [...state.procs.entries()].map(([toolId, proc]) => ({ toolId, ...proc })),
  }),
};

window.addEventListener('message', async (event) => {
  if (event.source !== els.frame.contentWindow) return;

  const data = event.data;
  if (!data || typeof data !== 'object') return;

  // 页面加载完成，索要自身上下文
  if (data.type === 'toolkit:hello') {
    const entry = describeEntry(state.currentId);
    els.frame.contentWindow.postMessage(
      {
        type: 'toolkit:init',
        tool: { id: entry.id, name: entry.name, description: entry.description || '' },
        theme: state.theme,
        scale: state.settings?.appearance?.scale ?? 1,
      },
      '*',
    );
    return;
  }

  // 页面发起 Python RPC：转发给主进程
  if (data.type === 'toolkit:rpc') {
    const { rid, method, params } = data;
    try {
      const result = await window.toolkit.invoke(state.currentId, method, params || {});
      els.frame.contentWindow.postMessage({ type: 'toolkit:rpc:result', rid, ok: true, result }, '*');
    } catch (error) {
      els.frame.contentWindow.postMessage(
        {
          type: 'toolkit:rpc:result',
          rid,
          ok: false,
          error: { message: error.message || String(error), code: error.code || null },
        },
        '*',
      );
    }
    return;
  }

  // 页面请求外壳能力（白名单内）
  if (data.type === 'toolkit:shell') {
    const { rid, method, params } = data;
    const handler = shellApi[method];
    if (!handler) {
      els.frame.contentWindow.postMessage(
        { type: 'toolkit:shell:result', rid, ok: false, error: { message: `未授权的 shell 方法: ${method}` } },
        '*',
      );
      return;
    }
    try {
      const result = await handler(params || {});
      els.frame.contentWindow.postMessage({ type: 'toolkit:shell:result', rid, ok: true, result }, '*');
    } catch (error) {
      els.frame.contentWindow.postMessage(
        { type: 'toolkit:shell:result', rid, ok: false, error: { message: error.message || String(error) } },
        '*',
      );
    }
  }
});

/* ---------------- 运行时与状态 ---------------- */

function renderRuntime(info) {
  const py = info.python || {};
  const healthy = py.ok !== false;
  const label = healthy ? `Python ${py.version || '?'} · ${py.source}` : `Python 不可用：${py.error || py.command}`;

  els.runtime.innerHTML = '';
  const dot = document.createElement('span');
  dot.className = 'dot ' + (healthy ? 'dot-ok' : 'dot-err');
  const text = document.createElement('span');
  text.textContent = label;
  els.runtime.append(dot, text);
  els.runtime.title = [
    py.command || '',
    info.paths?.settingFile ? `设置: ${info.paths.settingFile}` : '',
    `Electron ${info.electron} · Node ${info.node} · ${info.platform}`,
  ]
    .filter(Boolean)
    .join('\n');
}

function renderProcChips() {
  els.statusProcs.textContent = '';
  for (const [toolId, proc] of state.procs) {
    const chip = document.createElement('button');
    chip.className = 'proc-chip';
    chip.type = 'button';
    chip.title = `点击重启 ${toolId} 的 Python 进程`;

    const dot = document.createElement('span');
    dot.className = 'dot ' + (proc.state === 'ready' ? 'dot-ok' : proc.state === 'failed' ? 'dot-err' : 'dot-idle');

    const label = document.createElement('span');
    label.textContent = `${toolId}${proc.pid ? ' #' + proc.pid : ''}`;

    chip.append(dot, label);
    chip.addEventListener('click', () => restartEntry(toolId));
    els.statusProcs.appendChild(chip);
  }
}

function pushStatusToFrame() {
  els.frame.contentWindow?.postMessage(
    {
      type: 'toolkit:status',
      procs: [...state.procs.entries()].map(([toolId, proc]) => ({ toolId, ...proc })),
    },
    '*',
  );
}

function applyStatus(payload) {
  if (!payload || !payload.toolId) return;
  state.procs.set(payload.toolId, { state: payload.state, pid: payload.pid || null });
  updateNavDot(payload.toolId, payload.state);
  renderProcChips();
  pushStatusToFrame();

  const running = [...state.procs.values()].filter((proc) => proc.state === 'ready').length;
  els.statusSummary.textContent = `${state.tools.length} 个工具 · ${running} 个后端进程运行中`;
}

async function restartEntry(entryId) {
  try {
    els.statusSummary.textContent = `正在重启 ${entryId} 的 Python 进程…`;
    await window.toolkit.restartTool(entryId);
    if (entryId === state.currentId) els.frame.src = els.frame.src;
  } catch (error) {
    els.statusSummary.textContent = `重启失败：${error.message}`;
  }
}

/* ---------------- 设置 ---------------- */

async function loadSettings() {
  els.statusSummary.textContent = '正在读取设置（data/setting.json）…';
  const result = await window.toolkit.settings.get();
  state.settings = result.data;
  state.settingPath = result.path;
  applyTheme(result.data.appearance?.theme || 'dark');
  return result;
}

function subscribeSettings() {
  window.toolkit.onSettingsChanged((message) => {
    if (!message || !message.payload) return;
    if (message.payload.appearance) {
      state.settings = { ...(state.settings || {}), ...message.payload };
      applyTheme(message.payload.appearance.theme);
    }
    els.frame.contentWindow?.postMessage({ type: 'toolkit:settings', data: message.payload }, '*');
  });
}

/* ---------------- 启动 ---------------- */

async function boot() {
  if (!window.toolkit) {
    els.statusSummary.textContent = '预加载脚本未注入，检查 webPreferences.preload';
    return;
  }

  try {
    const registry = await window.toolkit.registry();
    state.tools = registry.tools || [];
    state.pages = registry.pages || [];
    state.routes = registry.routes || {};
  } catch (error) {
    els.statusSummary.textContent = `读取注册表失败：${error.message}`;
    return;
  }

  renderNav();

  if (!Object.keys(state.routes).length) {
    els.placeholder.classList.add('show');
    els.title.textContent = '空注册表';
    els.desc.textContent = '在 src/main/registry.js 中追加条目';
    return;
  }

  window.toolkit.onStatus(applyStatus);
  window.toolkit.onLog((payload) => {
    if (!payload) return;
    // Python 日志本身已带 [时间][来源][等级]，这里只做截断
    els.statusSummary.textContent = String(payload.line || '').slice(0, 170);
  });
  window.toolkit.onNotification((payload) => {
    if (!payload || payload.toolId !== state.currentId) return;
    els.frame.contentWindow?.postMessage(
      { type: 'toolkit:notification', method: payload.method, params: payload.params },
      '*',
    );
  });
  subscribeSettings();

  let startId = 'home';
  try {
    const loaded = await loadSettings();
    if (loaded.data?.startup?.restoreLastPage && loaded.data.startup.lastPage) {
      startId = loaded.data.startup.lastPage;
    }
  } catch (error) {
    els.statusSummary.textContent = `设置读取失败，使用默认外观：${error.message}`;
  }

  if (!state.routes[startId]) {
    startId = state.pages.find((page) => page.id === 'home')?.id || state.tools[0]?.id;
  }
  if (startId) selectPage(startId);

  try {
    renderRuntime(await window.toolkit.runtime());
  } catch (error) {
    els.runtime.textContent = `运行时检测失败：${error.message}`;
  }

  els.statusSummary.textContent = `${state.tools.length} 个工具 · 设置已加载`;

  // 供自动化（截图/冒烟）判断"启动流程已结束，路由已确定"
  document.documentElement.dataset.booted = '1';
}

els.btnReload.addEventListener('click', () => {
  els.frame.src = els.frame.src;
});

els.btnRestart.addEventListener('click', () => {
  if (state.currentId) restartEntry(state.currentId);
});

boot();
