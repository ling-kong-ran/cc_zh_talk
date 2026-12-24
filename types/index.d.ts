export type TranslatorBackend = 'agy' | 'codex' | 'haiku'

/**
 * Output display mode:
 * - 'ui' (default, Option B): keep transcript in English; rewrite AssistantMessage UI in-place
 *   when supported, otherwise render an inline Placed Chinese card (still keeping history English).
 * - 'placed': keep transcript in English and always show an inline Placed Chinese card.
 * - 'rewrite': rewrite stored assistant text blocks directly in session.append.
 */
export type OutputMode = 'ui' | 'placed' | 'rewrite'

export type BridgeConfig = {
  enabled: boolean
  backend: TranslatorBackend
  agyModel: string
  codexModel: string
  haikuModel: string
  mode: OutputMode
  forceEnglishReply: boolean
}

export type BridgeStatus = {
  busy: 'in' | 'out' | null
  inCount: number
  outCount: number
  lastError: string | null
  lastDurationMs: number | null
}

export type TranslationEntry = {
  id: string
  key: string
  zh: string
  backend: TranslatorBackend
  model: string
  dismissed?: boolean
}

export type TranslationStore = {
  /** Keyed by normalized English text hash for fast AssistantMessage lookup. */
  byKey: Record<string, TranslationEntry>
  /** Keyed by Placed card id (`tr-<n>`) for Placed/AbovePrompt rendering. */
  byId: Record<string, TranslationEntry>
  /** Insertion order of card ids, bounded to avoid unbounded state growth. */
  order: string[]
  /** Fallback card id shown in AbovePrompt when neither AssistantMessage nor Placed renders. */
  bandId: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'zh-en-bridge': {
      config: Shaped<BridgeConfig>
      status: Shaped<BridgeStatus>
      translations: Shaped<TranslationStore>
    }
  }
}
