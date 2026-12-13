'use strict';

/**
 * 纯 Node 侧的协议自检：不启动 Electron，直接按注册表
 * 逐个拉起 Python 工具进程，握手 + 调一个示例方法。
 *
 *   npm run selftest
 */

const path = require('node:path');
const { PROJECT_ROOT, registry } = require('../src/main/registry');
const { resolvePython, probeVersion } = require('../src/main/python-config');
const { PythonBridge } = require('../src/main/python-bridge');

const SAMPLE_CALLS = {
  system: ['settings.get', {}],
  'hello-world': ['hello.greet', { name: 'selftest' }],
  'system-info': ['sys.info', {}],
  'text-stats': ['text.stats', { text: 'Hello 世界，这是一次自检。' }],
};

function preview(value) {
  const text = JSON.stringify(value);
  return text.length > 96 ? text.slice(0, 93) + '…' : text;
}

async function main() {
  const interpreter = resolvePython();
  const probe = await probeVersion(interpreter);

  console.log('== ZephyrLea Toolkit 协议自检 ==');
  console.log(`解释器来源 : ${interpreter.source}`);
  console.log(`解释器路径 : ${interpreter.command}`);
  console.log(`Python 版本 : ${probe.ok ? probe.version : '不可用 -> ' + probe.error}`);
  console.log(`项目根目录 : ${PROJECT_ROOT}`);
  console.log('');

  if (!probe.ok) {
    process.exitCode = 1;
    return;
  }

  let failures = 0;
  // 只测有后端脚本的条目（内置页面没有 Python 进程）
  const targets = registry.filter((entry) => entry.python);

  for (const tool of targets) {
    const bridge = new PythonBridge({
      toolId: tool.id,
      scriptPath: path.join(PROJECT_ROOT, tool.python),
      interpreter,
      cwd: PROJECT_ROOT,
      timeout: 15000,
    });

    bridge.on('log', (payload) => {
      if (process.env.VERBOSE) console.log(`   [py:${payload.toolId}] ${payload.line}`);
    });

    try {
      const info = await bridge.start();
      const methods = info.methods || [];
      const sample = SAMPLE_CALLS[tool.id];

      let sampleLine = '（无示例调用）';
      if (sample) {
        const result = await bridge.request(sample[0], sample[1]);
        sampleLine = `${sample[0]} → ${preview(result)}`;
      }

      console.log(`✔ ${tool.id}  pid=${bridge.pid}  v${info.version}`);
      console.log(`   方法: ${methods.join(', ')}`);
      console.log(`   样例: ${sampleLine}`);
    } catch (error) {
      failures += 1;
      console.log(`✘ ${tool.id}  失败: ${error.message}`);
    } finally {
      await bridge.dispose({ graceMs: 300 });
    }
  }

  console.log('');
  if (failures) {
    console.log(`结果: ${failures} 个工具失败`);
    process.exitCode = 1;
  } else {
    console.log(`结果: 全部 ${targets.length} 个后端进程握手成功`);
  }
}

main().catch((error) => {
  console.error('自检异常:', error);
  process.exitCode = 1;
});
