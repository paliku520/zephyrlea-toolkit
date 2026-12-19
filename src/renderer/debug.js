'use strict';

/**
 * 调试控制台：主窗口里不显示的调试信息都集中到这里。
 *
 * 数据来源：
 *   - 主进程日志 / Python stderr      → debug:log 事件
 *   - 进程状态                        → toolkit:status
 *   - 运行时、路径、设置、页面清单    → debug:info / debug:pages
 */

const MAX_LINES = 1500;

const state = {
  entries: [],
  level: 'all',
  search: '',
  paused: false,
  pending: [],
  autoscroll: true,
  procs: [],
  tools: [],
  pages: [],
};

const els = {
  meta: document.getElementById('meta-hint'),
  logs: document.getElementById('logs'),
  levels: document.getElementById('levels'),
  search: document.getElementById('search'),
  autoscroll: document.getElementById('autoscroll'),
  procs: document.getElementById('procs'),
  paths: document.getElementById('paths'),
  pages: document.getElementById('pages'),
  btnReload: document.getElementById('btn-reload'),
  btnRestartAll: document.getElementById('btn-restart-all'),
  btnClear: document.getElementById('btn-clear'),
  btnPause: document.getElementById('btn-pause'),
};

/* ---------------- 日志渲染 ---------------- */

function normalizeLevel(level) {
  const value = String(level || 'info').toLowerCase();
  if (value === 'warning') return 'warn';
  if (value === 'critical') return 'error';
  return value;
}

function levelVisible(level) {
  if (state.level === 'all') return true;
  const normalized = normalizeLevel(level);
  if (state.level === 'warn') return normalized === 'warn' || normalized === 'error';
  return normalized === state.level;
}

function searchVisible(entry) {
  if (!state.search) return true;
  const haystack = `${entry.time || ''} ${entry.source || ''} ${entry.message || ''}`.toLowerCase();
  return haystack.includes(state.search);
}

function makeRow(entry) {
  const row = document.createElement('div');
  row.className = `logline level-${normalizeLevel(entry.level)}`;

  const time = document.createElement('span');
  time.className = 't';
  time.textContent = entry.time || '';

  const source = document.createElement('span');
  source.className = 's';
  source.textContent = entry.source || '';
  source.title = entry.source || '';

  const level = document.createElement('span');
  level.className = 'l';
  level.textContent = String(entry.level || 'info').toUpperCase();

  const message = document.createElement('span');
  message.className = 'm';
  message.textContent = entry.message ?? '';

  row.append(time, source, level, message);
  return row;
}

function scrollToBottom() {
  if (!state.autoscroll) return;
  els.logs.scrollTop = els.logs.scrollHeight;
}

function visible(entry) {
  return levelVisible(entry.level) && searchVisible(entry);
}

function appendEntry(entry) {
  state.entries.push(entry);
  if (state.entries.length > MAX_LINES) {
    state.entries.splice(0, state.entries.length - MAX_LINES);
    renderAll();
    return;
  }
  if (!visible(entry)) return;
  els.logs.appendChild(makeRow(entry));
  scrollToBottom();
}

function renderAll() {
  const fragment = document.createDocumentFragment();
  for (const entry of state.entries) {
    if (visible(entry)) fragment.appendChild(makeRow(entry));
  }
  els.logs.textContent = '';
  els.logs.appendChild(fragment);
  scrollToBottom();
}

/* ---------------- 右侧面板 ---------------- */

function renderProcesses() {
  els.procs.textContent = '';

  if (!state.procs.length) {
    const note = document.createElement('div');
    note.className = 'bar-hint';
    note.textContent = '暂无运行中的后端进程';
    els.procs.appendChild(note);
    return;
  }

  for (const proc of state.procs) {
    const row = document.createElement('div');
    row.className = 'proc';

    const dot = document.createElement('span');
    dot.className = 'dot' + (proc.state === 'ready' ? ' ready' : proc.state === 'failed' ? ' failed' : '');

    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = proc.toolId;

    // 生命周期提示：常驻 / 用后即退 / 空闲多久释放（静态说明，不倒计时）
    const tag = document.createElement('span');
    tag.className = 'tag' + (proc.lifecycle === 'persistent' ? ' pinned' : '');
    if (proc.lifecycle === 'persistent') {
      tag.textContent = '常驻';
    } else if (proc.lifecycle === 'once') {
      tag.textContent = '用后即退';
    } else if (proc.idleTimeoutMs === 0) {
      tag.textContent = '用后即退';
      tag.title = '设置里的空闲释放为「立即退出」，每次调用结束就关闭进程';
    } else if (proc.idleTimeoutMs > 0) {
      tag.textContent = `空闲 ${Math.round(proc.idleTimeoutMs / 60_000)} 分钟释放`;
      if (typeof proc.releaseInMs === 'number') {
        tag.title = `当前已空闲 ${Math.round((proc.idleMs || 0) / 1000)}s，约 ${Math.ceil(proc.releaseInMs / 1000)}s 后释放`;
      }
    } else if (proc.lifecycle === 'idle') {
      tag.textContent = '空闲释放已关闭';
    } else {
      tag.remove(); // lifecycle 未知（status 推送的新条目），等下次刷新补齐
    }

    const pid = document.createElement('span');
    pid.className = 'pid';
    pid.textContent = proc.pid ? `#${proc.pid}` : '—';

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '重启';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await window.toolkit.restartTool(proc.toolId);
      } catch (error) {
        appendEntry({ time: '', level: 'error', source: 'debug', message: `重启 ${proc.toolId} 失败：${error.message}` });
      } finally {
        button.disabled = false;
        refreshInfo();
      }
    });

    row.append(dot, name);
    if (tag.textContent) row.append(tag);
    row.append(pid, button);
    els.procs.appendChild(row);
  }
}

function makePathItem(label, value, which) {
  const row = document.createElement('div');
  row.className = 'path-item';

  const labelEl = document.createElement('span');
  labelEl.className = 'label';
  labelEl.textContent = label;

  const valueEl = document.createElement('span');
  valueEl.className = 'value';
  valueEl.textContent = value || '—';
  valueEl.title = value || '';

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.textContent = '打开';
  openBtn.addEventListener('click', () => window.toolkit.debug.openPath(which).catch(() => {}));

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.textContent = '复制';
  copyBtn.addEventListener('click', () => {
    window.toolkit.debug.copy(value || '').catch(() => {});
    copyBtn.textContent = '已复制';
    setTimeout(() => {
      copyBtn.textContent = '复制';
    }, 1200);
  });

  row.append(labelEl, valueEl, openBtn, copyBtn);
  return row;
}

function renderPaths(paths) {
  els.paths.textContent = '';
  els.paths.append(
    makePathItem('日志', paths.logFile, 'logFile'),
    makePathItem('日志目录', paths.logDir, 'logDir'),
    makePathItem('配置', paths.settingFile, 'settingFile'),
    makePathItem('数据目录', paths.dataDir, 'dataDir'),
  );
}

function renderPages() {
  els.pages.textContent = '';

  const addItem = (entry) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'page-item';
    button.textContent = entry.name;
    button.title = `${entry.id} · ${entry.description || ''}`;
    button.addEventListener('click', () => window.toolkit.debug.navigate(entry.id).catch(() => {}));
    els.pages.appendChild(button);
  };

  for (const page of state.pages) addItem(page);
  for (const tool of state.tools) addItem(tool);
}

/* ---------------- 数据加载 ---------------- */

async function refreshInfo() {
  try {
    const [info, pages] = await Promise.all([window.toolkit.debug.info(), window.toolkit.debug.pages()]);

    state.tools = pages.tools || [];
    state.pages = pages.pages || [];
    state.procs = info.processes || [];

    const py = info.runtime?.python || {};
    const backendMode = py.mode === 'backend';
    els.meta.textContent = [
      `v${info.version || '?'}`,
      `Electron ${info.runtime?.electron || '?'}`,
      `${backendMode ? '后端' : 'Python'} ${py.ok === false ? '不可用' : py.version || '?'}（${py.source || '?'}）`,
      `日志 ${(info.paths?.logFile || '').split(/[\\/]/).pop()}`,
    ].join(' · ');

    renderProcesses();
    renderPaths(info.paths || {});
    renderPages();
  } catch (error) {
    els.meta.textContent = `读取调试信息失败：${error.message}`;
  }
}

async function applyTheme() {
  try {
    const loaded = await window.toolkit.settings.get();
    const theme = loaded.data?.appearance?.theme;
    const resolved =
      theme === 'system'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
        : theme === 'light'
          ? 'light'
          : 'dark';
    document.documentElement.dataset.theme = resolved;
  } catch {
    /* 主题读取失败就沿用默认深色 */
  }
}

/* ---------------- 交互 ---------------- */

els.levels.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-level]');
  if (!button) return;
  state.level = button.dataset.level;
  for (const item of els.levels.querySelectorAll('button')) item.classList.toggle('active', item === button);
  renderAll();
});

els.search.addEventListener('input', () => {
  state.search = els.search.value.trim().toLowerCase();
  renderAll();
});

els.autoscroll.addEventListener('change', () => {
  state.autoscroll = els.autoscroll.checked;
  scrollToBottom();
});

els.btnPause.addEventListener('click', () => {
  state.paused = !state.paused;
  els.btnPause.textContent = state.paused ? '继续' : '暂停';
  els.btnPause.classList.toggle('active', state.paused);

  if (!state.paused && state.pending.length) {
    const pending = state.pending;
    state.pending = [];
    for (const entry of pending) appendEntry(entry);
  }
});

els.btnClear.addEventListener('click', () => {
  state.entries = [];
  state.pending = [];
  els.logs.textContent = '';
  window.toolkit.debug.clear().catch(() => {});
});

els.btnReload.addEventListener('click', () => window.toolkit.debug.reload().catch(() => {}));

els.btnRestartAll.addEventListener('click', async () => {
  els.btnRestartAll.disabled = true;
  try {
    const result = await window.toolkit.restartAll();
    appendEntry({
      time: '',
      level: 'info',
      source: 'debug',
      message: `已停止 ${(result.restarted || []).length} 个后端进程，下次调用会自动重启`,
    });
    await refreshInfo();
  } catch (error) {
    appendEntry({ time: '', level: 'error', source: 'debug', message: `重启失败：${error.message}` });
  } finally {
    els.btnRestartAll.disabled = false;
  }
});

/* ---------------- 订阅 ---------------- */

window.toolkit.debug.onLog((entry) => {
  if (!entry) return;
  if (state.paused) {
    state.pending.push(entry);
    if (state.pending.length > MAX_LINES) state.pending.shift();
    return;
  }
  appendEntry(entry);
});

window.toolkit.onStatus((payload) => {
  if (!payload || !payload.toolId) return;
  const index = state.procs.findIndex((proc) => proc.toolId === payload.toolId);
  if (index >= 0) state.procs[index] = { ...state.procs[index], state: payload.state, pid: payload.pid || null };
  else state.procs.push({ toolId: payload.toolId, state: payload.state, pid: payload.pid || null });
  renderProcesses();
});

window.toolkit.onSettingsChanged((message) => {
  if (message && message.payload && message.payload.appearance) applyTheme();
});

/* ---------------- 启动 ---------------- */

async function boot() {
  await applyTheme();

  try {
    const history = await window.toolkit.debug.history();
    for (const entry of history.lines || []) state.entries.push(entry);
    renderAll();
  } catch (error) {
    appendEntry({ time: '', level: 'error', source: 'debug', message: `读取历史日志失败：${error.message}` });
  }

  await refreshInfo();
  setInterval(refreshInfo, 5000);
}

boot();

window.WindowChrome.init();
