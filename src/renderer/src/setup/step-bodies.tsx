// The setup steps: which agent CLIs run here, which Claude Code logins sessions can use, where the repos are,
// the boards, QUEST's tools for sessions, what the sidebar shows, and a summary. Each one is skippable and can be run again later.
// Each step is a body plus the step's title and buttons; the settings show the same bodies without those.
import { ArrowRight, FolderOpen, FolderPlus, Plus, RotateCcw, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { Account } from '../../../../shared/accounts.mts'
import type { AgentCheck, ClaudeDir, McpConnection, RootsInfo } from '../../../../shared/setup'
import { cn } from '@/lib/utils'
import { Badge, BadgeBone, Bone, Btn, Command, errText, ErrorText, Field, Foot, Head, type Nav, Row, RowBone, useLook } from './parts'
import { remember, remembered } from './memo'
import { BoardsStep } from './boards'
import { enabledPanels } from '../extensions'
import { NavSwitches, navSummary } from '../settings/nav'
import { Group } from '../settings/ui'
import { NO_FOLDER_EVENT, useNoFolder } from '@/lib/nofolder'
import { home } from '@/lib/session'

/** Poll `load` every `ms` while the step shows (a login done in a terminal shows up by itself). */
function usePoll<T>(load: () => Promise<T>, ms: number, key: string): [T | null, () => void] {
  const [v, setV] = useState<T | null>(() => remembered<T>(key))
  const [n, setN] = useState(0)
  const loadRef = useRef(load)
  loadRef.current = load
  useEffect(() => {
    let alive = true
    let t: ReturnType<typeof setTimeout>
    const tick = async (): Promise<void> => {
      try {
        const r = await loadRef.current()
        if (alive) setV(remember(key, r))
      } catch {
        /* next time */
      }
      if (alive) t = setTimeout(tick, ms)
    }
    void tick()
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [ms, n, key])
  return [v, () => setN((x) => x + 1)]
}

/** The class that fades a list in when it replaces its placeholders; nothing when it was there from the start. */
export function useFadeIn(loaded: boolean): string {
  const [empty] = useState(!loaded)
  return empty && loaded ? 'fade-in' : ''
}

/** Cheer when something turns ready while the step is open (not for what was ready already). */
function useCheerOn(ready: number | null): void {
  const look = useLook()
  const before = useRef<number | null>(null)
  useEffect(() => {
    if (ready == null) return
    if (before.current != null && ready > before.current) void look.react('cheer')
    before.current = ready
  }, [ready, look])
}

// ---- 1. Agents

export function AgentsStep({ nav }: { nav: Nav }) {
  return (
    <>
      <Head title="Your agents">
        LARP runs Claude Code and Antigravity CLI sessions for you. It checks the programs it would start and whether they are
        signed in. Log in from a terminal; this page notices by itself.
      </Head>
      <AgentsBody />
      <Foot nav={nav} skip={false} />
    </>
  )
}

/** The agent CLIs and whether they are signed in, checked every few seconds (sooner while agy's login is asked). */
export function useAgentChecks(): [AgentCheck[] | null, () => void] {
  const [fresh, setFresh] = useState(false)
  const [busy, setBusy] = useState(() => !!remembered<AgentCheck[]>('agents')?.some((a) => a.checking))
  const [agents, recheck] = usePoll(
    () =>
      window.setup
        .agents(fresh)
        .then((l) => (setBusy(l.some((a) => a.checking)), l))
        .finally(() => setFresh(false)),
    busy ? 700 : 3000,
    'agents'
  )
  return [
    agents,
    () => {
      setFresh(true)
      recheck()
    }
  ]
}

/**
 * Asks for the agents as Settings or setup opens, so the rows are known by the time they show: a "Not signed in"
 * row is taller than its placeholder. The check answers in a moment; only agy's login is asked behind it.
 */
export function preloadAgents(): void {
  if (!remembered('agents')) void window.setup.agents(false).then((l) => remember('agents', l), () => {})
}

/** Placeholders until the first answer: the names are known, so each row has its final frame from the start. */
const AGENT_ROWS: Pick<AgentCheck, 'kind' | 'name'>[] = [
  { kind: 'claude', name: 'Claude Code' },
  { kind: 'agy', name: 'Antigravity CLI' },
  { kind: 'codex', name: 'Codex' }
]

/** The agent rows; the settings pass their own checks, so the section below can follow agy's. */
export function AgentsBody({ checks }: { checks?: [AgentCheck[] | null, () => void] }) {
  return checks ? <AgentsList checks={checks} /> : <OwnAgents />
}

function OwnAgents() {
  return <AgentsList checks={useAgentChecks()} />
}

function AgentsList({ checks }: { checks: [AgentCheck[] | null, () => void] }) {
  const [agents, recheck] = checks
  useCheerOn(agents ? agents.filter((a) => a.found && a.loggedIn).length : null)
  return (
    <>
      <div className="space-y-2">
        {(agents ?? AGENT_ROWS).map((a) => (
          <AgentRow key={a.kind} kind={a.kind} name={a.name} a={agents ? (a as AgentCheck) : null} />
        ))}
      </div>
      <div className="mt-2 flex justify-end">
        <Btn kind="ghost" className="h-7 px-2 text-[11.5px]" onClick={recheck}>
          <RotateCcw size={12} /> Check again
        </Btn>
      </div>
    </>
  )
}

/** One agent: its name at once, the path and status once checked, and what to do when it is not ready. */
function AgentRow({ kind, name, a }: { kind: AgentCheck['kind']; name: string; a: AgentCheck | null }) {
  const tone = !a ? null : !a.found ? 'off' : a.checking ? 'busy' : a.loggedIn ? 'ok' : 'warn'
  const label = !a ? '' : !a.found ? 'Not found' : a.checking ? 'Checking' : a.loggedIn ? 'Ready' : a.loggedIn === false ? 'Not signed in' : 'Unknown'
  const help = !!a && ((a.found && a.loggedIn === false && !a.checking) || !a.found)
  return (
    <Row>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-fg">{name}</div>
          <div className="truncate font-mono text-[11px] text-fg-3">
            {a ? <span className="fade-in">{a.path}</span> : <Bone>{kind === 'codex' ? 'Bundled App Server' : `~/.local/bin/${kind}`}</Bone>}
          </div>
        </div>
        {tone ? (
          <span key={tone} className="fade-in">
            <Badge tone={tone}>{label}</Badge>
          </span>
        ) : (
          <BadgeBone />
        )}
      </div>
      {/* Opens rather than appears, so the rows below slide down instead of jumping. */}
      <AnimatePresence initial={false}>
        {a && help && (
          <motion.div
            key="help"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: [0.2, 0, 0, 1] }}
            className="overflow-hidden"
          >
            {a.found ? (
              <div className="space-y-1.5 pt-2.5">
                <div className="text-[11.5px] text-fg-2">{a.kind === 'agy' ? 'Start it once and sign in:' : 'Sign in from a terminal:'}</div>
                <Command text={a.login} />
              </div>
            ) : (
              <div className="space-y-1.5 pt-2.5">
                {a.install ? (
                  <>
                    <div className="text-[11.5px] text-fg-2">Install it, then sign in with {a.login}:</div>
                    <Command text={a.install} />
                  </>
                ) : (
                  <div className="text-[11.5px] leading-relaxed text-fg-3">
                    {a.kind === 'codex' ? 'Reinstall LARP to restore the bundled Codex executable.' : <>Optional. Once it is installed at {a.path}, LARP can start Antigravity sessions too.</>}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </Row>
  )
}

// ---- 2. Accounts

interface AccountDraft {
  id: string
  name: string
  configDir: string
  on: boolean
  loggedIn: boolean | null
  who: string | null
}

const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)

/** "~/.claude" → Default, "~/.claude-side" → Side. */
const nameFor = (dir: string): string => {
  const m = dir.match(/\.claude-(.+)$/)
  if (!m) return 'Default'
  return m[1].charAt(0).toUpperCase() + m[1].slice(1)
}
const idFor = (dir: string): string => slug(dir.match(/\.claude-(.+)$/)?.[1] ?? 'default') || 'account'

export const loginCommand = (dir: string): string => (dir === '~/.claude' ? 'claude /login' : `CLAUDE_CONFIG_DIR=${dir} claude /login`)

/** The drafts: accounts already in config.json first (their ids stay, sessions point at them), then new dirs. */
function merge(accounts: Account[], dirs: ClaudeDir[], extra: AccountDraft[]): AccountDraft[] {
  const out: AccountDraft[] = accounts.map((a) => {
    const d = dirs.find((x) => x.configDir === a.configDir)
    return { id: a.id, name: a.name, configDir: a.configDir, on: true, loggedIn: d?.loggedIn ?? null, who: d?.who ?? null }
  })
  for (const d of dirs)
    if (!out.some((x) => x.configDir === d.configDir))
      out.push({ id: idFor(d.configDir), name: nameFor(d.configDir), configDir: d.configDir, on: d.loggedIn, loggedIn: d.loggedIn, who: d.who })
  for (const e of extra) if (!out.some((x) => x.configDir === e.configDir)) out.push(e)
  // Ids must be unique.
  const seen = new Set<string>()
  for (const a of out) {
    let id = a.id
    for (let n = 2; seen.has(id); n++) id = `${a.id}-${n}`
    a.id = id
    seen.add(id)
  }
  return out
}

/** The accounts as they are being edited: config.json's, the config dirs found, and what is typed in. */
export function useAccountsEditor() {
  const look = useLook()
  const [saved, setSaved] = useState<Account[] | null>(() => remembered<Account[]>('accounts'))
  const [dirs] = usePoll(() => window.setup.claudeDirs(), 3000, 'claude-dirs')
  // From the remembered answers at once, so a section opened again does not flash its placeholders.
  const [drafts, setDrafts] = useState<AccountDraft[] | null>(() => (saved && dirs ? merge(saved, dirs, []) : null))
  const [adding, setAdding] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useCheerOn(dirs ? dirs.filter((d) => d.loggedIn).length : null)

  useEffect(() => {
    void window.larp.config().then(
      (c) => setSaved(remember('accounts', c.accounts ?? [])),
      () => setSaved([])
    )
  }, [])
  // Login states come in with every poll; names and switches typed here stay.
  useEffect(() => {
    if (!saved || !dirs) return
    setDrafts((cur) => {
      const fresh = merge(saved, dirs, [])
      if (!cur) return fresh
      const kept = cur.map((d) => {
        const f = dirs.find((x) => x.configDir === d.configDir)
        return f ? { ...d, loggedIn: f.loggedIn, who: f.who } : d
      })
      for (const f of fresh) if (!kept.some((k) => k.configDir === f.configDir)) kept.push(f)
      return kept
    })
  }, [saved, dirs])

  const set = (i: number, change: Partial<AccountDraft>): void =>
    setDrafts((cur) => cur && cur.map((d, j) => (j === i ? { ...d, ...change } : d)))

  const add = (): void => {
    const name = (adding ?? '').trim()
    const s = slug(name)
    if (!s || !drafts) return
    const configDir = `~/.claude-${s}`
    if (drafts.some((d) => d.configDir === configDir)) return setError(`${configDir} is in the list already`)
    setDrafts([...drafts, { id: s, name, configDir, on: true, loggedIn: false, who: null }])
    setAdding(null)
    setError(null)
  }

  const list = (drafts ?? []).filter((d) => d.on).map(({ id, name, configDir }) => ({ id, name: name.trim() || id, provider: 'claude' as const, configDir }))
  const key = (l: Pick<Account, 'id' | 'name' | 'configDir'>[]): string => JSON.stringify(l.map(({ id, name, configDir }) => ({ id, name, configDir })))
  const dirty = !!drafts && !!saved && key(saved) !== key(list)

  /** Write the accounts to config.json; true when they are saved (or were already). */
  const save = async (): Promise<boolean> => {
    if (!drafts || !dirty) return true
    if (!list.length) {
      setError('Keep at least one account.')
      return false
    }
    setBusy(true)
    setError(null)
    try {
      const c = await window.larp.setConfig({ accounts: list })
      setSaved(remember('accounts', c.accounts ?? list))
      void look.react('nod')
      return true
    } catch (e) {
      setError(errText(e))
      void look.react('wince')
      return false
    } finally {
      setBusy(false)
    }
  }
  /** Put the list back as config.json has it. */
  const reset = (): void => {
    if (saved && dirs) setDrafts(merge(saved, dirs, []))
    setError(null)
  }

  return { drafts, set, adding, setAdding, add, error, busy, dirty, save, reset }
}

export type AccountsEditor = ReturnType<typeof useAccountsEditor>

export function AccountsStep({ nav }: { nav: Nav }) {
  const ed = useAccountsEditor()
  return (
    <>
      <Head title="Claude Code accounts">
        Each login lives in its own config dir. Name the ones sessions may run on; LARP picks the one last used in a repo.
      </Head>
      <AccountsList ed={ed} className="max-h-[300px]" />
      <Foot
        nav={nav}
        primary={
          <Btn kind="primary" onClick={() => void ed.save().then((ok) => ok && nav.next())} disabled={ed.busy} autoFocus>
            Save and continue <ArrowRight size={14} />
          </Btn>
        }
      />
    </>
  )
}

/** The accounts with their switches and names, "Add another account", and the error, if any. */
export function AccountsList({ ed, className }: { ed: AccountsEditor; className?: string }) {
  const look = useLook()
  const { drafts, set, adding, setAdding, add, error } = ed
  const fade = useFadeIn(!!drafts)
  return (
    <>
      <div className={cn('space-y-2 overflow-y-auto pr-0.5', fade, className)}>
        {(drafts ?? []).map((d, i) => (
          <Row key={d.configDir} className={cn(!d.on && 'opacity-60')}>
            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={d.on}
                onChange={(e) => set(i, { on: e.target.checked })}
                aria-label={`Use ${d.configDir}`}
                className="size-4 shrink-0 accent-[var(--accent)]"
              />
              <input
                value={d.name}
                onChange={(e) => {
                  set(i, { name: e.target.value })
                  look.lookAt(e.target)
                }}
                onFocus={(e) => look.lookAt(e.target)}
                onBlur={() => look.lookAt(null)}
                spellCheck={false}
                aria-label="Account name"
                className="h-7 w-[132px] shrink-0 rounded-md border border-transparent bg-transparent px-1.5 text-[13px] font-medium text-fg outline-none hover:border-line focus:border-[var(--ring)]"
              />
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-[11px] text-fg-3">{d.configDir}</div>
                {d.who && <div className="truncate text-[11px] text-fg-3">{d.who}</div>}
              </div>
              <Badge tone={d.loggedIn ? 'ok' : d.loggedIn === false ? 'warn' : 'off'}>
                {d.loggedIn ? 'Signed in' : d.loggedIn === false ? 'Not signed in' : 'Not found'}
              </Badge>
            </div>
            {d.on && d.loggedIn === false && (
              <div className="mt-2.5 pl-7">
                <Command text={loginCommand(d.configDir)} />
              </div>
            )}
          </Row>
        ))}
        {!drafts && (remembered<Account[]>('accounts') ?? DEFAULT_BONES).map((a) => <AccountBone key={a.configDir} dir={a.configDir} />)}
      </div>
      {adding == null ? (
        <Btn kind="ghost" className="mt-2 h-7 px-2 text-[11.5px]" onClick={() => setAdding('')}>
          <Plus size={13} /> Add another account
        </Btn>
      ) : (
        <div className="mt-3 flex items-end gap-2">
          <div className="flex-1">
            <Field
              label="Name of the new account"
              value={adding}
              onChange={setAdding}
              placeholder="Side project"
              autoFocus
              onEnter={add}
              hint={adding.trim() ? <>Its config dir: <span className="font-mono">~/.claude-{slug(adding) || '…'}</span>. Log in there after adding it.</> : undefined}
            />
          </div>
          <Btn className={adding.trim() ? 'mb-[22px]' : ''} onClick={add} disabled={!slug(adding)}>
            Add
          </Btn>
        </div>
      )}
      {error && <div className="mt-2"><ErrorText>{error}</ErrorText></div>}
    </>
  )
}

const DEFAULT_BONES = [{ configDir: '~/.claude' }, { configDir: '~/.claude-work' }]

/** An account row, loading: switch, name, config dir and login, status. */
function AccountBone({ dir }: { dir: string }) {
  return (
    <Row>
      <div className="flex items-center gap-3">
        <span aria-hidden className="skel size-4 shrink-0 rounded-[4px]" />
        <div className="flex h-7 w-[132px] shrink-0 items-center px-1.5 text-[13px] font-medium">
          <Bone>{nameFor(dir)}</Bone>
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono text-[11px]">
            <Bone>{dir}</Bone>
          </div>
          <div className="truncate text-[11px]">
            <Bone>someone@example.com</Bone>
          </div>
        </div>
        <BadgeBone width={72} />
      </div>
    </Row>
  )
}

// ---- 3. Projects

export function ProjectsStep({ nav }: { nav: Nav }) {
  return (
    <ProjectsBody
      head={(info) => (
        <Head title="Where your projects are">
          New sessions offer the git repos in these folders, most recently used first.
          {info && !info.custom && ' LARP looks in the usual places until you pick your own.'}
        </Head>
      )}
      foot={<Foot nav={nav} />}
    />
  )
}

/** The project folders with their repo counts, add and remove, and the repos found. */
export function ProjectsBody({ head, foot, all }: { head?: (info: RootsInfo | null) => ReactNode; foot?: ReactNode; all?: boolean }) {
  const look = useLook()
  const [info, setInfo] = useState<RootsInfo | null>(() => remembered<RootsInfo>('roots'))
  const [error, setError] = useState<string | null>(null)
  const fade = useFadeIn(!!info)
  useEffect(() => {
    void window.setup.roots().then((r) => setInfo(remember('roots', r)), (e) => setError(errText(e)))
  }, [])
  const change = async (list: string[]): Promise<void> => {
    setError(null)
    try {
      const before = info?.repos.length ?? 0
      const next = await window.setup.setRoots(list)
      setInfo(remember('roots', next))
      // The app's own list of repos (empty panes offer them) is read again.
      dispatchEvent(new Event('larp:roots'))
      if (next.repos.length > before) void look.react('cheer')
    } catch (e) {
      setError(errText(e))
    }
  }
  const pick = async (): Promise<void> => {
    const dir = await window.setup.pickRoot()
    if (dir && info) await change([...info.roots.filter((r) => info.custom || r.exists).map((r) => r.path), dir])
  }
  const shown = info?.roots.filter((r) => info.custom || r.exists) ?? []
  return (
    <>
      {head?.(info)}
      <div className={cn('space-y-1.5', fade)}>
        {!info && !error && ['~/projects', '~/code'].map((p) => (
          <div key={p} className="flex h-10 items-center gap-3 rounded-xl border border-line bg-surface px-3.5">
            <span className="min-w-0 flex-1 font-mono text-[12px]">
              <Bone>{p}</Bone>
            </span>
            <span className="shrink-0 text-[11.5px]">
              <Bone>4 repos</Bone>
            </span>
            <span className="size-6 shrink-0" />
          </div>
        ))}
        {shown.map((r) => (
          <div key={r.path} className="flex h-10 items-center gap-3 rounded-xl border border-line bg-surface px-3.5">
            <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg">{r.path}</span>
            <span className="shrink-0 text-[11.5px] text-fg-3 tabular-nums">
              {r.exists ? `${r.repos} repo${r.repos === 1 ? '' : 's'}` : 'missing'}
            </span>
            <button
              onClick={() => void change(shown.filter((x) => x.path !== r.path).map((x) => x.path))}
              aria-label={`Remove ${r.path}`}
              className="grid size-6 shrink-0 place-items-center rounded-md text-fg-3 transition-colors hover:bg-hover hover:text-fg"
            >
              <X size={13} />
            </button>
          </div>
        ))}
        {info && !shown.length && (
          <div className="rounded-xl border border-dashed border-line-strong px-3.5 py-3 text-[12px] text-fg-3">
            No project folder found in the usual places ({info.defaults.slice(0, 4).join(', ')} …).
          </div>
        )}
      </div>
      <div className="mt-2 flex items-center gap-1">
        <Btn kind="ghost" className="h-7 px-2 text-[11.5px]" onClick={() => void pick()}>
          <FolderPlus size={13} /> Add a folder…
        </Btn>
        {info?.custom && (
          <Btn kind="ghost" className="h-7 px-2 text-[11.5px]" onClick={() => void change([])}>
            <RotateCcw size={12} /> Back to the usual places
          </Btn>
        )}
      </div>
      {!info && !error && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {['pebble-cli', 'lantern-api', 'tide-tables', 'kite-club'].map((r) => (
            <span key={r} aria-hidden className="skel rounded-md px-2 py-0.5 font-mono text-[11px]">
              {r}
            </span>
          ))}
        </div>
      )}
      {info && info.repos.length > 0 && (
        <div className={cn('mt-3 flex flex-wrap gap-1.5', fade)}>
          {info.repos.slice(0, all ? undefined : 9).map((r) => (
            <span key={r} className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-[11px] text-fg-2">
              {r.split('/').pop()}
            </span>
          ))}
          {!all && info.repos.length > 9 && <span className="px-1 py-0.5 text-[11px] text-fg-3">+{info.repos.length - 9} more</span>}
        </div>
      )}
      {error && <div className="mt-2"><ErrorText>{error}</ErrorText></div>}
      {all && <NoFolderSetting />}
      {foot}
    </>
  )
}

/** Settings → Projects: the folder a session started with "No folder" runs in (config.json `noFolderDir`). */
function NoFolderSetting() {
  const nf = useNoFolder()
  const [error, setError] = useState<string | null>(null)
  const set = async (path: string | null): Promise<void> => {
    setError(null)
    try {
      await window.setup.setNoFolder(path)
      dispatchEvent(new Event(NO_FOLDER_EVENT))
    } catch (e) {
      setError(errText(e))
    }
  }
  const pick = async (): Promise<void> => {
    const dir = await window.larp.pickDir()
    if (dir) await set(dir)
  }
  return (
    <Group
      className="mt-7"
      title="Folder for sessions without a project"
      text={<>A session started with “No folder” runs here. By default the folder your projects share, else ~/projects, else your home.</>}
    >
      <div data-no-folder-setting className="flex items-center gap-3 px-3.5 py-3">
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono text-[12.5px] text-fg">{nf ? home(nf.path) : <Bone>~/projects</Bone>}</div>
          <div className="mt-0.5 truncate text-[11.5px] text-fg-3">
            {!nf ? <Bone>The default</Bone> : nf.missing ? `${home(nf.custom!)} does not exist, so the default is used` : nf.custom ? 'Picked by you' : 'The default'}
          </div>
        </div>
        <Btn kind="ghost" className="h-7 shrink-0 px-2 text-[11.5px]" onClick={() => void pick()}>
          <FolderOpen size={13} /> Choose…
        </Btn>
        {nf?.custom && (
          <Btn kind="ghost" className="h-7 shrink-0 px-2 text-[11.5px]" onClick={() => void set(null)}>
            <RotateCcw size={12} /> Default
          </Btn>
        )}
      </div>
      {error && <div className="px-3.5 pb-3"><ErrorText>{error}</ErrorText></div>}
    </Group>
  )
}

// ---- 4. Boards (boards.tsx)

export { BoardsStep }

// ---- 5. QUEST's tools for sessions

export function SessionsStep({ nav }: { nav: Nav }) {
  return (
    <>
      <Head title="QUEST in every session">
        Optional. Sessions get QUEST's tools (cards, comments, moves) through LARP, signed in as you. This is a login of its
        own, named “LARP sessions” in QUEST's Connected apps.
      </Head>
      <SessionsBody />
      <Foot nav={nav} />
    </>
  )
}

// ---- 6. What the sidebar shows

/** The same switches as Settings → Sidebar. The board's is on once a board was added in the step before. */
export function SidebarStep({ nav }: { nav: Nav }) {
  return (
    <>
      <Head title="What do you want in the sidebar?">
        New session and your sessions are always there. Switch on what else you want above them; Settings → Sidebar
        changes it later.
      </Head>
      <div className="divide-y divide-line rounded-xl border border-line bg-surface">
        <NavSwitches />
      </div>
      <Foot nav={nav} skip={false} />
    </>
  )
}

/** The daemon answers 404 on /quest-mcp: it runs from before this app (main says so in its error). */
const oldDaemon = (e: string | null): boolean => !!e && /older than this app/.test(e)
export const RESTART_DAEMON = 'systemctl --user restart larp'

/** Whether sessions get QUEST's tools, and the login that gives them. */
export function SessionsBody() {
  const look = useLook()
  const [conn, setConnState] = useState<McpConnection | null | undefined>(() => remembered<{ c: McpConnection | null }>('mcp')?.c)
  const setConn = (c: McpConnection | null): void => setConnState(remember('mcp', { c }).c)
  const fade = useFadeIn(conn !== undefined)
  const [urls, setUrls] = useState<string[]>([])
  const [url, setUrl] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void window.setup.mcp().then(setConn, (e) => {
      setConn(null)
      setError(errText(e))
    })
    void window.board.trackers().then((l) => {
      const list = [...new Set(l.trackers.filter((t) => t.kind === 'quest').map((t) => t.site))]
      setUrls(list)
      setUrl((u) => u || list[0] || '')
    })
  }, [])
  const run = async (f: () => Promise<McpConnection | null | void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const c = await f()
      setConn(c ?? null)
      if (c) void look.react('cheer')
      setToken(null)
    } catch (e) {
      setError(errText(e))
      void look.react('wince')
    } finally {
      setBusy(false)
    }
  }
  if (oldDaemon(error))
    return (
      <Row className="space-y-2.5">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1 text-[13px] font-medium text-fg">The daemon is older than this app</div>
          <Badge tone="warn">Restart needed</Badge>
        </div>
        <p className="text-[12px] leading-relaxed text-fg-2">
          It does not know QUEST's tools for sessions yet. Restart it when no session is busy; running sessions come back
          on their own.
        </p>
        <Command text={RESTART_DAEMON} />
      </Row>
    )
  if (conn === undefined && !error) return <RowBone name="Sessions use QUEST" line="https://kanban.example.com · browser login" />
  return (
    <div className={fade}>
      {conn ? (
        <Row>
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium text-fg">Sessions use QUEST</div>
              <div className="truncate font-mono text-[11px] text-fg-3">
                {conn.url} · {conn.via === 'oauth' ? 'browser login' : 'personal token'}
              </div>
            </div>
            <Badge tone="ok">On</Badge>
            <Btn kind="ghost" className="h-7 px-2 text-[11.5px]" disabled={busy} onClick={() => void run(() => window.setup.mcpOff())}>
              Turn off
            </Btn>
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-fg-3">New sessions have the tools; running ones get them when they restart.</p>
        </Row>
      ) : (
        <div className="space-y-3">
          {urls.length > 1 ? (
            <div className="flex flex-wrap gap-1.5">
              {urls.map((u) => (
                <Btn key={u} kind={u === url ? 'secondary' : 'ghost'} className="h-7 font-mono text-[11.5px]" onClick={() => setUrl(u)}>
                  {u.replace(/^https?:\/\//, '')}
                </Btn>
              ))}
            </div>
          ) : (
            <Field label="QUEST URL" value={url} onChange={setUrl} placeholder="https://kanban.example.com" type="url" mono />
          )}
          {token == null ? (
            <div className="flex items-center gap-2">
              <Btn kind="primary" disabled={busy || !/^https?:\/\/./.test(url)} onClick={() => void run(() => window.setup.mcpLogin(url))}>
                {busy ? 'Waiting for the browser…' : 'Connect in the browser'}
              </Btn>
              <Btn kind="ghost" className="text-[11.5px]" onClick={() => setToken('')}>
                Use a personal token
              </Btn>
            </div>
          ) : (
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Field label="Personal token" value={token} onChange={setToken} type="password" mono autoFocus placeholder="sn_…" />
              </div>
              <Btn disabled={busy || !token.trim() || !url} onClick={() => void run(() => window.setup.mcpToken(url, token))}>
                Connect
              </Btn>
            </div>
          )}
        </div>
      )}
      {error && <div className="mt-2"><ErrorText>{error}</ErrorText></div>}
    </div>
  )
}

// ---- 6. Done

interface Summary {
  agents: AgentCheck[]
  accounts: Account[]
  roots: RootsInfo | null
  boards: { name: string; kind: string }[]
  mcp: McpConnection | null
  sidebar: string[]
}

/** The summary's lines and a value of about the usual length, for the placeholders. */
const DONE_LINES: [string, string][] = [
  ['Agents', 'Claude Code, Antigravity CLI'],
  ['Accounts', 'Default'],
  ['Projects', '12 repos in 1 folder'],
  ['Boards', 'Team board (QUEST)'],
  ['Sessions', 'QUEST tools on'],
  ['Sidebar', 'Board, Office']
]

export function DoneStep({ nav, finish }: { nav: Nav; finish: () => void }) {
  const look = useLook()
  const [s, setS] = useState<Summary | null>(null)
  useEffect(() => {
    void Promise.all([
      window.setup.agents().catch(() => []),
      window.larp.config().then((c) => c.accounts ?? [], () => []),
      window.setup.roots().catch(() => null),
      window.board.trackers().then((l) => l.trackers.map((t) => ({ name: t.name, kind: t.kind })), () => []),
      window.setup.mcp().catch(() => null),
      window.ext.list().then(enabledPanels, () => []),
      window.webapps.list().catch(() => [])
    ]).then(([agents, accounts, roots, boards, mcp, panels, apps]) => {
      setS({ agents, accounts, roots, boards, mcp, sidebar: navSummary({ boards: boards.length, panels, apps }) })
      void look.react('cheer')
    })
  }, [look])
  const ready = s?.agents.filter((a) => a.found && a.loggedIn).map((a) => a.name) ?? []
  // Until the checks answer, the same lines with stand-ins for their values, so nothing moves when they come.
  const lines: [string, string | null, boolean][] = s
    ? [
        ['Agents', ready.length ? ready.join(', ') : 'none signed in yet', ready.length > 0],
        ['Accounts', s.accounts.map((a) => a.name).join(', ') || 'Default', true],
        ['Projects', s.roots ? `${s.roots.repos.length} repo${s.roots.repos.length === 1 ? '' : 's'} in ${s.roots.roots.filter((r) => r.exists).length} folder${s.roots.roots.filter((r) => r.exists).length === 1 ? '' : 's'}` : '–', !!s.roots?.repos.length],
        ['Boards', s.boards.length ? s.boards.map((b) => `${b.name} (${b.kind === 'jira' ? 'Jira' : 'QUEST'})`).join(', ') : 'none yet', s.boards.length > 0],
        ['Sessions', s.mcp ? 'QUEST tools on' : 'QUEST tools off', !!s.mcp],
        ['Sidebar', ['New session', ...s.sidebar].join(', '), true]
      ]
    : DONE_LINES.map(([k, v]) => [k, null, true] as [string, null, boolean])
  return (
    <>
      <Head title="All set">Everything here can be changed later in Settings: the gear in the title bar, or Ctrl ,.</Head>
      <div className="divide-y divide-line rounded-xl border border-line bg-surface">
        {lines.map(([k, v, ok]) => (
          <div key={k} className="flex items-center gap-3 px-3.5 py-2.5">
            <span className="w-[76px] shrink-0 text-[12px] font-medium text-fg-2">{k}</span>
            <span className={cn('min-w-0 flex-1 truncate text-[12.5px]', ok ? 'text-fg' : 'text-fg-3')}>
              {v === null ? <Bone>{DONE_LINES.find((l) => l[0] === k)?.[1]}</Bone> : <span className="fade-in">{v}</span>}
            </span>
          </div>
        ))}
      </div>
      <Foot
        nav={nav}
        skip={false}
        primary={
          <Btn kind="primary" onClick={finish} autoFocus>
            Open LARP <ArrowRight size={14} />
          </Btn>
        }
      />
    </>
  )
}
