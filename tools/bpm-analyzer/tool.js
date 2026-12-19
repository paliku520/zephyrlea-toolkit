'use strict';

/** 允许打开的音频扩展名：既用于原生对话框筛选，也用于兜底校验。 */
const AUDIO_EXTENSIONS = ['wav', 'flac', 'ogg', 'oga', 'opus', 'mp3', 'aiff', 'aif', 'm4a'];

const els = {
  capability: document.getElementById('capability'),
  capabilityText: document.getElementById('capability-text'),
  setupCard: document.getElementById('setup-card'),
  setupHead: document.getElementById('setup-head'),
  setupHeading: document.getElementById('setup-heading'),
  setupToggle: document.getElementById('setup-toggle'),
  setupSummary: document.getElementById('setup-summary'),
  summaryName: document.getElementById('summary-name'),
  summaryState: document.getElementById('summary-state'),
  summaryStateText: document.getElementById('summary-state-text'),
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
  tempoReset: document.getElementById('tempo-reset'),
  rangeStart: document.getElementById('range-start'),
  rangeEnd: document.getElementById('range-end'),
  analyse: document.getElementById('analyse'),
  stamp: document.getElementById('stamp'),
  resultCard: document.getElementById('result-card'),
  bpm: document.getElementById('bpm'),
  copyBpm: document.getElementById('copy-bpm'),
  conf: document.getElementById('conf'),
  confWrap: document.getElementById('conf-wrap'),
  confRing: document.getElementById('conf-ring'),
  candidatesWrap: document.getElementById('candidates-wrap'),
  candidates: document.getElementById('candidates'),
  mDuration: document.getElementById('m-duration'),
  mRate: document.getElementById('m-rate'),
  mElapsed: document.getElementById('m-elapsed'),
  paramsTrigger: document.getElementById('params-trigger'),
  paramsPop: document.getElementById('params-pop'),
  paramsList: document.getElementById('params-list'),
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
  markStart: document.getElementById('mark-start'),
  markEnd: document.getElementById('mark-end'),
  audio: document.getElementById('audio'),
};

const CONF_RING_RADIUS = 20;
const CONF_RING_LENGTH = 2 * Math.PI * CONF_RING_RADIUS;
const TEMPO_DEFAULT_MIN = 90;
const TEMPO_DEFAULT_MAX = 180;

const state = {
  path: null,
  ready: false,
  busy: false,
  result: null,
  dragging: false,
  file: null,
  copyText: null,
  stampText: '',
  stampTone: '',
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
  target.title = text || '';
  target.classList.toggle('error', tone === 'error');
  target.classList.toggle('ok', tone === 'ok');
}

function setStamp(text, tone) {
  state.stampText = text || '';
  state.stampTone = tone || '';
  paintStamp(els.stamp, text, tone);
  if (els.setupCard.classList.contains('collapsed')) updateSetupSummary();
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
  if (els.setupCard.classList.contains('collapsed')) updateSetupSummary();
}

function resetResult() {
  els.resultCard.hidden = true;
  els.noticeCard.hidden = true;
  state.result = null;
  state.copyText = null;
  els.export.disabled = true;
  setExportStamp('');
  closePop(true);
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

/** 从后端 summary 里按标签取一个值。 */
function summaryValue(data, label) {
  const row = (data.summary || []).find((item) => item.label === label);
  return row ? row.value : '';
}

/** 候选关系 → 悬停说明文案（含点击复制提示）。 */
function candidateTip(item) {
  const relation = item.relation.endsWith('候选') ? item.relation : `${item.relation}候选`;
  const base = `${relation} · ${item.bpmText} BPM`;
  const hint = `点击复制 ${item.bpmText}`;
  if (item.relation === '半速') return `${base}\n半速候选：实际速度可能是它的两倍\n${hint}`;
  if (item.relation === '倍速') return `${base}\n倍速候选：实际速度可能是它的一半\n${hint}`;
  return `${base}\n算法给出的其他可能读数\n${hint}`;
}

function renderCandidates(items) {
  els.candidates.textContent = '';
  if (!items.length) {
    els.candidatesWrap.hidden = true;
    return;
  }
  els.candidatesWrap.hidden = false;
  items.forEach((item, index) => {
    if (index > 0) {
      const sep = document.createElement('span');
      sep.className = 'cand-sep';
      sep.textContent = '·';
      sep.setAttribute('aria-hidden', 'true');
      els.candidates.appendChild(sep);
    }
    const cand = document.createElement('button');
    cand.type = 'button';
    cand.className = 'cand';
    cand.textContent = item.bpmText;
    cand.setAttribute('aria-label', `复制候选 BPM ${item.bpmText}`);
    cand.dataset.tip = candidateTip(item);
    cand.addEventListener('click', () => copyCandidate(item));
    els.candidates.appendChild(cand);
  });
  const unit = document.createElement('span');
  unit.className = 'cand-unit';
  unit.textContent = 'BPM';
  els.candidates.appendChild(unit);
}

/** 完整参数 Popover 的两列 Key-Value 内容。 */
function buildParamRows(data) {
  const pick = (label) => summaryValue(data, label) || '—';
  const rows = [
    { label: '文件大小', value: pick('文件大小') },
    { label: '声道', value: pick('声道') },
    { label: '格式', value: pick('格式') },
    { label: '参与分析', value: pick('参与分析') },
    { label: '解码器', value: pick('解码器') },
    { label: '引擎', value: (data.reading && data.reading.engine) || data.engine || '—' },
    { label: '节拍范围', value: data.tempoRangeText || '—' },
  ];
  if (data.reading) {
    rows.push({ label: '读数区间', value: `${data.reading.audioStartText} → ${data.reading.audioEndText}` });
    rows.push({ label: '精确读数', value: data.reading.bpmExact });
  }
  return rows;
}

function renderReading(data) {
  const reading = data.reading;
  els.bpm.textContent = reading.bpmText;
  state.copyText = reading.copyText || reading.bpmText;

  const percent = reading.confidencePercent;
  const hasConfidence = percent !== null && percent !== undefined;
  els.conf.textContent = hasConfidence ? `${percent}%` : '—';
  els.confRing.style.strokeDasharray = `${CONF_RING_LENGTH}`;
  const ratio = hasConfidence ? Math.min(1, Math.max(0, percent / 100)) : 0;
  els.confRing.style.strokeDashoffset = `${CONF_RING_LENGTH * (1 - ratio)}`;
  els.confWrap.dataset.level = hasConfidence ? (percent >= 70 ? 'high' : 'low') : 'none';
  els.confWrap.dataset.tip = reading.confidenceHint || '置信度表示这个读数正确的概率';
  els.confWrap.setAttribute('aria-label', `置信度 ${els.conf.textContent}`);

  renderCandidates(reading.candidates);

  els.mDuration.textContent = summaryValue(data, '时长') || '—';
  els.mRate.textContent = summaryValue(data, '采样率') || '—';
  const elapsed = summaryValue(data, '耗时');
  els.mElapsed.textContent = elapsed ? `耗时 ${elapsed.replace(/\s*s$/, 's')}` : '—';

  fillSummary(els.paramsList, buildParamRows(data));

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

/** 当前分析区间的可读描述：全程 / N 秒起至结尾 / 区间 a–b 秒。 */
function rangeLabel() {
  const start = Number(els.rangeStart.value) || 0;
  const endText = els.rangeEnd.value.trim();
  if (endText !== '') return `区间 ${start}–${Number(endText)} 秒`;
  return start > 0 ? `${start} 秒起至结尾` : '全程';
}

/**
 * 收起后只显示「文件名 + 状态点」：
 * 文件大小、时长、tempo 算法、节拍范围、分析区间全部收进悬停 Tooltip。
 */
function updateSetupSummary() {
  const name = state.file ? state.file.name : '尚未选择音频';
  els.summaryName.textContent = name;

  const file = state.result && state.result.file;
  const audioDuration =
    Number.isFinite(els.audio.duration) && els.audio.duration > 0 ? formatTime(els.audio.duration) : '';
  const durationText = (file && file.durationText) || audioDuration;

  const lines = [];
  if (state.file && state.file.sizeText) lines.push(`文件大小 ${state.file.sizeText}`);
  if (durationText) lines.push(`时长 ${durationText}`);
  lines.push(`tempo 算法 ${engineSelect.getValue()}`);
  lines.push(`节拍范围 ${els.tempoMin.value}–${els.tempoMax.value} BPM`);
  lines.push(`分析区间 ${rangeLabel()}`);
  els.setupSummary.dataset.tip = lines.join('\n');

  let text = '待分析';
  let tone = 'idle';
  if (state.busy) {
    text = '分析中';
    tone = 'busy';
  } else if (state.result) {
    text = state.result.found ? '已分析' : '未检出';
    tone = state.result.found ? 'ok' : 'idle';
  } else if (state.stampTone === 'error') {
    text = '不可用';
    tone = 'err';
  }
  els.summaryStateText.textContent = text;
  els.summaryState.dataset.tone = tone;
}

function setCollapsed(collapsed) {
  els.setupCard.classList.toggle('collapsed', collapsed);
  els.setupBody.hidden = collapsed;
  els.setupSummary.hidden = !collapsed;
  els.setupHeading.hidden = collapsed;
  els.stamp.hidden = collapsed;
  els.setupToggle.setAttribute('aria-expanded', String(!collapsed));
  els.setupToggle.title = collapsed ? '展开' : '收起';
  if (collapsed) updateSetupSummary();
  else window.Tooltip.hide();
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

/** 预览可用时返回音频总时长（秒），否则 null。 */
function getPreviewDuration() {
  const duration = els.audio.duration;
  return Number.isFinite(duration) && duration > 0 ? duration : null;
}

/** 预览时长未知（解码失败或尚未加载）时禁用「设为起点 / 设为终点」。 */
function updateMarkButtons() {
  const ready = getPreviewDuration() !== null;
  els.markStart.disabled = !ready;
  els.markEnd.disabled = !ready;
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
  updateMarkButtons();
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
  updateMarkButtons();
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

/* ---------------- 按预览进度快速填分析区间 ---------------- */

/**
 * 当前预览进度取整（秒）。
 * 起点最多留出 1 秒给分析区间，避免进度贴到文件末尾时起点超出音频时长。
 */
function previewMarkSeconds(role) {
  const duration = getPreviewDuration();
  if (duration === null) return null;
  const current = Number(els.audio.currentTime);
  const rounded = Number.isFinite(current) ? Math.round(current) : 0;
  const maxSecond = role === 'start' ? Math.max(0, Math.floor(duration - 1)) : Math.floor(duration);
  return Math.max(0, Math.min(86400, maxSecond, rounded));
}

function writeRangeInput(input, seconds) {
  input.value = String(seconds);
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** 写值后展开设置卡并刷新摘要，再把区间输入框滚进视野。 */
function revealRangeFields() {
  if (els.setupCard.classList.contains('collapsed')) setCollapsed(false);
  updateSetupSummary();
  if (typeof els.rangeStart.scrollIntoView === 'function') {
    els.rangeStart.scrollIntoView({ block: 'nearest' });
  }
}

/**
 * 按当前预览进度填起点或终点：起点须小于已有终点、终点须大于起点；
 * 冲突只提示不修改，由用户先调整另一端。
 */
function markRange(role) {
  const seconds = previewMarkSeconds(role);
  if (seconds === null) return;

  const start = Math.max(0, Number(els.rangeStart.value) || 0);
  const endText = els.rangeEnd.value.trim();

  if (role === 'start') {
    if (endText !== '' && Number(endText) <= seconds) {
      toast(
        'warning',
        '未修改分析区间',
        `当前进度第 ${seconds} 秒不小于终点第 ${Number(endText)} 秒，请先把终点调大或清空终点。`
      );
      return;
    }
    writeRangeInput(els.rangeStart, seconds);
    toast(
      'success',
      '已设为起点',
      `第 ${seconds} 秒（${formatTime(seconds)}）${endText === '' ? '，终点自动到结尾' : ''}`
    );
    revealRangeFields();
    return;
  }

  if (seconds <= start) {
    toast(
      'warning',
      '未修改分析区间',
      `当前进度第 ${seconds} 秒不大于起点第 ${start} 秒，请先把起点调小或把进度往后拖。`
    );
    return;
  }
  writeRangeInput(els.rangeEnd, seconds);
  toast('success', '已设为终点', `第 ${seconds} 秒（${formatTime(seconds)}）`);
  revealRangeFields();
}

/* ---------------- 分析 ---------------- */

async function analyse(confirmLong = false) {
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
      // 终点留空 = 自动到音频结尾（不限时长）；填了就必须是数字
      endSeconds: rangeEndText === '' ? null : Number(rangeEndText),
      confirmLong: Boolean(confirmLong),
    });

    if (data.needsConfirm && data.confirm) {
      // 后端估算区间超过阈值：先让用户确认，确认后带 confirmLong 重新发起
      setBusy(false);
      setStamp('等待确认长音频分析');
      setCollapsed(false);
      const confirmed = await window.ConfirmDialog.open({
        title: '分析较长音频？',
        message: data.confirm.message,
        confirmLabel: '继续分析',
        cancelLabel: '取消',
      });
      if (confirmed) {
        await analyse(true);
      } else {
        setStamp('已取消长音频分析');
      }
      return;
    }

    if (data.found) {
      renderReading(data);
      setStamp(`${data.file.name} 分析完成`, 'ok');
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

/** 点击候选复制：只写入候选的纯数字（与主读数同样只复制数字）。 */
async function copyCandidate(item) {
  const text = item && item.bpmText ? String(item.bpmText) : '';
  if (!text) return;

  try {
    await window.ToolBridge.shell('clipboard.write', { text });
    toast('success', '已复制候选 BPM', text);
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

/* ---------------- 完整参数 Popover：悬停或点击 ⓘ 触发（悬停提示走公共 ui/tooltip） ---------------- */

const pop = { pinned: false, hideTimer: 0 };

function positionPop() {
  const gap = 10;
  const margin = 12;
  const a = els.paramsTrigger.getBoundingClientRect();
  els.paramsPop.hidden = false;
  const p = els.paramsPop.getBoundingClientRect();
  const width = p.width;
  const height = p.height;

  let side = 'bottom';
  let top = a.bottom + gap;
  if (top + height > window.innerHeight - margin) {
    side = 'top';
    top = a.top - height - gap;
    if (top < margin) top = margin;
  }
  let left = a.right - width;
  left = Math.min(window.innerWidth - width - margin, Math.max(margin, left));

  els.paramsPop.dataset.side = side;
  els.paramsPop.style.left = `${Math.round(left)}px`;
  els.paramsPop.style.top = `${Math.round(top)}px`;
  const arrowX = Math.min(width - 16, Math.max(16, a.left + a.width / 2 - left));
  els.paramsPop.style.setProperty('--arrow-x', `${Math.round(arrowX)}px`);
}

function openPop(pin) {
  clearTimeout(pop.hideTimer);
  if (pin) pop.pinned = true;
  window.Tooltip.hide();
  if (els.paramsPop.hidden) positionPop();
  void els.paramsPop.offsetWidth;
  els.paramsPop.classList.add('is-visible');
  els.paramsTrigger.setAttribute('aria-expanded', 'true');
}

function closePop(force) {
  clearTimeout(pop.hideTimer);
  if (pop.pinned && !force) return;
  pop.pinned = false;
  els.paramsPop.classList.remove('is-visible');
  els.paramsTrigger.setAttribute('aria-expanded', 'false');
  pop.hideTimer = setTimeout(() => {
    if (!els.paramsPop.classList.contains('is-visible')) els.paramsPop.hidden = true;
  }, 140);
}

els.paramsTrigger.addEventListener('mouseenter', () => openPop(false));
els.paramsTrigger.addEventListener('mouseleave', () => {
  pop.hideTimer = setTimeout(() => closePop(false), 160);
});
els.paramsTrigger.addEventListener('focus', () => openPop(false));
els.paramsTrigger.addEventListener('blur', () => closePop(true));
els.paramsTrigger.addEventListener('click', (event) => {
  event.stopPropagation();
  if (pop.pinned && els.paramsPop.classList.contains('is-visible')) closePop(true);
  else openPop(true);
});
els.paramsPop.addEventListener('mouseenter', () => clearTimeout(pop.hideTimer));
els.paramsPop.addEventListener('mouseleave', () => closePop(false));

document.addEventListener('click', (event) => {
  if (!els.paramsPop.classList.contains('is-visible')) return;
  if (els.paramsPop.contains(event.target) || els.paramsTrigger.contains(event.target)) return;
  closePop(true);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  closePop(true);
  window.Tooltip.hide();
});

// 浮层是 fixed 定位：滚动 / 改变窗口大小时重新贴回触发元素（悬停提示的收起由 ui/tooltip 负责）
window.addEventListener(
  'scroll',
  () => {
    if (!els.paramsPop.hidden) positionPop();
  },
  true
);
window.addEventListener('resize', () => {
  if (!els.paramsPop.hidden) positionPop();
});

/* ---------------- 事件 ---------------- */

els.pick.addEventListener('click', openFile);
els.analyse.addEventListener('click', () => analyse());
els.export.addEventListener('click', exportJson);
els.copyBpm.addEventListener('click', copyBpm);
els.markStart.addEventListener('click', () => markRange('start'));
els.markEnd.addEventListener('click', () => markRange('end'));

/* ---------------- 播放器事件 ---------------- */

els.play.addEventListener('click', togglePlay);

els.audio.addEventListener('loadedmetadata', () => {
  refreshProgress();
  updateMarkButtons();
  if (els.setupCard.classList.contains('collapsed')) updateSetupSummary();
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

els.audio.addEventListener('durationchange', updateMarkButtons);

els.audio.addEventListener('error', () => {
  if (!els.audio.getAttribute('src')) return;
  updateMarkButtons();
  els.play.classList.remove('playing');
  const hint = '这个格式无法在页内预览（解码失败），但仍可以分析。';
  setPlayerHint(hint, 'error');
  warnPreview(hint);
});

// 外壳保活 iframe：切到其它页面时暂停预览，切回后保留进度、不自动续播
window.ToolBridge.onVisibility((visible) => {
  if (!visible) els.audio.pause();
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

/** 节拍范围是否已是默认 90–180 BPM。 */
function isDefaultTempoRange() {
  return (
    Number(els.tempoMin.value) === TEMPO_DEFAULT_MIN && Number(els.tempoMax.value) === TEMPO_DEFAULT_MAX
  );
}

function updateTempoResetState() {
  els.tempoReset.disabled = isDefaultTempoRange();
}

/** 一键恢复默认节拍范围 90–180 BPM，并刷新摘要与 Toast 反馈。 */
function resetTempoRange() {
  if (isDefaultTempoRange()) {
    updateTempoResetState();
    return;
  }
  els.tempoMin.value = String(TEMPO_DEFAULT_MIN);
  els.tempoMax.value = String(TEMPO_DEFAULT_MAX);
  els.tempoMin.dispatchEvent(new Event('change', { bubbles: true }));
  els.tempoMax.dispatchEvent(new Event('change', { bubbles: true }));
  updateTempoResetState();
  if (els.setupCard.classList.contains('collapsed')) updateSetupSummary();
  toast('success', '已恢复默认节拍范围', `${TEMPO_DEFAULT_MIN}–${TEMPO_DEFAULT_MAX} BPM`);
}

for (const el of [els.tempoMin, els.tempoMax]) {
  el.addEventListener('change', () => {
    el.value = String(
      Math.min(
        400,
        Math.max(20, Number(el.value) || (el === els.tempoMin ? TEMPO_DEFAULT_MIN : TEMPO_DEFAULT_MAX))
      )
    );
    updateTempoResetState();
  });
  el.addEventListener('input', updateTempoResetState);
}
els.tempoReset.addEventListener('click', resetTempoRange);
updateTempoResetState();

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
