'use strict';

/**
 * 设置页：只负责收集输入与渲染结果，读写全部交给
 * 外壳 → 主进程 → Python 系统服务（data/setting.json）。
 */

const els = {
  saveState: document.getElementById('save-state'),
  configPath: document.getElementById('config-path'),
  configMeta: document.getElementById('config-meta'),
  advancedToggle: document.getElementById('advanced-toggle'),
  advancedBody: document.getElementById('advanced-body'),
  advancedGroups: [...document.querySelectorAll('.advanced-body .ui-collapse')],
  themeSeg: document.getElementById('theme-seg'),
  rememberWindow: document.getElementById('rememberWindow'),
  singleInstance: document.getElementById('singleInstance'),
  restoreLastPage: document.getElementById('restoreLastPage'),
  runtimeKv: document.getElementById('runtime-kv'),
  runtimeFoot: document.getElementById('runtime-foot'),
  idleRelease: document.getElementById('idle-release'),
  debugEnabled: document.getElementById('debugEnabled'),
  debugFoot: document.getElementById('debug-foot'),
  btnDebug: document.getElementById('btn-debug'),
  btnReset: document.getElementById('btn-reset'),
  btnProbe: document.getElementById('btn-probe'),
  btnRestart: document.getElementById('btn-restart'),
  logsMeta: document.getElementById('logs-meta'),
  logsFoot: document.getElementById('logs-foot'),
  btnCleanLogs: document.getElementById('btn-clean-logs'),
};

let settings = null;
let resetArmed = false;
let idleSelect = null;
let cleanArmed = false;
let cleanTimer = null;

/** 空闲释放下拉：换成自绘组件（原生 <select> 的弹层在 Windows 上不跟随主题）。 */
function initIdleSelect() {
  idleSelect = window.UiSelect.create(els.idleRelease, {
    value: '5',
    options: [
      { value: '0', label: '立即退出' },
      { value: '1', label: '1 分钟' },
      { value: '5', label: '5 分钟' },
      { value: '15', label: '15 分钟' },
      { value: '30', label: '30 分钟' },
    ],
    onChange: (value) => {
      const idleReleaseMinutes = Number(value);
      save({ runtime: { idleReleaseMinutes } }).catch(() => {
        if (settings) render(settings); // 保存失败就回滚到上一次成功的值
      });
    },
  });
}

function setSaveState(text, kind = '') {
  els.saveState.textContent = text;
  els.saveState.className = 'save-state' + (kind ? ' ' + kind : '');
}

function renderTheme(theme) {
  for (const button of els.themeSeg.querySelectorAll('button')) {
    button.classList.toggle('active', button.dataset.value === theme);
  }
}

function render(data) {
  settings = data;
  renderTheme(data.appearance?.theme || 'dark');
  els.rememberWindow.checked = data.startup?.rememberWindow !== false;
  els.singleInstance.checked = data.startup?.singleInstance !== false;
  els.restoreLastPage.checked = Boolean(data.startup?.restoreLastPage);
  if (data.runtime && idleSelect) idleSelect.setValue(String(data.runtime.idleReleaseMinutes ?? 5));
  if (data.debug) els.debugEnabled.checked = data.debug.enabled === true;
  renderDebugFoot(els.debugEnabled.checked);
}

function renderDebugFoot(enabled) {
  els.debugFoot.textContent = enabled
    ? '调试模式已开启，可打开控制台或按 Ctrl+Shift+D'
    : '调试模式未开启';
  els.btnDebug.disabled = !enabled;
}

function renderConfigMeta(result) {
  if (result?.path) {
    els.configPath.textContent = result.path;
    els.configPath.title = result.path;
  }
  const file = result?.file;
  if (!file) return;

  if (!file.exists) {
    els.configMeta.textContent = '当前使用默认配置，尚未生成文件；改动任意一项即会创建。';
    return;
  }
  els.configMeta.textContent = `文件 ${file.size} 字节 · 最后修改 ${file.modifiedAt}${result.corrupt ? ' · 读取时发现异常已回退默认值' : ''}`;
}

async function save(patch, { silent = false } = {}) {
  if (!silent) setSaveState('保存中…', 'saving');
  try {
    const result = await window.ToolBridge.shell('app.settings.set', { patch });
    render(result.data);
    renderConfigMeta(result);
    setSaveState(`已保存 ${(result.savedAt || '').slice(11)}`, 'ok');
    return result;
  } catch (error) {
    setSaveState(`保存失败：${error.message}`, 'err');
    throw error;
  }
}

/* ---------------- 高级设置折叠 ---------------- */

function initAdvancedGroups() {
  // 二级折叠：各分组默认收起、互相独立，不记忆状态
  for (const group of els.advancedGroups) {
    window.UiCollapse.create(group, { open: false });
  }
}

function setAdvancedOpen(open) {
  els.advancedBody.hidden = !open;
  els.advancedToggle.setAttribute('aria-expanded', String(open));
  if (open) loadLogs();
}

els.advancedToggle.addEventListener('click', () => {
  setAdvancedOpen(els.advancedBody.hidden);
});

/* ---------------- 外观 ---------------- */

els.themeSeg.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-value]');
  if (!button) return;
  const theme = button.dataset.value;
  renderTheme(theme);
  save({ appearance: { theme } }).catch(() => {});
});

/* ---------------- 启动行为 ---------------- */

els.rememberWindow.addEventListener('change', () => {
  save({ startup: { rememberWindow: els.rememberWindow.checked } }).catch(() => {});
});

els.singleInstance.addEventListener('change', () => {
  save({ startup: { singleInstance: els.singleInstance.checked } }).catch(() => {});
});

els.restoreLastPage.addEventListener('change', () => {
  save({ startup: { restoreLastPage: els.restoreLastPage.checked } }).catch(() => {});
});

/* ---------------- 调试 ---------------- */

els.debugEnabled.addEventListener('change', async () => {
  const enabled = els.debugEnabled.checked;
  try {
    const result = await window.ToolBridge.shell('app.setDebug', { enabled });
    renderDebugFoot(result.enabled);
    setSaveState(result.enabled ? '调试模式已开启（仅本次运行）' : '调试模式已关闭', 'ok');
  } catch (error) {
    els.debugEnabled.checked = !enabled;
    renderDebugFoot(!enabled);
    setSaveState(`切换失败：${error.message}`, 'err');
  }
});

els.btnDebug.addEventListener('click', async () => {
  try {
    await window.ToolBridge.shell('app.openDebug');
    els.debugFoot.textContent = '控制台已打开（Ctrl+Shift+D 可关闭）';
  } catch (error) {
    els.debugFoot.textContent = `打开失败：${error.message}`;
    window.ToolBridge.toast('error', '打开调试控制台失败', error.message).catch(() => {});
  }
});

/* ---------------- 运行时 ---------------- */

async function loadRuntime() {
  els.runtimeKv.textContent = '';
  els.runtimeFoot.textContent = '探测中…';

  const info = await window.ToolBridge.shell('app.runtime');
  const py = info.python || {};
  const backendMode = py.mode === 'backend';
  const rows = [
    ['应用版本', info.version ? `v${info.version}` : '—'],
    ['Electron', info.electron || '—'],
    ['Node', info.node || '—'],
    ['Electron 平台', info.platform || '—'],
    [backendMode ? '后端版本' : 'Python 版本', py.ok === false ? `不可用（${py.error || py.command}）` : py.version || '?'],
    [backendMode ? '后端来源' : '解释器来源', py.source || '—'],
    [backendMode ? '后端路径' : '解释器路径', py.command || '—'],
    ['数据目录', info.paths?.dataDir || '—'],
    ['配置文件', info.paths?.settingFile || '—'],
    ['运行中的后端', String((info.processes || []).length)],
  ];

  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    els.runtimeKv.append(dt, dd);
  }

  els.runtimeFoot.textContent = `探测完成 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
}

els.btnProbe.addEventListener('click', () => {
  loadRuntime().catch((error) => {
    els.runtimeFoot.textContent = `探测失败：${error.message}`;
  });
});

els.btnRestart.addEventListener('click', async () => {
  els.btnRestart.disabled = true;
  els.runtimeFoot.textContent = '正在重启全部后端进程…';
  try {
    const result = await window.ToolBridge.shell('app.restartAll');
    els.runtimeFoot.textContent = `已停止 ${(result.restarted || []).length} 个进程，下次调用会自动重启`;
    window.ToolBridge.toast('info', '已停止全部后端', `共 ${(result.restarted || []).length} 个进程，下次调用时自动拉起`).catch(() => {});
    await loadRuntime();
  } catch (error) {
    els.runtimeFoot.textContent = `重启失败：${error.message}`;
    window.ToolBridge.toast('error', '重启全部后端失败', error.message).catch(() => {});
  } finally {
    els.btnRestart.disabled = false;
  }
});

/* ---------------- 日志清理（后端 logs.stats / logs.clean，二次点击确认） ---------------- */

function resetCleanButton() {
  cleanArmed = false;
  els.btnCleanLogs.textContent = '清理日志文件';
  els.btnCleanLogs.classList.remove('danger');
}

function renderLogStats(stats) {
  if (!stats) return;
  const canClean = Number(stats.cleanableFiles) > 0;

  if (!stats.files) {
    els.logsMeta.textContent = '暂无日志文件';
  } else if (!canClean) {
    els.logsMeta.textContent = `共 ${stats.files} 个日志文件 · ${stats.totalText}（仅剩当前会话日志，暂无可清理的历史文件）`;
  } else {
    const kept = stats.current ? `当前日志 ${stats.current.name} 保留` : '当前会话未写日志';
    els.logsMeta.textContent = `共 ${stats.files} 个日志文件 · ${stats.totalText}；可清理 ${stats.cleanableFiles} 个历史日志（${stats.cleanableText}），${kept}`;
  }
  els.logsMeta.title = stats.dir || '';
  if (!cleanArmed) els.btnCleanLogs.disabled = !canClean;
}

async function loadLogs() {
  try {
    const stats = await window.ToolBridge.shell('app.logs.stats');
    renderLogStats(stats);
    return stats;
  } catch (error) {
    els.logsMeta.textContent = `读取日志统计失败：${error.message}`;
    return null;
  }
}

els.btnCleanLogs.addEventListener('click', async () => {
  if (els.btnCleanLogs.disabled) return;

  if (!cleanArmed) {
    cleanArmed = true;
    els.btnCleanLogs.textContent = '再次点击确认清理';
    els.btnCleanLogs.classList.add('danger');
    els.logsFoot.textContent = '只删除历史日志，当前会话日志保留';
    clearTimeout(cleanTimer);
    cleanTimer = setTimeout(() => {
      resetCleanButton();
      els.logsFoot.textContent = '';
    }, 3200);
    return;
  }

  clearTimeout(cleanTimer);
  resetCleanButton();
  els.btnCleanLogs.disabled = true;
  els.logsFoot.textContent = '正在清理日志…';
  try {
    const result = await window.ToolBridge.shell('app.logs.clean');
    const failed = (result.failed || []).length;
    const kept = result.kept ? `；保留当前日志 ${result.kept}` : '';
    els.logsFoot.textContent = failed
      ? `已清理 ${result.removed} 个文件（释放 ${result.freedText}），另有 ${failed} 个未能删除`
      : `已清理 ${result.removed} 个文件，释放 ${result.freedText}${kept}`;
    if (failed) {
      window.ToolBridge.toast('warning', '部分日志未能删除', `已清理 ${result.removed} 个文件，${failed} 个被占用或不可写`).catch(() => {});
    } else {
      window.ToolBridge.toast('success', '日志清理完成', `已清理 ${result.removed} 个历史文件，释放 ${result.freedText}`).catch(() => {});
    }
    renderLogStats(result.stats);
  } catch (error) {
    els.logsFoot.textContent = `清理失败：${error.message}`;
    window.ToolBridge.toast('error', '日志清理失败', error.message).catch(() => {});
    await loadLogs();
  }
});

/* ---------------- 恢复默认（两次确认，避免误触） ---------------- */

els.btnReset.addEventListener('click', async () => {
  if (!resetArmed) {
    resetArmed = true;
    els.btnReset.textContent = '再次点击确认';
    els.btnReset.classList.add('danger');
    setTimeout(() => {
      resetArmed = false;
      els.btnReset.textContent = '恢复默认';
      els.btnReset.classList.remove('danger');
    }, 3200);
    return;
  }

  resetArmed = false;
  els.btnReset.textContent = '恢复默认';
  els.btnReset.classList.remove('danger');

  setSaveState('正在恢复默认…', 'saving');
  try {
    const result = await window.ToolBridge.shell('app.settings.reset');
    render(result.data);
    renderConfigMeta(result);
    setSaveState(`已恢复默认 ${(result.savedAt || '').slice(11)}`, 'ok');
    window.ToolBridge.toast('success', '已恢复默认设置', '外观、启动行为与运行时配置已重置').catch(() => {});
  } catch (error) {
    setSaveState(`恢复失败：${error.message}`, 'err');
    window.ToolBridge.toast('error', '恢复默认失败', error.message).catch(() => {});
  }
});

/* ---------------- 启动 ---------------- */

initIdleSelect();
initAdvancedGroups();

async function boot() {
  try {
    const result = await window.ToolBridge.shell('app.settings.get');
    render(result.data);
    renderConfigMeta(result);
    setSaveState('已同步', '');
  } catch (error) {
    setSaveState(`读取设置失败：${error.message}`, 'err');
  }

  loadRuntime().catch((error) => {
    els.runtimeFoot.textContent = `探测失败：${error.message}`;
  });

  loadLogs();
}

window.ToolBridge.ready.then((tool) => {
  if (tool && tool.name) document.title = tool.name;
});

window.ToolBridge.onTheme((theme) => {
  if (settings?.appearance) renderTheme(settings.appearance.theme || theme);
});

boot();
