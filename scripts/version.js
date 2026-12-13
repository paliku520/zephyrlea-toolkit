#!/usr/bin/env node
'use strict';

/**
 * 版本号查看 / 同步。
 *
 *   npm run version:show    打印 python/__version__.py 里的版本
 *   npm run version:sync    把该版本同步进 package.json（仅打包前需要）
 *
 * 日常开发只改 python/__version__.py，不需要跑这个脚本；
 * package.json 的 version 只被 electron-builder 之类的打包工具读取。
 */

const fs = require('node:fs');
const path = require('node:path');

const { APP_VERSION, VERSION_FILE, VERSION_ERROR } = require('../src/main/version');

const PKG_PATH = path.join(__dirname, '..', 'package.json');

if (VERSION_ERROR) {
  console.error(`[version] ${VERSION_ERROR}`);
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));

if (process.argv.includes('--sync')) {
  if (pkg.version === APP_VERSION) {
    console.log(`[version] package.json 已是最新：${APP_VERSION}`);
    process.exit(0);
  }
  pkg.version = APP_VERSION;
  fs.writeFileSync(PKG_PATH, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  console.log(`[version] package.json 已同步为 ${APP_VERSION}`);
  process.exit(0);
}

console.log(`应用版本 ${APP_VERSION}`);
console.log(`来源文件 ${VERSION_FILE}`);

if (pkg.version !== APP_VERSION) {
  console.log(`提示：package.json 记录的是 ${pkg.version}，打包前可执行 npm run version:sync`);
}
