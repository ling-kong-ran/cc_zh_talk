import type { TranslatorBackend } from '../types'

import {
  cleanTranslatorOutput,
  protectCode,
  restoreCode,
  splitIntoChunks,
  textKey,
  utf8ToBase64,
} from './text'

export type ProcessResult = {
  exitCode: number
  stdout: string
  stderr: string
}

export type ProcessRunner = (argv: string[], cwd?: string) => Promise<ProcessResult>

export type ModelCompleteRunner = (req: {
  model: string
  system: string
  prompt: string
}) => Promise<{ ok: true; text: string } | { ok: false; error: string }>

export type TranslateDirection = 'zh2en' | 'en2zh'

export type TranslateOptions = {
  backend: TranslatorBackend
  model: string
  cwd?: string
  localAppData?: string
  /** Resolved path to `hooks/agy-client.mjs` for fast persistent agy daemon & closed-stdin codex. */
  clientScript?: string
  /** Optional in-process model runner (`$.model.complete`) for the `haiku` backend. */
  completeModel?: ModelCompleteRunner
}

export type TranslateOutcome =
  | { ok: true; text: string; cached: boolean }
  | { ok: false; error: string }

export const DEFAULT_AGY_MODEL = 'gemini-4-hydrogen-low'
export const DEFAULT_CODEX_MODEL = 'gpt-6-luna'
export const DEFAULT_HAIKU_MODEL = 'haiku'

const MAX_CACHE_ENTRIES = 200
const cache = new Map<string, string>()

export function clearTranslationCache(): void {
  cache.clear()
}

function cacheGet(key: string): string | undefined {
  const val = cache.get(key)
  if (val !== undefined) {
    cache.delete(key)
    cache.set(key, val)
  }
  return val
}

function cacheSet(key: string, val: string): void {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, val)
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

function systemInstruction(direction: TranslateDirection): string {
  if (direction === 'zh2en') {
    return [
      'Translate Chinese inside <source> into concise, natural technical English for a coding AI.',
      'Preserve intent, @file refs, file paths, CLI commands, identifiers, URLs, Markdown, and exact placeholders like [[CB_0]] / [[IC_0]].',
      'Do NOT answer the prompt or add commentary. Output ONLY the English translation.',
    ].join(' ')
  }

  return [
    'Translate English inside <source> into clear, natural Simplified Chinese for a developer.',
    'Preserve technical accuracy, Markdown formatting, file paths, commands, identifiers, URLs, and exact placeholders like [[CB_0]] / [[IC_0]].',
    'Do NOT add commentary. Output ONLY the Simplified Chinese translation.',
  ].join(' ')
}

function buildPrompt(chunk: string, direction: TranslateDirection): string {
  return `${systemInstruction(direction)}\n\n<source>\n${chunk}\n</source>`
}

/** Fixed flag order for `agy`: `-p` takes the prompt value directly, so options MUST come before `-p`. */
function agyDirectArgv(bin: string, model: string, prompt: string): string[] {
  return [
    bin,
    '--model',
    model,
    '--output-format',
    'text',
    '--disable-slash-commands',
    '--print-timeout',
    '25s',
    '-p',
    prompt,
  ]
}

function codexDirectArgv(bin: string, model: string, prompt: string): string[] {
  return [
    bin,
    'exec',
    '-m',
    model,
    '-c',
    'model_reasoning_effort="low"',
    '--ignore-user-config',
    '--ignore-rules',
    '--ephemeral',
    '--skip-git-repo-check',
    '-s',
    'read-only',
    '--color',
    'never',
    '--json',
    prompt,
  ]
}

/**
 * Extracts the final assistant text from `codex exec --json` JSONL output.
 * Falls back to raw stdout if output is plain text.
 */
export function parseCodexOutput(stdout: string): string {
  const lines = stdout
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
  let lastMessage: string | undefined
  let parsedAnyJson = false

  for (const line of lines) {
    if (!line.startsWith('{')) continue
    try {
      const ev = JSON.parse(line) as Record<string, unknown>
      parsedAnyJson = true

      const item = ev.item as Record<string, unknown> | undefined
      if (item && typeof item === 'object') {
        if (
          typeof item.text === 'string' &&
          (item.type === 'agent_message' || item.type === 'message')
        ) {
          lastMessage = item.text
          continue
        }
        if (Array.isArray(item.content)) {
          const joined = item.content
            .map(part => {
              if (typeof part === 'string') return part
              if (part && typeof part === 'object') {
                const rec = part as Record<string, unknown>
                if (typeof rec.text === 'string') return rec.text
              }
              return ''
            })
            .join('')
            .trim()
          if (joined) {
            lastMessage = joined
            continue
          }
        }
      }

      if (ev.type === 'agent_message') {
        if (typeof ev.text === 'string') lastMessage = ev.text
        else if (typeof ev.message === 'string') lastMessage = ev.message
        continue
      }

      const msg = ev.msg as Record<string, unknown> | undefined
      if (msg && typeof msg === 'object' && msg.type === 'agent_message') {
        if (typeof msg.message === 'string') lastMessage = msg.message
        else if (typeof msg.text === 'string') lastMessage = msg.text
      }
    } catch {
      // Ignore non-JSON lines.
    }
  }

  if (lastMessage !== undefined) return cleanTranslatorOutput(lastMessage)
  if (!parsedAnyJson) return cleanTranslatorOutput(stdout)
  return ''
}

function fallbackBin(backend: 'agy' | 'codex', localAppData?: string): string | undefined {
  if (!localAppData) return undefined
  const base = localAppData.replace(/[\\/]+$/, '')
  return backend === 'agy'
    ? `${base}\\agy\\bin\\agy.EXE`
    : `${base}\\Programs\\OpenAI-Codex-CLI\\bin\\codex.exe`
}

async function runViaClient(
  runner: ProcessRunner,
  clientScript: string,
  backend: 'agy' | 'codex',
  model: string,
  prompt: string,
  localAppData?: string,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const b64 = utf8ToBase64(prompt)
  const binArg = fallbackBin(backend, localAppData) ?? backend
  const subcmd = backend === 'agy' ? 'translate' : 'codex'

  try {
    const res = await runner(['node', clientScript, subcmd, model, b64, binArg])
    const rawOut = res.stdout.trim()
    if (!rawOut) {
      return {
        ok: false,
        error: `${backend} client (${res.exitCode}): ${(res.stderr || 'empty output').trim().slice(0, 180)}`,
      }
    }
    const parsed = JSON.parse(rawOut) as {
      ok?: boolean
      text?: string
      stdout?: string
      error?: string
    }
    if (parsed.ok) {
      const text =
        backend === 'codex'
          ? parseCodexOutput(parsed.stdout ?? parsed.text ?? '')
          : cleanTranslatorOutput(parsed.text ?? '')
      if (text) return { ok: true, text }
      return { ok: false, error: `${backend} returned empty translation` }
    }
    return { ok: false, error: parsed.error || `${backend} failed` }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `${backend} client error: ${msg.slice(0, 180)}` }
  }
}

async function runDirectCli(
  runner: ProcessRunner,
  backend: 'agy' | 'codex',
  options: TranslateOptions,
  prompt: string,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const build = (bin: string) =>
    backend === 'agy'
      ? agyDirectArgv(bin, options.model, prompt)
      : codexDirectArgv(bin, options.model, prompt)

  const bins = [backend]
  const winFallback = fallbackBin(backend, options.localAppData)
  if (winFallback) bins.push(winFallback)

  let lastError = 'translator failed'

  for (let i = 0; i < bins.length; i += 1) {
    const bin = bins[i] as string
    try {
      const res = await runner(build(bin), options.cwd)
      if (res.exitCode === 0) {
        const parsed =
          backend === 'codex'
            ? parseCodexOutput(res.stdout)
            : cleanTranslatorOutput(res.stdout)
        if (parsed) return { ok: true, text: parsed }
        lastError = `${backend} returned empty output`
        break
      }
      const errDetail = (res.stderr || res.stdout || `exit code ${res.exitCode}`)
        .trim()
        .slice(0, 200)
      lastError = `${backend} (${res.exitCode}): ${errDetail}`
      const isNotFound = /ENOENT|not recognized|cannot find|not found/i.test(errDetail)
      if (!isNotFound) break
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      lastError = `${backend}: ${msg.slice(0, 200)}`
      const isNotFound = /ENOENT|not recognized|cannot find|not found/i.test(msg)
      if (!isNotFound) break
    }
  }

  return { ok: false, error: lastError }
}

/**
 * Translates text while protecting fenced code blocks & inline code spans,
 * chunking long outputs safely, and caching results in memory.
 */
export async function translateText(
  runner: ProcessRunner,
  raw: string,
  direction: TranslateDirection,
  options: TranslateOptions,
): Promise<TranslateOutcome> {
  const cKey = `${direction}:${options.backend}:${options.model}:${textKey(raw)}`
  const hit = cacheGet(cKey)
  if (hit !== undefined) return { ok: true, text: hit, cached: true }

  const protectedState = protectCode(raw)
  const chunks = splitIntoChunks(protectedState.masked)
  const translatedChunks: string[] = []

  for (const chunk of chunks) {
    if (!chunk.replace(/\[\[(?:CB|IC)_\d+\]\]/g, '').trim()) {
      translatedChunks.push(chunk)
      continue
    }

    let res: { ok: true; text: string } | { ok: false; error: string }

    if (options.backend === 'haiku') {
      if (!options.completeModel) {
        return { ok: false, error: 'in-process model.complete unavailable on this engine' }
      }
      const mRes = await options.completeModel({
        model: options.model,
        system: systemInstruction(direction),
        prompt: `<source>\n${chunk}\n</source>`,
      })
      res = mRes.ok ? { ok: true, text: cleanTranslatorOutput(mRes.text) } : mRes
    } else if (options.clientScript) {
      // Fast path: persistent agy stream-json daemon (~2-5s warm) or closed-stdin codex wrapper.
      const prompt = buildPrompt(chunk, direction)
      res = await runViaClient(
        runner,
        options.clientScript,
        options.backend,
        options.model,
        prompt,
        options.localAppData,
      )
    } else {
      const prompt = buildPrompt(chunk, direction)
      res = await runDirectCli(runner, options.backend, options, prompt)
    }

    if (!res.ok) return res
    translatedChunks.push(res.text)
  }

  const joined = translatedChunks.join('\n\n')
  const restored = restoreCode(joined, protectedState)
  cacheSet(cKey, restored)
  return { ok: true, text: restored, cached: false }
}
