'use strict';

/**
 * 内置注册表：工具、内置页面、系统服务的唯一清单。
 *
 * 侧边栏入口、主页卡片、Python 子进程路由都由这里推导：
 * 新增一个工具 = 在这里加一条记录 + 补页面和脚本，前端代码不用动。
 *
 * 字段说明：
 *   id          唯一标识，IPC 与 Toolkit 调用都用它寻址
 *   kind        'tool' 工具 | 'page' 内置页面 | 'service' 后台服务
 *   name        显示名
 *   icon        图标名，对应 src/renderer/icons.js 里的键（如 'home'、'music'）
 *   description 副标题 / 卡片说明
 *   html        页面路径，相对项目根目录（page / tool 必填）
 *   python      后端脚本，相对项目根目录（tool / service 必填）
 *   slot        page 的位置：'primary' 侧边栏顶部 | 'footer' 侧边栏底部
 *   lifecycle   后端进程的生命周期：
 *                 'idle'       空闲超时后自动释放，下次调用静默重启（默认）
 *                 'persistent' 一直常驻，不参与空闲释放（设置服务、以后的长连接监听）
 *                 'once'       每次调用结束立即释放，适合纯批处理、无会话状态的脚本
 */

const path = require('node:path');
const fs = require('node:fs');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

// 运行方式判定：主进程跑在打包后的 exe 里为 true；开发态（electron . / 纯 Node）为 false。
// 纯 Node 侧（scripts/selftest.js 等）没有 process.resourcesPath，因此仍按项目根处理。
const isPackaged = Boolean(process.resourcesPath) && !process.defaultApp;

// 应用根目录：开发态 = 项目根；打包态 = 主程序 exe 所在目录（安装目录）。
// data/ 与 logs/ 都固定挂在这里（打包后即安装目录旁，Python 后端同口径见 python/paths.py）。
const APP_ROOT = isPackaged ? path.dirname(process.execPath) : PROJECT_ROOT;
const DATA_DIR = path.join(APP_ROOT, 'data');
const LOG_DIR = path.join(APP_ROOT, 'logs');

// 打包态统一后端：由 electron-builder 的 extraFiles 放到安装目录根，与主程序并列。
const BACKEND_EXE = process.env.ZEPHYR_BACKEND
  ? path.resolve(process.env.ZEPHYR_BACKEND)
  : path.join(APP_ROOT, 'backend.exe');

const registry = [
  // ---------------- 内置页面 ----------------
  {
    id: 'home',
    kind: 'page',
    slot: 'primary',
    name: '主页',
    icon: 'home',
    description: '全部工具的入口',
    html: 'src/renderer/pages/home.html',
  },
  {
    id: 'settings',
    kind: 'page',
    slot: 'footer',
    name: '设置',
    icon: 'sliders',
    description: '外观与高级设置',
    html: 'src/renderer/pages/settings.html',
  },

  // ---------------- 系统服务（不进侧边栏） ----------------
  {
    id: 'system',
    kind: 'service',
    name: '系统服务',
    icon: 'cpu',
    description: '设置持久化、运行时探测与公共文件访问',
    python: 'python/system/settings_service.py',
    lifecycle: 'persistent',
  },

  // ---------------- 工具 ----------------
  {
    id: 'bpm-analyzer',
    kind: 'tool',
    name: 'BPM 测试',
    icon: 'music',
    description: '音频速度检测：解码与节拍计算在后台完成，算法借自 realtime-bpm-analyzer',
    html: 'tools/bpm-analyzer/index.html',
    python: 'python/tools/bpm_analyzer.py',
    lifecycle: 'idle',
  },
  {
    id: 'lrc-srt-editor',
    kind: 'tool',
    name: '歌词字幕编辑',
    icon: 'captions',
    description: 'LRC 歌词与 SRT 字幕逐条编辑、校验、整体偏移与格式互转，可配合音频一键取时间打轴',
    html: 'tools/lrc-srt-editor/index.html',
    python: 'python/tools/subtitle_editor.py',
    lifecycle: 'idle',
  },
];

/** 按 id 取条目（不存在返回 undefined）。 */
function getEntry(id) {
  return registry.find((entry) => entry.id === id);
}

/** 侧边栏工具列表（只含 kind='tool'，不含后端脚本路径等实现细节）。 */
function publicToolList() {
  return registry
    .filter((entry) => entry.kind === 'tool')
    .map(({ id, name, icon, description, html }) => ({ id, name, icon, description, html }));
}

/** 内置页面列表（主页 / 设置），供外壳渲染固定入口。 */
function publicPageList() {
  return registry
    .filter((entry) => entry.kind === 'page')
    .map(({ id, name, icon, description, html, slot }) => ({ id, name, icon, description, html, slot }));
}

/** 页面 + 工具的统一路由表：id -> html（相对项目根目录）。 */
function routeTable() {
  const routes = {};
  for (const entry of registry) {
    if (entry.html) routes[entry.id] = entry.html;
  }
  return routes;
}

/** 启动时自检：声明是否完整、合法，页面与脚本是否存在。 */
function validateRegistry() {
  const problems = [];
  const seen = new Set();
  const KINDS = new Set(['tool', 'page', 'service']);
  const LIFECYCLES = new Set(['idle', 'persistent', 'once']);
  const SLOTS = new Set(['primary', 'footer']);

  for (const entry of registry) {
    const id = entry && typeof entry.id === 'string' ? entry.id.trim() : '';
    const label = id || '(缺少 id)';

    if (!id) {
      problems.push('[?] 条目缺少有效的 id');
    } else if (seen.has(id)) {
      problems.push(`[${label}] 重复的 id`);
    } else {
      seen.add(id);
    }

    if (!KINDS.has(entry.kind)) {
      problems.push(`[${label}] kind 必须是 tool / page / service，当前为 ${entry.kind}`);
    }
    if (typeof entry.name !== 'string' || !entry.name.trim()) {
      problems.push(`[${label}] 缺少 name`);
    }
    if (typeof entry.icon !== 'string' || !entry.icon.trim()) {
      problems.push(`[${label}] 缺少 icon`);
    }
    if (entry.lifecycle !== undefined && !LIFECYCLES.has(entry.lifecycle)) {
      problems.push(`[${label}] lifecycle 必须是 idle / persistent / once，当前为 ${entry.lifecycle}`);
    }

    if (entry.html && !fs.existsSync(path.join(PROJECT_ROOT, entry.html))) {
      problems.push(`[${label}] 缺少页面: ${entry.html}`);
    }
    // 打包态的后端脚本已编进 backend.exe，不再校验 python 源文件是否存在
    if (entry.python && !isPackaged && !fs.existsSync(path.join(PROJECT_ROOT, entry.python))) {
      problems.push(`[${label}] 缺少后端脚本: ${entry.python}`);
    }

    if (entry.kind === 'tool' && (!entry.html || !entry.python)) {
      problems.push(`[${label}] 工具必须同时声明 html 与 python`);
    }
    if (entry.kind === 'page') {
      if (!entry.html) problems.push(`[${label}] 内置页面必须声明 html`);
      if (!SLOTS.has(entry.slot)) problems.push(`[${label}] 内置页面 slot 必须是 primary / footer`);
    }
    if (entry.kind === 'service' && !entry.python) {
      problems.push(`[${label}] 系统服务必须声明 python`);
    }
  }

  if (isPackaged && !fs.existsSync(BACKEND_EXE)) {
    problems.push(`[backend] 缺少打包后端 backend.exe: ${BACKEND_EXE}`);
  }
  return problems;
}

module.exports = {
  PROJECT_ROOT,
  APP_ROOT,
  isPackaged,
  BACKEND_EXE,
  DATA_DIR,
  LOG_DIR,
  registry,
  getEntry,
  publicToolList,
  publicPageList,
  routeTable,
  validateRegistry,
};
