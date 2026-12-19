#!/usr/bin/env node
'use strict';

/**
 * 打包 Python 后端为单个 backend.exe（PyInstaller onefile）。
 *
 * 入口是 python/backend.py：backend.exe <入口 id>（system / bpm-analyzer），
 * 与开发态一样仍是「一个入口一个子进程」，协议与生命周期策略不变。
 *
 *   npm run pack:backend        构建 build/backend/dist/backend.exe
 *
 * 依赖 PyInstaller（装在项目 .venv 里即可）：
 *   .venv\Scripts\python.exe -m pip install -r python\requirements-build.txt
 *
 * 产物：build/backend/dist/backend.exe
 * 中间文件：build/backend/{backend.spec,work/,version-file.txt}（均已 gitignore）
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { APP_VERSION, VERSION_ERROR } = require('../src/main/version');

const ROOT = path.resolve(__dirname, '..');
const PYTHON_DIR = path.join(ROOT, 'python');
const ENTRY = path.join(PYTHON_DIR, 'backend.py');
const ICON = path.join(ROOT, 'assets', 'iron-origin.ico');

const OUT_DIR = path.join(ROOT, 'build', 'backend');
const DIST_DIR = path.join(OUT_DIR, 'dist');
const WORK_DIR = path.join(OUT_DIR, 'work');
const SPEC_DIR = OUT_DIR;
const DIST_EXE = path.join(DIST_DIR, 'backend.exe');
const VERSION_FILE = path.join(OUT_DIR, 'version-file.txt');

const COMPANY = 'paliku520(ZephyrLea)';
const PRODUCT = 'ZephyrLea Toolkit';
const COPYRIGHT = `Copyright \\u00a9 2026 ${COMPANY}`;

function resolvePython() {
  const fromEnv = process.env.ZEPHYR_PYTHON;
  const candidates = [
    ...(fromEnv ? [fromEnv] : []),
    path.join(ROOT, '.venv', 'Scripts', 'python.exe'),
    path.join(ROOT, '.venv', 'bin', 'python3'),
    path.join(ROOT, '.venv', 'bin', 'python'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function numericVersion(version) {
  const core = version.split(/[-+]/)[0];
  const parts = core.split('.').map((part) => Number(part) || 0);
  while (parts.length < 4) parts.push(0);
  return `(${parts.slice(0, 4).join(', ')})`;
}

function writeVersionFile(version) {
  const v4 = numericVersion(version);
  const content = `# UTF-8
VSVersionInfo(
  ffi=FixedFileInfo(
    filevers=${v4},
    prodvers=${v4},
    mask=0x3f,
    flags=0x0,
    OS=0x4,
    fileType=0x1,
    subtype=0x0,
    date=(0, 0)
  ),
  kids=[
    StringFileInfo([
      StringTable(
        '040904B0',
        [
          StringStruct('CompanyName', '${COMPANY}'),
          StringStruct('FileDescription', '${PRODUCT} Backend'),
          StringStruct('FileVersion', '${version}'),
          StringStruct('InternalName', 'backend'),
          StringStruct('LegalCopyright', '${COPYRIGHT}'),
          StringStruct('OriginalFilename', 'backend.exe'),
          StringStruct('ProductName', '${PRODUCT}'),
          StringStruct('ProductVersion', '${version}')
        ]
      )
    ]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
`;
  fs.mkdirSync(path.dirname(VERSION_FILE), { recursive: true });
  fs.writeFileSync(VERSION_FILE, content, 'utf8');
  return VERSION_FILE;
}

function ensurePyInstaller(python) {
  const probe = spawnSync(python, ['-m', 'PyInstaller', '--version'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (probe.status === 0) return String(probe.stdout || '').trim();
  console.error('[pack:backend] 未找到 PyInstaller');
  console.error(`  当前 Python : ${python}`);
  console.error('  请先安装构建依赖：');
  console.error(`    "${python}" -m pip install -r python/requirements-build.txt`);
  process.exit(1);
}

function main() {
  if (VERSION_ERROR) {
    console.error(`[pack:backend] ${VERSION_ERROR}`);
    process.exit(1);
  }
  if (!fs.existsSync(ENTRY)) {
    console.error(`[pack:backend] 缺少后端入口: ${ENTRY}`);
    process.exit(1);
  }
  if (!fs.existsSync(ICON)) {
    console.error(`[pack:backend] 缺少图标: ${ICON}（可先执行 npm run icon:build）`);
    process.exit(1);
  }

  const python = resolvePython();
  const pyinstallerVersion = ensurePyInstaller(python);
  const versionFile = writeVersionFile(APP_VERSION);

  fs.mkdirSync(DIST_DIR, { recursive: true });
  fs.rmSync(DIST_EXE, { force: true });

  console.log(`[pack:backend] Python     : ${python}`);
  console.log(`[pack:backend] PyInstaller: ${pyinstallerVersion}`);
  console.log(`[pack:backend] 版本       : ${APP_VERSION}`);
  console.log(`[pack:backend] 入口       : ${ENTRY}`);

  const args = [
    '-m',
    'PyInstaller',
    '--noconfirm',
    '--clean',
    '--onefile',
    '--console',
    '--name',
    'backend',
    '--distpath',
    DIST_DIR,
    '--workpath',
    WORK_DIR,
    '--specpath',
    SPEC_DIR,
    '--paths',
    PYTHON_DIR,
    '--paths',
    path.join(PYTHON_DIR, 'system'),
    '--paths',
    path.join(PYTHON_DIR, 'tools'),
    '--hidden-import',
    'system.settings_service',
    '--hidden-import',
    'tools.bpm_analyzer',
    '--hidden-import',
    'file_io',
    '--hidden-import',
    'soundfile',
    '--hidden-import',
    '_soundfile',
    '--hidden-import',
    '_soundfile_data',
    '--collect-all',
    '_soundfile_data',
    '--collect-all',
    'realtime_bpm_analyzer',
    '--collect-all',
    'cffi',
    '--exclude-module',
    'tkinter',
    '--icon',
    ICON,
    '--version-file',
    versionFile,
    ENTRY,
  ];

  const result = spawnSync(python, args, { cwd: ROOT, stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) {
    console.error(`[pack:backend] PyInstaller 失败（退出码 ${result.status ?? result.signal}）`);
    process.exit(result.status || 1);
  }
  if (!fs.existsSync(DIST_EXE)) {
    console.error(`[pack:backend] 未生成预期产物: ${DIST_EXE}`);
    process.exit(1);
  }

  const sizeMb = (fs.statSync(DIST_EXE).size / 1024 / 1024).toFixed(1);
  console.log(`[pack:backend] 完成: ${DIST_EXE}（${sizeMb} MB）`);
}

main();
