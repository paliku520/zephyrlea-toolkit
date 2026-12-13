'use strict';

const els = {
  grid: document.getElementById('grid'),
  sub: document.getElementById('hero-sub'),
  runtime: document.getElementById('runtime'),
  btnSettings: document.getElementById('btn-settings'),
};

const state = { procs: new Map() };

function procFor(toolId) {
  return state.procs.get(toolId) || null;
}

function stateLabel(proc) {
  if (!proc) return '未启动';
  if (proc.state === 'ready') return '运行中';
  if (proc.state === 'starting') return '启动中';
  if (proc.state === 'failed') return '启动失败';
  if (proc.state === 'stopped') return '已停止';
  return proc.state;
}

function renderCards(tools) {
  els.grid.textContent = '';

  if (!tools.length) {
    const note = document.createElement('div');
    note.className = 'empty-note';
    note.textContent = '注册表里还没有工具，去 src/main/registry.js 里加一条。';
    els.grid.appendChild(note);
    return;
  }

  for (const tool of tools) {
    const card = document.createElement('button');
    card.className = 'tool-card';
    card.type = 'button';
    card.dataset.toolId = tool.id;
    card.title = tool.description || tool.name;

    const top = document.createElement('div');
    top.className = 'tool-top';

    const icon = document.createElement('span');
    icon.className = 'tool-icon';
    icon.textContent = tool.icon || '•';

    const name = document.createElement('span');
    name.className = 'tool-name';
    name.textContent = tool.name;

    top.append(icon, name);

    const desc = document.createElement('span');
    desc.className = 'tool-desc';
    desc.textContent = tool.description || '';

    const foot = document.createElement('span');
    foot.className = 'tool-foot';
    const dot = document.createElement('span');
    dot.className = 'state-dot';
    dot.dataset.role = 'dot';
    const label = document.createElement('span');
    label.dataset.role = 'label';
    label.textContent = '未启动';
    foot.append(dot, label);

    card.append(top, desc, foot);
    card.addEventListener('click', () => {
      window.ToolBridge.shell('app.open', { id: tool.id }).catch((error) => {
        els.sub.textContent = `打开 ${tool.name} 失败：${error.message}`;
      });
    });

    els.grid.appendChild(card);
  }

  syncCards();
}

function syncCards() {
  for (const card of els.grid.querySelectorAll('.tool-card')) {
    const proc = procFor(card.dataset.toolId);
    const dot = card.querySelector('[data-role="dot"]');
    const label = card.querySelector('[data-role="label"]');
    if (!dot || !label) continue;

    dot.className = 'state-dot' + (proc && proc.state === 'ready' ? ' running' : proc && proc.state === 'failed' ? ' failed' : '');
    label.textContent = stateLabel(proc);
  }
}

function renderRuntime(info) {
  els.runtime.textContent = '';
  const py = info.python || {};
  const rows = [
    ['Electron', info.electron || '—'],
    ['Node', info.node || '—'],
    ['平台', info.platform || '—'],
    ['Python', py.ok === false ? `不可用（${py.error || py.command}）` : `${py.version || '?'} · ${py.source}`],
    ['解释器', py.command || '—'],
    ['数据目录', info.paths?.dataDir || '—'],
    ['配置文件', info.paths?.settingFile || '—'],
  ];

  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    els.runtime.append(dt, dd);
  }
}

async function load() {
  try {
    const [tools, runtime, status] = await Promise.all([
      window.ToolBridge.shell('app.tools'),
      window.ToolBridge.shell('app.runtime'),
      window.ToolBridge.shell('app.status'),
    ]);

    applyStatus(status.procs || []);
    renderCards(tools || []);
    renderRuntime(runtime || {});

    const py = runtime?.python;
    els.sub.textContent = `${(tools || []).length} 个工具 · Python ${py?.version || '?'}（${py?.source || '?'}）· 点击卡片进入`;
  } catch (error) {
    els.sub.textContent = `载入失败：${error.message}`;
  }
}

function applyStatus(list) {
  state.procs = new Map(list.map((proc) => [proc.toolId, proc]));
  syncCards();
}

window.ToolBridge.onStatus(applyStatus);

els.btnSettings.addEventListener('click', () => {
  window.ToolBridge.shell('app.open', { id: 'settings' }).catch(() => {});
});

window.ToolBridge.ready.then((tool) => {
  if (tool && tool.name) document.title = tool.name;
});

load();
