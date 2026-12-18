# Changelog

All notable changes to **Agent Auto Continue** are documented in this file.

## [0.3.4] - 2026-12-18

### Fixed
- Codex requires a matching successful turn completion before typing an automatic reply. A quiet transcript, an idle thread, or a Stop button changing back to Send cannot trigger it.
- Recheck the turn and the Send button immediately before one click. Disable Enter retries and generic button detection for Codex automatic replies to prevent queued messages.
- Show Codex turn status in the menu when **Continue after each reply** is on.

## [0.3.3] - 2026-12-18

### Fixed
- After a mid-turn panel reload, Codex can recover the current turn ID from reasoning or tool events. A single step finishing cannot trigger a continuation.
- The diagnostics menu entry shows the version of the script running in the panel, so users can verify that a hook update has loaded.

## [0.3.2] - 2026-12-18

### Fixed
- Codex now waits for a successful completion of the same thread and turn. Long pauses during reasoning or tool calls no longer trigger **Continue after each reply**.
- When turn notifications are unavailable, Codex requires a visible Stop control followed by an idle composer. Chinese controls work even when the installed build lacks named locale files.
- Recheck the active composer and busy state before submission to avoid clicking Stop, queuing a follow-up, or submitting a user edit.

## [0.3.1] - 2026-12-02

### Added
- Background pre-injection for staged target extension updates: detects newly downloaded (non-obsolete) copies alongside the active extension and watches extension directories for updates.
- New `autoContinue.promptReload` setting (default `false`) to avoid intrusive reload popups on automatic sync, showing a quiet status bar indicator instead.
- One-click **Reload window to load updated hooks** entry in the status bar QuickPick when an active target has pending updates.

### Fixed
- Skip `.obsolete` directories when scanning target extension installations.
- Avoid caching empty locale extractions in `codex-strings.js`.
- Dynamically resolve the extension ID when opening settings (`@ext:<publisher>.<name>`).
- Isolate unit tests from real user extension directories via `AAC_TEST_HOME`.

## [0.3.0] - 2026-11-24

### Added
- Support for **ACP Client** (`formulahendry.acp-client`) webview panels.
- Support for third-party LLM rate-limit / 429 notices (e.g. Doubao, DeepSeek, Kimi) and configurable `autoContinue.customNoticePatterns`.
- Expanded date/time parsing for numeric ISO dates, timezone offsets (`+0800 CST`, `+08:00`), and Chinese date/duration formats.
- Enhanced in-panel pill status card and quick-arm controls.

## [0.2.0] - 2026-11-01

### Added
- Optional per-panel **Continue after each reply** mode (`autoContinue.continueAfterTurn`, capped by `autoContinue.maxTurnContinues`).
- Automatic extraction of localized usage-limit templates and Stop button labels from the installed Codex extension bundle.

## [0.1.1] - 2026-10-05

### Added
- Initial release supporting **Claude Code** (`anthropic.claude-code`) and **Codex** (`openai.chatgpt`) panels.
- Two-sided marker injection with automatic backups and safe coexistence with other panel injectors.
- Conservative safety guardrails (draft protection, busy detection, daily cap, attempt cap, `localStorage` persistence).
