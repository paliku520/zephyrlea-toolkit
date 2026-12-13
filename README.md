# ZephyrLea Toolkit

基于 **Electron 31 + Python 3.13/3.14** 的模块化桌面工具集框架。

- 前端：原生 HTML / CSS / JS，**只渲染 UI，不做任何逻辑计算**
- 后端：每个工具一个常驻 Python 子进程，所有业务逻辑都在 Python 侧
- 通信：Electron 主进程 ↔ Python 子进程走 **stdin/stdout 的 JSON-RPC 2.0**（一行一条 JSON）
- 模块化：主进程维护内置注册表，前端据此动态渲染工具菜单

## 快速开始

```bash
npm install                     # 安装 Electron 31
py -3.14 -m venv .venv          # 用 Python 3.14 建虚拟环境（也可用 3.13）
npm run selftest                # 纯 Node 侧验证 stdio 协议（不开窗口）
npm start                       # 启动应用
```

`npm run dev` 会额外打开 DevTools；`npm run smoke` 启动后自动跑一次端到端调用并退出。

| 命令 | 作用 |
| --- | --- |
| `npm start` | 正常启动窗口 |
| `npm run dev` | 启动并打开 DevTools |
| `npm run start:safe` | 加上 `--no-sandbox --disable-gpu` 启动（远程桌面 / 虚拟机 / GPU 异常时用） |
| `npm run selftest` | 不开窗口，纯 Node 侧逐个验证工具进程的 JSON-RPC 握手 |
| `npm run smoke` | 启动 Electron → 调一次 Python → 打印 PASS 后退出 |
| `npm run screenshot` | 截图到 `.tmp/ui.png`（加 `--tool=<id>` 可指定工具） |

## 目录结构

```
zephyrlea-toolkit/
├── src/
│   ├── main/                  # Electron 主进程
│   │   ├── index.js           # 入口：窗口、启动流程、退出清理
│   │   ├── registry.js        # ★ 工具注册表（唯一的"工具清单"来源）
│   │   ├── python-config.js   # Python 解释器解析（env → .venv → 系统）
│   │   ├── python-bridge.js   # 单个工具子进程的 JSON-RPC 客户端
│   │   ├── tool-manager.js    # 多工具进程池与生命周期
│   │   └── ipc.js             # IPC 通道（信封式返回）
│   ├── preload/preload.js     # contextBridge 暴露 window.toolkit
│   └── renderer/
│       ├── index.html         # 外壳：侧边栏 + iframe + 状态栏
│       ├── app.js             # 菜单渲染、iframe↔主进程转发
│       ├── app.css
│       ├── tool-base.css      # 工具页公共样式
│       └── tool-bridge.js     # 工具页里的 window.ToolBridge
├── python/
│   ├── rpc.py                 # JSON-RPC 2.0 over stdio 服务基座
│   ├── requirements.txt
│   └── tools/                 # 每个工具一个后端脚本
│       ├── hello_world.py
│       ├── system_info.py
│       └── text_stats.py
├── tools/                     # 每个工具一个页面目录
│   ├── hello-world/
│   ├── system-info/
│   └── text-stats/
└── scripts/selftest.js        # 协议自检
```

## 调用链

```
工具页面 (iframe)
   │  window.ToolBridge.call('text.stats', {...})
   ▼  postMessage
外壳 app.js
   │  window.toolkit.invoke(toolId, method, params)
   ▼  ipcRenderer.invoke
主进程 ipc.js → ToolManager → PythonBridge
   │  JSON-RPC 2.0 (一行一条 JSON) 写 stdin
   ▼
Python 工具进程 (python/tools/*.py) → 计算
   │  结果写 stdout
   ▼  原路返回，前端只负责渲染
```

## 协议约定

请求（主进程 → Python，写 stdin）：

```json
{"jsonrpc":"2.0","id":1,"method":"text.stats","params":{"text":"..."}}
```

响应（Python → 主进程，写 stdout）：

```json
{"jsonrpc":"2.0","id":1,"result":{"summary":[...]}}
{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"text 必须是字符串"}}
```

- **stdout 只允许协议 JSON**，日志一律 `print(..., file=sys.stderr)`
- 无 `id` 视为通知，不返回响应；`shutdown` 通知会让进程干净退出
- 内置方法：`initialize`（返回工具名、版本、可用方法列表、pid）、`shutdown`
- 错误码遵循 JSON-RPC 2.0：`-32700` 解析错误、`-32600` 非法请求、`-32601` 方法不存在、`-32602` 参数错误、`-32603` 内部错误

## 进程模型

- **每工具一个常驻子进程**：首次调用时 spawn 并 `initialize` 握手，之后复用
- 工具之间状态隔离，单个进程崩溃不影响其他工具（状态栏可点击 chip 重启）
- 应用退出时 `will-quit` 同步 kill，避免 Windows 上残留孤儿进程
- 解释器查找顺序：`ZEPHYR_PYTHON` 环境变量 → 项目 `.venv` → 系统 `python`

## 新增一个工具

1. 在 `tools/<新工具>/` 下写 `index.html` + `tool.js`，引入公共样式与桥接：

   ```html
   <link rel="stylesheet" href="../../src/renderer/tool-base.css" />
   <script src="../../src/renderer/tool-bridge.js"></script>
   ```

   页面里用 `await window.ToolBridge.call('方法名', { ... })` 取数据。

2. 在 `python/tools/<新工具>.py` 下实现后端：

   ```python
   import pathlib, sys
   sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
   from rpc import Server

   server = Server("my-tool", "0.1.0")

   @server.method("my.compute")
   def compute(params: dict) -> dict:
       return {"result": sum(params.get("values", []))}

   if __name__ == "__main__":
       raise SystemExit(server.serve_forever())
   ```

3. 在 `src/main/registry.js` 追加一条记录（id / name / icon / description / html / python），菜单与进程路由自动生效，无需改任何前端代码。

## 常见问题

**启动即崩，日志里有 `GPU process isn't usable. Goodbye.`**
远程桌面、虚拟机或受限环境里 Chromium 的 GPU 进程可能起不来，用 `npm run start:safe`（等价于 `--disable-gpu`）。应用本身是纯 2D 界面，软件渲染没有明显性能损失。

**报 `Cannot read properties of undefined (reading 'whenReady')`**
说明 `ELECTRON_RUN_AS_NODE=1` 被继承进了环境（常见于从 Electron 版 IDE 的终端里启动），Electron 退化成了纯 Node。启动前清掉这个变量即可，例如 `env -u ELECTRON_RUN_AS_NODE npm start`。

**状态栏里的 pid 和工具页面显示的 pid 不一样，哪个是真的？**
页面里显示的是真解释器的 pid。Windows 上 `.venv/Scripts/python.exe` 只是转发层，会再拉起一个子进程执行脚本；桥接层握手完成后统一改用 `initialize` 返回的真实 pid，两者应当一致。退出时转发层被 kill，子进程读到 stdin EOF 后自行退出，不会残留孤儿进程。

**改了 Python 代码要重启应用吗？**
不用。点击顶部「重启后端」或状态栏对应 chip 即可单独重启该工具的进程，其他工具不受影响。

## 许可

MIT © 2026 paliku520(ZephyrLea)
