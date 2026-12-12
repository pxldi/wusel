import type { Session } from './protocol.ts'

type CodexSession = Pick<Session, 'agent' | 'agentId' | 'codexProfile' | 'kind' | 'manager' | 'parent' | 'running'>

/** Desktop links use the default Codex home. Only hand off a stopped session with no LARP role. */
export function codexDesktopLink(session: CodexSession): string | null {
  const thread = session.agentId
  if (session.agent !== 'codex' || session.running || session.parent || session.kind === 'helper'
    || session.manager || session.codexProfile?.home || !thread || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(thread)) return null
  return `codex://threads/${thread}`
}
