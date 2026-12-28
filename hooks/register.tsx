import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type {
  BridgeConfig,
  BridgeStatus,
  OutputMode,
  TranslationEntry,
  TranslationStore,
  TranslatorBackend,
} from '../types'

import { shouldTranslateEnToZh, shouldTranslateZhToEn, textKey } from './text'
import {
  clearTranslationCache,
  DEFAULT_AGY_MODEL,
  DEFAULT_CODEX_MODEL,
  DEFAULT_HAIKU_MODEL,
  translateText,
} from './translator'

const PLUGIN = 'zh-en-bridge'
const MAX_STORED_TRANSLATIONS = 40

const DEFAULT_CONFIG: BridgeConfig = {
  enabled: true,
  backend: 'agy',
  agyModel: DEFAULT_AGY_MODEL,
  codexModel: DEFAULT_CODEX_MODEL,
  haikuModel: DEFAULT_HAIKU_MODEL,
  mode: 'ui',
  forceEnglishReply: false,
}

const DEFAULT_STATUS: BridgeStatus = {
  busy: null,
  inCount: 0,
  outCount: 0,
  lastError: null,
  lastDurationMs: null,
}

const DEFAULT_TRANSLATIONS: TranslationStore = {
  byKey: {},
  byId: {},
  order: [],
  bandId: null,
}

// Atom plugin/key names are written as string literals for the mod loader scanner.
const config = atom({ plugin: 'zh-en-bridge', key: 'config' } as const, DEFAULT_CONFIG, {
  shape: 'cfg-2',
})
const status = atom({ plugin: 'zh-en-bridge', key: 'status' } as const, DEFAULT_STATUS, {
  shape: 'status-1',
})
const translations = atom(
  { plugin: 'zh-en-bridge', key: 'translations' } as const,
  DEFAULT_TRANSLATIONS,
  { shape: 'tr-1' },
)

type Api = EngineInterface

// Runtime capability flags (reset on reload).
let nextCardSeq = 1
let assistantRenderRewritable = false
let cachedClientScript: string | null | undefined
const inFlightKeys = new Set<string>()

function activeModel(cfg: BridgeConfig): string {
  if (cfg.backend === 'codex') return cfg.codexModel
  if (cfg.backend === 'haiku') return cfg.haikuModel
  return cfg.agyModel
}

function mergeConfig(raw: unknown): BridgeConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_CONFIG
  const obj = raw as Partial<BridgeConfig>
  const backend: TranslatorBackend =
    obj.backend === 'codex' || obj.backend === 'haiku' ? obj.backend : 'agy'
  const mode: OutputMode =
    obj.mode === 'placed' || obj.mode === 'rewrite' ? obj.mode : 'ui'
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_CONFIG.enabled,
    backend,
    agyModel:
      typeof obj.agyModel === 'string' && obj.agyModel.trim()
        ? obj.agyModel.trim()
        : DEFAULT_AGY_MODEL,
    codexModel:
      typeof obj.codexModel === 'string' && obj.codexModel.trim()
        ? obj.codexModel.trim()
        : DEFAULT_CODEX_MODEL,
    haikuModel:
      typeof obj.haikuModel === 'string' && obj.haikuModel.trim()
        ? obj.haikuModel.trim()
        : DEFAULT_HAIKU_MODEL,
    mode,
    forceEnglishReply:
      typeof obj.forceEnglishReply === 'boolean'
        ? obj.forceEnglishReply
        : DEFAULT_CONFIG.forceEnglishReply,
  }
}

async function loadConfig($: Api): Promise<BridgeConfig> {
  try {
    const stored = (await $.store.get('config-v2')) ?? (await $.store.get('config-v1'))
    const merged = mergeConfig(stored)
    await update($, config, () => merged)
    return merged
  } catch {
    return read($, config)
  }
}

async function saveConfig($: Api, patch: Partial<BridgeConfig>): Promise<BridgeConfig> {
  const prev = await read($, config)
  const nextCfg: BridgeConfig = { ...prev, ...patch }
  await update($, config, () => nextCfg)
  try {
    await $.store.set('config-v2', nextCfg)
  } catch {
    // Keep in-memory state even if persistent store is unavailable.
  }
  return nextCfg
}

async function safeCwd($: Api): Promise<string | undefined> {
  try {
    return await $.session.cwd()
  } catch {
    return undefined
  }
}

type BridgeEnvKey = 'USERPROFILE' | 'HOME' | 'LOCALAPPDATA'

async function safeEnv($: Api, name: BridgeEnvKey): Promise<string | undefined> {
  try {
    // Claude Code's static mod scanner requires string literals in $.env.get(...).
    if (name === 'USERPROFILE') return await $.env.get('USERPROFILE')
    if (name === 'HOME') return await $.env.get('HOME')
    return await $.env.get('LOCALAPPDATA')
  } catch {
    return undefined
  }
}

async function safeNow($: Api): Promise<number> {
  try {
    return await $.clock.now()
  } catch {
    return Date.now()
  }
}

async function safeInvalidate($: Api): Promise<void> {
  try {
    // @ts-expect-error Some older engine builds may omit ui.invalidate.
    await $.ui.invalidate('ui.render')
  } catch {
    // Reactive atom updates still drive re-rendering on modern engines.
  }
}

async function safeLog($: Api, text: string, debugOnly = false): Promise<void> {
  try {
    await $.ui.log(text, debugOnly ? { to: 'debug' } : undefined)
  } catch {
    // Ignore when surface does not support ui.log.
  }
}

async function safePlace($: Api, id: string): Promise<boolean> {
  try {
    const res = await $.ui.place({ id })
    return res?.isPlaced === true
  } catch {
    return false
  }
}

async function resolveClientScript($: Api): Promise<string | undefined> {
  if (cachedClientScript !== undefined) return cachedClientScript ?? undefined

  const home = (await safeEnv($, 'USERPROFILE')) || (await safeEnv($, 'HOME'))
  if (!home) {
    cachedClientScript = null
    return undefined
  }

  const sep = home.includes('\\') ? '\\' : '/'
  const base = home.replace(/[\\/]+$/, '')
  const candidates = [
    [base, '.claude', 'local-mods', PLUGIN, 'hooks', 'agy-client.mjs'].join(sep),
    [base, '.claude', 'plugins', 'cache', 'local-mods', PLUGIN, '0.1.0', 'hooks', 'agy-client.mjs'].join(sep),
    [base, '.claude', 'skills', PLUGIN, 'hooks', 'agy-client.mjs'].join(sep),
  ]

  for (const p of candidates) {
    try {
      const st = await $.fs.stat(p, { resolve: true })
      if (st && st.kind === 'file') {
        cachedClientScript = st.realPath ?? p
        return cachedClientScript
      }
    } catch {
      // Try next candidate.
    }
  }

  cachedClientScript = null
  return undefined
}

async function warmupAgyDaemon($: Api, cfg: BridgeConfig): Promise<void> {
  if (!cfg.enabled || cfg.backend !== 'agy') return
  const clientScript = await resolveClientScript($)
  if (!clientScript) return
  const localAppData = await safeEnv($, 'LOCALAPPDATA')
  const agyBin = localAppData
    ? `${localAppData.replace(/[\\/]+$/, '')}\\agy\\bin\\agy.EXE`
    : 'agy'
  try {
    await $.process.run(['node', clientScript, 'warmup', cfg.agyModel, agyBin])
  } catch {
    // Non-fatal: first translation will retry or fall back cleanly.
  }
}

async function runDaemonControl(
  $: Api,
  action: 'status' | 'stop' | 'restart',
  cfg: BridgeConfig,
): Promise<string> {
  const clientScript = await resolveClientScript($)
  if (!clientScript) return 'Daemon script (hooks/agy-client.mjs) not found.'

  try {
    if (action === 'stop' || action === 'restart') {
      await $.process.run(['node', clientScript, 'stop'])
    }
    if (action === 'restart') {
      await warmupAgyDaemon($, { ...cfg, enabled: true, backend: 'agy' })
      return `Persistent agy daemon restarted (model: ${cfg.agyModel}; warming up in background).`
    }
    if (action === 'stop') {
      return 'Persistent agy daemon stopped.'
    }
    const res = await $.process.run(['node', clientScript, 'status'])
    return `Daemon status: ${(res.stdout || res.stderr || 'unknown').trim()}`
  } catch (err) {
    return `Daemon ${action} failed: ${err instanceof Error ? err.message : String(err)}`
  }
}

async function setBusy($: Api, busy: 'in' | 'out' | null): Promise<void> {
  await update($, status, prev => ({ ...prev, busy }))
  await safeInvalidate($)
}

async function runTranslate($: Api, raw: string, direction: 'zh2en' | 'en2zh', cfg: BridgeConfig) {
  const [cwd, localAppData, clientScript, startedAt] = await Promise.all([
    safeCwd($),
    safeEnv($, 'LOCALAPPDATA'),
    resolveClientScript($),
    safeNow($),
  ])
  const model = activeModel(cfg)

  const outcome = await translateText(
    (argv, dir) => $.process.run(argv, dir ? { cwd: dir } : undefined),
    raw,
    direction,
    {
      backend: cfg.backend,
      model,
      cwd,
      localAppData,
      clientScript,
      completeModel: async req => {
        try {
          // @ts-expect-error model.complete is available on modern Claude Code mod engines.
          const reply = await $.model.complete({
            model: req.model,
            system: req.system,
            prompt: req.prompt,
            maxTokens: 2048,
          })
          if (reply && typeof reply.text === 'string' && reply.text.trim()) {
            return { ok: true, text: reply.text }
          }
          return { ok: false, error: 'model.complete returned empty text' }
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) }
        }
      },
    },
  )

  const elapsed = Math.max(0, (await safeNow($)) - startedAt)
  if (outcome.ok) {
    await update($, status, prev => ({
      ...prev,
      inCount: direction === 'zh2en' ? prev.inCount + 1 : prev.inCount,
      outCount: direction === 'en2zh' ? prev.outCount + 1 : prev.outCount,
      lastError: null,
      lastDurationMs: outcome.cached ? 0 : elapsed,
    }))
  } else {
    await update($, status, prev => ({
      ...prev,
      lastError: outcome.error,
      lastDurationMs: elapsed,
    }))
  }
  return outcome
}

async function recordTranslation(
  $: Api,
  entry: TranslationEntry,
  setBand: boolean,
): Promise<void> {
  await update($, translations, prev => {
    const byKey = { ...prev.byKey, [entry.key]: entry }
    const byId = { ...prev.byId, [entry.id]: entry }
    const order = [...prev.order.filter(id => id !== entry.id), entry.id]

    while (order.length > MAX_STORED_TRANSLATIONS) {
      const oldestId = order.shift()
      if (!oldestId) break
      const oldEntry = byId[oldestId]
      delete byId[oldestId]
      if (oldEntry && byKey[oldEntry.key]?.id === oldestId) {
        delete byKey[oldEntry.key]
      }
    }

    return {
      byKey,
      byId,
      order,
      bandId: setBand ? entry.id : prev.bandId,
    }
  })
}

async function dismissCard($: Api, id: string): Promise<void> {
  await update($, translations, prev => {
    const target = prev.byId[id]
    const byId = target
      ? { ...prev.byId, [id]: { ...target, dismissed: true } }
      : prev.byId
    return {
      ...prev,
      byId,
      bandId: prev.bandId === id ? null : prev.bandId,
    }
  })
  await safeInvalidate($)
}

/**
 * Translates assistant response text blocks asynchronously for UI display.
 */
async function translateResponseAsync($: Api, texts: string[], cfg: BridgeConfig): Promise<void> {
  const model = activeModel(cfg)
  await setBusy($, 'out')

  try {
    const translatedPairs: Array<{ raw: string; zh: string }> = []

    for (const raw of texts) {
      const key = textKey(raw)
      if (inFlightKeys.has(key)) continue
      inFlightKeys.add(key)

      try {
        const res = await runTranslate($, raw, 'en2zh', cfg)
        if (!res.ok) {
          await safeLog($, `translation failed: ${res.error}`, true)
          continue
        }

        translatedPairs.push({ raw, zh: res.text })
        const id = `tr-${nextCardSeq++}`
        const entry: TranslationEntry = {
          id,
          key,
          zh: res.text,
          backend: cfg.backend,
          model,
        }

        const useInPlace = cfg.mode === 'ui' && assistantRenderRewritable
        if (useInPlace) {
          await recordTranslation($, entry, false)
          await safeInvalidate($)
          continue
        }

        await recordTranslation($, entry, false)
        const placed = await safePlace($, id)
        if (!placed) {
          await recordTranslation($, entry, true)
          await safeLog($, `[译] ${res.text}`, false)
        }
        await safeInvalidate($)
      } finally {
        inFlightKeys.delete(key)
      }
    }

    if (translatedPairs.length > 1) {
      const combinedRaw = translatedPairs.map(p => p.raw).join('\n\n')
      const combinedZh = translatedPairs.map(p => p.zh).join('\n\n')
      const combinedEntry: TranslationEntry = {
        id: `tr-${nextCardSeq++}`,
        key: textKey(combinedRaw),
        zh: combinedZh,
        backend: cfg.backend,
        model,
      }
      await recordTranslation($, combinedEntry, false)
      await safeInvalidate($)
    }
  } finally {
    await setBusy($, null)
  }
}

/** Rewrites only `{ type: 'text' }` blocks inside an AssistantMessage-like block array. */
function rewriteBlocks(
  blocks: readonly unknown[],
  byKey: Record<string, TranslationEntry>,
): { changed: boolean; next: unknown[] } {
  let changed = false
  const next = blocks.map(item => {
    if (!item || typeof item !== 'object') return item
    const block = item as Record<string, unknown>
    if (block.type !== 'text' || typeof block.text !== 'string') return item
    const hit = byKey[textKey(block.text)]
    if (!hit) return item
    changed = true
    return { ...block, text: hit.zh }
  })
  return { changed, next }
}

function renderTranslationCard(
  $: Api,
  e: Parameters<EngineInterface['ui']['resolve']>[0],
  entry: TranslationEntry,
) {
  const ui = $.ui.resolve(e) as Record<string, unknown>
  const Box = ui.Box as any
  const Text = ui.Text as any
  const Button = ui.Button as any
  const Markdown = ui.Markdown as any

  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1} gap="xs">
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Text dimColor>
          译 · {entry.backend}/{entry.model}
        </Text>
        <Button
          key={`dismiss-${entry.id}`}
          label="收起"
          role="dismiss"
          onPress={() => dismissCard($, entry.id)}
        >
          收起
        </Button>
      </Box>
      {typeof Markdown === 'function' ? (
        <Markdown>{entry.zh}</Markdown>
      ) : (
        <Text>{entry.zh}</Text>
      )}
    </Box>
  )
}

function formatStatus(cfg: BridgeConfig, st: BridgeStatus): string {
  const lines = [
    `zh-en-bridge: ${cfg.enabled ? 'ON' : 'OFF'}`,
    `  backend : ${cfg.backend} (${activeModel(cfg)})${cfg.backend === 'agy' ? ' [persistent warm daemon]' : ''}`,
    `  mode    : ${cfg.mode}`,
    `  reply-en: ${cfg.forceEnglishReply ? 'on' : 'off'}`,
    `  stats   : in=${st.inCount}, out=${st.outCount}${st.lastDurationMs !== null ? `, last=${st.lastDurationMs}ms` : ''}`,
    `  in-place: ${assistantRenderRewritable ? 'detected' : 'fallback (Placed card)'}`,
  ]
  if (st.lastError) lines.push(`  lastErr : ${st.lastError}`)
  lines.push(
    'Usage: /zh [on|off|status|clear] · /zh backend <agy|codex|haiku> · /zh model <id> · /zh mode <ui|placed|rewrite> · /zh reply-en <on|off> · /zh daemon <status|restart|stop>',
  )
  return lines.join('\n')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const ran = await next(e)
    const cfg = await loadConfig($)
    try {
      await $.command.register({
        name: 'zh',
        description:
          'ZH↔EN token-saving bridge: on | off | backend <agy|codex|haiku> | model <id> | mode <ui|placed|rewrite> | daemon <status|restart|stop> | status',
      })
    } catch (error) {
      void $.ui.toast(`zh-en-bridge: /zh unavailable (${String(error)})`)
    }
    // Warm up the persistent agy daemon in the background so first prompt is fast.
    void warmupAgyDaemon($, cfg)
    return ran
  })

  // Input side: translate Chinese user prompt to English before Claude sees it.
  on('prompt.submit', async ($, e, next) => {
    const cfg = await read($, config)
    if (!cfg.enabled) return next(e)
    if (e.origin?.kind === 'plugin') return next(e)
    if (typeof e.text !== 'string' || !shouldTranslateZhToEn(e.text)) return next(e)

    await setBusy($, 'in')
    try {
      const res = await runTranslate($, e.text, 'zh2en', cfg)
      if (!res.ok) {
        void $.ui.toast(`zh-en-bridge 输入翻译失败，已发送原文 (${res.error})`)
        return next(e)
      }

      const finalPrompt = cfg.forceEnglishReply
        ? `${res.text}\n\n(Respond in concise English.)`
        : res.text
      return next({ ...e, text: finalPrompt })
    } finally {
      await setBusy($, null)
    }
  })

  // Output side: inspect model response text blocks (skipping thinking & tool_use blocks).
  on('session.append', { door: 'response' }, async ($, e, next) => {
    const cfg = await read($, config)
    if (!cfg.enabled) return next(e)
    if ((e as { agentId?: unknown }).agentId !== undefined) return next(e)

    const blocks = e.message?.content
    if (!Array.isArray(blocks) || blocks.length === 0) return next(e)

    const eligibleTexts: string[] = []
    for (const block of blocks) {
      if (
        block &&
        typeof block === 'object' &&
        block.type === 'text' &&
        typeof block.text === 'string' &&
        shouldTranslateEnToZh(block.text)
      ) {
        eligibleTexts.push(block.text)
      }
    }

    if (eligibleTexts.length === 0) return next(e)

    if (cfg.mode === 'rewrite') {
      await setBusy($, 'out')
      try {
        const nextBlocks = await Promise.all(
          blocks.map(async block => {
            if (
              !block ||
              typeof block !== 'object' ||
              block.type !== 'text' ||
              typeof block.text !== 'string' ||
              !shouldTranslateEnToZh(block.text)
            ) {
              return block
            }
            const res = await runTranslate($, block.text, 'en2zh', cfg)
            return res.ok ? { ...block, text: res.text } : block
          }),
        )
        return next({
          ...e,
          message: { ...e.message, content: nextBlocks },
        })
      } finally {
        await setBusy($, null)
      }
    }

    const ran = await next(e)
    void translateResponseAsync($, eligibleTexts, cfg)
    return ran
  })

  // Primary display: rewrite AssistantMessage props in-place when supported by surface.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const cfg = await read($, config)
    const tr = await read($, translations)
    if (!cfg.enabled || cfg.mode !== 'ui') return next(e)

    const props = e.props as Record<string, unknown> | undefined
    if (!props || typeof props !== 'object') return next(e)

    if (typeof props.text === 'string') {
      assistantRenderRewritable = true
      const hit = tr.byKey[textKey(props.text)]
      if (hit) {
        return next({ ...e, props: { ...props, text: hit.zh } })
      }
      return next(e)
    }

    if (typeof props.markdown === 'string') {
      assistantRenderRewritable = true
      const hit = tr.byKey[textKey(props.markdown)]
      if (hit) {
        return next({ ...e, props: { ...props, markdown: hit.zh } })
      }
      return next(e)
    }

    if (Array.isArray(props.content)) {
      assistantRenderRewritable = true
      const rewritten = rewriteBlocks(props.content, tr.byKey)
      if (rewritten.changed) {
        return next({ ...e, props: { ...props, content: rewritten.next } })
      }
      return next(e)
    }

    if (Array.isArray(props.blocks)) {
      assistantRenderRewritable = true
      const rewritten = rewriteBlocks(props.blocks, tr.byKey)
      if (rewritten.changed) {
        return next({ ...e, props: { ...props, blocks: rewritten.next } })
      }
      return next(e)
    }

    const msg = props.message as Record<string, unknown> | undefined
    if (msg && typeof msg === 'object' && Array.isArray(msg.content)) {
      assistantRenderRewritable = true
      const rewritten = rewriteBlocks(msg.content, tr.byKey)
      if (rewritten.changed) {
        return next({
          ...e,
          props: { ...props, message: { ...msg, content: rewritten.next } },
        })
      }
    }

    return next(e)
  })

  // Inline card display (for Placed mode or surfaces where AssistantMessage isn't rewritable).
  on('ui.render', { component: 'Placed' }, async ($, e, next) => {
    if (e.props.plugin !== PLUGIN || typeof e.props.id !== 'string') return next(e)
    const tr = await read($, translations)
    const entry = tr.byId[e.props.id]
    if (!entry || entry.dismissed) return next(e)
    return renderTranslationCard($, e, entry)
  })

  // Final fallback band above prompt (only active if neither AssistantMessage nor Placed rendered).
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const tr = await read($, translations)
    if (!tr.bandId) return next(e)
    const entry = tr.byId[tr.bandId]
    if (!entry || entry.dismissed) return next(e)
    return renderTranslationCard($, e, entry)
  })

  // Lightweight live translating hint on the spinner.
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    const st = await read($, status)
    if (!st.busy) return next(e)
    const label = st.busy === 'in' ? ' · 正在将中文译为英文…' : ' · 正在将回复译为中文…'
    const props = e.props as Record<string, unknown>
    const prevSuffix = typeof props.suffix === 'string' ? props.suffix : ''
    return next({
      ...e,
      props: { ...props, suffix: `${prevSuffix}${label}` },
    })
  })

  on('command.run', { command: 'zh' }, async ($, e) => {
    const parts = e.args.trim().split(/\s+/).filter(Boolean)
    const sub = (parts[0] ?? 'status').toLowerCase()
    const arg = parts.slice(1).join(' ').trim()

    if (sub === 'on') {
      const cfg = await saveConfig($, { enabled: true })
      void warmupAgyDaemon($, cfg)
      return { text: `zh-en-bridge enabled (${cfg.backend}/${activeModel(cfg)}, mode=${cfg.mode}).` }
    }

    if (sub === 'off') {
      await saveConfig($, { enabled: false })
      return { text: 'zh-en-bridge disabled. Run /zh on to re-enable.' }
    }

    if (sub === 'backend') {
      const target = arg.toLowerCase()
      if (target !== 'agy' && target !== 'codex' && target !== 'haiku') {
        return { text: 'Usage: /zh backend agy | codex | haiku' }
      }
      const cfg = await saveConfig($, { backend: target })
      if (target === 'agy') void warmupAgyDaemon($, cfg)
      return { text: `Translator backend switched to ${cfg.backend} (model: ${activeModel(cfg)}).` }
    }

    if (sub === 'model') {
      if (!arg) return { text: 'Usage: /zh model <model-id>' }
      const cur = await read($, config)
      const patch: Partial<BridgeConfig> =
        cur.backend === 'codex'
          ? { codexModel: arg }
          : cur.backend === 'haiku'
            ? { haikuModel: arg }
            : { agyModel: arg }
      const cfg = await saveConfig($, patch)
      if (cfg.backend === 'agy') void warmupAgyDaemon($, cfg)
      return { text: `Model for ${cfg.backend} set to ${activeModel(cfg)}.` }
    }

    if (sub === 'mode') {
      const target = arg.toLowerCase()
      if (target !== 'ui' && target !== 'placed' && target !== 'rewrite') {
        return { text: 'Usage: /zh mode ui | placed | rewrite' }
      }
      const cfg = await saveConfig($, { mode: target })
      return { text: `Output display mode set to ${cfg.mode}.` }
    }

    if (sub === 'reply-en') {
      const target = arg.toLowerCase()
      if (target !== 'on' && target !== 'off') {
        return { text: 'Usage: /zh reply-en on | off' }
      }
      await saveConfig($, { forceEnglishReply: target === 'on' })
      return { text: `forceEnglishReply set to ${target}.` }
    }

    if (sub === 'daemon') {
      const action = (arg.toLowerCase() || 'status') as 'status' | 'stop' | 'restart'
      if (action !== 'status' && action !== 'stop' && action !== 'restart') {
        return { text: 'Usage: /zh daemon status | restart | stop' }
      }
      const cfg = await read($, config)
      return { text: await runDaemonControl($, action, cfg) }
    }

    if (sub === 'clear') {
      clearTranslationCache()
      await update($, translations, () => DEFAULT_TRANSLATIONS)
      await safeInvalidate($)
      return { text: 'Cleared translation cache and cards.' }
    }

    const [cfg, st] = await Promise.all([read($, config), read($, status)])
    return { text: formatStatus(cfg, st) }
  })
}
