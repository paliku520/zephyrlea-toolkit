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
pip install -r python/requirements.txt   # 装后端依赖（仅「BPM 测试」需要；系统服务与「歌词字幕编辑」只用标准库）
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
| `npm run version:sync` | 把版本同步进 `package.json`（打包前需要，`npm run pack` 会自动执行） |
| `npm run pack:backend` | 用 PyInstaller 把 Python 后端打成 `build/backend/dist/backend.exe` |
| `npm run pack` | 同步版本 → 构建 backend.exe → electron-builder 生成 NSIS 安装包 + 免安装 zip（`dist/`） |
| `npm run pack:dir` | 只生成解包目录 `dist/win-unpacked/`（打包快速自测） |
| `npm run eol:check` | 检查工作区换行符是否符合约定（全 CRLF） |
| `npm run eol:fix` | 就地修正换行符 |
| `npm run icon:build` | 由 `assets/iron-origin.jpg` 重新生成多尺寸 `iron-origin.ico` |

## 打包发布

打包前准备一次构建依赖（运行应用不需要）：

```bash
npm install                                  # 含 electron-builder（devDependencies）
pip install -r python/requirements-build.txt # PyInstaller，装进项目 .venv
```

之后执行 `npm run pack`，产物在 `dist/`：

| 产物 | 说明 |
| --- | --- |
| `ZephyrLeaToolkit-<版本>-x64.exe` | NSIS 安装包（非一键，可选安装目录，默认按用户安装到可写目录） |
| `ZephyrLeaToolkit-<版本>-x64.zip` | 免安装压缩包，解压即用 |

- **后端**：开发态由 `.venv` 的 Python 拉起各后端脚本；打包态统一使用安装目录下的 `backend.exe <入口 id>`（`system` / `bpm-analyzer` / `lrc-srt-editor`），仍是「一个入口一个子进程」，协议与生命周期策略不变。打包脚本把 `python/` 全部后端打进 onefile 的 `backend.exe`（含 numpy / soundfile / libsndfile）。
- **离线打包**：`build.electronDist` 指向本地 `node_modules/electron/dist`，不联网重新下载 Electron（规避代理 / 证书问题）；electron-builder 先输出到 `.tmp` 暂存目录，成功后再合并到 `dist/`，重复打包不会被旧 `win-unpacked` 卡住。
- **数据与日志**：打包后 `data/`、`logs/` 固定在安装目录旁（与主程序同级）；开发态仍在项目根。安装包默认按用户安装到可写目录，不需要管理员权限。
- **软件信息**：版本取 `python/__version__.py`（`npm run pack` 自动同步到 `package.json`）；产品名 `ZephyrLea Toolkit`、主程序 `ZephyrLeaToolkit.exe`、`appId` `com.zephyrlea.toolkit`、发布者 `paliku520(ZephyrLea)`、版权 `Copyright © 2026 paliku520(ZephyrLea)`、图标 `assets/iron-origin.ico`，统一写在 `package.json` 的 `build` 字段；`backend.exe` 的版本资源由 `scripts/pack-backend.js` 按同一份版本与署名生成。
- 安装包未做代码签名，首次运行可能出现 Windows SmartScreen 提示；需要签名时在 `build.win` 里补证书配置。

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
│   └── renderer/              # 外壳 index.html（含启动加载页）/ app.js / app.css、theme.css ★主题令牌唯一来源、
│                              #   theme-boot.js 首屏主题、tool-base.css 公共基础与组件基线、icons.js、tool-bridge.js、
│                              #   debug.*、pages/{home,settings}、window-titlebar.js 标题栏按钮、
│                              #   ui/ 共享控件（ui-select.js/.css、number-stepper.js、confirm-dialog.js/.css、tooltip.js/.css）
├── python/
│   ├── __version__.py         # ★ 版本号唯一来源（改版本只改这里）
│   ├── backend.py             # 打包后端的统一入口：backend.exe <入口 id> 分发到 system / bpm-analyzer / lrc-srt-editor
│   ├── paths.py               # 应用根目录解析（开发态=项目根，打包态=安装目录）
│   ├── rpc.py                 # JSON-RPC 2.0 over stdio 服务基座
│   ├── logger.py              # ★ 可复用日志初始化（文件 + 控制台）
│   ├── requirements.txt       # 后端依赖（仅 BPM 测试需要：realtime-bpm-analyzer / numpy / soundfile；其它后端只用标准库）
│   ├── requirements-build.txt # 打包依赖（PyInstaller）
│   ├── system/settings_service.py   # 系统服务：setting.json 读写 + 运行时探测 + 文件访问
│   ├── system/file_io.py            # ★ 公共文件模块：路径校验、原子写入（工具共用）
│   └── tools/                 # 工具后端脚本（当前：bpm_analyzer.py、subtitle_editor.py）
├── tools/                     # 工具页面目录（每个工具一个子目录，当前：bpm-analyzer/、lrc-srt-editor/）
├── build/                     # 打包中间产物：build/backend/dist/backend.exe（gitignore）
├── dist/                      # 打包产物：安装包 / zip / win-unpacked（gitignore）
├── data/setting.json          # 运行期配置（gitignore，首次写入自动创建；打包态在安装目录旁）
├── data/drafts/               # 工具本地草稿文件（gitignore，按需创建；当前：lrc-srt-editor.json）
├── logs/                      # 运行日志（gitignore；打包态在安装目录旁）
├── docs/                      # 详细文档（见下节）
└── scripts/                   # selftest.js 协议自检 / version.js 版本 / eol.js 换行
                               #   make-icon.js 与 icon-build.js 生成 ico
                               #   pack-backend.js 构建 backend.exe / pack.js 一键出包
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
