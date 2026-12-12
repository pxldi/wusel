// The sessions the daemon keeps: one agent process (Claude Code or Antigravity CLI) per session in its own pty,
// its status from what only this process reports (hooks and status line given per process), a scrollback buffer
// for clients that attach later. What differs between the CLIs is behind AgentCli (agent-cli.mts).
import { Registry } from './registry.mts'
import { latestActivity } from '../shared/session-order.mts'
import { randomUUID } from 'node:crypto'
import { existsSync, watch, writeFileSync } from 'node:fs'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import headless from '@xterm/headless'
import type { IBufferLine } from '@xterm/headless'
import * as pty from 'node-pty'
import { type Account, EFFORT, expandHome, MODEL, pickAccount, startDefaults } from '../shared/accounts.mts'
import { type AgentKind, agentOf, isAgentKind } from '../shared/agent-kind.mts'
import type { CodexChildAction, CodexDecision, CodexDefaults, DaemonEvent, PullRequest, Session, StartRequest, Status, TranscriptItem, WaitsOn } from '../shared/protocol.ts'
import { AUTO_MODEL, CODEX_EFFORT_RE, type ModelPick } from '../shared/model-choice.mts'
import { notesLine } from '../shared/clarify.mts'
import { canDeliver, finished, helperNote, REPORT_READ } from '../shared/subsessions.mts'
import { mayTitle, type NameFrom, nameFrom, wantsTitle } from '../shared/auto-title.mts'
import { Background } from '../shared/background.mts'
import { agentsIn, commandsIn, helpersNeedingYou, helpersOwed } from '../shared/held.mts'
import { promptText, turnOrigin } from '../shared/turn-origin.mts'
import { NO_RECENT, PERMISSION_TABS, RECENT_TAB, TurnBlocks } from '../shared/blocked.mts'
import { archiveDue, type ArchiveEvent, sends, stepArchive } from '../shared/self-archive.mts'
import { exitLines, exitNote, failedExit, startErrorNote } from '../shared/exit.mts'
import { type AgentCalls, callDetail, matchCall } from '../shared/pending.mts'
import { deadline, keysFor, modalUp, type Prompt, promptDetail, type ScreenState } from '../shared/screen.mts'
import { promptKind } from '../shared/prompt-kind.mts'
import { answerable, askId, choiceOf } from '../shared/manager-auto.mts'
import { Dictation, voiceProbe } from './voice.mts'
import {
  type Approval,
  askNote,
  attentionNote,
  compactBrief,
  crewText,
  DEFAULT_GATES,
  type Gate,
  gatesFor,
  gateMessage,
  gateHeldNote,
  gateOpenedNote,
  kindOf,
  isSharedGates,
  lateAnswer,
  logGate,
  markRan,
  mergeGates,
  migrateSession,
  type HelperConfig,
  parseGates,
  parseHelperConfig,
  parseRepoRules,
  type RepoRules,
  renderPrompt,
  type SavedQueue,
  savedQueue,
  settled
} from '../shared/helpers.mts'
import { commonDir, currentBranch, helperFacts, type HelperFacts, mainCheckout, pullRequest } from './git.mts'
import { TaskList } from '../shared/tasks.mts'
import type { AgentCli, Launch, Role, SessionProcess, Signals } from './agent-cli.mts'
import { agyCli, type AgyOptions } from './agy-cli.mts'
import { askTitle, signedInDir } from './auto-title.mts'
import { claudeCli, type ClaudeOptions } from './claude-cli.mts'
import { codexCli } from './codex-agent.mts'
import { assertCodexSessionHome, codexProfileEnv } from './codex-profiles.mts'
import { DEFAULT_CODEX_PROFILE, type CodexProfile } from '../shared/codex-profiles.mts'
import { appServerRuntime } from './codex-app-server.mts'
import { CONFIG_DIR, SOCKET, STATE } from './state.mts'
import { expandHome as expandHomeDir } from '../shared/paths.mts'
import { follow, parseLines, readLines } from './transcript.mts'
import { remove as removeWorktree, ticketCheckout } from './worktree.mts'
import { APP_ID, OLD_ID } from '../shared/brand.mts'

export { STATE }
const REGISTRY = join(STATE, 'sessions.json')
const SCROLLBACK = 500_000

export interface Options extends ClaudeOptions, AgyOptions {
  /** Model alias and effort for new Claude Code sessions on an account without its own. */
  model: string
  effort: string
  /** The `agy models` slug new Antigravity sessions start with; null: agy's own choice. */
  agyModel?: string | null
  codex?: CodexDefaults
  /** The accounts in config.json, read at every start so an edit needs no restart. */
  accounts: () => Promise<Account[]>
  codexProfile?: (id: string) => Promise<CodexProfile>
  /** Branch and pull request lookups (tests pass fakes; the default asks git and gh). */
  git?: {
    branch: (dir: string) => Promise<string | null>
    pr: (dir: string, branch: string) => Promise<PullRequest | null>
    facts?: (dir: string, pr: PullRequest | null) => Promise<HelperFacts>
    /** The main checkout of the repo a folder is in (Session.repo); fakes without it say none. */
    repo?: (dir: string) => Promise<string | null>
  }
  /** When to look for a helper's answer after its turn ended (ms): the Stop hook can run before the transcript has it. */
  noteDelays?: number[]
  /** How long a claude process gets to come up before a note is typed into it (ms). */
  settleMs?: number
  /** How soon after a helper goes to `attention` its lead gets a note (ms): the screen is read a moment later. */
  attentionMs?: number
  /** How long a background agent that reported back still counts in its session's wait (ms, see AGENT_GRACE_MS). */
  agentGraceMs?: number
  /** How long notes typed into a lead count as on their way while it does not start on them (ms). */
  owedMs?: number
  /** How long a note typed into a lead may go without the lead's prompt hook showing it before it is typed again (ms). */
  confirmMs?: number
  /** The helper part of config.json, read when it is needed so a change in Settings applies at once. */
  helpers?: () => Promise<HelperConfig>
  /** How long after its turn ended a session that asked to be archived is archived (ms): the reply reaches the
   * transcript a moment after the Stop hook. */
  selfArchiveMs?: number
  /** Whether a session named after its first message gets a title from a small model (config.json `autoTitles`, read per use). Unset: never. */
  autoTitles?: () => Promise<boolean>
  /** How long a title call may take (ms; default shared/auto-title.mts TITLE_TIMEOUT_MS). */
  titleTimeoutMs?: number
  /** Why sessions cannot dictate on this Claude Code and login (default voice.mts voiceProbe; tests pass fakes). */
  voiceProbe?: (claude: string, env: NodeJS.ProcessEnv) => Promise<string | null>
  /** The manager's role on every start and resume (daemon/manager.mts). */
  managerRole?: (s: Session) => Promise<Role>
  /** Transcript items of a running session as they come (the manager's stuck rules). */
  onItems?: (s: Session, items: TranscriptItem[]) => void
  /**
   * Auto model choice (daemon/model-choice.mts): the pick for a start with model "auto", and whether a helper
   * started without a model gets one. Unset: "auto" means the account's default, and helpers keep it too.
   */
  models?: {
    pick: (req: StartRequest & { dir: string }, parent?: Session) => Promise<ModelPick>
    helpers: () => Promise<boolean>
    /** What a check before this start found (shared/clarify.mts): its pick and the research notes it named. */
    checked?: (req: StartRequest & { dir: string }) => { pick: ModelPick; notes: string[] } | null
  }
}

/** A start's folder as the session gets it: ~ expanded, absolute. */
export const startDir = (dir: string): string => resolve(expandHomeDir(dir))

/**
 * node-pty 1.1.0 with its own ConPTY keeps the output worker of a process that exited by itself, so the daemon would
 * hold one per session that quit. Disposed a second after the exit, once the last output is in.
 */
function releaseConpty(p: pty.IPty): void {
  const worker = (p as unknown as { _agent?: { _conoutSocketWorker?: { dispose(): void } } })._agent?._conoutSocketWorker
  setTimeout(() => {
    try {
      worker?.dispose()
    } catch {}
  }, 1000)
}

/** The crew's notes folder: a lead and its helpers hand long material over here. */
export const crewDir = (leadId: string): string => join(STATE, 'crews', leadId)

/**
 * A repository's own gates, standing approvals and merge rule: .larp/gates.json in the folder a lead starts in.
 * The file's old place, .wusel/gates.json, is still read for one release, with a warning.
 */
export async function repoRules(dir: string): Promise<RepoRules | null> {
  for (const [folder, old] of [[`.${APP_ID}`, false], [`.${OLD_ID}`, true]] as const) {
    const file = join(dir, folder, 'gates.json')
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch {
      continue
    }
    if (old) console.warn(`larp: ${file} is read for now; rename the folder to .${APP_ID}`)
    try {
      return parseRepoRules(JSON.parse(text), file.replace(homedir(), '~'))
    } catch {
      return null
    }
  }
  return null
}

/** A role prompt: the user's own copy in ~/.config/larp/prompts/ replaces the one LARP ships. */
async function template(kind: 'helper'): Promise<string> {
  const own = await readFile(join(CONFIG_DIR, 'prompts', `${kind}.md`), 'utf8').catch(() => '')
  return own.trim() ? own : readFile(join(import.meta.dirname, 'prompts', `${kind}.md`), 'utf8')
}

const sh = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`
/** A hook command that runs hook.mts against this daemon. */
const hookCmd = (cmd: string, id: string): string =>
  `LARP_SOCKET=${sh(SOCKET)} ${sh(process.execPath)} --no-warnings ${sh(join(import.meta.dirname, 'hook.mts'))} ${cmd} ${sh(id)}`

/** A helper's ask_lead call polls this often; one that has not polled for this long gave up (answers are typed in). */
const ASK_POLL_GRACE = 10_000

const NOTE_DELAYS = [300, 1500, 4000]
const SELF_ARCHIVE_MS = 2000
/** Open pull requests are looked at again this often, so a merge shows without a new turn. */
const PR_POLL = 5 * 60_000

/**
 * An account's config dir as a session stores it: absolute, or null for ~/.claude. Claude Code keeps its main
 * config in ~/.claude.json only while CLAUDE_CONFIG_DIR is unset (set, it reads <dir>/.claude.json), so the
 * default login must run without the variable, even when an account names ~/.claude explicitly.
 */
export function sessionConfigDir(a: Account, home = homedir()): string | null {
  const dir = expandHome(a.configDir, home)
  return resolve(dir) === resolve(home, '.claude') ? null : dir
}

interface Live {
  pty: SessionProcess
  buffer: string
  listeners: Set<(data: string) => void>
  /** The same screen the user would see, to tell what the session waits for. */
  term: InstanceType<typeof headless.Terminal>
  check?: NodeJS.Timeout
  /** A text typed in waits for its Enter until then (epoch ms): the next one must not land between the two. */
  typing?: number
  /** When the pending screen check was first asked for, so output that never settles still gets read. */
  checkFrom?: number
  /** The last read found no prompt where there was one; the next read decides. */
  promptGone?: boolean
  /** Stops following the task list. */
  unfollow: () => void
  /** Reads new lines of the task hook's file. */
  readTasks: () => void
  /** Tool calls of the main transcript that have no result yet, to show the one a prompt is about. */
  calls: () => TranscriptItem[]
  /** The subagents' calls, read again for each prompt (`key`) and, while none fits it, a few times more. */
  side?: { key: string; agents: AgentCalls[]; tries: number; loading: boolean }
  /** When the process started: a claude that just came up may not take typed input yet. */
  since: number
  /** What the process showed that bears on its status (agy). */
  sig: Signals
  /** Subagent conversations at work, from the hooks (agy). */
  children: Set<string>
  /** LARP ends this process itself (stop, archive, restart, remove): its exit is no failure. */
  stopping?: boolean
  /** Background agents of this process that have not reported back, as the session's wait counts them. */
  agents: () => number
}

const SETTLE_MS = 4000
/** The longest a screen check waits for output to settle. */
const SCREEN_MAX_WAIT_MS = 750
/**
 * A background agent's report can start a turn (older Claude Code), and the transcript may show it before the
 * prompt hook marks the session working: one that reported back stops counting only this much later.
 */
const AGENT_GRACE_MS = 1500
/** A report typed into a lead that has not started on it after this long no longer holds its wait. */
const OWED_MS = 20_000
/** How often a note the lead did not take is typed in again (a dialog took it, or the lead missed the Enter). */
const RETYPES = 2
/** LARP's own messages a session keeps while a dialog is up; the oldest go first. */
const OUTBOX_MAX = 5

/** A clean environment: nothing of whatever started the daemon (e.g. another Claude Code session). */
export function sessionEnv(base: NodeJS.ProcessEnv, extra: Record<string, string>, s: Pick<Session, 'id' | 'configDir'>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base))
    if (v != null && !/^(CLAUDE|ANTHROPIC_|ELECTRON_)/.test(k) && k !== 'CLAUDECODE' && k !== 'NODE_OPTIONS') env[k] = v
  Object.assign(env, extra)
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  // The LARP MCP server inside this session knows whose it is (lead and helpers).
  env.LARP_SESSION = s.id
  // ask_lead blocks for up to 30 minutes; Claude Code drops a stdio MCP call idle for 30 minutes by default.
  env.CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT = String(35 * 60_000)
  // Its account's login, settings and transcripts.
  if (s.configDir) env.CLAUDE_CONFIG_DIR = s.configDir
  return env
}

/** A screen line with its dim cells as spaces: Claude Code draws the empty prompt's suggestion dim. */
function undimmed(l: IBufferLine): string {
  let out = ''
  const cell = l.getCell(0)
  for (let x = 0; x < l.length; x++) {
    const c = l.getCell(x, cell)
    if (!c || c.getWidth() === 0) continue
    out += c.isDim() ? ' '.repeat(c.getWidth()) : c.getChars() || ' '
  }
  return out.replace(/\s+$/, '')
}

/**
 * A helper's own built-in tools and compact window from its start request. Names are checked so nothing but a
 * tool list reaches --tools; a window under 50k would compact before the brief is read. ToolSearch is always kept:
 * without it every tool of the user's MCP servers loads up front (see roleArgs).
 */
export function helperTools(req: Pick<StartRequest, 'tools' | 'window'>): Pick<Session, 'tools' | 'window'> {
  const named = Array.isArray(req.tools) ? req.tools.filter((t): t is string => typeof t === 'string' && /^[A-Za-z]\w*$/.test(t)) : []
  const tools = named.length && !named.includes('ToolSearch') ? [...named, 'ToolSearch'] : named
  const window = typeof req.window === 'number' && Number.isFinite(req.window) && req.window >= 50_000 ? Math.round(req.window) : null
  return { ...(tools.length ? { tools } : {}), ...(window ? { window } : {}) }
}

/** A short title from a prompt: its first line, cut at a word near 48 characters. */
function title(prompt: string): string {
  const line = prompt.trim().split('\n')[0].replace(/\s+/g, ' ')
  if (line.length <= 48) return line
  const cut = line.slice(0, 48)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 24 ? cut.lastIndexOf(' ') : 48)}…`
}

/**
 * What a session waits for when Claude Code shows one of its own dialogs (a settings form, or one the reader does not
 * know): the user answers it in the chat or the terminal, and nothing LARP types may go in meanwhile.
 */
function dialogAsk(st: ScreenState): Session['ask'] {
  const d = st.form ?? st.dialog
  if (!d) return null
  const question = d.title && /\?$/.test(d.title) ? d.title : null
  return { title: d.title ?? 'Claude Code dialog', question, detail: d.body.find((l) => l.trim())?.trim().slice(0, 160) ?? null, kind: 'dialog', options: null, multi: false }
}

export class Sessions {
  private all: Session[] = []
  private live = new Map<string, Live>()
  private dictations = new Map<string, Dictation>()
  private opts: Options
  private emit: (e: DaemonEvent) => void
  /** Shutting down: sessions end because of us, so they stay marked running and resume on the next start. */
  private stopping = false
  private readonly registry = new Registry<Session>(REGISTRY, () => this.all)
  private watcher: ReturnType<typeof watch> | null = null
  /** Notes for leads that could not take them yet: lead id -> helper id -> note (a newer one replaces it). */
  private notes = new Map<string, Map<string, string>>()
  /** Helper id -> the time of the answer its lead was last shown through the MCP server (no note for that one). */
  private shown = new Map<string, string>()
  /** Branch and pull request lookups in flight, per session. */
  private gitBusy = new Set<string>()
  private timers = new Set<NodeJS.Timeout>()
  private clis: Record<AgentKind, AgentCli>
  /** Helper id -> when its ask_lead call last looked for an answer. */
  private askPolls = new Map<string, number>()
  /** Repository (git common dir) per folder, for the merge gate. */
  private repos = new Map<string, string>()
  /**
   * Helpers whose note to their lead is on its way but not queued yet: a report read from the transcript
   * (noteLead), a question waiting for the standing approval lookup (ask).
   */
  private owing = new Set<string>()
  /** Lead id -> helpers whose notes were typed into it, until it starts working on them. */
  private typed = new Map<string, Set<string>>()
  /**
   * Lead id -> the notes last typed into it that its prompt hook has not shown yet, the prompt record it had then,
   * and how often they were typed. A dialog can swallow typed text whole; these go in again (see confirmNotes).
   */
  private sent = new Map<string, { notes: Map<string, string>; prompt: string | null; tries: number }>()
  /** Session id -> LARP's own messages (the manager's, review comments) that wait for a dialog to close. */
  private outbox = new Map<string, string[]>()
  /** The last UserPromptSubmit payload read per session (its prompt id or file time), so each prompt counts once. */
  private prompts = new Map<string, string>()
  /**
   * Sessions with a prompt of the user's that has not had its "your turn" yet: set by the prompt, cleared by the
   * first turn end that is the user's (not held). A turn a background event started while none is owed is a wake
   * (Session.wake): no "your turn", no move up the list.
   */
  private owed = new Set<string>()

  constructor(opts: Options, emit: (e: DaemonEvent) => void) {
    this.opts = opts
    this.emit = emit
    this.clis = { claude: claudeCli(opts), agy: agyCli(opts), codex: codexCli((env, session, role, subagents, background, childDone) => appServerRuntime(env, opts.mcp, role?.window ?? opts.codex?.compactAt, {
      role, subagents, background, childDone, approvalsReviewer: () => opts.codex?.approvalsReviewer, ...(session.parent ? { gate: { session: session.id, socket: SOCKET, cwd: session.dir } } : {})
    })) }
  }

  /** The CLI a session runs with. */
  cli(s: Session): AgentCli {
    return this.clis[agentOf(s)]
  }

  async load(): Promise<void> {
    await mkdir(STATE, { recursive: true })
    this.all = await this.registry.load()
    // Orchestrators from before 2026-12-11 are plain sessions now, with their helpers. Helpers that waited in
    // their lead's queue then (a lead ran at most six at once) start below.
    let migrated = false
    const waited = new Map<Session, SavedQueue>()
    for (const s of this.all) {
      const q = savedQueue(s)
      if (q && s.parent && !s.archived) waited.set(s, q)
      migrated = migrateSession(s) || migrated
    }
    // After a daemon restart nothing runs. Sessions that were running when it stopped continue on their own
    // (claude --resume), so restarting or updating the daemon does not cost a conversation.
    const resume = this.all.filter((s) => s.running)
    this.reconcile(await this.opts.accounts().catch(() => []))
    for (const s of this.all) {
      s.running = false
      s.ask = null
      s.waitsOn = null
      s.bgCommands = 0
      s.wake = false
      // A restart calls off an archive the session asked for (see shared/self-archive.mts).
      s.archiveAfterTurn = stepArchive(s.archiveAfterTurn ?? null, { k: 'gone' })
      s.status = await this.readStatus(s.id)
      if (s.agent === 'codex') {
        s.codexApproval = null
        delete s.codexChildTurns
        delete s.codexBackground
        s.ask = null
      }
      // A prompt from before the restart is old news: only the next one can be owed a "your turn".
      await this.readPrompt(s, false)
      s.last = await this.cli(s).lastReply(s).catch(() => null)
      // Helpers from before notes: what they said so far is not news to their lead.
      if (s.parent && s.reported === undefined) s.reported = s.last?.at || null
      // Notes live in memory: one that was on its way before the restart is not coming.
      if (s.noteDue) s.noteDue = null
    }
    for (const s of resume) await this.resume(s).catch(() => {})
    for (const [s, q] of waited) {
      const lead = this.find(s.parent!)
      if (lead && !lead.archived) await this.startSaved(s, q).catch((e: Error) => this.startFailed(s, e))
    }
    if (migrated) void this.registry.save()
    // Subagents at work, per running session (for the list and the tabs). Unref'd: the server keeps the
    // daemon alive, and tests that load sessions can end.
    const agentsPoll = setInterval(() => {
      for (const s of this.all) {
        if (!s.running) continue
        void this.cli(s).runningAgents(s).then((n) => {
          if (n == null || n === (s.agents ?? 0)) return
          s.agents = n
          this.changed(s)
        })
      }
    }, 2500)
    agentsPoll.unref()
    // Branches and pull requests, one session after the other (gh is slow), then open pull requests now and then.
    void (async () => {
      for (const s of this.all.filter((x) => !x.archived)) await this.refreshGit(s)
    })()
    const prPoll = setInterval(() => {
      void (async () => {
        for (const s of this.all.filter((x) => !x.archived && (x.pr?.state === 'open' || x.pr?.state === 'draft'))) await this.refreshGit(s)
      })()
    }, PR_POLL)
    prPoll.unref()
    this.watcher = watch(STATE, (_ev, file) => {
      const name = file?.toString() ?? ''
      const st = name.match(/^(.+)\.status$/)?.[1]
      const ln = name.match(/^(.+)\.line\.json$/)?.[1]
      const tk = name.match(/^(.+)\.(?:tasks|hooks)\.jsonl$/)?.[1]
      if (tk) this.live.get(tk)?.readTasks()
      const s = this.all.find((x) => x.id === (st ?? ln))
      if (s && st) void this.refreshStatus(s)
      if (s && ln) void this.refreshLive(s)
    })
  }

  private async readStatus(id: string): Promise<Status> {
    const t = (await readFile(join(STATE, `${id}.status`), 'utf8').catch(() => '')).trim()
    return t === 'working' || t === 'attention' || t === 'waiting' ? t : 'new'
  }

  /**
   * Who started the turn the hooks report (Claude Code only): the payload UserPromptSubmit kept, checked against the
   * scheduled prompts the last Stop listed. A new prompt of the user's is owed a "your turn".
   */
  private async readPrompt(s: Session, owe = true): Promise<void> {
    const file = join(STATE, `${s.id}.prompt.json`)
    const [raw, stop, at] = await Promise.all([
      readFile(file, 'utf8').catch(() => null),
      readFile(join(STATE, `${s.id}.stop.json`), 'utf8').catch(() => null),
      stat(file).then((x) => String(x.mtimeMs), () => null)
    ])
    const o = turnOrigin(raw, stop)
    const key = o?.id ?? at
    if (!o || !key || this.prompts.get(s.id) === key) return
    this.prompts.set(s.id, key)
    if (owe && o.origin === 'user') this.owed.add(s.id)
    this.confirmNotes(s, promptText(raw))
  }

  /**
   * The lead's prompt hook showed a prompt: the notes in it reached the lead. `text` null: the lead started work
   * and its CLI keeps no prompt record (agy), which is all the proof there is for it.
   */
  private confirmNotes(lead: Session, text: string | null): void {
    const sent = this.sent.get(lead.id)
    if (!sent) return
    for (const k of [...sent.notes.keys()]) {
      const id = k.split(':')[0]
      if (text != null && !(text.includes(`[${APP_ID}]`) && text.includes(`(${id})`))) continue
      sent.notes.delete(k)
      const h = this.find(id)
      if (h?.noteDue && !k.includes(':')) {
        h.noteDue = null
        this.changed(h)
      }
    }
    if (!sent.notes.size) this.sent.delete(lead.id)
  }

  /** The turn is a wake and no prompt of the user's waits for its answer. */
  private wake(s: Session): boolean {
    return (s.agent === 'codex' ? s.wake === true : this.prompts.has(s.id)) && !this.owed.has(s.id)
  }

  /** The user sent something while Claude works (typed into a busy session, queued): that is owed an answer too. */
  private owe(s: Session): void {
    if (s.status !== 'working') return
    this.owed.add(s.id)
    s.wake = false
  }

  private async refreshStatus(s: Session): Promise<void> {
    const [st] = await Promise.all([this.readStatus(s.id), this.readPrompt(s)])
    if (st === s.status) return
    const was = s.status
    s.status = st
    s.statusAt = new Date().toISOString()
    s.wake = this.wake(s)
    // The lead took the notes typed into it: what they reported is no longer on its way.
    if (st !== 'waiting') this.typed.delete(s.id)
    // At work with no new prompt record since the notes went in: a CLI without a prompt hook took them.
    const sent = this.sent.get(s.id)
    if (st === 'working' && sent && (this.prompts.get(s.id) ?? null) === sent.prompt) this.confirmNotes(s, null)
    // A helper's report is on its way from now (noteLead), so its lead never looks done in between.
    if (st === 'waiting' && s.parent) this.owing.add(s.id)
    // The end of a turn moves the session up the list; the transcript's turn record can come later or not at all.
    // A turn that ends with helpers or agents at work is not mine yet: the row moves when the wait ends (changed).
    if (st === 'waiting' && was === 'working' && !this.waitsOn(s) && !s.wake) s.activeAt = s.statusAt
    if (s.archiveAfterTurn) this.archiveTurn(s, st)
    if (st !== 'working') {
      s.last = await this.cli(s).lastReply(s).catch(() => s.last ?? null)
      // The Stop hook can run a moment before the answer reaches the transcript: look once more.
      setTimeout(() => void this.refreshLast(s), 1500)
    }
    this.changed(s)
    // A helper at work again: a note about its previous turn that its lead has not got yet is old news.
    if (st === 'working' && s.parent) this.dropNotes(s.parent, s.id)
    // A helper that waits for the user: its lead learns of it, once its screen says what for.
    if (st === 'attention' && s.parent) {
      const t = setTimeout(() => {
        this.timers.delete(t)
        if (s.status === 'attention' && s.running && this.all.includes(s)) this.queueNote(s, attentionNote(s, s.ask ?? null), 'attention')
      }, this.opts.attentionMs ?? 800)
      this.timers.add(t)
    }
    if (st === 'waiting') {
      if (s.parent) void this.noteLead(s, was === 'working')
      void this.refreshGit(s)
      this.gatesToUser(s)
    }
    // A lead back at its prompt takes the notes that waited for it.
    this.flushNotes(s.id)
  }

  /**
   * A helper ended its turn: its lead gets a note with the start of its last answer. Only for an answer newer
   * than the last one reported, so a resume (which marks the session waiting) or a repeated hook sends nothing.
   * When a turn really ran (`ended`) and no answer can be read from the transcript at all (none reported
   * yet either), the note says so: otherwise the lead of a helper whose transcript LARP cannot read waits forever.
   */
  private async noteLead(s: Session, ended = false): Promise<void> {
    // Its lead waits for this report, also while the daemon waits for the transcript.
    this.owing.add(s.id)
    try {
      await this.readReport(s, ended)
    } finally {
      this.owing.delete(s.id)
      if (s.parent) this.rehold(s.parent)
    }
  }

  private async readReport(s: Session, ended: boolean): Promise<void> {
    const since = s.statusAt
    let unread = false
    for (const ms of this.opts.noteDelays ?? NOTE_DELAYS) {
      await new Promise<void>((ok) => {
        const t = setTimeout(() => {
          this.timers.delete(t)
          ok()
        }, ms)
        this.timers.add(t)
      })
      if (this.stopping || s.status !== 'waiting' || !this.all.includes(s)) return
      const reply = await this.cli(s).lastReply(s, REPORT_READ).catch(() => null)
      unread = !reply?.at
      if (!reply?.at || (s.reported && Date.parse(reply.at) <= Date.parse(s.reported))) continue
      s.reported = reply.at
      this.changed(s)
      // The lead already read this answer (wait_for_helpers and the like were quicker than the transcript).
      const shown = this.shown.get(s.id)
      if (shown && Date.parse(shown) >= Date.parse(reply.at)) return
      this.queueNote(s, reply.text)
      return
    }
    if (!ended || !unread || s.reported || this.stopping || s.status !== 'waiting' || s.statusAt !== since || !this.all.includes(s)) return
    const shown = this.shown.get(s.id)
    if (shown && since && Date.parse(shown) >= Date.parse(since)) return
    s.reported = new Date().toISOString()
    this.changed(s)
    this.queueNote(s, null)
  }

  /**
   * Queue a note for the helper's lead. `kind`: a finished turn (`text` is the report), or a note already
   * written (a question, a wait for the user, a gate the user opened). One note per helper and kind.
   */
  private queueNote(s: Session, text: string | null, kind: 'report' | 'attention' | 'ask' | 'gate' | 'exit' = 'report'): void {
    const lead = s.parent && this.find(s.parent)
    if (!lead || lead.archived) return
    const queue = this.notes.get(lead.id) ?? new Map<string, string>()
    queue.set(kind === 'report' ? s.id : `${s.id}:${kind}`, kind === 'report' ? helperNote(s, text) : text!)
    this.notes.set(lead.id, queue)
    // A newer note replaces one typed in before that the lead has not shown yet.
    this.sent.get(lead.id)?.notes.delete(kind === 'report' ? s.id : `${s.id}:${kind}`)
    if (kind === 'report') {
      s.noteDue = s.reported ?? new Date().toISOString()
      this.changed(s)
    }
    this.flushNotes(lead.id)
    this.rehold(lead.id)
  }

  /**
   * The lead ended its turn with a helper's gate still shut after it got the question: from now on the go is the
   * user's, and the helper rings "needs you" for it (shared/held.mts). A question whose note has not reached the
   * lead yet waits for the lead's next turn.
   */
  private gatesToUser(lead: Session): void {
    const queued = this.notes.get(lead.id)
    const typed = this.typed.get(lead.id)
    for (const c of this.all) {
      if (c.parent !== lead.id || !c.asking?.gate || c.asking.answer != null || c.asking.leadDone) continue
      if (this.owing.has(c.id) || queued?.has(`${c.id}:ask`) || typed?.has(c.id)) continue
      c.asking.leadDone = true
      this.changed(c)
    }
  }

  /** Notes about a helper that are old news (it works again): its report, its wait for the user. */
  private dropNotes(leadId: string, helperId: string): void {
    for (const k of [helperId, `${helperId}:attention`, `${helperId}:exit`]) this.sent.get(leadId)?.notes.delete(k)
    const h = this.find(helperId)
    if (h?.noteDue) h.noteDue = null
    const q = this.notes.get(leadId)
    if (!q) return
    q.delete(helperId)
    q.delete(`${helperId}:attention`)
    q.delete(`${helperId}:exit`)
    if (!q.size) this.notes.delete(leadId)
    this.rehold(leadId)
  }

  /** Type the notes waiting for a lead into it, all in one message, once it can take them (see canDeliver). */
  private flushNotes(leadId: string): void {
    const queue = this.notes.get(leadId)
    if (!queue?.size) return
    const lead = this.find(leadId)
    if (!lead || lead.archived) {
      this.notes.delete(leadId)
      return
    }
    const live = this.live.get(leadId)
    // The last screen check can be 250 ms old: a dialog that just came up must not get the notes.
    if (!canDeliver(lead, !!live) || this.menuOnScreen(lead)) return
    const wait = live!.since + (this.opts.settleMs ?? SETTLE_MS) - Date.now()
    if (wait > 0) {
      const t = setTimeout(() => {
        this.timers.delete(t)
        this.flushNotes(leadId)
      }, wait)
      this.timers.add(t)
      return
    }
    const text = [...queue.values()].join('\n\n')
    this.notes.delete(leadId)
    // Kept until the lead's prompt hook shows them: typed into a dialog, they are gone without a trace.
    const before = this.sent.get(leadId)
    const sent = { notes: new Map([...(before?.notes ?? []), ...queue]), prompt: this.prompts.get(leadId) ?? null, tries: (before?.tries ?? 0) + 1 }
    this.sent.set(leadId, sent)
    const check = setTimeout(() => {
      this.timers.delete(check)
      if (this.sent.get(leadId) === sent) this.retype(leadId, sent)
    }, this.opts.confirmMs ?? OWED_MS)
    this.timers.add(check)
    // Until the lead starts on them (refreshStatus), these helpers still count as coming back to it.
    const typed = this.typed.get(leadId) ?? new Set<string>()
    for (const k of queue.keys()) typed.add(k.split(':')[0])
    this.typed.set(leadId, typed)
    const t = setTimeout(() => {
      this.timers.delete(t)
      if (this.typed.get(leadId) !== typed) return
      this.typed.delete(leadId)
      this.rehold(leadId)
      // The lead never started on what was typed in: a gate in it is the user's to open.
      const l = this.find(leadId)
      if (l?.status === 'waiting') this.gatesToUser(l)
    }, this.opts.owedMs ?? OWED_MS)
    this.timers.add(t)
    // A dialog that came up between the check and the write: back into the queue, for when it closes.
    this.say(lead, text, { held: () => this.requeue(leadId, queue) })
  }

  /** Notes that did not go in (a dialog came up) wait again, unless a newer note about the same helper does. */
  private requeue(leadId: string, notes: Map<string, string>): void {
    const q = this.notes.get(leadId) ?? new Map<string, string>()
    for (const [k, v] of notes) if (!q.has(k)) q.set(k, v)
    if (q.size) this.notes.set(leadId, q)
    // Not in the lead, so nothing to wait for its prompt hook to show.
    const sent = this.sent.get(leadId)
    if (sent) {
      for (const k of notes.keys()) sent.notes.delete(k)
      if (!sent.notes.size) this.sent.delete(leadId)
    }
    this.rehold(leadId)
  }

  /**
   * Notes typed into a lead that its prompt hook never showed: the lead did not take them (a dialog swallowed the
   * text, seen with Claude Code's auto mode setup). Typed in again while the lead's input is empty, at most RETYPES
   * times; after that the helpers keep noteDue, and the lead can still read them (LARP MCP: sessions, read_session).
   */
  private retype(leadId: string, sent: { notes: Map<string, string>; prompt: string | null; tries: number }): void {
    const lead = this.find(leadId)
    if (!lead || lead.archived || !lead.running || !sent.notes.size || sent.tries > RETYPES) {
      this.sent.delete(leadId)
      return
    }
    // Text in the lead's input may be the note itself, sent without its Enter, or the user's own words: leave it.
    if (!this.inputEmpty(lead)) {
      sent.tries++
      const t = setTimeout(() => {
        this.timers.delete(t)
        if (this.sent.get(leadId) === sent) this.retype(leadId, sent)
      }, this.opts.confirmMs ?? OWED_MS)
      this.timers.add(t)
      return
    }
    this.requeue(leadId, new Map(sent.notes))
    // The count goes on with the next typing, whenever the lead can take it.
    this.sent.set(leadId, { notes: new Map(), prompt: sent.prompt, tries: sent.tries })
    this.flushNotes(leadId)
  }

  /** The input box at the bottom of the session's screen is there and empty. */
  private inputEmpty(s: Session): boolean {
    const live = this.live.get(s.id)
    if (!live) return false
    const lines = this.screenNow(live)
    for (let k = lines.length - 2; k >= 0; k--)
      if (/^[─━▔]{20,}\s*$/.test(lines[k]) && /^❯(\s|$)/.test(lines[k + 1])) return !lines[k + 1].replace(/^❯\s?/, '').trim()
    return false
  }

  /** Notes still waiting for a lead (for tests and the API). */
  pendingNotes(leadId: string): string[] {
    return [...(this.notes.get(leadId)?.values() ?? [])]
  }

  /**
   * The lead read where its helpers stand (LARP MCP: sessions, wait_for_helpers, read_session): notes about
   * helpers that are done since are no news to it any more. `ids`: only these helpers.
   */
  seen(leadId: string, ids?: string[]): void {
    for (const c of this.all) {
      if (c.parent !== leadId || (ids && !ids.includes(c.id)) || !finished(c)) continue
      // A note about this answer that is not queued yet (it waits for the transcript) is not sent either.
      if (c.last?.at) this.shown.set(c.id, c.last.at)
      this.notes.get(leadId)?.delete(c.id)
      this.sent.get(leadId)?.notes.delete(c.id)
      if (c.noteDue) {
        c.noteDue = null
        this.changed(c)
      }
    }
    const queue = this.notes.get(leadId)
    if (queue && !queue.size) this.notes.delete(leadId)
    this.rehold(leadId)
  }

  /** The branch the session's folder is on and its pull request, when either changed. */
  async refreshGit(s: Session): Promise<void> {
    if (this.gitBusy.has(s.id)) return
    this.gitBusy.add(s.id)
    try {
      const git = this.opts.git ?? { branch: currentBranch, pr: pullRequest, repo: mainCheckout }
      // A helper without a worktree of its own may make one and move there: its branch is where it works now.
      const dir = s.cwd && existsSync(s.cwd) ? s.cwd : s.dir
      const here = existsSync(dir)
      const branch = here ? await git.branch(dir).catch(() => null) : null
      const pr = branch ? await git.pr(dir, branch).catch(() => s.pr ?? null) : null
      // A git stand-in without `repo` (tests) leaves it as it is.
      const repo = !git.repo ? s.repo : here ? await git.repo(dir).catch(() => s.repo ?? null) : (s.repo ?? null)
      // repo null is an answer too (no git repo): unlike undefined, it is not looked up again for a project suggestion.
      if (branch === (s.branch ?? null) && JSON.stringify(pr) === JSON.stringify(s.pr ?? null) && repo === s.repo) return
      if (!this.all.includes(s)) return
      s.branch = branch
      s.pr = pr
      if (git.repo) s.repo = repo
      this.changed(s)
    } finally {
      this.gitBusy.delete(s.id)
    }
  }

  private async refreshLast(s: Session): Promise<void> {
    const last = await this.cli(s).lastReply(s).catch(() => null)
    if (!last || JSON.stringify(last) === JSON.stringify(s.last ?? null)) return
    s.last = last
    this.changed(s)
  }

  /** Model, effort and context as the CLI's status line last reported them. */
  private async refreshLive(s: Session): Promise<void> {
    let json: unknown
    try {
      json = JSON.parse(await readFile(join(STATE, `${s.id}.line.json`), 'utf8'))
    } catch {
      return // being written
    }
    const cli = this.cli(s)
    const line = cli.readLine(json, s)
    if (line.cwd !== (s.cwd ?? null)) {
      s.cwd = line.cwd
      this.changed(s)
      void this.refreshGit(s)
    }
    if (line.agentId && line.agentId !== s.agentId) this.setAgentId(s, line.agentId)
    if (line.state !== undefined) this.signal(s, { state: line.state, pending: !!line.pending })
    if (!line.live || JSON.stringify(line.live) === JSON.stringify(s.live ?? null)) return
    s.live = line.live
    this.changed(s)
  }

  /** The CLI's own conversation id became known (agy picks it with the first prompt): resume and transcript need it. */
  private setAgentId(s: Session, id: string): void {
    if (!/^[\w-]+$/.test(id)) return
    s.agentId = id
    const live = this.live.get(s.id)
    if (live) live.sig.started = true
    this.changed(s)
  }

  /**
   * Something the process showed changed (status line state, OSC 9, a prompt on screen, subagents). For a CLI
   * that derives its status from these (agy), the new status goes to the status file, as Claude Code's hooks do.
   */
  private signal(s: Session, patch: Partial<Signals>): void {
    const live = this.live.get(s.id)
    const cli = this.cli(s)
    if (!live || !cli.status) return
    // An OSC 9 note holds until what it was about is over: the agent moved on, or the prompt left the screen.
    const moved = (patch.state !== undefined && patch.state !== live.sig.state) || (patch.prompt === false && live.sig.prompt)
    if (moved && !patch.osc) live.sig.osc = null
    // The agent moved on while a prompt was up: it was answered, so look at the screen now.
    if (patch.state !== undefined && patch.state !== live.sig.state && live.sig.prompt) this.checkScreen(s, live)
    Object.assign(live.sig, patch)
    const st = cli.status(live.sig, s.status)
    if (!st || st === s.status) return
    void writeFile(join(STATE, `${s.id}.status`), st).then(() => this.refreshStatus(s))
  }

  /**
   * Read the session's screen (a moment after output settles) for a prompt that waits for me. Output that never
   * settles is still read every SCREEN_MAX_WAIT_MS: agy's spinner redraws several times a second while it works, and
   * an answered prompt stayed on the session (attention, its card, the Inbox) until the turn ended.
   */
  private checkScreen(s: Session, live: Live): void {
    const now = Date.now()
    live.checkFrom ??= now
    if (live.check && now - live.checkFrom >= SCREEN_MAX_WAIT_MS) return
    clearTimeout(live.check)
    live.check = setTimeout(() => {
      live.check = undefined
      live.checkFrom = undefined
      if (this.live.get(s.id) !== live) return
      const st = this.cli(s).readScreen(this.screenNow(live))
      const p = st.prompt
      // A frame read mid-redraw can lack a prompt (or dialog) that is still up: it counts as gone when a second read agrees.
      if (!modalUp(st) && (s.ask || live.sig.prompt) && !live.promptGone) {
        live.promptGone = true
        // The second read comes in 250 ms, whatever the output does meanwhile.
        live.checkFrom = Date.now() - SCREEN_MAX_WAIT_MS
        this.checkScreen(s, live)
        return
      }
      live.promptGone = false
      let call = p ? matchCall(p, live.calls()) : null
      // An agent's call is in its own transcript; a prompt cut at the top no longer says it is from an agent.
      if (p && (p.title === 'Bash command' || p.title === 'Permission') && (p.from || !call)) {
        call = matchCall(p, live.calls(), this.agentCalls(s, live, p))
        if (!call) this.agentCallsAgain(s, live)
      }
      const kind = p ? promptKind(p) : null
      const ask = p
        ? {
            title: p.title,
            question: p.question,
            detail: call ? callDetail(call) : promptDetail(p),
            // A prompt cut at the top has lost the row that names its agent; the call's transcript still does.
            from: p.from ?? (call?.agent ? `the ${call.agent} agent` : null),
            blocks: deadline(p, s.ask?.blocks),
            call,
            // A prompt whose head is off screen is never taken for a question.
            kind: p.cut ? 'permission' as const : kind!,
            options: kind === 'question' && !p.cut ? p.choices.filter((c) => !c.submit).map((c) => c.label) : null,
            multi: p.multi
          }
        : dialogAsk(st)
      this.signal(s, { prompt: !!p })
      if (JSON.stringify(ask) === JSON.stringify(s.ask ?? null)) return
      s.ask = ask
      this.changed(s)
      if (!ask) {
        this.flushNotes(s.id)
        this.flushOutbox(s)
      }
    }, 250)
  }

  /**
   * The subagents' calls for a prompt, read once per prompt; a read on the way checks the screen again when done.
   * Until then the last read stands: a redraw half seen must not take the call off the card.
   */
  private agentCalls(s: Session, live: Live, p: Prompt): AgentCalls[] {
    const key = JSON.stringify([p.title, p.from, p.body])
    live.side ??= { key: '', agents: [], tries: 0, loading: false }
    if (live.side.key !== key) {
      live.side.key = key
      live.side.tries = 0
      this.agentCallsAgain(s, live)
    }
    return live.side.agents
  }

  /** Read the subagents' transcripts again: a call can reach the file after its prompt reaches the screen. */
  private agentCallsAgain(s: Session, live: Live): void {
    const side = live.side
    const read = this.cli(s).agentTails
    if (!side || !read || side.loading || side.tries >= 4) return
    side.loading = true
    void (async () => {
      if (side.tries) await new Promise((ok) => setTimeout(ok, 1000))
      side.agents = await read(s).catch(() => side.agents)
      side.tries++
      side.loading = false
      if (live.side === side && this.live.get(s.id) === live) this.checkScreen(s, live)
    })()
  }

  private changed(s: Session): void {
    // A removed session's CLI exits after the removal, and timers and lookups can still hold it. Sending it
    // again would put it back in every app, where the daemon no longer knows it.
    if (!this.all.includes(s)) return
    const held = s.waitsOn
    s.waitsOn = this.waitsOn(s)
    const mine = s.running && s.status === 'waiting' && !s.waitsOn
    // The wait ended and the turn is mine now: this moves the row up, as the end of a turn does.
    if (held && mine) {
      s.wake = this.wake(s)
      if (!s.wake) s.activeAt = new Date().toISOString()
    }
    void this.registry.save()
    this.emit({ type: 'session', session: s })
    // The user's prompt had its "your turn" with this update (shared/held.mts ringFor).
    if (mine) this.owed.delete(s.id)
    // A helper's change can end or start its lead's wait.
    if (s.parent) this.rehold(s.parent)
  }

  /** What will come back on its own to a session whose turn ended (see shared/waiting.mts). */
  private waitsOn(s: Session): WaitsOn | null {
    if (!s.running || s.status !== 'waiting') return null
    const owed = new Set<string>([...(this.typed.get(s.id) ?? [])])
    for (const k of this.notes.get(s.id)?.keys() ?? []) owed.add(k.split(':')[0])
    for (const id of this.owing) if (this.find(id)?.parent === s.id) owed.add(id)
    const helpers = helpersOwed(s.id, this.all, owed)
    const agents = this.live.get(s.id)?.agents() ?? 0
    const needs = helpersNeedingYou(s.id, this.all).map((c) => c.key ?? c.name)
    return helpers || agents ? { helpers, agents, ...(needs.length ? { needs } : {}) } : null
  }

  /** Send the session again when what it waits for changed. */
  private rehold(id: string): void {
    const s = this.all.find((x) => x.id === id)
    if (s && JSON.stringify(this.waitsOn(s)) !== JSON.stringify(s.waitsOn ?? null)) this.changed(s)
  }

  list(): Session[] {
    return this.all
  }

  /** Set what the session tools keep on a session (daemon/session-tools.mts), then save and send it. */
  update(s: Session, patch: Partial<Pick<Session, 'results' | 'proposals' | 'stuck' | 'managerIcon' | 'awayBrief' | 'auto' | 'pick' | 'escalation'>>): void {
    Object.assign(s, patch)
    this.changed(s)
  }

  /**
   * Sessions whose account id is not in the list (renamed, or from before accounts, which ran on ~/.claude)
   * belong to the account with their config dir, if there is one. The config dir itself never changes.
   */
  reconcile(accounts: Account[]): void {
    for (const s of this.all) {
      // Accounts are Claude Code logins; other CLIs run on their own.
      if (agentOf(s) !== 'claude') continue
      if (s.account && accounts.some((a) => a.id === s.account)) continue
      const dir = s.configDir ?? null
      const id = accounts.find((a) => sessionConfigDir(a) === dir)?.id ?? s.account ?? null
      if (id === s.account && s.configDir !== undefined) continue
      s.account = id
      s.configDir = dir
      this.changed(s)
    }
  }

  find(idOrKey: string): Session | undefined {
    return this.all.find((s) => s.id === idOrKey) ?? this.all.find((s) => s.key === idOrKey)
  }


  setCompactWindow(tokens: number | null): void {
    this.opts.autoCompactWindow = tokens
  }

  setDefaults(model: string, effort: string, agyModel: string | null = null, codex?: CodexDefaults): void {
    this.opts.model = model
    this.opts.effort = effort
    this.opts.agyModel = agyModel
    if (codex) this.opts.codex = codex
  }

  /** Stop and resume: new settings apply, the conversation goes on. */
  async restart(s: Session, cols?: number, rows?: number): Promise<Session> {
    this.cancelSelfArchive(s, { k: 'gone' })
    const live = this.live.get(s.id)
    if (live) {
      live.stopping = true
      await new Promise<void>((ok) => {
        live.pty.onExit(() => ok())
        live.pty.kill()
        setTimeout(ok, 4000)
      })
    }
    return this.resume(s, cols, rows)
  }

  private spawn(s: Session, l: Launch, cols = 120, rows = 34): void {
    // Windows: node-pty's own ConPTY (conpty.dll and OpenConsole.exe), newer than the one built into Windows. With
    // the built-in one, processes on the CI runner did not exit after their sessions were killed.
    const terminal = 'open' in l ? null : pty.spawn(l.command, l.args, {
      name: 'xterm-256color', cols, rows, cwd: s.dir, env: sessionEnv(process.env, l.env, s), useConptyDll: true
    })
    const p = 'open' in l ? l.open(codexProfileEnv(sessionEnv(process.env, {}, s), s.codexProfile?.home), {
      state: (state, wake) => {
        if (wake !== undefined && !!s.wake !== wake) {
          s.wake = wake
          this.changed(s)
        }
        this.signal(s, { state })
      },
      thread: (id) => this.setAgentId(s, id),
      approval: (approval) => {
        s.codexApproval = approval
        s.ask = approval ? { title: approval.title, question: approval.reason, detail: approval.detail, kind: 'permission' } : null
        this.signal(s, { pending: !!approval })
        this.changed(s)
        if (!approval) this.flushOutbox(s)
      },
      background: (terminals) => {
        s.codexBackground = terminals
        s.bgCommands = terminals.filter((terminal) => !terminal.outcome).length
        this.changed(s)
      },
      agents: (count, turns) => {
        if (s.agents !== count || JSON.stringify(s.codexChildTurns ?? {}) !== JSON.stringify(turns)) {
          s.agents = count
          s.codexChildTurns = turns
          this.changed(s)
        }
      },
      live: (info) => {
        if (JSON.stringify(info) !== JSON.stringify(s.live)) {
          s.live = info
          this.changed(s)
        }
      }
    }) : terminal!
    // A little scrollback, so an exit keeps the lines above the last screen (see exitLines).
    const term = new headless.Terminal({ cols, rows, scrollback: 100, allowProposedApi: true })
    const sig: Signals = { state: null, pending: false, osc: null, prompt: false, children: 0, started: !!s.agentId }
    const since = Date.now()
    const live: Live = { pty: p, buffer: '', listeners: new Set(), term, since, sig, children: new Set(), ...this.followTasks(s, since) }
    this.live.set(s.id, live)
    // agy says through OSC 9 that a tool waits for confirmation or that its turn is over.
    const cli = this.cli(s)
    if (cli.osc)
      term.parser.registerOscHandler(9, (text) => {
        const osc = cli.osc!(text)
        if (osc) this.signal(s, { osc })
        return true
      })
    s.running = true
    s.exit = null
    p.onData((d) => {
      live.buffer = (live.buffer + d).slice(-SCROLLBACK)
      for (const l of live.listeners) l(d)
      term.write(d)
      if (terminal) this.checkScreen(s, live)
    })
    p.onExit(({ exitCode, signal }) => {
      clearTimeout(live.check)
      if (process.platform === 'win32' && terminal) releaseConpty(terminal)
      this.dictations.get(s.id)?.dispose()
      this.dictations.delete(s.id)
      live.unfollow()
      if (this.live.get(s.id) === live) this.live.delete(s.id)
      s.ask = null
      if (s.agent === 'codex') {
        s.codexApproval = null
        delete s.codexChildTurns
        delete s.codexBackground
        s.agents = 0
      }
      const ours = live.stopping || this.stopping
      const done = (lines: string[]): void => {
        term.dispose()
        if (this.stopping) return
        // Resumed in the meantime: that process is the session now.
        if (this.live.has(s.id)) return
        s.running = false
        s.bgCommands = 0
        s.archiveAfterTurn = stepArchive(s.archiveAfterTurn ?? null, { k: 'gone' })
        if (!ours) s.exit = { code: signal ? null : exitCode, signal: signal || null, at: new Date().toISOString(), afterMs: Date.now() - live.since, lines }
        // A helper that failed: its lead hears it now instead of waiting for a report that never comes. Queued
        // before the update, so its lead never looks done in between.
        if (!ours && s.parent && failedExit(s.exit)) this.queueNote(s, exitNote(s, s.exit), 'exit')
        this.changed(s)
      }
      if (ours) return done([])
      // The last output may still be in the terminal's write queue: read the screen once it is drawn.
      term.write('', () => {
        const b = term.buffer.active
        const lines: string[] = []
        for (let y = 0; y < b.length; y++) {
          const l = b.getLine(y)
          // A long line the terminal wrapped is one line again.
          if (l?.isWrapped && lines.length) lines[lines.length - 1] += l.translateToString(true)
          else lines.push(l?.translateToString(true) ?? '')
        }
        done(exitLines(lines))
      })
    })
    this.changed(s)
    // A lead that comes back takes the notes that waited for it (once it is up, see flushNotes).
    this.flushNotes(s.id)
  }

  /** The session's transcript path, once there is one (agy names it with its first prompt). Null when stopped first. */
  private async transcriptOf(s: Session, stopped: () => boolean): Promise<string | null> {
    for (;;) {
      const path = this.cli(s).transcriptPath(s)
      if (path || stopped()) return path
      await new Promise((ok) => setTimeout(ok, 1000))
    }
  }

  /** Follow a session's transcript from the start, also one that does not exist yet. */
  followTranscript(s: Session, onItems: (items: TranscriptItem[]) => void): () => void {
    let stop = (): void => {}
    let stopped = false
    void this.transcriptOf(s, () => stopped).then((path) => {
      if (path && !stopped) stop = follow(path, onItems, { parser: this.cli(s).parser() })
    })
    return () => {
      stopped = true
      stop()
    }
  }

  /**
   * The task list for the tab, the list and the chat, and what else the hooks report. The transcript has the
   * history but Claude Code writes it in batches; the hook file has each call as it happens. History first, so
   * a new plan replaces an old one in order.
   */
  private followTasks(s: Session, since: number): Pick<Live, 'unfollow' | 'readTasks' | 'calls' | 'agents'> {
    const cli = this.cli(s)
    const tasks = new TaskList()
    // Background agents this process started that have not reported back. Older ones died with an earlier process.
    const bg = new Background()
    let agents = 0
    const countCommands = (): void => {
      if (s.agent === 'codex') return
      const n = commandsIn(bg.list(), since)
      if (n === (s.bgCommands ?? 0)) return
      s.bgCommands = n
      this.changed(s)
    }
    const countAgents = (reported: boolean): void => {
      const n = agentsIn(bg.list(), since)
      if (n === agents) return
      const apply = (): void => {
        const now = agentsIn(bg.list(), since)
        if (now === agents) return
        agents = now
        this.rehold(s.id)
      }
      // One stopped with TaskStop, or one whose own transcript says it finished, is done at once.
      if (n > agents || !reported) return apply()
      const t = setTimeout(() => {
        this.timers.delete(t)
        apply()
      }, this.opts.agentGraceMs ?? AGENT_GRACE_MS)
      this.timers.add(t)
    }
    // Tool calls without a result: a permission prompt is about one of them.
    const calls = new Map<string, TranscriptItem>()
    // Calls auto mode blocked in the turn (shared/blocked.mts): the list and the notification say so once it ends.
    const blocks = new TurnBlocks()
    const track = (items: TranscriptItem[]): void => {
      this.opts.onItems?.(s, items)
      blocks.add(items)
      if (JSON.stringify(blocks.value) !== JSON.stringify(s.blocked ?? null)) {
        s.blocked = blocks.value
        this.changed(s)
      }
      const reported = bg.reported
      bg.add(items)
      countAgents(bg.reported > reported)
      countCommands()
      let tool = false
      // A turn record counts only for a turn that is mine (see refreshStatus): not while the Stop hook's status is
      // still on its way, and not while helpers or agents work on.
      const mine = s.status !== 'working' && !this.waitsOn(s) && !s.wake
      const active = latestActivity(mine ? items : items.filter((i) => i.k !== 'turn'), s.activeAt)
      if (active !== (s.activeAt ?? null)) {
        s.activeAt = active
        this.changed(s)
      }
      for (const i of items)
        if (i.k === 'user' && !i.queued) this.autoTitle(s, i.text)
        else if (i.k === 'tool') {
          // The advisor runs on the server and never asks for permission.
          if (i.tool !== 'advisor') calls.set(i.id, i)
          tool = true
        } else if (i.k === 'result') calls.delete(i.id)
        // A call left without a result when its turn ended (interrupted, killed) waits for nothing.
        else if (i.k === 'turn') calls.clear()
      // The call can reach the transcript after its prompt reached the screen.
      const live = this.live.get(s.id)
      if (tool && ready && live && s.ask) this.checkScreen(s, live)
    }
    const hookFile = cli.hookFile(s)
    let hookAt = 0
    let ready = false
    let stop = (): void => {}
    let stopped = false
    const apply = (): void => {
      const list = tasks.tasks()
      if (JSON.stringify(list) === JSON.stringify(s.tasks ?? null)) return
      s.tasks = list
      this.changed(s)
    }
    let reading: Promise<void> = Promise.resolve()
    const readTasks = (): void => {
      if (stopped) return
      reading = reading.then(async () => {
        const { lines, next } = await readLines(hookFile, hookAt)
        hookAt = next
        if (!lines.length || stopped) return
        for (const l of lines) {
          const h = cli.readHook(l)
          if (h.agentId && !s.agentId) this.setAgentId(s, h.agentId)
          if (h.child) this.children(s, (c) => c.add(h.child!))
          if (h.idle) this.children(s, (c) => c.clear())
          if (h.items?.length) early.push(...h.items)
        }
        if (ready) flush()
      })
    }
    // Hook items wait for the transcript's history, so they land after it.
    const early: TranscriptItem[] = []
    const flush = (): void => {
      if (!early.length) return
      tasks.add(early.splice(0))
      apply()
    }
    void (async () => {
      const path = await this.transcriptOf(s, () => stopped)
      if (!path || stopped) return
      // One parser for history and what follows: agy pairs results with the calls before them.
      const parser = cli.parser()
      const { lines, next } = await readLines(path)
      if (stopped) return
      const history = parseLines(lines, parser)
      tasks.add(history)
      track(history)
      ready = true
      readTasks()
      await reading
      flush()
      apply()
      stop = follow(
        path,
        (items) => {
          tasks.add(items)
          track(items)
          apply()
        },
        { from: next, parser }
      )
    })().catch(() => {})
    // fs.watch can miss events: look now and then as well.
    const poll = setInterval(readTasks, 2000)
    return {
      unfollow: () => {
        stopped = true
        clearInterval(poll)
        stop()
      },
      readTasks,
      calls: () => [...calls.values()],
      agents: () => agents
    }
  }

  /** The subagent conversations of an agy session at work: one started, or the whole tree went idle. */
  private children(s: Session, change: (c: Set<string>) => void): void {
    const live = this.live.get(s.id)
    if (!live) return
    change(live.children)
    if (live.children.size !== (s.agents ?? 0)) {
      s.agents = live.children.size
      this.changed(s)
    }
    this.signal(s, { children: live.children.size })
  }

  async start(req: StartRequest): Promise<Session> {
    let dir = startDir(req.dir)
    if (!existsSync(dir)) throw new Error(`no such directory: ${dir}`)
    const accounts = await this.opts.accounts()
    this.reconcile(accounts)
    if (req.account && !accounts.some((a) => a.id === req.account)) throw new Error(`no account "${req.account}" in config.json`)
    // Helpers run with their lead's CLI unless they ask for another.
    const parent = req.parent ? this.find(req.parent) : undefined
    if (req.parent && !parent) throw new Error(`no session ${req.parent}`)
    if (parent && kindOf(parent) === 'helper') throw new Error('a helper cannot start helpers of its own')
    // "Auto" (New session, or start_helper without a model): a tier from a cheap classifier picks agent, model and
    // effort. It never stops a start: without the option, or when the pick fails, the defaults apply as before.
    const auto = req.model === AUTO_MODEL || (!!parent && !req.model && !req.manager && !!this.opts.models && (await this.opts.models.helpers().catch(() => false)))
    if (req.model === AUTO_MODEL) req = { ...req, model: undefined }
    // A start checked before (clarify): that call's pick and notes. A start that chose its model keeps no pick, so
    // the escalation and the history leave it alone.
    const pre = !req.manager ? (this.opts.models?.checked?.({ ...req, dir }) ?? null) : null
    const pick = auto && this.opts.models && !req.manager ? (pre?.pick ?? (await this.opts.models.pick({ ...req, dir }, parent).catch(() => null))) : null
    const notes = pre?.notes ?? pick?.notes ?? []
    const agent: AgentKind = isAgentKind(req.agent) ? req.agent : pick ? pick.agent : parent ? agentOf(parent) : 'claude'
    const profileId = req.codexProfile
    if (profileId !== undefined && (agent !== 'codex' || typeof profileId !== 'string' || !profileId)) throw new Error('Choose a Codex profile only for a Codex session')
    const codexProfile = agent === 'codex' && profileId === undefined
      ? parent?.codexProfile
      : profileId && profileId !== DEFAULT_CODEX_PROFILE.id ? await this.opts.codexProfile?.(profileId) : undefined
    if (profileId && profileId !== DEFAULT_CODEX_PROFILE.id && !codexProfile) throw new Error('No such Codex profile')
    if (codexProfile) await assertCodexSessionHome(codexProfile)
    const lead = parent ?? null
    // A lead from before leads read their repository's rules (or a plain session then): read them now, once.
    if (lead && lead.repoRules === undefined) lead.repoRules = await repoRules(lead.dir)
    const account = agent === 'claude' ? pickAccount(accounts, this.all, { ...req, dir }) : null
    const id = randomUUID()
    // A session without a ticket is named after what it was asked to do.
    const fromPrompt = req.prompt && !req.prompt.startsWith('/') ? title(req.prompt) : null
    const name = req.name ?? req.key ?? fromPrompt ?? dir.split('/').pop()!
    // A start that names no model gets its account's default, else config.json's (startDefaults).
    const fallback = agent === 'claude' ? startDefaults({ model: this.opts.model, effort: this.opts.effort, accounts }, account?.id) : agent === 'codex' && !codexProfile ? this.opts.codex ?? null : null
    const fromPick = pick && pick.agent === agent ? pick : null
    const asked = fromPick?.model ?? req.model ?? ''
    const model = MODEL.test(asked) ? asked : (fallback?.model ?? (agent === 'agy' ? (this.opts.agyModel ?? null) : null))
    const acceptedEffort = agent === 'codex' ? CODEX_EFFORT_RE : EFFORT
    const effort = fromPick ? (fromPick.effort ?? fallback?.effort ?? null) : acceptedEffort.test(req.effort ?? '') ? req.effort! : (fallback?.effort ?? null)
    const base = typeof req.base === 'string' && /^[\w./-]+$/.test(req.base) ? req.base : null
    const s: Session = {
      id,
      key: req.key ?? null,
      name,
      nameFrom: nameFrom(req),
      dir,
      prompt: req.prompt && notes.length ? `${req.prompt.trimEnd()}\n\n${notesLine(notes)}` : (req.prompt ?? null),
      createdAt: new Date().toISOString(),
      status: 'new',
      statusAt: null,
      running: false,
      remote: null,
      worktree: null,
      parent: req.parent ?? null,
      account: account?.id ?? null,
      configDir: account ? sessionConfigDir(account) : null,
      ...(codexProfile ? { codexProfile: { ...codexProfile } } : {}),
      ...(agent === 'claude' ? {} : { agent, agentId: null }),
      ...(agent === 'codex' && (model || effort)
        ? { live: { model: model ?? '', modelName: model ?? '', effort, context: 0, window: 0 } }
        : {}),
      ...(req.manager ? { manager: true } : {}),
      ...(pick ? { pick: { ...pick, agent, model, effort } } : {}),
      // Every session may lead helpers. Read once: a helper that edits the file later does not change its lead's rules.
      ...(parent ? { kind: 'helper' as const } : { repoRules: await repoRules(dir) }),
      ...(lead && agent === 'claude' ? helperTools(req) : {}),
      ...(lead && agent === 'codex' && helperTools(req).window ? { window: helperTools(req).window } : {}),
      ...(lead
        ? {
            gates: mergeGates(DEFAULT_GATES, lead.repoRules?.gates ?? [], parseGates(req.gates)).map((g) => ({ ...g, open: null })),
            // Without one from the brief or the repository, config.json's rule applies when the gate is asked.
            ...((isSharedGates(req.sharedGates) ? req.sharedGates : lead.repoRules?.sharedGates)
              ? { sharedGates: isSharedGates(req.sharedGates) ? req.sharedGates : lead.repoRules!.sharedGates }
              : {})
          }
        : {})
    }
    // A ticket session gets its worktree on request; a helper without a ticket too (one named after it).
    if (req.worktree && (req.key || parent)) await this.checkout(s, req.title, base)
    this.all.unshift(s)
    await this.launch(s, model, effort, req.cols, req.rows)
    // The prompt is the first message; one typed later comes through the transcript (followTasks).
    if (s.prompt) this.autoTitle(s, s.prompt)
    void this.refreshRepo(s)
    return s
  }

  /** The repo a new session runs in, right away: its project (shared/projects.mts) should not wait for the first turn. */
  private async refreshRepo(s: Session): Promise<void> {
    const look = this.opts.git ? this.opts.git.repo : mainCheckout
    if (!look || s.repo !== undefined || !existsSync(s.dir)) return
    const repo = await look(s.dir).catch(() => null)
    if (s.repo !== undefined || !this.all.includes(s)) return
    s.repo = repo
    this.changed(s)
  }

  /** A ticket session's own worktree (git), or the reason it runs in its folder (hg, no repository). */
  private async checkout(s: Session, title?: string | null, base?: string | null): Promise<void> {
    // A helper without a ticket: a worktree and branch named after its id, titled with its name.
    const c = await ticketCheckout(s.dir, s.key ?? `h-${s.id.slice(0, 8)}`, title ?? (s.key ? null : s.name), base)
    if ('worktree' in c) {
      s.worktree = c.worktree
      s.dir = c.worktree.path
    } else s.noWorktree = c.none
  }

  /** The process for a new session, with what its kind adds. */
  private async launch(s: Session, model: string | null, effort: string | null, cols?: number, rows?: number): Promise<void> {
    this.spawn(s, await this.cli(s).start(s, { model, effort, role: await this.role(s) }), cols, rows)
  }

  /**
   * What a session's kind adds on every start and resume. A helper: its role prompt (rendered into
   * <STATE>/<id>.prompt.md), the crew's notes folder, its gate hook and permission mode. Any other Claude Code
   * session may lead helpers: the notes folder, and hooks that keep its helpers through a compaction (they say
   * nothing while it has none).
   */
  async role(s: Session): Promise<Role | null> {
    if (s.manager) return this.opts.managerRole ? this.opts.managerRole(s) : null
    const kind = kindOf(s)
    const claude = agentOf(s) === 'claude'
    if (kind !== 'helper') {
      if (!claude) return null
      const notes = crewDir(s.id)
      await mkdir(notes, { recursive: true })
      return { prompt: null, addDirs: [notes], hooks: { preCompact: hookCmd('compact-brief', s.id), afterCompact: hookCmd('crew', s.id) }, window: null }
    }
    const notes = crewDir(s.parent!)
    await mkdir(notes, { recursive: true })
    const text = renderPrompt(await template('helper'), { notes })
    const file = join(STATE, `${s.id}.prompt.md`)
    await writeFile(file, text)
    return {
      prompt: { file, text },
      addDirs: [notes],
      hooks: claude && s.gates?.length ? { gate: hookCmd('gate', s.id) } : {},
      window: s.window ?? null,
      ...(s.tools ? { tools: s.tools } : {}),
      // Helpers start in config.json's mode (default auto), so none waits at a permission prompt at night.
      mode: (await this.helperCfg()).helperMode
    }
  }

  /** A helper saved in its lead's queue before the queue went (2026-12-11): it starts now, as start() would have. */
  private async startSaved(s: Session, q: SavedQueue): Promise<void> {
    if (q.worktree && !s.worktree) await this.checkout(s, q.title, q.base)
    s.createdAt = new Date().toISOString()
    await this.launch(s, q.model, q.effort)
  }

  /** A saved queued helper could not start: it stays stopped, and its lead hears why. */
  private startFailed(s: Session, e: Error): void {
    this.queueNote(s, startErrorNote(s, e.message.trim() || 'unknown error'), 'exit')
    this.changed(s)
  }

  // ---- Helper tools ----------------------------------------------------------------------------------

  /** A helper's question to its lead: noted to the lead at once; the helper's ask_lead call polls for the answer. */
  ask(s: Session, question: string, gate: string | null): string {
    if (!s.parent) throw new Error('only a helper can ask its lead')
    const q = question.trim().slice(0, 4000)
    if (!q) throw new Error('question missing')
    const g = gate && s.gates?.some((x) => x.name === gate) ? gate : gate ? gate.slice(0, 40) : null
    const id = randomUUID().slice(0, 8)
    s.asking = { id, question: q, gate: g, at: new Date().toISOString(), answer: null }
    this.askPolls.set(s.id, Date.now())
    // The question is on its way to the lead: the lead does not look done in between.
    this.owing.add(s.id)
    this.changed(s)
    const asking = s.asking
    void (g ? this.standing(s, g).catch(() => null) : Promise.resolve(null)).then((standing) => {
      this.owing.delete(s.id)
      // Answered or withdrawn while the config was read: no note.
      if (s.asking === asking) {
        this.queueNote(s, askNote(s, q, g, standing), 'ask')
        // A lead that is stopped or archived cannot take the question: a gate's go is the user's at once.
        const lead = this.find(s.parent!)
        if (g && (!lead?.running || lead.archived) && !asking.leadDone) {
          asking.leadDone = true
          this.changed(s)
        }
      } else this.rehold(s.parent!)
    })
    return id
  }

  /** config.json's helper settings (tests pass their own). */
  async helperCfg(): Promise<HelperConfig> {
    return this.opts.helpers ? this.opts.helpers() : parseHelperConfig({})
  }

  /**
   * The standing approval for one of a helper's gates: config.json's, else the one in the lead's repository
   * file as read when the lead started.
   */
  async standing(s: Session, gate: string): Promise<{ rule: Approval; source: string } | null> {
    const own = (await this.helperCfg()).approve[gate]
    if (own) return { rule: own, source: 'config.json' }
    const repo = s.parent ? this.find(s.parent)?.repoRules : null
    const r = repo?.approve[gate]
    return r ? { rule: r, source: repo!.file } : null
  }

  /** The answer to a helper's question, once there is one; the question is done then. */
  pollAsk(s: Session, id: string): { answer: string | null; gone: boolean } {
    if (s.asking?.id !== id) return { answer: null, gone: true }
    this.askPolls.set(s.id, Date.now())
    const answer = s.asking.answer ?? null
    if (answer != null) {
      s.asking = null
      this.changed(s)
    }
    return { answer, gone: false }
  }

  /** The helper's ask_lead call gave up (timeout): a later answer is typed in. */
  dropAsk(s: Session, id: string): void {
    if (s.asking?.id !== id) return
    s.asking = null
    this.askPolls.delete(s.id)
    this.changed(s)
  }

  /**
   * The lead writes to its helper. While the helper's ask_lead call waits, the text is that call's result;
   * otherwise it is typed into the helper: as it is for a message (message_helper), marked as the lead's
   * answer when it answers a question (answer_helper, or a question whose call gave up).
   */
  answer(s: Session, text: string, mode: 'answer' | 'message' = 'answer'): 'tool' | 'typed' {
    const t = text.trim()
    if (!t) throw new Error('text missing')
    const asked = !!s.asking
    const waiting = asked && s.asking!.answer == null && Date.now() - (this.askPolls.get(s.id) ?? 0) < ASK_POLL_GRACE
    if (s.parent) this.notes.get(s.parent)?.delete(`${s.id}:ask`)
    if (waiting) {
      s.asking!.answer = t
      this.changed(s)
      return 'tool'
    }
    if (asked) {
      s.asking = null
      this.changed(s)
    }
    this.say(s, asked || mode === 'answer' ? lateAnswer(t) : t)
    return 'typed'
  }

  /** The repository a folder belongs to (its git common dir), so two worktrees of one repo count as one. */
  private async repoOf(s: Session): Promise<string> {
    const dir = s.cwd && existsSync(s.cwd) ? s.cwd : s.dir
    const known = this.repos.get(dir)
    if (known) return known
    // The git common dir for every folder: a ticket worktree's `repo` is the main checkout's folder, not its .git,
    // so mixing the two never matched a worktree helper with one in the main checkout.
    const repo = (await commonDir(dir).catch(() => null)) ?? (s.worktree ? join(s.worktree.repo, '.git') : dir)
    this.repos.set(dir, repo)
    return repo
  }

  /** The hook asks whether a helper's Bash command may run. An open gate lets one command through, then shuts. */
  async gate(s: Session, command: string): Promise<{ blocked: boolean; message?: string }> {
    const gates = s.gates ?? []
    if (!gates.length || !s.parent) return { blocked: false }
    const mine = await this.repoOf(s)
    let shared = false
    for (const o of this.helpers(this.find(s.parent) ?? s)) {
      if (o.id === s.id || settled(o) || !o.running) continue
      if ((await this.repoOf(o)) === mine) shared = true
    }
    const hit = gatesFor(command, gates, shared, s.sharedGates ?? (await this.helperCfg()).sharedGates)
    if (!hit.length) return { blocked: false }
    // One open gate must not carry a second gated step chained to it: every gate it runs into must be open.
    const shut = hit.find((g) => !g.open)
    if (shut) return { blocked: true, message: gateMessage(shut) }
    const at = new Date().toISOString()
    for (const g of hit) {
      g.open = null
      s.gateLog = markRan(s.gateLog, g.name, command, at)
    }
    this.changed(s)
    return { blocked: false }
  }

  /**
   * Open a helper's gate once. `by` user: a click on a gate card, so the lead gets a note with the user's
   * words. A helper whose ask_lead waits for this gate gets its answer.
   */
  openGate(s: Session, name: string, words: string, by: 'lead' | 'user'): void {
    const g = s.gates?.find((x) => x.name === name)
    if (!g) throw new Error(`${s.name} has no gate "${name}"`)
    const w = words.trim().slice(0, 300)
    if (!w) throw new Error("the user's words are missing")
    this.open(s, g, { by, words: w, at: new Date().toISOString() })
    if (by === 'user') this.queueNote(s, gateOpenedNote(s, name, w), 'gate')
    if (s.asking && s.asking.gate === name && s.asking.answer == null) this.answer(s, `The gate "${name}" is open for one run. The user said: "${w}"`)
  }

  private open(s: Session, g: Gate, open: NonNullable<Gate['open']>): void {
    g.open = open
    s.gateLog = logGate(s.gateLog, { gate: g.name, by: open.by, words: open.words, at: open.at, ...(open.rule ? { rule: open.rule } : {}) })
    this.changed(s)
  }

  /**
   * The lead opens a gate under a standing approval (config.json or the repository's gates.json), without the
   * user's words. "ci-green" holds only while the helper's pull request has checks and all of them passed;
   * LARP looks itself and says what it found.
   */
  async openGateByRule(s: Session, name: string): Promise<{ rule: string; source: string; checked: string }> {
    const g = s.gates?.find((x) => x.name === name)
    if (!g) throw new Error(`${s.name} has no gate "${name}"`)
    const st = await this.standing(s, name)
    if (!st) throw new Error(`no standing approval covers the gate "${name}"; it needs the user's own words`)
    let checked = 'no check needed'
    if (st.rule === 'ci-green') {
      const f = await this.facts(s)
      const pr = f.pr ?? s.pr ?? null
      if (!pr) throw new Error(`"${name}" opens on green CI, and ${s.name} has no pull request`)
      const c = f.checks
      if (!c || c.passed + c.failed + c.pending === 0) throw new Error(`"${name}" opens on green CI, and PR #${pr.number} has no CI checks`)
      if (c.failed) throw new Error(`"${name}" opens on green CI, and PR #${pr.number} has ${c.failed} failing: ${c.failing.join(', ')}`)
      if (c.pending) throw new Error(`"${name}" opens on green CI, and ${c.pending} checks of PR #${pr.number} are still running`)
      checked = `PR #${pr.number}: ${c.passed} checks passed`
    }
    const rule = `${st.rule} (${st.source})`
    this.open(s, g, { by: 'rule', words: `${name}: ${rule}; ${checked}`, at: new Date().toISOString(), rule })
    if (s.asking && s.asking.gate === name && s.asking.answer == null)
      this.answer(s, `The gate "${name}" is open for one run under the standing approval ${rule}.`)
    return { rule: st.rule, source: st.source, checked }
  }

  /** A helper's whole last answer, for read_report. */
  async report(s: Session): Promise<{ text: string | null; at: string | null; chars: number }> {
    const r = await this.cli(s).lastReply(s, 1_000_000).catch(() => null)
    return { text: r?.text ?? null, at: r?.at || null, chars: r?.text.length ?? 0 }
  }

  /** The user said no on a gate card: the gate stays shut, the helper's question gets that answer, the lead a note. */
  holdGate(s: Session, name: string, words: string): void {
    if (!s.gates?.some((x) => x.name === name)) throw new Error(`${s.name} has no gate "${name}"`)
    const w = words.trim().slice(0, 300) || 'Hold'
    this.queueNote(s, gateHeldNote(s, name, w), 'gate')
    if (s.asking && s.asking.gate === name && s.asking.answer == null)
      this.answer(s, `The user holds the gate "${name}": do not run it. The user said: "${w}"`)
  }

  /** A gate opened for a step the helper never ran does not stay open once its work is checked or set aside. */
  private shutGates(s: Session): void {
    for (const g of s.gates ?? []) g.open = null
  }

  /** The lead checked the helper's report against the source. */
  verify(s: Session, evidence: string): Session {
    const e = evidence.trim().replace(/\s+/g, ' ').slice(0, 300)
    if (!e) throw new Error('evidence missing: one line of what you checked')
    s.verified = { at: new Date().toISOString(), evidence: e }
    this.shutGates(s)
    this.changed(s)
    return s
  }

  /** Archive one helper: only once verified, or with `force` and a reason its card shows. */
  archiveHelper(s: Session, force = false, reason = ''): Session {
    if (!s.verified && !(force && reason.trim())) throw new Error(`${s.name} is not verified; verify it first, or pass force with a reason`)
    if (!s.verified) s.archiveReason = reason.trim().slice(0, 300)
    this.shutGates(s)
    this.setArchived(s, true)
    this.changed(s)
    return s
  }

  /**
   * archive_self: the session asks to be archived. It is only marked now, in the middle of its turn; archiveTurn
   * archives it once the turn has ended, and the user's next message calls it off (shared/self-archive.mts).
   */
  archiveSelf(s: Session): Session {
    if (s.archived) throw new Error(`${s.name} is archived already`)
    if (!this.live.has(s.id)) throw new Error(`${s.name} is not running`)
    // A lead must not leave helpers behind at work: their notes would go to an archived lead and be dropped.
    const busy = this.helpers(s).filter((h) => !h.archived && h.running)
    if (busy.length)
      throw new Error(
        `not archived: ${busy.map((h) => h.key ?? h.name).join(', ')} still ${busy.length === 1 ? 'runs' : 'run'} under this session. Stop or archive ${busy.length === 1 ? 'it' : 'them'} first, or ask the user.`
      )
    s.archiveAfterTurn = { at: new Date().toISOString(), turnEnded: null }
    this.changed(s)
    return s
  }

  /** Something the user sent, or the process went away: the archive the session asked for is off. */
  cancelSelfArchive(s: Session, e: ArchiveEvent = { k: 'user' }): void {
    if (!s.archiveAfterTurn) return
    s.archiveAfterTurn = stepArchive(s.archiveAfterTurn, e)
    this.changed(s)
  }

  /** A status change of a session that asked to be archived: once its turn ended and the reply had time to land, archive it. */
  private archiveTurn(s: Session, st: Status): void {
    const at = new Date().toISOString()
    s.archiveAfterTurn = stepArchive(s.archiveAfterTurn ?? null, { k: 'status', status: st, at })
    if (st === 'waiting') void this.archiveOnceWritten(s, at)
  }

  /**
   * The grace after the turn's end, then the archive, once the transcript has an answer written after the call.
   * Claude Code writes the transcript in batches, and stopping it before the last one would lose the reply. A turn
   * that ends with no text after the call is archived after three graces more.
   */
  private async archiveOnceWritten(s: Session, endedAt: string): Promise<void> {
    const ms = this.opts.selfArchiveMs ?? SELF_ARCHIVE_MS
    const wait = (n: number): Promise<void> =>
      new Promise((ok) => {
        const t = setTimeout(() => {
          this.timers.delete(t)
          ok()
        }, n)
        this.timers.add(t)
      })
    const due = (): boolean => !this.stopping && this.all.includes(s) && !s.archived && archiveDue(s.archiveAfterTurn, s.status, endedAt)
    await wait(ms)
    for (const until = Date.now() + 3 * ms; due(); await wait(Math.max(50, ms / 4))) {
      const reply = await this.cli(s).lastReply(s).catch(() => null)
      const asked = Date.parse(s.archiveAfterTurn!.at)
      if ((reply?.at && Date.parse(reply.at) >= asked) || Date.now() >= until) {
        // A background agent still at work reports back in a turn of its own, and archiving would stop it: the
        // archive waits for the end of that turn.
        // One that waits on its own background work counts as well, though its files say it finished.
        if (this.live.get(s.id)?.agents() || (await this.cli(s).runningAgents(s).catch(() => 0))) return
        if (due()) this.archivedBySelf(s)
        return
      }
    }
  }

  /** The archive the session asked for: the app's Archive (stop the process, set archived), noted as its own. */
  private archivedBySelf(s: Session): void {
    // A helper's crew card says why it went without being verified.
    if (s.parent && !s.verified && !s.archiveReason) s.archiveReason = 'it archived itself'
    // Set before the archive, so the event that says archived already says by whom (the app's toast).
    s.archivedBySelf = new Date().toISOString()
    this.shutGates(s)
    this.rename(s, undefined, undefined, true)
  }

  /** The roster, or '' while the session never started a helper (its compaction hooks say nothing then). */
  crew(lead: Session): string {
    const hs = this.helpers(lead)
    return hs.length ? crewText(lead, hs) : ''
  }

  compactBrief(lead: Session): string {
    const hs = this.helpers(lead)
    return hs.length ? compactBrief(lead, hs) : ''
  }

  /** What LARP sees of a helper's work right now: branch, commits, PR, checks, uncommitted files. */
  async facts(s: Session): Promise<HelperFacts> {
    const dir = s.cwd && existsSync(s.cwd) ? s.cwd : s.dir
    await this.refreshGit(s)
    return (this.opts.git?.facts ?? helperFacts)(dir, s.pr ?? null)
  }

  /** `helpers`: archiving or unarchiving a lead does the same to all its helpers (an archived one is stopped). */
  rename(s: Session, name: string | undefined, key: string | null | undefined, archived?: boolean, helpers = false): Session {
    if (name?.trim()) this.setName(s, name, 'user')
    if (key !== undefined) s.key = key?.trim() || null
    if (archived !== undefined) {
      for (const x of helpers ? [s, ...this.helpers(s)] : [s]) {
        if (x !== s && x.archived === archived) continue
        this.setArchived(x, archived)
        if (x !== s) this.changed(x)
      }
    }
    this.changed(s)
    return s
  }

  /**
   * A new name and where it came from. The same name again (a rename dialog confirmed unchanged, a key edited)
   * keeps its source, so a fallback stays open to an automatic title.
   */
  private setName(s: Session, name: string, from: NameFrom): void {
    const n = name.trim().replace(/\s+/g, ' ').slice(0, 80)
    if (!n || n === s.name) return
    s.name = n
    s.nameFrom = from
  }

  /** rename_session: a session renames itself, or a lead one of its helpers. The name counts as the user's. */
  renameBy(s: Session, name: string): Session {
    const n = name.trim()
    if (!n) throw new Error('name missing')
    this.setName(s, n, 'user')
    this.changed(s)
    return s
  }

  /**
   * After a session's first message: once, in the background, a short title from a small model. It replaces the
   * name only while that is still the fallback it was when asked (shared/auto-title.mts mayTitle); a failure or a
   * timeout leaves it as it is. A session without a Claude Code login of its own (agy) asks with a signed-in
   * account, or not at all.
   */
  private autoTitle(s: Session, message: string): void {
    const on = this.opts.autoTitles
    // The manager's name comes from Settings → Manager.
    if (!on || s.manager || !wantsTitle(s, message) || !this.all.includes(s)) return
    s.titleAsked = new Date().toISOString()
    this.changed(s)
    const asked = s.name
    void (async () => {
      if (!(await on().catch(() => false))) return
      const configDir = agentOf(s) === 'claude' ? (s.configDir ?? null) : signedInDir(await this.opts.accounts().catch(() => []))
      if (configDir === undefined) return
      const { title } = await askTitle({ claude: this.opts.claude, configDir, message, cwd: join(STATE, 'title'), timeoutMs: this.opts.titleTimeoutMs })
      if (!title || this.stopping || !this.all.includes(s) || !mayTitle(s, asked)) return
      this.setName(s, title, 'auto')
      this.changed(s)
    })().catch(() => {})
  }

  private setArchived(s: Session, on: boolean): void {
    if (on && !s.archived) s.archivedAt = new Date().toISOString()
    s.archived = on
    s.archiveAfterTurn = null
    if (!on) {
      s.archivedBySelf = null
      s.archivedAt = null
      return
    }
    this.kill(s)
    this.notes.delete(s.id)
    this.sent.delete(s.id)
    this.outbox.delete(s.id)
  }

  /** Put a session in a project by hand (an id), in none (null), or back to its folders (undefined). */
  setProject(s: Session, project: string | null | undefined): Session {
    if (project === undefined) delete s.project
    else s.project = project
    this.changed(s)
    return s
  }

  /** A project is gone: the sessions put in it by hand go back to their folders. Returns their ids. */
  dropProject(id: string): string[] {
    const moved = this.all.filter((x) => x.project === id)
    for (const s of moved) this.setProject(s, undefined)
    return moved.map((s) => s.id)
  }

  helpers(s: Session): Session[] {
    return this.all.filter((x) => x.parent === s.id)
  }

  /** Put away the lead's helpers that are done (stopped, or their turn over); ones at work or waiting for the user stay. */
  archiveFinished(s: Session): Session[] {
    const done = this.helpers(s).filter((x) => !x.archived && finished(x))
    for (const x of done) {
      this.setArchived(x, true)
      this.changed(x)
    }
    return done
  }

  /** A stopped session continues where it was (claude --resume <id>). */
  async resume(s: Session, cols?: number, rows?: number): Promise<Session> {
    // Archived and taken back at once: the old process is still on its way out, and its exit would mark the new one
    // stopped. Its exit handler drops it from `live`, so while it is there the exit has not come yet.
    const old = this.live.get(s.id)
    if (old?.stopping) await new Promise<void>((ok) => (old.pty.onExit(() => ok()), setTimeout(ok, 4000)))
    if (this.live.has(s.id)) return s
    await assertCodexSessionHome(s.codexProfile)
    // A resumed claude sits at its prompt: my turn, whatever the last status was.
    await writeFile(join(STATE, `${s.id}.status`), 'waiting')
    // In memory too: at daemon start the file watcher is not up yet, and a lead marked working would hold its notes.
    s.status = 'waiting'
    const cli = this.cli(s)
    const role = await this.role(s)
    // Its process failed before it had a conversation (a helper that exited at start): `claude --resume` would
    // only say "No conversation found", so it starts anew and gets its prompt.
    const path = cli.transcriptPath(s)
    const never = failedExit(s.exit) && !(path && existsSync(path))
    const back = never ? null : await cli.resume(s, role)
    if (back) {
      this.spawn(s, back, cols, rows)
      return s
    }
    // Nothing to resume (agy stopped before its first prompt made a conversation): start it again.
    await writeFile(join(STATE, `${s.id}.status`), 'new')
    s.status = 'new'
    this.spawn(s, await cli.start(s, { model: null, effort: null, role }), cols, rows)
    return s
  }

  /** Follow a session's terminal; returns the scrollback so far and a function to stop following. */
  attach(s: Session, onData: (d: string) => void): { scrollback: string; detach: () => void } | null {
    const live = this.live.get(s.id)
    if (!live) return null
    live.listeners.add(onData)
    return { scrollback: live.buffer, detach: () => live.listeners.delete(onData) }
  }

  approveCodex(s: Session, id: string, decision: CodexDecision): boolean {
    return this.live.get(s.id)?.pty.approve?.(id, decision) ?? false
  }

  setCodexModel(s: Session, model: string | null, name: string, effort: string | null): void {
    s.live = { model: model ?? '', modelName: name, effort, context: s.live?.context ?? 0, window: s.live?.window ?? 0 }
    this.changed(s)
  }

  compactCodex(s: Session): boolean {
    return this.live.get(s.id)?.pty.compact?.() ?? false
  }

  async startCodexBackground(s: Session, command: string): Promise<void> {
    const pty = this.live.get(s.id)?.pty
    if (!pty?.startBackground) throw new Error('This Codex session cannot start background commands.')
    await pty.startBackground(command)
  }

  async stopCodexBackground(s: Session, itemId: string, processId: string): Promise<boolean> {
    return await this.live.get(s.id)?.pty.stopBackground?.(itemId, processId) ?? false
  }

  async controlCodexChild(s: Session, id: string, turnId: string, action: CodexChildAction): Promise<boolean> {
    return await this.live.get(s.id)?.pty.controlChild?.(id, turnId, action) ?? false
  }

  interrupt(s: Session): boolean {
    const process = this.live.get(s.id)?.pty
    if (!process?.interrupt) return false
    process.interrupt()
    return true
  }

  input(s: Session, d: string): void {
    if (sends(d)) {
      this.cancelSelfArchive(s)
      this.owe(s)
    }
    this.live.get(s.id)?.pty.write(d)
  }

  /**
   * Dictation from the chat view: `start` holds Space in Claude Code's voice mode, `stop` lets go and returns
   * the words (taken out of Claude Code's prompt box), `cancel` lets go and drops them.
   */
  async voice(s: Session, action: 'start' | 'keep' | 'stop' | 'cancel'): Promise<{ text: string | null; draft?: string | null }> {
    const live = this.live.get(s.id)
    if (!live) throw new Error('session is not running')
    if (this.cli(s).kind !== 'claude') throw new Error('dictation needs a Claude Code session')
    if (!s.voice) throw new Error('this session started without voice dictation; restart it to dictate')
    let d = this.dictations.get(s.id)
    if (action === 'start') {
      if (!d) {
        const b = live.term.buffer
        const rows = (): IBufferLine[] =>
          Array.from({ length: live.term.rows }, (_, y) => b.active.getLine(b.active.viewportY + y)).filter((l) => !!l)
        const made: Dictation = new Dictation(
          s.id,
          {
            write: (x) => live.pty.write(x),
            screen: () => rows().map((l) => l.translateToString(true)),
            typed: () => rows().map(undimmed)
          },
          () => this.dictations.get(s.id) === made && this.dictations.delete(s.id)
        )
        d = made
        this.dictations.set(s.id, d)
      }
      try {
        await d.start()
      } catch (e) {
        if (!d.on) this.dictations.delete(s.id)
        throw e
      }
      return { text: null }
    }
    if (!d) return { text: null }
    if (action === 'keep') {
      d.keep()
      return { text: null }
    }
    try {
      const text = await d.finish()
      return { text: action === 'stop' ? text : null, draft: d.draft }
    } finally {
      if (this.dictations.get(s.id) === d) this.dictations.delete(s.id)
    }
  }

  /**
   * Whether the chat view shows the mic for this session, and why it cannot be used (null: it can). Hidden with
   * Settings > Voice dictation off and for other CLIs.
   */
  async voiceCheck(s: Session): Promise<{ show: boolean; reason: string | null }> {
    if (this.cli(s).kind !== 'claude' || (await this.opts.voice?.()) !== true) return { show: false, reason: null }
    const why = await (this.opts.voiceProbe ?? voiceProbe)(this.opts.claude, sessionEnv(process.env, this.opts.env ?? {}, s))
    if (why) return { show: true, reason: why }
    if (s.running && !s.voice) return { show: true, reason: 'This session started before Voice dictation was on. Restart it to dictate.' }
    return { show: true, reason: null }
  }

  /** The screen as it is now, row by row. */
  private screenNow(live: Live): string[] {
    const b = live.term.buffer.active
    const lines: string[] = []
    for (let y = 0; y < live.term.rows; y++) lines.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? '')
    return lines
  }

  /**
   * Answer a question prompt (AskUserQuestion) the way the prompt card does, for the manager's Auto level. The screen
   * is read again now: it must still show the question the manager was told of (`ask`, shared/manager-auto.mts
   * askId), and that must be a question with one answer from Claude Code. A permission, plan approval or folder trust
   * is refused here, whatever asked for it. `choice` names an option; `text` goes into "Type something".
   */
  async answerQuestion(s: Session, o: { ask: string; choice?: string | null; text?: string | null }): Promise<{ question: string; answer: string }> {
    const live = this.live.get(s.id)
    if (!live) throw new Error('session is not running')
    const p = this.cli(s).readScreen(this.screenNow(live)).prompt
    if (!p) throw new Error('no prompt waits')
    const kind = p.cut ? 'permission' : promptKind(p)
    const options = p.choices.filter((c) => !c.submit).map((c) => c.label)
    const no = answerable({ title: p.title, question: p.question, kind, multi: p.multi, options }, s.agent)
    if (no) throw new Error(no)
    if (askId({ title: p.title, question: p.question, options }) !== o.ask) throw new Error('that question is no longer on screen')
    const text = o.text?.trim() ?? ''
    const named = o.choice?.trim() ? choiceOf(p.choices, o.choice) : null
    if (o.choice?.trim() && !named) throw new Error(`no option "${o.choice.slice(0, 60)}"; one of ${options.join(' | ')}`)
    const other = p.choices.find((c) => c.other)
    const c = named ?? (text && other ? other : null)
    if (!c) throw new Error(text ? 'this question takes no typed answer: name an option' : 'choice or text missing')
    const seq = keysFor(p, c, c.other ? text : undefined)
    for (const [i, k] of seq.entries()) {
      if (i) await new Promise((r) => setTimeout(r, 70))
      if (this.live.get(s.id) !== live) throw new Error('session stopped')
      this.input(s, k)
    }
    return { question: [p.title, p.question].filter(Boolean).join(' · ') || 'a question', answer: c.other ? text : c.label }
  }

  /** Stop its process and wait until it is gone (at most `ms`), so what comes next finds it stopped. */
  async stopped(s: Session, ms = 4000): Promise<void> {
    const live = this.live.get(s.id)
    if (!live) return
    const gone = new Promise<void>((ok) => {
      live.pty.onExit(() => ok())
      setTimeout(ok, ms).unref()
    })
    this.kill(s)
    await gone
  }

  /**
   * Switch Claude Code's permission mode by Shift+Tab until the footer shows `target`, as the composer's mode menu
   * does; stops at once when a prompt comes up (Shift+Tab would answer it). For the manager's "auto mode" card,
   * which only the user clicks.
   */
  async cycleMode(s: Session, target: string): Promise<boolean> {
    const live = this.live.get(s.id)
    if (!live || this.cli(s).kind !== 'claude') throw new Error('only a running Claude Code session')
    const read = (): { mode: string | null; prompt: boolean } => {
      const st = this.cli(s).readScreen(this.screenNow(live))
      return { mode: st.mode, prompt: !!st.prompt }
    }
    let last = read().mode ?? 'manual'
    for (let i = 0; i < 6; i++) {
      const now = read()
      if (now.prompt) return false
      last = now.mode ?? last
      if (last === target) return true
      this.input(s, '\x1b[Z')
      for (let t = 0; t < 9 && (read().mode ?? last) === last; t++) await new Promise((r) => setTimeout(r, 100))
    }
    return (read().mode ?? last) === target
  }

  /**
   * Open Claude Code's own review of what auto mode blocked: /permissions, then its "Recently blocked" tab (the
   * dialog opens on "Allow"; ←/→ switch tabs). Only for the user, from the chat's notice: LARP types the command
   * and moves to the tab, and the user acts in the Terminal view. `open` is false when a prompt or a turn is under
   * way, or the tab did not come up. Claude Code 2.1.345 keeps the list in its process, so after a resume it is
   * empty: then LARP closes the dialog again (Esc) and says so (`empty`).
   */
  async openBlockReview(s: Session): Promise<{ open: boolean; empty: boolean }> {
    const live = this.live.get(s.id)
    if (!live || this.cli(s).kind !== 'claude') throw new Error('only a running Claude Code session')
    const no = { open: false, empty: false }
    // The screen as it is now: the last check (s.ask) can still hold a dialog that just closed, this one included.
    if (s.status === 'working' || this.menuOnScreen(s)) return no
    const screen = (): string => this.screenNow(live).join('\n')
    const wait = async (re: RegExp, ms: number): Promise<boolean> => {
      for (let t = 0; t < ms / 100; t++) {
        if (re.test(screen())) return true
        await new Promise((r) => setTimeout(r, 100))
      }
      return re.test(screen())
    }
    this.input(s, '/permissions')
    await new Promise((r) => setTimeout(r, 120))
    this.input(s, '\r')
    if (!(await wait(PERMISSION_TABS, 3000))) return no
    for (let i = 0; i < 7 && !RECENT_TAB.test(screen()); i++) {
      if (this.live.get(s.id) !== live) return no
      this.input(s, '\x1b[D')
      await wait(RECENT_TAB, 400)
    }
    if (!RECENT_TAB.test(screen())) return no
    if (NO_RECENT.test(screen())) {
      this.input(s, '\x1b')
      // Until it is gone the dialog still counts as up, and the next Review would be refused.
      for (let t = 0; t < 10 && PERMISSION_TABS.test(screen()); t++) await new Promise((r) => setTimeout(r, 100))
      return { open: false, empty: true }
    }
    return { open: true, empty: false }
  }

  /** A message typed in and sent, as if at the prompt (multi-line text goes in as a paste). */
  /**
   * A prompt or a numbered menu on the screen right now, read without waiting for the screen check: text typed with
   * Enter would pick its first option. A menu the prompt reader does not know still has a cursor on "1.".
   */
  menuOnScreen(s: Session): boolean {
    const live = this.live.get(s.id)
    if (!live) return false
    const b = live.term.buffer.active
    const lines: string[] = []
    for (let y = 0; y < live.term.rows; y++) lines.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? '')
    return modalUp(this.cli(s).readScreen(lines)) || lines.some((l) => /^\s*[❯›>]\s*1[.)]\s/.test(l))
  }

  /** A prompt or dialog is up, by the last screen check or by the screen right now: nothing LARP types may go in. */
  private asking(s: Session): boolean {
    return !!s.ask || this.menuOnScreen(s)
  }

  /** How long until text typed into a session is no longer held back (just started or resumed), in ms. */
  settleLeft(s: Session): number {
    const live = this.live.get(s.id)
    return live ? Math.max(0, live.since + (this.opts.settleMs ?? SETTLE_MS) - Date.now()) : 0
  }

  async sendCodex(s: Session, text: string, images: string[], queue: boolean): Promise<void> {
    const process = this.live.get(s.id)?.pty
    if (!process?.sendMessage) throw new Error('session is not running')
    await process.sendMessage(text, images, queue)
    this.owe(s)
  }

  /**
   * Type text and Enter. `unlessAsking` (LARP's own messages: the manager's, review comments, nudges): while a prompt
   * or dialog is up nothing is typed; the text waits in the session's outbox and goes in once the dialog closes.
   * `held`: the caller keeps the text itself (helper notes) and hears of it instead. Both read the screen again
   * before the text and before its Enter, so the Enter can never pick an answer.
   */
  say(s: Session, text: string, o: { unlessAsking?: boolean; held?: () => void; images?: string[] } = {}): void {
    const live = this.live.get(s.id)
    if (!live) throw new Error('session is not running')
    const gated = !!o.unlessAsking || !!o.held
    const hold = (): void => (o.held ? o.held() : this.hold(s, text))
    if (gated && this.asking(s)) return hold()
    // Messages that waited for a dialog go first, in one message with this one.
    const waiting = o.unlessAsking ? this.outbox.get(s.id) : undefined
    if (waiting?.length) {
      this.outbox.delete(s.id)
      return this.say(s, [...waiting.filter((t) => t !== text), text].join('\n\n'), o)
    }
    if (live.pty.submit) {
      this.owe(s)
      live.pty.submit(text, o.images)
      return
    }
    // A process that just came up drops what is typed into it (seen with agy right after a resume). While the
    // user dictates, the Enter would send the words so far along with this.
    const wait = this.dictations.get(s.id)?.busy ? 500 : Math.max(live.since + (this.opts.settleMs ?? SETTLE_MS), live.typing ?? 0) - Date.now()
    if (wait > 0) {
      const t = setTimeout(() => {
        this.timers.delete(t)
        if (this.live.get(s.id) === live) this.say(s, text, o)
      }, wait)
      this.timers.add(t)
      return
    }
    live.pty.write(text.includes('\n') ? `\x1b[200~${text}\x1b[201~` : text)
    this.owe(s)
    live.typing = Date.now() + 120
    // 80 ms is enough for both CLIs (agy took a 4 KB paste with 20 ms).
    setTimeout(() => {
      // A dialog that came up meanwhile took the text; its Enter would answer the dialog.
      if (gated && this.live.get(s.id) === live && this.menuOnScreen(s)) return hold()
      live.pty.write('\r')
    }, 80)
  }

  /** Keep one of LARP's own messages for when the dialog in the session closes. */
  private hold(s: Session, text: string): void {
    const q = this.outbox.get(s.id) ?? []
    if (!q.includes(text)) q.push(text)
    this.outbox.set(s.id, q.slice(-OUTBOX_MAX))
  }

  /** The messages that waited for a dialog to close go in as one. */
  private flushOutbox(s: Session): void {
    const q = this.outbox.get(s.id)
    if (!q?.length || !s.running || !this.live.has(s.id) || this.asking(s)) return
    this.outbox.delete(s.id)
    this.say(s, q.join('\n\n'), { unlessAsking: true })
  }

  /** LARP's own messages that wait for a dialog in the session to close (for tests). */
  outboxOf(id: string): string[] {
    return [...(this.outbox.get(id) ?? [])]
  }

  resize(s: Session, cols: number, rows: number): void {
    const live = this.live.get(s.id)
    if (live && cols > 1 && rows > 1) {
      live.pty.resize(Math.floor(cols), Math.floor(rows))
      live.term.resize(Math.floor(cols), Math.floor(rows))
    }
  }

  kill(s: Session): void {
    this.cancelSelfArchive(s, { k: 'gone' })
    const live = this.live.get(s.id)
    if (!live) return
    live.stopping = true
    live.pty.kill()
  }

  async remove(s: Session, withWorktree = false): Promise<void> {
    // The worktree first: if it has uncommitted work, nothing is removed.
    if (withWorktree && s.worktree?.created) {
      const others = this.all.some((x) => x.id !== s.id && x.worktree?.path === s.worktree!.path)
      if (!others) await removeWorktree(s.worktree)
    }
    this.kill(s)
    this.all = this.all.filter((x) => x.id !== s.id)
    this.notes.delete(s.id)
    this.sent.delete(s.id)
    this.outbox.delete(s.id)
    this.shown.delete(s.id)
    this.askPolls.delete(s.id)
    if (s.parent) for (const k of ['', ':attention', ':ask', ':gate', ':exit']) this.notes.get(s.parent)?.delete(`${s.id}${k}`)
    // Out of the list means out of every app, also when a file cannot be deleted.
    try {
      for (const f of [...this.cli(s).files(s), join(STATE, `${s.id}.prompt.md`)]) await rm(f, { recursive: true, force: true })
    } finally {
      await this.registry.save()
      this.emit({ type: 'removed', id: s.id })
      if (s.parent) this.rehold(s.parent)
    }
  }

  stopAll(): void {
    this.stopping = true
    this.watcher?.close()
    for (const t of this.timers) clearTimeout(t)
    this.registry.close()
    for (const l of this.live.values()) l.pty.kill()
  }
}
