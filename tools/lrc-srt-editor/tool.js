'use strict';

/**
 * 歌词字幕编辑（.lrc / .srt）—— 页面只负责渲染与交互：
 * 解析、时间格式化、校验、偏移、互转、序列化文本全部交给 Python 后端（subtitle.* 方法）；
 * 选文件 / 另存为 / 写盘 / 剪贴板 / 提示走外壳 ToolBridge 的 files.* / clipboard.write / toast。
 */

const DOC_EXTENSIONS = ['lrc', 'srt'];
const AUDIO_EXTENSIONS = ['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'aiff', 'aif'];

const ICON = {
  play: '<svg class="ic-fill" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.7v8.6l7-4.3Z" /></svg>',
  up: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 9.8 8 5.8l4 4" /></svg>',
  down: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6.2 8 10.2l4-4" /></svg>',
  remove:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.6 4.6l6.8 6.8M11.4 4.6l-6.8 6.8" /></svg>',
  clock:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.2" /><path d="M8 5.1V8l2 1.3" /></svg>',
};

const els = {
  fileCard: document.getElementById('file-card'),
  audioCard: document.getElementById('audio-card'),
  fileStamp: document.getElementById('file-stamp'),
  emptyPanel: document.getElementById('empty-panel'),
  docPanel: document.getElementById('doc-panel'),
  formatBadge: document.getElementById('format-badge'),
  docName: document.getElementById('doc-name'),
  docSize: document.getElementById('doc-size'),
  dirtyDot: document.getElementById('dirty-dot'),
  staleChip: document.getElementById('stale-chip'),
  save: document.getElementById('save'),
  undo: document.getElementById('undo'),
  redo: document.getElementById('redo'),
  saveAs: document.getElementById('save-as'),
  renameFile: document.getElementById('rename-file'),
  renameBox: document.getElementById('rename-box'),
  renameInput: document.getElementById('rename-input'),
  renameConfirm: document.getElementById('rename-confirm'),
  renameCancel: document.getElementById('rename-cancel'),
  copyAll: document.getElementById('copy-all'),
  discard: document.getElementById('discard'),
  formatSelect: document.getElementById('format-select'),
  docPath: document.getElementById('doc-path'),
  metaPanel: document.getElementById('meta-panel'),
  metaAdd: document.getElementById('meta-add'),
  metaRows: document.getElementById('meta-rows'),
  audioStamp: document.getElementById('audio-stamp'),
  audioDrop: document.getElementById('audio-drop'),
  pickAudio: document.getElementById('pick-audio'),
  playerWrap: document.getElementById('player-wrap'),
  playerDock: document.getElementById('player-dock'),
  nowLine: document.getElementById('now-line'),
  nowIndex: document.getElementById('now-index'),
  nowText: document.getElementById('now-text'),
  play: document.getElementById('play'),
  track: document.getElementById('track'),
  trackFill: document.getElementById('track-fill'),
  trackKnob: document.getElementById('track-knob'),
  time: document.getElementById('time'),
  audioName: document.getElementById('audio-name'),
  audioCurrent: document.getElementById('audio-current'),
  addAtTime: document.getElementById('add-at-time'),
  addAtTimeDock: document.getElementById('add-at-time-dock'),
  autoFollowToggle: document.getElementById('auto-follow'),
  changeAudio: document.getElementById('change-audio'),
  playerHint: document.getElementById('player-hint'),
  audio: document.getElementById('audio'),
  cuesStamp: document.getElementById('cues-stamp'),
  noDoc: document.getElementById('no-doc'),
  cuesBody: document.getElementById('cues-body'),
  addCue: document.getElementById('add-cue'),
  sortCues: document.getElementById('sort-cues'),
  shiftMs: document.getElementById('shift-ms'),
  shiftApply: document.getElementById('shift-apply'),
  clearCues: document.getElementById('clear-cues'),
  issues: document.getElementById('issues'),
  issueList: document.getElementById('issue-list'),
  cueList: document.getElementById('cue-list'),
  emptyCues: document.getElementById('empty-cues'),
};

const state = {
  doc: null, // { format, meta: [{key,value}], cues: [{startText,endText,text,startMs,endMs,durationText}] }
  path: null,
  name: '未命名.lrc',
  stem: '未命名',
  sizeText: '',
  encoding: '',
  suggestedName: '未命名.lrc',
  notices: [],
  issues: [],
  stats: { count: 0, firstText: '', lastText: '' },
  dirty: false,
  busyDialog: false,
  audio: null, // { path, name, url }
  dragging: false,
  // 上次打开 / 保存成功的基准快照（null = 尚未保存的新文档）
  saved: null, // { doc, path, name, stem, sizeText, encoding, sourceMtimeMs, sourceSizeBytes }
  // 磁盘上的原文件自基准快照后是否被外部修改 / 删除
  sourceStale: false,
  // 草稿文件写入失败只提示一次，避免连续输入时反复弹 Toast
  draftWarned: false,
};

/* ---------------- 基础工具 ---------------- */

function toast(type, title, message) {
  if (!window.ToolBridge || typeof window.ToolBridge.toast !== 'function') return;
  window.ToolBridge.toast(type, title, message).catch(() => {});
}

function call(method, params) {
  return window.ToolBridge.call(method, params);
}

function shell(method, params) {
  return window.ToolBridge.shell(method, params);
}

function setStamp(text, tone) {
  els.fileStamp.textContent = text || '';
  els.fileStamp.title = text || '';
  els.fileStamp.classList.toggle('ok', tone === 'ok');
  els.fileStamp.classList.toggle('error', tone === 'error');
}

function setDirty(value) {
  state.dirty = Boolean(value);
  els.dirtyDot.hidden = !state.dirty || !state.doc;
  if (state.dirty && state.doc) scheduleDraftWrite();
}

function handleError(error) {
  const message = (error && error.message) || String(error);
  setStamp(`操作失败：${message}`, 'error');
  toast('error', '操作失败', message);
}

let queue = Promise.resolve();

/** 串行执行会改文档的后端调用，避免「失焦触发的 normalize」与随后的点击操作互相覆盖。 */
function enqueue(task) {
  queue = queue.then(task).catch(handleError);
  return queue;
}

function docPayload() {
  return {
    format: state.doc.format,
    meta: state.doc.meta.map((row) => ({ key: row.key, value: row.value })),
    cues: state.doc.cues.map((cue) => ({
      startText: cue.startText,
      endText: cue.endText,
      text: cue.text,
    })),
  };
}

function audioDurationMs() {
  const duration = els.audio.duration;
  return state.audio && Number.isFinite(duration) && duration > 0 ? Math.round(duration * 1000) : null;
}

/* ---------------- 撤销 / 重做（当前文档会话内有效，不持久化） ---------------- */

const MAX_HISTORY = 100;
const TYPING_MERGE_MS = 600;

const undoStack = [];
const redoStack = [];
let historyPresent = null; // 当前文档状态的快照 JSON
let typingGroup = null; // { key, time }：同一输入框停顿内的连续输入合并为一步

/** 文档快照：只含可撤销的内容字段（格式 / 元数据 / 条目原文）。 */
function docSnapshot(doc) {
  const source = doc || state.doc;
  if (!source) return null;
  return {
    format: source.format,
    meta: (source.meta || []).map((row) => ({ key: row.key || '', value: row.value || '' })),
    cues: (source.cues || []).map((cue) => ({
      startText: cue.startText || '',
      endText: cue.endText || '',
      text: cue.text || '',
    })),
  };
}

function snapshotJson(doc) {
  const snap = docSnapshot(doc);
  return snap ? JSON.stringify(snap) : null;
}

function updateHistoryButtons() {
  if (!els.undo || !els.redo) return;
  const canUndo = Boolean(state.doc && undoStack.length);
  const canRedo = Boolean(state.doc && redoStack.length);
  els.undo.disabled = !canUndo;
  els.redo.disabled = !canRedo;
  els.undo.dataset.tip = canUndo
    ? `撤销（Ctrl+Z）\n可撤销 ${undoStack.length} 步`
    : '撤销（Ctrl+Z）\n暂无可撤销的操作';
  els.redo.dataset.tip = canRedo
    ? `重做（Ctrl+Y / Ctrl+Shift+Z）\n可重做 ${redoStack.length} 步`
    : '重做（Ctrl+Y / Ctrl+Shift+Z）\n暂无可重做的操作';
}

/** 打开 / 新建 / 丢弃 / 恢复草稿后清空历史，把当前状态记为起点。 */
function resetHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
  typingGroup = null;
  historyPresent = snapshotJson(state.doc);
  updateHistoryButtons();
}

/**
 * 记录一次文档变更：把上一个状态压入撤销栈并清空重做栈。
 * coalesceKey 非空时，同一输入框在 TYPING_MERGE_MS 内的连续输入合并为一步；其它操作各自独立成步。
 */
function commitHistory({ coalesceKey = null } = {}) {
  if (!state.doc) return;
  const snap = snapshotJson(state.doc);
  if (snap === historyPresent) return;
  const now = performance.now();
  const canMerge =
    Boolean(coalesceKey) &&
    Boolean(typingGroup) &&
    typingGroup.key === coalesceKey &&
    now - typingGroup.time < TYPING_MERGE_MS &&
    undoStack.length > 0;
  if (!canMerge && historyPresent !== null) {
    undoStack.push(historyPresent);
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
  }
  historyPresent = snap;
  redoStack.length = 0;
  typingGroup = coalesceKey ? { key: coalesceKey, time: now } : null;
  updateHistoryButtons();
}

/** 后端归一化（失焦格式化、载入音频后重算）是当前这一步编辑的收尾：只同步快照，不新增撤销点。 */
function foldHistory() {
  if (!state.doc || historyPresent === null) return;
  const snap = snapshotJson(state.doc);
  if (snap === historyPresent) return;
  historyPresent = snap;
  typingGroup = null;
  updateHistoryButtons();
}

function stepHistory(fromStack, toStack, label) {
  if (!state.doc || !fromStack.length) return Promise.resolve();
  return enqueue(async () => {
    if (!state.doc || !fromStack.length) return;
    const target = fromStack[fromStack.length - 1];
    const current = historyPresent;
    const res = await call('subtitle.normalize', {
      doc: JSON.parse(target),
      audioDurationMs: audioDurationMs(),
    });
    if (!state.doc) return;
    fromStack.pop();
    toStack.push(current);
    applyResult(res, { rebuild: true, markDirty: false });
    // 格式转换被撤销 / 重做后，建议保存名与未保存文档名跟着当前格式走
    const stem = state.stem || '未命名';
    state.suggestedName = `${stem}.${state.doc.format}`;
    if (!state.path) state.name = `${stem}.${state.doc.format}`;
    historyPresent = snapshotJson(state.doc);
    typingGroup = null;
    // 回到已保存内容时恢复干净状态并清掉本地草稿
    const clean = Boolean(state.saved) && historyPresent === snapshotJson(state.saved.doc);
    if (clean) {
      setDirty(false);
      await clearDraftFile();
    } else {
      setDirty(true);
    }
    renderDocBar();
    updateHistoryButtons();
    setStamp(label === 'undo' ? '已撤销' : '已重做');
  });
}

function undo() {
  if (!state.doc || !undoStack.length) return Promise.resolve();
  return stepHistory(undoStack, redoStack, 'undo');
}

function redo() {
  if (!state.doc || !redoStack.length) return Promise.resolve();
  return stepHistory(redoStack, undoStack, 'redo');
}

/* ---------------- 缓存 / 源文件状态 ---------------- */

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/** 磁盘上的原文件是否仍与基准快照记录的一致（不存在 / 被改过 → false）。 */
async function sourceStateMatchesSaved() {
  if (!state.saved || !state.saved.path || state.saved.sourceMtimeMs == null) return true;
  try {
    const cur = await call('subtitle.sourceState', { path: state.saved.path });
    return Boolean(
      cur &&
        cur.exists &&
        cur.isFile &&
        cur.mtimeMs === state.saved.sourceMtimeMs &&
        cur.sizeBytes === state.saved.sourceSizeBytes
    );
  } catch {
    return true; // 探测失败时按未变化处理，真正写盘时仍会报错
  }
}

async function refreshSourceStale() {
  if (!state.saved || !state.saved.path || state.saved.sourceMtimeMs == null) {
    state.sourceStale = false;
    return false;
  }
  state.sourceStale = !(await sourceStateMatchesSaved());
  return state.sourceStale;
}

/** 保存后记录当前文件的 mtime / 大小，供下次保存前比对。 */
async function readSourceState(path) {
  try {
    const info = await call('subtitle.sourceState', { path });
    if (info && info.exists && info.isFile) {
      return { sourceMtimeMs: info.mtimeMs, sourceSizeBytes: info.sizeBytes };
    }
  } catch {
    /* 拿不到 mtime 就不做外部变化检测 */
  }
  return { sourceMtimeMs: null, sourceSizeBytes: null };
}

/* ---------------- 本地草稿文件（真实文件存储，不使用 localStorage） ---------------- */

const DRAFT_VERSION = 1;
const DRAFT_DEBOUNCE_MS = 300;
const MAX_DRAFT_CUES = 10000;
const MAX_DRAFT_META = 500;

let draftTimer = null;
let draftVersion = 0;
let draftChain = Promise.resolve();

/** 草稿存取串行化：保证「写入 → 清除 → 再写入」按调用顺序落到草稿文件。 */
function queueDraftOp(task) {
  draftChain = draftChain.then(task).catch(() => {});
  return draftChain;
}

function slimDoc(doc) {
  if (!doc) return null;
  return {
    format: doc.format,
    meta: (doc.meta || []).map((row) => ({ key: row.key || '', value: row.value || '' })),
    cues: (doc.cues || []).map((cue) => ({
      startText: cue.startText || '',
      endText: cue.endText || '',
      text: cue.text || '',
    })),
  };
}

function buildDraftPayload() {
  return {
    v: DRAFT_VERSION,
    savedAt: Date.now(),
    buffer: {
      doc: slimDoc(state.doc),
      path: state.path,
      name: state.name,
      stem: state.stem,
      sizeText: state.sizeText,
      encoding: state.encoding,
      suggestedName: state.suggestedName,
      notices: Array.isArray(state.notices) ? state.notices : [],
      sourceStale: Boolean(state.sourceStale),
    },
    saved: state.saved
      ? {
          doc: slimDoc(state.saved.doc),
          path: state.saved.path,
          name: state.saved.name,
          stem: state.saved.stem,
          sizeText: state.saved.sizeText,
          encoding: state.saved.encoding,
          sourceMtimeMs: state.saved.sourceMtimeMs,
          sourceSizeBytes: state.saved.sourceSizeBytes,
        }
      : null,
  };
}

function cancelDraftTimer() {
  if (draftTimer) {
    clearTimeout(draftTimer);
    draftTimer = null;
  }
}

/** 有未保存修改时防抖写入草稿文件；每次改动重置计时。 */
function scheduleDraftWrite() {
  if (!state.doc || !state.dirty) return;
  draftVersion += 1;
  const version = draftVersion;
  cancelDraftTimer();
  draftTimer = setTimeout(() => {
    draftTimer = null;
    queueDraftOp(async () => {
      if (version !== draftVersion || !state.doc || !state.dirty) return;
      try {
        await call('subtitle.draftWrite', { draft: buildDraftPayload() });
        state.draftWarned = false;
      } catch (error) {
        if (version !== draftVersion || state.draftWarned) return;
        state.draftWarned = true;
        const message = (error && error.message) || String(error);
        setStamp(`草稿写入失败：${message}`, 'error');
        toast('warning', '草稿未写入', `未保存的缓冲区没能写入本地草稿文件：${message}`);
      }
    });
  }, DRAFT_DEBOUNCE_MS);
}

/** 离开工具页 / 关闭窗口前立即补写尚未落盘的草稿。 */
function flushDraft() {
  if (!draftTimer) return;
  cancelDraftTimer();
  const version = draftVersion;
  queueDraftOp(async () => {
    if (version !== draftVersion || !state.doc || !state.dirty) return;
    try {
      await call('subtitle.draftWrite', { draft: buildDraftPayload() });
    } catch {
      /* 离开时补写失败只能放弃，等下次编辑再重试 */
    }
  });
}

/** 清除本地草稿文件，并让尚未执行的旧写入失效。 */
function clearDraftFile() {
  draftVersion += 1;
  cancelDraftTimer();
  return queueDraftOp(async () => {
    try {
      await call('subtitle.draftClear', {});
    } catch {
      /* 清除失败不阻塞保存 / 丢弃 / 打开等主流程 */
    }
  });
}

function sanitizeDraftDoc(doc) {
  if (!doc || typeof doc !== 'object') return null;
  const format = doc.format === 'lrc' || doc.format === 'srt' ? doc.format : null;
  if (!format || !Array.isArray(doc.meta) || !Array.isArray(doc.cues)) return null;
  if (doc.cues.length > MAX_DRAFT_CUES || doc.meta.length > MAX_DRAFT_META) return null;
  const meta = [];
  for (const row of doc.meta) {
    if (!row || typeof row !== 'object') return null;
    meta.push({ key: row.key == null ? '' : String(row.key), value: row.value == null ? '' : String(row.value) });
  }
  const cues = [];
  for (const cue of doc.cues) {
    if (!cue || typeof cue !== 'object') return null;
    cues.push({
      startText: cue.startText == null ? '' : String(cue.startText),
      endText: cue.endText == null ? '' : String(cue.endText),
      text: cue.text == null ? '' : String(cue.text),
    });
  }
  return { format, meta, cues };
}

function parseDraft(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.v !== undefined && raw.v !== DRAFT_VERSION) return null;
  const buf = raw.buffer;
  if (!buf || typeof buf !== 'object') return null;
  const doc = sanitizeDraftDoc(buf.doc);
  if (!doc) return null;
  let saved = null;
  if (raw.saved != null) {
    if (typeof raw.saved !== 'object') return null;
    const sdoc = sanitizeDraftDoc(raw.saved.doc);
    if (!sdoc || typeof raw.saved.path !== 'string' || !raw.saved.path) return null;
    saved = {
      doc: sdoc,
      path: raw.saved.path,
      name: typeof raw.saved.name === 'string' ? raw.saved.name : '',
      stem: typeof raw.saved.stem === 'string' ? raw.saved.stem : '',
      sizeText: typeof raw.saved.sizeText === 'string' ? raw.saved.sizeText : '',
      encoding: typeof raw.saved.encoding === 'string' ? raw.saved.encoding : '',
      sourceMtimeMs: typeof raw.saved.sourceMtimeMs === 'number' ? raw.saved.sourceMtimeMs : null,
      sourceSizeBytes: typeof raw.saved.sourceSizeBytes === 'number' ? raw.saved.sourceSizeBytes : null,
    };
  }
  const path = typeof buf.path === 'string' && buf.path ? buf.path : null;
  const stem = typeof buf.stem === 'string' && buf.stem ? buf.stem : '未命名';
  const name = typeof buf.name === 'string' && buf.name ? buf.name : `${stem}.${doc.format}`;
  const notices = Array.isArray(buf.notices)
    ? buf.notices
        .filter((item) => item && typeof item === 'object' && typeof item.message === 'string')
        .slice(0, 200)
        .map((item) => ({
          level: item.level === 'error' || item.level === 'info' ? item.level : 'warning',
          line: typeof item.line === 'number' ? item.line : null,
          message: item.message,
        }))
    : [];
  return {
    savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : null,
    buffer: {
      doc,
      path,
      name,
      stem,
      sizeText: typeof buf.sizeText === 'string' ? buf.sizeText : '',
      encoding: typeof buf.encoding === 'string' ? buf.encoding : '',
      suggestedName:
        typeof buf.suggestedName === 'string' && buf.suggestedName ? buf.suggestedName : `${stem}.${doc.format}`,
      notices,
      sourceStale: Boolean(buf.sourceStale),
    },
    saved,
  };
}

function formatDraftTime(ms) {
  if (!ms) return '';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}

async function restoreDraft(parsed) {
  const { buffer, saved } = parsed;
  state.path = buffer.path;
  state.name = buffer.name;
  state.stem = buffer.stem;
  state.sizeText = buffer.sizeText;
  state.encoding = buffer.encoding;
  state.suggestedName = buffer.suggestedName;
  state.notices = buffer.notices;
  state.saved = saved;
  state.sourceStale = buffer.sourceStale;
  state.draftWarned = false;
  try {
    const res = await call('subtitle.normalize', {
      doc: buffer.doc,
      audioDurationMs: audioDurationMs(),
    });
    applyResult(res, { rebuild: true, markDirty: false });
    resetHistory();
    await refreshSourceStale();
    setDirty(true);
    renderDocBar();
    if (state.sourceStale) {
      setStamp('已恢复草稿 · 原文件已变化，保存时将另存为', 'error');
      toast(
        'warning',
        '已恢复草稿，原文件已变化',
        `「${state.name}」自上次打开 / 保存后已被修改或删除，保存时会改为另存为，不会直接覆盖原文件。`
      );
    } else {
      setStamp(`已恢复未保存的草稿 · ${state.name}`, 'ok');
      toast('success', '已恢复未保存的草稿', `${state.name} · ${res.stats.count} 条`);
    }
  } catch (error) {
    resetToNoDocument();
    await clearDraftFile();
    throw error;
  }
}

/** 进入工具页时读取本地草稿文件；有草稿则询问恢复或丢弃。 */
async function initDraft() {
  let res;
  try {
    res = await call('subtitle.draftRead', {});
  } catch {
    return; // 读不到草稿文件时不打扰编辑
  }
  if (!res || !res.exists) {
    if (res && res.corrupt) setStamp('草稿文件损坏，已清除');
    return;
  }
  const parsed = parseDraft(res.draft);
  if (!parsed) {
    await clearDraftFile();
    setStamp('草稿文件无法识别，已清除', 'error');
    return;
  }
  const when = formatDraftTime(parsed.savedAt);
  const count = parsed.buffer.doc.cues.length;
  const ok = await window.ConfirmDialog.open({
    title: '恢复未保存的草稿？',
    message: `检测到本地草稿文件中有上次未保存的编辑缓冲区：「${parsed.buffer.name}」共 ${count} 条${
      when ? `，保存于 ${when}` : ''
    }。恢复后可继续编辑，保存前不会改动原文件；选择「丢弃草稿」会删除草稿并回到初始状态。`,
    confirmLabel: '恢复草稿',
    cancelLabel: '丢弃草稿',
  });
  if (!ok) {
    await clearDraftFile();
    setStamp('已丢弃本地草稿');
    return;
  }
  await restoreDraft(parsed);
}

/* ---------------- 丢弃更改 / 清空条目 ---------------- */

function resetToNoDocument() {
  state.doc = null;
  state.path = null;
  state.name = '未命名.lrc';
  state.stem = '未命名';
  state.sizeText = '';
  state.encoding = '';
  state.suggestedName = '未命名.lrc';
  state.notices = [];
  state.issues = [];
  state.stats = { count: 0, firstText: '', lastText: '' };
  state.saved = null;
  state.sourceStale = false;
  state.dirty = false;
  formatSelect.setValue('lrc');
  els.cueList.textContent = '';
  els.emptyCues.hidden = true;
  renderDocBar();
  renderMeta();
  renderIssues();
  updateCueAudioState();
  activeKey = '';
  syncActiveCue({ follow: false });
  resetHistory();
  setDirty(false);
}

/**
 * 「丢弃更改」（常驻按钮，始终可点）：
 * - 未打开文档：仅提示没有可丢弃的内容；
 * - 有未保存修改 + 有基准快照（已打开 / 已保存）：恢复到上次保存的内容与路径；
 * - 有未保存修改 + 新建未保存文档：确认后清空缓冲区回到未打开状态；
 * - 没有未保存修改（已打开 / 已保存文档）：从磁盘重新载入当前文件；
 * - 没有未保存修改的新建文档：确认后关闭回未打开状态。
 * 恢复 / 关闭后会同步清除本地草稿文件。
 */
async function discardChanges() {
  if (state.busyDialog) return;

  if (!state.doc) {
    setStamp('没有可丢弃的内容');
    toast('info', '没有可丢弃的内容', '当前尚未打开文档，也没有未保存的缓冲区。');
    return;
  }

  if (state.dirty && state.saved) {
    const base = state.saved;
    const ok = await window.ConfirmDialog.open({
      title: '丢弃未保存的更改？',
      message: `将放弃自上次打开 / 保存以来的所有修改，恢复到「${base.name}」上次保存的内容。磁盘上的文件不会被改动。`,
      confirmLabel: '丢弃更改',
      cancelLabel: '取消',
    });
    if (!ok) return;
    await enqueue(async () => {
      if (!state.saved) return;
      const snapshot = state.saved;
      state.path = snapshot.path;
      state.name = snapshot.name;
      state.stem = snapshot.stem;
      state.sizeText = snapshot.sizeText || '';
      state.encoding = snapshot.encoding || '';
      state.suggestedName = `${snapshot.stem}.${snapshot.doc.format}`;
      state.notices = [];
      const res = await call('subtitle.normalize', {
        doc: cloneJson(snapshot.doc),
        audioDurationMs: audioDurationMs(),
      });
      applyResult(res, { rebuild: true, markDirty: false });
      resetHistory();
      setDirty(false);
      await clearDraftFile();
      await refreshSourceStale();
      renderDocBar();
      const fresh = !state.sourceStale;
      setStamp(
        fresh ? '已丢弃未保存的更改' : '已还原 · 原文件已变化，保存时将另存为',
        fresh ? 'ok' : 'error'
      );
      toast('success', '已丢弃未保存的更改', `已恢复到「${snapshot.name}」上次保存的内容`);
    });
    return;
  }

  // 没有未保存修改且来自磁盘文件：从磁盘重新载入（刷新外部修改 / 恢复原内容）
  if (!state.dirty && state.saved) {
    const reloadPath = state.path || state.saved.path;
    if (reloadPath) {
      await loadDocFromInfo({ ok: true, path: reloadPath }, { reload: true });
      return;
    }
  }

  // 新建且尚未保存的文档（无论是否有修改）：确认后丢弃并关闭
  const wasDirty = state.dirty;
  const ok = await window.ConfirmDialog.open({
    title: wasDirty ? '丢弃这个未保存的新文档？' : '关闭这个未保存的新文档？',
    message: wasDirty
      ? '当前是一个尚未保存的新文档（磁盘上没有对应文件）。丢弃后会清空缓冲区并回到未打开文件的初始状态。'
      : '当前是一个尚未保存的新文档（磁盘上没有对应文件）。关闭后会清空缓冲区并回到未打开文件的初始状态，不会删除磁盘上的任何文件。',
    confirmLabel: wasDirty ? '丢弃并关闭' : '关闭文档',
    cancelLabel: '取消',
  });
  if (!ok) return;
  resetToNoDocument();
  await clearDraftFile();
  setStamp(wasDirty ? '已丢弃未保存的新文档' : '已关闭未保存的新文档');
  toast(
    'success',
    wasDirty ? '已丢弃未保存的新文档' : '已关闭未保存的新文档',
    '缓冲区已清空，磁盘文件未受影响。'
  );
}

/** 一键清空全部条目（保留 LRC 元数据标签），先二次确认。 */
async function clearCues() {
  if (!state.doc || state.busyDialog) return;
  const count = state.doc.cues.length;
  if (!count) return;
  const keepMeta = state.doc.format === 'lrc' && state.doc.meta.length > 0;
  const restoreHint = state.saved ? '；清空后可点「丢弃更改」恢复到上次保存的内容' : '';
  const ok = await window.ConfirmDialog.open({
    title: '清空全部条目？',
    message: `将清除全部 ${count} 条${keepMeta ? '，保留 LRC 元数据标签' : ''}${restoreHint}。`,
    confirmLabel: `清空 ${count} 条`,
    cancelLabel: '取消',
  });
  if (!ok) return;
  await enqueue(async () => {
    const res = await call('subtitle.clearCues', {
      doc: docPayload(),
      audioDurationMs: audioDurationMs(),
    });
    applyResult(res, { rebuild: true, markDirty: true });
    commitHistory();
    setStamp(`已清空 ${res.clearedCount} 条`);
    toast('success', '已清空全部条目', `共清除 ${res.clearedCount} 条${keepMeta ? '，元数据已保留' : ''}`);
  });
}

/* ---------------- 渲染 ---------------- */

const formatSelect = window.UiSelect.create(els.formatSelect, {
  options: [
    { value: 'lrc', label: 'LRC 歌词' },
    { value: 'srt', label: 'SRT 字幕' },
  ],
  value: 'lrc',
  onChange: (value) => {
    onFormatChange(value);
  },
});

function statsText() {
  if (!state.doc) return '尚未打开文件';
  const stats = state.stats || {};
  const count = Number(stats.count) || 0;
  if (!count) return '共 0 条';
  const first = stats.firstText || '';
  const last = stats.lastText || '';
  let range = '';
  if (first && last) range = first === last ? first : `${first} – ${last}`;
  else range = first || last;
  return `共 ${count} 条${range ? ` · ${range}` : ''}`;
}

function renderDocBar() {
  const hasDoc = Boolean(state.doc);
  els.emptyPanel.hidden = hasDoc;
  els.docPanel.hidden = !hasDoc;
  els.cuesBody.hidden = !hasDoc;
  els.noDoc.hidden = hasDoc;
  if (!hasDoc) {
    els.cuesStamp.textContent = '尚未打开文件';
    els.clearCues.disabled = true;
    els.staleChip.hidden = true;
    if (!els.renameBox.hidden) closeRenameBox();
    els.renameFile.disabled = true;
    els.renameFile.dataset.tip = '仅已保存到磁盘的文件支持重命名\n新建文档请在保存时命名';
    updateHistoryButtons();
    return;
  }
  els.renameFile.disabled = !state.path;
  els.renameFile.dataset.tip = state.path
    ? '重命名磁盘上的当前文件（同目录改名，内容不变）'
    : '仅已保存到磁盘的文件支持重命名\n新建文档请在保存时命名';
  if (!state.path && !els.renameBox.hidden) closeRenameBox();
  updateHistoryButtons();
  const fmt = state.doc.format;
  els.formatBadge.textContent = fmt.toUpperCase();
  els.formatBadge.dataset.format = fmt;
  formatSelect.setValue(fmt);
  els.docName.textContent = state.path ? state.name : `${state.stem}.${fmt}`;
  els.docName.title = state.path || els.docName.textContent;
  els.docSize.textContent = state.path ? state.sizeText : '尚未保存';
  els.docPath.textContent = state.path || '';
  els.docPath.hidden = !state.path;
  els.dirtyDot.hidden = !state.dirty;
  els.clearCues.disabled = state.doc.cues.length === 0;
  els.staleChip.hidden = !(state.path && state.sourceStale);
  els.metaPanel.hidden = fmt !== 'lrc';
  els.cuesStamp.textContent = statsText();
  updateHistoryButtons();
}

function setIssueMark(node, level) {
  node.dataset.level = level;
}

function renderIssues() {
  const items = [];
  for (const notice of state.notices) {
    items.push({ level: notice.level || 'warning', message: notice.message, cueIndex: null });
  }
  for (const issue of state.issues) items.push(issue);

  els.issueList.textContent = '';
  els.issues.hidden = items.length === 0;
  for (const item of items) {
    const li = document.createElement('li');
    li.className = 'issue';
    setIssueMark(li, item.level);

    const mark = document.createElement('span');
    mark.className = 'issue-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = item.level === 'error' ? '✕' : item.level === 'info' ? 'i' : '!';

    const text = document.createElement('span');
    text.className = 'issue-text';
    text.textContent = item.message;
    li.append(mark, text);

    if (typeof item.cueIndex === 'number') {
      li.classList.add('is-link');
      li.tabIndex = 0;
      li.title = '点击定位到对应条目';
      li.addEventListener('click', () => scrollToCue(item.cueIndex));
      li.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          scrollToCue(item.cueIndex);
        }
      });
    }
    els.issueList.appendChild(li);
  }
  paintIssueMarks();
}

function paintIssueMarks() {
  const errors = new Set();
  const warnings = new Set();
  const metaErrors = new Set();
  for (const issue of state.issues) {
    if (issue.level === 'error' && typeof issue.cueIndex === 'number') errors.add(issue.cueIndex);
    if (issue.level === 'warning' && typeof issue.cueIndex === 'number') warnings.add(issue.cueIndex);
    if (issue.level === 'error' && typeof issue.metaIndex === 'number') metaErrors.add(issue.metaIndex);
  }
  els.cueList.querySelectorAll('.cue').forEach((row) => {
    const index = Number(row.dataset.index);
    row.classList.toggle('has-error', errors.has(index));
    row.classList.toggle('has-warn', warnings.has(index) && !errors.has(index));
  });
  els.metaRows.querySelectorAll('.meta-row').forEach((row) => {
    row.classList.toggle('has-error', metaErrors.has(Number(row.dataset.index)));
  });
}

function scrollToCue(index) {
  const row = els.cueList.querySelector(`.cue[data-index="${index}"]`);
  if (!row) return;
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  row.classList.remove('flash');
  void row.offsetWidth;
  row.classList.add('flash');
}

function renderMeta() {
  const meta = state.doc ? state.doc.meta : [];
  els.metaRows.textContent = '';
  meta.forEach((rowData, index) => {
    const row = document.createElement('div');
    row.className = 'meta-row';
    row.dataset.index = String(index);

    const key = document.createElement('input');
    key.type = 'text';
    key.className = 'meta-key';
    key.value = rowData.key || '';
    key.placeholder = '标签（如 ti）';
    key.spellcheck = false;
    key.autocomplete = 'off';
    key.setAttribute('aria-label', `第 ${index + 1} 个标签名`);

    const value = document.createElement('input');
    value.type = 'text';
    value.className = 'meta-value';
    value.value = rowData.value || '';
    value.placeholder =
      (rowData.key || '').trim().toLowerCase() === 'offset' ? '如 +500 或 -300（毫秒）' : '内容';
    value.spellcheck = false;
    value.autocomplete = 'off';
    value.setAttribute('aria-label', `第 ${index + 1} 个标签内容`);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'meta-remove';
    remove.dataset.act = 'remove-meta';
    remove.dataset.tip = '删除这个标签';
    remove.title = '删除这个标签';
    remove.setAttribute('aria-label', `删除第 ${index + 1} 个标签`);
    remove.innerHTML = ICON.remove;

    row.append(key, value, remove);
    els.metaRows.appendChild(row);
  });
}

function patchMeta() {
  const meta = state.doc ? state.doc.meta : [];
  const rows = els.metaRows.querySelectorAll('.meta-row');
  if (rows.length !== meta.length) {
    renderMeta();
    return;
  }
  rows.forEach((row, index) => {
    const entry = meta[index];
    const key = row.querySelector('.meta-key');
    const value = row.querySelector('.meta-value');
    if (key && key !== document.activeElement && key.value !== (entry.key || '')) key.value = entry.key || '';
    if (value) {
      const next = entry.value || '';
      if (value !== document.activeElement && value.value !== next) value.value = next;
      const placeholder =
        (entry.key || '').trim().toLowerCase() === 'offset' ? '如 +500 或 -300（毫秒）' : '内容';
      if (value.placeholder !== placeholder) value.placeholder = placeholder;
    }
  });
}

function autoGrow(textarea) {
  textarea.style.height = 'auto';
  const next = Math.min(200, Math.max(38, textarea.scrollHeight));
  textarea.style.height = `${next}px`;
  textarea.style.overflowY = textarea.scrollHeight > 200 ? 'auto' : 'hidden';
}

function buildTimeField(index, role, value, label) {
  const field = document.createElement('div');
  field.className = 'time-field';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'time-input';
  input.dataset.role = role;
  input.value = value || '';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', `第 ${index + 1} 条${label}`);
  input.title = '支持 mm:ss.xx、mm:ss.xxx 或 hh:mm:ss,mmm；回车确认';
  field.appendChild(input);

  const pick = document.createElement('button');
  pick.type = 'button';
  pick.className = 'time-pick';
  pick.dataset.role = role;
  const tip = `取当前播放时间作为${role === 'start' ? '开始' : '结束'}时间`;
  pick.dataset.tip = tip;
  pick.title = tip;
  pick.setAttribute('aria-label', tip);
  pick.innerHTML = ICON.clock;
  field.appendChild(pick);
  return field;
}

function buildCueRow(cue, index, fmt) {
  const row = document.createElement('article');
  row.className = 'cue';
  row.dataset.index = String(index);

  const head = document.createElement('div');
  head.className = 'cue-head';

  const number = document.createElement('span');
  number.className = 'cue-no';
  number.textContent = String(index + 1).padStart(2, '0');
  head.appendChild(number);

  const times = document.createElement('div');
  times.className = 'cue-times';
  times.appendChild(buildTimeField(index, 'start', cue.startText, '开始时间'));
  if (fmt === 'srt') {
    const sep = document.createElement('span');
    sep.className = 'time-sep';
    sep.textContent = '→';
    sep.setAttribute('aria-hidden', 'true');
    times.appendChild(sep);
    times.appendChild(buildTimeField(index, 'end', cue.endText, '结束时间'));
    const duration = document.createElement('span');
    duration.className = 'cue-dur';
    duration.textContent = cue.durationText || '';
    times.appendChild(duration);
  }
  head.appendChild(times);

  const actions = document.createElement('div');
  actions.className = 'cue-actions';
  const definitions = [
    ['play', ICON.play, '从这一条开始播放'],
    ['up', ICON.up, '上移一条'],
    ['down', ICON.down, '下移一条'],
    ['remove', ICON.remove, '删除这一条'],
  ];
  for (const [act, icon, label] of definitions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = act === 'remove' ? 'cue-act danger' : 'cue-act';
    button.dataset.act = act;
    button.dataset.tip = label;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = icon;
    actions.appendChild(button);
  }
  head.appendChild(actions);
  row.appendChild(head);

  const textarea = document.createElement('textarea');
  textarea.className = 'cue-text';
  textarea.rows = 1;
  textarea.spellcheck = false;
  textarea.placeholder = fmt === 'srt' ? '字幕文本（换行可写多行）' : '歌词文本（换行可写翻译行）';
  textarea.value = cue.text || '';
  textarea.setAttribute('aria-label', `第 ${index + 1} 条文本`);
  row.appendChild(textarea);
  autoGrow(textarea);
  return row;
}

function renderCues() {
  const fmt = state.doc ? state.doc.format : 'lrc';
  const cues = state.doc ? state.doc.cues : [];
  els.cueList.textContent = '';
  for (const [index, cue] of cues.entries()) {
    els.cueList.appendChild(buildCueRow(cue, index, fmt));
  }
  els.emptyCues.hidden = cues.length > 0;
  updateCueAudioState();
  // 条目行是新建的：强制按当前播放时间重刷高亮与常驻播放条（不触发自动滚动）
  activeKey = '';
  syncActiveCue({ follow: false });
}

function patchCues() {
  const cues = state.doc ? state.doc.cues : [];
  els.cueList.querySelectorAll('.cue').forEach((row, index) => {
    const cue = cues[index];
    if (!cue) return;
    row.querySelectorAll('.time-input').forEach((input) => {
      const next = input.dataset.role === 'start' ? cue.startText : cue.endText;
      if (input !== document.activeElement && input.value !== next) input.value = next;
    });
    const duration = row.querySelector('.cue-dur');
    if (duration) duration.textContent = cue.durationText || '';
    const textarea = row.querySelector('.cue-text');
    if (textarea && textarea !== document.activeElement && textarea.value !== cue.text) {
      textarea.value = cue.text;
      autoGrow(textarea);
    }
  });
}

/** 应用一次后端返回（normalize / 各编辑操作 / serialize 都走这里）。 */
function applyResult(res, { rebuild = true, markDirty = true } = {}) {
  if (!res || !res.doc) return;
  state.doc = res.doc;
  state.issues = res.issues || [];
  state.stats = res.stats || { count: 0, firstText: '', lastText: '' };
  if (markDirty) {
    setDirty(true);
  }
  renderDocBar();
  if (rebuild) {
    renderMeta();
    renderCues();
  } else {
    patchMeta();
    patchCues();
  }
  renderIssues();
}

/* ---------------- 编辑操作 ---------------- */

function normalizeNow({ rebuild = false, markDirty = true, history = 'fold' } = {}) {
  if (!state.doc) return Promise.resolve();
  return enqueue(async () => {
    if (!state.doc) return;
    const res = await call('subtitle.normalize', {
      doc: docPayload(),
      audioDurationMs: audioDurationMs(),
    });
    applyResult(res, { rebuild, markDirty });
    if (history === 'fold') foldHistory();
    else if (history === 'push') commitHistory();
  });
}

function addCue(startMs) {
  if (!state.doc) return Promise.resolve();
  return enqueue(async () => {
    const params = { doc: docPayload(), audioDurationMs: audioDurationMs() };
    if (startMs !== undefined && startMs !== null) params.startMs = startMs;
    const res = await call('subtitle.addCue', params);
    applyResult(res, { rebuild: true, markDirty: true });
    commitHistory();
    const row = els.cueList.querySelector(`.cue[data-index="${res.addedIndex}"]`);
    if (row) {
      row.scrollIntoView({ block: 'nearest' });
      const textarea = row.querySelector('.cue-text');
      if (textarea) textarea.focus();
    }
    setStamp(`已新增第 ${res.addedIndex + 1} 条`);
  });
}

function removeCueRow(index) {
  if (!state.doc) return Promise.resolve();
  return enqueue(async () => {
    const res = await call('subtitle.removeCue', {
      doc: docPayload(),
      index,
      audioDurationMs: audioDurationMs(),
    });
    applyResult(res, { rebuild: true, markDirty: true });
    commitHistory();
    setStamp(`已删除第 ${res.removedIndex + 1} 条`);
  });
}

function moveCueRow(index, dir) {
  if (!state.doc) return Promise.resolve();
  return enqueue(async () => {
    const res = await call('subtitle.moveCue', {
      doc: docPayload(),
      index,
      dir,
      audioDurationMs: audioDurationMs(),
    });
    applyResult(res, { rebuild: true, markDirty: true });
    commitHistory();
    const row = els.cueList.querySelector(`.cue[data-index="${res.movedIndex}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
  });
}

function sortCues() {
  if (!state.doc) return Promise.resolve();
  return enqueue(async () => {
    const res = await call('subtitle.sortCues', {
      doc: docPayload(),
      audioDurationMs: audioDurationMs(),
    });
    applyResult(res, { rebuild: true, markDirty: true });
    commitHistory();
    setStamp('已按时间排序');
    toast('success', '已按时间排序', `共 ${res.stats.count} 条`);
  });
}

function shiftCues() {
  if (!state.doc) return Promise.resolve();
  const delta = Number(els.shiftMs.value);
  if (!Number.isFinite(delta) || !Number.isInteger(delta)) {
    toast('warning', '偏移量无效', '请输入整数毫秒，例如 500 或 -500。');
    return Promise.resolve();
  }
  if (delta === 0) {
    toast('info', '偏移量为 0', '输入正数整体延后，负数整体提前，例如 500 或 -500。');
    return Promise.resolve();
  }
  return enqueue(async () => {
    const res = await call('subtitle.shift', {
      doc: docPayload(),
      deltaMs: delta,
      audioDurationMs: audioDurationMs(),
    });
    applyResult(res, { rebuild: false, markDirty: true });
    commitHistory();
    els.shiftMs.value = '0';
    els.shiftMs.dispatchEvent(new Event('input', { bubbles: true }));
    setStamp(`已整体偏移 ${delta > 0 ? '+' : ''}${delta} ms`);
    toast(
      'success',
      '已整体偏移',
      `${delta > 0 ? '延后' : '提前'} ${Math.abs(delta)} ms · 共 ${res.stats.count} 条`
    );
  });
}

function pickCurrentTime(index, role) {
  if (!state.doc) return Promise.resolve();
  if (!state.audio) {
    toast('warning', '还没有载入音频', '先在「音频预览」中选择或拖入一个音频文件，再把当前播放时间填入。');
    return Promise.resolve();
  }
  const ms = Math.max(0, Math.round((els.audio.currentTime || 0) * 1000));
  return enqueue(async () => {
    const res = await call('subtitle.setCueTime', {
      doc: docPayload(),
      index,
      role,
      ms,
      audioDurationMs: audioDurationMs(),
    });
    applyResult(res, { rebuild: false, markDirty: true });
    commitHistory();
    const label = role === 'start' ? '开始' : '结束';
    setStamp(`第 ${index + 1} 条${label}时间已设为 ${res.valueText}`);
  });
}

function playFromCue(index) {
  if (!state.audio) {
    toast('warning', '还没有载入音频', '先在「音频预览」中选择或拖入一个音频文件，才可以试听。');
    return;
  }
  const cue = state.doc ? state.doc.cues[index] : null;
  if (!cue || typeof cue.startMs !== 'number') {
    toast('warning', '无法试听这一条', '这一条的开始时间还无法识别，请先修正时间格式。');
    return;
  }
  els.audio.currentTime = Math.max(0, cue.startMs / 1000);
  refreshProgress();
  els.audio.play().catch((error) => {
    const reason =
      error && error.name === 'NotSupportedError'
        ? '当前音频格式无法在页内播放（解码失败），仍可以继续手动编辑时间。'
        : (error && error.message) || '未知错误';
    setPlayerHint(`无法播放：${reason}`, 'error');
    toast('error', '播放失败', reason);
  });
}

function addCueAtCurrentTime() {
  if (!state.audio) {
    toast('warning', '还没有载入音频', '先载入音频并播放到想插入的位置。');
    return;
  }
  const ms = Math.max(0, Math.round((els.audio.currentTime || 0) * 1000));
  addCue(ms);
}

/* ---------------- 文件：打开 / 新建 / 保存 / 复制 ---------------- */

async function confirmDiscard(actionLabel) {
  if (!state.doc || !state.dirty) return true;
  return window.ConfirmDialog.open({
    title: '丢弃未保存的修改？',
    message: `当前文档还有未保存的修改，${actionLabel}会丢失这些修改。`,
    confirmLabel: '继续',
    cancelLabel: '取消',
  });
}

async function openFileDialog() {
  if (state.busyDialog) return;
  if (!(await confirmDiscard('打开其它文件'))) return;
  state.busyDialog = true;
  setStamp('等待选择文件…');
  try {
    const info = await shell('files.open', {
      title: '打开歌词 / 字幕文件',
      extensions: DOC_EXTENSIONS,
    });
    if (info.canceled) {
      setStamp('已取消');
      return;
    }
    await loadDocFromInfo(info);
  } catch (error) {
    setStamp(`打开失败：${error.message}`, 'error');
    toast('error', '打开文件失败', error.message);
  } finally {
    state.busyDialog = false;
  }
}

async function loadDocFromInfo(info, { reload = false } = {}) {
  if (!info || info.ok === false) {
    const reason = (info && info.reason) || '这个文件无法打开';
    setStamp(reason, 'error');
    toast('error', '无法打开文件', reason);
    return;
  }
  setStamp('解析文件…');
  try {
    const res = await call('subtitle.open', { path: info.path });
    state.path = res.file.path;
    state.name = res.file.name;
    state.stem = res.file.stem;
    state.sizeText = res.file.sizeText || '';
    state.encoding = res.file.encoding || '';
    state.suggestedName = `${state.stem}.${res.doc.format}`;
    state.notices = res.notices || [];
    state.saved = {
      doc: cloneJson(res.doc),
      path: res.file.path,
      name: res.file.name,
      stem: res.file.stem,
      sizeText: res.file.sizeText || '',
      encoding: res.file.encoding || '',
      sourceMtimeMs: typeof res.file.mtimeMs === 'number' ? res.file.mtimeMs : null,
      sourceSizeBytes: typeof res.file.sizeBytes === 'number' ? res.file.sizeBytes : null,
    };
    state.sourceStale = false;
    state.draftWarned = false;
    await clearDraftFile();
    setDirty(false);
    applyResult(res, { rebuild: true, markDirty: false });
    resetHistory();
    if (reload) {
      setStamp(`已从磁盘重新载入 · ${res.file.name}`, 'ok');
      toast('success', '已从磁盘重新载入', `${res.file.name} · ${res.stats.count} 条`);
    } else {
      setStamp(`${res.file.name} · ${res.file.encoding || 'UTF-8'}`, 'ok');
      toast('success', '已打开文件', `${res.file.name} · ${res.stats.count} 条`);
    }
    if (state.notices.length) {
      toast('warning', '有内容未识别', `共 ${state.notices.length} 条解析提示，详见条目列表上方。`);
    }
    if (res.audio) loadAudioInfo(res.audio, true);
  } catch (error) {
    setStamp(`解析失败：${error.message}`, 'error');
    toast('error', '解析失败', error.message);
  }
}

async function acceptDocDrop(file) {
  const filePath = file && file.path;
  const name = (file && file.name) || '';
  if (!filePath) {
    toast('error', '无法读取拖入的文件', '没有拿到文件路径，请改用「打开文件」按钮。');
    return;
  }
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (!DOC_EXTENSIONS.includes(ext)) {
    toast('warning', '不支持的文件类型', `只能拖入 .lrc / .srt 文件，当前是「${name || filePath}」。`);
    return;
  }
  if (!(await confirmDiscard('打开其它文件'))) return;
  setStamp('校验文件…');
  try {
    const info = await shell('files.inspect', { path: filePath, extensions: DOC_EXTENSIONS });
    await loadDocFromInfo(info);
  } catch (error) {
    setStamp(`校验失败：${error.message}`, 'error');
    toast('error', '校验文件失败', error.message);
  }
}

async function newDoc(format) {
  if (state.busyDialog) return;
  if (!(await confirmDiscard(`新建空白 ${format.toUpperCase()} 文档`))) return;
  setStamp('创建空白文档…');
  try {
    const res = await call('subtitle.empty', { format });
    state.path = null;
    state.name = `未命名.${format}`;
    state.stem = '未命名';
    state.sizeText = '';
    state.encoding = '';
    state.suggestedName = res.suggestedName || state.name;
    state.notices = [];
    state.saved = null;
    state.sourceStale = false;
    state.draftWarned = false;
    await clearDraftFile();
    setDirty(false);
    applyResult(res, { rebuild: true, markDirty: false });
    resetHistory();
    setStamp(`已新建空白 ${format.toUpperCase()} 文档`);
    toast('info', `已新建 ${format.toUpperCase()} 文档`, '填写条目后点「保存」时再选择位置');
  } catch (error) {
    setStamp(`新建失败：${error.message}`, 'error');
    toast('error', '新建失败', error.message);
  }
}

async function onFormatChange(target) {
  if (!state.doc || state.doc.format === target) return;
  const from = state.doc.format;
  if ((state.issues || []).some((item) => item.level === 'error')) {
    formatSelect.setValue(from);
    toast('warning', '请先修正错误', '当前存在错误项，修正后才能转换格式。');
    return;
  }
  if (state.doc.cues.length > 0) {
    const confirmed = await window.ConfirmDialog.open({
      title: `转换为 ${target.toUpperCase()}？`,
      message:
        from === 'lrc'
          ? 'LRC 没有结束时间：转换为 SRT 后，每条结束时间按「下一条的起点」推算，最后一条默认 +5 秒（已载入音频时不会超过音频结尾）。转换后不会覆盖原文件，保存时会让你选择新位置。'
          : 'SRT 的结束时间会被丢弃（LRC 只保留开始时间）；同一条的多行文本会写成同一时间戳的多行。转换后不会覆盖原文件，保存时会让你选择新位置。',
      confirmLabel: '转换',
      cancelLabel: '取消',
    });
    if (!confirmed) {
      formatSelect.setValue(from);
      return;
    }
  }
  await enqueue(async () => {
    try {
      const res = await call('subtitle.convert', {
        doc: docPayload(),
        targetFormat: target,
        stem: state.stem || '未命名',
        audioDurationMs: audioDurationMs(),
      });
      state.path = null;
      state.name = `${state.stem}.${target}`;
      state.sizeText = '';
      state.suggestedName = res.suggestedName || state.name;
      applyResult(res, { rebuild: true, markDirty: true });
      commitHistory();
      setStamp(`已转换为 ${target.toUpperCase()} · 保存时选择新位置`);
      toast('success', `已转换为 ${target.toUpperCase()}`, `共 ${res.stats.count} 条`);
    } catch (error) {
      formatSelect.setValue(state.doc ? state.doc.format : from);
      throw error;
    }
  });
}

/* ---------------- 重命名已保存文件 ---------------- */

let renameBusy = false;

function openRenameBox() {
  if (!state.doc || !state.path || state.busyDialog) return;
  els.docName.hidden = true;
  els.renameBox.hidden = false;
  els.renameInput.value = state.name;
  els.renameInput.focus();
  const dot = state.name.lastIndexOf('.');
  els.renameInput.setSelectionRange(0, dot > 0 ? dot : state.name.length);
}

function closeRenameBox() {
  els.renameBox.hidden = true;
  els.docName.hidden = false;
}

/** 提交就地重命名：只改磁盘上的文件名（同目录），当前路径 / 名称 / 草稿同步更新。 */
function submitRename() {
  if (renameBusy || els.renameBox.hidden) return Promise.resolve();
  if (!state.doc || !state.path) {
    closeRenameBox();
    return Promise.resolve();
  }
  const oldName = state.name;
  const newName = els.renameInput.value.trim();
  if (!newName) {
    toast('warning', '文件名不能为空', '请输入新的文件名，例如 歌曲名.lrc。');
    els.renameInput.focus();
    return Promise.resolve();
  }
  if (newName === oldName) {
    closeRenameBox();
    return Promise.resolve();
  }
  renameBusy = true;
  return enqueue(async () => {
    try {
      const res = await call('subtitle.renameFile', { path: state.path, newName });
      state.path = res.path;
      state.name = res.name;
      state.stem = res.stem || state.name.replace(/\.[^.]+$/, '');
      state.suggestedName = `${state.stem}.${state.doc.format}`;
      if (res.sizeText) state.sizeText = res.sizeText;
      if (state.saved) {
        state.saved.path = res.path;
        state.saved.name = res.name;
        state.saved.stem = state.stem;
      }
      closeRenameBox();
      renderDocBar();
      if (state.dirty) scheduleDraftWrite();
      setStamp(`已重命名为 ${res.name}`, 'ok');
      toast('success', '已重命名', `${oldName} → ${res.name}`);
    } finally {
      renameBusy = false;
    }
  });
}

function saveDoc(saveAs) {
  if (!state.doc || state.busyDialog) return Promise.resolve();
  return enqueue(async () => {
    if (!state.doc) return;
    const res = await call('subtitle.serialize', {
      doc: docPayload(),
      audioDurationMs: audioDurationMs(),
      stem: state.stem || '未命名',
    });
    applyResult(res, { rebuild: false, markDirty: false });
    if (res.suggestedName) state.suggestedName = res.suggestedName;
    if (!res.canSave) {
      const firstError = (res.issues || []).find((item) => item.level === 'error');
      const message = firstError ? firstError.message : '请先修正错误项';
      setStamp(message, 'error');
      toast('error', '无法保存', message);
      if (firstError && typeof firstError.cueIndex === 'number') scrollToCue(firstError.cueIndex);
      return;
    }
    let target = state.path;
    // 写回原文件前核对磁盘现状：原文件被外部修改 / 删除时不直接覆盖，改为另存为
    if (!saveAs && target && state.saved && state.saved.path === target && state.saved.sourceMtimeMs != null) {
      if (!(await sourceStateMatchesSaved())) {
        state.sourceStale = true;
        renderDocBar();
        toast(
          'warning',
          '原文件已变化',
          `「${state.saved.name}」自上次打开 / 保存后已被修改或删除，改为另存为，不会直接覆盖原文件。`
        );
        target = null;
      }
    }
    if (saveAs || !target) {
      state.busyDialog = true;
      setStamp('等待选择保存位置…');
      try {
        const picked = await shell('files.saveAs', {
          title: '保存歌词 / 字幕',
          suggestedName: state.suggestedName || `${state.stem}.${state.doc.format}`,
          extensions: [state.doc.format],
        });
        if (picked.canceled) {
          setStamp('已取消保存');
          return;
        }
        target = picked.path;
      } finally {
        state.busyDialog = false;
      }
      const fmt = state.doc.format;
      if (!String(target).toLowerCase().endsWith(`.${fmt}`)) {
        setStamp('保存路径扩展名不符', 'error');
        toast('warning', '文件名扩展名不符', `当前格式是 ${fmt.toUpperCase()}，请使用 .${fmt} 结尾的文件名。`);
        return;
      }
    }
    setStamp('写入中…');
    const out = await shell('files.write', { path: target, content: res.text });
    const finalPath = out.path || target;
    state.path = finalPath;
    state.name = out.name || state.name;
    const dot = state.name.lastIndexOf('.');
    state.stem = dot > 0 ? state.name.slice(0, dot) : state.name;
    state.sizeText = out.bytesText || '';
    state.encoding = 'UTF-8';
    state.suggestedName = `${state.stem}.${state.doc.format}`;
    const sourceInfo = await readSourceState(finalPath);
    state.saved = {
      doc: cloneJson(state.doc),
      path: finalPath,
      name: state.name,
      stem: state.stem,
      sizeText: state.sizeText,
      encoding: state.encoding,
      sourceMtimeMs: sourceInfo.sourceMtimeMs,
      sourceSizeBytes: sourceInfo.sourceSizeBytes,
    };
    state.sourceStale = false;
    setDirty(false);
    await clearDraftFile();
    renderDocBar();
    const note = out.overwrote ? '已覆盖保存' : '已保存';
    setStamp(`${note} · ${out.bytesText}`, 'ok');
    toast('success', note, `${state.name} · ${out.bytesText}`);
  });
}

function copyAll() {
  if (!state.doc) return Promise.resolve();
  return enqueue(async () => {
    const res = await call('subtitle.serialize', {
      doc: docPayload(),
      audioDurationMs: audioDurationMs(),
      stem: state.stem || '未命名',
    });
    applyResult(res, { rebuild: false, markDirty: false });
    if (!res.canSave) {
      const firstError = (res.issues || []).find((item) => item.level === 'error');
      const message = firstError ? firstError.message : '请先修正错误项';
      setStamp(message, 'error');
      toast('error', '无法复制', message);
      return;
    }
    try {
      const out = await shell('clipboard.write', { text: res.text });
      setStamp('已复制全文', 'ok');
      toast('success', '已复制全文', `${res.doc.format.toUpperCase()} · ${out.length} 个字符`);
    } catch (error) {
      setStamp(`复制失败：${error.message}`, 'error');
      toast('error', '复制失败', error.message);
    }
  });
}

/* ---------------- 音频预览与打轴 ---------------- */

let previewWarned = false;

/* 预览跟播：高亮当前播放条目、常驻播放条显示当前歌词；用户手动滚动后 3 秒内不抢滚动 */
const FOLLOW_HOLD_MS = 3000;
let progressRaf = 0;
let followAnimRaf = 0;
let followAnimating = false;
let activeKey = '';
let activeIndexes = [];
let followHoldUntil = 0;
let autoFollow = true; // 自动翻页开关：每次进入页面默认开启，不持久化
let spaceWarned = false;

function formatClock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

function formatPrecise(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.00';
  const centis = Math.floor(seconds * 100);
  const h = Math.floor(centis / 360000);
  const m = Math.floor((centis % 360000) / 6000);
  const s = Math.floor((centis % 6000) / 100);
  const cs = centis % 100;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

/** 严格晚于 fromMs 的最近一个开始时间（用于没有明确结束时间的条目推算有效区间）。 */
function nextStartAfter(cues, fromMs) {
  let next = null;
  for (const cue of cues) {
    if (typeof cue.startMs !== 'number' || cue.startMs <= fromMs) continue;
    if (next === null || cue.startMs < next) next = cue.startMs;
  }
  return next;
}

/**
 * 当前播放位置 ms 命中的条目序号：
 * - SRT：startMs ≤ ms < endMs（缺少 endMs 时算到下一条开始）；
 * - LRC：取不晚于 ms 的最近开始时间，同时间戳的多条（如原文 + 翻译）一起高亮。
 */
function findActiveCues(ms) {
  const cues = state.doc ? state.doc.cues : [];
  if (!cues.length || !Number.isFinite(ms)) return [];
  const active = [];
  if (state.doc.format === 'srt') {
    for (let i = 0; i < cues.length; i += 1) {
      const cue = cues[i];
      if (typeof cue.startMs !== 'number' || ms < cue.startMs) continue;
      if (typeof cue.endMs === 'number') {
        if (ms < cue.endMs) active.push(i);
      } else {
        const next = nextStartAfter(cues, cue.startMs);
        if (next === null || ms < next) active.push(i);
      }
    }
    return active;
  }
  let latest = null;
  for (const cue of cues) {
    if (typeof cue.startMs !== 'number' || cue.startMs > ms) continue;
    if (latest === null || cue.startMs > latest) latest = cue.startMs;
  }
  if (latest === null) return [];
  cues.forEach((cue, index) => {
    if (cue.startMs === latest) active.push(index);
  });
  return active;
}

function cueLineText(cue) {
  const text = (cue && cue.text) || '';
  for (const line of text.split('\n')) {
    if (line.trim()) return line.trim();
  }
  return '';
}

function paintActiveRows(indexes) {
  els.cueList.querySelectorAll('.cue.is-current').forEach((row) => row.classList.remove('is-current'));
  for (const index of indexes) {
    const row = els.cueList.querySelector(`.cue[data-index="${index}"]`);
    if (row) row.classList.add('is-current');
  }
}

function paintNowLine(indexes) {
  const cues = state.doc ? state.doc.cues : [];
  const first = indexes.length ? cues[indexes[0]] : null;
  if (!first) {
    els.nowLine.classList.remove('has-cue');
    setText(els.nowIndex, '—');
    setText(els.nowText, state.audio ? '当前时间没有对应歌词' : '未载入音频');
    return;
  }
  const extra = indexes.length > 1 ? ` +${indexes.length - 1}` : '';
  els.nowLine.classList.add('has-cue');
  setText(els.nowIndex, `第 ${String(indexes[0] + 1).padStart(2, '0')} 条${extra}`);
  setText(els.nowText, cueLineText(first) || '（空行）');
}

/** 用户主动滚动（滚轮 / 触摸 / 翻页键）后暂停自动跟播一小段时间，避免和用户抢滚动。 */
function markManualScroll() {
  followHoldUntil = performance.now() + FOLLOW_HOLD_MS;
  cancelFollowScroll();
}

function cancelFollowScroll() {
  if (followAnimRaf) {
    cancelAnimationFrame(followAnimRaf);
    followAnimRaf = 0;
  }
  followAnimating = false;
}

/** 用 rAF 把条目平滑滚到播放条下方的可视区中央（可被手动滚动随时打断）。 */
function scrollRowToCenter(row) {
  cancelFollowScroll();
  const start = window.scrollY;
  const rect = row.getBoundingClientRect();
  const dockBottom = Math.max(0, els.playerDock.getBoundingClientRect().bottom);
  const viewCenter = (dockBottom + window.innerHeight) / 2;
  const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const target = Math.min(max, Math.max(0, start + rect.top + rect.height / 2 - viewCenter));
  const delta = target - start;
  if (Math.abs(delta) < 2) return;
  followAnimating = true;
  const duration = Math.min(420, Math.max(180, Math.abs(delta) * 0.45));
  const began = performance.now();
  const step = (now) => {
    followAnimRaf = 0;
    const t = Math.min(1, (now - began) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    window.scrollTo(0, start + delta * eased);
    if (t < 1) {
      followAnimRaf = requestAnimationFrame(step);
    } else {
      // 最后一帧的 scroll 事件会在下一帧之前派发，等这一拍过去再恢复「手动滚动」判定
      followAnimRaf = requestAnimationFrame(() => {
        followAnimRaf = 0;
        followAnimating = false;
      });
    }
  };
  followAnimRaf = requestAnimationFrame(step);
}

function canAutoFollow() {
  if (performance.now() < followHoldUntil) return false;
  if (state.dragging) return false;
  const focused = document.activeElement;
  if (
    focused &&
    els.cueList.contains(focused) &&
    (focused.tagName === 'TEXTAREA' || focused.tagName === 'INPUT')
  ) {
    return false; // 正在编辑某一条时不要把列表滚走
  }
  return true;
}

function isRowInView(row) {
  const rect = row.getBoundingClientRect();
  const dockRect = els.playerDock.getBoundingClientRect();
  const top = (dockRect.height ? dockRect.bottom : 0) + 12;
  const bottom = window.innerHeight - 24;
  return rect.top >= top && rect.bottom <= bottom;
}

function followActiveRow(index) {
  if (!autoFollow) return;
  if (!canAutoFollow()) return;
  const row = els.cueList.querySelector(`.cue[data-index="${index}"]`);
  if (!row || isRowInView(row)) return;
  scrollRowToCenter(row);
}

/** 切换自动翻页：关闭时立即停掉进行中的跟播滚动；重新开启时立刻定位到当前条目。 */
function setAutoFollow(enabled, { followNow = true } = {}) {
  autoFollow = Boolean(enabled);
  els.autoFollowToggle.setAttribute('aria-checked', String(autoFollow));
  if (!autoFollow) {
    cancelFollowScroll();
    return;
  }
  followHoldUntil = 0;
  if (followNow && activeIndexes.length) followActiveRow(activeIndexes[0]);
}

/** 根据当前播放时间刷新当前条目高亮、常驻播放条的当前歌词，并在需要时自动滚动到当前条目。 */
function syncActiveCue({ follow = true } = {}) {
  const ms = Math.round((els.audio.currentTime || 0) * 1000);
  const indexes = state.doc && state.audio && !els.audio.ended ? findActiveCues(ms) : [];
  const key = indexes.join(',');
  activeIndexes = indexes;
  if (key !== activeKey) {
    activeKey = key;
    paintActiveRows(indexes);
    if (follow && indexes.length && !els.audio.paused) followActiveRow(indexes[0]);
  }
  paintNowLine(indexes);
}

function setPlayerHint(text, tone) {
  els.playerHint.textContent = text || '';
  els.playerHint.classList.toggle('error', tone === 'error');
}

function warnPreview(message) {
  if (previewWarned) return;
  previewWarned = true;
  toast('warning', '预览不可用', message);
}

function paintProgress(ratio) {
  const percent = Math.min(100, Math.max(0, ratio * 100));
  els.trackFill.style.width = `${percent}%`;
  els.trackKnob.style.left = `${percent}%`;
  els.track.setAttribute('aria-valuenow', String(Math.round(percent)));
}

function paintTime(current, duration) {
  setText(els.time, `${formatClock(current)} / ${formatClock(duration)}`);
}

function paintAudioCurrent(seconds) {
  setText(els.audioCurrent, `当前 ${formatPrecise(seconds)}`);
}

function refreshProgress() {
  const duration = els.audio.duration;
  const current = els.audio.currentTime || 0;
  const ratio = Number.isFinite(duration) && duration > 0 ? current / duration : 0;
  paintProgress(ratio);
  paintTime(current, Number.isFinite(duration) ? duration : 0);
  paintAudioCurrent(current);
  syncActiveCue();
}

function startProgressLoop() {
  if (progressRaf) return;
  const step = () => {
    progressRaf = 0;
    if (!state.audio || els.audio.paused || els.audio.ended) return;
    refreshProgress();
    progressRaf = requestAnimationFrame(step);
  };
  progressRaf = requestAnimationFrame(step);
}

function stopProgressLoop() {
  if (!progressRaf) return;
  cancelAnimationFrame(progressRaf);
  progressRaf = 0;
}

function updateCueAudioState() {
  els.cueList.dataset.audio = state.audio ? '1' : '0';
  els.playerDock.hidden = !state.audio;
}

function loadAudioInfo(info, auto = false) {
  if (!info || !info.url) return;
  state.audio = { path: info.path || '', name: info.name || info.path || '音频', url: info.url };
  previewWarned = false;
  spaceWarned = false;
  stopProgressLoop();
  els.audio.pause();
  els.audio.src = info.url;
  els.audio.load();
  els.playerWrap.hidden = false;
  els.audioDrop.hidden = true;
  els.audioName.textContent = state.audio.name;
  els.audioName.title = state.audio.path || state.audio.name;
  els.play.classList.remove('playing');
  els.play.setAttribute('aria-label', '播放');
  setPlayerHint('');
  paintProgress(0);
  paintTime(0, 0);
  paintAudioCurrent(0);
  els.audioStamp.textContent = auto ? '已自动匹配同名音频' : info.sizeText || '';
  updateCueAudioState();
  activeKey = '';
  syncActiveCue({ follow: false });
  if (auto) toast('info', '已载入同名音频', state.audio.name);
}

async function pickAudio() {
  if (state.busyDialog) return;
  state.busyDialog = true;
  try {
    const info = await shell('files.open', {
      title: '选择音频文件（可选）',
      extensions: AUDIO_EXTENSIONS,
    });
    if (info.canceled) return;
    if (!info.ok) {
      toast('error', '音频无法使用', info.reason || '这个文件无法打开');
      return;
    }
    loadAudioInfo(info);
    toast('success', '音频已载入', info.name);
  } catch (error) {
    toast('error', '选择音频失败', error.message);
  } finally {
    state.busyDialog = false;
  }
}

async function acceptAudioDrop(file) {
  const filePath = file && file.path;
  if (!filePath) {
    toast('error', '无法读取拖入的音频', '没有拿到文件路径，请改用「选择音频…」按钮。');
    return;
  }
  const name = (file.name || '').toLowerCase();
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot + 1) : '';
  if (!AUDIO_EXTENSIONS.includes(ext)) {
    toast('warning', '不支持的音频类型', '支持 MP3 / FLAC / WAV / M4A / AAC / OGG / OPUS 等常见格式。');
    return;
  }
  try {
    const info = await shell('files.inspect', { path: filePath, extensions: AUDIO_EXTENSIONS });
    if (!info.ok) {
      toast('error', '音频无法使用', info.reason || '这个文件无法打开');
      return;
    }
    loadAudioInfo(info);
    toast('success', '音频已载入', info.name);
  } catch (error) {
    toast('error', '校验音频失败', error.message);
  }
}

function togglePlay() {
  if (!state.audio) return;
  if (els.audio.paused) {
    els.audio.play().catch((error) => {
      setPlayerHint(`无法播放：${error.message}`, 'error');
      const reason =
        error && error.name === 'NotSupportedError'
          ? '当前格式无法在页内播放（解码失败），但仍可以手动编辑时间。'
          : (error && error.message) || '未知错误';
      toast('error', '播放失败', reason);
    });
  } else {
    els.audio.pause();
  }
}

function seekFromPointer(clientX) {
  const rect = els.track.getBoundingClientRect();
  if (!rect.width) return;
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const duration = els.audio.duration;
  paintProgress(ratio);
  if (Number.isFinite(duration) && duration > 0) {
    els.audio.currentTime = ratio * duration;
    paintTime(els.audio.currentTime, duration);
    paintAudioCurrent(els.audio.currentTime);
  }
  syncActiveCue({ follow: false });
}

/* ---------------- 事件绑定 ---------------- */

document.querySelectorAll('[data-action="open"]').forEach((button) => {
  button.addEventListener('click', openFileDialog);
});
document.querySelectorAll('[data-action="new-lrc"]').forEach((button) => {
  button.addEventListener('click', () => newDoc('lrc'));
});
document.querySelectorAll('[data-action="new-srt"]').forEach((button) => {
  button.addEventListener('click', () => newDoc('srt'));
});

els.save.addEventListener('click', () => saveDoc(false));
els.undo.addEventListener('click', () => {
  undo();
});
els.redo.addEventListener('click', () => {
  redo();
});
els.saveAs.addEventListener('click', () => saveDoc(true));
els.renameFile.addEventListener('click', openRenameBox);
els.renameCancel.addEventListener('click', closeRenameBox);
els.renameConfirm.addEventListener('click', () => {
  submitRename();
});
els.renameInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    submitRename();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeRenameBox();
  }
});
els.copyAll.addEventListener('click', copyAll);
els.discard.addEventListener('click', () => {
  discardChanges().catch(handleError);
});
els.clearCues.addEventListener('click', () => {
  clearCues().catch(handleError);
});
els.addCue.addEventListener('click', () => addCue());
els.sortCues.addEventListener('click', sortCues);
els.shiftApply.addEventListener('click', shiftCues);
els.pickAudio.addEventListener('click', pickAudio);
els.changeAudio.addEventListener('click', pickAudio);
els.play.addEventListener('click', togglePlay);
els.addAtTime.addEventListener('click', addCueAtCurrentTime);
els.addAtTimeDock.addEventListener('click', addCueAtCurrentTime);
els.autoFollowToggle.addEventListener('click', () => setAutoFollow(!autoFollow));

/* ---------------- 元数据标签事件 ---------------- */

els.metaAdd.addEventListener('click', () => {
  if (!state.doc || state.doc.format !== 'lrc') return;
  if (state.doc.meta.length >= 200) {
    toast('warning', '标签数量已达上限', '最多支持 200 个元数据标签。');
    return;
  }
  state.doc.meta.push({ key: '', value: '' });
  renderMeta();
  const rows = els.metaRows.querySelectorAll('.meta-row');
  const last = rows[rows.length - 1];
  const keyInput = last ? last.querySelector('.meta-key') : null;
  if (keyInput) keyInput.focus();
});

els.metaRows.addEventListener('input', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !state.doc) return;
  const row = target.closest('.meta-row');
  const entry = row ? state.doc.meta[Number(row.dataset.index)] : null;
  if (!entry) return;
  let field = '';
  if (target.classList.contains('meta-key')) {
    entry.key = target.value;
    field = 'key';
  } else if (target.classList.contains('meta-value')) {
    entry.value = target.value;
    field = 'value';
  } else return;
  setDirty(true);
  commitHistory({ coalesceKey: `meta:${row.dataset.index}:${field}` });
});

els.metaRows.addEventListener('change', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !state.doc) return;
  if (target.classList.contains('meta-key') || target.classList.contains('meta-value')) normalizeNow();
});

els.metaRows.addEventListener('click', (event) => {
  const button = event.target.closest('.meta-remove');
  if (!button || !state.doc) return;
  const row = button.closest('.meta-row');
  if (!row) return;
  state.doc.meta.splice(Number(row.dataset.index), 1);
  setDirty(true);
  commitHistory();
  normalizeNow();
});

els.metaRows.addEventListener('keydown', (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement && event.key === 'Enter') {
    event.preventDefault();
    target.blur();
  }
});

/* ---------------- 条目列表事件 ---------------- */

els.cueList.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const pick = target.closest('.time-pick');
  if (pick) {
    const row = pick.closest('.cue');
    if (row) pickCurrentTime(Number(row.dataset.index), pick.dataset.role);
    return;
  }
  const action = target.closest('.cue-act');
  if (!action) return;
  const row = action.closest('.cue');
  if (!row) return;
  const index = Number(row.dataset.index);
  if (action.dataset.act === 'play') playFromCue(index);
  else if (action.dataset.act === 'up') moveCueRow(index, -1);
  else if (action.dataset.act === 'down') moveCueRow(index, 1);
  else if (action.dataset.act === 'remove') removeCueRow(index);
});

els.cueList.addEventListener('input', (event) => {
  const target = event.target;
  if (!state.doc || !(target instanceof Element)) return;
  const row = target.closest('.cue');
  if (!row) return;
  const index = Number(row.dataset.index);
  const cue = state.doc.cues[index];
  if (!cue) return;
  if (target.classList.contains('time-input')) {
    if (target.dataset.role === 'start') cue.startText = target.value;
    else cue.endText = target.value;
    setDirty(true);
    commitHistory({ coalesceKey: `cue:${index}:${target.dataset.role}` });
  } else if (target.classList.contains('cue-text')) {
    cue.text = target.value;
    autoGrow(target);
    setDirty(true);
    commitHistory({ coalesceKey: `cue:${index}:text` });
    syncActiveCue({ follow: false });
  }
});

els.cueList.addEventListener('change', (event) => {
  const target = event.target;
  if (!state.doc || !(target instanceof Element)) return;
  if (target.classList.contains('time-input') || target.classList.contains('cue-text')) normalizeNow();
});

els.cueList.addEventListener('keydown', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.classList.contains('time-input')) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    target.blur();
  }
});

els.shiftMs.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    shiftCues();
  }
});

/* ---------------- 播放器事件 ---------------- */

els.audio.addEventListener('loadedmetadata', () => {
  refreshProgress();
  if (!Number.isFinite(els.audio.duration)) {
    const hint = '这个格式无法在页内预览，但仍可以继续编辑。';
    setPlayerHint(hint);
    warnPreview(hint);
  }
  if (state.doc) normalizeNow({ markDirty: false });
});

els.audio.addEventListener('timeupdate', () => {
  if (!state.dragging) refreshProgress();
});

els.audio.addEventListener('play', () => {
  els.play.classList.add('playing');
  els.play.setAttribute('aria-label', '暂停');
  startProgressLoop();
  refreshProgress();
  // 暂停时拖动 / 定位到别的条目后再播放：从当前位置开始跟播
  if (activeIndexes.length) followActiveRow(activeIndexes[0]);
});

els.audio.addEventListener('pause', () => {
  stopProgressLoop();
  els.play.classList.remove('playing');
  els.play.setAttribute('aria-label', '播放');
});

els.audio.addEventListener('ended', () => {
  stopProgressLoop();
  els.play.classList.remove('playing');
  els.play.setAttribute('aria-label', '播放');
  refreshProgress();
});

els.audio.addEventListener('error', () => {
  if (!els.audio.getAttribute('src')) return;
  stopProgressLoop();
  els.play.classList.remove('playing');
  els.play.setAttribute('aria-label', '播放');
  const hint = '这个格式无法在页内预览（解码失败），但仍可以继续编辑。';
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
    /* 合成事件没有活跃指针，拖动逻辑不依赖捕获 */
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

els.audio.addEventListener('durationchange', () => {
  refreshProgress();
});

/* 手动滚动意图：滚轮 / 触摸滑动 / 翻页键 / 拖动滚动条（自身跟播滚动除外）都会让自动跟播暂时让位 */
for (const type of ['wheel', 'touchmove']) {
  window.addEventListener(type, markManualScroll, { passive: true });
}
window.addEventListener(
  'scroll',
  () => {
    if (!followAnimating) markManualScroll();
  },
  { passive: true }
);
window.addEventListener('keydown', (event) => {
  if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) return;
  const target = event.target;
  if (target instanceof Element && target.closest('input, textarea, [contenteditable="true"]')) return;
  markManualScroll();
});

// 外壳保活 iframe：切走时暂停预览并补写草稿；切回后保留进度、不自动续播
window.ToolBridge.onVisibility((visible) => {
  if (!visible) {
    els.audio.pause();
    stopProgressLoop();
    flushDraft();
  }
});
window.addEventListener('pagehide', flushDraft);
window.addEventListener('beforeunload', flushDraft);

/* ---------------- 拖放到卡片 ---------------- */

function bindCardDrop(card, handler) {
  card.addEventListener('dragover', (event) => {
    event.preventDefault();
    card.classList.add('drag');
  });
  card.addEventListener('dragleave', (event) => {
    if (event.relatedTarget && card.contains(event.relatedTarget)) return;
    card.classList.remove('drag');
  });
  card.addEventListener('drop', (event) => {
    event.preventDefault();
    card.classList.remove('drag');
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) handler(file);
  });
}

bindCardDrop(els.fileCard, acceptDocDrop);
bindCardDrop(els.audioCard, acceptAudioDrop);
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => event.preventDefault());

/* ---------------- 快捷键与初始渲染 ---------------- */

document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
  if (String(event.key).toLowerCase() !== 's') return;
  event.preventDefault();
  if (state.doc) saveDoc(false);
});

// 撤销 / 重做快捷键：Ctrl+Z 撤销，Ctrl+Y 或 Ctrl+Shift+Z 重做（输入框内保留原生文本撤销）
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
  const key = String(event.key).toLowerCase();
  const isUndo = key === 'z' && !event.shiftKey;
  const isRedo = key === 'y' || (key === 'z' && event.shiftKey);
  if (!isUndo && !isRedo) return;
  const target = event.target;
  if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
  if (document.querySelector('dialog[open]')) return;
  event.preventDefault();
  if (isUndo) undo();
  else redo();
});

// 空格键：输入框之外强制切换播放 / 暂停（捕获阶段拦下，避免触发当前聚焦按钮的点击）
document.addEventListener(
  'keydown',
  (event) => {
    if (event.code !== 'Space' && event.key !== ' ') return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (!state.audio) {
      if (!spaceWarned) {
        spaceWarned = true;
        toast('warning', '还没有载入音频', '先在「音频预览」中选择或拖入一个音频文件，空格键才能控制播放与暂停。');
      }
      return;
    }
    togglePlay();
  },
  true
);

window.ToolBridge.ready.then((tool) => {
  if (tool && tool.name) document.title = tool.name;
});

renderDocBar();
renderMeta();
renderIssues();
updateCueAudioState();
initDraft().catch(handleError);
