'use strict';

/** 允许打开的音频扩展名：既用于原生对话框筛选，也用于兜底校验。 */
const AUDIO_EXTENSIONS = ['wav', 'flac', 'ogg', 'oga', 'opus', 'mp3', 'aiff', 'aif', 'm4a'];

const els = {
  capability: document.getElementById('capability'),
  capabilityText: document.getElementById('capability-text'),
  setupCard: document.getElementById('setup-card'),
  setupHead: document.getElementById('setup-head'),
  setupToggle: document.getElementById('setup-toggle'),
  setupSummary: document.getElementById('setup-summary'),
  summaryName: document.getElementById('summary-name'),
  summaryParams: document.getElementById('summary-params'),
  setupBody: document.getElementById('setup-body'),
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
  rangeStart: document.getElementById('range-start'),
  rangeEnd: document.getElementById('range-end'),
  analyse: document.getElementById('analyse'),
  stamp: document.getElementById('stamp'),
  resultCard: document.getElementById('result-card'),
  bpm: document.getElementById('bpm'),
  copyBpm: document.getElementById('copy-bpm'),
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
  playerCard: document.getElementById('player-card'),
  play: document.getElementById('play'),
  track: document.getElementById('track'),
  trackFill: document.getElementById('track-fill'),
  trackKnob: document.getElementById('track-knob'),
  time: document.getElementById('time'),
  playerHint: document.getElementById('player-hint'),
  audio: document.getElementById('audio'),
};

const state = {
  path: null,
  ready: false,
  busy: false,
  result: null,
  dragging: false,
  file: null,
  copyText: null,
};

/** Toast 提示（外壳右下角渲染）；页面原有戳记照旧，这里只做结果叠加 */
function toast(type, title, message) {
  if (!window.ToolBridge || typeof window.ToolBridge.toast !== 'function') return;
  window.ToolBridge.toast(type, title, message).catch(() => {});
}

const engineSelect = window.UiSelect.create(document.getElementById('engine-host'), {
  options: [
    { value: 'tempogram', label: 'tempogram（默认）' },
    { value: 'peaks', label: 'peaks（5.x）' },
  ],
  value: 'tempogram',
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
  state.copyText = null;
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
  state.copyText = reading.copyText || `${reading.bpmText} BPM`;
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

/* ---------------- 可折叠卡：音频与分析设置收在同一张卡里 ---------------- */

/** 当前分析区间的可读描述：全程 / 0–30 秒 / 10 秒起（≤4 分钟）。 */
function rangeLabel() {
  const start = Number(els.rangeStart.value) || 0;
  const endText = els.rangeEnd.value.trim();
  if (endText !== '') return `区间 ${start}–${Number(endText)} 秒`;
  return start > 0 ? `${start} 秒起（≤4 分钟）` : '全程（≤4 分钟）';
}

/**
 * 收起时显示的一行摘要，分两段：
 *   summary-name   文件名（可被省略号截断）
 *   summary-params 大小 · 引擎 · 节拍范围 · 分析区间 · 读数（不收缩，永远完整可见）
 * 这样文件名再长也不会把 BPM 范围挤掉。
 */
function updateSetupSummary() {
  const name = state.file ? state.file.name : '尚未选择音频';
  const params = [];
  if (state.file && state.file.sizeText) params.push(state.file.sizeText);
  params.push(engineSelect.getValue(), `${els.tempoMin.value}–${els.tempoMax.value} BPM`, rangeLabel());
  if (state.result) {
    const reading = state.result.found ? state.result.reading : null;
    params.push(reading ? `读数 ${reading.bpmText} BPM` : '未检出节拍');
  }

  const paramsText = params.filter(Boolean).join(' · ');
  els.summaryName.textContent = name;
  els.summaryParams.textContent = paramsText;
  els.setupSummary.title = `${name} · ${paramsText}`;
}

function setCollapsed(collapsed) {
  els.setupCard.classList.toggle('collapsed', collapsed);
  els.setupBody.hidden = collapsed;
  els.setupSummary.hidden = !collapsed;
  els.setupToggle.setAttribute('aria-expanded', String(!collapsed));
  els.setupToggle.title = collapsed ? '展开' : '收起';
  if (collapsed) updateSetupSummary();
}

function toggleSetup() {
  setCollapsed(!els.setupCard.classList.contains('collapsed'));
}

/* ---------------- 文件：对话框与校验都走外壳的 files.* ---------------- */

/** 已导入时：隐藏拖放区，显示「文件名 + 大小 + 更换音频」一行。 */
function showImportRow(info) {
  els.importName.textContent = info.path;
  els.importName.title = info.path;
  els.importSize.textContent = info.sizeText || '';
  els.importSummary.hidden = false;
  els.importBody.hidden = true;
}

/** 未导入 / 文件不可用时：显示拖放区。 */
function showImportPicker() {
  els.importSummary.hidden = true;
  els.importBody.hidden = false;
}

/* ---------------- 预览播放器（<audio> 直接播 file:// 地址） ---------------- */

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`;
}

function setPlayerHint(text, tone) {
  els.playerHint.textContent = text || '';
  els.playerHint.classList.toggle('error', tone === 'error');
}

function paintProgress(ratio) {
  const percent = Math.min(100, Math.max(0, ratio * 100));
  els.trackFill.style.width = `${percent}%`;
  els.trackKnob.style.left = `${percent}%`;
  els.track.setAttribute('aria-valuenow', String(Math.round(percent)));
}

function paintTime(current, duration) {
  els.time.textContent = `${formatTime(current)} / ${formatTime(duration)}`;
}

function refreshProgress() {
  const duration = els.audio.duration;
  const current = els.audio.currentTime || 0;
  const ratio = Number.isFinite(duration) && duration > 0 ? current / duration : 0;
  paintProgress(ratio);
  paintTime(current, Number.isFinite(duration) ? duration : 0);
}

/** 每个音源只提醒一次「无法预览」：loadedmetadata（时长为 NaN）与 error 可能先后触发 */
let previewWarned = false;

function warnPreview(message) {
  if (previewWarned) return;
  previewWarned = true;
  toast('warning', '预览不可用', message);
}

/** 把刚导入的文件装进播放器并显示预览卡（不自动播放）。 */
function loadPreview(info) {
  if (!info.url) {
    els.playerCard.hidden = true;
    return;
  }
  previewWarned = false;
  els.audio.pause();
  els.audio.src = info.url;
  els.audio.load();
  els.play.classList.remove('playing');
  els.play.setAttribute('aria-label', '播放');
  els.play.title = '播放 / 暂停';
  els.playerCard.hidden = false;
  setPlayerHint('');
  paintProgress(0);
  paintTime(0, 0);
}

/** 文件不可用时收起预览并停掉声音。 */
function clearPreview() {
  previewWarned = false;
  els.audio.pause();
  els.audio.removeAttribute('src');
  els.audio.load();
  els.play.classList.remove('playing');
  els.playerCard.hidden = true;
  setPlayerHint('');
}

function togglePlay() {
  if (els.audio.paused) {
    els.audio.play().catch((error) => {
      setPlayerHint(`无法播放：${error.message}`, 'error');
      // 浏览器给的是英文诊断（如 no supported sources），Toast 里换成和页面一致的说明
      const reason =
        error && error.name === 'NotSupportedError'
          ? '当前格式无法在页内播放（解码失败），但仍可以点「分析」。'
          : (error && error.message) || '未知错误';
      toast('error', '播放失败', reason);
    });
  } else {
    els.audio.pause();
  }
}

/** 把指针位置换算成时间并跳转（进度条整行都是热区）。 */
function seekFromPointer(clientX) {
  const rect = els.track.getBoundingClientRect();
  if (!rect.width) return;
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const duration = els.audio.duration;
  paintProgress(ratio);
  if (Number.isFinite(duration) && duration > 0) {
    els.audio.currentTime = ratio * duration;
    paintTime(els.audio.currentTime, duration);
  }
}

function applyFile(info) {
  if (!info) return;

  if (info.ok === false) {
    state.path = null;
    state.file = null;
    resetResult();
    clearPreview();
    showImportPicker();
    setCollapsed(false);
    els.picked.textContent = info.reason || '这个文件用不了';
    setStamp(info.reason || '文件不可用', 'error');
    setBusy(false);
    toast('error', '音频无法使用', info.reason || '这个文件用不了');
    return;
  }

  state.path = info.path;
  state.file = { name: info.name || info.path, sizeText: info.sizeText || '' };
  els.picked.textContent = `${info.path}（${info.sizeText}）`;
  els.picked.title = info.path;
  showImportRow(info);
  setCollapsed(false);
  resetResult();
  loadPreview(info);
  setBusy(false);
  // 导入后只准备预览，等用户点「分析」再开始计算
  setStamp('已导入，点击「分析」开始');
  toast('success', '音频已导入', [state.file.name, state.file.sizeText].filter(Boolean).join(' · '));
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
    toast('error', '打开文件失败', error.message);
  }
}

async function acceptDropped(file) {
  const path = file && file.path;
  if (!path) {
    const reason = '拿不到拖入文件的路径，请改用「选择音频文件」按钮';
    setStamp(reason, 'error');
    toast('error', '无法导入拖入的文件', reason);
    return;
  }

  setStamp('校验文件…');
  try {
    const info = await window.ToolBridge.shell('files.inspect', { path, extensions: AUDIO_EXTENSIONS });
    applyFile(info);
  } catch (error) {
    setStamp(`校验失败：${error.message}`, 'error');
    toast('error', '校验文件失败', error.message);
  }
}

/* ---------------- 分析 ---------------- */

async function analyse() {
  if (!state.path || state.busy) return;

  const tempoMin = Number(els.tempoMin.value);
  const tempoMax = Number(els.tempoMax.value);
  const rangeStart = Math.max(0, Number(els.rangeStart.value) || 0);
  const rangeEndText = els.rangeEnd.value.trim();

  resetResult();
  setBusy(true);
  setStamp('解码并计算中…');
  // 开始计算就把设置卡收起，只留标题与一行摘要，读数出来时页面更干净
  setCollapsed(true);

  try {
    const data = await window.ToolBridge.call('bpm.analyze', {
      path: state.path,
      engine: engineSelect.getValue(),
      tempoMin,
      tempoMax,
      startSeconds: rangeStart,
      // 终点留空 = 自动（后端默认取 4 分钟上限）；填了就必须是数字
      endSeconds: rangeEndText === '' ? null : Number(rangeEndText),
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
    // 卡片收起时把读数补进摘要（如「读数 120 BPM」/「未检出节拍」）
    if (els.setupCard.classList.contains('collapsed')) updateSetupSummary();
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

/* ---------------- 快捷复制（剪贴板走外壳 clipboard.write，反馈用 Toast） ---------------- */

async function copyBpm() {
  const text = state.copyText;
  if (!text) return;

  try {
    await window.ToolBridge.shell('clipboard.write', { text });
    toast('success', '已复制 BPM 读数', text);
  } catch (error) {
    toast('error', '复制失败', error.message);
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
    if (out.saved) {
      setExportStamp(`已写入 ${out.result.path}（${out.result.bytesText}）`, 'ok');
      toast('success', '已导出读数', `${out.result.name} · ${out.result.bytesText}`);
    } else {
      setExportStamp('没有写入');
      toast('warning', '没有写入文件', '导出内容为空或后端未确认写入');
    }
  } catch (error) {
    setExportStamp(`导出失败：${error.message}`, 'error');
    toast('error', '导出失败', error.message);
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
els.copyBpm.addEventListener('click', copyBpm);

/* ---------------- 播放器事件 ---------------- */

els.play.addEventListener('click', togglePlay);

els.audio.addEventListener('loadedmetadata', () => {
  refreshProgress();
  if (!Number.isFinite(els.audio.duration)) {
    const hint = '这个格式无法在页内预览，但仍可以分析。';
    setPlayerHint(hint);
    warnPreview(hint);
  }
});

els.audio.addEventListener('timeupdate', () => {
  if (!state.dragging) refreshProgress();
});

els.audio.addEventListener('play', () => {
  els.play.classList.add('playing');
  els.play.setAttribute('aria-label', '暂停');
});

els.audio.addEventListener('pause', () => {
  els.play.classList.remove('playing');
  els.play.setAttribute('aria-label', '播放');
});

els.audio.addEventListener('ended', () => {
  els.play.classList.remove('playing');
  els.play.setAttribute('aria-label', '播放');
  refreshProgress();
});

els.audio.addEventListener('error', () => {
  if (!els.audio.getAttribute('src')) return;
  els.play.classList.remove('playing');
  const hint = '这个格式无法在页内预览（解码失败），但仍可以分析。';
  setPlayerHint(hint, 'error');
  warnPreview(hint);
});

els.track.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  state.dragging = true;
  els.track.classList.add('dragging');
  try {
    els.track.setPointerCapture(event.pointerId);
  } catch {
    /* 合成事件没有活跃指针，忽略即可，拖动逻辑不依赖捕获 */
  }
  seekFromPointer(event.clientX);
});

els.track.addEventListener('pointermove', (event) => {
  if (!state.dragging) return;
  seekFromPointer(event.clientX);
});

for (const type of ['pointerup', 'pointercancel']) {
  els.track.addEventListener(type, (event) => {
    if (!state.dragging) return;
    state.dragging = false;
    els.track.classList.remove('dragging');
    try {
      if (els.track.hasPointerCapture(event.pointerId)) els.track.releasePointerCapture(event.pointerId);
    } catch {
      /* 同上 */
    }
    refreshProgress();
  });
}

els.track.addEventListener('keydown', (event) => {
  const duration = els.audio.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  const step = event.shiftKey ? 15 : 5;
  let next = null;
  if (event.key === 'ArrowLeft') next = els.audio.currentTime - step;
  else if (event.key === 'ArrowRight') next = els.audio.currentTime + step;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = duration;
  if (next === null) return;
  event.preventDefault();
  els.audio.currentTime = Math.min(duration, Math.max(0, next));
  refreshProgress();
});

// 「更换音频」：直接弹打开框；取消就保持原文件不变
els.change.addEventListener('click', openFile);

// 点标题栏任意位置（含右侧箭头）展开 / 收起设置卡
els.setupHead.addEventListener('click', toggleSetup);

for (const el of [els.tempoMin, els.tempoMax]) {
  el.addEventListener('change', () => {
    el.value = String(Math.min(400, Math.max(20, Number(el.value) || (el === els.tempoMin ? 90 : 180))));
  });
}

// 分析区间：起点必填（默认 0），终点允许留空（自动）；只做非负与整数夹紧，大小关系交给后端校验
els.rangeStart.addEventListener('change', () => {
  els.rangeStart.value = String(Math.min(86400, Math.max(0, Math.floor(Number(els.rangeStart.value) || 0))));
});

els.rangeEnd.addEventListener('change', () => {
  const raw = els.rangeEnd.value.trim();
  if (raw === '') return;
  els.rangeEnd.value = String(Math.min(86400, Math.max(1, Math.floor(Number(raw) || 1))));
});

// 拖放挂在整张导入卡上：折叠成一行摘要后照样能直接拖文件进来
els.setupCard.addEventListener('dragover', (event) => {
  event.preventDefault();
  els.setupCard.classList.add('drag');
});

els.setupCard.addEventListener('dragleave', (event) => {
  if (event.relatedTarget && els.setupCard.contains(event.relatedTarget)) return;
  els.setupCard.classList.remove('drag');
});

els.setupCard.addEventListener('drop', (event) => {
  event.preventDefault();
  els.setupCard.classList.remove('drag');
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
