<div align="center">

<img src="https://cdn.jsdelivr.net/gh/ling-kong-ran/cc_zh_talk@4135705/assets/hero.svg" alt="cc_zh_talk — Native Chinese-English Bridge Mod for Claude Code" width="100%" />

<br />

[![Mod](https://img.shields.io/badge/Claude_Code-Native_Mod-fbbf24?style=for-the-badge&labelColor=0f172a)](#quick-install)
[![Surface](https://img.shields.io/badge/Surface-CLI_%C2%B7_Desktop-38bdf8?style=for-the-badge&labelColor=0f172a)](#highlights)
[![Stars](https://img.shields.io/github/stars/ling-kong-ran/cc_zh_talk?style=for-the-badge&color=2dd4bf&labelColor=0f172a)](https://github.com/ling-kong-ran/cc_zh_talk/stargazers)
[![License](https://img.shields.io/badge/License-MIT-818cf8?style=for-the-badge&labelColor=0f172a)](LICENSE)

<p>
  <strong>Write in Chinese. Keep full English reasoning quality (no Chinese degradation) while saving tokens.</strong><br />
  Native Claude Code Mod (<code>zh-en-bridge</code>) · Zero Proxy · Zero Patching · Code-Block Safe
</p>

<p>
  <a href="README.md">简体中文</a> · <strong>English</strong> &nbsp;|&nbsp;
  <a href="#highlights"><b>Highlights</b></a> ·
  <a href="#backends"><b>Backends</b></a> ·
  <a href="#quick-install"><b>Install</b></a> ·
  <a href="#slash-commands"><b>Commands</b></a>
</p>

</div>

---

## Highlights

- **Avoid Chinese Reasoning Degradation & Save Tokens** — Translates Chinese prompts into concise English so Claude reasons at full coding quality while reducing input/output token usage (use `/zh reply-en on` if your `CLAUDE.md` forces Chinese replies).
- **Native CLI & Desktop Mod** — Built on Claude Code's TSX Mod runtime (`hooks/register.tsx`). No local proxy, no `ANTHROPIC_BASE_URL` hack, no Electron patching.
- **Text-Only, Code-Safe** — Strictly skips `thinking`, `redacted_thinking`, `tool_use`, and subagent turns; masks fenced/inline code, file paths, `@file` mentions, and URLs before translation.
- **Warm Local Translators** — Persistent `agy` daemon eliminates cold boot (**3–5s, 0 Claude tokens**), with `codex` and built-in `haiku` (~1s) backends on tap.
- **Adaptive UI & Fail-Safe** — In-place replacement (`ui`), bilingual cards (`placed`), or transcript rewrite (`rewrite`); 200-entry LRU cache with automatic pass-through on timeout or error.

<div align="center">
  <img src="https://cdn.jsdelivr.net/gh/ling-kong-ran/cc_zh_talk@4135705/assets/pipeline.svg" alt="cc_zh_talk Translation Pipeline" width="100%" />
</div>

---

## Backends

| Backend | Latency | Claude Tokens | Details |
| :--- | :---: | :---: | :--- |
| **`agy`** *(default)* | **3–5s** | **0** | Persistent `agy-daemon.mjs` over `stream-json` (default `gemini-4-hydrogen-low`, 30 min idle auto-exit) |
| **`codex`** *(fallback)* | 4–8s | **0** | Ephemeral read-only `codex exec` (default `gpt-6-luna`, no git repo required) |
| **`haiku`** *(built-in)* | **~1s** | Minimal Haiku | Native `$.model.complete`, zero external process overhead |

---

## Quick Install

> **Requirements**: Claude Code `v2.1.287+`, plus [Antigravity CLI (`agy`)](https://antigravity.google) or OpenAI Codex CLI (`codex`) signed in locally (optional if using built-in `haiku`).

```bash
git clone https://github.com/ling-kong-ran/cc_zh_talk.git
cd cc_zh_talk
```

- **Windows (PowerShell)**:
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\install.ps1
  ```
- **macOS / Linux**:
  ```bash
  bash ./install.sh
  ```

Restart Claude CLI or Claude Desktop (Code mode) and run `/zh status`.

<details>
<summary><b>Uninstall &amp; Manual Installation (Local Marketplace / skills)</b></summary>

**Uninstall**:
- Windows: `powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall`
- macOS / Linux: `bash ./install.sh --uninstall`

**Manual (Local Marketplace)**:
1. Copy this repo to `~/.claude/local-mods/zh-en-bridge`.
2. Add `{"name": "zh-en-bridge", "source": "./zh-en-bridge"}` to `~/.claude/local-mods/.claude-plugin/marketplace.json`.
3. Run `claude plugin install zh-en-bridge@local-mods` and restart Claude Code.

**Manual (`skills/` auto-load)**: Copy this directory to `~/.claude/skills/zh-en-bridge/` and start a new session.

</details>

---

## Slash Commands

| Command | Description |
| :--- | :--- |
| `/zh` or `/zh status` | Show status, backend, model, display mode, stats, and last error |
| `/zh on` · `/zh off` | Enable or disable automatic translation |
| `/zh backend agy \| codex \| haiku` | Switch translation backend |
| `/zh model <model-id>` | Set model ID for the active backend |
| `/zh daemon status \| restart \| stop` | Inspect, restart, or stop the persistent `agy` daemon |
| `/zh mode ui \| placed \| rewrite` | Switch output mode (in-place / bilingual card / rewrite) |
| `/zh reply-en on \| off` | Append a brief English-reply hint (if `CLAUDE.md` forces Chinese) |
| `/zh clear` | Clear in-memory LRU cache and UI translation cards |

---

<div align="center">
  <sub>MIT License · <a href="README.md">简体中文文档</a></sub>
</div>
