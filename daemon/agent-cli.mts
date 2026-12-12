// What the daemon needs from an agent to run a session with it: how to start and resume it, where
// its transcript is and how to read it, what its status line and hooks say, and how its screen shows a prompt.
// Claude Code and Antigravity launch terminal processes. Codex uses the SDK.
import type { AgentKind } from '../shared/agent-kind.mts'
import type { HelperMode } from '../shared/helpers.mts'
import type { AgentCalls } from '../shared/pending.mts'
import type { CodexApproval, CodexBackgroundTerminal, CodexChildAction, CodexDecision, Session, Status, TranscriptItem } from '../shared/protocol.ts'
import type { ScreenState } from '../shared/screen.mts'
import type { LineParser } from './transcript.mts'

/** A process to spawn in the session's pty. */
export interface TerminalLaunch {
  command: string
  args: string[]
  /** Added to the session's clean environment. */
  env: Record<string, string>
}

/** Session I/O shared by terminal agents and SDK-backed agents. */
export interface SessionProcess {
  onData(listener: (text: string) => void): unknown
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): unknown
  write(text: string): void
  resize(cols: number, rows: number): void
  kill(): void
  submit?(text: string, images?: string[]): void
  sendMessage?(text: string, images: string[], queue: boolean): Promise<void>
  interrupt?(): void
  compact?(): boolean
  approve?(id: string, decision: CodexDecision): boolean
  startBackground?(command: string): Promise<void>
  stopBackground?(itemId: string, processId: string): Promise<boolean>
  controlChild?(id: string, turnId: string, action: CodexChildAction): Promise<boolean>
}

export type Launch = TerminalLaunch | {
  open(env: Record<string, string>, events: {
    state(state: string, wake?: boolean): void
    thread(id: string): void
    approval?(approval: CodexApproval | null): void
    live?(live: NonNullable<Session['live']>): void
    background?(terminals: CodexBackgroundTerminal[]): void
    agents?(count: number, codexTurns: Record<string, string>): void
  }): SessionProcess
}

/** What a status line update says, in LARP's terms. */
export interface LineInfo {
  live: NonNullable<Session['live']> | null
  /** The folder it works in now, when the status line says. */
  cwd: string | null
  /** The CLI's own conversation id, when it picks it itself (agy) and has one. */
  agentId?: string | null
  /** agy: agent_state and tool_confirmation_pending, for the status. */
  state?: string | null
  pending?: boolean
}

/** What one line of the session's hook file says. */
export interface HookInfo {
  /** Transcript items it stands for (the task list comes live from these). */
  items?: TranscriptItem[]
  /** The conversation id, from the session's own SessionStart. */
  agentId?: string
  /** A subagent's conversation started. */
  child?: string
  /** A turn ended somewhere in the session's tree: true when nothing of it runs any more (agy's fullyIdle). */
  idle?: boolean
}

/** Everything the process has shown so far that bears on its status (agy). */
export interface Signals {
  /** The status line's agent_state, and whether a tool waits for confirmation. */
  state: string | null
  pending: boolean
  /** The last OSC 9 notification: a tool or question waits, or the turn is over. */
  osc: 'attention' | 'ready' | null
  /** A prompt card is on the screen. */
  prompt: boolean
  /** Subagents still at work. */
  children: number
  /** The conversation exists (it had its first prompt). */
  started: boolean
}

/**
 * What a session's kind adds to its process (leads and helpers), on every start and every resume:
 * Claude Code renders an appended prompt again from the flags after a compaction.
 */
export interface Role {
  /** The role's prompt: a file for --append-system-prompt-file (claude), the text before the first prompt (agy). */
  prompt: { file: string; text: string } | null
  /** Folders the session may use besides its own (the crew's notes folder): --settings for claude, --add-dir for agy. */
  addDirs: string[]
  /** Hook commands: gate checks before Bash (helpers), compaction brief and roster (leads), text added to a turn (the manager's soul). */
  hooks: { gate?: string; preCompact?: string; afterCompact?: string; promptSubmit?: string }
  /** Auto-compact window instead of the daemon's; null: the daemon's. */
  window: number | null
  /** The permission mode it starts and resumes in (helpers; see HelperMode). */
  mode?: HelperMode | null
  /** The manager: model and effort on every start and resume, its built-in tools (none: []) and tools that never ask. */
  model?: string | null
  effort?: string | null
  tools?: string[] | null
  allowedTools?: string[] | null
  /** Only the MCP servers of --mcp-config (LARP's), none of the user's own. */
  strictMcp?: boolean
}

export interface AgentCli {
  readonly kind: AgentKind
  /** A new session. Writes what this one process needs (settings, hook folder) first. */
  start(s: Session, o: { model: string | null; effort: string | null; role?: Role | null }): Promise<Launch>
  /** The same conversation again; null when there is none to go back to (start anew). */
  resume(s: Session, role?: Role | null): Promise<Launch | null>
  /** The session's transcript file; null while the CLI has not made one (agy before its first prompt). */
  transcriptPath(s: Session): string | null
  /** A fresh parser for one pass over one transcript. */
  parser(o?: { sidechain?: boolean }): LineParser
  /** The start of the last answer (cheap: reads the tail). `raw`: that many characters as written. */
  lastReply(s: Session, raw?: number): Promise<Session['last']>
  /** Subagents at work, from their files; null when the CLI reports them otherwise (hooks). */
  runningAgents(s: Session): Promise<number | null>
  /** Subagents as `agent` items, followed live. */
  followAgents(s: Session, onItems: (items: TranscriptItem[]) => void): () => void
  /** One subagent's own transcript, when the CLI keeps one LARP can show. */
  agentFile(s: Session, agentId: string): string | null
  /** The end of each subagent's transcript at work, to find the call one of them asks permission for. */
  agentTails?(s: Session): Promise<AgentCalls[]>
  readScreen(lines: string[]): ScreenState
  /** One status line update (the JSON the status line command saved). */
  readLine(json: unknown, s: Session): LineInfo
  /** The file the session's hooks append to, one JSON line per call. */
  hookFile(s: Session): string
  readHook(line: string): HookInfo
  /** The status from what the process shows; undefined when its hooks write the status file themselves. */
  status?(sig: Signals, current: Status): Status | null
  /** OSC 9 text as a signal (agy's notifications). */
  osc?(text: string): Signals['osc']
  /** Files and folders of the session to remove with it. */
  files(s: Session): string[]
}
