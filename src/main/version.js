'use strict';

/**
 * 版本号的唯一来源：python/__version__.py。
 *
 * 主进程不启动 Python 也能读到版本，所以直接读文本解析，而不是调用解释器。
 * 解析失败不阻塞启动，返回 0.0.0 并把原因带出去，由 index.js 记一条 WARN。
 */

const fs = require('node:fs');
const path = require('node:path');

const { PROJECT_ROOT } = require('./registry');

const VERSION_FILE = path.join(PROJECT_ROOT, 'python', '__version__.py');
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const FALLBACK = '0.0.0';

function readAppVersion() {
  try {
    const content = fs.readFileSync(VERSION_FILE, 'utf8');
    const match = /^__version__\s*=\s*["']([^"']+)["']/m.exec(content);
    if (!match) return { version: FALLBACK, error: `未在 ${VERSION_FILE} 中找到 __version__ 定义` };

    const version = match[1].trim();
    if (!SEMVER.test(version)) {
      return { version: FALLBACK, error: `版本号不符合语义化格式（MAJOR.MINOR.PATCH）：${version}` };
    }
    return { version, error: null };
  } catch (error) {
    return { version: FALLBACK, error: `读取版本文件失败：${error.message}` };
  }
}

const { version: APP_VERSION, error: VERSION_ERROR } = readAppVersion();

module.exports = { APP_VERSION, VERSION_ERROR, VERSION_FILE, SEMVER, readAppVersion };
