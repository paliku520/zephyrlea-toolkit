#!/usr/bin/env node
'use strict';

/**
 * 换行符修正（Windows 本地开发策略）。
 *
 *   npm run eol:check   只检查，列出不符合约定的文件（退出码 1）
 *   npm run eol:fix     就地修正
 *
 * 约定：
 *   - 工作区文本文件统一 **CRLF**（Windows 编辑器所见即所得）；
 *   - git 仓库内仍存 **LF**（靠 core.autocrlf=true 自动转换），
 *     这样以后进 CI / 容器 / 跨平台协作不会因为 CRLF 报错。
 *
 * 只在文件与约定不符时才改写，不会动二进制与构建产物目录。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const BINARY = new Set(['.png', '.jpg', '.jpeg', '.ico', '.exe', '.dll', '.woff', '.woff2', '.zip', '.gz']);
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'logs',
  'data',
  '.tmp',
  '__pycache__',
  '.workbuddy',
  'build',
  'dist',
]);

const shouldFix = process.argv.includes('--fix');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), out);
    } else if (entry.isFile()) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function toCrlf(text) {
  return text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
}

const problems = [];
let scanned = 0;

for (const file of walk(ROOT)) {
  if (BINARY.has(path.extname(file).toLowerCase())) continue;

  const raw = fs.readFileSync(file);
  const text = raw.toString('utf8');
  if (text.includes('\u0000')) continue; // 二进制伪装成文本
  scanned += 1;

  const hasLoneLf = /(^|[^\r])\n/.test(text);
  if (!hasLoneLf) continue;

  problems.push({ file, relative: path.relative(ROOT, file).split(path.sep).join('/') });
}

if (!problems.length) {
  console.log(`[eol] ${scanned} 个文本文件均为 CRLF，符合约定`);
  process.exit(0);
}

for (const item of problems) {
  console.log(`[eol] ${item.relative} -> 应为 CRLF`);
  if (shouldFix) {
    fs.writeFileSync(item.file, toCrlf(fs.readFileSync(item.file, 'utf8')), 'utf8');
  }
}

if (!shouldFix) {
  console.log(`\n共 ${problems.length} 个文件需要修正，执行 npm run eol:fix 处理。`);
  process.exit(1);
}

console.log(`\n已修正 ${problems.length} 个文件。`);
