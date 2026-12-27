# 开发指南

[← 返回 README](../README.md)

日常改代码会碰到的几件事：加一个工具、页面能调哪些外壳能力、打包发布，以及版本号与换行符这两条仓库约定。

## 新增一个工具

1. 在 `tools/<新工具>/` 下写 `index.html` + `tool.js`，引入公共样式与桥接：

   ```html
   <link rel="stylesheet" href="../../src/renderer/tool-base.css" />
   <script src="../../src/renderer/tool-bridge.js"></script>
   ```

   页面里用 `await window.ToolBridge.call('方法名', { ... })` 取数据。

2. 在 `python/tools/<新工具>.py` 下实现后端（版本自动取 `__version__.py`，不要硬编码）：

   ```python
   import pathlib, sys
   sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
   from rpc import Server

   server = Server("my-tool")

   @server.method("my.compute")
   def compute(params: dict) -> dict:
       return {"result": sum(params.get("values", []))}

   if __name__ == "__main__":
       raise SystemExit(server.serve_forever())
   ```

3. 在 `src/main/registry.js` 追加一条 `kind: 'tool'` 的记录（id / name / icon / description / html / python），菜单、主页卡片与进程路由自动生效，无需改任何前端代码。打包态由 `backend.exe <入口 id>` 统一拉起后端，因此还要把新工具 id 与模块路径登记到 `python/backend.py` 的 `ENTRY_MODULES`（如 `'my-tool': 'tools.my_tool'`），否则打包后找不到入口。

   `lifecycle` 决定后端进程什么时候退出：`idle`（默认，空闲超时释放）、`persistent`（常驻，如设置服务）、`once`（每次调用结束就退，适合无状态的批处理）。`idle` 的具体时长统一由设置页的「空闲释放」控制，不用在注册表里写死。三种模式的细节见[进程模型](./architecture.md#进程模型)。

   后端要用第三方包时，写进 `python/requirements.txt` 并在注释里说明给哪个工具用；缺包的工具应抛 `RpcError` 给出补齐命令，而不是让整个应用起不来（参考 `python/tools/bpm_analyzer.py` 的 `bpm.capabilities`）。

   `icon` 填 `src/renderer/icons.js` 里的图标名（如 `home`、`sliders`、`music`），**不要用 emoji**。需要新图标时在 `ICONS` 里加一条，描边用 `currentColor`，会自动跟随深色/浅色主题与选中态：

   ```js
   // src/renderer/icons.js
   ICONS['my-icon'] = [['path', { d: 'M4 12h16' }], ['circle', { cx: '12', cy: '12', r: '3' }]];
   ```

   注册表启动时会校验：id 唯一、`kind` / `lifecycle` / `slot` 取值合法、工具同时声明 `html` + `python` 与 `icon`、内置页面有 `slot`、系统服务有 `python`，以及声明的文件真实存在；不合法会在启动日志里给出 WARN。

## 工具页面规范（继承外壳基线）

新工具和改动现有工具时按这套约定来，保证与外壳视觉、交互、代码结构一致：

- **目录与引入顺序**：`tools/<id>/` 只放 `index.html`、`style.css`、`tool.js` 三个文件。样式按 `tool-base.css` → 共享控件样式（如 `ui/ui-select.css`）→ 自己的 `style.css` 引入；脚本按共享控件 → `tool-bridge.js` → `tool.js` 引入。
- **标题归属**：页面名称与描述由外壳顶栏按注册表渲染，工具页内不要再写 `<h1>` / `.lead` 重复一遍（内置页的主页、设置按各自版式处理）。
- **只消费令牌，不覆写基线**：颜色/圆角/间距全部用 `theme.css` 的 CSS 变量，不写死 hex / rgba；卡片、主按钮、输入框等直接继承 `tool-base.css` 的公共基线，`style.css` 只写本页专属布局与控件（如 BPM 页的导入区、播放器、读数区），不要重定义 `.card`、`button.primary` 这类公共类。
- **交互走外壳能力**：后端调用用 `ToolBridge.call()`，导航/设置/文件对话框/剪贴板用 `ToolBridge.shell()`，提示用 `ToolBridge.toast()`；不直接碰 Node、fs、原生对话框。文档缓冲与未保存草稿等业务状态不要写 `localStorage` / `sessionStorage`：需要跨重启保留时由工具后端经 `python/system/file_io.py` 原子写入 `<应用根>/data/drafts/<工具 id>.json`（页面只经 `ToolBridge.call()` 读写）。
- **计算在后端**：页面只做 DOM 渲染，计数、换算、格式化全部在 Python 侧完成并返回成品字段。
- **同步维护**：新增/删除工具时同步更新注册表、`scripts/selftest.js` 的样例方法、README 目录结构与借物表。
- **页面保活**：外壳切换页面只隐藏 / 显示 iframe，不会重新加载页面脚本；需要“切走时暂停”的后台副作用（如播放音频）请用 `window.ToolBridge.onVisibility((visible) => { ... })` 处理，切回时不会自动重放离开前的动作；不要依赖“每次进入页面都重新执行脚本”来刷新数据。

## 复用自绘控件

**次要按钮**（`tool-base.css` 的 `.btn-ghost`，与 `button.primary` 成对使用）：

```html
<button class="btn-ghost" type="button">另存为</button>
```

- 透明底 + 细边框，悬停加背景、`disabled` 降透明度；用于导出、另存为、复制、排序等弱于主操作的动作，主操作仍用 `button.primary`；
- 页面不要在自己的 `style.css` 里重新定义它，只按需微调外边距或尺寸。

原生 `<select>` / 滚动条在 Windows 上无法跟随主题，外壳已经把这两样自绘好了，页面直接复用：

**下拉框**（`src/renderer/ui/ui-select.js`，样式 `ui-select.css`）：

```html
<link rel="stylesheet" href="../../src/renderer/ui/ui-select.css" />
<div class="ui-select" id="my-select"></div>
<script src="../../src/renderer/ui/ui-select.js"></script>
```

```js
const select = window.UiSelect.create(document.getElementById('my-select'), {
  options: [
    { value: 'a', label: '选项 A' },
    { value: 'b', label: '选项 B' },
  ],
  value: 'a',
  onChange: (value) => console.log('用户选了', value), // 仅在值变化时触发
});

select.setValue('b'); // 静默设置，不触发 onChange
```

**数字输入框的微调按钮**（`src/renderer/ui/number-stepper.js`，样式在 `tool-base.css`）：

Chromium 的原生 spinner 没法换皮，`tool-base.css` 已把 `input[type="number"]` 的原生微调一律隐藏；
页面只要引入脚本，所有 `input[type="number"]` 会自动在右侧包一层主题色的 ▲▼：

```html
<script src="../../src/renderer/ui/number-stepper.js"></script>
```

```html
<input type="number" min="20" max="400" step="1" value="90" />
```

- 读输入框自己的 `min` / `max` / `step`，越界自动夹紧，到边界时对应按钮置灰；
- 点一次走一步，按住 450ms 后连发；改完派发 `input` 与 `change`，页面原有监听不用改；
- 动态插入的输入框调用 `window.NumberStepper.enhance(input)` 或 `window.NumberStepper.scan(root)`。

**确认对话框**（`src/renderer/ui/confirm-dialog.js`，样式 `confirm-dialog.css`）：

```html
<link rel="stylesheet" href="../../src/renderer/ui/confirm-dialog.css" />
<script src="../../src/renderer/ui/confirm-dialog.js"></script>
```

```js
const ok = await window.ConfirmDialog.open({
  title: '分析较长音频？',
  message: '将分析 0:00–12:30，共 12:30，超过 10 分钟。是否继续？',
  confirmLabel: '继续分析', // 可省略，默认「确认」
  cancelLabel: '取消',      // 可省略，默认「取消」
});
```

- 基于原生 `<dialog>.showModal()`：自动居中、锁定焦点，Esc 或点击遮罩视为取消；
- 确认按钮复用 `tool-base.css` 的 `button.primary`，弹层与取消按钮只消费 `theme.css` 令牌；
- `open()` 返回 `Promise<boolean>`：确认 `true`，取消 / Esc / 点遮罩 `false`。

**可折叠小节**（`src/renderer/ui/collapse.js`，样式 `collapse.css`）：

```html
<link rel="stylesheet" href="../../src/renderer/ui/collapse.css" />
<section class="ui-collapse" id="my-group">
  <button class="ui-collapse-toggle" type="button" aria-expanded="false" aria-controls="my-group-body">
    <span class="ui-collapse-chevron" aria-hidden="true"></span>
    <span class="ui-collapse-title">分组名</span>
    <span class="ui-collapse-hint">一句话摘要（可省略）</span>
  </button>
  <div class="ui-collapse-body" id="my-group-body" hidden>…内容…</div>
</section>
<script src="../../src/renderer/ui/collapse.js"></script>
```

```js
const collapse = window.UiCollapse.create(document.getElementById('my-group'), {
  open: false,                  // 可省略，默认按 HTML 里的 hidden 状态
  onChange: (open) => { ... },  // 用户点击或 API 切换后才触发
});
collapse.open(); / collapse.close(); / collapse.toggle(); / collapse.setOpen(true);
```

- 结构与初始 `hidden` 写在 HTML 里，脚本只维护 `aria-expanded`、`.is-open` 与 `hidden`；缺 `id` 时自动补一个供 `aria-controls` 关联；
- 折叠动画复用 `tool-base.css` 的 `rise-in`，深浅主题只消费 `theme.css` 令牌；
- `.ui-collapse` 可以嵌套组合出多级折叠，各实例互相独立；设置页的「高级设置」展开后的四个分组就是二级折叠示例（间距与对齐由 `settings.css` 微调）。

**悬停提示**（`src/renderer/ui/tooltip.js`，样式 `tooltip.css`）：

```html
<link rel="stylesheet" href="../../src/renderer/ui/tooltip.css" />
<script src="../../src/renderer/ui/tooltip.js"></script>
```

```html
<button type="button" data-tip="检测引擎&#10;tempogram 看频段包络的重复间隔">?</button>
```

```js
window.Tooltip.attach(el, '第一行\n第二行'); // 脚本挂载或更新提示
window.Tooltip.hide(); // 立即收起（如打开其它浮层前）
```

- 任意 `[data-tip]` 元素在鼠标悬停或键盘聚焦时显示，纯文本写入，`\n` 按多行渲染；
- 默认贴在锚点上方，空间不足翻到下方，左右夹在视口边缘内；滚动 / 缩放 / Esc 立即收起；
- 鼠标移出 / 失焦后延迟 80ms 收起；显示期间自动给锚点补 `aria-describedby`；
- 浮层 `pointer-events: none` 不拦鼠标；动态节点直接写 `el.dataset.tip = '…'` 即可生效。

**滚动条**：`tool-base.css` 已内置，页面不需要额外引入什么。只要滚动容器的祖先里
`html` 带 `data-scrolling="1"`，滑块就会加亮加宽；这个标记由 `tool-bridge.js` 自动维护
（滚动时打上，停止 900ms 后摘掉）。自己写独立页面时若没引 `tool-bridge.js`，可以照抄
`window-titlebar.js` 里的那段监听。

**Toast 提示框**（外壳统一渲染，页面不用引样式或容器）：

```js
window.ToolBridge.toast('success', '已保存', '设置已写入 data/setting.json');
window.ToolBridge.toast({ type: 'error', title: '调用失败', message: e.message, duration: 6000 });
```

- 四种类型：`success` / `warning` / `error` / `info`（只写 `title` 不写 `message` 也行）；
- 出现在窗口右下角堆叠，同屏最多 4 条；缺省 4 秒自动消失，底部细线随剩余时间缩短；
  悬停或把焦点移到关闭按钮上会暂停计时；`duration: 0` 为常驻（不画倒计时）；
- 实现见 `src/renderer/toast.css` / `toast.js`；外壳内部（如 `window-titlebar.js`）直接调
  `window.Toast.success(...)`，页面侧一律走 `ToolBridge.toast()`（经 `app.toast` 白名单）。

## 页面可用的外壳能力

**页面可见性**：外壳切换页面时为保活 iframe 发送可见性变化，页面通过 `window.ToolBridge.onVisibility((visible) => { ... })` 订阅（离开为 `false`，切回为 `true`，首次加载默认可见）。

页面除了 `ToolBridge.call()` 走 Python，还可以用 `ToolBridge.shell()` 调这些只读 / 导航能力（白名单之外一律拒绝）：

| 方法 | 作用 |
| --- | --- |
| `app.tools` / `app.pages` | 取工具与内置页面列表 |
| `app.runtime` | Electron / Python / 应用版本等运行时信息 |
| `app.status` | 当前各后端进程状态 |
| `app.open` | 切到指定页面或工具（`{ id }`） |
| `app.toast` | 在外壳右下角弹一条 Toast（通常直接用 `ToolBridge.toast()`） |
| `app.settings.get` / `.set` / `.reset` | 设置读写（最终仍落到系统服务进程） |
| `app.logs.stats` / `app.logs.clean` | 日志占用统计 / 清理历史日志（落到系统服务 `logs.stats` / `logs.clean`，保留当前会话日志） |
| `app.restartAll` | 重启全部后端进程 |
| `app.setDebug` / `app.openDebug` | 切换调试模式 / 打开调试控制台 |
| `files.open` | 弹原生打开框 + 校验，返回 `{canceled}` 或已校验的文件信息（`ok` / `reason` / `sizeText` / `ext` / `url` …） |
| `files.inspect` | 只校验一个已知路径（拖放拿到路径时用），返回结构同 `files.open`；其中 `url` 是 `file://` 地址，可直接给 `<audio>` / `<img>` 做预览 |
| `files.saveAs` | 弹原生保存框，只返回 `{canceled, path}`，不写文件 |
| `files.write` | 真正写入 UTF-8 文本（原子写，父目录自动创建），返回 `{path, bytesText, overwrote}` |
| `clipboard.write` | 写系统剪贴板（只支持文本），返回 `{copied, length}`；空文本会报错。配合 `ToolBridge.toast()` 给「已复制」反馈 |

需要「打开文件 / 导出文件」的工具不要自己碰文件系统，也不要在页面里判断扩展名：对话框由主进程弹（原生、模态到窗口），校验与写入统一走 `python/system/file_io.py` 注册的 `file.inspect` / `file.write`，页面只调用上面四个 `files.*`。这样每个工具的实现只有「拿到路径 → 交给自己的后端算 → 要写就交给系统服务写」三步。

工具自己的本地草稿文件（如歌词字幕编辑的未保存缓冲区）固定放在 `<应用根>/data/drafts/<工具 id>.json`，由工具后端用 `file_io.write_text` 原子写入，页面经 `ToolBridge.call()` 调工具自己的 `*.draftRead / draftWrite / draftClear`，不使用浏览器存储，也不往用户字幕 / 音频文件旁写侧车文件。

## 应用图标

图标源图是 `assets/iron-origin.jpg`，多尺寸 `assets/iron-origin.ico` 由脚本生成：

```bash
npm run icon:build     # 等价于 electron scripts/make-icon.js
```

- 尺寸固定 16 / 24 / 32 / 48 / 64 / 128 / 256，小尺寸用 BMP 条目保证兼容性，大尺寸用 PNG 条目省体积；
- 缩放由 Electron 的 `nativeImage.resize({ quality: 'best' })` 完成，不依赖 ImageMagick 或 Pillow；
- `scripts/icon-build.js` 只是包装一层：清掉 `ELECTRON_RUN_AS_NODE` 再拉起 Electron，
  否则 `electron xxx.js` 会退化成 Node 运行，拿不到 `nativeImage`；
- 换图后记得同时更新侧边栏用的 `iron-origin.jpg`（或改 `index.html` 里的引用），窗口图标读的是 ico。

## 打包发布

前置依赖（只需装一次，运行应用不需要）：

```bash
npm install                                    # 含 electron-builder（devDependencies）
.venv\Scripts\python.exe -m pip install -r python\requirements-build.txt   # PyInstaller
```

| 命令 | 作用 |
| --- | --- |
| `npm run pack` | 同步版本 → 构建 `backend.exe` → electron-builder 生成 NSIS 安装包 + 免安装 zip（`dist/`） |
| `npm run pack:dir` | 只生成解包目录 `dist/win-unpacked/`，用于快速自测 |
| `npm run pack:backend` | 只构建 `build/backend/dist/backend.exe` |
| `npm run pack -- --skip-backend` | 复用已有 `backend.exe`，只重打 Electron 侧 |

流程（`scripts/pack.js`）：

1. `version:sync`：把 `python/__version__.py` 同步进 `package.json`；
2. `pack:backend`（`scripts/pack-backend.js`）：以 `python/backend.py` 为入口用 PyInstaller 打 onefile `backend.exe`，输出 `build/backend/dist/backend.exe`；同时按 `__version__.py` 生成 Windows 版本资源（产品名 / 公司 / 版权 / 版本），并收集 `_soundfile_data`（libsndfile）、`realtime_bpm_analyzer`、`numpy` 等依赖；
3. electron-builder：按 `package.json` 的 `build` 字段出 NSIS 安装包与 zip，用 `extraFiles` 把 `backend.exe` 放到安装目录根（与主程序同级）。Electron 发行版直接取本地 `node_modules/electron/dist`（`build.electronDist`），不联网下载 Electron，规避代理 / 证书问题；产物先写到 `.tmp/pack-stage-*` 暂存目录，成功后再合并进 `dist/`，重复打包不会被旧 `win-unpacked` 占用或回收站限制卡住。NSIS 等 electron-builder 工具首次使用会下载到 `%LOCALAPPDATA%\electron-builder\Cache`（随后离线复用）。

运行期与开发态的差异：

- **后端启动**：`src/main/registry.js` 的 `isPackaged` 判定打包态；开发态用 `.venv` 的 Python 跑 `python/tools/*.py`，打包态改为 `backend.exe <入口 id>`（入口表见 `python/backend.py` 的 `ENTRY_MODULES`）。仍是「一个入口一个子进程」，JSON-RPC 协议与 `idle / persistent / once` 生命周期不变。
- **数据与日志**：开发态 `APP_ROOT` 为项目根；打包态 `APP_ROOT = path.dirname(process.execPath)`（安装目录），`data/`、`logs/` 固定在主程序旁。主进程通过 `registry.js` 取路径，并向子进程下发 `ZEPHYR_APP_ROOT`；Python 侧统一用 `python/paths.py` 的 `app_root()`（冻结运行按 `sys.executable` 所在目录）。安装包默认按用户安装到可写目录（`perMachine: false`）。
- **进程树清理**：onefile `backend.exe` 由引导进程再拉起真实 Python 子进程；`python-bridge.js` 握手后使用 `initialize` 返回的真实 pid，超时/退出用 `taskkill /pid <pid> /T /F` 结束整棵进程树，避免残留孤儿，优雅关闭会多给 onefile 一点临时目录清理时间。
- **版本号与运行时来源**：打包态主进程优先读 Electron `app.getVersion()`（来自同步后的 `package.json`），不依赖安装目录里存在 `python/__version__.py`；`probeVersion` 在打包态改调 `backend.exe --version`，设置页/调试控制台会显示「后端版本 / 后端来源 / 后端路径」。

软件信息统一维护在 `package.json` 的 `build` 字段：

| 字段 | 值 |
| --- | --- |
| `appId` | `com.zephyrlea.toolkit` |
| `productName` | `ZephyrLea Toolkit` |
| `executableName` | `ZephyrLeaToolkit`（主程序 `ZephyrLeaToolkit.exe`） |
| 发布者 / 版权 | `paliku520(ZephyrLea)` / `Copyright © 2026 paliku520(ZephyrLea)` |
| 图标 | `assets/iron-origin.ico`（安装包、主程序与 `backend.exe` 共用） |
| 版本 | `python/__version__.py`（打包脚本自动同步） |

> `author.name` 会成为主程序 exe 的 CompanyName；electron-builder 按 npm author 语法解析，括号内会被当作主页 URL，因此 CompanyName 实际显示为 `paliku520`，完整署名保留在版权与 ProductName 等字段；`backend.exe` 的版本资源由脚本直接生成，CompanyName 为完整的 `paliku520(ZephyrLea)`。
> 安装包未做代码签名，首次运行可能出现 Windows SmartScreen 提示；需要签名时在 `build.win` 里补证书配置。

## 版本号

唯一来源是 **`python/__version__.py`**：

```python
__version__ = "0.1.0"   # 语义化版本 MAJOR.MINOR.PATCH，可带 -rc.1 / +build 后缀
```

改这一行即可，以下位置全部跟着变：窗口标题与启动日志、侧边栏品牌区、主页副标题、设置里的「应用版本」、调试控制台标题栏、Python 后端 `initialize` 握手版本、`runtime.info` 的 `app.version`。

主进程用 `src/main/version.js` 直接读取该文件并做语义化校验，**不会为此启动 Python**；格式不合法时回退 `0.0.0` 并记一条 WARN，不影响启动。

`package.json` 的 `version` 只被打包工具读取，日常无需关心；打包前执行一次 `npm run version:sync` 即可（`npm run pack` 会自动执行）。打包态主进程优先读取 Electron 的 `app.getVersion()`（来自同步后的 `package.json`），开发态仍直接读 `python/__version__.py`。

## 换行符

Windows 本地开发，采用 **工作区 CRLF / 仓库 LF** 的组合：

| 位置 | 换行 | 谁负责 |
| --- | --- | --- |
| 工作区文件（编辑器里看到的） | CRLF | `.editorconfig`（`end_of_line = crlf`）约束编辑器；`npm run eol:fix` 兜底 |
| git 仓库内存储 | LF | `.gitattributes` 的 `* text=auto` + `core.autocrlf=true` 自动转换 |

本地所有文件都是 Windows 原生的 CRLF，而 `git add` 时 git 静默转成 LF 存储——不会出现 `CRLF will be replaced by LF` 告警，以后进 CI / Docker / WSL 也不会因为 CRLF 报错。

换新机器 clone 后确认一次：

```bash
git config core.autocrlf true   # 仓库已带 .gitattributes，这步保证转换方向正确
npm run eol:check               # 检查工作区是否为 CRLF
npm run eol:fix                 # 有偏离时一条命令修好
```

> Node 的 `fs.writeFileSync` 原样写入，Python 的 `write_text` 在 Windows 默认给 CRLF，两者行为不一致。批量生成文件后跑一次 `npm run eol:check`，偏离再用 `eol:fix`。

## 相关文档

- 协议与进程模型：[架构与协议](./architecture.md#协议约定)
- 页面日志怎么写：[配置、界面与日志](./configuration.md#日志)
