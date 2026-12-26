'use strict';

/**
 * 渲染层外壳。
 *
 * 职责边界：只做「渲染 + 路由 + 转发」。
 *   - 侧边栏与页面内容都来自注册表，不在前端硬编码；
 *   - 内容区一律是 iframe，页面内的计算全部交回 Python；
 *   - 主窗口不显示任何调试信息（日志、pid、路径、版本），
 *     这些统一放到独立的调试控制台窗口（Ctrl+Shift+D）。
 */

const state = {
  tools: [],
  pages: [],
  routes: {},
  currentId: null,
  frames: new Map(), // routeId -> 保活 iframe（首次访问时懒创建）
  procs: new Map(), // toolId -> { state, pid }
  settings: null,
  version: '',
  theme: 'dark',
  debug: false, // 调试模式：关闭时不显示任何工具运行状态
};

const els = {
  pageNavTop: document.getElementById('page-nav-top'),
  pageNavBottom: document.getElementById('page-nav-bottom'),
  toolNav: document.getElementById('tool-nav'),
  stage: document.querySelector('.stage'),
  title: document.getElementById('tool-title'),
  desc: document.getElementById('tool-desc'),
  placeholder: document.getElementById('placeholder'),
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
  const svg = window.Icons ? window.Icons.create(entry.icon, 16) : null;
  if (svg) icon.appendChild(svg);
  else icon.textContent = '•';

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
  for (const tool of state.tools) els.toolNav.appendChild(makeNavButton(tool, { withDot: state.debug }));
  for (const page of footer) els.pageNavBottom.appendChild(makeNavButton(page));

  // 新建的圆点默认是灰的，要把已知状态补上（否则「先跑进程、后开调试」全是灰点）
  paintAllDots();
}

/** 调试模式切换：状态点只在调试模式下出现，切完重绘导航保留高亮 */
function applyDebugMode(enabled) {
  const next = Boolean(enabled);
  if (state.debug === next) return;
  state.debug = next;
  document.documentElement.dataset.debug = String(next);
  renderNav();
  if (state.currentId) highlightNav(state.currentId);

  broadcastToFrames({ type: 'toolkit:debug-mode', enabled: next });

  // 开启时才需要状态点：顺手和主进程对一次账，补上订阅之前就启动的进程
  if (next) refreshProcStates();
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

/** 按已记录的状态重画所有点：导航重建（如刚开启调试模式）后必须补这一步。 */
function paintAllDots() {
  for (const [toolId, proc] of state.procs) updateNavDot(toolId, proc.state);
}

/**
 * 从主进程拉一次进程现状，补齐「状态事件早于订阅」的缺口。
 * 调试模式开启时调一次，保证已有的子进程立刻显示成运行中。
 */
async function refreshProcStates() {
  try {
    const result = await window.toolkit.processes();
    for (const item of result.processes || []) {
      state.procs.set(item.toolId, { state: item.state, pid: item.pid || null });
    }
    paintAllDots();
    pushStatusToFrame();
  } catch (error) {
    console.warn('[shell] 读取进程状态失败', error);
  }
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

/** 当前正在显示的页面 iframe。 */
function activeFrame() {
  return state.currentId ? state.frames.get(state.currentId) || null : null;
}

/** 每个路由首次访问时创建一个 iframe，之后切换页面只隐藏/显示，不重新加载。 */
function frameFor(id, route) {
  let frame = state.frames.get(id);
  if (frame) return frame;
  frame = document.createElement('iframe');
  frame.className = 'tool-frame';
  frame.dataset.routeId = id;
  frame.title = '内容视图';
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
  els.stage.insertBefore(frame, els.placeholder);
  state.frames.set(id, frame);
  frame.src = resolveUrl(route);
  return frame;
}

/** 通知页面自己被切走 / 切回（隐藏页面仍在内存中运行）。 */
function notifyFrameVisibility(frame, visible) {
  frame.contentWindow?.postMessage({ type: 'toolkit:visibility', visible }, '*');
}

function broadcastToFrames(message) {
  for (const frame of state.frames.values()) {
    frame.contentWindow?.postMessage(message, '*');
  }
}

/** 根据消息来源反查所属路由，保活后所有已加载页面都可能发消息。 */
function routeIdForSource(source) {
  if (!source) return null;
  for (const [id, frame] of state.frames) {
    if (frame.contentWindow === source) return id;
  }
  return null;
}

function selectPage(id) {
  const route = state.routes[id];
  if (!route) return;

  const prevId = state.currentId;
  if (prevId && prevId !== id) {
    const prev = state.frames.get(prevId);
    if (prev) {
      notifyFrameVisibility(prev, false);
      prev.hidden = true;
      prev.removeAttribute('id');
    }
  }

  state.currentId = id;
  const entry = describeEntry(id);

  highlightNav(id);
  els.title.textContent = entry.name;
  els.desc.textContent = entry.description || '';
  els.placeholder.classList.remove('show');

  const frame = frameFor(id, route);
  const wasHidden = frame.hidden;
  frame.hidden = false;
  // 兼容截图/自动化脚本按 #tool-frame 读取当前页面地址：id 只挂在当前显示的 iframe 上
  frame.id = 'tool-frame';
  if (wasHidden) notifyFrameVisibility(frame, true);

  window.toolkit.rememberPage(id).catch(() => {});
}

function showPlaceholder(message) {
  els.placeholder.textContent = message;
  els.placeholder.classList.add('show');
}

/* ---------------- 主题 ---------------- */

function resolveTheme(theme) {
  if (theme === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return theme === 'light' ? 'light' : 'dark';
}

function pushThemeToFrame() {
  broadcastToFrames({ type: 'toolkit:theme', theme: state.theme });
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
 * 只开放只读信息、设置与导航，页面无法直接触碰主进程任意接口。
 */
const shellApi = {
  'app.tools': () => state.tools,
  'app.pages': () => state.pages,
  'app.runtime': () => window.toolkit.runtime(),
  // 工具页请求的 Toast：统一在右下角外壳层渲染（ToolBridge.toast 即走这里）
  'app.toast': (params) => {
    const shown = window.Toast ? Boolean(window.Toast.show(params || {})) : false;
    return { shown };
  },
  'app.settings.get': () => window.toolkit.settings.get(),
  'app.settings.set': ({ patch }) => window.toolkit.settings.set(patch || {}),
  'app.settings.reset': () => window.toolkit.settings.reset(),
  'app.logs.stats': () => window.toolkit.invoke('system', 'logs.stats', {}),
  'app.logs.clean': () => window.toolkit.invoke('system', 'logs.clean', {}),
  'app.restartAll': () => window.toolkit.restartAll(),
  'app.openDebug': () => window.toolkit.debug.open(),
  'app.setDebug': ({ enabled }) => window.toolkit.debug.setEnabled(enabled),
  'app.open': ({ id }) => {
    selectPage(id);
    return { opened: id };
  },
  'app.status': () => ({
    procs: [...state.procs.entries()].map(([toolId, proc]) => ({ toolId, ...proc })),
  }),

  /* ---------------- 文件：对话框在主进程，校验与写入在系统服务 ----------------
   * 工具页统一用这四个方法，不自己碰文件系统：
   *   files.open     弹打开框 + 校验（拿到的就是可用的路径）
   *   files.inspect  只校验已知路径（拖放拿到路径时用）
   *   files.saveAs   弹保存框，只返回将要写入的路径，不写
   *   files.write    真正写入（原子写，UTF-8）
   */
  'files.open': async (params) => {
    const { title, extensions, defaultPath } = params || {};
    const picked = await window.toolkit.files.open({ title, extensions, defaultPath });
    if (picked.canceled) return { canceled: true };
    const info = await window.toolkit.invoke('system', 'file.inspect', { path: picked.path, extensions });
    return { canceled: false, ...info };
  },
  'files.inspect': (params) => window.toolkit.invoke('system', 'file.inspect', params || {}),
  'files.saveAs': (params) => {
    const { title, extensions, suggestedName, defaultPath } = params || {};
    return window.toolkit.files.save({ title, extensions, suggestedName, defaultPath });
  },
  'files.write': (params) => window.toolkit.invoke('system', 'file.write', params || {}),

  /* ---------------- 剪贴板 ----------------
   * 只写文本：clipboard.write({ text }) → { copied, length }
   * 页面照例用 ToolBridge.shell('clipboard.write', { text })，配合 ToolBridge.toast() 给反馈。
   */
  'clipboard.write': (params) => window.toolkit.clipboard.write(String(params?.text ?? '')),
};

window.addEventListener('message', async (event) => {
  const sourceWin = event.source;
  const sourceId = routeIdForSource(sourceWin);
  if (!sourceId || !sourceWin) return;

  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'toolkit:hello') {
    const entry = describeEntry(sourceId);
    sourceWin.postMessage(
      {
        type: 'toolkit:init',
        tool: { id: entry.id, name: entry.name, description: entry.description || '' },
        theme: state.theme,
        debug: state.debug,
        appVersion: state.version,
      },
      '*',
    );
    return;
  }

  if (data.type === 'toolkit:rpc') {
    const { rid, method, params } = data;
    try {
      // 始终按发消息的页面路由：隐藏页面上未完成的请求不能错发给当前页的后端
      const result = await window.toolkit.invoke(sourceId, method, params || {});
      sourceWin.postMessage({ type: 'toolkit:rpc:result', rid, ok: true, result }, '*');
    } catch (error) {
      sourceWin.postMessage(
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

  if (data.type === 'toolkit:shell') {
    const { rid, method, params } = data;
    const handler = shellApi[method];
    if (!handler) {
      sourceWin.postMessage(
        { type: 'toolkit:shell:result', rid, ok: false, error: { message: `未授权的 shell 方法: ${method}` } },
        '*',
      );
      return;
    }
    try {
      const result = await handler(params || {});
      sourceWin.postMessage({ type: 'toolkit:shell:result', rid, ok: true, result }, '*');
    } catch (error) {
      sourceWin.postMessage(
        { type: 'toolkit:shell:result', rid, ok: false, error: { message: error.message || String(error) } },
        '*',
      );
    }
  }
});

/* ---------------- 进程状态（只用于导航点与主页徽标，不显示文本） ---------------- */

function pushStatusToFrame() {
  broadcastToFrames({
    type: 'toolkit:status',
    procs: [...state.procs.entries()].map(([toolId, proc]) => ({ toolId, ...proc })),
  });
}

function applyStatus(payload) {
  if (!payload || !payload.toolId) return;
  state.procs.set(payload.toolId, { state: payload.state, pid: payload.pid || null });
  updateNavDot(payload.toolId, payload.state);
  pushStatusToFrame();
}

/* ---------------- 设置 ---------------- */

async function loadSettings() {
  const result = await window.toolkit.settings.get();
  state.settings = result.data;
  applyTheme(result.data.appearance?.theme || 'dark');
  applyDebugMode(result.data.debug?.enabled === true);
  return result;
}

function subscribeSettings() {
  window.toolkit.onSettingsChanged((message) => {
    if (!message || !message.payload) return;
    if (message.payload.appearance) {
      state.settings = { ...(state.settings || {}), ...message.payload };
      applyTheme(message.payload.appearance.theme);
    }
    if (message.type === 'debug-mode') applyDebugMode(message.payload.enabled === true);
    broadcastToFrames({ type: 'toolkit:settings', data: message.payload });
  });
}

/* ---------------- 启动加载页 ---------------- */

const bootUi = {
  root: document.getElementById('boot-screen'),
  version: document.getElementById('boot-version'),
  progress: document.getElementById('boot-progress'),
  status: document.getElementById('boot-status'),
  detail: document.getElementById('boot-detail'),
  retry: document.getElementById('boot-retry'),
  retryAction: null,
};

/** 切加载页状态：loading 转圈等后端；error 展示原因与重试按钮。 */
function setBootState(state, text, detail) {
  if (!bootUi.root) return;
  bootUi.root.dataset.bootState = state;
  if (bootUi.status) bootUi.status.textContent = text;
  if (bootUi.detail) {
    bootUi.detail.textContent = detail || '';
    bootUi.detail.hidden = !detail;
  }
  if (bootUi.progress) bootUi.progress.hidden = state === 'error';
  if (bootUi.retry) {
    bootUi.retry.hidden = state !== 'error';
    bootUi.retry.disabled = false;
  }
}

if (bootUi.retry) {
  bootUi.retry.addEventListener('click', () => {
    if (bootUi.retryAction) bootUi.retryAction();
  });
}

/**
 * 启动门控：等主进程把常驻系统服务握手起来。
 * 失败就停在加载页展示原因，点「重试」重新发起，成功后才 resolve。
 */
function waitForBackend() {
  return new Promise((resolve) => {
    const attempt = async () => {
      setBootState('loading', '正在启动系统服务…');
      if (bootUi.retry) bootUi.retry.disabled = true;
      try {
        await window.toolkit.backendReady();
        bootUi.retryAction = null;
        setBootState('loading', '系统服务已就绪，正在进入…');
        resolve(true);
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        setBootState('error', '系统服务启动失败', message);
        bootUi.retryAction = attempt;
      }
    };
    attempt();
  });
}

/** 淡出加载页露出外壳；淡出结束（含禁用动效的兜底）后 resolve。 */
function dismissBootScreen() {
  return new Promise((resolve) => {
    const root = bootUi.root;
    if (!root) {
      resolve();
      return;
    }
    let settled = false;
    const onEnd = (event) => {
      if (event.target === root && event.propertyName === 'opacity') finish();
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(fallback);
      root.removeEventListener('transitionend', onEnd);
      root.hidden = true;
      resolve();
    };
    const fallback = setTimeout(finish, 520);
    root.addEventListener('transitionend', onEnd);
    root.classList.add('is-done');
  });
}

/* ---------------- 启动 ---------------- */

async function boot() {
  if (!window.toolkit) {
    setBootState('error', '预加载脚本未注入', '检查 webPreferences.preload');
    return;
  }

  let registry;
  try {
    registry = await window.toolkit.registry();
  } catch (error) {
    setBootState('error', '读取注册表失败', error && error.message ? error.message : String(error));
    return;
  }

  state.tools = registry.tools || [];
  state.pages = registry.pages || [];
  state.routes = registry.routes || {};
  state.version = registry.version || '';

  if (state.version) {
    document.title = `ZephyrLea Toolkit v${state.version}`;
    const brandVersion = document.getElementById('brand-version');
    if (brandVersion) brandVersion.textContent = `v${state.version}`;
    if (bootUi.version) bootUi.version.textContent = `v${state.version}`;
  }

  // 启动门控：等系统服务握手就绪后再读设置 / 渲染路由（主进程创建窗口时已同步预热）
  await waitForBackend();

  // 侧栏入场的交错动画只在首次渲染时播一次：之后（如切换调试模式）重绘菜单不再重播
  document.documentElement.classList.add('shell-enter');
  window.setTimeout(() => document.documentElement.classList.remove('shell-enter'), 1400);

  renderNav();

  if (!Object.keys(state.routes).length) {
    await dismissBootScreen();
    showPlaceholder('注册表为空，在 src/main/registry.js 中追加条目');
    return;
  }

  window.toolkit.onStatus(applyStatus);
  refreshProcStates();
  window.toolkit.onNotification((payload) => {
    if (!payload || !payload.toolId) return;
    const frame = state.frames.get(payload.toolId);
    frame?.contentWindow?.postMessage(
      { type: 'toolkit:notification', method: payload.method, params: payload.params },
      '*',
    );
  });
  // 调试控制台发来的导航 / 重载指令
  window.toolkit.onDebugNavigate((payload) => {
    if (payload && payload.id) selectPage(payload.id);
  });
  window.toolkit.onDebugReload(() => {
    const frame = activeFrame();
    if (frame) frame.src = frame.src;
  });
  subscribeSettings();

  let startId = 'home';
  try {
    const loaded = await loadSettings();
    if (loaded.data?.startup?.restoreLastPage && loaded.data.startup.lastPage) {
      startId = loaded.data.startup.lastPage;
    }
  } catch (error) {
    console.error('[shell] 设置读取失败，使用默认外观', error);
  }

  if (!state.routes[startId]) {
    startId = state.pages.find((page) => page.id === 'home')?.id || state.tools[0]?.id;
  }
  if (startId) selectPage(startId);

  // 首页已挂上且后端就绪：淡出加载页露出外壳，之后才算启动结束
  // （供自动化（截图/冒烟）判断"启动流程已结束，路由已确定"）
  await dismissBootScreen();
  document.documentElement.dataset.debug = String(state.debug);
  document.documentElement.dataset.booted = '1';
}

window.WindowChrome.init();

boot();
