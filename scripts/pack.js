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
 *
 * 两个稳定性处理：
 *   1. Electron 发行版取自本地 node_modules/electron/dist（build.electronDist），
 *      打包时不再联网下载 Electron，避免代理 / 证书问题导致失败；
 *   2. electron-builder 先输出到 .tmp 下的全新暂存目录，成功后再合并到 dist/，
 *      这样重复打包不会被上一次残留的 win-unpacked（占用 / 回收站限制）卡住。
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

function copyTree(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const name of fs.readdirSync(src)) {
      copyTree(path.join(src, name), path.join(dest, name));
    }
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

/** 清理目录；Windows 上刚构建完的 exe 可能短暂被占用，重试几次。 */
function cleanDir(dir) {
  for (let i = 0; i < 4; i += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    }
  }
  return false;
}

/** 上一次异常退出 / 文件占用留下的暂存目录，开跑前顺手清掉（仅限 .tmp/pack-stage-*）。 */
function cleanOldStages(keep) {
  const tmpRoot = path.join(ROOT, '.tmp');
  if (!fs.existsSync(tmpRoot)) return;
  for (const name of fs.readdirSync(tmpRoot)) {
    if (!name.startsWith('pack-stage-')) continue;
    const full = path.join(tmpRoot, name);
    if (full === keep) continue;
    cleanDir(full);
  }
}

/** 把暂存目录里的产物合并进 dist/（覆盖同名文件，不依赖删除旧目录）。 */
function publish(stageDir) {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const published = [];
  for (const name of fs.readdirSync(stageDir)) {
    const src = path.join(stageDir, name);
    const dest = path.join(DIST_DIR, name);
    try {
      fs.rmSync(dest, { recursive: true, force: true });
    } catch {
      /* 旧目录被占用或回收站受限时退化为合并覆盖 */
    }
    copyTree(src, dest);
    published.push(name);
  }
  return published;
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

  const stageDir = path.join(ROOT, '.tmp', `pack-stage-${process.pid}`);
  cleanDir(stageDir);
  cleanOldStages(stageDir);

  const builderArgs = ['--win', '--x64', `--config.directories.output=${stageDir}`];
  if (dirOnly) builderArgs.push('--dir');
  run(process.execPath, [builderCli, ...builderArgs], dirOnly ? '生成解包目录（electron-builder）' : '生成安装包与压缩包（electron-builder）');

  const published = publish(stageDir);
  cleanDir(stageDir);

  console.log('\n[pack] 打包完成');
  if (dirOnly) {
    console.log(`  解包目录: ${path.join(DIST_DIR, 'win-unpacked')}`);
  } else {
    console.log(`  产物目录: ${DIST_DIR}`);
    for (const name of published) {
      if (/\.(exe|zip)$/i.test(name)) console.log(`  - ${name}`);
    }
  }
}

main();
