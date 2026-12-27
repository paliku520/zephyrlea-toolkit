# 更新日志

本文件记录 ZephyrLea Toolkit 的所有重要变更。

格式遵循 [Keep a Changelog 1.1.0](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循[语义化版本 2.0.0](https://semver.org/lang/zh-CN/)。版本号唯一来源是 `python/__version__.py`，Git 标签与之同名（如 `v0.1.0`）。

## [未发布]

（暂无）

## [0.1.0] - 2026-12-27

首个版本：基于 Electron + Python 的模块化桌面工具集，包含应用外壳、两个可用工具与完整的 Windows 打包发布流程。以下按用户可见能力汇总自 `5500afd` 以来的 33 个提交。

### 新增

**应用外壳与界面**

- 侧边栏 + iframe 页面架构：主页（由注册表自动生成工具卡片）、设置、工具页统一通过 `ToolBridge` 桥接；访问过的页面保活，切页不丢失分析结果与表单状态（`onVisibility` 通知前后台）。
- 主题系统：深色 / 浅色 / 跟随系统，首屏绘制前写入 `data-theme` 避免闪白；`theme.css` 是颜色、圆角、阴影等令牌的唯一来源。
- 自绘界面控件：40px 自绘标题栏（拖动、双击最大化由系统接管，系统按钮自绘）、常驻滚动条、下拉框（`ui-select`）、数字步进器（`number-stepper`）、悬停提示（`tooltip`）、基于 `<dialog>` 的确认对话框（`confirm-dialog`）、可嵌套折叠小节（`collapse`）、右下角堆叠的 Toast 通知（`toast`）。
- 启动加载页：窗口先显示品牌加载页，待系统服务完成握手后再挂载外壳；启动失败时展示原因并提供「重试」。
- 应用图标：`assets/iron-origin.ico`（16–256 共 7 档），`npm run icon:build` 由源图重新生成。

**工具**

- **BPM 测试**（`bpm-analyzer`）：导入音频（选择文件或拖放），按检测引擎（tempogram / peaks）与节拍范围计算 BPM；支持自选分析区间，带预览播放、进度条与「设为起点 / 终点」；输出 BPM、置信度、候选读数与完整参数，结果可导出 JSON。解码与节拍检测全部在 Python 侧完成，算法借用 `realtime-bpm-analyzer`（Apache-2.0）；缺少依赖时页面给出补齐命令，单次分析超过 10 分钟会先弹出确认。
- **歌词字幕编辑**（`lrc-srt-editor`）：逐条编辑 LRC 歌词与 SRT 字幕，支持新建、打开、另存为与拖放；提供格式互转、整体时间偏移、LRC 元数据标签、校验问题与统计；可载入音频预览并在当前播放位置取时间打轴；未保存的修改自动写入本地草稿（`data/drafts/lrc-srt-editor.json`），重启后可恢复。

**系统与设置**

- 配置持久化：`data/setting.json` 由常驻系统服务原子写入（临时文件 + `fsync` + 替换）；读取时与默认值深合并并按白名单裁剪，非法值报错、文件损坏回退默认；仅在修改设置时写盘。
- 设置页：主题选择、启动行为（记住窗口尺寸、单实例运行、恢复上次页面）；「高级设置」按运行时 / 启动行为 / 日志 / 调试分组，改为二级折叠。
- 后端进程池：每工具一个 Python 子进程，JSON-RPC 2.0 over stdio（一行一条 JSON）；按注册表 `lifecycle` 管理（`idle` 空闲释放 / `persistent` 常驻 / `once` 用后即退）；空闲时长可选立即退出或 1 / 5 / 15 / 30 分钟，改完即时生效；退出时结束整棵进程树，避免残留孤儿进程。
- 调试模式与独立调试控制台（`Ctrl+Shift+D`）：实时合流主进程与 Python 日志，支持级别过滤、关键字搜索、暂停与清屏；查看各后端状态 / pid / 生命周期并单独重启；显示配置、日志、数据路径；可跳转页面、重载当前页；控制台窗口支持置顶。调试模式仅本次运行有效，不写入配置文件。
- 日志：一次启动一个文件（`logs/app-YYYYMMDD-HHMMSS.log`），主进程与所有 Python 进程写同一份；统一格式与级别，多行内容自动缩进；设置页可查看日志占用并清理历史日志（保留当前会话正在写入的日志）。
- 页面缩放固定为 100%，屏蔽 `Ctrl+加号 / 减号 / 0`、`Ctrl+滚轮` 与菜单缩放项，避免临时缩放挤乱自绘标题栏与工具页布局。

**工程与发布**

- 版本号唯一来源 `python/__version__.py`，统一同步到主进程、界面、日志与打包信息；提供 `npm run version:show / version:sync`。
- 开发与验证命令：`npm run selftest`（纯 Node 校验各工具 JSON-RPC 握手）、`npm run smoke`（Electron 启动冒烟）、`npm run screenshot -- --page=<id>`（界面截图）、`npm run eol:check / eol:fix`（换行符检查 / 修正）。
- Windows 打包发布：`npm run pack` 一条命令完成版本同步 → PyInstaller 打 onefile `backend.exe`（`system` / `bpm-analyzer` / `lrc-srt-editor` 共用入口）→ electron-builder 生成 NSIS 安装包（`ZephyrLeaToolkit-<版本>-x64.exe`）与免安装 zip（`ZephyrLeaToolkit-<版本>-x64.zip`）。支持离线打包（复用本地 `node_modules/electron/dist`）、`npm run pack:dir` 快速自测与 `npm run pack:backend` 单独构建后端；打包态数据与日志固定写在安装目录旁。
- 启动脚本 `start.bat`：自动清理宿主注入的 `ELECTRON_RUN_AS_NODE`，按需附加 safe 参数，并透传额外启动参数。
- 文档与仓库约定：`README.md`（面向用户）、`docs/`（架构与协议、配置与日志、开发指南、常见问题）、`AGENTS.md`（公共基线与协作约定）以及统一的换行策略（工作区 CRLF / 仓库 LF）。

### 变更

- 统一视觉与样式基线：全应用采用 BPM 极简风（无投影卡片、8px 圆角、20/24 内边距、6px 主按钮、纵向贴底布局），沉淀到 `theme.css`、`tool-base.css` 与 `src/renderer/ui/` 共享控件；工具页只写专属布局，不覆写公共组件。
- 工具页标题与描述由外壳顶栏按注册表统一渲染，工具页不再重复标题。
- 主页的后端运行状态仅在开启调试模式时显示；版本、路径、pid 等调试信息统一收进调试控制台。
- 短提示统一改用 Toast（BPM 测试、设置页保存反馈等），需要用户决策的操作统一改用确认对话框。
- 界面外壳与工具页样式整体重构：BPM 分析页、设置页、主页与调试控制台全部对齐共享基线。

### 修复

- 修复开启调试模式后状态指示点显示异常的问题。
- 修复调试控制台挂 `parent` 后 Windows 强制置顶、置顶开关失效的问题，改为独立顶层窗口。
- 修复 BPM 节拍范围与读数在长文本或小窗口下显示不完整的问题。
- 修正多处界面细节问题（对齐、间距、滚动条、浮层位置等）。

### 移除

- 删除占位示例工具 `hello-world`、`system-info`、`text-stats`，仓库只保留真实可用的工具。
- 移除设置中的「界面缩放」选项与 `appearance.scale` 字段（旧配置读取时自动裁掉）。
- 移除系统原生窗口框架、滚动条、下拉框与 `input[type="number"]` 原生步进器，改为自绘实现。

## 提交索引

> 自首个提交至 `v0.1.0` 的全部提交，按时间从旧到新排列。

| 提交 | 说明 |
| --- | --- |
| `5500afd` | init commit |
| `ca85479` | 搭建模块化工具包骨架 |
| `edab93e` | git 自动处理 CRLF 换行、增加日志工具 logger.py、增加 start.bat 启动脚本 |
| `ba4447c` | 增加主页和设置页，并实现 setting.json 的持久化 |
| `eae2d91` | 增加调试模式和输出控制台 |
| `27ca950` | 控制 setting.json 的写入频率、使用 SVG 图标 |
| `e45b1f0` | 工具状态改为需要打开 debug 才会显示，取消 debug 持久化 |
| `40d46bb` | 增加 `__version__.py` |
| `ab81588` | Update README |
| `f52c69f` | 增加工具进程闲时释放 |
| `fdc3b85` | 自绘标题栏、滚动条、下拉框 |
| `c06198a` | 添加应用图标，优化标题栏 |
| `a92342f` | 修复打开 debug 模式状态点显示不正常的问题 |
| `211da46` | 优化 UI 效果、控制台窗口增加可选置顶 |
| `903cb6c` | 去除控制台窗口的 parent 参数 |
| `c21fef3` | 添加 BPM 测试工具 |
| `248ec4c` | 修正 UI 问题，增加公共文件访问脚本（file_io） |
| `0934786` | 使用数字输入框自绘步进器（替代系统原生 spinner） |
| `822a226` | BPM 分析页增加预览进度条、整理 UI |
| `3768da9` | BPM 范围和读数完整显示 |
| `a8b08b4` | 增加清理日志文件设置项、取消界面缩放功能 |
| `6d3cd7e` | 增加 Toast 提示框 |
| `1397bce` | 应用 Toast 提示框于 BPM 测试功能 |
| `5eabaa2` | BPM 测试支持自选音频时间范围 |
| `f89d12c` | BPM 测试 UI 重构 |
| `4112239` | 删除占位工具并统一外壳样式基线 |
| `4431f4c` | 更新 BPM 测试工具 |
| `0c039ba` | BPM 测试工具页面保活 |
| `c211920` | 增加打包脚本 |
| `9d270a3` | 离线打包软件 |
| `20064ee` | feat: 启动加载页与系统服务就绪门控 |
| `714f16c` | feat: 新增歌词字幕编辑器（LRC/SRT）与本地草稿文件 |
| `03b66a4` | feat(settings): 高级设置改为二级折叠 |

[未发布]: https://github.com/paliku520/zephyrlea-toolkit/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/paliku520/zephyrlea-toolkit/releases/tag/v0.1.0
