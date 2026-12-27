# 配置、界面与日志

[← 返回 README](../README.md)

侧边栏顶部是**主页**（默认启动页），底部是**设置**，两者都是 iframe 页面，和工具页走同一套桥接；区别是它们不从属于某个工具，能力来自外壳白名单。

## 主页

- 工具卡片全部由注册表生成，点卡片即切到该工具；
- 卡片底部的后端状态（未启动 / 运行中 / 启动失败）**仅在调试模式开启时显示**，随进程状态实时刷新；
- 页面本身不展示版本号、路径、pid 等调试信息，这些统一放到调试控制台。

## 设置

「外观」常驻，其余分组收在 **高级设置** 折叠卡片里（默认收起，点标题展开）；展开后内部各分组（运行时 / 启动行为 / 日志 / 调试）各自是可折叠小节，默认全部收起、可同时展开多项，折叠状态不做记忆。

| 分组 | 内容 |
| --- | --- |
| 外观 | 主题（深色 / 浅色 / 跟随系统）；页面缩放固定 100%，不提供调节项 |
| 运行时（高级） | 运行时版本 / 来源 / 路径（开发态为 Python 解释器，打包态为 `backend.exe`）、数据目录、配置文件、运行中后端数；「重新探测」与「重启全部后端」 |
| 运行时（高级） | **空闲释放**：工具后端闲置多久后关闭，可选立即退出 / 1 / 5 / 15 / 30 分钟，改完立即生效 |
| 启动行为（高级） | 记住窗口尺寸、单实例运行（改完需重启生效）、启动时恢复上次页面 |
| 日志（高级） | 显示日志文件数量与总占用、可清理的历史日志统计；「清理日志文件」二次点击确认后删除历史日志，保留当前会话正在写入的那份 |
| 调试（高级） | 调试模式：开启后可用调试控制台，并显示工具运行状态；**仅本次运行有效，不写配置文件** |

**界面缩放固定为 100%**：主窗口与调试控制台都由 `src/main/zoom-lock.js` 强制 `setZoomFactor(1)`，
并拦截 `Ctrl/Cmd + 加号 / 减号 / 0`、`Ctrl + 滚轮` / 触控板捏合以及窗口菜单里的缩放项，避免临时缩放把
自绘标题栏与工具页布局挤乱。旧配置里的 `appearance.scale` 字段读取时会按白名单自动裁掉。

## 调试控制台

主窗口只用来干活，调试信息全部集中在独立的调试控制台窗口（`src/renderer/debug.html`）。

- **打开方式**：设置 → 高级设置 → 调试 → 开启「调试模式」，再点「打开调试控制台」；开启期间随时 `Ctrl+Shift+D` 开关。
- **不持久化**：重开应用自动恢复关闭，需要重新开启；`--dev` 启动时默认视为开启（仍可手动关闭）。
- **实时日志**：主进程（`main` / `ipc` / `bridge:*`）与 Python（`py:*`）合流成一条时间线，支持级别过滤（ALL / DEBUG / INFO / WARN / ERROR）、关键字搜索、暂停（缓冲新日志）与清屏。
- **进程管理**：每个后端一条，显示状态、pid 与生命周期标签（`常驻` / `空闲 5 分钟释放` / `用后即退`），可单独重启；顶部还有「重启全部后端」。工具闲置被释放后该条目会消失，下次调用重新出现。
- **路径**：日志文件、日志目录、配置文件、数据目录，支持打开 / 在文件夹中定位 / 复制。
- **页面操作**：直接跳到某个内置页面或工具（主窗口随之切换），以及「重载当前页」。
- **窗口层级**：控制台是独立的顶层窗口（**不设 `parent`**）。Windows 上 `parent` 会把窗口变成「拥有者窗口」，恒定浮在主窗口之上、置顶开关就失效了，所以这里刻意不挂父子关系；代价是任务栏会多一个控制台图标，主窗口最小化也不会带走它。点标题栏图钉可让它浮在所有窗口之上（`normal` 级别），关闭主窗口时会一并关掉控制台。

控制台只是实时看，日志照常写入 `logs/app-*.log`；关掉窗口不影响主窗口运行。

## 窗口与控件

界面外壳不用系统默认的窗口框架与控件，全部自绘——Windows 原生控件在深色主题下是浅色、
弹层也无法配色，混在界面里很突兀。

| 部件 | 做法 | 位置 |
| --- | --- | --- |
| 标题栏 | 窗口 `frame: false`，单行 40px：左边页面标题 + 描述（`标题 · 描述`），右边自绘三枚系统按钮 + 打开调试控制台 | `src/main/window-chrome.js` + `src/renderer/window-titlebar.js` |
| 置顶图钉 | 只出现在调试控制台，切换窗口置顶（`normal` 级别），置顶时整枚按钮高亮 | `src/main/window-chrome.js` + `debug.html` |
| 滚动条 | 轨道透明，滑块常驻半透明；滚动时加亮加宽，停下 0.9s 后淡回 | `app.css` / `tool-base.css` / `debug.css` |
| 下拉框 | 按钮 + 绝对定位弹层，支持方向键、Enter、Esc、点击外部关闭，空间不足时向上翻转 | `src/renderer/ui/ui-select.js` / `.css` |
| 确认对话框 | 原生 `<dialog>.showModal()` 居中弹层，Esc / 点遮罩取消，确认复用主按钮基线 | `src/renderer/ui/confirm-dialog.js` / `.css` |
| 悬停提示 | 任意 `[data-tip]` 元素 hover / focus 显示，上方优先、不足翻下、左右夹在视口内，支持多行文本 | `src/renderer/ui/tooltip.js` / `.css` |

几点行为说明：

- **拖动与双击**由系统接管（拖动区命中 `HTCAPTION`），所以双击最大化、边缘贴边吸附、
  `Win` + 方向键都能用，不需要自己写鼠标跟随；关闭按钮仍是正常的关窗流程。
- **打开调试控制台**按钮在窗口按钮左边：调试模式默认关闭，点它会先自动开启本次会话的调试
  模式再打开控制台，等同于 `Ctrl+Shift+D`，不用先去设置页。
- **置顶**是会话级状态、默认关闭、不写 `setting.json`：关掉控制台再打开会保持同一进程内的
  选择，重启应用后回到不置顶。级别为 `normal`——浮在普通窗口之上，但不至于压住全屏应用；
  需要更强的置顶改 `window-chrome.js` 里的 `setAlwaysOnTop(next, 'screen-saver')` 即可。
  注意控制台本身不带 `parent`（否则会被 Windows 当拥有者窗口强制置顶），所以图钉关掉时它
  可以正常被主窗口盖住。
- **应用图标**：窗口/任务栏用 `assets/iron-origin.ico`（16/24/32/48/64 走 BMP 条目，
  128/256 走 PNG 条目，共 7 档），侧边栏品牌区仍用源图 `assets/iron-origin.jpg`。
  换了源图后执行 `npm run icon:build` 重新生成 ico 即可。
- 拖动区只标在品牌区和顶栏上，按钮与导航所在的区域是 `no-drag`，否则点击会被当成拖拽。
- 滚动条「变宽」用透明边框 + `content-box` 实现，滚动条自身宽度不变，不会引起内容重排。
- 调试控制台窗口用同一套按钮与滚动条（`window-titlebar.js` 两个窗口共用）。

## 配置（setting.json）

位置 `<应用根>/data/setting.json`（`data/` 已 gitignore，首次写入时自动创建）。应用根在开发态是项目根目录；打包后是安装目录（主程序 exe 所在目录，与 `backend.exe` 同级），日志同理写到安装目录旁的 `logs/`。

```json
{
  "version": 1,
  "appearance": { "theme": "dark" },
  "startup": {
    "rememberWindow": true,
    "singleInstance": true,
    "restoreLastPage": false,
    "lastPage": "home",
    "window": { "width": 1180, "height": 780, "x": null, "y": null }
  }
}
```

> **调试模式不在这个文件里**。它只存在内存中，每次启动都从「关闭」开始——避免随手打开的调试状态被带到下一次运行。

持久化由**系统服务进程**（`python/system/settings_service.py`，注册表里 `kind='service'`，不出现在侧边栏）负责：

- **写入时机**：只有**修改设置**时才写盘。切页面、拖窗口只记在内存，退出时若有变化才合并补写一次（无变化则完全不写）。
- **原子写**：`setting.json.tmp` → `fsync` → `os.replace`，写一半断电不会留下损坏文件。
- **深合并 + 裁剪**：读取时与默认值合并，旧配置缺字段自动补全；同时按默认值结构裁掉未知键。
- **字段白名单**：未知键丢弃、非法值（如 `theme: "blue"`）直接报错，不会把配置写成任意结构。
- **损坏回退**：JSON 非法时记 WARNING、回退默认值，设置页提示读取异常，不会卡在启动阶段。

## 日志

**一次启动 = 一个文件**：`logs/app-YYYYMMDD-HHMMSS.log`。文件名由主进程启动瞬间决定，通过 `ZEPHYR_LOG_FILE` 下发给每个 Python 进程，因此主进程与所有工具写同一份文件（同一秒内重复启动会自动加 `-1` 序号）。

每行格式统一为 `[时:分:秒][来源][等级] 消息`（日期由文件名承担）：

```
[11:14:00][main][INFO] 启动 ZephyrLea Toolkit v0.1.0 · Electron 31.7.7 · Node 20.18.0 · win32/x64
[11:14:01][bridge:bpm-analyzer][INFO] 启动 Python 进程: ...\.venv\Scripts\python.exe ...\bpm_analyzer.py
[11:14:01][py:bpm-analyzer][INFO] bpm-analyzer v0.1.0 就绪 pid=20396 python=3.14.7
[11:14:02][bridge:bpm-analyzer][WARN] 进程退出 code=null signal=SIGTERM
```

| 来源 | 含义 |
| --- | --- |
| `main` | Electron 主进程（启动、退出、自检、截图） |
| `bridge:<id>` | 主进程侧的工具进程管理：拉起、握手、退出、超时 |
| `py:<id>` | Python 工具进程 |
| `py:rpc` | RPC 基座的兜底日志 |
| `ipc` | IPC 通道异常 |

约定：

- 默认**同时写文件与控制台**。控制台走 stderr，绝不污染 stdout 的协议流；在真终端里级别带颜色，被 Electron 接管时自动关闭颜色以免日志里出现转义码。
- 多行内容（如 traceback）续行自动缩进对齐；日志目录自动创建。
- 清理历史日志：**设置 → 高级设置 → 日志 → 清理日志文件**（二次点击确认）。由系统服务
  `logs.stats` / `logs.clean` 实现：只删日志目录顶层的 `*.log`，当前会话日志（`ZEPHYR_LOG_FILE`）
  永远保留，删不掉的文件跳过并在结果里报数量。
- `ZEPHYR_LOG_LEVEL=DEBUG|INFO|WARNING|ERROR` 调级别，`NO_COLOR=1` 关颜色，`ZEPHYR_LOG_DIR` 换目录。

工具里直接用 `Server` 自带的 logger（`__init__` 已初始化）；非 `Server` 场景用 `setup_logger`：

```python
@server.method("my.run")
def run(params: dict) -> dict:
    server.log.info("开始处理，输入长度=%d", len(str(params)))
    return {"ok": True}

# 独立脚本：
from logger import setup_logger
log = setup_logger("py:my-script")   # 没有 ZEPHYR_LOG_FILE 时自建时间戳文件
log.exception("处理失败")            # 自动附带 traceback
```

## 相关文档

- 调用链与进程模型：[架构与协议](./architecture.md)
- 新增工具时的页面与后端写法：[开发指南](./development.md)
- 配置改不动、日志看不懂：[常见问题](./faq.md)
