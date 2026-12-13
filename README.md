# ZephyrLea Toolkit

基于 **Electron 31 + Python 3.13/3.14** 的模块化桌面工具集框架。

- 前端：原生 HTML / CSS / JS，**只渲染 UI，不做任何逻辑计算**
- 后端：每个工具一个常驻 Python 子进程，所有业务逻辑都在 Python 侧
- 通信：Electron 主进程 ↔ Python 子进程走 **stdin/stdout 的 JSON-RPC 2.0**（一行一条 JSON）
- 模块化：主进程维护内置注册表，前端据此动态渲染工具菜单

## 快速开始

Windows 上直接双击 `start.bat`（会自检依赖、清掉宿主环境注入的 `ELECTRON_RUN_AS_NODE`、按需加 safe 参数）。

```bat
start.bat                        :: safe 模式启动（默认）
start.bat normal                 :: 不加额外 Chromium 参数
start.bat dev                    :: safe + DevTools
start.bat safe --self-test       :: 透传额外参数给 electron
```

也可以在终端里手动执行：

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
| `npm run screenshot` | 截图到 `.tmp/ui.png`（`--page=<id>` 指定页面，`--screenshot-debug=<path>` 顺带截调试控制台） |
| `npm run version:show` | 打印当前版本（来源 `python/__version__.py`） |
| `npm run version:sync` | 把版本同步进 `package.json`（仅打包前需要） |
| `npm run eol:check` | 检查换行符是否符合约定（文本 LF、批处理 CRLF） |
| `npm run eol:fix` | 就地修正换行符 |

## 目录结构

```
zephyrlea-toolkit/
├── start.bat                  # ★ Windows 一键启动（CRLF，见 .gitattributes）
├── src/
│   ├── main/                  # Electron 主进程
│   │   ├── index.js           # 入口：窗口、单实例、启动流程、退出清理
│   │   ├── registry.js        # ★ 注册表（工具 / 内置页面 / 系统服务）
│   │   ├── settings.js        # 设置门面：启动期读取、缩放、窗口尺寸持久化
│   │   ├── python-config.js   # Python 解释器解析（env → .venv → 系统）
│   │   ├── python-bridge.js   # 单个后端子进程的 JSON-RPC 客户端
│   │   ├── tool-manager.js    # 多进程池与生命周期
│   │   ├── logger.js          # 主进程日志（写共享文件，来源 main/bridge/ipc）
│   │   ├── version.js         # 从 __version__.py 读取版本（不启动 Python）
│   │   ├── debug-window.js    # 调试控制台子窗口 + 日志汇聚
│   │   └── ipc.js             # IPC 通道（信封式返回）
│   ├── preload/preload.js     # contextBridge 暴露 window.toolkit
│   └── renderer/
│       ├── index.html         # 外壳：侧边栏 + iframe + 状态栏
│       ├── app.js             # 菜单渲染、路由、iframe↔主进程转发
│       ├── app.css
│       ├── tool-base.css      # 页面公共样式（含浅色主题变量）
│       ├── icons.js           # 内联 SVG 图标表（stroke 跟随 currentColor）
│       ├── tool-bridge.js     # 页面里的 window.ToolBridge
│       ├── debug.html / debug.css / debug.js   # 调试控制台界面
│       └── pages/             # 内置页面
│           ├── home.html / home.css / home.js
│           └── settings.html / settings.css / settings.js
├── python/
│   ├── __version__.py         # ★ 版本号唯一来源（改版本只改这里）
│   ├── rpc.py                 # JSON-RPC 2.0 over stdio 服务基座
│   ├── logger.py              # ★ 可复用日志初始化（文件 + 控制台）
│   ├── requirements.txt
│   ├── system/
│   │   └── settings_service.py   # 系统服务：setting.json 读写 + 运行时探测
│   └── tools/                 # 每个工具一个后端脚本
│       ├── hello_world.py
│       ├── system_info.py
│       └── text_stats.py
├── tools/                     # 每个工具一个页面目录
│   ├── hello-world/
│   ├── system-info/
│   └── text-stats/
├── data/                      # 运行期配置（gitignore，首次写入自动创建）
│   └── setting.json
├── logs/                      # 运行日志（已 gitignore）
└── scripts/
    ├── selftest.js            # 协议自检
    └── version.js             # 版本查看 / 同步 package.json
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

## 日志

**一次启动 = 一个文件**：`logs/app-YYYYMMDD-HHMMSS.log`。文件名由主进程启动瞬间决定，通过 `ZEPHYR_LOG_FILE` 环境变量下发给每个 Python 工具进程，因此主进程与所有工具写同一份文件，历史日志不会被覆盖（同一秒内重复启动会自动加 `-1` 序号）。

每行格式统一为 `[时:分:秒][来源][等级] 消息`（日期由文件名承担），一眼看出是哪一层写的：

```
[11:14:00][main][INFO] 启动 Electron 31.7.7 · Node 20.18.0 · win32/x64
[11:14:01][bridge:hello-world][INFO] 启动 Python 进程: ...\.venv\Scripts\python.exe ...\hello_world.py
[11:14:01][py:hello-world][INFO] hello-world v0.1.0 就绪 pid=20396 python=3.14.7
[11:14:01][bridge:hello-world][WARN] 进程退出 code=null signal=SIGTERM
```

| 来源 | 含义 |
| --- | --- |
| `main` | Electron 主进程（启动、退出、自检、截图） |
| `bridge:<tool-id>` | 主进程侧的工具进程管理：拉起、握手、退出、超时 |
| `py:<tool-id>` | Python 工具进程 |
| `py:rpc` | RPC 基座的兜底日志 |
| `ipc` | IPC 通道异常 |

其它约定：

- 默认**同时写文件与控制台**。控制台走 stderr，绝不污染 stdout 的 JSON-RPC 协议流；在真终端里级别带颜色，被 Electron 接管时自动关闭颜色以免日志里出现转义码。
- 多行内容（如 traceback）续行自动缩进对齐，读起来不会散架。
- 日志目录自动创建；`logs/` 已加入 `.gitignore`。
- `ZEPHYR_LOG_LEVEL=DEBUG|INFO|WARNING|ERROR` 调级别，`NO_COLOR=1` 关颜色，`ZEPHYR_LOG_DIR` 换目录。

工具里直接用 `Server` 自带的 logger（`__init__` 已初始化）：

```python
@server.method("my.run")
def run(params: dict) -> dict:
    server.log.info("开始处理，输入长度=%d", len(str(params)))
    return {"ok": True}
```

独立脚本或非 `Server` 场景：

```python
from logger import setup_logger

log = setup_logger("py:my-script")   # 没有 ZEPHYR_LOG_FILE 时自建时间戳文件
log.warning("降级：缺少 psutil")
try:
    ...
except Exception:
    log.exception("处理失败")        # 自动附带 traceback
```

## 内置页面与设置

侧边栏顶部是**主页**（默认启动页），底部是**设置**，两者都是 iframe 页面，和工具页走同一套桥接；区别是它们不从属于某个工具，能力来自外壳白名单。

### 主页

- 工具卡片全部由注册表生成，点卡片即切到该工具；
- 卡片右下角显示后端进程状态（未启动 / 运行中 / 启动失败），**仅在调试模式开启时显示**，随进程状态实时刷新；
- 页面本身不展示版本号、路径、pid 等调试信息，这些统一放到调试控制台。

### 设置

页面上只有「外观」常驻，其余三组收在 **高级设置** 折叠卡片里（默认收起，点标题展开）。

| 分组 | 项目 | 说明 |
| --- | --- | --- |
| 外观 | 主题 | 深色 / 浅色 / 跟随系统；只换 CSS 变量，布局不变 |
| 外观 | 界面缩放 | 80%–150%，通过 `webContents.setZoomFactor` 应用到整个窗口 |
| 高级设置 · 运行时 | 只读信息 | Python 版本、解释器来源与路径、数据目录、配置文件、运行中后端数 |
| 高级设置 · 运行时 | 动作 | 「重新探测」重新读取运行时信息；「重启全部后端」停掉所有 Python 进程 |
| 高级设置 · 启动行为 | 记住窗口尺寸 | 退出时记录大小与位置，下次启动恢复 |
| 高级设置 · 启动行为 | 单实例运行 | 再次启动时拉起已有窗口（改完需重启生效） |
| 高级设置 · 启动行为 | 启动时恢复上次页面 | 关闭时记住停留页面；关掉则每次从主页开始 |
| 高级设置 · 调试 | 调试模式 | 开启后可用独立调试控制台（Ctrl+Shift+D），**同时决定是否显示工具运行状态**；仅本次运行有效，不写配置文件 |

### setting.json

位置：`<项目根>/data/setting.json`（`data/` 已 gitignore，首次写入时自动创建）。

```json
{
  "version": 1,
  "appearance": { "theme": "dark", "scale": 1.0 },
  "startup": {
    "rememberWindow": true,
    "singleInstance": true,
    "restoreLastPage": false,
    "lastPage": "home",
    "window": { "width": 1180, "height": 780, "x": null, "y": null }
  }
}
```

> **调试模式不在这个文件里**。它只存在内存中，每次启动都从「关闭」开始，关掉应用即失效——避免随手打开的调试状态被带到下一次运行。

持久化由 **系统服务进程**（`python/system/settings_service.py`，注册表里 `kind='service'`）负责：

- **写入时机**：只有**修改设置**时才写盘。切页面、拖窗口只记在内存，退出时若有变化才合并补写一次（无变化则完全不写）；
- 写入**原子化**：`setting.json.tmp` → `fsync` → `os.replace`，写一半断电不会留下损坏文件；
- 读取时与默认值**深合并**，旧配置缺字段自动补全；同时按默认值结构**裁剪未知键**（旧版本遗留的 `debug` 段会自动清掉）；
- 写入前做**字段白名单 + 类型校验**：未知键丢弃、非法值（如 `theme: "blue"`）直接报错，不会把配置写成任意结构；
- 文件损坏时回退默认值并在设置页提示，不会因此启动失败。

### 页面能调的外壳能力（白名单）

页面除了 `ToolBridge.call()` 走 Python，还可以用 `ToolBridge.shell()` 调这些只读/导航能力：

| 方法 | 作用 |
| --- | --- |
| `app.tools` / `app.pages` | 取工具与内置页面列表 |
| `app.runtime` | Electron / Python 运行时信息 |
| `app.status` | 当前各后端进程状态 |
| `app.open` | 切到指定页面或工具（`{ id }`） |
| `app.settings.get` / `app.settings.set` / `app.settings.reset` | 设置读写（最终仍落到系统服务进程） |
| `app.restartAll` | 重启全部后端进程 |
| `app.openDebug` | 打开调试控制台窗口 |

## 调试控制台

主窗口只用来干活，调试信息全部集中在独立的调试控制台窗口（`src/renderer/debug.html`）。

- **打开方式**：设置 → 高级设置 → 调试 → 开启「调试模式」，再点「打开调试控制台」；开启期间随时 `Ctrl+Shift+D` 开关。
- **不持久化**：调试模式只存在本次运行内，**重开应用自动恢复关闭**，需要重新开启；`--dev` 启动时默认视为开启（仍可手动关闭）。
- **实时日志**：主进程（`main` / `ipc` / `bridge:*`）与 Python（`py:*`）合流成一条时间线，支持级别过滤（ALL / DEBUG / INFO / WARN / ERROR）、关键字搜索、暂停（缓冲新日志）与清屏。
- **进程管理**：每个后端一条，显示状态与 pid，可单独重启；顶部还有「重启全部后端」。
- **路径**：日志文件、日志目录、配置文件、数据目录，支持打开 / 在文件夹中定位 / 复制。
- **页面操作**：直接跳到某个内置页面或工具（主窗口随之切换），以及「重载当前页」。
- 控制台只是实时看，日志仍然照常写入 `logs/app-*.log`；关掉窗口不影响主窗口运行。

## 版本号

唯一来源是 **`python/__version__.py`**：

```python
__version__ = "0.1.0"   # 语义化版本 MAJOR.MINOR.PATCH，可带 -rc.1 / +build 后缀
```

改版本只改这一行，下面这些地方会全部跟着变，不需要改任何其他文件：

- 窗口标题（`ZephyrLea Toolkit v0.1.0`）与启动日志
- 侧边栏品牌区的版本号、主页副标题
- 设置 → 高级设置 → 运行时的「应用版本」
- 调试控制台标题栏
- Python 后端的 `initialize` 握手版本（各工具不再硬编码版本）
- `runtime.info` 返回的 `app.version`

主进程用 `src/main/version.js` 直接读取这个文件并做语义化格式校验，**不会为此启动 Python**；格式不合法时回退 `0.0.0` 并在日志里告警，不会影响启动。

`package.json` 的 `version` 只被打包工具读取，日常开发无需关心；准备打包时执行一次 `npm run version:sync` 即可，`npm run version:show` 可随时核对两者是否一致。

## 换行符

Windows 本地开发，采用 **工作区 CRLF / 仓库 LF** 的组合：

| 位置 | 换行 | 谁负责 |
| --- | --- | --- |
| 工作区文件（编辑器里看到的） | CRLF | `.editorconfig`（`end_of_line = crlf`）约束编辑器；`npm run eol:fix` 兜底修正 |
| git 仓库内存储 | LF | `.gitattributes` 的 `* text=auto` + `core.autocrlf=true` 自动转换 |

这样本地所有文件都是 Windows 原生的 CRLF，而 `git add` 时 git 静默转成 LF 存储——**不会再出现 `CRLF will be replaced by LF` 告警**，以后进 CI / Docker / WSL 或换 Mac 也不会因为 CRLF 报错。

换新机器 clone 后确认一次即可：

```bash
git config core.autocrlf true   # 仓库已带 .gitattributes，这一步保证转换方向正确
npm run eol:check               # 检查工作区是否为 CRLF
npm run eol:fix                 # 若有非 CRLF 文件（比如脚本生成的），一条命令修好
```

> 注意：Node/Python 以文本模式写文件时可能写出 LF（Python 的 `write_text` 在 Windows 上默认给 CRLF，Node 的 `fs.writeFileSync` 则原样写入）。做完批量生成后跑一次 `npm run eol:check`，有偏离再用 `eol:fix`。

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

3. 在 `src/main/registry.js` 追加一条 `kind: 'tool'` 的记录（id / name / icon / description / html / python），菜单、主页卡片与进程路由自动生效，无需改任何前端代码。

   其中 `icon` 填 `src/renderer/icons.js` 里的图标名（如 `sparkles`、`monitor`、`file-text`），**不要用 emoji**。需要新图标时在 `ICONS` 里加一条即可，图标是内联 SVG，描边用 `currentColor`，会自动跟随深色/浅色主题与选中态：

   ```js
   // src/renderer/icons.js
   ICONS['my-icon'] = [
     ['path', { d: 'M4 12h16' }],
     ['circle', { cx: '12', cy: '12', r: '3' }],
   ];
   ```

## 常见问题

**启动即崩，日志里有 `GPU process isn't usable. Goodbye.`**
远程桌面、虚拟机或受限环境里 Chromium 的 GPU 进程可能起不来，用 `npm run start:safe`（等价于 `--disable-gpu`）。应用本身是纯 2D 界面，软件渲染没有明显性能损失。

**报 `Cannot read properties of undefined (reading 'whenReady')`**
说明 `ELECTRON_RUN_AS_NODE=1` 被继承进了环境（常见于从 Electron 版 IDE 的终端里启动），Electron 退化成了纯 Node。启动前清掉这个变量即可，例如 `env -u ELECTRON_RUN_AS_NODE npm start`。

**状态栏里的 pid 和工具页面显示的 pid 不一样，哪个是真的？**
页面里显示的是真解释器的 pid。Windows 上 `.venv/Scripts/python.exe` 只是转发层，会再拉起一个子进程执行脚本；桥接层握手完成后统一改用 `initialize` 返回的真实 pid，两者应当一致。退出时转发层被 kill，子进程读到 stdin EOF 后自行退出，不会残留孤儿进程。

**改了 Python 代码要重启应用吗？**
不用。点击顶部「重启后端」或状态栏对应 chip 即可单独重启该工具的进程，其他工具不受影响。

**设置改了没生效 / 配置文件被手改坏了？**
设置页的「恢复默认」会重写 `data/setting.json`。若手工编辑导致 JSON 非法，启动时系统服务会记录一条 WARNING 并回退到默认值，同时设置页顶部会提示读取异常——不会卡在启动阶段。

**为什么改完设置后文件没有立刻变？不是「改一项写一次」吗？**
外观/启动行为/调试这些项是改完即写；而「窗口尺寸」「上次页面」属于会话状态，切页面和拖动窗口只记在内存里，退出时若有变化才补写一次，避免每次导航都写盘。

**主窗口为什么看不到日志、pid、版本号了？**
这些属于调试信息，统一收进了调试控制台（`Ctrl+Shift+D`），主窗口只保留导航与页面内容。设置页的「运行时」分组仍然展示环境信息，那是用户主动打开查看的配置页。

**`setting.json` 会被 git 提交吗？**
不会，`data/` 已加入 `.gitignore`。默认值写在 `settings_service.py` 的 `DEFAULTS` 里，跟着代码走。

## 许可

MIT © 2026 paliku520(ZephyrLea)
