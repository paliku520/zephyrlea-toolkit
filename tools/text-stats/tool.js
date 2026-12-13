'use strict';

const SAMPLE = `模块化工具集的关键在于边界清晰：
前端只渲染界面，不做任何业务计算；所有逻辑都交给 Python 后端进程处理。

A modular toolkit stays healthy when each layer knows its job.
The renderer renders, the main process routes, the Python backend computes.`;

const els = {
  text: document.getElementById('text'),
  analyse: document.getElementById('analyse'),
  clear: document.getElementById('clear'),
  stamp: document.getElementById('stamp'),
  resultCard: document.getElementById('result-card'),
  stats: document.getElementById('stats'),
  topWrap: document.getElementById('top-words-wrap'),
  topWords: document.getElementById('top-words'),
};

function renderStats(summary) {
  els.stats.textContent = '';
  for (const item of summary) {
    const box = document.createElement('div');
    box.className = 'stat';

    const value = document.createElement('strong');
    value.textContent = item.value;

    const label = document.createElement('span');
    label.textContent = item.label;

    box.append(value, label);
    els.stats.appendChild(box);
  }
}

function renderTopWords(words) {
  els.topWords.textContent = '';
  if (!words.length) {
    els.topWrap.hidden = true;
    return;
  }
  els.topWrap.hidden = false;

  for (const item of words) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = `${item.word} × ${item.count}`;
    els.topWords.appendChild(chip);
  }
}

async function analyse() {
  els.analyse.disabled = true;
  els.stamp.textContent = '计算中…';

  try {
    const result = await window.ToolBridge.call('text.stats', { text: els.text.value });
    renderStats(result.summary);
    renderTopWords(result.topWords);
    els.resultCard.hidden = false;
    els.stamp.textContent = result.empty ? '文本为空' : '统计完成（由 Python 计算）';
  } catch (error) {
    els.stamp.textContent = `统计失败：${error.message}`;
  } finally {
    els.analyse.disabled = false;
  }
}

els.analyse.addEventListener('click', analyse);

els.clear.addEventListener('click', () => {
  els.text.value = '';
  els.text.focus();
  els.resultCard.hidden = true;
  els.stamp.textContent = '';
});

window.ToolBridge.ready.then((tool) => {
  if (tool && tool.name) document.title = tool.name;
});

els.text.value = SAMPLE;
analyse();
