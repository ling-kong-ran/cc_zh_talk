# cc_zh_talk

[English](README_EN.md)

一个用于 **Claude Code（同时支持 CLI 终端端 与 Claude Desktop 的 Code 模式）** 的原生 Mod 插件（插件 ID：`zh-en-bridge`）。

它的核心目标很简单：**帮中文用户省 Token，同时保持中文阅读体验。**

- **输入侧（中 → 英）**：拦截用户输入，自动用最轻最快的本地 CLI 模型将中文 prompt 翻译为简洁英文再喂给 Claude。
- **输出侧（英 → 中）**：拦截模型回复中的 `text` 正文块，**自动跳过 `thinking` / `redacted_thinking` / `tool_use` 和子代理消息**，异步翻译回中文展示。
- **底层历史保持纯英文（默认方案 B）**：不改写底层 conversation transcript，多轮对话不破坏 Prompt Cache，后续轮次输入 Token 消耗也保持最低。

---

## 特性

- **双端原生支持**：基于 Claude Code 原生 Mod 引擎（`hooks/register.tsx`），同时运行在 Claude CLI（`terminal`）和 Claude Desktop 的 Code 标签页（`desktop`），无需本地反代、无需修改 `ANTHROPIC_BASE_URL`、无需魔改 Electron。
- **代码块与符号零破坏**：翻译前自动提取并占位保护 fenced code blocks（` ``` ` / `~~~`）和行内代码（`` `...` ``），保留文件路径、`@file` 引用、CLI 命令、标识符、URL 与 Markdown 结构，翻译完成后精确还原。
- **智能跳过**：自动跳过 `/` 斜杠命令、`!` Shell 命令、纯英文输入、插件自动触发的消息（如 `auto-resume`），以及已经是中文的回复。
- **轻量本地翻译后端（常驻预热，秒级响应）**：
  - **`agy`（默认，0 Claude Token 消耗）**：通过内置常驻后台守护进程（`hooks/agy-daemon.mjs`）复用单个 `agy --input-format stream-json --output-format stream-json` 会话。启动会话时后台自动预热，彻底避开每次 `agy -p` 约 20–30 秒的冷启动开销，预热后单次翻译约 **3–5 秒**（默认模型 `gemini-4-hydrogen-low`）；30 分钟空闲自动退出。
  - **`codex`（备选）**：封装 `codex exec -m gpt-6-luna -c model_reasoning_effort="low" --ignore-user-config --ignore-rules --ephemeral --skip-git-repo-check -s read-only --color never --json`，自动关闭 `stdin` 防止阻塞。
  - **`haiku`（极速内置）**：通过 Claude Code 原生 `$.model.complete` 调用 `haiku`，无需任何外部进程，延迟约 **1 秒**（消耗极少量 Claude Haiku 额度）。
- **多端自适应展示**：
  - 默认 `ui` 模式：优先通过 `ui.render` 拦截 `AssistantMessage` 原地替换为中文；若当前端不支持原地替换，自动回退为回复下方的可收起 `Placed` 中文译文卡片（底层历史仍保持英文）。
  - 支持 `placed`（固定英文 + 中文双语对照卡片）与 `rewrite`（直接改写消息正文块）模式切换。
- **防卡顿与容错**：内置长文本安全分块（避免 Windows 命令行长度限制）、200 条 LRU 内存缓存、防重复翻译，以及翻译失败/超时自动降级透传原文，绝不阻塞正常对话。

---

## 工作原理

```text
用户输入（中文）
  │
  ▼  prompt.submit
[代码块保护] ──▶ agy -p / codex exec (轻量模型) ──▶ [还原代码块]
  │
  ▼  英文 Prompt（省输入 & 输出 Token）
Claude 模型推理（thinking / tool_use / text）
  │
  ▼  session.append { door: 'response' }
仅提取 block.type === 'text'（跳过 thinking / tool_use / 子代理）
  │
  ├──▶ 底层 Transcript 保持纯英文（保 Prompt Cache、省多轮输入 Token）
  └──▶ 异步调用轻量模型英译中 ──▶ ui.render 原地替换或 Placed 中文译文卡片
```

---

## 环境要求

1. **Claude Code v2.1.287+**（支持原生 TypeScript/TSX Mod 引擎；同时适用于 Claude CLI 与 Claude Desktop Code 模式）。
2. 本机已安装并登录以下任意一个 CLI 工具：
   - [Antigravity CLI (`agy`)](https://antigravity.google)（默认后端）
   - OpenAI Codex CLI (`codex`)（备选后端）

---

## 安装方式

### 一键安装（推荐）

克隆本仓库后，在仓库根目录运行对应系统的安装脚本（自动复制源码、注册本地市场、写入缓存、备份 `settings.json` 并启用插件）：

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

安装完成后重启 Claude CLI 或 Claude Desktop（Code 模式），输入 `/zh status` 即可查看状态。

**一键卸载**：
- Windows：`powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall`
- macOS / Linux：`bash ./install.sh --uninstall`

### 手动安装（通过本地 Marketplace）

1. 将本仓库放入你的本地市场目录，例如 `~/.claude/local-mods/zh-en-bridge`（Windows 为 `%USERPROFILE%\.claude\local-mods\zh-en-bridge`）。
2. 在 `~/.claude/local-mods/.claude-plugin/marketplace.json` 中登记插件：

```json
{
  "name": "local-mods",
  "owner": { "name": "local" },
  "plugins": [
    { "name": "zh-en-bridge", "source": "./zh-en-bridge" }
  ]
}
```

3. 在 `~/.claude/settings.json` 中配置本地市场并安装/启用：

```bash
claude plugin install zh-en-bridge@local-mods
```

或在 `~/.claude/settings.json` 中确认已启用：

```json
{
  "enabledPlugins": {
    "zh-en-bridge@local-mods": true
  },
  "extraKnownMarketplaces": {
    "local-mods": {
      "source": {
        "source": "directory",
        "path": "~/.claude/local-mods"
      }
    }
  }
}
```

4. 重启 Claude CLI 或 Claude Desktop，新开会话即可生效。

### 手动安装（放入 `~/.claude/skills/` 自动加载）

将本仓库目录直接复制到 `~/.claude/skills/zh-en-bridge/`，下次启动 Claude Code 会自动按 `zh-en-bridge@skills-dir` 加载。

---

## 斜杠命令

插件会在会话启动时注册 `/zh` 命令，所有配置均持久化到 `$.store`：

| 命令 | 说明 |
| --- | --- |
| `/zh` 或 `/zh status` | 查看当前状态、后端、模型、展示模式、翻译次数与最近耗时/错误 |
| `/zh on` / `/zh off` | 全局开启或关闭自动翻译 |
| `/zh backend agy` | 切换为 Antigravity CLI（`agy` 常驻守护进程，0 Claude Token） |
| `/zh backend codex` | 切换为 Codex CLI（`codex exec`） |
| `/zh backend haiku` | 切换为内置 `haiku`（`$.model.complete`，最快约 1 秒） |
| `/zh model <model-id>` | 修改当前后端使用的轻量模型（如 `gemini-4-hydrogen-low`、`gemini-helium-low`、`gpt-6-luna`、`haiku`） |
| `/zh daemon status \| restart \| stop` | 查看、重启或停止 `agy` 常驻预热守护进程 |
| `/zh mode ui` | 默认模式（方案 B）：历史保持英文，优先原地替换展示，不支持时自动回退为译文卡片 |
| `/zh mode placed` | 双语模式：历史保持英文，始终在英文回复下方显示可收起的中文译文卡片 |
| `/zh mode rewrite` | 直接改写模式：在 `session.append` 中将正文块直接替换为中文 |
| `/zh reply-en on \| off` | 若你的 `CLAUDE.md` 强制要求中文回复，开启后会在英文输入末尾附加简短提示让 Claude 保持英文输出以省输出 Token（默认 `off`） |
| `/zh clear` | 清空内存翻译缓存与界面上的译文卡片 |

---

## 目录结构

```text
.
├── .claude-plugin/
│   └── plugin.json        # 插件元信息
├── hooks/
│   ├── hooks.json         # Mod 入口模块声明
│   ├── register.tsx       # Claude Code Mod Hooks、UI 渲染与 /zh 命令
│   ├── text.ts            # 中英检测、代码块保护/还原、长文本分块与哈希
│   ├── translator.ts      # 翻译调度、Codex JSONL 解析、LRU 缓存与降级
│   ├── agy-daemon.mjs     # 常驻 agy stream-json 后台预热守护进程（省去冷启动）
│   └── agy-client.mjs     # 轻量 CLI 客户端（对接守护进程 & 闭 stdin 执行 codex）
├── types/
│   └── index.d.ts         # PluginState 与配置类型声明
├── install.ps1            # Windows 一键安装 / 卸载脚本
├── install.sh             # macOS / Linux 一键安装 / 卸载脚本
├── LICENSE
├── README.md
└── README_EN.md
```

---

## 常见问题

**Q：会覆盖 Claude Desktop 的普通网页 Chat 标签页吗？**  
不会。本插件基于 Claude Code Mod 引擎，仅作用于 Claude CLI 以及 Claude Desktop 的 **Code** 模式。

**Q：翻译失败或超时会弄丢我的输入吗？**  
不会。输入翻译出错时会弹出 Toast 提示并自动发送你的中文原文；输出翻译出错时静默记入 debug 日志，不影响原始英文回复展示。

**Q：为什么 Codex 后端用的是 `codex exec` 而不是 `codex -p`？**  
在 Codex CLI 中，`-p` 是 `--profile`（配置文件参数），非交互单次执行子命令是 `codex exec`。本插件已封装好 `--ephemeral --skip-git-repo-check -s read-only --json`，不会污染 Codex 历史会话，也不要求当前目录是 Git 仓库。

---

## License

[MIT](LICENSE)
