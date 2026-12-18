# Agent Auto Continue

[English](#english) | [中文](#中文)

---

<a id="english"></a>

## English

Automatically waits out usage and rate limits in **Claude Code** (`anthropic.claude-code`), **Codex** (`openai.chatgpt`), and **ACP Client** (`formulahendry.acp-client`) panels inside VS Code, then sends `continue` once the limit resets so long-running tasks keep moving.

### Key Features

- **Multi-panel support**: Works with Claude Code, OpenAI Codex, and ACP Client panels through a modular adapter architecture.
- **Smart reset-time parsing**: Understands clock times with IANA timezones (`1:20am (Asia/Shanghai)`), 12/24-hour times, dated resets (`Sep 29th, 2026 2:19 AM`), numeric ISO timestamps with offsets (`2026-11-28 23:59:59 +0800 CST`), relative durations (`in 3 hours 20 minutes`), Chinese date/duration notices, and localized Codex templates extracted directly from your installed Codex bundle.
- **Third-party LLM & 429 support**: Built-in patterns for 429 rate limits and quota notices (e.g. Doubao, DeepSeek, Kimi) plus customizable `autoContinue.customNoticePatterns`.
- **Continue after each reply (optional)**: Per-panel toggle (off by default) to automatically send `continue` after an agent finishes a turn and stays idle, protected by a configurable turn cap.
  - In Codex, this mode requires a successful completion notification matching the current thread and turn. During pauses, Codex may accept messages into its queue. To prevent premature submissions, the plugin waits for confirmation before typing, then checks the turn again and clicks only a recognized Send button. It skips the automatic reply if it cannot confirm the turn or button. Open the panel menu to check the current turn status.
- **Quiet background pre-injection**: Watches target extension directories and pre-injects newly downloaded updates in the background before your next window reload—no repetitive "Reload Window" popups.
- **Safe coexistence**: Uses two-sided marker blocks (`>>>` / `<<<`), modifies only its own block, creates a `*.agent-auto-continue-backup` file before the first edit, and cleanly coexists with other panel injectors.

### How It Works & Transparency Notice

Because VS Code does not expose a public API for one extension to read or submit messages inside another extension's webview panel, **Agent Auto Continue** injects a lightweight, self-contained script into the installed target extension files on disk:

| Target | Extension ID | Patched File | Method |
|---|---|---|---|
| **Claude Code** | `anthropic.claude-code` | `webview/index.js` | Appends a two-sided marker block at the end of the bundle |
| **Codex** | `openai.chatgpt` | `webview/index.html` + `webview/assets/agent-auto-continue.*.js` | Writes a hashed asset script and adds `<script defer src>` before `</head>` |
| **ACP Client** | `formulahendry.acp-client` | `dist/extension.js` | Inserts a marker block inside the webview HTML template's `<script>` tag |

- **Backup & Uninstall**: Before modifying a file for the first time, the extension writes a `*.agent-auto-continue-backup` copy alongside it. Run **`Agent Auto Continue: Remove Hooks`** from the Command Palette at any time to strip only our injected block/assets and restore the original files completely.
- **Zero telemetry**: Everything runs locally inside VS Code and the panel DOM; no data leaves your machine.

### Safety Guardrails

- **Only acts on new notices**: Existing limit messages already on screen when a panel loads or switches conversations are baselined and ignored unless you explicitly click **"Wait for the limit shown above"** in the panel menu.
- **Never overwrites drafts**: Defers sending while there is unsent text in the input box or while the agent is busy generating.
- **Cancels on manual activity**: If you continue the conversation manually while a countdown is running, the scheduled send is automatically canceled.
- **Survives reloads & sleep**: Countdown deadlines are stored as absolute timestamps in the panel's `localStorage`.
- **Hard caps**: Bounded by `autoContinue.maxAttemptsPerLimit` (default `6`), `autoContinue.maxResumesPerDay` (default `20`), and `autoContinue.maxTurnContinues` (default `5`).
- **Crash isolation**: The injected bundle is syntax-checked before writing and wrapped in a top-level `try/catch` so it cannot crash the host panel.

### Usage

1. Install **Agent Auto Continue** from the VS Code Marketplace (if using Remote WSL/SSH, install it on the same Remote side as Claude Code / Codex / ACP Client).
2. Reload VS Code once (`Developer: Reload Window`) after initial hook injection.
3. Look for the compact pill at the bottom-right corner of supported panels (draggable; position is remembered per panel):
   - `Auto-continue: on` — Monitoring and ready.
   - `Continue at 02:21 (in 1h 02m)` — Waiting for the usage limit reset.
   - Click the pill to toggle on/off, arm an existing notice, continue immediately, toggle **Continue after each reply**, run a 10s test countdown, or copy diagnostics.
   - After an update, check the version beside **Copy diagnostics**. If it is missing or out of date, reopen the panel or run `Developer: Reload Window` after the hooks have updated.
4. Click `Auto-Continue` in the VS Code status bar (or run `Agent Auto Continue: Show Status`) to inspect hook status, manually refresh/remove hooks, or open settings.

### Configuration

| Setting | Default | Description |
|---|---|---|
| `autoContinue.enabledTargets` | `["claude-code", "codex", "acp-client"]` | Agent panels to hook; removing a target removes its hook on the next check. |
| `autoContinue.autoInstall` | `true` | Automatically install/refresh hooks on startup, window focus, and target extension updates (including background pre-injection). |
| `autoContinue.promptReload` | `false` | Show a "Reload Window" notification popup when automatic sync updates an active hook. When `false`, pending reloads are indicated quietly in the status bar. |
| `autoContinue.defaultEnabled` | `true` | Whether a panel starts armed (can be overridden per panel from the pill). |
| `autoContinue.message` | `"continue"` | Message sent automatically when the limit resets. |
| `autoContinue.continueAfterTurn` | `false` | Default state for the per-panel "continue after each reply" toggle. |
| `autoContinue.maxTurnContinues` | `5` | Consecutive turn-continue safety cap (`0` = unlimited, still bounded by daily cap). |
| `autoContinue.resumeDelaySeconds` | `90` | Extra seconds to wait after the parsed reset time (plus 0–20s random jitter). |
| `autoContinue.fallbackWaitMinutes` | `30` | Polling wait interval when a notice has no parseable reset time. |
| `autoContinue.maxAttemptsPerLimit` | `6` | Maximum consecutive retries if a limit notice immediately reappears. |
| `autoContinue.maxResumesPerDay` | `20` | Maximum automatic sends per panel per day (`0` = unlimited). |
| `autoContinue.customNoticePatterns` | `[]` | Custom regular expressions for matching third-party LLM rate-limit or quota errors. |
| `autoContinue.debug` | `false` | Print diagnostic logs to the Webview Developer Tools console. |

> Changes to extension settings are baked into the injected script; reload the window or reopen the panel to apply them.

### Diagnostics

Open **`Developer: Open Webview Developer Tools`** on a supported panel and run in the console:

```js
__agentAutoContinue.probe()       // Check input, send button, and busy state detection
__agentAutoContinue.scan()        // Show detected limit notices and parsed reset times
__agentAutoContinue.simulate(10)  // Simulate a reset in 10 seconds to test auto-sending
__agentAutoContinue.diagnostics() // Export full diagnostic state
```

### Disclaimer

Automated resuming interacts with third-party AI coding extensions whose DOM structure may change across releases. Automated usage may also be subject to your AI provider's terms of service—use responsibly and at your own discretion.

---

<a id="中文"></a>

## 中文

在 VS Code 的 **Claude Code**（`anthropic.claude-code`）、**Codex**（`openai.chatgpt`）和 **ACP Client**（`formulahendry.acp-client`）面板中，遇到用量限额或 429 限流时自动等待重置时间并发送 `continue`，让长时间运行的任务无需人工值守即可自动续跑。

### 核心特性

- **多面板支持**：采用统一状态机 + 适配器架构，同时支持 Claude Code、Codex 与 ACP Client。
- **精准解析重置时间**：支持带 IANA 时区的时刻（如 `1:20am (Asia/Shanghai)`）、12/24 小时制、完整日期（`Sep 29th, 2026 2:19 AM`）、带时区偏移的 ISO 时间（`2026-11-28 23:59:59 +0800 CST`）、相对时长（`in 3 hours 20 minutes` / `在 10 分钟后`）、中文日期格式，以及直接从本地已安装 Codex 扩展包中提取的多语言提示模板。
- **兼容第三方大模型与 429 报错**：内置常见 429 / 配额耗尽中英文提示匹配（支持豆包、DeepSeek、Kimi 等），并可通过 `autoContinue.customNoticePatterns` 添加自定义正则。
- **回复结束后自动继续（可选）**：每个面板可独立开关（默认关闭），在智能体完成一轮回复并空闲数秒后自动发送 `continue`，受连续次数上限保护。
  - Codex 在思考期间仍可能接受排队消息。插件只有在收到当前会话、当前轮次的成功完成通知后才会填写消息，提交前再次核对轮次，且只点击明确识别的“发送”按钮。无法确认轮次或识别发送按钮时跳过本次续发。打开面板菜单可查看轮次状态。
- **后台静默预注入**：实时监听扩展目录，当目标扩展在后台自动更新解压新版本时提前完成静默预注入，下次重开或重载窗口直接生效，告别反复弹窗打扰。
- **安全共存与一键还原**：注入代码由双向标记（`>>>` / `<<<`）包裹，仅维护自身区块，可与其他面板增强扩展和平共存；首次修改前自动生成 `*.agent-auto-continue-backup` 备份，随时可通过命令 **`Agent Auto Continue: Remove Hooks`** 一键完整还原。

### 工作原理与透明说明

VS Code 官方并未提供让第三方扩展直接向其他扩展 Webview 面板输入和发送消息的 API，因此本扩展采用本地 Webview 注入方案：

| 目标面板 | 扩展 ID | 注入位置 | 注入方式 |
|---|---|---|---|
| **Claude Code** | `anthropic.claude-code` | `webview/index.js` | 在文件末尾追加带双向标记的代码块 |
| **Codex** | `openai.chatgpt` | `webview/index.html` + `webview/assets/agent-auto-continue.*.js` | 在 `assets/` 写入哈希脚本并在 `</head>` 前插入 `<script defer src>` |
| **ACP Client** | `formulahendry.acp-client` | `dist/extension.js` | 在动态 HTML 模板的 `<script>` 标签内插入带标记代码块 |

- **完全本地运行**：不包含任何遥测或网络上报，所有逻辑均在本地运行。
- **崩溃隔离**：脚本写盘前会经过语法校验，并在顶层包裹 `try/catch`，不会影响原扩展正常运行。

### 安全护栏

- **只响应新出现的限额提示**：打开面板或切换历史会话时屏幕上原有的旧提示仅作为基线，不会误触发；如需等待屏幕上已有提示，可在面板菜单中手动点击 **“立即开始等待屏幕上的限额”**。
- **不覆盖草稿**：输入框存在未发送文字或智能体正在生成回复时自动推迟发送。
- **人工介入自动取消**：倒计时期间如果用户手动继续对话，自动取消本次待发任务。
- **跨重载/休眠持久**：倒计时目标以绝对时间戳保存在面板 `localStorage` 中。
- **多重上限保护**：受 `maxAttemptsPerLimit`（默认 6）、`maxResumesPerDay`（默认 20）和 `maxTurnContinues`（默认 5）限制。

### 安装与使用

1. 在 VS Code 扩展市场安装 **Agent Auto Continue**（如果使用 Remote WSL / SSH，请确保本扩展与 Claude Code / Codex / ACP Client 安装在同一侧，即 Remote 侧）。
2. 首次自动注入后，执行一次 **`Developer: Reload Window`**（或重新打开对应面板）即可加载。
3. 面板右下角会出现可拖动的悬浮药丸：
   - `自动继续：开（监控中）` — 已就绪，无需额外操作。
   - `02:21 自动继续（还有 1h 02m）` — 正在等待限额重置。
   - 点击药丸可开关监控、手动触发等待、立即继续、开启/关闭“每条回复结束后也自动继续”、运行 10 秒模拟倒计时或复制诊断信息。
   - 更新后可以在“复制诊断信息”旁查看当前面板实际加载的版本。如果没有版本号或仍显示旧版，等挂钩更新后重新打开面板，或执行 `Developer: Reload Window`。
4. 点击 VS Code 右下角状态栏的 `Auto-Continue` 可查看各目标挂钩状态、手动刷新/移除 Hook 或打开设置。

### 配置项一览

| 设置项 | 默认值 | 说明 |
|---|---|---|
| `autoContinue.enabledTargets` | `["claude-code", "codex", "acp-client"]` | 启用挂钩的目标扩展列表；移出列表会在下次检查时自动移除对应 Hook。 |
| `autoContinue.autoInstall` | `true` | 启动、窗口聚焦及目标扩展后台更新时自动注入/预注入 Hook。 |
| `autoContinue.promptReload` | `false` | 自动同步更新当前激活扩展的 Hook 时是否弹出“重载窗口”气泡（默认关闭，仅在状态栏安静提示）。 |
| `autoContinue.defaultEnabled` | `true` | 新面板是否默认开启监控（可在面板药丸中单独覆盖）。 |
| `autoContinue.message` | `"continue"` | 限额重置后自动发送的文本。 |
| `autoContinue.continueAfterTurn` | `false` | “每条回复结束后自动继续”的默认开关状态。 |
| `autoContinue.maxTurnContinues` | `5` | 连续回复后续跑次数上限，达到后自动关闭（`0` 为不限，仍受每日上限约束）。 |
| `autoContinue.resumeDelaySeconds` | `90` | 重置时间之后额外等待的秒数（另附 0–20 秒随机抖动）。 |
| `autoContinue.fallbackWaitMinutes` | `30` | 无法解析出具体重置时间时的轮询等待分钟数。 |
| `autoContinue.maxAttemptsPerLimit` | `6` | 同一次限额连续重试的最大次数。 |
| `autoContinue.maxResumesPerDay` | `20` | 每个面板每天自动发送的总次数上限（`0` 为不限）。 |
| `autoContinue.customNoticePatterns` | `[]` | 自定义限额/报错匹配正则列表（用于适配各类第三方大模型）。 |
| `autoContinue.debug` | `false` | 在 Webview 开发者工具控制台输出调试日志。 |

> 修改上述设置后会自动写入注入脚本，重载窗口或重开对应面板即可生效。

### 免责声明与许可

本扩展依赖第三方 AI 编程扩展的面板 DOM 结构，上游大改版可能导致选择器需要适配；自动续跑行为请遵守对应 AI 服务商的使用条款，风险由使用者自行评估承担。本项目基于 [MIT License](LICENSE) 开源。
