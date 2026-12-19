'use strict';

/** 允许打开的音频扩展名：既用于原生对话框筛选，也用于兜底校验。 */
const AUDIO_EXTENSIONS = ['wav', 'flac', 'ogg', 'oga', 'opus', 'mp3', 'aiff', 'aif', 'm4a'];

const els = {
  capability: document.getElementById('capability'),
  capabilityText: document.getElementById('capability-text'),
  importCard: document.getElementById('import-card'),
  importBody: document.getElementById('import-body'),
  importSummary: document.getElementById('import-summary'),
  importName: document.getElementById('import-name'),
  importSize: document.getElementById('import-size'),
  change: document.getElementById('change'),
  pick: document.getElementById('pick'),
  dropzone: document.getElementById('dropzone'),
  picked: document.getElementById('picked'),
  tempoMin: document.getElementById('tempo-min'),
  tempoMax: document.getElementById('tempo-max'),
  analyse: document.getElementById('analyse'),
  stamp: document.getElementById('stamp'),
  resultCard: document.getElementById('result-card'),
  bpm: document.getElementById('bpm'),
  conf: document.getElementById('conf'),
  confMeter: document.getElementById('conf-meter'),
  confBar: document.getElementById('conf-bar'),
  confHint: document.getElementById('conf-hint'),
  candidatesWrap: document.getElementById('candidates-wrap'),
  candidates: document.getElementById('candidates'),
  summary: document.getElementById('summary'),
  export: document.getElementById('export'),
  exportStamp: document.getElementById('export-stamp'),
  noticeCard: document.getElementById('notice-card'),
  notice: document.getElementById('notice'),
  noticeSummary: document.getElementById('notice-summary'),
};

const state = {
  path: null,
  ready: false,
  busy: false,
  result: null,
};

const engineSelect = window.UiSelect.create(document.getElementById('engine-host'), {
  options: [
    { value: 'tempogram', label: 'tempogram（默认）' },
    { value: 'peaks', label: 'peaks（5.x）' },
  ],
  value: 'tempogram',
});

const limitSelect = window.UiSelect.create(document.getElementById('limit-host'), {
  options: [
    { value: '240', label: '前 4 分钟（默认）' },
    { value: '120', label: '前 2 分钟' },
    { value: '60', label: '前 1 分钟' },
    { value: '3600', label: '整首（较慢）' },
  ],
  value: '240',
});

function paintStamp(target, text, tone) {
  target.textContent = text || '';
  target.classList.toggle('error', tone === 'error');
  target.classList.toggle('ok', tone === 'ok');
}

function setStamp(text, tone) {
  paintStamp(els.stamp, text, tone);
}

function setExportStamp(text, tone) {
  paintStamp(els.exportStamp, text, tone);
}

function setBusy(busy) {
  state.busy = busy;
  els.analyse.disabled = busy || !state.ready || !state.path;
  els.pick.disabled = busy;
  els.export.disabled = busy || !state.result;
  els.analyse.textContent = busy ? '分析中…' : '分析';
}

function resetResult() {
  els.resultCard.hidden = true;
  els.noticeCard.hidden = true;
  state.result = null;
  els.export.disabled = true;
  setExportStamp('');
}

function fillSummary(target, rows) {
  target.textContent = '';
  for (const row of rows) {
    const dt = document.createElement('dt');
    dt.textContent = row.label;
    const dd = document.createElement('dd');
    dd.textContent = row.value === null || row.value === undefined ? '—' : String(row.value);
    target.append(dt, dd);
  }
}

function renderCandidates(items) {
  els.candidates.textContent = '';
  if (!items.length) {
    els.candidatesWrap.hidden = true;
    return;
  }
  els.candidatesWrap.hidden = false;
  for (const item of items) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    // 库只给 "top/half/double/other"，other 不必重复写标签，直接显示数字更好读
    chip.textContent = item.relation === '其它候选' ? `${item.bpmText} BPM` : `${item.relation} · ${item.bpmText}`;
    if (item.relation === '半速' || item.relation === '倍速') chip.classList.add('strong');
    els.candidates.appendChild(chip);
  }
}

function renderReading(data) {
  const reading = data.reading;
  els.bpm.textContent = reading.bpmText;
  els.conf.textContent = reading.confidenceText;

  const percent = reading.confidencePercent;
  els.confMeter.hidden = percent === null || percent === undefined;
  els.confBar.style.width = percent ? `${percent}%` : '0%';
  els.confBar.dataset.level = percent === null || percent === undefined ? 'none' : percent >= 70 ? 'high' : 'low';
  els.confHint.textContent = reading.confidenceHint;

  renderCandidates(reading.candidates);

  const extra = [
    { label: '引擎（本次）', value: reading.engine },
    { label: '节拍范围', value: data.tempoRangeText },
    { label: '读数区间', value: `${reading.audioStartText} → ${reading.audioEndText}` },
    { label: '精确读数', value: reading.bpmExact },
  ];
  fillSummary(els.summary, [...(data.summary || []), ...extra]);

  els.noticeCard.hidden = true;
  els.resultCard.hidden = false;
}

function renderNotice(data) {
  els.resultCard.hidden = true;
  els.notice.textContent = data.notice;
  fillSummary(els.noticeSummary, data.summary || []);
  els.noticeCard.hidden = false;
}

/* ---------------- 文件：对话框与校验都走外壳的 files.* ---------------- */

/** 导入成功后把导入卡折成一行摘要（文件名 + 大小 + 更换按钮）。 */
function collapseImport(info) {
  els.importName.textContent = info.path;
  els.importName.title = info.path;
  els.importSize.textContent = info.sizeText || '';
  els.importSummary.hidden = false;
  els.importBody.hidden = true;
}

/** 展开拖放区（首次进入、点「更换音频」、或文件不可用时）。 */
function expandImport() {
  els.importSummary.hidden = true;
  els.importBody.hidden = false;
}

function applyFile(info) {
  if (!info) return;

  if (info.ok === false) {
    state.path = null;
    resetResult();
    expandImport();
    els.picked.textContent = info.reason || '这个文件用不了';
    setStamp(info.reason || '文件不可用', 'error');
    setBusy(false);
    return;
  }

  state.path = info.path;
  els.picked.textContent = `${info.path}（${info.sizeText}）`;
  els.picked.title = info.path;
  collapseImport(info);
  resetResult();
  setBusy(false);
  analyse();
}

async function openFile() {
  if (state.busy) return;
  setStamp('等待选择文件…');
  // 等对话框这段时间里，折叠状态先别变；用户取消就维持原样

  try {
    const info = await window.ToolBridge.shell('files.open', {
      title: '选择音频文件',
      extensions: AUDIO_EXTENSIONS,
    });
    if (info.canceled) {
      setStamp('已取消');
      return;
    }
    applyFile(info);
  } catch (error) {
    setStamp(`打开失败：${error.message}`, 'error');
  }
}

async function acceptDropped(file) {
  const path = file && file.path;
  if (!path) {
    setStamp('拿不到拖入文件的路径，请改用「选择音频文件」按钮', 'error');
    return;
  }

  setStamp('校验文件…');
  try {
    const info = await window.ToolBridge.shell('files.inspect', { path, extensions: AUDIO_EXTENSIONS });
    applyFile(info);
  } catch (error) {
    setStamp(`校验失败：${error.message}`, 'error');
  }
}

/* ---------------- 分析 ---------------- */

async function analyse() {
  if (!state.path || state.busy) return;

  const tempoMin = Number(els.tempoMin.value);
  const tempoMax = Number(els.tempoMax.value);

  resetResult();
  setBusy(true);
  setStamp('解码并计算中…');

  try {
    const data = await window.ToolBridge.call('bpm.analyze', {
      path: state.path,
      engine: engineSelect.getValue(),
      tempoMin,
      tempoMax,
      maxSeconds: Number(limitSelect.getValue()),
    });

    if (data.found) {
      renderReading(data);
      setStamp(`${data.file.name} 分析完成（由 Python 计算）`, 'ok');
    } else {
      renderNotice(data);
      setStamp('未检测到稳定节拍');
    }
    // 无读数也能导出（JSON 里会写明「未检测到」）
    state.result = data;
  } catch (error) {
    setStamp(`分析失败：${error.message}`, 'error');
    els.notice.textContent = error.message;
    els.noticeSummary.textContent = '';
    els.noticeCard.hidden = false;
    els.resultCard.hidden = true;
  } finally {
    setBusy(false);
  }
}

/* ---------------- 导出（保存框在主进程，写入在 Python） ---------------- */

async function exportJson() {
  if (!state.result || state.busy) return;

  const suggestedName = (state.result.export && state.result.export.suggestedName) || 'bpm.json';
  els.export.disabled = true;
  setExportStamp('等待保存位置…');

  try {
    const picked = await window.ToolBridge.shell('files.saveAs', {
      title: '导出 BPM 读数',
      suggestedName,
      extensions: ['json'],
    });
    if (picked.canceled) {
      setExportStamp('已取消');
      return;
    }

    const out = await window.ToolBridge.call('bpm.export', { path: picked.path });
    if (out.saved) setExportStamp(`已写入 ${out.result.path}（${out.result.bytesText}）`, 'ok');
    else setExportStamp('没有写入');
  } catch (error) {
    setExportStamp(`导出失败：${error.message}`, 'error');
  } finally {
    els.export.disabled = !state.result || state.busy;
  }
}

/* ---------------- 依赖探测 ---------------- */

async function loadCapabilities() {
  try {
    const info = await window.ToolBridge.call('bpm.capabilities', {});
    state.ready = Boolean(info.ready);
    els.capability.hidden = state.ready;
    if (!info.ready) {
      els.capabilityText.textContent = info.hint || '请先安装依赖，然后再打开本页。';
    }
    if (info.decoder === 'wave' && state.ready) {
      setStamp('未安装 soundfile，当前只能解码 WAV');
    }
  } catch (error) {
    state.ready = false;
    els.capability.hidden = false;
    els.capabilityText.textContent = `后端未响应：${error.message}`;
  } finally {
    setBusy(state.busy);
  }
}

/* ---------------- 事件 ---------------- */

els.pick.addEventListener('click', openFile);
els.analyse.addEventListener('click', analyse);
els.export.addEventListener('click', exportJson);

// 「更换音频」：先展开拖放区（取消对话框时保持展开，方便直接拖文件），再弹打开框
els.change.addEventListener('click', () => {
  expandImport();
  openFile();
});

for (const el of [els.tempoMin, els.tempoMax]) {
  el.addEventListener('change', () => {
    el.value = String(Math.min(400, Math.max(20, Number(el.value) || (el === els.tempoMin ? 90 : 180))));
  });
}

// 拖放挂在整张导入卡上：折叠成一行摘要后照样能直接拖文件进来
els.importCard.addEventListener('dragover', (event) => {
  event.preventDefault();
  els.importCard.classList.add('drag');
});

els.importCard.addEventListener('dragleave', (event) => {
  if (event.relatedTarget && els.importCard.contains(event.relatedTarget)) return;
  els.importCard.classList.remove('drag');
});

els.importCard.addEventListener('drop', (event) => {
  event.preventDefault();
  els.importCard.classList.remove('drag');
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  acceptDropped(file);
});

// 拖到页面其它位置时不要被浏览器当成导航
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => event.preventDefault());

window.ToolBridge.ready.then((tool) => {
  if (tool && tool.name) document.title = tool.name;
});

loadCapabilities();
