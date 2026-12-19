# 常见问题

[← 返回 README](../README.md)

按「启动不了 → 行为不符预期 → 配置相关」的顺序排列。

## 启动与运行

**启动即崩，日志里有 `GPU process isn't usable. Goodbye.`**
远程桌面、虚拟机或受限环境里 Chromium 的 GPU 进程可能起不来，用 `npm run start:safe`（等价于 `--disable-gpu`）。应用是纯 2D 界面，软件渲染没有明显性能损失。

**报 `Cannot read properties of undefined (reading 'whenReady')`**
说明 `ELECTRON_RUN_AS_NODE=1` 被继承进了环境（常见于从 Electron 版 IDE 的终端里启动），Electron 退化成了纯 Node。启动前清掉即可，例如 `env -u ELECTRON_RUN_AS_NODE npm start`。

**Windows 上为什么会有两个 python / backend.exe 进程？**
开发态 `.venv/Scripts/python.exe` 只是转发层，会再拉起一个子进程执行脚本；打包态的 PyInstaller onefile `backend.exe` 同样由引导进程解包后再拉起真实 Python 子进程。桥接层握手完成后统一改用 `initialize` 返回的真实 pid，因此日志与调试控制台里看到的是真解释器。退出/释放时主进程会结束整棵进程树，不会残留孤儿进程。

**打包版提示找不到后端 / 后端启动失败？**
确认安装目录里 `backend.exe` 与主程序 `ZephyrLeaToolkit.exe` 同级（zip 请完整解压，不要只拷走主程序）；也可临时用 `ZEPHYR_BACKEND` 环境变量指定 `backend.exe` 路径。调试控制台里「后端来源 / 后端路径」能确认实际使用的是哪个程序。

**打包版的数据和日志写到哪里？**
写在安装目录旁（与主程序同级的 `data/` 与 `logs/`），不是用户 AppData。安装包默认按用户安装到可写目录（`%LOCALAPPDATA%\Programs` 下，可自行改路径）；如果手动把程序放到只读目录，设置与日志会写入失败。开发态仍写在项目根目录。

**为什么某个工具用完之后 Python 进程就没了？**
这是空闲自动释放：默认 5 分钟没有调用就关闭该后端，省内存；下次点按钮时会自动重新拉起，只是首次多等约 200–400ms。在 设置 → 高级设置 → 运行时 → 空闲释放 里可以改成「立即退出」或 1/5/15/30 分钟，改完立即生效；系统服务属于 `persistent`，不受影响。

**改了 Python 代码要重启应用吗？**
不用。在调试控制台里点对应后端的「重启」，或「重启全部后端」，其他工具不受影响。

## 界面与显示

**主窗口为什么看不到日志、pid、版本号？**
这些属于调试信息，统一收进了调试控制台（`Ctrl+Shift+D`），主窗口只保留导航与页面内容。设置里的「运行时」仍然展示环境信息，那是用户主动打开查看的。

**调试模式下次启动怎么自己关了？**
这是设计如此：调试模式只存在本次运行内，不写 `setting.json`，避免随手打开的调试状态被带到下一次运行。需要用的时候在设置里重新开启，或直接用 `--dev` 启动。

## 配置

**设置改了没生效 / 文件没立刻变？**
「恢复默认」会重写 `data/setting.json`；手工编辑导致 JSON 非法时，系统服务记一条 WARNING 并回退默认值，设置页顶部提示读取异常，不会卡在启动阶段。另外只有**修改设置**才写盘——「窗口尺寸」「上次页面」属于会话状态，退出时若有变化才补写一次，避免每次导航都写盘。

**`setting.json` 会被 git 提交吗？**
不会，`data/` 已加入 `.gitignore`。默认值写在 `settings_service.py` 的 `DEFAULTS` 里，跟着代码走。

## 相关文档

- 设置项与配置文件字段：[配置、界面与日志](./configuration.md)
- 加工具、改版本号、换行符约定：[开发指南](./development.md)
