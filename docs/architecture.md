# 架构与协议

[← 返回 README](../README.md)

工具页面只负责渲染，所有计算都在 Python 子进程里完成，两层之间是一条 JSON-RPC 2.0 管道。本文说明这条链路怎么走、进程怎么管、协议有哪些硬性约束。

## 调用链

```
工具页面 (iframe)
  │ ToolBridge.call('bpm.capabilities', {...})  →  postMessage
外壳 app.js
  │ window.toolkit.invoke(toolId, method, params)  →  ipcRenderer.invoke
主进程 ipc.js → ToolManager → PythonBridge
  │ JSON-RPC 2.0（一行一条 JSON）写 stdin
Python 工具进程 → 计算 → 结果写 stdout → 原路返回，前端只负责渲染
```

## 启动与就绪门控

主窗口打开后先显示窗口内的启动加载页（`src/renderer/index.html` 的 `.boot-screen`，样式在 `app.css`，品牌居中极简），后端就绪后才露出外壳：

1. 主进程创建窗口后立刻预热常驻系统服务（`manager.ensureReady('system')`），同时经 `additionalArguments` 把首屏主题传给 preload（`window.toolkit.initialTheme`），`theme-boot.js` 在 body 绘制前设好 `data-theme`，加载页不等设置接口就能用对深浅色；
2. 渲染层拿到注册表后调用 `window.toolkit.backendReady()`（IPC `toolkit:backend-ready`），等待 `system` 进程完成 `initialize` 握手；
3. 就绪后才读设置、确定起始页并挂载外壳，加载页淡出后标记 `html[data-booted="1"]`；
4. 启动失败（解释器缺失、握手超时等）时加载页停在错误态，展示原因与「重试」按钮；重试会先清掉残留进程再重新拉起。

启动门控只等 `system` 服务；工具后端仍按需启动（见下方进程模型）。

## 页面保活与路由

- 外壳为每个访问过的路由**懒创建一个 iframe**；切换页面时只隐藏当前 iframe、显示目标 iframe，不重新加载，所以工具页的分析结果、表单与预览进度在切页后仍然保留。
- 离开 / 切回页面时，外壳会向对应 iframe 发送 `toolkit:visibility`，页面用 `window.ToolBridge.onVisibility((visible) => { ... })` 订阅；离开时收到 `false`，切回收到 `true`。有后台副作用的页面（如 BPM 预览音频）应在 `visible === false` 时自行暂停。
- 外壳按消息来源 iframe 反查路由并路由 RPC，隐藏页面上未完成的请求不会串到当前页的后端；主题、调试模式与进程状态广播给所有已加载页面。
- 调试控制台的「重载当前页」只重载当前显示的 iframe；点击当前已激活的导航项不会重新加载页面。
- 每个访问过的页面会常驻渲染进程内存；后端 Python 进程仍按注册表的 `lifecycle` 独立释放 / 重启。

## 进程模型

- **每工具一个子进程**：首次调用时 spawn 并 `initialize` 握手，之后复用。
- **生命周期由注册表的 `lifecycle` 决定**：

  | 值 | 行为 | 用在哪 |
  | --- | --- | --- |
  | `idle`（默认） | 空闲超过阈值后释放，下次调用静默重启 | 普通工具 |
  | `persistent` | 一直常驻，不参与空闲释放 | 系统服务、以后的长连接监听 |
  | `once` | 每次调用结束立即释放 | 纯批处理、无会话状态 |

  空闲时长在 **设置 → 高级设置 → 运行时 → 空闲释放** 里选：立即退出 / 1 / 5 / 15 / 30 分钟，默认 5 分钟，改完立即生效（不用重启应用）。`ZEPHYR_IDLE_TIMEOUT` 环境变量优先于设置项：单位秒，`0` 表示立即释放、`off` 表示关闭，便于临时调试。
- 释放时**先摘除条目再优雅关闭**，正在处理请求（pending 非空）的进程会跳过本轮，不会打断在途调用；进程退出后按需重新 spawn，调用方无感。
- 工具之间状态隔离，单个进程崩溃不影响其他工具；可在调试控制台里单独重启该后端。
- **开发态与打包态的后端形态**：开发态由 `python-config.js` 解析解释器（`ZEPHYR_PYTHON` 环境变量 → 项目 `.venv` → 系统 `python`），直接跑 `python/tools/*.py` 与 `python/system/*.py`；打包态统一使用安装目录下的 `backend.exe`，通过 `backend.exe <入口 id>`（`system` / `bpm-analyzer` / `lrc-srt-editor`，入口表在 `python/backend.py`）分发。两种形态对主进程都是同一个 JSON-RPC 子进程模型，前端与协议无感知。
- **应用根目录**：开发态为项目根；打包态为主程序 exe 所在目录（安装目录），`data/` 与 `logs/` 固定在应用根下。主进程由 `registry.js` 计算并下发 `ZEPHYR_APP_ROOT`，Python 侧用 `python/paths.py` 的 `app_root()` 保持同一口径（冻结运行按 `sys.executable` 所在目录）。工具本地草稿文件同样落在 `<应用根>/data/drafts/<工具 id>.json`（当前 `lrc-srt-editor.json`），由工具后端经 `file_io` 原子写入，不使用浏览器 `localStorage`。
- 退出时先停止事件推送与空闲清扫，再同步结束所有子进程；Windows 上用 `taskkill /T /F` 结束整棵进程树（`.venv` 转发层 / PyInstaller onefile 引导进程都会再拉起真实 Python 子进程），避免残留孤儿进程。

## 协议约定

请求（主进程 → Python，写 stdin）：

```json
{"jsonrpc":"2.0","id":1,"method":"bpm.capabilities","params":{}}
```

响应（Python → 主进程，写 stdout）：

```json
{"jsonrpc":"2.0","id":1,"result":{"decoder":"soundfile","ready":true,"hint":null}}
{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"path 必须是非空字符串"}}
```

- **stdout 只允许协议 JSON**，日志一律 `print(..., file=sys.stderr)`。
- 无 `id` 视为通知，不返回响应；`shutdown` 通知会让进程干净退出。
- 内置方法：`initialize`（返回工具名、版本、可用方法列表、pid）、`shutdown`。
- 错误码遵循 JSON-RPC 2.0：`-32700` 解析错误、`-32600` 非法请求、`-32601` 方法不存在、`-32602` 参数错误、`-32603` 内部错误。

## 相关文档

- 写一个工具后端：[开发指南](./development.md)
- 日志的来源与格式：[配置、界面与日志](./configuration.md#日志)
