# cc_zh_talk

[中文文档](README.md)

A native **Claude Code Mod** (plugin ID: `zh-en-bridge`, works on both **Claude CLI** and **Claude Desktop Code mode**) that translates Chinese prompts into concise English before sending them to Claude—saving input and output tokens—and automatically translates Claude's English responses back into Simplified Chinese while keeping thinking/tool blocks untouched.

## Features

- **Works on both CLI & Desktop (Code mode)**: Built on Claude Code's native TypeScript/TSX Mod runtime (`hooks/register.tsx`). No local proxy, no `ANTHROPIC_BASE_URL` hack, no Electron patching.
- **Token-optimal by default (UI-layer translation)**: Keeps the underlying conversation transcript in pure English so multi-turn Prompt Cache and input token usage remain optimal, while displaying Chinese in the UI.
- **Skips non-text blocks**: Only translates `block.type === 'text'` in model responses; strictly skips `thinking`, `redacted_thinking`, `tool_use`, and subagent turns.
- **Code-safe translation**: Masks fenced code blocks (` ``` ` / `~~~`) and inline code (`` `...` ``) with deterministic placeholders before translation and restores them afterward. Preserves file paths, `@file` mentions, CLI commands, identifiers, and Markdown formatting.
- **Fast, lightweight translation backends**:
  - `agy` (default, 0 Claude tokens): Runs a persistent background daemon (`hooks/agy-daemon.mjs`) over `agy --input-format stream-json --output-format stream-json` that warms up automatically on `session.start`, cutting translation latency from ~30s cold boot down to **~3–5s** (default model `gemini-4-hydrogen-low`, auto-exits after 30 min idle).
  - `codex`: Runs `codex exec -m gpt-6-luna -c model_reasoning_effort="low" --ignore-user-config --ignore-rules --ephemeral --skip-git-repo-check -s read-only --color never --json` with closed `stdin`.
  - `haiku` (fastest, ~1s): Uses Claude Code's built-in `$.model.complete` with `haiku` (no external process overhead).
- **Adaptive rendering**: Rewrites `AssistantMessage` props in-place when supported by the surface; automatically falls back to a dismissible inline `Placed` Chinese card otherwise (with optional `placed` and `rewrite` modes).
- **Resilient**: Safe chunking for long outputs, 200-entry LRU cache, and automatic pass-through fallback on any translator failure or timeout.

## Installation

### One-Click Install (Recommended)

Clone this repository and run the installer from the repository root (backs up `settings.json`, registers the local marketplace, syncs plugin cache, and enables the mod):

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

**Uninstall**:
- Windows: `powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall`
- macOS / Linux: `bash ./install.sh --uninstall`

### Manual Install: Local Marketplace

1. Copy this repo into your local marketplace directory, e.g. `~/.claude/local-mods/zh-en-bridge`.
2. Add it to `~/.claude/local-mods/.claude-plugin/marketplace.json`:

```json
{
  "name": "local-mods",
  "owner": { "name": "local" },
  "plugins": [
    { "name": "zh-en-bridge", "source": "./zh-en-bridge" }
  ]
}
```

3. Install/enable the plugin:

```bash
claude plugin install zh-en-bridge@local-mods
```

4. Restart Claude CLI or Claude Desktop.

### Option 2: Auto-load from `~/.claude/skills/`

Copy this directory to `~/.claude/skills/zh-en-bridge/` and start a new Claude Code session.

## Slash Commands

| Command | Description |
| --- | --- |
| `/zh` or `/zh status` | Show status, backend, model, display mode, stats, and last error |
| `/zh on` / `/zh off` | Enable or disable translation globally |
| `/zh backend agy \| codex \| haiku` | Switch translator backend (`agy` persistent daemon, `codex`, or built-in `haiku`) |
| `/zh model <model-id>` | Set model ID for the active backend |
| `/zh daemon status \| restart \| stop` | Inspect, restart, or stop the persistent `agy` daemon |
| `/zh mode ui \| placed \| rewrite` | Switch output mode (`ui` = in-place with Placed fallback, `placed` = bilingual card, `rewrite` = direct transcript rewrite) |
| `/zh reply-en on \| off` | Append a brief English-reply hint (useful if your `CLAUDE.md` forces Chinese replies) |
| `/zh clear` | Clear in-memory translation cache and UI cards |

## License

[MIT](LICENSE)
