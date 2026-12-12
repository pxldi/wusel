// What clients (the CLI, jiradash) and the daemon say to each other over the unix socket.
//
// HTTP   GET    /sessions                 -> Session[]
//        POST   /sessions                 StartRequest -> Session (started), or HeldStart (`ask`, the brief leaves questions open)
//        POST   /sessions/check           StartRequest -> CheckResult   (the brief read before a start, shared/clarify.mts)
//        POST   /sessions/:id/resume      {cols?, rows?} -> Session
//        POST   /sessions/:id/kill        -> {}
//        POST   /sessions/:id/restart     -> Session   (the CLI again, resumed: settings apply, conversation stays)
//        GET    /agents                   -> AgentInfo[]   (the CLIs a session can run, and whether they are installed)
//        GET    /agents/agy/usage         -> AccountUsage | null   (Antigravity's quota from `agy usage`; null: not installed)
//        GET    /quest-mcp            -> {connection}   (QUEST's tools for sessions: {url, via} or null)
//        PUT    /quest-mcp            {url, grant, tokens} | {url, token} -> {connection}
//        DELETE /quest-mcp            -> {connection: null}   (ends the login)
//        GET    /quest-mcp/tools      -> {tools}   POST /quest-mcp/call {name, arguments} -> MCP result
//        GET    /version                  -> {version, startedAt}   (the install it runs from)
//        GET    /config                   -> DaemonConfig
//        PATCH  /config                   {autoCompactWindow?, model?, effort?, agyModel?, accounts?, helperMode?, sharedGates?, approve?, autoTitles?, voice?, manager?, modelChoice?} -> DaemonConfig
//        GET    /models                   -> ModelStats   (the model choice's history: per label, recent per model)
//        POST   /sessions/:id/escalate    {action: apply|dismiss|undo} -> Session   (the app: its escalation card)
//        /manager/...                      the manager session's routes, see daemon/manager.mts
//        /review/...                       the review queue and the end-of-day report, see daemon/review-queue.mts
//        GET    /accounts?dir=&key=&parent=&model=  -> AccountChoice   (the accounts, the one a start there would get,
//                                         and the one with the most headroom on its plan limits)
//        PUT    /usage                    {list: AccountUsage[]} -> {}   (the app's meters with forecasts, daemon/usage.mts)
//        GET    /usage                    -> AccountUsage[]   (what the app sent last)
//        GET    /usage/report?account=    -> {report, text}   (the `usage` MCP tool: names, limits, forecasts, best, spend today; shared/usage-report.mts)
//        POST   /sessions/:id/send        {text} -> {}   (typed in and sent, as at the prompt)
//        GET    /sessions/:id/voice       -> VoiceCheck   (whether the chat view shows the mic, and why it is off)
//        POST   /sessions/:id/voice       {action: start|keep|stop|cancel} -> {text}   (dictation, see daemon/voice.mts)
//        PATCH  /sessions/:id             {name?, key?, archived?, helpers?, project?} -> Session   (helpers: archive its helpers too;
//                                         project: a project id, null for "Other", or "auto" to let its folders decide)
//        GET    /projects                 -> Project[]   (shared/projects.mts; ~/.config/larp/projects.json)
//        POST   /projects                 {name, color?, folders?} -> Project
//        PATCH  /projects/:id             {name?, color?, folders?, collapsed?} -> Project
//        POST   /projects/order           {ids} -> Project[]   (the sidebar order, first to last)
//        DELETE /projects/:id             -> {}   (its sessions go back to their folders' project, or Other)
//        POST   /sessions/:id/review-blocks   -> {open, empty}   (the app only: /permissions on its "Recently blocked" tab)
//        POST   /sessions/:id/archive-helpers  -> Session[]   (its helpers that are done: archived)
//        POST   /sessions/:id/archive-self     -> Session   (only the session itself: archived once its turn ends)
//        POST   /sessions/:id/rename   {name} -> Session   (the session itself or its lead: rename_session)
//        GET    /search?q=                -> SearchHit[]   (prompts and answers in all transcripts)
//        DELETE /sessions/:id[?worktree=1] -> {}   (also removes the session's own worktree, if clean)
//        POST   /sessions/:id/tool/:name  {args} -> result   (the session itself only: attach_result, open_view,
//                                         propose_session, notify; see daemon/session-tools.mts)
//        GET    /sessions/:id/results     -> (Result & {gone})[]   DELETE /sessions/:id/results/:rid   (the app)
//        DELETE /sessions/:id/proposals/:pid   (the app: dismiss)
// WS     /sessions/:id/attach?cols&rows   server: terminal output as text frames (first the scrollback)
//                                         client: JSON ClientFrame
// WS     /events                          server: JSON DaemonEvent
// WS     /sessions/:id/transcript         server: JSON TranscriptItem[] batches (first everything so far)
// WS     /sessions/:id/agents/:agentId/transcript   the same for one subagent

import type { Account } from './accounts.mts'
import type { CodexProfile } from './codex-profiles.mts'
import type { BestAccount } from './usage-forecast.mts'
import type { AgentKind } from './agent-kind.mts'
import type { NameFrom } from './auto-title.mts'
import type { NoWorktree } from './branch.mts'
import type { Approval, Gate, GateEvent, HelperMode, Kind, RepoRules, SharedGates } from './helpers.mts'
import type { PendingArchive } from './self-archive.mts'
import type { Proposal, Result, SessionToolEvent } from './session-tools.mts'
import type { ManagerConfig, Stuck } from './manager.mts'
import type { Project } from './projects.mts'
import type { Task } from './tasks.mts'
import type { PromptKind } from './prompt-kind.mts'
import type { AutoBadge } from './manager-auto.mts'
import type { Escalation, ModelChoiceConfig, ModelPick } from './model-choice.mts'
import type { Question } from './clarify.mts'

/** working: Claude is busy. attention: it needs me (permission, question). waiting: turn done, my move. */
export type Status = 'new' | 'working' | 'attention' | 'waiting'

export type CodexDecision = 'accept' | 'decline'
export interface CodexBackgroundTerminal {
  itemId: string
  processId: string
  command: string
  cwd: string
  seenAt: number
  /** Explicit LARP commands retain their result while this session runs. */
  outcome?: { at: number; status: 'ok' | 'failed' | 'stopped'; exit: number | null; text: string }
}

export type CodexChildAction = { type: 'message'; text: string; images: string[] } | { type: 'stop' }

export interface CodexApproval {
  id: string
  title: string
  detail: string
  cwd: string | null
  reason: string | null
}

export interface Session {
  id: string
  /** Named Codex account and canonical state directory at the time this session started. */
  codexProfile?: CodexProfile
  /** Free label, e.g. a ticket key; several sessions may share one. */
  key: string | null
  name: string
  /**
   * Where `name` came from: the user (the form, a rename, a lead's start_helper or rename_session, a ticket key),
   * an automatic title, or the fallback (the prompt's first words, the folder). Only a fallback gets an automatic
   * title (shared/auto-title.mts). Missing on sessions from before: they keep their name.
   */
  nameFrom?: NameFrom
  /** When LARP asked for an automatic title (once per session, also across restarts). */
  titleAsked?: string | null
  dir: string
  prompt: string | null
  createdAt: string
  /** When I last wrote to it or it last finished a turn (shared/session-order.mts): the session list's default order. */
  activeAt?: string | null
  status: Status
  statusAt: string | null
  /** A claude process is alive for it (else it can be resumed). */
  running: boolean
  /** Remote Control name, when the session can be reached from claude.ai / the Claude app. */
  remote: string | null
  /** Its claude process started with voice dictation (Settings, read at every start and resume). */
  voice?: boolean
  /** The git worktree it works in, when it got one for its ticket. */
  worktree?: Worktree | null
  /** It asked for a ticket worktree but runs in its folder: an hg repo or no repository (see shared/branch.mts). */
  noWorktree?: NoWorktree | null
  /**
   * What it waits for right now (permission, question), read from its screen. `from`: the agent that asks, as
   * Claude Code names it. `blocks`: when Claude Code refuses the request itself if nobody answers (epoch ms;
   * `about` when the screen gave it in rounded minutes).
   */
  ask?: {
    title: string | null
    question: string | null
    detail: string | null
    from?: string | null
    blocks?: { at: number; about: boolean } | null
    /** The command the prompt is about, whole, from the transcript (the screen may hold only its end). */
    call?: { description: string | null; command: string; agent: string | null } | null
    /** What it asks for (shared/prompt-kind.mts); only a `question` may ever be answered by the manager's Auto level. */
    kind?: PromptKind
    /** A question's choices as Claude Code draws them, and whether several can be ticked. */
    options?: string[] | null
    multi?: boolean
  } | null
  /** A pending approval from the connected Codex App Server. */
  codexApproval?: CodexApproval | null
  /** Native Codex child turns observed on this session's active App Server connection. */
  codexChildTurns?: Record<string, string>
  /** Live background processes from the same Codex App Server connection. */
  codexBackground?: CodexBackgroundTerminal[]
  /** Put away: not in the main list (stopped when archived). */
  archived?: boolean
  /** When it was archived; cleared when it is unarchived. A topic group shows it as done for a while (shared/groups.mts). */
  archivedAt?: string | null
  /** The session asked to be archived (archive_self): LARP archives it once this turn ends (shared/self-archive.mts). */
  archiveAfterTurn?: PendingArchive | null
  /** When the session was archived at its own request; cleared when it is unarchived. */
  archivedBySelf?: string | null
  /** What Claude Code itself says right now (from its status line): model, effort, context. */
  live?: { model: string; modelName: string; effort: string | null; context: number; window: number } | null
  /** Subagents of this session still at work. */
  agents?: number
  /**
   * Its turn ended, but work it started will come back to it on its own: helpers still at work (or whose report is
   * on its way) and background agents that report back. Set by the daemon while the status is `waiting` (see
   * shared/waiting.mts); null otherwise.
   */
  waitsOn?: WaitsOn | null
  /**
   * Commands it left running in the background. They do not hold "your turn" back, since nobody can tell a dev
   * server from a test run, so the dot and its label name them next to it (shared/held.mts backgroundOf).
   */
  bgCommands?: number
  /**
   * The turn under way, or the last one, was started by a background event (a Monitor event, a finished background
   * command or agent, a scheduled wake-up) while no prompt of the user's waited for an answer. Its end rings no
   * "your turn" and does not move the row (see shared/turn-origin.mts). Claude Code sessions only.
   */
  wake?: boolean
  /** The session that started this one through the LARP MCP server (a lead and its helpers). */
  parent?: string | null
  /** Auto-compact window this claude process was started with (tokens), null = Claude Code's default. */
  compactAt?: number | null
  /** The start of Claude's last answer, or its recap when that is newer. */
  last?: { text: string; at: string; recap?: boolean } | null
  /** Claude's task list, live while the daemon runs the session (null when it keeps none). */
  tasks?: Task[] | null
  /** The account (config.json `accounts[].id`) it runs on; missing on sessions from before accounts. */
  account?: string | null
  /** That account's config dir, absolute, as the session was started with it; null for ~/.claude. */
  configDir?: string | null
  /** The folder Claude works in now (its status line's current dir), when that is not `dir`. */
  cwd?: string | null
  /** The git branch of the folder it works in, as of its last turn (null outside git or detached). */
  branch?: string | null
  /** The GitHub pull request of that branch, when there is one. */
  pr?: PullRequest | null
  /**
   * The main checkout of the git repo the folder it works in belongs to (the same for every worktree of that repo),
   * as of its last turn; null outside git. Projects match a worktree by it.
   */
  repo?: string | null
  /** The project it is put in by hand (shared/projects.mts): a project id, or null for none ("Other"). Missing: its folders decide. */
  project?: string | null
  /** A helper: when the last answer its lead got a note about was written (so a restart sends no note again). */
  reported?: string | null
  /**
   * A helper: the time of the report its lead has a note about that has not reached the lead yet (it waits for a
   * dialog in the lead to close, or the lead did not take it). Cleared once the lead's prompt hook shows the note.
   */
  noteDue?: string | null
  /** The CLI it runs; missing on sessions from before agy (all Claude Code). */
  agent?: AgentKind
  /** The CLI's own conversation id when it picks it itself (agy, known after the first prompt); else `id` is it. */
  agentId?: string | null
  /** What it is for: a helper was started by a lead; missing = plain (or helper with a parent). See kindOf. */
  kind?: Kind
  /** Its lead checked its report against the source: one line of evidence. */
  verified?: { at: string; evidence: string } | null
  /** Archived without being verified: the lead's reason. */
  archiveReason?: string | null
  /** A helper's gated commands (see shared/helpers.mts). */
  gates?: Gate[]
  /** A helper: how its `shared` gates (merges) apply, from its brief, its lead's repository or config.json. */
  sharedGates?: SharedGates
  /** A helper: the built-in tools and auto-compact window its lead gave it; kept for resumes. */
  tools?: string[]
  window?: number
  /** A helper: every opening of its gates and whether the command ran, for its card. */
  gateLog?: GateEvent[]
  /** A lead: .larp/gates.json of the repository it works in, as read when it started (or started its first helper). */
  repoRules?: RepoRules | null
  /** A helper's question to its lead (ask_lead), until it is answered. */
  asking?: {
    id: string
    question: string
    gate: string | null
    at: string
    answer?: string | null
    /** A gate's question only: the lead had it and ended its turn with the gate still shut, so the go is the user's. */
    leadDone?: boolean
  } | null
  /** How its CLI process last ended when it ended on its own (LARP did not stop it); cleared on the next start. */
  exit?: ExitInfo | null
  /** What it handed me (attach_result), oldest first. */
  results?: Result[]
  /** New sessions it proposes (propose_session), until I start or dismiss them. */
  proposals?: Proposal[]
  /** The manager (shared/manager.mts): one per install, pinned apart in the sidebar and counted nowhere else. */
  manager?: boolean
  /** It looks stuck, as the daemon judges it without a model (shared/manager.mts stuckOf). */
  stuck?: Stuck | null
  /**
   * Auto mode blocked a call in the turn under way or the last one: the newest such call and how many there were.
   * Cleared when the next turn starts. Views show it once the turn is over (shared/blocked.mts endedBlocked).
   */
  blocked?: { at: string; category: string; tool: string; command: string; count: number } | null
  /** The manager's icon, from Settings → Manager (a lucide name, shared/manager.mts MANAGER_ICONS). */
  managerIcon?: string
  /** The manager only: its short brief for the user back from away, shown at the top of its row until dismissed. */
  awayBrief?: AwayBrief | null
  /** The manager only, at the Auto level: whether it is paused or fell back to Suggest for today (shared/manager-auto.mts). */
  auto?: AutoBadge | null
  /** Started with "Auto" (shared/model-choice.mts): the tier, the model and effort it got, and why. */
  pick?: ModelPick | null
  /** Its one escalation to a stronger model: proposed as a card, done, dismissed or taken back. */
  escalation?: Escalation | null
}

/** What the manager wrote for the user back after a while away (shared/manager.mts). */
export interface AwayBrief {
  text: string
  /** When it wrote it. */
  at: string
  /** Since when the user was away. */
  since: string
}

/** What a session whose turn ended still waits for (see Session.waitsOn). */
export interface WaitsOn {
  helpers: number
  agents: number
  /** The names of the helpers among `helpers` that wait for the user in their own pane; missing when none does. */
  needs?: string[]
}

/** A CLI process that ended on its own (see shared/exit.mts). */
export interface ExitInfo {
  /** Null when a signal ended it. */
  code: number | null
  signal: number | null
  at: string
  /** How long it ran. */
  afterMs: number
  /** The last lines of its terminal (at most 40). */
  lines: string[]
}

export interface PullRequest {
  number: number
  url: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  /** Its CI checks in short, from the same `gh pr view` (statusCheckRollup); missing when the PR has none. */
  ci?: CiState | null
  /** Its title and when it was opened and merged (ISO), from the same call; the Daily overview lists them. */
  title?: string
  createdAt?: string
  mergedAt?: string | null
}

/** A PR's checks, coarse on purpose: counts would change on every poll while checks run. */
export interface CiState {
  state: 'passed' | 'failed' | 'pending'
  /** The failing checks by name. */
  failing: string[]
}

export interface Worktree {
  path: string
  branch: string
  repo: string
  /** Made for this session. */
  created: boolean
}

export interface StartRequest {
  dir: string
  /** Codex profile ID from Settings. The implicit default inherits the daemon’s Codex login. */
  codexProfile?: string
  /** Account id; default: the parent's, else the one last used in this repo (see pickAccount). */
  account?: string
  /** Started by another session (LARP MCP server). */
  parent?: string
  /** The CLI to run (default claude; a helper gets its lead's). */
  agent?: AgentKind
  /** A helper: gated command patterns on top of the defaults. */
  gates?: unknown
  /** A helper: how its merge gate applies (see SharedGates); default from .larp/gates.json, then config.json. */
  sharedGates?: SharedGates
  /** A helper (claude): its built-in tools, for --tools. Every tool definition is sent again on each turn. */
  tools?: string[]
  /** A helper (claude): its auto-compact window in tokens, in place of the daemon's. */
  window?: number
  /** The branch a new worktree is cut from. */
  base?: string
  /** Model (claude: alias like opus; agy: a slug from `agy models`) and effort; claude's default from the daemon
   * config (opus, medium), agy's its own. */
  model?: string
  effort?: string
  key?: string
  /** Work in its own worktree next to the repo (made if missing): the ticket's with a key, else one named after the
   * session (helpers). Git only: an hg repo or a plain folder runs the session in the folder itself and sets `noWorktree`. */
  worktree?: boolean
  /** Ticket title, for the branch name. */
  title?: string
  name?: string
  /** `name` is the app's fallback (the prompt's first words when pictures hold the prompt back): an automatic title may replace it. */
  autoName?: boolean
  prompt?: string
  cols?: number
  rows?: number
  /** The manager: only the daemon's own start (daemon/manager.mts) may set it; POST /sessions drops it. */
  manager?: boolean
  /** Started by a standing rule of the manager (the app's board feed): the daemon checks the rule is on and logs it. */
  rule?: { id: 'ticketStart' | 'autoStart'; why: string }
  /**
   * Read the brief first and start only when it leaves nothing open; otherwise the answer is a HeldStart. Left
   * out: a helper follows Settings (modelChoice.ask.helpers), any other start does not ask.
   */
  ask?: boolean
  /** The check (POST /sessions/check) this start comes from: its pick and notes are taken, no second call. */
  checked?: string
}

/** POST /sessions/check: what a brief leaves open (shared/clarify.mts), before its session starts. */
export interface CheckResult {
  /** Pass it as StartRequest.checked. */
  id: string
  questions: Question[]
  /** Research notes the start adds as "Relevant notes:". */
  notes: string[]
  /** The tier the call picked; a start with model "auto" runs on it. */
  pick?: ModelPick
}

/** POST /sessions with `ask` (or a board start by the manager), when the brief leaves something open: nothing started. */
export interface HeldStart {
  held: 'clarify'
  check: string
  questions: Question[]
}

/** One readable piece of a session's transcript (<config dir>/projects/<dir>/<id>.jsonl), already simplified. */
export type TranscriptItem =
  /** `queued`: typed while Claude worked and handed over in the middle of its turn; it starts no turn. */
  /** `from`: in a subagent's own transcript, a message the session's Claude sent it (SendMessage), not its task. */
  | { k: 'user'; id: string; at: string; text: string; images?: string[]; queued?: boolean; from?: 'lead' }
  /**
   * Claude Code's queue of messages typed while it works: `enqueue` when one is typed, `dequeue` when the next one
   * becomes a prompt (the oldest first), `remove` when one is handed over mid-turn, `popAll` when they all go back
   * into its input line for editing.
   */
  | { k: 'queue'; id: string; at: string; op: 'enqueue' | 'dequeue' | 'remove' | 'popAll'; text?: string; images?: string[] }
  | { k: 'assistant'; id: string; at: string; text: string; model?: string }
  | { k: 'tool'; id: string; at: string; name: string; tool: string; summary: string; args: Record<string, unknown> }
  /**
   * `taskId`: the id a TaskCreate call got. `bg`: the background task a command or subagent was handed to.
   * `blocked`: auto mode blocked the call; the category it named (shared/blocked.mts).
   */
  | { k: 'result'; id: string; at: string; ok: boolean; text: string; images?: string[]; taskId?: string; bg?: string; blocked?: string }
  /** Token use of the last API call: how full the context is. */
  | {
      k: 'usage'
      id: string
      at: string
      context: number
      model: string
      /** The parts of `context`: read from cache, written to cache, uncached input, output. */
      parts?: { cacheRead: number; cacheWrite: number; input: number; output: number }
    }
  /** A turn ended: how long Claude worked ("Crunched for 17s · done 11:45"). */
  | { k: 'turn'; id: string; at: string; ms: number }
  /** Claude Code's recap of where things stand, written while I was away. */
  | { k: 'recap'; id: string; at: string; text: string }
  /** Claude Code compacted the conversation; `text` is the summary it goes on from. Not a prompt of mine. */
  | { k: 'compact'; id: string; at: string; text: string }
  /** Remote Control is on: the session on claude.ai / in the Claude app. */
  | { k: 'remote'; id: string; at: string; url: string }
  /** What the session has cost so far (API prices). */
  | { k: 'cost'; id: string; at: string; usd: number }
  /** A subagent (Agent/Task tool): sent again whenever it changes; the latest with the same id counts. */
  | {
      k: 'agent'
      id: string
      at: string
      agentId: string
      /** The Agent tool call that started it. */
      toolUseId: string
      type: string
      model: string | null
      description: string
      background: boolean
      /** Not at work any more: its meta says it finished, or it was stopped. */
      finished: boolean
      /** It was stopped (TaskStop, Esc) and did not finish its work. Claude Code marks no such end in the meta. */
      stopped?: boolean
      /** The subagent that started it; null or missing for one the session started (and from a daemon before it). */
      parent?: string | null
      /** Tool calls so far, and the latest one in words ("Reading stock.ts"; see activity() in shared/tool-phrases.mts). */
      tools: number
      last: string | null
      startedAt: string | null
      lastAt: string | null
    }

export interface SearchHit {
  session: string
  /** Transcript item id (TranscriptItem.id). */
  item: string
  at: string
  k: 'user' | 'assistant'
  snippet: string
  /** A message LARP typed into the manager (shared/manager-note.mts), not one of mine. */
  larp?: true
}

/** What the daemon starts claude with (~/.config/larp/config.json). */
export interface CodexDefaults {
  model: string | null
  effort: string | null
  compactAt: number | null
  approvalsReviewer?: 'user' | 'auto_review'
}

export interface DaemonConfig {
  /** Auto-compact window in tokens for new and resumed sessions; null = Claude Code's default. */
  autoCompactWindow: number | null
  /** Model and effort new Claude Code sessions start with on an account without its own (Account.model/effort). */
  model: string
  effort: string
  /** The `agy models` slug new Antigravity sessions start with; null: agy's own choice. */
  agyModel: string | null
  /** Defaults for new and resumed Codex sessions. */
  codex?: CodexDefaults
  /** The inherited default followed by the named profiles in Settings. */
  codexProfiles?: CodexProfile[]
  accounts: Account[]
  /** The permission mode helpers start in, the merge gate's rule, standing approvals. */
  helperMode: HelperMode
  sharedGates: SharedGates
  approve: Record<string, Approval>
  /** A session named after its first message gets a short title from a small model (default on). */
  autoTitles: boolean
  /** Dictation in the chat view through Claude Code's voice mode, for sessions started after it is on (default off). */
  voice: boolean
  /** Session tools turned off for every session (shared/session-tools.mts): not offered at all. */
  toolsOff: string[]
  /** The manager session (shared/manager.mts); off by default. */
  manager: ManagerConfig
  /** Auto model choice: the tier table, Auto for helpers, escalation cards (shared/model-choice.mts). */
  modelChoice: ModelChoiceConfig
}

/** The composer's mic for a session: shown with Settings > Voice dictation on; `reason` says why it cannot be used. */
export interface VoiceCheck {
  show: boolean
  reason: string | null
}

export interface AccountChoice {
  accounts: Account[]
  /** The account a session started in that folder (for that key) gets when none is named. */
  suggested: string
  /** The account with the most headroom against its nearest limit (shared/usage-forecast.mts); null without fresh numbers. */
  best?: BestAccount | null
}

/** A CLI sessions can run with, as the daemon finds it. */
export interface AgentInfo {
  kind: AgentKind
  name: string
  /** The executable is there. */
  installed: boolean
  /** Models to pick at start: id as the CLI takes it, name to show. Empty: the CLI's own choice only. */
  models: { id: string; name: string; efforts?: string[]; defaultEffort?: string; isDefault?: boolean }[]
}

export type ClientFrame = { t: 'in'; d: string } | { t: 'resize'; cols: number; rows: number }

export type DaemonEvent =
  | { type: 'session'; session: Session }
  | { type: 'removed'; id: string }
  /** Something a session's tool did that is not kept on the session (open_view, notify): the apps act on it. */
  | { type: 'session-tool'; session: string; event: SessionToolEvent }
  /** The project list changed: all of it, in order. */
  | { type: 'projects'; projects: Project[] }
  /**
   * A session changed the projects or moved a session (MCP tools): the app says so, with `undo` to take it back
   * (the daemon calls that put the state from before back; empty: no undo).
   */
  | { type: 'project-change'; by: string; byName: string; text: string; undo: UndoStep[] }
  /** The manager acted by a standing rule (shared/manager.mts ManagerAction): the app toasts it with Undo. */
  | { type: 'manager-action'; action: import('./manager.mts').ManagerAction; byName: string }
  /** A session changed a ticket through LARP's ticket tools: the app names the session in a toast. */
  | { type: 'ticket-change'; by: string; byName: string; board: string; key: string; what: string }
  /** The review queue changed (shared/review-queue.mts): its cards in order, and the latest decisions. */
  | { type: 'review-queue'; items: import('./review-queue.mts').ReviewItem[]; decisions: import('./review-queue.mts').ReviewDecision[] }

/** One daemon call of an undo (project-change). */
export interface UndoStep {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  body?: Record<string, unknown>
}

/** What LARP sees itself in a helper's worktree and on GitHub (the "observed" line in a helper card's details). */
export interface HelperFacts {
  branch: string | null
  lastCommit: string | null
  /** Commits behind and ahead of origin's default branch. */
  behind: number | null
  ahead: number | null
  uncommitted: number | null
  pr: PullRequest | null
  /** `gh pr checks` in short: how many passed, failed, are pending; the failing ones by name. */
  checks: { passed: number; failed: number; pending: number; failing: string[] } | null
  mergeable: string | null
}
