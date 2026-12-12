/** A user-selected Codex state directory. The default keeps the daemon's existing Codex login. */
export interface CodexProfile {
  id: string
  name: string
  home: string | null
}

export const DEFAULT_CODEX_PROFILE: Readonly<CodexProfile> = Object.freeze({ id: 'default', name: 'Codex', home: null })

/** Named profiles ask Codex to use the credentials associated with the selected directory. */
export const CODEX_PROFILE_AUTH_ENV = ['CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_API_KEY'] as const

/** A provider namespace keeps these meters distinct from configurable Claude Code account IDs. */
export const codexProfileUsageId = (id: string): string => id === DEFAULT_CODEX_PROFILE.id ? '@codex' : `@codex:${id}`
