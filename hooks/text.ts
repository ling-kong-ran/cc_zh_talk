/**
 * Text utilities: language heuristics, code protection, chunking, and stable hashing.
 * Pure TypeScript with no Claude runtime handle dependencies.
 */

const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/g
const LATIN_RE = /[A-Za-z]/g
const URL_RE = /https?:\/\/\S+/g
const WIN_PATH_RE = /[A-Za-z]:\\[^\s"'`]+/g
const UNIX_PATH_RE = /(?:^|[\s(])\/(?:[\w.-]+\/)+[\w.-]*/g

const FENCED_CODE_RE = /(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2(?=\n|$)/g
const INLINE_CODE_RE = /`[^`\n]+`/g

export type ProtectedText = {
  masked: string
  fenced: string[]
  inline: string[]
}

/**
 * Replaces fenced code blocks and inline code spans with deterministic placeholders
 * so the translation model cannot corrupt code, commands, or identifiers.
 */
export function protectCode(input: string): ProtectedText {
  const fenced: string[] = []
  const inline: string[] = []

  const afterFenced = input.replace(FENCED_CODE_RE, (match, lead: string) => {
    const body = lead ? match.slice(lead.length) : match
    const idx = fenced.length
    fenced.push(body)
    return `${lead}[[CB_${idx}]]`
  })

  const masked = afterFenced.replace(INLINE_CODE_RE, match => {
    const idx = inline.length
    inline.push(match)
    return `[[IC_${idx}]]`
  })

  return { masked, fenced, inline }
}

/**
 * Restores previously masked code blocks and inline code spans.
 * If a translator accidentally dropped a fenced block placeholder, appends the
 * missing fenced block at the end so code is never silently lost.
 */
export function restoreCode(translated: string, state: ProtectedText): string {
  const seenFenced = new Set<number>()

  let out = translated.replace(/\[\[\s*IC_(\d+)\s*\]\]/g, (raw, n: string) => {
    const idx = Number(n)
    return idx >= 0 && idx < state.inline.length ? (state.inline[idx] as string) : raw
  })

  out = out.replace(/\[\[\s*CB_(\d+)\s*\]\]/g, (raw, n: string) => {
    const idx = Number(n)
    if (idx >= 0 && idx < state.fenced.length) {
      seenFenced.add(idx)
      return state.fenced[idx] as string
    }
    return raw
  })

  if (seenFenced.size < state.fenced.length) {
    const missing: string[] = []
    for (let i = 0; i < state.fenced.length; i += 1) {
      if (!seenFenced.has(i)) missing.push(state.fenced[i] as string)
    }
    if (missing.length > 0) {
      out = `${out.trimEnd()}\n\n${missing.join('\n\n')}`
    }
  }

  return out
}

function stripNonProse(input: string): string {
  const { masked } = protectCode(input)
  return masked
    .replace(/\[\[(?:CB|IC)_\d+\]\]/g, ' ')
    .replace(URL_RE, ' ')
    .replace(WIN_PATH_RE, ' ')
    .replace(UNIX_PATH_RE, ' ')
    .trim()
}

/** True when a user prompt contains Chinese natural language worth translating to English. */
export function shouldTranslateZhToEn(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  // Skip slash commands and direct shell escapes.
  if (trimmed.startsWith('/') || trimmed.startsWith('!')) return false

  const prose = stripNonProse(trimmed)
  if (!prose) return false
  const cjk = prose.match(CJK_RE)
  return cjk !== null && cjk.length > 0
}

/**
 * True when an assistant text block contains English prose that should be translated to Chinese.
 * Skips pure code, very short tokens, or text that is already predominantly Chinese.
 */
export function shouldTranslateEnToZh(raw: string): boolean {
  const prose = stripNonProse(raw)
  if (prose.length < 4) return false

  const latinCount = prose.match(LATIN_RE)?.length ?? 0
  if (latinCount < 6) return false

  const cjkCount = prose.match(CJK_RE)?.length ?? 0
  // If already heavily Chinese (CJK characters are denser than Latin letters), skip.
  if (cjkCount > 0 && cjkCount * 2.5 >= latinCount) return false

  return true
}

/**
 * Splits long masked text into chunks safe for Windows CreateProcess argv limits
 * while preserving paragraph structure.
 */
export function splitIntoChunks(text: string, maxChars = 5500): string[] {
  if (text.length <= maxChars) return [text]

  const paragraphs = text.split(/(\n{2,})/)
  const chunks: string[] = []
  let current = ''

  for (const part of paragraphs) {
    if (current.length + part.length <= maxChars) {
      current += part
      continue
    }

    if (current.trim().length > 0) {
      chunks.push(current)
      current = ''
    }

    if (part.length <= maxChars) {
      current = part
      continue
    }

    // Fallback: split oversized single paragraph by lines, then by length.
    const lines = part.split('\n')
    for (const line of lines) {
      const piece = current ? `\n${line}` : line
      if (current.length + piece.length <= maxChars) {
        current += piece
      } else {
        if (current) chunks.push(current)
        if (line.length <= maxChars) {
          current = line
        } else {
          for (let i = 0; i < line.length; i += maxChars) {
            chunks.push(line.slice(i, i + maxChars))
          }
          current = ''
        }
      }
    }
  }

  if (current.trim().length > 0) chunks.push(current)
  return chunks.length > 0 ? chunks : [text]
}

/** Deterministic FNV-1a 64-bit-like dual-32-bit key for lookup between session.append and ui.render. */
export function textKey(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n').trim()
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= ch ^ (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${normalized.length}:${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}`
}

/** Normalizes and strips accidental translator wrapper tags/fences. */
export function cleanTranslatorOutput(raw: string): string {
  let text = raw.replace(/\r\n/g, '\n').trim()

  const tagMatch = text.match(/^<translation>\s*([\s\S]*?)\s*<\/translation>$/i)
  if (tagMatch?.[1] !== undefined) {
    text = tagMatch[1].trim()
  }

  return text
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Pure-JS UTF-8 to Base64 encoder (avoids depending on Node's Buffer global inside mod sandbox). */
export function utf8ToBase64(str: string): string {
  const bytes: number[] = []
  for (let i = 0; i < str.length; i += 1) {
    let cp = str.charCodeAt(i)
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00)
        i += 1
      }
    }
    if (cp < 0x80) {
      bytes.push(cp)
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f))
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      )
    }
  }

  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] as number
    const b1 = i + 1 < bytes.length ? (bytes[i + 1] as number) : 0
    const b2 = i + 2 < bytes.length ? (bytes[i + 2] as number) : 0
    out += B64_ALPHABET[b0 >> 2]
    out += B64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)]
    out += i + 1 < bytes.length ? B64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : '='
    out += i + 2 < bytes.length ? B64_ALPHABET[b2 & 63] : '='
  }
  return out
}
