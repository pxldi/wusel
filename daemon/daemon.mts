// LARP daemon: HTTP + WebSocket on a unix socket (owner-only), see protocol.ts.
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import type { ClientFrame, CodexChildAction, CodexDefaults, DaemonConfig, DaemonEvent, HeldStart, Session, StartRequest, UndoStep } from '../shared/protocol.ts'
import { isHeld } from '../shared/clarify.mts'
import { Sessions, STATE } from './sessions.mts'
import { SOCKET } from './state.mts'
import { HELPER_MODES, isApproval, isHelperMode, isSharedGates, parseApprovals, parseHelperConfig, SHARED_GATES } from '../shared/helpers.mts'
import { parseAccounts, pickAccount } from '../shared/accounts.mts'
import { listening, migrateFromAgentdash, migrateFromWusel, oldAppRunning, oldSocket, renamePairs } from '../shared/migrate.mts'
import { baseDirs, configDir, defaultClaude, expandHome, isPipe } from '../shared/paths.mts'
import { agentInfo, agyUsage, codexModels } from './agent-info.mts'
import { fetchCodexSkills, withCodexAppServer } from './codex-app-server.mts'
import { codexAccountStatus, codexUsage } from './codex-account.mts'
import { assertCodexSessionHome, codexProfileEnv, parseCodexProfiles, validateCodexProfileHomes } from './codex-profiles.mts'
import { DEFAULT_CODEX_PROFILE, type CodexProfile } from '../shared/codex-profiles.mts'
import { followCodexSubagent } from './codex-subagent-transcript.mts'
import { search } from './search.mts'
import { follow } from './transcript.mts'
import { QuestMcp } from './quest-mcp.mts'
import { APP_ID } from '../shared/brand.mts'
import { SessionTools } from './session-tools.mts'
import { isSessionTool } from '../shared/session-tools.mts'
import { AUTO, findProject, membership, type TopicGroup } from '../shared/projects.mts'
import { groupHooks, Projects } from './projects.mts'
import { Manager } from './manager.mts'
import { UsageBoard } from './usage.mts'
import { reportText, usageReport } from '../shared/usage-report.mts'
import { zero } from '../shared/costs.mts'
import { parseManagerConfig, patchManagerConfig } from '../shared/manager.mts'
import { checkFiles, TicketRelay } from './tickets.mts'
import { isTicketTool, isTicketWrite } from '../shared/tickets.mts'
import { ReviewQueue, reviewSettingsOf } from './review-queue.mts'
import { CODEX_EFFORT_RE, type Available, parseModelChoice, patchModelChoice } from '../shared/model-choice.mts'
import { ModelChoice } from './model-choice.mts'
import { sessionConfigDir, startDir } from './sessions.mts'
import { signedInDir } from './auto-title.mts'
import { existsSync } from 'node:fs'
import { agyPath } from './agy-cli.mts'

export { SOCKET }

/** The version of the install this daemon runs from, and when it started (the settings' About shows both). */
const VERSION: string = await readFile(new URL('../package.json', import.meta.url), 'utf8').then(
  (t) => String((JSON.parse(t) as { version?: unknown }).version ?? 'unknown'),
  () => 'unknown'
)
const STARTED = new Date().toISOString()

interface Config {
  /** Give every session the LARP MCP server (lead and helpers). Default true. */
  mcp?: boolean
  claude?: string
  /** The Antigravity CLI executable (default ~/.local/bin/agy). */
  agy?: string
  /** Extra arguments for every agy process. */
  agyArgs?: string[]
  remoteControl?: boolean
  args?: string[]
  /** Tokens, or "auto" for Claude Code's own default. Default 250000. */
  autoCompactWindow?: number | 'auto'
  /** Model alias and effort new sessions start with (default opus, medium). */
  model?: string
  effort?: string
  /** The `agy models` slug new Antigravity sessions start with; missing or null: agy's own choice. */
  agyModel?: string | null
  /** Ask sessions to keep a task list (shown in the app): true (default), false, or your own instruction. */
  taskList?: boolean | string
  /** The logins sessions can run on (see shared/accounts.mts); missing = one account for ~/.claude. */
  accounts?: unknown
  /** The permission mode helpers start in (Claude Code's --permission-mode; default auto). */
  helperMode?: string
  /** Gone with the orchestrator kind: a lead's hand-off to helpers or subagents. Ignored. */
  delegation?: string
  /** How the merge gate applies: when-shared (default), off or always. */
  sharedGates?: string
  /** Standing approvals by gate name: "ci-green" or "always" (e.g. {"merge": "ci-green"}). */
  approve?: Record<string, string>
  /** A session named after its first message gets a short title from a small model (default true). */
  autoTitles?: boolean
  /** Dictation in the chat view through Claude Code's voice mode (default false). */
  voice?: boolean
  /** Session tools turned off for every session (shared/session-tools.mts SESSION_TOOL_NAMES). */
  toolsOff?: string[]
  /** The manager session (shared/manager.mts ManagerConfig); off by default. */
  manager?: unknown
  /** The review queue's settings (shared/review-queue.mts ReviewSettings). */
  review?: unknown
  /** Auto model choice (shared/model-choice.mts ModelChoiceConfig): tier table, Auto for helpers, escalation cards. */
  codex?: Partial<CodexDefaults>
  codexProfiles?: unknown
  modelChoice?: unknown
}

const CONFIG = join(configDir(), 'config.json')
const DEFAULT_COMPACT = 250_000

async function config(): Promise<Config> {
  try {
    return JSON.parse(await readFile(CONFIG, 'utf8')) as Config
  } catch {
    return {}
  }
}

const compactOf = (c: Config): number | null =>
  c.autoCompactWindow === 'auto' ? null : typeof c.autoCompactWindow === 'number' && c.autoCompactWindow >= 100_000 ? c.autoCompactWindow : DEFAULT_COMPACT

const TASK_LIST =
  'Task list: for any request that takes more than one step, call TaskCreate once for every step before you start the work, ' +
  'then TaskUpdate each task to in_progress when you begin it and to completed when you finish it. The user follows your ' +
  'progress in this list. Skip it only for a single-step request or a question.'

/** The accounts in the config; a broken list falls back to the default, so sessions still start. */
async function accounts(): Promise<ReturnType<typeof parseAccounts>> {
  const c = await config()
  try {
    return parseAccounts(c.accounts)
  } catch (e) {
    console.error(`larp: config.json accounts: ${(e as Error).message}`)
    return parseAccounts(undefined)
  }
}

async function codexProfiles(c: Config): Promise<CodexProfile[]> {
  try {
    return await validateCodexProfileHomes(parseCodexProfiles(c.codexProfiles))
  } catch (e) {
    console.error(`larp: config.json codexProfiles: ${(e as Error).message}`)
    return parseCodexProfiles(undefined)
  }
}

async function codexProfile(id: string): Promise<CodexProfile> {
  if (id === DEFAULT_CODEX_PROFILE.id) return { ...DEFAULT_CODEX_PROFILE }
  const profile = (await codexProfiles(await config())).find((p) => p.id === id)
  if (!profile) throw new Error(`No Codex profile called "${id}"`)
  return profile
}

const agyModelOf = (c: Config): string | null => (typeof c.agyModel === 'string' && /^[\w[\].-]+$/.test(c.agyModel) ? c.agyModel : null)
const codexDefaultsOf = (c: Config): CodexDefaults => {
  const x = c.codex ?? {}
  return {
    model: typeof x.model === 'string' && /^[\w[\].-]+$/.test(x.model) ? x.model : null,
    effort: typeof x.effort === 'string' && CODEX_EFFORT_RE.test(x.effort) ? x.effort : null,
    compactAt: typeof x.compactAt === 'number' && Number.isSafeInteger(x.compactAt) && x.compactAt > 0 ? x.compactAt : null,
    approvalsReviewer: x.approvalsReviewer === 'auto_review' ? 'auto_review' : 'user'
  }
}


/** GET and PATCH /config answer with this (shared/protocol.ts DaemonConfig). */
const configView = async (c: Config): Promise<DaemonConfig> => ({
  autoCompactWindow: compactOf(c),
  model: c.model ?? 'opus',
  effort: c.effort ?? 'medium',
  agyModel: agyModelOf(c),
  codex: codexDefaultsOf(c),
  codexProfiles: await codexProfiles(c),
  accounts: await accounts(),
  ...parseHelperConfig(c as Record<string, unknown>),
  autoTitles: c.autoTitles !== false,
  voice: c.voice === true,
  toolsOff: toolsOffOf(c),
  manager: parseManagerConfig(c.manager),
  modelChoice: parseModelChoice(c.modelChoice)
})

const toolsOffOf = (c: Config): string[] => (Array.isArray(c.toolsOff) ? c.toolsOff.filter(isSessionTool) : [])

const taskListOn = (c: Config): boolean => c.taskList !== false

/** --append-system-prompt for the claude processes: the task list LARP shows. Claude Code records the system prompt once
 * per conversation, so a change reaches new sessions only. */
function taskListArgs(c: Config): string[] {
  if (!taskListOn(c) || (Array.isArray(c.args) && c.args.includes('--append-system-prompt'))) return []
  return ['--append-system-prompt', typeof c.taskList === 'string' && c.taskList.trim() ? c.taskList.trim() : TASK_LIST]
}

/** The LARP MCP server as a stdio server entry, the same for every CLI. */
const mcpServer = (): { command: string; args: string[]; env: Record<string, string> } => ({
  command: process.execPath,
  args: ['--no-warnings', join(import.meta.dirname, 'cli.mts'), 'mcp'],
  env: { LARP_SOCKET: SOCKET }
})

/** --mcp-config for the claude processes: the LARP MCP server, only for them (nothing global). */
async function mcpArgs(): Promise<string[]> {
  const file = join(STATE, 'mcp.json')
  await mkdir(STATE, { recursive: true })
  await writeFile(file, JSON.stringify({ mcpServers: { [APP_ID]: mcpServer() } }, null, 2))
  return ['--mcp-config', file]
}

/**
 * The move from LARP's folders (shared/migrate.mts). The old daemon must be gone first: it would go on writing
 * its session list while this one resumes the same sessions. A config folder the old app still has open stays
 * until the app has quit; the new app moves it then.
 */
export function renameOnStart(env: NodeJS.ProcessEnv = process.env, home = homedir()): void {
  const old = oldSocket(env, home)
  if (old !== SOCKET && listening(old))
    throw new Error(`the wusel daemon still runs on ${old}; stop it first: systemctl --user disable --now wusel.service`)
  const holdConfig = oldAppRunning(renamePairs(baseDirs(env, home)).config[0])
  if (holdConfig) console.warn('larp: the wusel app still runs, so its config folder stays until the new app starts')
  migrateFromWusel({ env, home, holdConfig })
  migrateFromAgentdash(env, home)
}

export async function runDaemon(): Promise<void> {
  renameOnStart()
  const cfg = await config()
  const events = new Set<WebSocket>()
  // The manager hears every event the apps hear (daemon/manager.mts); it is made right after the sessions.
  let manager: Manager | null = null
  // The review queue hears them too, with the manager on or off (daemon/review-queue.mts).
  let review: ReviewQueue | null = null
  let models: ModelChoice | null = null
  const emit = (e: DaemonEvent): void => {
    const msg = JSON.stringify(e)
    for (const ws of events) ws.send(msg)
    manager?.observe(e)
    review?.observe(e)
    models?.observe(e)
  }
  const sessions = new Sessions(
    {
      claude: cfg.claude ?? defaultClaude(),
      remoteControl: cfg.remoteControl ?? true,
      args: [
        ...(Array.isArray(cfg.args) ? cfg.args.map(String) : []),
        ...(cfg.mcp === false ? [] : await mcpArgs()),
        ...taskListArgs(cfg)
      ],
      // Claude Code 2.1.332 offers TaskCreate/TaskUpdate to most models only with this set.
      env: taskListOn(cfg) ? { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' } : {},
      autoCompactWindow: compactOf(cfg),
      model: cfg.model ?? 'opus',
      effort: cfg.effort ?? 'medium',
      agyModel: agyModelOf(cfg),
      codex: codexDefaultsOf(cfg),
      codexProfile,
      accounts,
      agy: cfg.agy,
      agyArgs: Array.isArray(cfg.agyArgs) ? cfg.agyArgs.map(String) : [],
      mcp: cfg.mcp === false ? null : mcpServer(),
      helpers: async () => parseHelperConfig((await config()) as Record<string, unknown>),
      autoTitles: async () => (await config()).autoTitles !== false,
      voice: async () => (await config()).voice === true,
      managerRole: (s) => manager!.role(s),
      onItems: (s, items) => {
        manager?.items(s, items)
        review?.itemsOf(s, items)
        models?.items(s, items)
      },
      models: {
        pick: (req, parent) => models!.pick(req, parent),
        helpers: async () => parseModelChoice((await config()).modelChoice).helpers,
        checked: (req) => models!.checkedFor(req)
      }
    },
    emit
  )
  const projects = new Projects(join(configDir(), 'projects.json'), (list) => emit({ type: 'projects', projects: list }))
  await projects.load()
  manager = new Manager(sessions, {
    config: async () => parseManagerConfig((await config()).manager),
    save: async (patch) => {
      const c = await config()
      c.manager = { ...parseManagerConfig(c.manager), ...patch }
      await mkdir(dirname(CONFIG), { recursive: true })
      await writeFile(CONFIG, JSON.stringify(c, null, 2))
    },
    project: (ref) => {
      const p = findProject(projects.all(), ref)
      return { id: p.id, folders: p.folders }
    },
    projects: () => projects.all(),
    told: (action, byName) => emit({ type: 'manager-action', action, byName }),
    carried: (day) => review!.priorities(day),
    reviewNote: (s, text) => void review!.note(s, text),
    groups: groupHooks(projects, (by, text, undo) => told(by, text, undo)),
    undoModel: (s) => models!.undo(s),
    check: async (req) => (parseModelChoice((await config()).modelChoice).ask.board && req.prompt?.trim() ? models!.check({ ...req, dir: startDir(req.dir) }) : null)
  })
  review = new ReviewQueue(sessions, emit, {
    settings: async () => reviewSettingsOf(await config()),
    saveSettings: async (r) => {
      const c = await config()
      c.review = r
      await mkdir(dirname(CONFIG), { recursive: true })
      await writeFile(CONFIG, JSON.stringify(c, null, 2))
    },
    manager: { on: () => manager!.config().on, hear: (e) => manager!.hear(e), ask: (t, done) => manager!.ask(t, done), soul: () => manager!.soulOn },
    costsToday: async () => {
      const c = await manager!.costs(1)
      const t = c.total[c.days[0]]
      return t ? { usd: t.usd, tokens: t.tokens } : { usd: 0, tokens: 0 }
    }
  })
  // The catalogs can take a moment to load. Reuse them when answering Auto without blocking on a probe.
  const available = async (): Promise<Available> => {
    const installed = existsSync(agyPath({ agy: cfg.agy }))
    const [agy, codex, current] = await Promise.all([
      installed ? Promise.race([agentInfo(cfg.agy, false), new Promise<null>((ok) => setTimeout(() => ok(null), 2000).unref())]) : null,
      Promise.race([codexModels(), new Promise<Awaited<ReturnType<typeof codexModels>>>((ok) => setTimeout(() => ok([]), 2000).unref())]),
      config()
    ])
    return { agy: installed, agyModels: agy?.find((a) => a.kind === 'agy')?.models.map((m) => m.id) ?? [],
      codex: true, codexModels: codex, codexDefaults: codexDefaultsOf(current), codexHelpers: true }
  }
  models = new ModelChoice({
    sessions,
    config: async () => parseModelChoice((await config()).modelChoice),
    available,
    accounts,
    configDirOf: (a) => sessionConfigDir(a),
    signedIn: (list) => signedInDir(list),
    claude: cfg.claude ?? defaultClaude(),
    dir: join(STATE, 'models'),
    ledger: manager.ledger,
    projectOf: (s) => {
      const id = membership(sessions.list(), projects.all()).get(s.id) ?? null
      return id ? (projects.find(id)?.name ?? null) : null
    },
    autoGate: () => manager!.auto.gate('escalate'),
    log: (a) => manager!.log(a),
    undoAction: (id) => manager!.undo(id)
  })
  await sessions.load()
  await review.load()
  await manager.load()
  await models.load()
  const usage = new UsageBoard({ sessions: () => sessions.list(), manager: { on: () => manager!.config().on, tell: (t) => manager!.tell(t), limits: (a) => manager!.limits(a) } })
  /** The session a request comes from (the MCP server's x-larp-caller), for changes the apps attribute to it. */
  const byCaller = (req: IncomingMessage): Session | undefined => {
    const h = req.headers['x-larp-caller']
    return typeof h === 'string' && h ? sessions.find(h) : undefined
  }
  const told = (by: Session, text: string, undo: UndoStep[]): void => emit({ type: 'project-change', by: by.id, byName: by.key ?? by.name, text, undo })
  /** The undo of a change to groups: each project's groups as they were. */
  const groupsBack = (ids: string[], before: Map<string, TopicGroup[]>): UndoStep[] =>
    ids.map((pid) => ({ method: 'PUT' as const, path: `/projects/${pid}/groups`, body: { groups: before.get(pid) ?? [] } }))
  const groupsNow = (): Map<string, TopicGroup[]> => new Map(projects.all().map((p) => [p.id, structuredClone(p.groups ?? [])]))
  /** Leads of the list by id or key; a helper goes with its lead and is refused. */
  const leadsOf = (refs: unknown): Session[] => {
    if (!Array.isArray(refs) || !refs.length) throw new Error('sessions: a list of session ids or keys')
    return refs.map((r) => {
      const s = typeof r === 'string' ? sessions.find(r) : undefined
      if (!s) throw new Error(`no session ${JSON.stringify(r)}`)
      if (s.manager) throw new Error('the manager is in no project')
      const lead = s.parent ? sessions.find(s.parent) : undefined
      if (lead) throw new Error(`${s.key ?? s.name} is a helper of ${lead.key ?? lead.name} and goes with its lead's group`)
      return s
    })
  }
  /**
   * /projects/:id/groups[/:gid] and /projects/:id/move: topic groups (shared/groups.mts). A session that is not in
   * the project yet is put in it by hand first. A change a session made goes to the apps with its undo.
   */
  const groupRoute = async (id: string, rest: string[], method: string, b: Record<string, unknown>, by: Session | undefined): Promise<{ code: number; data: unknown }> => {
    const p = projects.find(id)
    if (!p) return { code: 404, data: { error: 'no such project' } }
    const before = groupsNow()
    const gid = rest[1] ? decodeURIComponent(rest[1]) : null
    const named = (g: string): string => p.groups?.find((x) => x.id === g)?.name ?? g
    if (rest[0] === 'groups' && !gid && method === 'PUT') {
      const now = await projects.setGroups(id, b.groups)
      if (by) told(by, `changed the groups of ${p.name}`, groupsBack([id], before))
      return { code: 200, data: now }
    }
    if (rest[0] === 'groups' && !gid && method === 'POST') {
      const ids = b.sessions === undefined ? [] : leadsOf(b.sessions)
      const of = membership(sessions.list(), projects.all())
      const moved = ids.filter((s) => (of.get(s.id) ?? null) !== id)
      const was = new Map(moved.map((s) => [s.id, s.project]))
      for (const s of moved) sessions.setProject(s, id)
      const g = await projects.addGroup(id, { name: b.name, sessions: ids.map((s) => s.id) })
      if (by)
        told(by, `made the group ${g.name} in ${p.name}${ids.length ? ` with ${ids.length} session${ids.length === 1 ? '' : 's'}` : ''}`, [
          ...groupsBack([...new Set([id, ...before.keys()])].filter((x) => JSON.stringify(before.get(x)) !== JSON.stringify(projects.find(x)?.groups ?? [])), before),
          ...moved.map((s) => ({ method: 'PATCH' as const, path: `/sessions/${s.id}`, body: { project: was.get(s.id) === undefined ? AUTO : was.get(s.id) } }))
        ])
      return { code: 201, data: g }
    }
    if (rest[0] === 'groups' && gid && method === 'PATCH') {
      const was = named(gid)
      const g = await projects.updateGroup(id, gid, b)
      if (by && 'name' in b && g.name !== was) told(by, `renamed the group ${was} in ${p.name} to ${g.name}`, groupsBack([id], before))
      return { code: 200, data: g }
    }
    if (rest[0] === 'groups' && gid && method === 'DELETE') {
      const was = named(gid)
      if (!(await projects.removeGroup(id, gid))) return { code: 404, data: { error: 'no such group' } }
      if (by) told(by, `deleted the group ${was} in ${p.name}`, groupsBack([id], before))
      return { code: 200, data: {} }
    }
    if (rest[0] === 'move' && rest.length === 1 && method === 'POST') {
      const g = typeof b.group === 'string' && b.group ? b.group : null
      if (g && !p.groups?.some((x) => x.id === g)) return { code: 400, data: { error: 'no such group' } }
      const list = leadsOf(b.sessions)
      const of = membership(sessions.list(), projects.all())
      const was = new Map(list.map((s) => [s.id, s.project]))
      // Into a group of another project: the session goes into that project by hand.
      const moved = g ? list.filter((s) => (of.get(s.id) ?? null) !== id) : []
      for (const s of moved) sessions.setProject(s, id)
      const changed = await projects.moveSessions(
        list.map((s) => s.id),
        id,
        g
      )
      if (by && (changed.length || moved.length)) {
        const who = list.length === 1 ? (list[0].id === by.id ? 'itself' : (list[0].key ?? list[0].name)) : `${list.length} sessions`
        told(by, g ? `moved ${who} to the group ${named(g)} in ${p.name}` : `took ${who} out of ${list.length === 1 ? 'its group' : 'their groups'}`, [
          ...groupsBack(changed, before),
          ...moved.map((s) => ({ method: 'PATCH' as const, path: `/sessions/${s.id}`, body: { project: was.get(s.id) === undefined ? AUTO : was.get(s.id) } }))
        ])
      }
      return { code: 200, data: { projects: changed, movedToProject: moved.map((s) => s.id) } }
    }
    return { code: 404, data: { error: 'not found' } }
  }
  const tools = new SessionTools(sessions, emit, {
    listeners: () => events.size,
    off: async () => toolsOffOf(await config()),
    project: (ref) => findProject(projects.all(), ref).id
  })
  await tools.load()
  const questMcp = new QuestMcp()
  const tickets = new TicketRelay(join(configDir(), 'trackers.json'))

  const body = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
  }
  const send = (res: ServerResponse, code: number, data: unknown): void => {
    res.writeHead(code, { 'content-type': 'application/json' })
    res.end(JSON.stringify(data))
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://larp')
      const parts = url.pathname.split('/').filter(Boolean)
      if (parts[0] === 'version' && req.method === 'GET') return send(res, 200, { version: VERSION, startedAt: STARTED, pid: process.pid })
      if (parts[0] === 'config') {
        // Settings are the user's: no session (the manager included) changes them through its tools.
        if (req.method === 'PATCH' && typeof req.headers['x-larp-caller'] === 'string') return send(res, 403, { error: 'only the user changes settings' })
        if (req.method === 'PATCH') {
          const b = await body(req)
          const next = await config()
          if (typeof b.model === 'string' && /^[\w[\]-]+$/.test(b.model)) next.model = b.model
          if (typeof b.effort === 'string' && /^(low|medium|high|xhigh|max)$/.test(b.effort)) next.effort = b.effort
          if ('accounts' in b) {
            try {
              // An account sent without model or effort (the Accounts form) keeps the ones it had; null clears them.
              const before = await accounts()
              const raw = Array.isArray(b.accounts) ? (b.accounts as Record<string, unknown>[]) : []
              next.accounts = parseAccounts(b.accounts).map((a, n) => {
                const was = before.find((x) => x.id === a.id)
                const keep = (k: 'model' | 'effort'): { [x: string]: string } =>
                  raw[n] && !(k in raw[n]) && was?.[k] ? { [k]: was[k]! } : {}
                return { ...a, ...keep('model'), ...keep('effort') }
              })
            } catch (e) {
              return send(res, 400, { error: (e as Error).message })
            }
          }
          if ('codexProfiles' in b) {
            try {
              next.codexProfiles = (await validateCodexProfileHomes(parseCodexProfiles(b.codexProfiles))).slice(1)
            } catch (e) {
              return send(res, 400, { error: (e as Error).message })
            }
          }
          if ('agyModel' in b) {
            if (b.agyModel !== null && (typeof b.agyModel !== 'string' || !/^[\w[\].-]+$/.test(b.agyModel)))
              return send(res, 400, { error: 'agyModel: a slug from `agy models`, or null' })
            next.agyModel = b.agyModel
          }
          if ('codex' in b) {
            if (!b.codex || typeof b.codex !== 'object' || Array.isArray(b.codex)) return send(res, 400, { error: 'codex defaults must be an object' })
            const codex = { ...codexDefaultsOf(next), ...b.codex } as CodexDefaults
            const parsed = codexDefaultsOf({ codex })
            if (parsed.model !== codex.model || parsed.effort !== codex.effort || parsed.compactAt !== codex.compactAt
              || parsed.approvalsReviewer !== codex.approvalsReviewer)
              return send(res, 400, { error: 'invalid Codex model, reasoning effort, compact threshold or approval reviewer' })
            next.codex = parsed
          }
          if ('autoCompactWindow' in b) {
            const v = b.autoCompactWindow
            if (v !== null && (typeof v !== 'number' || v < 100_000)) return send(res, 400, { error: 'autoCompactWindow: tokens >= 100000, or null' })
            next.autoCompactWindow = v === null ? 'auto' : v
          }
          if ('helperMode' in b) {
            if (!isHelperMode(b.helperMode)) return send(res, 400, { error: `helperMode: one of ${HELPER_MODES.join(', ')}` })
            next.helperMode = b.helperMode
          }
          if ('sharedGates' in b) {
            if (!isSharedGates(b.sharedGates)) return send(res, 400, { error: `sharedGates: one of ${SHARED_GATES.join(', ')}` })
            next.sharedGates = b.sharedGates
          }
          if ('autoTitles' in b) {
            if (typeof b.autoTitles !== 'boolean') return send(res, 400, { error: 'autoTitles: true or false' })
            next.autoTitles = b.autoTitles
          }
          if ('voice' in b) {
            if (typeof b.voice !== 'boolean') return send(res, 400, { error: 'voice: true or false' })
            next.voice = b.voice
          }
          let managerNext = null
          if ('manager' in b) {
            try {
              managerNext = patchManagerConfig(parseManagerConfig(next.manager), b.manager)
            } catch (e) {
              return send(res, 400, { error: (e as Error).message })
            }
            next.manager = managerNext
          }
          if ('modelChoice' in b) {
            try {
              next.modelChoice = patchModelChoice(parseModelChoice(next.modelChoice), b.modelChoice)
            } catch (e) {
              return send(res, 400, { error: (e as Error).message })
            }
          }
          if ('toolsOff' in b) {
            if (!Array.isArray(b.toolsOff) || !b.toolsOff.every(isSessionTool)) return send(res, 400, { error: 'toolsOff: names of session tools' })
            next.toolsOff = b.toolsOff
          }
          if ('approve' in b) {
            // Gate name -> "ci-green" | "always"; null removes that gate's approval.
            const patch = (b.approve ?? {}) as Record<string, unknown>
            if (typeof patch !== 'object' || Array.isArray(patch)) return send(res, 400, { error: 'approve: {gate: "ci-green" | "always" | null}' })
            const approve: Record<string, string> = { ...parseApprovals(next.approve) }
            for (const [k, v] of Object.entries(patch)) {
              if (v === null) delete approve[k]
              else if (isApproval(v)) approve[k] = v
              else return send(res, 400, { error: `approve.${k}: "ci-green", "always" or null` })
            }
            next.approve = approve
          }
          await mkdir(dirname(CONFIG), { recursive: true })
          await writeFile(CONFIG, JSON.stringify(next, null, 2))
          sessions.setCompactWindow(compactOf(next))
          sessions.setDefaults(next.model ?? 'opus', next.effort ?? 'medium', agyModelOf(next), codexDefaultsOf(next))
          if (managerNext) await manager.apply(managerNext).catch((e: Error) => console.error(`larp: manager: ${e.message}`))
          return send(res, 200, await configView(next))
        }
        return send(res, 200, await configView(await config()))
      }
      if (parts[0] === 'accounts' && req.method === 'GET') {
        const list = await accounts()
        sessions.reconcile(list)
        const raw = url.searchParams.get('dir')
        const dir = raw ? resolve(expandHome(raw)) : ''
        const key = url.searchParams.get('key')
        const parent = url.searchParams.get('parent')
        const suggested = pickAccount(list, sessions.list(), { dir, key, parent }).id
        const c = await config()
        const best = usage.best({ model: c.model ?? 'opus', effort: c.effort ?? 'medium', accounts: list }, { model: url.searchParams.get('model'), prefer: suggested })
        return send(res, 200, { accounts: list, suggested, best })
      }
      // The model choice's history: the app's table and the manager's costs tool.
      if (parts[0] === 'models' && parts.length === 1 && req.method === 'GET') return send(res, 200, models!.stats())
      // The `usage` MCP tool: any session reads it; it holds names only, no ids or config folders.
      if (parts[0] === 'usage' && parts[1] === 'report' && req.method === 'GET') {
        const list = (await accounts()).filter((a) => a.provider === 'claude')
        const c = await config()
        const caller = byCaller(req)
        // A tie goes to the caller's account, as start_helper's pick does for its lead.
        const prefer = pickAccount(list, sessions.list(), { dir: '', parent: caller?.id ?? null }).id
        const best = usage.best({ model: c.model ?? 'opus', effort: c.effort ?? 'medium', accounts: list }, { prefer })
        const spent = await manager!.costs(1).catch(() => null)
        const costs = spent ? Object.fromEntries(list.map((a) => [a.id, spent.accounts[a.id]?.[spent.days[0]] ?? zero()])) : null
        try {
          const now = Date.now()
          const rep = usageReport({ accounts: list, list: usage.get(), agyInstalled: existsSync(agyPath({ agy: cfg.agy })), best, costs, only: url.searchParams.get('account'), now })
          return send(res, 200, { report: rep, text: reportText(rep, now) })
        } catch (e) {
          return send(res, 404, { error: (e as Error).message })
        }
      }
      if (parts[0] === 'usage' && req.method === 'PUT') {
        usage.set((await body(req)).list)
        return send(res, 200, {})
      }
      if (parts[0] === 'usage' && req.method === 'GET') return send(res, 200, usage.get())
      if (parts[0] === 'search' && req.method === 'GET')
        return send(res, 200, await search(sessions.list(), url.searchParams.get('q') ?? '', (s) => sessions.cli(s)))
      if (parts[0] === 'agents' && parts[1] === 'codex' && parts[2] === 'usage' && req.method === 'GET') return send(res, 200, await codexUsage())
      if (parts[0] === 'agents' && parts[1] === 'codex' && req.method === 'GET') {
        if (parts[2] === 'quotas') {
          const meters = await Promise.all((await codexProfiles(await config())).map((profile) => codexUsage(profile)))
          return send(res, 200, meters.filter((meter) => meter != null))
        }
        if (parts[2] === 'account' || parts[2] === 'models') {
          try {
            const profile = await codexProfile(url.searchParams.get('profile') ?? DEFAULT_CODEX_PROFILE.id)
            return send(res, 200, parts[2] === 'models' ? await codexModels(profile) : await codexAccountStatus(url.searchParams.get('fresh') === '1', profile))
          } catch (e) {
            return send(res, 400, { error: (e as Error).message })
          }
        }
      }
      if (parts[0] === 'agents' && parts[1] === 'codex' && parts[2] === 'skills' && req.method === 'GET') {
        const dir = url.searchParams.get('dir')
        return send(res, 200, dir && isAbsolute(dir) ? await fetchCodexSkills(dir).catch(() => []) : [])
      }
      if (parts[0] === 'agents' && parts[1] === 'agy' && parts[2] === 'usage' && req.method === 'GET') return send(res, 200, await agyUsage(cfg.agy))
      if (parts[0] === 'agents' && req.method === 'GET') return send(res, 200, await agentInfo(cfg.agy))
      if (parts[0] === 'quest-mcp') {
        if (parts[1] === 'tools' && req.method === 'GET') return send(res, 200, { tools: await questMcp.tools() })
        if (parts[1] === 'call' && req.method === 'POST') {
          const b = await body(req)
          return send(res, 200, await questMcp.call(String(b.name ?? ''), b.arguments))
        }
        if (parts.length === 1 && req.method === 'GET') return send(res, 200, { connection: await questMcp.status() })
        if (parts.length === 1 && req.method === 'PUT') {
          try {
            return send(res, 200, { connection: await questMcp.set(await body(req)) })
          } catch (e) {
            return send(res, 400, { error: (e as Error).message })
          }
        }
        if (parts.length === 1 && req.method === 'DELETE') {
          await questMcp.off()
          return send(res, 200, { connection: null })
        }
      }
      if (parts[0] === 'tickets') {
        if (parts[1] === 'boards' && req.method === 'GET') return send(res, 200, { boards: await tickets.boards(), app: tickets.connected })
        if (parts[1] === 'call' && req.method === 'POST') {
          // Only sessions LARP started: the app runs the call with the user's board login and names the session.
          const by = byCaller(req)
          if (!by) return send(res, 403, { error: 'ticket tools are for sessions LARP started' })
          const b = await body(req)
          if (!isTicketTool(b.tool)) return send(res, 400, { error: 'tool: a ticket tool' })
          if (by.manager && isTicketWrite(b.tool)) return send(res, 403, { error: 'the manager only reads the board' })
          const args = b.args && typeof b.args === 'object' && !Array.isArray(b.args) ? (b.args as Record<string, unknown>) : {}
          try {
            if (b.tool === 'ticket_attach') args.files = await checkFiles(args.paths, by.worktree?.path ?? by.dir)
            // Uploads of up to ten 25 MB files take longer than a read.
            const r = await tickets.call({ id: by.id, name: by.key ?? by.name }, b.tool, args, b.tool === 'ticket_attach' ? 300_000 : undefined)
            if (r.wrote) emit({ type: 'ticket-change', by: by.id, byName: by.key ?? by.name, ...r.wrote })
            return send(res, 200, r.result)
          } catch (e) {
            return send(res, 400, { error: (e as Error).message })
          }
        }
        return send(res, 404, { error: 'not found' })
      }
      if (parts[0] === 'projects') {
        // A change a session made (MCP, x-larp-caller): the apps say which session made it, with an undo.
        const by = byCaller(req)
        try {
          if (parts.length === 1 && req.method === 'GET') return send(res, 200, projects.all())
          if (parts.length === 1 && req.method === 'POST') {
            const p = await projects.add(await body(req))
            if (by) told(by, `made the project ${p.name}`, [{ method: 'DELETE', path: `/projects/${p.id}` }])
            return send(res, 201, p)
          }
          if (parts[1] === 'order' && parts.length === 2 && req.method === 'POST') {
            const before = projects.all().map((p) => p.id)
            const list = await projects.reorder((await body(req)).ids)
            if (by && list.map((p) => p.id).join() !== before.join()) told(by, 'changed the order of the projects', [{ method: 'POST', path: '/projects/order', body: { ids: before } }])
            return send(res, 200, list)
          }
          const id = decodeURIComponent(parts[1] ?? '')
          if (parts[2] === 'groups' || parts[2] === 'move') {
            const r = await groupRoute(id, parts.slice(2), req.method ?? '', await body(req), by)
            return send(res, r.code, r.data)
          }
          if (parts.length === 2 && req.method === 'PATCH') {
            const was = projects.find(id)
            if (!was) return send(res, 404, { error: 'no such project' })
            const b = await body(req)
            const p = await projects.update(id, b)
            if (by) {
              const back: Record<string, unknown> = {}
              for (const k of ['name', 'color', 'folders', 'collapsed'] as const) if (k in b) back[k] = k === 'collapsed' ? !!was.collapsed : was[k]
              const what = p.name !== was.name ? `renamed the project ${was.name} to ${p.name}` : `changed the project ${p.name}`
              told(by, what, [{ method: 'PATCH', path: `/projects/${id}`, body: back }])
            }
            return send(res, 200, p)
          }
          if (parts.length === 2 && req.method === 'DELETE') {
            const was = projects.find(id)
            const order = projects.all().map((p) => p.id)
            if (!was || !(await projects.remove(id))) return send(res, 404, { error: 'no such project' })
            const moved = sessions.dropProject(id)
            if (by)
              told(by, `deleted the project ${was.name}`, [
                { method: 'POST', path: '/projects', body: { id, name: was.name, color: was.color, folders: was.folders, ...(was.groups ? { groups: was.groups } : {}) } },
                { method: 'POST', path: '/projects/order', body: { ids: order } },
                ...moved.map((s) => ({ method: 'PATCH' as const, path: `/sessions/${s}`, body: { project: id } }))
              ])
            return send(res, 200, { sessions: moved })
          }
        } catch (e) {
          return send(res, 400, { error: (e as Error).message })
        }
        return send(res, 404, { error: 'not found' })
      }
      if (parts[0] === 'review') {
        try {
          const r = await review!.http(parts.slice(1), req.method ?? '', () => body(req), { app: typeof req.headers['x-larp-caller'] !== 'string' })
          return send(res, r.code, r.data)
        } catch (e) {
          return send(res, 400, { error: (e as Error).message })
        }
      }
      if (parts[0] === 'manager') {
        const h = req.headers['x-larp-caller']
        const from = { app: typeof h !== 'string', caller: byCaller(req) }
        try {
          const r = await manager.http(parts.slice(1), req.method ?? '', () => body(req), from)
          return send(res, r.code, r.data)
        } catch (e) {
          return send(res, 400, { error: (e as Error).message })
        }
      }
      if (parts[0] !== 'sessions') return send(res, 404, { error: 'not found' })
      // The LARP MCP server says which session asks: a lead that reads its helpers has seen their news.
      const viewer = req.headers['x-larp-session']
      const lead = typeof viewer === 'string' && viewer ? viewer : null
      if (parts.length === 1 && req.method === 'GET') {
        // ?only=a,b: the lead looks at these helpers only (wait_for_helpers).
        const only = url.searchParams.get('only')
        if (lead) sessions.seen(lead, only ? only.split(',').map((x) => sessions.find(x)?.id ?? x) : undefined)
        return send(res, 200, sessions.list())
      }
      if (parts.length === 2 && parts[1] === 'check' && req.method === 'POST') {
        try {
          const { manager: _m, rule: _r, ...start } = (await body(req)) as unknown as StartRequest
          const parent = start.parent ? sessions.find(start.parent) : undefined
          return send(res, 200, await models!.check({ ...start, dir: startDir(start.dir) }, parent))
        } catch (e) {
          return send(res, 400, { error: (e as Error).message })
        }
      }
      if (parts.length === 1 && req.method === 'POST') {
        try {
          // Only the daemon makes the manager (daemon/manager.mts): there is one per install.
          const { manager: _m, rule, ...start } = (await body(req)) as unknown as StartRequest
          // A start by one of the manager's rules (the app's board feed): the manager checks the rule and logs it.
          if (rule) {
            if (typeof req.headers['x-larp-caller'] === 'string') return send(res, 403, { error: 'only the app starts for a rule' })
            const r = await manager.startByRule(start, typeof rule.why === 'string' ? rule.why.slice(0, 200) : 'a board rule', rule.id === 'autoStart' ? 'autoStart' : 'ticketStart')
            return send(res, isHeld(r) ? 202 : 201, r)
          }
          // Asked to read the brief first (a lead's start_helper, or Settings for helpers): held when it leaves
          // questions open, so the lead answers them or asks its user; never a helper waiting on the user.
          const parent = start.parent ? sessions.find(start.parent) : undefined
          const ask = start.ask ?? (!!parent && parseModelChoice((await config()).modelChoice).ask.helpers)
          if (ask && !start.checked && start.prompt?.trim()) {
            const c = await models!.check({ ...start, dir: startDir(start.dir) }, parent)
            if (c.questions.length) return send(res, 202, { held: 'clarify', check: c.id, questions: c.questions } satisfies HeldStart)
            start.checked = c.id
          }
          return send(res, 201, await sessions.start(start))
        } catch (e) {
          return send(res, 400, { error: (e as Error).message })
        }
      }
      const s = sessions.find(decodeURIComponent(parts[1]))
      if (!s) return send(res, 404, { error: 'no such session' })
      if (parts.length === 2 && req.method === 'GET') {
        if (lead && s.parent === lead) sessions.seen(lead, [s.id])
        return send(res, 200, s)
      }
      if (parts.length === 2 && req.method === 'PATCH') {
        const b = await body(req)
        if ('project' in b) {
          const p = b.project
          if (p !== AUTO && p !== null && !(typeof p === 'string' && projects.find(p)))
            return send(res, 400, { error: 'project: a project id, null for none, or "auto"' })
          const was = s.project
          sessions.setProject(s, p === AUTO ? undefined : (p as string | null))
          const by = byCaller(req)
          if (by && was !== s.project) {
            const where = p === AUTO ? 'back to its folders\' project' : p === null ? 'to Other' : `to ${projects.find(p as string)!.name}`
            const who = by.id === s.id ? 'itself' : (s.key ?? s.name)
            told(by, `moved ${who} ${where}`, [{ method: 'PATCH', path: `/sessions/${s.id}`, body: { project: was === undefined ? AUTO : was } }])
          }
          if (!['name', 'key', 'archived'].some((k) => k in b)) return send(res, 200, s)
        }
        return send(
          res,
          200,
          sessions.rename(
            s,
            typeof b.name === 'string' ? b.name : undefined,
            'key' in b ? (b.key as string | null) : undefined,
            typeof b.archived === 'boolean' ? b.archived : undefined,
            b.helpers === true
          )
        )
      }
      if (parts.length === 2 && req.method === 'DELETE') {
        await sessions.remove(s, url.searchParams.get('worktree') === '1')
        await projects.forget([s.id]).catch(() => {})
        return send(res, 200, {})
      }
      if (parts[2] === 'resume' && req.method === 'POST') {
        const b = await body(req)
        return send(res, 200, await sessions.resume(s, Number(b.cols) || undefined, Number(b.rows) || undefined))
      }
      if (parts[2] === 'send' && req.method === 'POST') {
        const b = await body(req)
        const images = b.images ?? []
        if (!Array.isArray(images) || !images.every((file): file is string => typeof file === 'string' && isAbsolute(file)))
          return send(res, 400, { error: 'images must be absolute file paths' })
        if (typeof b.text !== 'string' || (!b.text.trim() && !images.length))
          return send(res, 400, { error: 'text or an image is required' })
        if (images.length) {
          if (s.agent !== 'codex') return send(res, 400, { error: 'this session does not accept image paths through /send' })
          const files = await Promise.all(images.map((file) => stat(file).catch(() => null)))
          if (files.some((file) => !file?.isFile())) return send(res, 400, { error: 'an attached image file is missing' })
        }
        // A caller that holds its text for later (Send review) asks to be refused while a prompt waits: the
        // text would land in the prompt and its Enter would pick an answer.
        if (b.unlessAsking === true && (s.ask || sessions.menuOnScreen(s))) return send(res, 409, { error: 'waits at a prompt' })
        sessions.cancelSelfArchive(s)
        if (s.agent === 'codex' && b.unlessAsking !== true && req.headers['x-larp-caller'] === undefined)
          await sessions.sendCodex(s, b.text, images, b.queue === true)
        else sessions.say(s, b.text, { images })
        return send(res, 200, {})
      }
      if (parts[2] === 'codex-approval' && req.method === 'POST') {
        if (req.headers['x-larp-caller']) return send(res, 403, { error: 'approval requires the user' })
        const b = await body(req)
        if (typeof b.id !== 'string' || (b.decision !== 'accept' && b.decision !== 'decline'))
          return send(res, 400, { error: 'approval id and decision are required' })
        return sessions.approveCodex(s, b.id, b.decision) ? send(res, 200, {}) : send(res, 409, { error: 'that approval is no longer waiting' })
      }
      if (parts[2] === 'codex-skills' && req.method === 'GET') {
        if (s.agent !== 'codex') return send(res, 400, { error: 'that session does not run Codex' })
        await assertCodexSessionHome(s.codexProfile)
        return send(res, 200, await fetchCodexSkills(s.dir, codexProfileEnv(process.env, s.codexProfile?.home)).catch(() => []))
      }
      if (parts[2] === 'codex-models' && req.method === 'GET') {
        if (s.agent !== 'codex') return send(res, 400, { error: 'that session does not run Codex' })
        await assertCodexSessionHome(s.codexProfile)
        return send(res, 200, await codexModels(s.codexProfile))
      }
      if (parts[2] === 'codex-model' && req.method === 'PATCH') {
        if (s.agent !== 'codex') return send(res, 400, { error: 'that session does not run Codex' })
        const b = await body(req)
        await assertCodexSessionHome(s.codexProfile)
        const model = (await codexModels(s.codexProfile)).find((entry) => entry.id === b.model)
        if (!model || (b.effort != null && !model.efforts?.some((effort) => effort === b.effort)))
          return send(res, 400, { error: 'model or reasoning effort is unavailable' })
        sessions.setCodexModel(s, model.id, model.name, typeof b.effort === 'string' ? b.effort : model.defaultEffort ?? null)
        return send(res, 200, s)
      }
      if (parts[2] === 'codex-compact' && req.method === 'POST') {
        return sessions.compactCodex(s) ? send(res, 200, {}) : send(res, 409, { error: 'the Codex session has no idle conversation to compact' })
      }
      if (parts[2] === 'codex-background-start' && req.method === 'POST') {
        if (req.headers['x-larp-caller'] !== undefined) return send(res, 403, { error: 'starting a Codex background command requires the user' })
        const { command } = await body(req)
        if (typeof command !== 'string' || !command.trim() || command.includes('\0'))
          return send(res, 400, { error: 'a shell command is required' })
        try {
          await sessions.startCodexBackground(s, command)
          return send(res, 200, {})
        } catch (e) {
          return send(res, 409, { error: (e as Error).message })
        }
      }
      if (parts[2] === 'codex-background' && req.method === 'POST') {
        if (req.headers['x-larp-caller'] !== undefined) return send(res, 403, { error: 'stopping a Codex background command requires the user' })
        const { itemId, processId } = await body(req)
        if (typeof itemId !== 'string' || typeof processId !== 'string')
          return send(res, 400, { error: 'command item and process ids are required' })
        try {
          if (await sessions.stopCodexBackground(s, itemId, processId)) return send(res, 200, {})
          return send(res, 409, { error: 'that Codex background command is no longer active' })
        } catch (e) {
          return send(res, 409, { error: (e as Error).message })
        }
      }
      if (parts[2] === 'codex-child' && req.method === 'POST') {
        if (req.headers['x-larp-caller'] !== undefined) return send(res, 403, { error: 'controlling a native Codex agent requires the user' })
        const { id, turnId, action } = await body(req)
        if (typeof id !== 'string' || typeof turnId !== 'string' || !action || typeof action !== 'object')
          return send(res, 400, { error: 'agent id, active turn id and action are required' })
        const input = action as Record<string, unknown>
        let control: CodexChildAction
        if (input.type === 'stop') control = { type: 'stop' }
        else if (input.type === 'message') {
          const { text, images } = input
          if (!Array.isArray(images) || !images.every((file): file is string => typeof file === 'string' && isAbsolute(file)))
            return send(res, 400, { error: 'images must be absolute file paths' })
          if (typeof text !== 'string' || (!text.trim() && !images.length))
            return send(res, 400, { error: 'text or an image is required' })
          const files = await Promise.all(images.map((file) => stat(file).catch(() => null)))
          if (files.some((file) => !file?.isFile())) return send(res, 400, { error: 'an attached image file is missing' })
          control = { type: 'message', text, images }
        } else return send(res, 400, { error: 'action must be message or stop' })
        try {
          if (await sessions.controlCodexChild(s, id, turnId, control)) return send(res, 200, {})
          return send(res, 409, { error: 'that Codex agent turn is no longer active' })
        } catch (e) {
          return send(res, 409, { error: (e as Error).message })
        }
      }
      if (parts[2] === 'interrupt' && req.method === 'POST') {
        return sessions.interrupt(s) ? send(res, 200, {}) : send(res, 409, { error: 'no interruptible session is running' })
      }
      if (parts[2] === 'voice' && req.method === 'GET') return send(res, 200, await sessions.voiceCheck(s))
      if (parts[2] === 'voice' && req.method === 'POST') {
        const b = await body(req)
        if (!['start', 'keep', 'stop', 'cancel'].includes(b.action as string)) return send(res, 400, { error: 'action is start, keep, stop or cancel' })
        try {
          return send(res, 200, await sessions.voice(s, b.action as 'start' | 'keep' | 'stop' | 'cancel'))
        } catch (e) {
          return send(res, 409, { error: (e as Error).message })
        }
      }
      // The chat's "Review" on an auto mode block: only the user (the app) opens /permissions in a session.
      if (parts[2] === 'review-blocks' && req.method === 'POST') {
        if (typeof req.headers['x-larp-caller'] === 'string') return send(res, 403, { error: 'only the user reviews what auto mode blocked' })
        try {
          return send(res, 200, await sessions.openBlockReview(s))
        } catch (e) {
          return send(res, 409, { error: (e as Error).message })
        }
      }
      if (parts[2] === 'archive-helpers' && req.method === 'POST') return send(res, 200, sessions.archiveFinished(s))
      // The escalation card's buttons: only the user (the app) switches, dismisses or takes it back.
      if (parts[2] === 'escalate' && req.method === 'POST') {
        if (typeof req.headers['x-larp-caller'] === 'string') return send(res, 403, { error: 'only the user answers an escalation card' })
        const a = (await body(req)).action
        if (a !== 'apply' && a !== 'dismiss' && a !== 'undo') return send(res, 400, { error: 'action: apply, dismiss or undo' })
        try {
          return send(res, 200, await models!.act(s, a))
        } catch (e) {
          return send(res, 409, { error: (e as Error).message })
        }
      }
      // Helper tools. The MCP server names its session in x-larp-caller; a call without it comes from
      // the app, which acts for the user.
      const callerHeader = req.headers['x-larp-caller']
      const caller = typeof callerHeader === 'string' && callerHeader ? sessions.find(callerHeader) : undefined
      const fromApp = typeof callerHeader !== 'string'
      /** The caller is this helper's lead; the app may act for the user. The one place that says who may steer a helper. */
      const leadOk = (): boolean => fromApp || (!!caller && s.parent === caller.id)
      const refuse = (): void => send(res, 403, { error: `${s.key ?? s.name} is not one of this session's helpers` })
      try {
        // The session tools: the session on itself, the app's dismiss (daemon/session-tools.mts).
        const t = await tools.http(s, parts.slice(2), req.method ?? '', () => body(req), { app: fromApp, caller })
        if (t) return send(res, t.code, t.data)
        if (parts[2] === 'ask' && parts.length === 3 && req.method === 'POST') {
          if (!caller || caller.id !== s.id) return send(res, 403, { error: 'only the helper itself can ask its lead' })
          const b = await body(req)
          return send(res, 200, { id: sessions.ask(s, String(b.question ?? ''), typeof b.gate === 'string' && b.gate ? b.gate : null) })
        }
        // archive_self: a session archives itself and no other, so the caller must be the session.
        if (parts[2] === 'archive-self' && req.method === 'POST') {
          if (!caller || caller.id !== s.id) return send(res, 403, { error: 'a session can only archive itself' })
          return send(res, 200, sessions.archiveSelf(s))
        }
        // rename_session: the session itself, or the lead of a helper.
        if (parts[2] === 'rename' && req.method === 'POST') {
          if (!caller || (caller.id !== s.id && s.parent !== caller.id))
            return send(res, 403, { error: `${s.key ?? s.name} is neither this session nor one of its helpers` })
          return send(res, 200, sessions.renameBy(s, String((await body(req)).name ?? '')))
        }
        if (parts[2] === 'ask' && parts[3] && req.method === 'GET') return send(res, 200, sessions.pollAsk(s, decodeURIComponent(parts[3])))
        if (parts[2] === 'ask' && parts[3] && req.method === 'DELETE') {
          sessions.dropAsk(s, decodeURIComponent(parts[3]))
          return send(res, 200, {})
        }
        if (parts[2] === 'answer' && req.method === 'POST') {
          if (!leadOk()) return refuse()
          const b = await body(req)
          // New words for it: an archive it asked for is off.
          sessions.cancelSelfArchive(s)
          return send(res, 200, { delivered: sessions.answer(s, String(b.text ?? ''), b.mode === 'message' ? 'message' : 'answer') })
        }
        if (parts[2] === 'gate' && req.method === 'POST') return send(res, 200, await sessions.gate(s, String((await body(req)).command ?? '')))
        if (parts[2] === 'open-gate' && req.method === 'POST') {
          if (!leadOk()) return refuse()
          const b = await body(req)
          // A standing approval opens the gate without the user's words; LARP checks its condition itself.
          if (b.rule === true) return send(res, 200, { ...(await sessions.openGateByRule(s, String(b.gate ?? ''))), session: s })
          sessions.openGate(s, String(b.gate ?? ''), String(b.words ?? ''), fromApp ? 'user' : 'lead')
          return send(res, 200, s)
        }
        if (parts[2] === 'report' && req.method === 'GET') {
          if (!leadOk()) return refuse()
          return send(res, 200, await sessions.report(s))
        }
        if (parts[2] === 'hold-gate' && req.method === 'POST') {
          if (!fromApp) return send(res, 403, { error: 'only the user holds a gate' })
          const b = await body(req)
          sessions.holdGate(s, String(b.gate ?? ''), String(b.words ?? ''))
          return send(res, 200, s)
        }
        if (parts[2] === 'verify' && req.method === 'POST') {
          if (!leadOk()) return refuse()
          return send(res, 200, sessions.verify(s, String((await body(req)).evidence ?? '')))
        }
        if (parts[2] === 'archive-helper' && req.method === 'POST') {
          if (!leadOk()) return refuse()
          const b = await body(req)
          return send(res, 200, sessions.archiveHelper(s, b.force === true, String(b.reason ?? '')))
        }
        if (parts[2] === 'facts' && req.method === 'GET') {
          if (!leadOk()) return refuse()
          return send(res, 200, await sessions.facts(s))
        }
        // Any session's helpers; empty while it has none (its compaction hooks run anyway).
        if ((parts[2] === 'crew' || parts[2] === 'compact-brief') && req.method === 'GET')
          return send(res, 200, { text: parts[2] === 'crew' ? sessions.crew(s) : sessions.compactBrief(s) })
      } catch (e) {
        return send(res, 400, { error: (e as Error).message })
      }
      if (parts[2] === 'transcript' && req.method === 'GET') {
        if (lead && s.parent === lead) sessions.seen(lead, [s.id])
        const n = Math.min(200, Math.max(1, Number(url.searchParams.get('last')) || 20))
        const all: unknown[] = []
        await new Promise<void>((ok) => {
          const path = sessions.cli(s).transcriptPath(s)
          const stop = path ? follow(path, (items) => all.push(...items), { parser: sessions.cli(s).parser() }) : () => {}
          setTimeout(() => {
            stop()
            ok()
          }, 300)
        })
        const shown = (all as { k: string }[]).filter((x) => ['user', 'assistant', 'tool', 'result'].includes(x.k))
        return send(res, 200, shown.slice(-n))
      }
      if (parts[2] === 'restart' && req.method === 'POST') {
        const b = await body(req)
        return send(res, 200, await sessions.restart(s, Number(b.cols) || undefined, Number(b.rows) || undefined))
      }
      if (parts[2] === 'kill' && req.method === 'POST') {
        sessions.kill(s)
        return send(res, 200, {})
      }
      send(res, 404, { error: 'not found' })
    } catch (e) {
      send(res, 400, { error: (e as Error).message })
    }
  })

  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://larp')
    const parts = url.pathname.split('/').filter(Boolean)
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (parts[0] === 'events') {
        events.add(ws)
        ws.on('close', () => events.delete(ws))
        return
      }
      if (parts[0] === 'tickets' && parts[1] === 'app') {
        tickets.attach(ws)
        return
      }
      if (parts[0] === 'sessions' && parts[2] === 'transcript') {
        const t = sessions.find(decodeURIComponent(parts[1]))
        if (!t) {
          ws.close(4004, 'no such session')
          return
        }
        const out = (items: unknown[]): void => ws.send(JSON.stringify(items))
        const stop = sessions.followTranscript(t, out)
        const stopAgents = sessions.cli(t).followAgents(t, out)
        ws.on('close', () => {
          stop()
          stopAgents()
        })
        return
      }
      if (parts[0] === 'sessions' && parts[2] === 'agents' && parts[4] === 'transcript') {
        const t = sessions.find(decodeURIComponent(parts[1]))
        if (!t) {
          ws.close(4004, 'no such session')
          return
        }
        const child = decodeURIComponent(parts[3])
        const cli = sessions.cli(t)
        const file = cli.agentFile(t, child)
        const onItems = (items: unknown[]): void => ws.send(JSON.stringify(items))
        const stop = t.agent === 'codex' ? followCodexSubagent(t, child, onItems, async (task) => {
            await assertCodexSessionHome(t.codexProfile)
            return withCodexAppServer(task, codexProfileEnv(process.env, t.codexProfile?.home))
          })
          : file ? follow(file, onItems, { parser: cli.parser({ sidechain: true }) }) : () => {}
        ws.on('close', stop)
        return
      }
      const s = parts[0] === 'sessions' && parts[2] === 'attach' ? sessions.find(decodeURIComponent(parts[1])) : undefined
      const att = s && sessions.attach(s, (d) => ws.send(d))
      if (!s || !att) {
        ws.close(4004, s ? 'not running' : 'no such session')
        return
      }
      const cols = Number(url.searchParams.get('cols'))
      const rows = Number(url.searchParams.get('rows'))
      if (cols && rows) sessions.resize(s, cols, rows)
      if (att.scrollback) ws.send(att.scrollback)
      ws.on('message', (raw) => {
        try {
          const f = JSON.parse(String(raw)) as ClientFrame
          if (f.t === 'in') sessions.input(s, f.d)
          else if (f.t === 'resize') sessions.resize(s, f.cols, f.rows)
        } catch {
          /* ignore garbage */
        }
      })
      ws.on('close', att.detach)
    })
  })

  // A named pipe is no file: nothing to make, clear or chmod. Its default ACL gives other users read access only,
  // which is too little to send a request.
  if (!isPipe(SOCKET)) {
    await mkdir(dirname(SOCKET), { recursive: true })
    await rm(SOCKET, { force: true })
  }
  server.listen(SOCKET, () => void (isPipe(SOCKET) ? null : chmod(SOCKET, 0o600)))
  console.log(`larp: listening on ${SOCKET}`)
  const stop = (): void => {
    try {
      projects.close()
    } catch (e) {
      console.error(`larp: could not save projects.json: ${(e as Error).message}`)
    }
    manager.stop()
    review?.stop()
    models?.stop()
    sessions.stopAll()
    server.close()
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  // Windows sends no catchable SIGTERM; Ctrl+Break in the daemon's console is the one stop it can see.
  if (process.platform === 'win32') process.on('SIGBREAK', stop)
}

if (import.meta.main) void runDaemon()
