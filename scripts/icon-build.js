'use strict';

/**
 * 包装脚本：用 Electron 主进程跑 scripts/make-icon.js。
 *
 * 直接 `electron scripts/make-icon.js` 在设置了 ELECTRON_RUN_AS_NODE 的环境里会
 * 变成「以 Node 运行」，拿不到 nativeImage，所以这里显式清掉该变量再拉起。
 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');

// 从 Node 里 require('electron') 拿到的是可执行文件路径（字符串）
const electronPath = require('electron');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const result = spawnSync(electronPath, [path.join(__dirname, 'make-icon.js'), ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
});

if (result.error) {
  console.error('[icon] 启动 Electron 失败:', result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
