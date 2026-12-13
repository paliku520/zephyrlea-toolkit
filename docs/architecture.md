# 架构与协议

[← 返回 README](../README.md)

工具页面只负责渲染，所有计算都在 Python 子进程里完成，两层之间是一条 JSON-RPC 2.0 管道。本文说明这条链路怎么走、进程怎么管、协议有哪些硬性约束。

## 调用链

```
工具页面 (iframe)
  │ ToolBridge.call('text.stats', {...})  →  postMessage
外壳 app.js
  │ window.toolkit.invoke(toolId, method, params)  →  ipcRenderer.invoke
主进程 ipc.js → ToolManager → PythonBridge
  │ JSON-RPC 2.0（一行一条 JSON）写 stdin
Python 工具进程 → 计算 → 结果写 stdout → 原路返回，前端只负责渲染
```

## 进程模型

- **每工具一个常驻子进程**：首次调用时 spawn 并 `initialize` 握手，之后复用。
- 工具之间状态隔离，单个进程崩溃不影响其他工具；可在调试控制台里单独重启该后端。
- 解释器查找顺序：`ZEPHYR_PYTHON` 环境变量 → 项目 `.venv` → 系统 `python`。
- 退出时先停止事件推送，再同步 kill 所有子进程，避免 Windows 上残留孤儿进程。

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

- **stdout 只允许协议 JSON**，日志一律 `print(..., file=sys.stderr)`。
- 无 `id` 视为通知，不返回响应；`shutdown` 通知会让进程干净退出。
- 内置方法：`initialize`（返回工具名、版本、可用方法列表、pid）、`shutdown`。
- 错误码遵循 JSON-RPC 2.0：`-32700` 解析错误、`-32600` 非法请求、`-32601` 方法不存在、`-32602` 参数错误、`-32603` 内部错误。

## 相关文档

- 写一个工具后端：[开发指南](./development.md)
- 日志的来源与格式：[配置、界面与日志](./configuration.md#日志)
