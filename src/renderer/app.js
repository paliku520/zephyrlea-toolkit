'use strict';

/**
 * 渲染层外壳。
 *
 * 职责边界：只做「渲染 + 转发」。
 *   - 菜单来自主进程注册表，不在前端硬编码；
 *   - 工具页面的所有计算都通过 postMessage 转给主进程，再由主进程交给 Python；
 *   - 这里不做任何业务运算。
 */

const state = {
  tools: [],
  currentId: null,
  procs: new Map(), // toolId -> { state, pid }
};

const els = {
  nav: document.getElementById('tool-nav'),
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

function renderNav() {
  els.nav.textContent = '';

  for (const tool of state.tools) {
    const button = document.createElement('button');
    button.className = 'nav-item';
    button.type = 'button';
    button.dataset.toolId = tool.id;
    button.title = tool.description || tool.name;

    const icon = document.createElement('span');
    icon.className = 'nav-icon';
    icon.textContent = tool.icon || '•';

    const name = document.createElement('span');
    name.className = 'nav-name';
    name.textContent = tool.name;

    const dot = document.createElement('span');
    dot.className = 'nav-dot';
    dot.dataset.role = 'dot';

    button.append(icon, name, dot);
    button.addEventListener('click', () => selectTool(tool.id));
    els.nav.appendChild(button);
  }
}

function highlightNav(toolId) {
  for (const button of els.nav.querySelectorAll('.nav-item')) {
    button.classList.toggle('active', button.dataset.toolId === toolId);
  }
}

function updateNavDot(toolId, procState) {
  const button = els.nav.querySelector(`.nav-item[data-tool-id="${toolId}"]`);
  if (!button) return;
  const dot = button.querySelector('[data-role="dot"]');
  if (!dot) return;
  dot.className = 'nav-dot';
  if (procState === 'ready') dot.classList.add('running');
  if (procState === 'failed') dot.classList.add('failed');
}

/* ---------------- 工具切换 ---------------- */

function resolveToolUrl(tool) {
  // 工具页面在 <项目根>/tools/...，外壳在 <项目根>/src/renderer/，因此回退两级
  return new URL('../../' + tool.html, window.location.href).href;
}

function selectTool(toolId) {
  const tool = state.tools.find((item) => item.id === toolId);
  if (!tool) return;

  state.currentId = toolId;
  highlightNav(toolId);

  els.title.textContent = tool.name;
  els.desc.textContent = tool.description || '';
  els.placeholder.classList.remove('show');
  els.frame.src = resolveToolUrl(tool);
}

/* ---------------- iframe ↔ 主进程 桥接 ---------------- */

window.addEventListener('message', async (event) => {
  if (event.source !== els.frame.contentWindow) return;

  const data = event.data;
  if (!data || typeof data !== 'object') return;

  // 工具页面加载完成，索要自身上下文
  if (data.type === 'toolkit:hello') {
    const tool = state.tools.find((item) => item.id === state.currentId);
    if (!tool) return;
    els.frame.contentWindow.postMessage(
      {
        type: 'toolkit:init',
        tool: { id: tool.id, name: tool.name, description: tool.description || '' },
      },
      '*',
    );
    return;
  }

  // 工具页面发起 RPC：转发给主进程 → Python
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
  }
});

/* ---------------- 运行时与状态 ---------------- */

function renderRuntime(info) {
  const py = info.python || {};
  const ok = py.ok !== false;
  const label = ok
    ? `Python ${py.version || '?'} · ${py.source}`
    : `Python 不可用：${py.error || py.command}`;

  els.runtime.innerHTML = '';
  const dot = document.createElement('span');
  dot.className = 'dot ' + (ok ? 'dot-ok' : 'dot-err');
  const text = document.createElement('span');
  text.textContent = label;
  els.runtime.append(dot, text);
  els.runtime.title = `${py.command || ''}\nElectron ${info.electron} · Node ${info.node} · ${info.platform}`;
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
    chip.addEventListener('click', () => restartTool(toolId));
    els.statusProcs.appendChild(chip);
  }
}

function applyStatus(payload) {
  if (!payload || !payload.toolId) return;
  state.procs.set(payload.toolId, { state: payload.state, pid: payload.pid || null });
  updateNavDot(payload.toolId, payload.state);
  renderProcChips();

  const running = [...state.procs.values()].filter((p) => p.state === 'ready').length;
  els.statusSummary.textContent = `${state.tools.length} 个工具 · ${running} 个后端进程运行中`;
}

async function restartTool(toolId) {
  try {
    els.statusSummary.textContent = `正在重启 ${toolId} 的 Python 进程…`;
    await window.toolkit.restartTool(toolId);
    if (toolId === state.currentId) els.frame.src = els.frame.src;
  } catch (error) {
    els.statusSummary.textContent = `重启失败：${error.message}`;
  }
}

/* ---------------- 启动 ---------------- */

async function boot() {
  if (!window.toolkit) {
    els.statusSummary.textContent = '预加载脚本未注入，检查 webPreferences.preload';
    return;
  }

  try {
    state.tools = await window.toolkit.listTools();
  } catch (error) {
    els.statusSummary.textContent = `读取注册表失败：${error.message}`;
    return;
  }

  renderNav();

  if (!state.tools.length) {
    els.placeholder.classList.add('show');
    els.title.textContent = '空注册表';
    els.desc.textContent = '在 src/main/registry.js 中追加工具条目';
    return;
  }

  window.toolkit.onStatus(applyStatus);
  window.toolkit.onLog((payload) => {
    if (!payload) return;
    els.statusSummary.textContent = `[${payload.toolId}] ${payload.line}`.slice(0, 160);
  });
  window.toolkit.onNotification((payload) => {
    if (!payload || payload.toolId !== state.currentId) return;
    els.frame.contentWindow?.postMessage(
      { type: 'toolkit:notification', method: payload.method, params: payload.params },
      '*',
    );
  });

  selectTool(state.tools[0].id);

  try {
    renderRuntime(await window.toolkit.runtime());
  } catch (error) {
    els.runtime.textContent = `运行时检测失败：${error.message}`;
  }

  els.statusSummary.textContent = `${state.tools.length} 个工具已就绪`;
}

els.btnReload.addEventListener('click', () => {
  els.frame.src = els.frame.src;
});

els.btnRestart.addEventListener('click', () => {
  if (state.currentId) restartTool(state.currentId);
});

boot();
