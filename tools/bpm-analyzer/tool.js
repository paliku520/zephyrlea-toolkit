'use strict';

const els = {
  capability: document.getElementById('capability'),
  capabilityText: document.getElementById('capability-text'),
  file: document.getElementById('file'),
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
  noticeCard: document.getElementById('notice-card'),
  notice: document.getElementById('notice'),
  noticeSummary: document.getElementById('notice-summary'),
};

const state = {
  path: null,
  label: '',
  ready: false,
  busy: false,
};

const engineSelect = window.UiSelect.create(document.getElementById('engine-host'), {
  options: [
    { value: 'tempogram', label: 'tempogram（默认，按频段包络找重复间隔）' },
    { value: 'peaks', label: 'peaks（5.x 引擎，按最强峰值间距计数）' },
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

function setStamp(text, tone) {
  els.stamp.textContent = text || '';
  els.stamp.classList.toggle('error', tone === 'error');
  els.stamp.classList.toggle('ok', tone === 'ok');
}

function setBusy(busy) {
  state.busy = busy;
  els.analyse.disabled = busy || !state.ready || !state.path;
  els.pick.disabled = busy;
  els.analyse.textContent = busy ? '分析中…' : '分析';
}

function resetResult() {
  els.resultCard.hidden = true;
  els.noticeCard.hidden = true;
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

function renderSummary(rows) {
  fillSummary(els.summary, rows);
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
  renderSummary([...(data.summary || []), ...extra]);

  els.noticeCard.hidden = true;
  els.resultCard.hidden = false;
}

function renderNotice(data) {
  els.resultCard.hidden = true;
  els.notice.textContent = data.notice;
  fillSummary(els.noticeSummary, data.summary || []);
  els.noticeCard.hidden = false;
}

function pickFile(file) {
  if (!file) return;

  // Electron 31 的 File 上仍带 path；没有 path 就明确告诉用户该怎么做
  const filePath = file.path;
  if (!filePath) {
    state.path = null;
    state.label = '';
    els.picked.textContent = '拿不到文件路径，请把文件拖到上方区域后再试';
    setStamp('无法定位文件', 'error');
    setBusy(false);
    return;
  }

  state.path = filePath;
  state.label = file.name;
  els.picked.textContent = filePath;
  els.picked.title = filePath;
  setBusy(false);
  setStamp('已选择，正在分析…');
  analyse();
}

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

els.pick.addEventListener('click', () => els.file.click());

els.file.addEventListener('change', () => {
  pickFile(els.file.files && els.file.files[0]);
  els.file.value = '';
});

els.analyse.addEventListener('click', analyse);

for (const el of [els.tempoMin, els.tempoMax]) {
  el.addEventListener('change', () => {
    el.value = String(Math.min(400, Math.max(20, Number(el.value) || (el === els.tempoMin ? 90 : 180))));
  });
}

els.dropzone.addEventListener('dragover', (event) => {
  event.preventDefault();
  els.dropzone.classList.add('drag');
});

els.dropzone.addEventListener('dragleave', () => els.dropzone.classList.remove('drag'));

els.dropzone.addEventListener('drop', (event) => {
  event.preventDefault();
  els.dropzone.classList.remove('drag');
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  pickFile(file);
});

// 拖到页面其它位置时不要被浏览器当成导航
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => event.preventDefault());

window.ToolBridge.ready.then((tool) => {
  if (tool && tool.name) document.title = tool.name;
});

loadCapabilities();
