# Agent 工作约定

适用于在本仓库工作的所有编码 Agent 与协作者。核心原则：**一切改动以公共基线为准；已有基线必须继承，没有基线就先新建基线，再在工具/页面里引用。**

## 公共基线清单（单一来源）

| 领域 | 基线位置 | 约定 |
| --- | --- | --- |
| 主题令牌 | `src/renderer/theme.css` | 颜色、阴影、动效、`--mono` 的唯一定义；只消费 `var(--*)`，不写死 hex / rgba；深浅主题靠 `data-theme` 切换 |
| 页面与公共样式 | `src/renderer/tool-base.css` | 卡片、主按钮、输入框、滚动条、数字步进器与纵向贴底页面布局；工具页只写专属布局，不覆写 `.card`、`button.primary` 等公共类 |
| 共享控件 | `src/renderer/ui/` | 现有 `ui-select.js/.css`、`number-stepper.js`、`confirm-dialog.js/.css`、`tooltip.js/.css`、`collapse.js/.css`；新的跨页控件先放这里并抽公共样式，再供页面引用 |
| 外壳能力 | `src/renderer/tool-bridge.js` + `src/renderer/app.js` 白名单 | 工具页只能通过 `ToolBridge.call()`（后端）、`ToolBridge.shell()`（导航/文件/剪贴板等）、`ToolBridge.toast()`（提示）、`ToolBridge.onVisibility()`（切页保活可见性）访问能力；禁止直接碰 Node、fs、原生对话框 |
| 标题与描述 | `src/main/registry.js` + 外壳顶栏 | 页面名称与描述由顶栏按注册表统一渲染；工具页不重复 `<h1>` / `.lead`（主页、设置按各自内置版式） |
| 工具页面结构 | `tools/<id>/{index.html,style.css,tool.js}` | 固定引入顺序：样式 `tool-base.css` → 共享控件样式 → `style.css`；脚本 共享控件 → `tool-bridge.js` → `tool.js`；页面只渲染，不做业务计算 |
| 后端协议与公共模块 | `python/rpc.py`、`python/logger.py`、`python/system/`、`python/system/file_io.py` | JSON-RPC 2.0 over stdio，一行一条 JSON；stdout 只走协议、日志走 stderr；文件校验/写入复用 `file_io.py`；新的跨工具后端能力放入 `python/system/` 并注册到系统服务 |
| 注册与生命周期 | `src/main/registry.js` | 工具、内置页面、系统服务的唯一清单；启动时通过 `validateRegistry` 校验；新增/删除工具同步更新注册表、`scripts/selftest.js` 样例与文档 |
| 打包与发布 | `scripts/pack-backend.js` + `scripts/pack.js` + `package.json` 的 `build` 字段 | 后端统一由 PyInstaller 打成 `backend.exe <入口 id>`（`python/backend.py` 入口表与注册表同步）；主程序用 electron-builder 出 NSIS + zip；软件信息（产品名/版本/发布者/版权/图标）只改 `package.json` 的 `build` 与 `python/__version__.py`；打包态 `data/`、`logs/` 位于安装目录旁（`python/paths.py` + `registry.js` 同口径） |
| 视觉基线 | `tool-base.css`（源自 BPM 极简风） | 静音卡片（无投影、8px 圆角、20/24 内距）、6px 静音主按钮、纵向贴底布局；页面与工具统一继承 |
| 规范文档 | `docs/development.md`、`docs/architecture.md`、`docs/configuration.md`、`docs/faq.md` | 新的公共约定、示例与借物表随代码同步更新；示例以真实保留工具 `bpm-analyzer` 为准 |

## 行为要求

1. **先查基线再动手**：改动前先阅读相关基线文件，不在单个页面里另起一套样式、控件或能力实现。
2. **缺基线先新建**：如果需要的 UI 风格、交互控件、后端能力、校验逻辑等没有现成基线，优先在对应公共层新建（`theme.css` / `tool-base.css` / `src/renderer/ui/` / `python/system/`），更新 `docs/development.md` 与校验逻辑后，再由工具引用。
3. **禁止事项**：工具页不硬编码颜色、不覆写公共组件、不重复页面标题、不绕过 `ToolBridge` 访问系统能力、不在前端做业务计算；不保留占位/示例工具。
4. **同步维护**：代码、注册表、自检样例、README 目录结构、文档示例、借物表一起更新。
5. **验证闭环**：改动后至少运行相关 JS 的 `node --check`、`npm run eol:check`、`npm run selftest`；涉及界面用 `npm run screenshot -- --page=<id>` 回归；涉及 Electron 启动/路由时跑 `npm run smoke`。
