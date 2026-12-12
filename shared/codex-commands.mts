import type { Session } from './protocol.ts'

/** Standalone commands have an App Server sandbox, but have no Codex turn to apply a helper's gate hooks to. */
export function canStartCodexCommand(session: Pick<Session, 'agent' | 'archived' | 'kind' | 'manager' | 'parent' | 'running'>, windows: boolean): boolean {
  // The pinned App Server cannot stop a command/exec process in the Windows sandbox.
  return !windows && session.agent === 'codex' && session.running && !session.archived
    && !session.parent && session.kind !== 'helper' && !session.manager
}
