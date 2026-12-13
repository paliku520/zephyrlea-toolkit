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
 *   icon        图标名，对应 src/renderer/icons.js 里的键（如 'home'、'sparkles'）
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
    id: 'hello-world',
    kind: 'tool',
    name: 'Hello World',
    icon: 'sparkles',
    description: '最小闭环示例：前端 postMessage → 主进程 → Python 子进程',
    html: 'tools/hello-world/index.html',
    python: 'python/tools/hello_world.py',
    lifecycle: 'idle',
  },
  {
    id: 'system-info',
    kind: 'tool',
    name: '系统信息',
    icon: 'monitor',
    description: '由 Python 采集运行环境，前端只负责展示',
    html: 'tools/system-info/index.html',
    python: 'python/tools/system_info.py',
    lifecycle: 'idle',
  },
  {
    id: 'text-stats',
    kind: 'tool',
    name: '文本统计',
    icon: 'file-text',
    description: '字符 / 词数 / 阅读时长等统计全部在 Python 侧完成',
    html: 'tools/text-stats/index.html',
    python: 'python/tools/text_stats.py',
    lifecycle: 'idle',
  },
  {
    id: 'bpm-analyzer',
    kind: 'tool',
    name: 'BPM 测试',
    icon: 'music',
    description: '音频速度检测：解码与节拍计算全在 Python 侧，算法借自 realtime-bpm-analyzer',
    html: 'tools/bpm-analyzer/index.html',
    python: 'python/tools/bpm_analyzer.py',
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

/** 启动时自检：声明的页面与脚本是否都存在。 */
function validateRegistry() {
  const problems = [];
  for (const entry of registry) {
    if (entry.html && !fs.existsSync(path.join(PROJECT_ROOT, entry.html))) {
      problems.push(`[${entry.id}] 缺少页面: ${entry.html}`);
    }
    if (entry.python && !fs.existsSync(path.join(PROJECT_ROOT, entry.python))) {
      problems.push(`[${entry.id}] 缺少后端脚本: ${entry.python}`);
    }
    if (entry.kind === 'tool' && (!entry.html || !entry.python)) {
      problems.push(`[${entry.id}] 工具必须同时声明 html 与 python`);
    }
  }
  return problems;
}

module.exports = {
  PROJECT_ROOT,
  registry,
  getEntry,
  publicToolList,
  publicPageList,
  routeTable,
  validateRegistry,
};
