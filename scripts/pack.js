#!/usr/bin/env node
'use strict';

/**
 * 一键打包脚本：同步版本 → 构建 backend.exe → electron-builder 出包。
 *
 *   npm run pack               NSIS 安装包 + 免安装 zip（dist/）
 *   npm run pack:dir           仅生成解包目录 dist/win-unpacked/（快速自测）
 *   npm run pack -- --skip-backend   复用已有的 build/backend/dist/backend.exe
 *
 * 软件信息统一来源：
 *   - 版本号  python/__version__.py（同步进 package.json）
 *   - 产品名 / appId / 发布者 / 版权 / 图标  见 package.json 的 build 字段
 *   - 后端 exe 的版本资源由 scripts/pack-backend.js 按同一份版本与署名生成
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const BACKEND_EXE = path.join(ROOT, 'build', 'backend', 'dist', 'backend.exe');
const DIST_DIR = path.join(ROOT, 'dist');

const args = process.argv.slice(2);
const dirOnly = args.includes('--dir');
const skipBackend = args.includes('--skip-backend');

function run(command, commandArgs, label) {
  console.log(`\n[pack] ${label}`);
  const result = spawnSync(command, commandArgs, { cwd: ROOT, stdio: 'inherit', windowsHide: true });
  if (result.error) {
    console.error(`[pack] ${label} 启动失败: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`[pack] ${label} 失败（退出码 ${result.status ?? result.signal}）`);
    process.exit(result.status || 1);
  }
}

function main() {
  // 1. 版本号同步：package.json 的 version 只被打包工具读取，先与唯一来源对齐
  run(process.execPath, [path.join(__dirname, 'version.js'), '--sync'], '同步版本号到 package.json');

  // 2. Python 后端打成 backend.exe
  if (skipBackend) {
    console.log('\n[pack] 跳过 backend 构建（--skip-backend）');
  } else {
    run(process.execPath, [path.join(__dirname, 'pack-backend.js')], '构建 backend.exe');
  }
  if (!fs.existsSync(BACKEND_EXE)) {
    console.error(`[pack] 缺少后端程序: ${BACKEND_EXE}`);
    console.error('  请先执行 npm run pack:backend，或去掉 --skip-backend 重新打包');
    process.exit(1);
  }

  // 3. Electron 侧打包（配置见 package.json 的 build 字段）
  let builderCli;
  try {
    builderCli = require.resolve('electron-builder/cli.js');
  } catch {
    console.error('[pack] 未找到 electron-builder，请先执行 npm install');
    process.exit(1);
  }

  const builderArgs = ['--win', '--x64'];
  if (dirOnly) builderArgs.push('--dir');
  run(process.execPath, [builderCli, ...builderArgs], dirOnly ? '生成解包目录（electron-builder）' : '生成安装包与压缩包（electron-builder）');

  console.log('\n[pack] 打包完成');
  if (dirOnly) {
    console.log(`  解包目录: ${path.join(DIST_DIR, 'win-unpacked')}`);
  } else {
    console.log(`  产物目录: ${DIST_DIR}`);
    if (fs.existsSync(DIST_DIR)) {
      for (const name of fs.readdirSync(DIST_DIR)) {
        if (/\.(exe|zip)$/i.test(name)) console.log(`  - ${name}`);
      }
    }
  }
}

main();
