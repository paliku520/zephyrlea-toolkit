'use strict';

/**
 * 内置工具注册表。
 *
 * 每个工具只需要在这里追加一条记录，前端菜单由它动态渲染，
 * Python 子进程也按这里的 `python` 字段启动。
 *
 * 字段说明：
 *   id          唯一标识，前端与 IPC 都用它寻址
 *   name        菜单显示名
 *   icon        菜单图标（emoji 或单字符）
 *   description 标题栏副标题
 *   html        工具页面，相对项目根目录
 *   python      该工具的后端脚本，相对项目根目录（启动时作为独立子进程运行）
 */

const path = require('node:path');
const fs = require('node:fs');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

const registry = [
  {
    id: 'hello-world',
    name: 'Hello World',
    icon: '👋',
    description: '最小闭环示例：前端 postMessage → 主进程 → Python 子进程',
    html: 'tools/hello-world/index.html',
    python: 'python/tools/hello_world.py',
  },
  {
    id: 'system-info',
    name: '系统信息',
    icon: '🖥️',
    description: '由 Python 采集运行环境，前端只负责展示',
    html: 'tools/system-info/index.html',
    python: 'python/tools/system_info.py',
  },
  {
    id: 'text-stats',
    name: '文本统计',
    icon: '📝',
    description: '字符 / 词数 / 阅读时长等统计全部在 Python 侧完成',
    html: 'tools/text-stats/index.html',
    python: 'python/tools/text_stats.py',
  },
];

/** 按 id 取工具定义（不存在返回 undefined）。 */
function getTool(id) {
  return registry.find((tool) => tool.id === id);
}

/** 传给渲染层的公开字段（不含后端脚本路径，避免前端感知实现细节）。 */
function publicToolList() {
  return registry.map(({ id, name, icon, description, html }) => ({
    id,
    name,
    icon,
    description,
    html,
  }));
}

/** 启动时自检：页面与后端脚本是否都存在。 */
function validateRegistry() {
  const problems = [];
  for (const tool of registry) {
    const htmlPath = path.join(PROJECT_ROOT, tool.html);
    const pyPath = path.join(PROJECT_ROOT, tool.python);
    if (!fs.existsSync(htmlPath)) problems.push(`[${tool.id}] 缺少页面: ${tool.html}`);
    if (!fs.existsSync(pyPath)) problems.push(`[${tool.id}] 缺少后端脚本: ${tool.python}`);
  }
  return problems;
}

module.exports = { PROJECT_ROOT, registry, getTool, publicToolList, validateRegistry };
