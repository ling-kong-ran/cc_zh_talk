<div align="center">

<img src="https://cdn.jsdelivr.net/gh/ling-kong-ran/cc_zh_talk@4135705/assets/hero.svg" alt="cc_zh_talk — Native Chinese-English Bridge Mod for Claude Code" width="100%" />

<br />

[![Mod](https://img.shields.io/badge/Claude_Code-Native_Mod-fbbf24?style=for-the-badge&labelColor=0f172a)](#快速安装)
[![Surface](https://img.shields.io/badge/Surface-CLI_%C2%B7_Desktop-38bdf8?style=for-the-badge&labelColor=0f172a)](#核心亮点)
[![Stars](https://img.shields.io/github/stars/ling-kong-ran/cc_zh_talk?style=for-the-badge&color=2dd4bf&labelColor=0f172a)](https://github.com/ling-kong-ran/cc_zh_talk/stargazers)
[![License](https://img.shields.io/badge/License-MIT-818cf8?style=for-the-badge&labelColor=0f172a)](LICENSE)

<p>
  <strong>中文提问，全程英文推理防降智，自动译回中文展示并省 Token。</strong><br />
  原生 Claude Code Mod（<code>zh-en-bridge</code>）· 零反代 · 零魔改 · 代码块零破坏
</p>

<p>
  <strong>简体中文</strong> · <a href="README_EN.md">English</a> &nbsp;|&nbsp;
  <a href="#核心亮点"><b>亮点</b></a> ·
  <a href="#翻译后端"><b>后端对比</b></a> ·
  <a href="#快速安装"><b>快速安装</b></a> ·
  <a href="#斜杠命令"><b>命令列表</b></a>
</p>

</div>

---

## 核心亮点

- **防中文推理降智 & 省 Token** — 针对中文 prompt 容易触发模型代码理解与推理质量下降的痛点，自动将中文转为精简英文供 Claude 满血推理，同时显著节省双侧 Token（若 `CLAUDE.md` 强制中文回复，可开启 `/zh reply-en on`）。
- **双端原生 Mod** — 基于 Claude Code 原生 TSX Mod 引擎，同时支持 CLI 终端与 Claude Desktop Code 模式，无需反代或修改 `ANTHROPIC_BASE_URL`。
- **只译正文，零破坏代码** — 严格跳过 `thinking` / `redacted_thinking` / `tool_use` 与子代理消息；自动保护 fenced 代码块、行内代码、路径、`@file` 与 URL。
- **常驻预热，秒级响应** — 默认 `agy` 后台守护进程免冷启动（3–5 秒，**0 Claude Token**），亦支持 `codex` 与极速内置 `haiku`（~1 秒）。
- **自适应展示 & 容错降级** — 支持原地替换（`ui`）、双语对照卡片（`placed`）与直接改写（`rewrite`）；内置 200 条 LRU 缓存，失败或超时自动透传原文。

<div align="center">
  <img src="https://cdn.jsdelivr.net/gh/ling-kong-ran/cc_zh_talk@4135705/assets/pipeline.svg" alt="cc_zh_talk Translation Pipeline" width="100%" />
</div>

---

## 翻译后端

| 后端 | 延迟 | Claude 额度消耗 | 默认模型与机制 |
| :--- | :---: | :---: | :--- |
| **`agy`** *(默认)* | **3–5s** | **0 Token** | 常驻 `agy-daemon.mjs` 复用 `stream-json` 会话（默认 `gemini-4-hydrogen-low`，空闲 30 分钟自动退出） |
| **`codex`** *(备选)* | 4–8s | **0 Token** | 无状态只读 `codex exec`（默认 `gpt-6-luna`，不污染历史，无需 Git 仓库） |
| **`haiku`** *(内置)* | **~1s** | 极少量 Haiku | 调用原生 `$.model.complete`，零外部进程依赖 |

---

## 快速安装

> **前置条件**：Claude Code `v2.1.287+`，并已安装登录 [Antigravity CLI (`agy`)](https://antigravity.google) 或 OpenAI Codex CLI (`codex`)（使用内置 `haiku` 可免外部 CLI）。

```bash
git clone https://github.com/ling-kong-ran/cc_zh_talk.git
cd cc_zh_talk
```

- **Windows (PowerShell)**：
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\install.ps1
  ```
- **macOS / Linux**：
  ```bash
  bash ./install.sh
  ```

重启 Claude CLI 或 Claude Desktop（Code 模式），输入 `/zh status` 验证生效。

<details>
<summary><b>卸载 / 手动安装（本地 Marketplace 或 skills 目录）</b></summary>

**一键卸载**：
- Windows：`powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall`
- macOS / Linux：`bash ./install.sh --uninstall`

**手动安装（本地 Marketplace）**：
1. 将本仓库复制到 `~/.claude/local-mods/zh-en-bridge`。
2. 在 `~/.claude/local-mods/.claude-plugin/marketplace.json` 注册 `{"name": "zh-en-bridge", "source": "./zh-en-bridge"}`。
3. 运行 `claude plugin install zh-en-bridge@local-mods` 并重启 Claude Code。

**手动安装（`skills` 自动加载）**：直接复制到 `~/.claude/skills/zh-en-bridge/`，重启后自动以 `zh-en-bridge@skills-dir` 加载。

</details>

---

## 斜杠命令

| 命令 | 说明 |
| :--- | :--- |
| `/zh` 或 `/zh status` | 查看状态、当前后端、模型、展示模式与统计耗时 |
| `/zh on` · `/zh off` | 全局开启 / 关闭自动翻译 |
| `/zh backend agy \| codex \| haiku` | 切换翻译后端 |
| `/zh model <model-id>` | 修改当前后端使用的轻量模型 |
| `/zh daemon status \| restart \| stop` | 查看 / 重启 / 停止 `agy` 常驻守护进程 |
| `/zh mode ui \| placed \| rewrite` | 切换原地替换 / 双语对照卡片 / 直接改写模式 |
| `/zh reply-en on \| off` | 若 `CLAUDE.md` 强制中文回复，开启后可引导英文输出以省 Token |
| `/zh clear` | 清空内存 LRU 缓存与界面译文卡片 |

---

## 更多细节

<details>
<summary><b>目录结构</b></summary>

```text
.
├── .claude-plugin/plugin.json   # 插件元信息
├── hooks/
│   ├── hooks.json               # Mod 入口声明
│   ├── register.tsx             # Hooks、UI 渲染与 /zh 命令
│   ├── text.ts                  # 中英检测、代码块保护/还原、长文本分块
│   ├── translator.ts            # 翻译调度、Codex JSONL 解析、LRU 缓存与降级
│   ├── agy-daemon.mjs           # 常驻 agy stream-json 后台预热守护进程
│   └── agy-client.mjs           # 守护进程客户端 & 闭 stdin 执行 codex
├── types/index.d.ts             # PluginState 类型声明
├── install.ps1 / install.sh     # Windows / macOS / Linux 一键安装与卸载
└── LICENSE
```

</details>

<details>
<summary><b>常见问题</b></summary>

- **会影响 Claude Desktop 普通网页 Chat 吗？** 不会，仅作用于 Claude CLI 与 Claude Desktop 的 **Code** 模式。
- **翻译失败或超时会丢输入吗？** 不会，出错时自动提示并透传原文，绝不阻塞正常对话。
- **为什么 Codex 用 `codex exec` 而不是 `codex -p`？** Codex CLI 中 `-p` 是 `--profile`，单次非交互子命令为 `codex exec`；插件已自动封装 `--ephemeral --skip-git-repo-check -s read-only --json`。

</details>

---

<div align="center">
  <sub>MIT License · <a href="README_EN.md">English Documentation</a></sub>
</div>
