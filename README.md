# ZephyrLea Toolkit

基于 **Electron 31 + Python 3.13/3.14** 的模块化桌面工具集框架。当前版本 **v0.1.0**。

| 层 | 约定 |
| --- | --- |
| 前端 | 原生 HTML / CSS / JS，**只渲染 UI，不做任何逻辑计算** |
| 后端 | 每个工具一个常驻 Python 子进程，业务逻辑全在 Python 侧 |
| 通信 | Electron 主进程 ↔ Python 子进程走 **stdin/stdout 的 JSON-RPC 2.0**（一行一条 JSON） |
| 扩展 | 主进程维护注册表，菜单、主页卡片与进程路由据此自动生成 |

## 快速开始

Windows 上直接双击 `start.bat`（会自检依赖、清掉宿主环境注入的 `ELECTRON_RUN_AS_NODE`、按需加 safe 参数）。

```bat
start.bat                        :: safe 模式启动（默认）
start.bat normal                 :: 不加额外 Chromium 参数
start.bat dev                    :: safe + DevTools
start.bat safe --self-test       :: 透传额外参数给 electron
```

也可以手动执行：

```bash
npm install                     # 安装 Electron 31
py -3.14 -m venv .venv          # 用 Python 3.14 建虚拟环境（也可用 3.13）
pip install -r python/requirements.txt   # 装后端依赖（仅「BPM 测试」需要；系统服务只用标准库）
npm run selftest                # 纯 Node 侧验证 stdio 协议（不开窗口）
npm start                       # 启动应用
```

> 没装 `python/requirements.txt` 里的依赖也能启动，只有「BPM 测试」会在页面上提示补齐命令。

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
| `npm run eol:check` | 检查工作区换行符是否符合约定（全 CRLF） |
| `npm run eol:fix` | 就地修正换行符 |
| `npm run icon:build` | 由 `assets/iron-origin.jpg` 重新生成多尺寸 `iron-origin.ico` |

## 目录结构

```
zephyrlea-toolkit/
├── start.bat                  # ★ Windows 一键启动（CRLF，见 .gitattributes）
├── assets/
│   ├── iron-origin.jpg        # 图标源图（侧边栏品牌区直接用它）
│   └── iron-origin.ico        # 多尺寸图标（窗口/任务栏），由 npm run icon:build 生成
├── src/
│   ├── main/                  # 主进程：index 入口、registry ★注册表、settings 门面、
│   │                          #   python-config 解释器解析、python-bridge 子进程客户端、
│   │                          #   tool-manager 进程池、logger 日志、version 版本、
│   │                          #   debug-window 调试控制台、ipc 通道、
│   │                          #   window-chrome 自绘标题栏的窗口控制
│   ├── preload/preload.js     # contextBridge 暴露 window.toolkit
│   └── renderer/              # 外壳 index.html / app.js / app.css、theme.css ★主题令牌唯一来源、
│                              #   tool-base.css 公共基础与组件基线、icons.js、tool-bridge.js、
│                              #   debug.*、pages/{home,settings}、window-titlebar.js 标题栏按钮、
│                              #   ui/ 共享控件（ui-select.js/.css、number-stepper.js、confirm-dialog.js/.css、tooltip.js/.css）
├── python/
│   ├── __version__.py         # ★ 版本号唯一来源（改版本只改这里）
│   ├── rpc.py                 # JSON-RPC 2.0 over stdio 服务基座
│   ├── logger.py              # ★ 可复用日志初始化（文件 + 控制台）
│   ├── requirements.txt       # 后端依赖（BPM 测试需要：realtime-bpm-analyzer / numpy / soundfile）
│   ├── system/settings_service.py   # 系统服务：setting.json 读写 + 运行时探测 + 文件访问
│   ├── system/file_io.py            # ★ 公共文件模块：路径校验、原子写入（工具共用）
│   └── tools/                 # 工具后端脚本（当前：bpm_analyzer.py）
├── tools/                     # 工具页面目录（每个工具一个子目录，当前：bpm-analyzer/）
├── data/setting.json          # 运行期配置（gitignore，首次写入自动创建）
├── logs/                      # 运行日志（gitignore）
├── docs/                      # 详细文档（见下节）
└── scripts/                   # selftest.js 协议自检 / version.js 版本 / eol.js 换行
                               #   make-icon.js 生成 ico（icon-build.js 负责拉起 Electron）
```

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | 调用链、进程模型、JSON-RPC 协议约定 |
| [docs/configuration.md](docs/configuration.md) | 界面（主页 / 设置 / 调试控制台）、`setting.json` 字段与持久化、日志 |
| [docs/development.md](docs/development.md) | 新增一个工具、页面可用的外壳能力、版本号与换行符约定 |
| [docs/faq.md](docs/faq.md) | 启动失败、进程数量、配置不生效等排查 |

## 借物表

工具的算法与素材若来自外部项目，统一记在这里。工具页面本身也会注明来源，方便单独分享某一页时不丢出处。

| 工具 | 借用的东西 | 用途 | 许可 |
| --- | --- | --- | --- |
| BPM 测试（`bpm-analyzer`） | [dlepaux/realtime-bpm-analyzer](https://github.com/dlepaux/realtime-bpm-analyzer) 的官方 Python 移植版（PyPI `realtime-bpm-analyzer`，源码同仓库） | 音频节拍（BPM）检测：本工具只负责解码、单声道混音与展示，检测算法与置信度、候选读数均由该库给出 | Apache-2.0 |

> 依赖 `realtime-bpm-analyzer` / `numpy` / `soundfile`，安装命令见 `python/requirements.txt`。
> 该库的 JS 版原生面向浏览器（Web Audio / 麦克风），本项目用的是随仓库发布的 Python 移植版，
> 两者共用同一套 conformance vectors，同一段采样给出同一读数。

## 许可

MIT © 2026 paliku520(ZephyrLea)
