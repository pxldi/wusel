// The agents LARP can run a session with, and which features each one has.
// Shared by the daemon and the app: the app hides or marks what a session's CLI cannot do.

export type AgentKind = 'claude' | 'agy' | 'codex'

export const AGENT_KINDS: AgentKind[] = ['claude', 'agy', 'codex']

/**
 * Sessions from before agents were a choice have no `agent`: they all ran Claude Code. Tabs without a
 * session (board, ticket) pass nothing and count as Claude, which shows no agent tag.
 */
export const agentOf = (s?: { agent?: AgentKind | null } | null): AgentKind => s?.agent ?? 'claude'

export const isAgentKind = (v: unknown): v is AgentKind => v === 'claude' || v === 'agy' || v === 'codex'

export const AGENT_NAMES: Record<AgentKind, string> = { claude: 'Claude Code', agy: 'Antigravity', codex: 'Codex' }
/** The short name in running text ("Message Claude …"). `agy` is only the internal id, never shown. */
export const AGENT_SHORT: Record<AgentKind, string> = { claude: 'Claude', agy: AGENT_NAMES.agy, codex: AGENT_NAMES.codex }

export interface Features {
  /** Accounts from config.json (Claude config dirs); agy runs on its own login. */
  accounts: boolean
  /** Model and effort switched in the running session (/model, /effort). */
  modelMenu: boolean
  /** /compact from the context menu. */
  compact: boolean
  /** LARP's auto-compact window (a Claude Code setting) and the cost line next to it. */
  autoCompact: boolean
  /** Remote Control link to claude.ai. */
  remoteControl: boolean
  /** Slash command completion from the user's and the repo's skills. */
  slashCommands: boolean
  /** Subagents as cards with their own conversation. */
  subagentCards: boolean
  /** The plan usage meter in the sidebar. */
  usageMeter: boolean
  /** Turn time and cost under a turn. */
  turnStats: boolean
  /** "Run in background" on a running command or subagent (Ctrl+B in Claude Code). agy has the key for shell
   * commands, but how its transcript records the move is not known, so it stays off there. */
  runInBackground: boolean
}

export const FEATURES: Record<AgentKind, Features> = {
  claude: {
    accounts: true,
    modelMenu: true,
    compact: true,
    autoCompact: true,
    remoteControl: true,
    slashCommands: true,
    subagentCards: true,
    usageMeter: true,
    turnStats: true,
    runInBackground: true
  },
  agy: {
    accounts: false,
    modelMenu: true,
    compact: true,
    autoCompact: false,
    remoteControl: false,
    slashCommands: true,
    subagentCards: true,
    usageMeter: true,
    turnStats: false,
    runInBackground: false
  },
  codex: {
    accounts: false,
    modelMenu: true,
    compact: false,
    autoCompact: false,
    remoteControl: false,
    slashCommands: false,
    subagentCards: false,
    usageMeter: false,
    turnStats: true,
    runInBackground: false
  }
}

/** Agent-specific behavior and feature limits shown in the app. */
export const UNSUPPORTED: Record<AgentKind, string[]> = {
  claude: [],
  codex: ['Uses workspace-write permissions and shows approvals in the chat'],
  agy: [
    'A model or effort switch also becomes Antigravity’s default for new sessions (Antigravity saves /model)',
    'No Remote Control',
    'No auto-compact window and no cost (/compact works)',
    'No turn time under a turn',
    'Accounts: runs on Antigravity’s own login',
    'The LARP tools (MCP) work from the second message on; Antigravity loads them after the first turn'
  ]
}
