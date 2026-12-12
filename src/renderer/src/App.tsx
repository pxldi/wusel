import { codexShellCommand, codexShellPlatform } from '@/lib/codex-shell.mts'
import {
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  Bot,
  Check,
  ChevronRight,
  Columns2,
  Copy,
  Eye,
  FolderTree,
  FolderX,
  GitBranch,
  GitPullRequestArrow,
  Layers,
  PanelLeft,
  Pencil,
  Play,
  Plus,
  Rows2,
  Settings,
  Power,
  Trash2
} from 'lucide-react'
import { getPref, reducedMotion, toggleZen, usePref } from '@/lib/prefs'
import { Fade, Swap } from '@/components/Reveal'
import { isZenKey, layoutTransition } from '@/lib/zen.mts'
import { adoptPanels, isAppNav, navItems, navTabs, useNavOn } from '@/lib/nav.mts'
import { useAppBadges, useWarmApps, useWebApps } from '@/lib/webapps'
import { appNav } from '@/lib/webapp-nav.mts'
import { animate, AnimatePresence, motion, useMotionValue } from 'motion/react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast, Toaster } from 'sonner'
import { ImageViewer } from './components/ImageViewer'
import { BoardOverlays } from './board/Panes'
import { BoardsProvider, useBoards } from './board/store'
import { boardBadge } from './board/unread.mts'
import { enabledPanels, ExtensionOverlays, ExtensionsProvider, extTab, keepTab, useExtensions } from './extensions'
import type { ThemeMode } from '../../../shared/app'
import type { Session } from '../../../shared/protocol'
import { finished, sessionTree } from '../../../shared/subsessions.mts'
import { compareSessions, holdOrder } from '../../../shared/session-order.mts'
import { noWorktreeLine } from '../../../shared/branch.mts'
import { NewSession } from './components/NewSession'
import { Palette } from './components/Palette'
import { RenameDialog } from './components/RenameDialog'
import { EndSessionDialog } from './components/EndSessionDialog'
import { type ArchiveAsk, ArchiveReviewDialog } from './components/ArchiveReviewDialog'
import { openCount } from '../../../shared/review.mts'
import { Settings as SettingsDialog } from './settings/Settings'
import { openSettings } from './settings/store'
import * as SidePanel from './lib/sidepanel'
import { ZenToggle } from './components/ZenToggle'
import { DragLayer } from './components/DragLayer'
import { TicketGhost } from './components/TicketGhost'
import { UsageMeter } from './components/UsageMeter'
import { AgentMark } from './components/AgentBits'
import { PrIcon } from './components/PrIcon'
import { useForgeDotsPoller } from './lib/forge'
import { agentOf, FEATURES } from '../../../shared/agent-kind.mts'
import { forgetTranscript, remoteOf } from '@/lib/transcripts'
import { dropStrayCarets } from '@/lib/shown'
import { useLatest } from '@/lib/stable'
import { Later, NodeView, type PaneActions } from './components/Panes'
import { justDragged, pressToDrag, setDropHandler } from '@/lib/drag'
import { StatusIcon } from './components/StatusIcon'
import { WindowControls } from './components/WindowControls'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { FocusChips, ProjectMark, ProjectSidebar, type Row, type SectionFns, SuggestProjects } from './components/ProjectSections'
import { followProjects, moveToGroup, noteSessions, setProjects, setSessionProject, useProjects } from '@/lib/projects'
import { AUTO, membership } from '../../../shared/projects.mts'
import { type Place, placeOfTicket, settle } from '@/lib/place.mts'
import { landIn, noteSplit } from './components/Place'
import { groupMembership, lingers, nextExpiry, rootOf } from '../../../shared/groups.mts'
import * as L from '@/lib/layout'
import { Hint } from '@/components/ui/tooltip'
import { reveal } from '@/lib/reveal'
import { type TicketInfo, TicketContext } from '@/lib/tickets'
import { isTicketKey } from '../../../shared/keys.mts'
import { toolName } from '../../../shared/tracker-name.mts'
import { addTicketContext } from '@/lib/ticketctx'
import { backgroundOf, base, COLOR, type Group, groupOf, labelOf } from '@/lib/session'
import { drop as dropTerm, retheme } from '@/lib/terms'
import { APP_NAME } from '../../../shared/brand.mts'
import { codexDesktopLink } from '../../../shared/codex-desktop.mts'
import { ProposalCards, SessionToolEffects, useProposalDraft } from './components/SessionTools'
import { askBrief, ManagerPin, managerOf, StuckMark } from './components/ManagerPin'
import { BlockedMark } from './components/Blocked'
import { endedBlocked } from '../../../shared/blocked.mts'
import { ManagerActionToasts } from './components/ManagerTab'
import { TicketChangeToasts } from './components/TicketToasts'
import { dailySeenToday } from './components/DailyPane'
import { EveningTimer } from './components/ReviewEvening'
import { followReviewQueue } from '@/lib/reviewqueue'
import { inboxOf } from '../../../shared/manager.mts'
import { publishSessions } from '@/lib/helpers'

const resolveDark = (m: ThemeMode): boolean =>
  m === 'dark' || (m === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
const clean = (e: Error): string => e.message.replace(/^Error invoking remote method '[\w-]+': (Error: )?/, '')
/** What "Wrap up ticket" asks of the session: the /ticket skill's finish, with a merge request. */
const wrapUp = (key: string): string =>
  `/ticket ${key} finish: commit the changes, push the branch, open a merge request and move the ticket to In Review`
/** The project most of my tickets are in, as a key prefix ("PROJ-"); empty without tickets. */
function projectPrefix(t: Record<string, unknown>): string {
  const n = new Map<string, number>()
  for (const k of Object.keys(t)) {
    const p = k.split('-')[0]
    n.set(p, (n.get(p) ?? 0) + 1)
  }
  const best = [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  return best ? `${best}-` : ''
}

/** The "New session" item: dragged onto a pane it opens the quick start there (L.dropNew). */
const NEW = '@new'
const RANK: Record<Group, number> = { attention: 0, waiting: 1, held: 2, working: 3, stopped: 4 }

/** The sidebar's width when open; the user drags its right edge between MIN and MAX. */
const SIDE = { default: 232, min: 200, max: 480, rail: 40 }
const clampSide = (w: number): number => Math.round(Math.min(SIDE.max, Math.max(SIDE.min, w)))
function loadSide(): number {
  const w = Number(localStorage.getItem('sidebar-width'))
  return w ? clampSide(w) : SIDE.default
}

/** Leads whose helpers are folded away in the list. */
function loadCollapsed(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem('collapsed') ?? '[]') as unknown
    return new Set(Array.isArray(v) ? v.map(String) : [])
  } catch {
    return new Set()
  }
}

type RowFns = {
  show: (id: string) => void
  toggleGroup: (id: string) => void
  sessionMenu: (s: Session) => React.ReactNode
  /** The pane the session is in, if any. */
  paneOf: (id: string) => string | null
}

const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1)

const sameSessions = (a: Session[], b: Session[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * A session in the sidebar. A memo: the app renders on every tab switch, and each row has a tooltip, a menu and
 * a layout animation. Only the rows whose session or marks changed render.
 */
const SessionRow = memo(
  function SessionRow({
    s,
    depth,
    helpers,
    open,
    name,
    active,
    inPane,
    rail,
    showPr,
    agentMarks,
    dimStopped,
    done,
    fns
  }: {
    /** The sidebar's order: when it changes every row renders, so motion animates the rows that move. */
    order: string
    s: Session
    /** Archived and still shown in its topic group (shared/groups.mts): muted, a check mark for its dot. */
    done?: boolean
    depth: number
    helpers: Session[]
    open: boolean
    /** The ticket's title. */
    name: string | null
    /** The session the focused pane shows. */
    active: boolean
    /** It has a tab in some pane. */
    inPane: boolean
    rail: boolean
    showPr: boolean
    agentMarks: boolean
    dimStopped: boolean
    fns: RowFns
  }) {
  const g = groupOf(s)
  const zen = usePref('zen')
  const state = cap(labelOf(s))
  const full = [s.key ?? s.name, name].filter(Boolean).join(' ')
  // Folded: the most urgent helper's state stands in for the group, so one that needs me does not disappear.
  const urgent = !open && helpers.length ? helpers.map(groupOf).sort((a, b) => RANK[a] - RANK[b])[0] : null
  return (
    // Not modal: a modal menu that opens a dialog leaves pointer-events: none on <body> (Radix).
    <ContextMenu modal={false}>
      {/* The full name when the row cuts it; in the rail, where the row is only a dot, the name and the state. */}
      <Hint label={rail ? `${full} · ${state}` : full} cut={!rail} side="right">
      <ContextMenuTrigger asChild>
        <motion.button
          // Zen: a row slides only when I moved it; one that another session's news moves jumps there.
          layout="position"
          transition={layoutTransition(zen)}
          data-rail-indent=""
          initial={zen ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={zen ? undefined : { opacity: 0 }}
          onPointerDown={(e) =>
            pressToDrag(e, { id: s.id, from: fns.paneOf(s.id), label: s.key ?? s.name, color: COLOR[g], row: true })
          }
          onClick={() => !justDragged() && fns.show(s.id)}
          className={[
            'relative flex w-full flex-col justify-center rounded-lg py-[6px] pr-[13px] text-left outline-none transition-colors hover:bg-surface-2 focus-visible:bg-surface-2',
            depth && !rail ? 'pl-[31px]' : 'pl-[13px]',
            active ? 'bg-surface-2/80 text-fg' : inPane ? 'text-fg' : 'text-fg-2',
            g === 'stopped' && dimStopped && !done ? 'opacity-55' : ''
          ].join(' ')}
          data-done={done ? '' : undefined}
        >
          {depth > 0 && <span data-rail-part="wide" className="absolute top-0 bottom-0 left-[19px] w-px bg-[var(--border)]" />}
          {/* One line, as in Claude Desktop: dot, title, then small marks. A done row is muted here: motion's own opacity is on the button. */}
          <span className={['flex w-full min-w-0 items-center gap-2.5', done ? 'text-fg-3 opacity-60' : ''].join(' ')}>
            <Hint label={rail ? null : done ? 'Done' : state}>
              <span className="shrink-0">
                {done ? (
                  <span className="grid size-3 place-items-center text-fg-3">
                    <Check size={12} strokeWidth={2.5} aria-label="Done" />
                  </span>
                ) : (
                  <StatusIcon group={g} size={12} background={backgroundOf(s)} />
                )}
              </span>
            </Hint>
            {/* Kept in the rail, faded out (styles.css, [data-rail-part]), so folding the sidebar does not cut it off at once. */}
            <span data-rail-part="wide" aria-hidden={rail || undefined} inert={rail} className="flex min-w-0 flex-1 items-center gap-2.5">
                <span className="min-w-0 flex-1 truncate text-[12.5px]">
                  <span className="font-medium">{s.key ?? s.name}</span>
                  {s.key && name && <span className="text-fg-2"> {name}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {showPr && s.pr && <PrIcon pr={s.pr} />}
                  {s.stuck && <StuckMark stuck={s.stuck} />}
                  {g === 'waiting' && endedBlocked(s) && <BlockedMark blocked={endedBlocked(s)!} />}
                  <AnimatePresence initial={false}>
                    {(s.agents ?? 0) > 0 && (
                      <motion.span
                        // A session's agents start on their own: in zen the count is just there (as board/Card.tsx).
                        initial={zen ? false : { scale: 0 }}
                        animate={{ scale: 1 }}
                        exit={zen ? undefined : { scale: 0 }}
                        transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
                        data-zen-hide
                        className="flex items-center gap-0.5 text-[10.5px] font-medium text-[var(--warn-text)]"
                      >
                        <Bot size={11} />
                        {s.agents}
                      </motion.span>
                    )}
                  </AnimatePresence>
                  {helpers.length > 0 && (
                    <span
                      role="button"
                      aria-expanded={open}
                      aria-label={open ? 'Fold helpers' : 'Show helpers'}
                      // Its own trigger, so the row's name tooltip does not open over it (TooltipTrigger).
                      data-tooltip-trigger=""
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation()
                        fns.toggleGroup(s.id)
                      }}
                      className="-my-1 flex h-5 items-center gap-1 rounded-md px-1 text-[10.5px] font-medium text-fg-3 tabular-nums transition-colors hover:bg-line-strong hover:text-fg-2"
                    >
                      {urgent && urgent !== 'stopped' && <StatusIcon group={urgent} size={10} />}
                      {helpers.length}
                      <ChevronRight size={12} className={['transition-transform', open ? 'rotate-90' : ''].join(' ')} />
                    </span>
                  )}
                  {agentMarks && <AgentMark agent={agentOf(s)} />}
                </span>
            </span>
          </span>
        </motion.button>
      </ContextMenuTrigger>
      </Hint>
      <ContextMenuContent>
        <Later render={() => fns.sessionMenu(s)} />
      </ContextMenuContent>
    </ContextMenu>
  )
  },
  (a, b) => {
    for (const k of Object.keys(b) as (keyof typeof b)[]) if (k !== 'helpers' && a[k] !== b[k]) return false
    return sameSessions(a.helpers, b.helpers)
  }
)

export function App() {
  const [sessions, setSessions] = useState<Record<string, Session>>({})
  useForgeDotsPoller(sessions)
  // Helper cards in a lead's chat read their helper from here (lib/helpers.ts).
  useLayoutEffect(() => publishSessions(sessions), [sessions])
  const [layout, setLayout] = useState<L.Node>(L.load)
  const [focused, setFocused] = useState<string | null>(null)
  const [maximized, setMaximized] = useState<string | null>(null)
  const [rail, setRail] = useState(() => localStorage.getItem('rail') === '1')
  const sideW = useRef(loadSide())
  // A motion value: dragging the edge moves the sidebar without rendering every row on each pointer move.
  const sideWidth = useMotionValue(rail ? SIDE.rail : sideW.current)
  const [theme, setTheme] = useState<ThemeMode>('system')
  const showUsage = usePref('sidebar.usage')
  const showPr = usePref('sidebar.pr')
  const agentMarks = usePref('sidebar.agentMarks')
  const dimStopped = usePref('sidebar.dimStopped')
  const sortBy = usePref('sidebar.sort')
  // null until boot says: the first 'daemon' event goes out before this window listens, so it cannot tell.
  const [online, setOnline] = useState<boolean | null>(null)
  const [creating, setCreating] = useState(false)
  /** The ticket the New session dialog opened for (its session button); null for a plain new session. */
  const [startFor, setStartFor] = useState<{ key: string; epic: string | null } | null>(null)
  const proposal = useProposalDraft(() => setCreating(true))
  /** Where the dialog's session goes when it opens from a project's or a group's "+". */
  const [startIn, setStartIn] = useState<Partial<Place> | null>(null)
  const [palette, setPalette] = useState(false)
  const [renaming, setRenaming] = useState<Session | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [collapsed, setCollapsed] = useState(loadCollapsed)
  const [tickets, setTickets] = useState<TicketInfo>({ links: {}, tickets: {} })
  /** Extensions main started (src/main/extensions.ts). */
  const [extIds, setExtIds] = useState<string[]>([])
  const [, tick] = useState(0)
  const layoutRef = useRef(layout)
  layoutRef.current = layout
  /** The sessions as the last event left them, to tell a change from a repeat (a session that archived itself). */
  const known = useRef<Record<string, Session>>({})
  const focusedRef = useRef(focused)
  focusedRef.current = focused
  const area = useRef<HTMLDivElement>(null)

  useEffect(() => L.save(layout), [layout])
  useEffect(dropStrayCarets, [])
  // Keyboard needs a pane to act on: without a click yet, it is the first one.
  useEffect(() => {
    if (!focused || !L.findPane(layout, focused)) setFocused(L.panes(layout)[0]?.id ?? null)
  }, [layout, focused])
  useEffect(() => localStorage.setItem('rail', rail ? '1' : '0'), [rail])
  useEffect(() => {
    // An imperative animate() does not ask MotionConfig: reduced motion is checked here.
    if (reducedMotion()) return void sideWidth.set(rail ? SIDE.rail : sideW.current)
    const a = animate(sideWidth, rail ? SIDE.rail : sideW.current, { type: 'spring', stiffness: 420, damping: 40 })
    return () => a.stop()
  }, [rail, sideWidth])
  const setSide = (w: number): void => {
    sideW.current = clampSide(w)
    sideWidth.set(sideW.current)
    localStorage.setItem('sidebar-width', String(sideW.current))
  }
  const dragSide = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    e.preventDefault()
    const x0 = e.clientX
    const w0 = sideW.current
    const move = (m: PointerEvent): void => {
      sideW.current = clampSide(w0 + m.clientX - x0)
      sideWidth.set(sideW.current)
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.style.cursor = ''
      setSide(sideW.current)
    }
    document.body.style.cursor = 'col-resize'
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  useEffect(() => localStorage.setItem('collapsed', JSON.stringify([...collapsed])), [collapsed])
  const toggleGroup = (id: string): void =>
    setCollapsed((c) => {
      const next = new Set(c)
      if (!next.delete(id)) next.add(id)
      return next
    })

  /**
   * Show a session in the layout (split next to the focused pane when that one is taken). `from`: the pane whose
   * content asked for it, so a new tab there opens right after its current one.
   */
  const show = useCallback((id: string, from: string | null = null) => {
    const r = L.open(layoutRef.current, id, focusedRef.current, from)
    setLayout(r.root)
    setFocused(r.pane)
    setMaximized((m) => (m && m !== r.pane ? null : m))
  }, [])
  // Settings → Manager "Open Daily on the first start of the day": once a day, at start.
  useEffect(() => {
    void window.larp.config().then(
      (c) => (c as unknown as { manager?: { dailyOnStart?: boolean } }).manager?.dailyOnStart && !dailySeenToday() && show(L.DAILY),
      () => {}
    )
  }, [show])
  // A file opened from the chat while the session's panel is popped out: bring that tab to the front.
  useEffect(() => {
    const h = (e: Event): void => {
      const tab = L.sideTab((e as CustomEvent<string>).detail)
      const p = L.paneOf(layoutRef.current, tab)
      if (p && p.session !== tab) setLayout((l) => L.setSession(l, p.id, tab))
    }
    addEventListener('larp:side-show', h)
    return () => removeEventListener('larp:side-show', h)
  }, [])
  // A tab asked for from inside a view: an agent's own tab, or the session a view belongs to (lib/agents.ts).
  useEffect(() => {
    const h = (e: Event): void => show((e as CustomEvent<string>).detail)
    addEventListener('larp:show-tab', h)
    return () => removeEventListener('larp:show-tab', h)
  }, [show])
  // A removed web app takes its tab along; a link of one app that belongs to another shows that app's tab.
  const webApps = useWebApps()
  useWarmApps()
  useEffect(() => {
    if (!webApps) return
    const ids = new Set(webApps.map((a) => L.appTab(a.id)))
    setLayout((l) => L.prune(l, (id) => !L.isAppTab(id) || ids.has(id)))
  }, [webApps])
  useEffect(() => window.webapps.onShow((id) => show(L.appTab(id))), [show])
  // After the setup: the board, when it has one now.
  useEffect(() => {
    const onDone = (): void => void window.board.trackers().then((l) => l.trackers.length && show(L.BOARD))
    addEventListener('larp:setup-done', onDone)
    return () => removeEventListener('larp:setup-done', onDone)
  }, [show])

  useEffect(() => {
    followProjects()
    followReviewQueue()
    void Promise.all([window.larp.boot(), window.ext.list().catch(() => [])]).then(([b, ext]) => {
      setProjects(b.projects ?? [])
      // Before the panels show: a profile from before the sidebar switches keeps their entries.
      adoptPanels(ext)
      setExtIds(ext)
      setTheme(b.theme)
      document.documentElement.classList.toggle('dark', resolveDark(b.theme))
      retheme()
      const map = Object.fromEntries(b.sessions.map((s) => [s.id, s]))
      known.current = { ...map }
      setSessions(map)
      setOnline((o) => o ?? b.up)
      // Board, ticket and extension panels join the layout once; after that the layout is mine. Tabs of
      // extensions that are off now leave it.
      setLayout((l) => {
        let next = L.prune(l, (id) => (L.isOwnedTab(id) ? L.ownerOf(id) in map : (L.isTool(id) && keepTab(id, ext)) || id in map))
        try {
          if (!localStorage.getItem('board-added')) {
            next = L.withBoard(next, enabledPanels(ext).map((p) => extTab(p.id)))
            localStorage.setItem('board-added', '1')
          }
        } catch {
          /* ignore */
        }
        return next
      })
      if (b.focus) show(b.focus)
      else if (L.panes(layoutRef.current).every((p) => !p.session)) {
        const first = b.sessions.find((s) => s.running)
        if (first) show(first.id)
      }
      // The loading screen (intro/Arrival.tsx) waits for this before it lets the hat fly home.
      dispatchEvent(new Event('larp:booted'))
    })
    const offS = window.larp.onSession((s) => {
      const was = known.current[s.id]
      known.current[s.id] = s
      // It archived itself (archive_self) just now: say so, with a way back. Its pane stays open on the reply.
      if (was && !was.archived && s.archived && s.archivedBySelf)
        toast(`${s.name} archived itself`, {
          duration: 10_000,
          action: { label: 'Undo', onClick: () => void act('Could not unarchive', () => window.larp.archive(s.id, false)) }
        })
      setSessions((m) => {
        if (m[s.id]?.running && !s.running) dropTerm(s.id)
        return { ...m, [s.id]: s }
      })
    })
    const offR = window.larp.onRemoved((id) => {
      delete known.current[id]
      dropTerm(id)
      forgetTranscript(id)
      setSessions(({ [id]: _, ...rest }) => rest)
      setLayout((l) => L.prune(l, (x) => L.ownerOf(x) !== id))
    })
    // After the daemon was away (restart, update), reload: terminals and transcripts re-attach, layout stays.
    let wasDown = false
    const offD = window.larp.onDaemon((up) => {
      setOnline(up)
      if (!up) wasDown = true
      else if (wasDown) location.reload()
    })
    const offF = window.larp.onFocus((id) => show(id))
    // A board removed in the settings takes its tab along.
    const offB = window.board.onTrackers((l) => {
      const ids = new Set(l.trackers.slice(1).map((t) => t.id))
      setLayout((x) => L.prune(x, (id) => !id.startsWith(L.BOARD_OF) || ids.has(id.slice(L.BOARD_OF.length))))
    })
    // The same tickets again keep the old object: a new one renders every chat row that has Markdown.
    const loadTickets = (): void =>
      void window.larp.tickets().then((t) => setTickets((old) => (JSON.stringify(old) === JSON.stringify(t) ? old : t)))
    loadTickets()
    const offT = window.larp.onTickets(loadTickets)
    const t = setInterval(() => tick((n) => n + 1), 30_000)
    return () => {
      offS()
      offR()
      offD()
      offF()
      offT()
      offB()
      clearInterval(t)
    }
  }, [show])

  const changeTheme = useCallback((mode: ThemeMode, at?: { x: number; y: number }) => {
    const apply = (): void => {
      setTheme(mode)
      document.documentElement.classList.toggle('dark', resolveDark(mode))
      retheme()
      try {
        localStorage.setItem('theme', mode)
      } catch {
        /* ignore */
      }
    }
    void window.larp.setTheme(mode)
    // The circle that spreads the new theme is motion the reduced-motion choice rules out.
    if (resolveDark(mode) === document.documentElement.classList.contains('dark') || !document.startViewTransition || reducedMotion()) {
      apply()
      return
    }
    const x = at?.x ?? innerWidth - 60
    const y = at?.y ?? 20
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
    const t = document.startViewTransition(() => flushSync(apply))
    void t.ready.then(() =>
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
        { duration: 480, easing: 'cubic-bezier(0.65, 0, 0.35, 1)', pseudoElement: '::view-transition-new(root)' }
      )
    )
  }, [])

  // Under System the window follows the desktop when it switches between light and dark, so a colour scheme
  // switches its variant (or falls back to LARP's light palette) along with it.
  useEffect(() => {
    if (theme !== 'system') return
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const follow = (): void => {
      document.documentElement.classList.toggle('dark', mq.matches)
      retheme()
    }
    mq.addEventListener('change', follow)
    return () => mq.removeEventListener('change', follow)
  }, [theme])

  const title = (s: Session): string | null => (s.key ? (tickets.tickets[s.key]?.summary ?? null) : null)
  const showBeside = (id: string, side: L.Side): void => {
    const root = layoutRef.current
    const target = (focusedRef.current && L.findPane(root, focusedRef.current)) || L.panes(root)[0]
    const old = L.paneOf(root, id)
    let r = old ? L.close(root, old.id) : root
    const t = L.findPane(r, target.id) ?? L.panes(r)[0]
    if (!t.session) {
      r = L.setSession(r, t.id, id)
      setLayout(r)
      setFocused(t.id)
      return
    }
    const sp = L.split(r, t.id, side, id)
    setLayout(sp.root)
    setFocused(sp.pane.id)
  }

  const act = async (what: string, fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn()
    } catch (e) {
      toast.error(what, { description: clean(e as Error) })
    }
  }

  const actions: PaneActions = {
    sessionMenu: (s) => sessionMenu(s),
    sessions,
    online,
    title,
    ticketTitle: (k) => tickets.tickets[k]?.summary ?? null,
    only: layout.t === 'pane' && !layout.session,
    startIn: async (paneId, req, draft) => {
      try {
        const s = await window.larp.start(req)
        if (s.noWorktree) toast(noWorktreeLine(s.noWorktree))
        setSessions((m) => ({ ...m, [s.id]: s }))
        setLayout((l) => (draft ? L.fillDraft(l, paneId, draft, s.id) : L.setSession(l, paneId, s.id)))
        setFocused(paneId)
        return s
      } catch (e) {
        toast.error('Session not started', { description: clean(e as Error) })
        return null
      }
    },
    focused,
    // A maximized pane that closed or moved away maximizes nothing: the others show again.
    maximized: maximized && L.findPane(layout, maximized) ? maximized : null,
    setFocused,
    drop: (item, t) => {
      // A session row onto a project's header in the sidebar: the session goes in that project, by hand.
      if (t.kind === 'project') {
        const s = sessions[item.id]
        // A helper goes where its lead is (shared/projects.mts), so only a lead moves.
        if (!s || (s.parent && sessions[s.parent])) return
        if ((projectOf.get(s.id) ?? null) !== t.project) setSessionProject(s.id, t.project)
        // Onto its own project's header: out of its topic group.
        else if (t.project && inGroup.has(s.id)) moveToGroup([s.id], t.project, null)
        return
      }
      // Onto a topic group's header: into that group (and its project, by hand, when it was in another one).
      if (t.kind === 'group') {
        const s = sessions[item.id]
        if (!s || (s.parent && sessions[s.parent]) || inGroup.get(s.id) === t.group) return
        moveToGroup([s.id], t.project, t.group)
        return
      }
      // Middle: a tab in that pane; a side: a new pane there; the tab bar: a tab at that spot.
      // Either way the session moves (a session lives in one pane).
      const cur = layoutRef.current
      const pane = L.findPane(cur, t.pane)
      if (!pane) return
      if (item.id === NEW) {
        const r = L.dropNew(cur, t)
        setLayout(r.root)
        setFocused(r.pane)
        return
      }
      let root = cur
      if (t.kind === 'tab') {
        const was = pane.tabs.indexOf(item.id)
        root = L.setSession(cur, t.pane, item.id)
        root = L.moveTab(root, t.pane, item.id, was >= 0 && was < t.index ? t.index - 1 : t.index)
      } else if (t.zone === 'center') root = L.setSession(cur, t.pane, item.id)
      else {
        // Its own only tab against its own side: nothing to split off.
        if (pane.tabs.length === 1 && pane.tabs[0] === item.id) return
        root = L.split(cur, t.pane, t.zone, item.id).root
      }
      setLayout(root)
      setFocused(L.paneOf(root, item.id)?.id ?? null)
    },
    activate: (paneId, session, draft) => {
      setLayout((l) => (draft ? L.fillDraft(l, paneId, draft, session) : L.setSession(l, paneId, session)))
      setFocused(paneId)
    },
    closeTab: (paneId, session) => setLayout((l) => L.removeTab(l, paneId, session, true)),
    close: (paneId) => {
      setLayout((l) => L.close(l, paneId))
      setMaximized((m) => (m === paneId ? null : m))
    },
    toggleMax: (paneId) => setMaximized((m) => (m === paneId ? null : paneId)),
    resize: (splitId, sizes) => setLayout((l) => L.resize(l, splitId, sizes)),
    setView: (paneId, view) => setLayout((l) => L.setView(l, paneId, view)),
    setStrip: (paneId, px) => setLayout((l) => L.setStrip(l, paneId, px)),
    popOut: (id) => {
      const cur = layoutRef.current
      const tab = L.sideTab(id)
      const there = L.paneOf(cur, tab)
      if (there) return setLayout(L.setSession(cur, there.id, tab))
      const home = L.paneOf(cur, id) ?? L.panes(cur)[0]
      setLayout(L.split(cur, home.id, SidePanel.sideDefaults().side, tab).root)
      setMaximized(null)
      SidePanel.setSide(id, () => ({ open: false }))
    },
    popIn: (id) => {
      const tab = L.sideTab(id)
      setLayout((l) => {
        const p = L.paneOf(l, tab)
        return p ? L.removeTab(l, p.id, tab, true) : l
      })
      SidePanel.setSide(id, () => ({ open: true }))
    },
    isPopped: (id) => !!L.paneOf(layout, L.sideTab(id)),
    stop: (id) => void act('Could not stop', () => window.larp.kill(id)),
    resume: (id) => void act('Could not resume', () => window.larp.resume(id, 120, 34)),
    show: (id, from) => show(id, from)
  }

  // The panes get one actions object that reads the latest, and a stamp that changes with the data in it, so a
  // tab switch renders the pane it happens in, not every pane and tab.
  const paneActions = useLatest(actions)
  // isPopped reads the whole layout: a side panel popped out or closed in one pane changes another's button.
  const popped = L.panes(layout)
    .flatMap((p) => p.tabs)
    .filter((t) => t.startsWith(L.SIDE))
    .sort()
    .join()
  const paneStamp = useMemo(
    () => ({}),
    [sessions, online, focused, actions.maximized, actions.only, tickets, popped]
  )

  // Every key here is listed in lib/shortcuts.ts (Settings → Keyboard shortcuts).
  useEffect(() => {
    /** The pane next to the focused one in a direction, by where the panes are on screen. */
    const neighbour = (key: string): string | null => {
      const cur = focusedRef.current && document.querySelector(`[data-pane="${focusedRef.current}"]`)
      if (!cur) return null
      const c = cur.getBoundingClientRect()
      const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key] ?? [0, 0]
      let best: { id: string; d: number } | null = null
      for (const el of document.querySelectorAll<HTMLElement>('[data-pane]:not([data-pane-hidden])')) {
        if (el === cur) continue
        const r = el.getBoundingClientRect()
        const vx = r.left + r.width / 2 - (c.left + c.width / 2)
        const vy = r.top + r.height / 2 - (c.top + c.height / 2)
        const along = vx * dx + vy * dy
        if (along <= 0) continue
        const d = along + Math.abs(vx * dy + vy * dx) * 2
        if (!best || d < best.d) best = { id: el.dataset.pane!, d }
      }
      return best?.id ?? null
    }
    const h = (e: KeyboardEvent): void => {
      const k = e.key.toLowerCase()
      // Tab keys. Like the side panel keys, they stop here, in the capture phase, so they work from the composer
      // and from a focused terminal, which never sees them.
      const page = e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'PageUp' || e.key === 'PageDown')
      const toPane = e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.key.startsWith('Arrow')
      if ((page || toPane) && focusedRef.current) {
        e.preventDefault()
        e.stopPropagation()
        const pane = focusedRef.current
        if (page) {
          const by = e.key === 'PageUp' ? -1 : 1
          setLayout((l) => (e.shiftKey ? L.shiftTab(l, pane, by) : L.stepTab(l, pane, by)))
          return
        }
        const to = neighbour(e.key)
        if (!to || !L.findPane(layoutRef.current, pane)?.session) return
        setLayout((l) => L.tabToPane(l, pane, to))
        setFocused(to)
        return
      }
      // Side panel views. Matched on e.code: Backquote is a dead key on German layouts, and Shift changes e.key.
      // This listener runs in the capture phase, so a focused terminal never sees these keys.
      const view = e.ctrlKey && !e.altKey && !e.metaKey
        ? e.shiftKey
          ? ({ KeyD: 'changes', KeyB: 'browser', KeyF: 'files' } as const)[e.code as 'KeyD' | 'KeyB' | 'KeyF']
          : e.code === 'Backquote'
            ? ('terminal' as const)
            : undefined
        : undefined
      if (view) {
        const p = focusedRef.current ? L.findPane(layoutRef.current, focusedRef.current) : null
        const owner = p?.session && (L.isSideTab(p.session) ? L.ownerOf(p.session) : p.session)
        if (!owner || L.isTool(owner)) return
        e.preventDefault()
        e.stopPropagation()
        SidePanel.toggleTab(owner, view)
        return
      }
      if (e.ctrlKey && !e.shiftKey && k === 'k') {
        e.preventDefault()
        setPalette((o) => !o)
      } else if (e.ctrlKey && !e.shiftKey && e.key === ',') {
        // Not over the loading screen, the intro or the setup.
        if (document.querySelector('[data-arrival]')) return
        e.preventDefault()
        openSettings()
      } else if (isZenKey(e)) {
        if (document.querySelector('[data-arrival]')) return
        e.preventDefault()
        e.stopPropagation()
        toggleZen()
      } else if (e.ctrlKey && !e.shiftKey && k === 'n') {
        e.preventDefault()
        setCreating(true)
      } else if (e.ctrlKey && !e.shiftKey && k === 'b') {
        e.preventDefault()
        setRail((r) => !r)
      } else if (e.ctrlKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
        const el = document.querySelectorAll<HTMLElement>('[data-pane]:not([data-pane-hidden])')[Number(e.key) - 1]
        if (el) {
          e.preventDefault()
          setFocused(el.dataset.pane!)
        }
      } else if (e.ctrlKey && e.key === 'Tab' && focusedRef.current) {
        const p = L.findPane(layoutRef.current, focusedRef.current)
        if (!p || p.tabs.length < 2) return
        // Stopped here too: a focused terminal would also send a tab to its session.
        e.preventDefault()
        e.stopPropagation()
        setLayout((l) => L.stepTab(l, p.id, e.shiftKey ? -1 : 1))
      } else if (e.ctrlKey && !e.shiftKey && k === 'w' && focusedRef.current) {
        const p = L.findPane(layoutRef.current, focusedRef.current)
        if (!p?.session) return
        // Stopped here too: a focused terminal would also send ^W (delete a word) to its session.
        e.preventDefault()
        e.stopPropagation()
        setLayout((l) => L.removeTab(l, p.id, p.session!, true))
      } else if (e.ctrlKey && (e.key === '\\' || e.code === 'Backslash') && focusedRef.current) {
        e.preventDefault()
        const r = L.split(layoutRef.current, focusedRef.current, e.shiftKey ? 'bottom' : 'right', null)
        noteSplit(r.pane.id, L.findPane(layoutRef.current, focusedRef.current)?.session)
        setLayout(r.root)
        setFocused(r.pane.id)
      } else if (e.ctrlKey && e.key === 'Enter' && focusedRef.current && !(getPref('composer.send') === 'ctrl-enter' && (e.target as HTMLElement | null)?.tagName === 'TEXTAREA')) {
        // With Ctrl+Enter as the send key, a composer keeps it; elsewhere it still maximizes.
        e.preventDefault()
        const id = focusedRef.current
        setMaximized((m) => (m === id ? null : id))
      } else if (e.ctrlKey && e.shiftKey && k === 'w' && focusedRef.current) {
        e.preventDefault()
        setLayout((l) => L.close(l, focusedRef.current!))
      } else if (e.altKey && !e.shiftKey && e.key.startsWith('Arrow')) {
        if (!focusedRef.current) return
        // Stopped here too: a focused terminal would also move its cursor a word.
        e.preventDefault()
        e.stopPropagation()
        const to = neighbour(e.key)
        if (to) setFocused(to)
      }
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [])

  // The manager is pinned apart (ManagerPin) and counted nowhere else: not in the list, projects, palette or title.
  const manager = useMemo(() => managerOf(sessions), [sessions])
  const sorted = useMemo(
    () => Object.values(sessions).filter((s) => !s.manager).sort(compareSessions(sortBy, (s) => RANK[groupOf(s)])),
    [sessions, sortBy]
  )
  const inbox = useMemo(() => inboxOf(Object.values(sessions)), [sessions])
  // The order holds while the pointer is over the list, so a session finishing a turn does not move a row under it.
  const sortedIds = useRef<string[]>([])
  sortedIds.current = sorted.map((s) => s.id)
  const [held, setHeld] = useState<string[] | null>(null)
  const list = useMemo(() => holdOrder(sorted, held), [sorted, held])
  const projects = useProjects()
  noteSessions(list)
  const projectOf = useMemo(() => membership(list, projects), [list, projects])
  // Topic groups inside the projects: each session's group, and the archived ones still shown there as done.
  const inGroup = useMemo(() => groupMembership(list, projects, projectOf), [list, projects, projectOf])
  const doneKeep = usePref('groups.doneKeep')
  const [doneTick, setDoneTick] = useState(0)
  const lingering = useMemo(() => {
    const now = Date.now()
    const byId = new Map(list.map((x) => [x.id, x]))
    // A lead archived in a group stays with its archived helpers; a helper archived alone goes to Archived.
    return new Set(list.filter((x) => x.archived && inGroup.has(x.id) && lingers(rootOf(x, byId) as Session, doneKeep, now) && (rootOf(x, byId) as Session).archived).map((x) => x.id))
    // doneTick: a done session's time ran out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, inGroup, doneKeep, doneTick])
  useEffect(() => {
    const next = nextExpiry(
      list.filter((x) => lingering.has(x.id)),
      doneKeep,
      Date.now()
    )
    if (next === null) return
    const t = setTimeout(() => setDoneTick((n) => n + 1), Math.min(next - Date.now() + 250, 2 ** 31 - 1))
    return () => clearTimeout(t)
  }, [list, lingering, doneKeep])
  const focusPref = usePref('projects.focus')
  const focus = projects.some((p) => p.id === focusPref) ? focusPref : ''
  const shown = new Set(L.panes(layout).flatMap((p) => p.tabs))
  const needs = list.filter((s) => s.running && s.status === 'attention').length
  useEffect(() => {
    document.title = needs ? `(${needs}) ${APP_NAME}` : APP_NAME
  }, [needs])

  // Drops from the pointer drag (lib/drag) land here; the handler reads the layout through refs.
  setDropHandler(actions.drop)
  // The list: helpers right under their lead (a lead's group folds), archived ones apart.
  // Archived sessions keep their block at the bottom; with one project shown alone, only that project's.
  const archived = list.filter((x) => x.archived && !lingering.has(x.id) && (!focus || projectOf.get(x.id) === focus))
  // The narrow rail has no fold toggles: every helper shows, so one that needs me cannot hide in a folded group.
  const folded = rail ? new Set<string>() : collapsed
  const ordered = sessionTree(
    list.filter((x) => !x.archived),
    folded
  )
  const archivedTree = sessionTree(archived, folded)
  const doneTree = lingering.size
    ? sessionTree(
        list.filter((x) => lingering.has(x.id)),
        folded
      )
    : []
  const helpersOf = (id: string): Session[] => list.filter((x) => x.parent === id)
  const focusedNow = focused ? (L.findPane(layout, focused)?.session ?? null) : null
  const activeSession = focusedNow && !L.isTool(focusedNow) ? focusedNow : null
  const isTicket = (k: string | null): k is string => isTicketKey(k)

  /** The menu of a session, in the list and on its tab. */
  // Ending a session stops its process. Mid-turn that loses the turn, so it asks first; the chat box's stop
  // button is the one for a turn.
  const [ending, setEnding] = useState<Session | null>(null)
  const endSession = (s: Session): void => (s.status === 'working' ? setEnding(s) : actions.stop(s.id))
  // Archiving a session whose review still has open comments asks once first.
  const [archiveAsk, setArchiveAsk] = useState<ArchiveAsk | null>(null)
  const archiveChecked = (s: Session, ids: string[], go: () => void): void => {
    if (s.archived) return go()
    void Promise.all(ids.map((id) => window.reviews.list(id).catch(() => []))).then((lists) => {
      const open = openCount(lists.flat())
      if (open) setArchiveAsk({ session: s, open, archive: go })
      else go()
    })
  }
  const sessionMenu = (s: Session): React.ReactNode => (
    <>
          <ContextMenuItem onSelect={() => show(s.id)}>
            <Eye /> Open
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => showBeside(s.id, 'right')}>
            <Columns2 /> Open on the right
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => showBeside(s.id, 'bottom')}>
            <Rows2 /> Open below
          </ContextMenuItem>
          <ContextMenuSeparator />
          {s.running ? (
            <ContextMenuItem onSelect={() => endSession(s)}>
              <Power /> End session
            </ContextMenuItem>
          ) : (
            <ContextMenuItem onSelect={() => actions.resume(s.id)}>
              <Play /> Resume
            </ContextMenuItem>
          )}
          {codexDesktopLink(s) && (
            <ContextMenuItem onSelect={() => void act('Could not open in Codex', () => window.larp.openCodexSession(s.id))}>
              <ArrowUpRight /> Open in Codex
            </ContextMenuItem>
          )}
          {s.agent === 'codex' && !s.running && !s.parent && s.kind !== 'helper' && s.agentId && (
            <ContextMenuItem onSelect={() => window.larp.copy(codexShellCommand(s.codexProfile, codexShellPlatform(navigator.platform), {
              thread: s.agentId!, dir: s.dir
            }))}>
              <Copy /> Copy Codex resume command
            </ContextMenuItem>
          )}
          <ContextMenuItem onSelect={() => setTimeout(() => setRenaming(s), 0)}>
            <Pencil /> Rename …
          </ContextMenuItem>
          {projects.length > 0 && !(s.parent && sessions[s.parent]) && projectMenu(s)}
          {!(s.parent && sessions[s.parent]) && groupMenu(s)}
          {s.running && isTicket(s.key) && (
            <ContextMenuItem
              onSelect={() =>
                void act('Could not send', async () => {
                  // Open review comments come first: the wrap-up asks the session to answer them.
                  const open = openCount(await window.reviews.list(s.id).catch(() => []))
                  const first = open
                    ? `. First check the code review: ${open === 1 ? '1 open comment' : `${open} open comments`} (review_get); answer the ones for you with review_reply`
                    : ''
                  await window.larp.say(s.id, wrapUp(s.key!) + first)
                  toast('Wrap-up sent', { description: `${s.key}: ${open ? `${open} open review ${open === 1 ? 'comment' : 'comments'}, ` : ''}commit, push, merge request, In Review` })
                })
              }
            >
              <GitPullRequestArrow /> Wrap up ticket
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
          {isTicket(s.key) && <OpenInTracker ticket={s.key} />}
          <ContextMenuItem onSelect={() => window.larp.copy(s.key ?? s.id)}>
            <Copy /> Copy {s.key ? 'key' : 'id'}
          </ContextMenuItem>
          {(s.branch ?? s.worktree?.branch) && (
            <ContextMenuItem onSelect={() => window.larp.copy((s.branch ?? s.worktree?.branch)!)}>
              <GitBranch /> Copy branch
            </ContextMenuItem>
          )}
          {s.pr && (
            <ContextMenuItem onSelect={() => window.larp.openExternal(s.pr!.url)}>
              <ArrowUpRight /> Open pull request #{s.pr.number}
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() =>
              archiveChecked(s, [s.id], () =>
                void act(s.archived ? 'Could not unarchive' : 'Could not archive', async () => {
                  await window.larp.archive(s.id, !s.archived)
                  if (!s.archived) setLayout((l) => L.prune(l, (x) => L.ownerOf(x) !== s.id))
                })
              )
            }
          >
            {s.archived ? <ArchiveRestore /> : <Archive />} {s.archived ? 'Unarchive' : 'Archive'}
          </ContextMenuItem>
          {helpersMenu(s)}
          <ContextMenuItem variant="destructive" onSelect={() => void act('Could not remove', () => window.larp.remove(s.id))}>
            <Trash2 /> Remove session
          </ContextMenuItem>
          {s.worktree?.created && (
            <ContextMenuItem
              variant="destructive"
              onSelect={() =>
                void act('Worktree kept', async () => {
                  if (!(await window.larp.remove(s.id, true))) return
                  toast('Session and worktree removed', { description: `${base(s.worktree!.path)} · branch ${s.worktree!.branch} stays` })
                })
              }
            >
              <FolderX /> Remove with worktree
            </ContextMenuItem>
          )}
    </>
  )

  /** "Move to project": a project by hand, Other (none), or back to the one its folders give it. Helpers go with their lead. */
  const projectMenu = (s: Session): React.ReactNode => {
    const now = projectOf.get(s.id) ?? null
    const byHand = s.project !== undefined
    return (
      <ContextMenuSub>
        <ContextMenuSubTrigger>
          <FolderTree /> Move to project
        </ContextMenuSubTrigger>
        <ContextMenuSubContent>
          {projects.map((p) => (
            <ContextMenuItem key={p.id} disabled={now === p.id} onSelect={() => setSessionProject(s.id, p.id)}>
              <span className="grid size-4 place-items-center">
                <ProjectMark color={p.color} />
              </span>
              {p.name}
            </ContextMenuItem>
          ))}
          <ContextMenuItem disabled={now === null} onSelect={() => setSessionProject(s.id, null)}>
            <span className="size-4" />
            Other
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={!byHand} onSelect={() => setSessionProject(s.id, AUTO)}>
            <span className="size-4" />
            Automatic (by folder)
          </ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>
    )
  }

  /** "Move to group": the topic groups of the session's project, or none of them. Only once its project has groups. */
  const groupMenu = (s: Session): React.ReactNode => {
    const pid = projectOf.get(s.id) ?? null
    const p = pid ? projects.find((x) => x.id === pid) : undefined
    if (!p?.groups?.length) return null
    const now = inGroup.get(s.id) ?? null
    return (
      <ContextMenuSub>
        <ContextMenuSubTrigger>
          <Layers /> Move to group
        </ContextMenuSubTrigger>
        <ContextMenuSubContent>
          {p.groups.map((g) => (
            <ContextMenuItem key={g.id} disabled={now === g.id} onSelect={() => moveToGroup([s.id], p.id, g.id)}>
              <span className="size-4" />
              {g.name}
            </ContextMenuItem>
          ))}
          <ContextMenuSeparator />
          <ContextMenuItem disabled={now === null} onSelect={() => moveToGroup([s.id], p.id, null)}>
            <span className="size-4" />
            No group
          </ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>
    )
  }

  /** A lead's menu: put its finished helpers away, or the whole group (back). */
  const helpersMenu = (s: Session): React.ReactNode => {
    const hs = helpersOf(s.id)
    if (!hs.length) return null
    const done = hs.filter((x) => !x.archived && finished(x))
    return (
      <>
        {!s.archived && done.length > 0 && (
          <ContextMenuItem
            onSelect={() =>
              void act('Could not archive', async () => {
                const gone = await window.larp.archiveHelpers(s.id)
                const ids = new Set(gone.map((x) => x.id))
                setLayout((l) => L.prune(l, (x) => !ids.has(L.ownerOf(x))))
              })
            }
          >
            <Archive /> Archive finished helpers
            <span className="ml-auto pl-3 text-[11px] text-fg-3 tabular-nums">{done.length}</span>
          </ContextMenuItem>
        )}
        <ContextMenuItem
          onSelect={() =>
            archiveChecked(s, [s.id, ...hs.filter((x) => !x.archived).map((x) => x.id)], () =>
              void act(s.archived ? 'Could not unarchive' : 'Could not archive', async () => {
                await window.larp.archive(s.id, !s.archived, true)
                const ids = new Set([s.id, ...hs.map((x) => x.id)])
                if (!s.archived) setLayout((l) => L.prune(l, (x) => !ids.has(L.ownerOf(x))))
              })
            )
          }
        >
          {s.archived ? <ArchiveRestore /> : <Archive />} {s.archived ? 'Unarchive with helpers' : 'Archive with helpers'}
          <span className="ml-auto pl-3 text-[11px] text-fg-3 tabular-nums">{hs.length + 1}</span>
        </ContextMenuItem>
      </>
    )
  }

  const order = [...ordered, ...(showArchived ? archivedTree : [])].map((r) => r.s.id).join()
  const rowFns = useLatest<RowFns>({
    show,
    toggleGroup,
    sessionMenu,
    paneOf: (id) => L.paneOf(layoutRef.current, id)?.id ?? null
  })
  const row = (s: Session, depth: number, helpers: Session[] = [], open = true): React.ReactNode => [
    <SessionRow
      key={s.id}
      s={s}
      depth={depth}
      helpers={helpers}
      open={open}
      name={title(s)}
      active={activeSession === s.id}
      inPane={shown.has(s.id)}
      rail={rail}
      showPr={!!showPr}
      agentMarks={!!agentMarks}
      dimStopped={!!dimStopped}
      fns={rowFns}
      order={order}
    />,
    // A session's proposed sessions (propose_session), under its row.
    !rail && !!s.proposals?.length && <ProposalCards key={`proposals:${s.id}`} s={s} />
  ]

  const rowOf = ({ s, depth, helpers, open }: { s: Session; depth: number; helpers: Session[]; open: boolean }): Row => ({
    s,
    depth,
    helpers,
    open,
    name: title(s),
    active: activeSession === s.id,
    inPane: shown.has(s.id),
    group: inGroup.get(s.id) ?? null,
    done: lingering.has(s.id)
  })
  const sectionFns = useLatest<SectionFns>({
    render: (r, sectionOrder) => [
      <SessionRow
        key={r.s.id}
        s={r.s}
        depth={r.depth}
        helpers={r.helpers}
        open={r.open}
        name={r.name}
        active={r.active}
        inPane={r.inPane}
        rail={rail}
        showPr={!!showPr}
        agentMarks={!!agentMarks}
        dimStopped={!!dimStopped}
        done={r.done}
        fns={rowFns}
        order={sectionOrder}
      />,
      !rail && !!r.s.proposals?.length && <ProposalCards key={`proposals:${r.s.id}`} s={r.s} />
    ],
    newIn: (pid, group) => {
      setStartIn({ project: pid, group: group ?? null })
      setCreating(true)
    },
    editFolders: () => openSettings('projects')
  })
  // Projects with a session that asks me something (a question, a permission), for the focus chips' dots. Not
  // "your turn": nearly every project has one of those, and a dot on every chip says nothing.
  const waitingIn = new Map<string, Group>()
  if (projects.length)
    for (const x of list) {
      const p = projectOf.get(x.id)
      if (p && !x.archived && groupOf(x) === 'attention') waitingIn.set(p, 'attention')
    }

  const focusedTab = focused ? (L.findPane(layout, focused)?.session ?? null) : null
  const shownTabs = new Set(L.panes(layout).flatMap((p) => (p.session ? [p.session] : [])))
  // Remote Control for the focused session: the palette is the one place that opens it.
  const focusedSession = list.find((x) => x.id === focusedTab) ?? null
  const remote = focusedSession && FEATURES[agentOf(focusedSession)].remoteControl ? remoteOf(focusedSession.id) : null
  // The session whose side panel the palette opens, closes or pops out: the focused one, or the owner of a
  // popped-out panel in the focused pane (as for the side panel keys).
  const sideOwner = focusedTab && L.isSideTab(focusedTab) ? L.ownerOf(focusedTab) : (focusedSession?.id ?? null)
  const sidePanel =
    sideOwner && sessions[sideOwner]
      ? {
          popped: !!L.paneOf(layout, L.sideTab(sideOwner)),
          open: SidePanel.getSide(sideOwner).open,
          toggle: () => SidePanel.togglePanel(sideOwner),
          popOut: () => actions.popOut(sideOwner),
          popIn: () => actions.popIn(sideOwner)
        }
      : null

  return (
    <TicketContext.Provider value={tickets}>
    <ExtensionsProvider ids={extIds}>
    <BoardsProvider
      sessions={sessions}
      focusedTab={focusedTab}
      onShowTicket={(origin) => {
        // The ticket tab comes forward where it is; without one it opens as a tab where the click came from.
        const cur = layoutRef.current
        // A new tab where the click came from goes right after the tab it came from.
        const where = L.paneOf(cur, L.TICKET)
        const target = where ?? (origin ? L.findPane(cur, origin) : undefined) ?? L.paneOf(cur, L.BOARD) ?? L.panes(cur)[0]
        setLayout((l) => (target.id === origin ? L.openNext(l, target.id, L.TICKET) : L.setSession(l, target.id, L.TICKET)))
      }}
      onOpenTicketTab={(key, origin) => {
        const id = `${L.TICKET_TAB}${key}`
        const cur = layoutRef.current
        const target =
          L.paneOf(cur, id) ??
          (origin ? L.findPane(cur, origin) : undefined) ??
          L.paneOf(cur, L.TICKET) ??
          (focusedRef.current ? L.findPane(cur, focusedRef.current) : undefined) ??
          L.panes(cur)[0]
        setLayout((l) => (target.id === origin ? L.openNext(l, target.id, id) : L.setSession(l, target.id, id)))
      }}
      onNewSession={(key, epic) => {
        setStartFor({ key, epic })
        setCreating(true)
      }}
      onDropTicket={(key, paneId, tracker) => {
        const pane = L.findPane(layoutRef.current, paneId)
        if (!pane) return
        const sid = pane.session && !L.isTool(pane.session) ? pane.session : null
        if (sid) {
          addTicketContext(sid, key)
          return
        }
        const draft = L.isDraftTab(pane.session) ? pane.session : null
        if (pane.session && !draft) return
        // An empty pane or a new-session tab: a session for the ticket, in its worktree, right there.
        void window.board
          .claudeDirs(tracker, key, null)
          .then((d) => {
            const dir = d.suggested ?? d.recent[0]
            if (!dir) throw new Error('No repo for this ticket yet; start it from the dialog')
            return actions
              .startIn(paneId, { dir, key, prompt: `/ticket ${key}`, worktree: true, title: tickets.tickets[key]?.summary }, draft)
              .then((s) => {
                // Into the ticket's project and group (lib/place.mts) when its folder alone does not put it there.
                const want = placeOfTicket(key, { sessions: list, of: projectOf, groups: inGroup, projects, suggested: dir })
                const p = s && want?.project ? settle({ ...want, dir }, projects) : null
                if (s && p) landIn(s, p)
                return s
              })
          })
          .catch((e: Error) => toast.error(`${key}: no session started`, { description: clean(e) }))
      }}
      onOpenPage={(url, origin) => {
        // A Confluence page is a tab next to where its link was (or in the focused pane).
        const id = `${L.PAGE}${url}`
        const cur = layoutRef.current
        const target =
          L.paneOf(cur, id) ??
          (origin ? L.findPane(cur, origin) : undefined) ??
          (focusedRef.current ? L.findPane(cur, focusedRef.current) : undefined) ??
          L.panes(cur)[0]
        setLayout((l) => (target.id === origin ? L.openNext(l, target.id, id) : L.setSession(l, target.id, id)))
        setFocused(target.id)
      }}
    >
    <div className="flex h-full flex-col">
      <header className="drag-region flex h-9 shrink-0 items-center gap-2 pr-2.5 pl-3">
          <button
            onClick={() => setRail((r) => !r)}
            aria-label="Sidebar"
            className="no-drag grid size-6 place-items-center rounded-md text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <PanelLeft size={14} />
          </button>
        <ZenToggle />
        <Fade inline show={online === false} className="text-[11.5px] font-medium text-[var(--bad-text)]">
          · daemon offline
        </Fade>
        <div className="no-drag ml-auto flex items-center gap-1.5">
            <button
              onClick={() => openSettings()}
              aria-label="Settings"
              className="grid size-6 place-items-center rounded-md text-fg-2 transition-colors hover:bg-surface-2 hover:text-fg"
            >
              <Settings size={14} />
            </button>
          <div className="mx-1 h-4 w-px bg-line" />
          <WindowControls />
        </div>
      </header>

      <div className="flex min-h-0 flex-1 gap-1.5 px-1.5 pb-1.5">
        <div data-sidebar="" data-rail={rail ? '' : undefined} className="relative flex shrink-0">
        <motion.aside style={{ width: sideWidth }} className="flex shrink-0 flex-col overflow-hidden">
          {projects.length > 0 && !rail && <FocusChips projects={projects} focus={focus} needs={waitingIn} />}
          <div
            className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-1"
            onPointerEnter={() => setHeld(sortedIds.current)}
            onPointerLeave={() => setHeld(null)}
          >
            <BoardNav rail={rail} shown={shown} onShow={show} onNew={() => setCreating(true)} />
            <ManagerPin
              manager={manager}
              sessions={Object.values(sessions)}
              rail={rail}
              active={!!manager && activeSession === manager.id}
              onShow={show}
              onResume={(id) => actions.resume(id)}
              onStop={endSession}
              onRename={setRenaming}
            />
            {projects.length ? (
              <ProjectSidebar
                projects={projects}
                rows={ordered.map(rowOf)}
                done={doneTree.map(rowOf)}
                live={list.filter((x) => !x.archived)}
                of={projectOf}
                focus={focus}
                rail={rail}
                flags={`${rail}${showPr}${agentMarks}${dimStopped}`}
                fns={sectionFns}
              />
            ) : (
              <>
                {!rail && <SuggestProjects sessions={list} />}
                <AnimatePresence initial={false}>{ordered.map(({ s, depth, helpers, open }) => row(s, depth, helpers, open))}</AnimatePresence>
              </>
            )}
            <Fade show={archived.length > 0 && !rail}>
              <div className="mt-3">
                <button
                  onClick={() => setShowArchived((o) => !o)}
                  className="flex h-7 w-full items-center gap-1.5 rounded-lg px-[13px] text-[11.5px] font-medium text-fg-3 transition-colors hover:text-fg-2"
                >
                  <ChevronRight size={12} className={['transition-transform', showArchived ? 'rotate-90' : ''].join(' ')} />
                  Archived
                  <span className="text-fg-3/70 tabular-nums">{archived.length}</span>
                </button>
                <AnimatePresence initial={false}>
                  {showArchived && archivedTree.map(({ s, depth, helpers, open }) => row(s, depth, helpers, open))}
                </AnimatePresence>
              </div>
            </Fade>
            {/* The daemon going away swaps one for the other in the same place. */}
            <Swap k={list.length || rail || online === null ? null : online ? 'start' : 'down'}>
              {online === false ? (
                <p className="mx-[13px] mt-2 text-[12px] leading-[1.45] text-fg-3">The daemon is not running. Your sessions show here again once it is.</p>
              ) : (
                <button
                  onClick={() => setCreating(true)}
                  className="mx-3 mt-2 flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg"
                >
                  <Plus size={12} />
                  Start a session
                </button>
              )}
            </Swap>
          </div>
          {showUsage && <UsageMeter rail={rail} />}
        </motion.aside>
        {/* The edge sits in the gap to the panes, outside the aside, whose overflow would clip it. */}
        <Hint label="Drag to resize · double-click to reset" side="right">
          <div
            data-rail-part="wide"
            aria-hidden={rail || undefined}
            role="separator"
            aria-orientation="vertical"
            aria-label="Sidebar width"
            aria-valuemin={SIDE.min}
            aria-valuemax={SIDE.max}
            onPointerDown={dragSide}
            onDoubleClick={() => setSide(SIDE.default)}
            className="group absolute inset-y-0 -right-[6.5px] z-10 w-[7px] cursor-col-resize"
          >
            <span className="absolute inset-y-2 left-[3px] w-px rounded-full bg-transparent transition-colors group-hover:bg-brand/50 group-active:bg-brand" />
          </div>
        </Hint>
        </div>

        <div ref={area} className="relative min-h-0 min-w-0 flex-1">
          {/* Maximized, the pane covers the others, which stay mounted and hidden, so no view in any pane starts over. */}
          <NodeView node={layout} a={paneActions} stamp={paneStamp} />
        </div>
      </div>

      <Palette
        open={palette}
        onOpenChange={setPalette}
        sessions={list}
        title={title}
        hasPane={!!focused}
        onShow={show}
        onShowBeside={showBeside}
        onNew={() => setCreating(true)}
        onSidebar={() => setRail((r) => !r)}
        onMaximize={() => focused && setMaximized((m) => (m === focused ? null : focused))}
        onClosePane={() => focused && setLayout((l) => L.close(l, focused))}
        onSplit={(side) => {
          if (!focused) return
          const r = L.split(layoutRef.current, focused, side, null)
          noteSplit(r.pane.id, L.findPane(layoutRef.current, focused)?.session)
          setLayout(r.root)
          setFocused(r.pane.id)
        }}
        onCloseTab={focused && focusedTab ? () => setLayout((l) => L.removeTab(l, focused, focusedTab, true)) : null}
        session={focusedSession}
        onEndSession={(s) => endSession(s)}
        onResume={(id) => actions.resume(id)}
        onSideView={(v) => focusedSession && SidePanel.showTab(focusedSession.id, v)}
        sidePanel={sidePanel}
        onToggleView={() => {
          const p = focused && L.findPane(layoutRef.current, focused)
          if (p) setLayout((l) => L.setView(l, p.id, (p.view ?? getPref('pane.view')) === 'chat' ? 'terminal' : 'chat'))
        }}
        onTheme={(m) => changeTheme(m)}
        onRemote={remote ? () => window.larp.openUrl(remote) : null}
        onReveal={(session, item) => {
          show(session)
          reveal(session, item)
        }}
        inbox={inbox}
        onBrief={manager?.running ? askBrief : null}
        managerName={manager?.name ?? null}
        stopped={list.filter((s) => !s.running).length}
        onRemoveStopped={() =>
          void act('Could not remove', async () => {
            for (const s of list.filter((x) => !x.running)) await window.larp.remove(s.id)
          })
        }
      />

      <EndSessionDialog session={ending} onClose={() => setEnding(null)} onEnd={(id) => actions.stop(id)} />
      <ArchiveReviewDialog ask={archiveAsk} onClose={() => setArchiveAsk(null)} />

      <RenameDialog
        session={renaming}
        onClose={() => setRenaming(null)}
        onSave={(name, key) =>
          renaming &&
          void act('Could not rename', async () => {
            const s = await window.larp.rename(renaming.id, name, key)
            setSessions((m) => ({ ...m, [s.id]: s }))
            setRenaming(null)
          })
        }
      />

      <NewSession
        open={creating}
        onOpenChange={(o) => {
          setCreating(o)
          if (!o) {
            setStartFor(null)
            setStartIn(null)
            proposal.clear()
          }
        }}
        ticket={startFor ?? (proposal.draft?.key ? { key: proposal.draft.key, epic: null } : null)}
        place={proposal.draft ? { dir: proposal.draft.dir, project: proposal.draft.project } : startIn}
        draft={proposal.draft}
        ticketTitle={(k) => tickets.tickets[k]?.summary ?? null}
        prefix={projectPrefix(tickets.tickets)}
        onStart={async (req, place) => {
          try {
            const s = await window.larp.start(req)
            if (s.noWorktree) toast(noWorktreeLine(s.noWorktree))
            setSessions((m) => ({ ...m, [s.id]: s }))
            setCreating(false)
            setStartFor(null)
            setStartIn(null)
            // The project and group picked: the session stays there, also when its folder puts it in another.
            // A session's proposal goes once started (its project came in as the place).
            proposal.started()
            landIn(s, place)
            // From a ticket's button the session starts in the background: it shows in the sidebar and on the
            // ticket, and the board or ticket stays in front.
            if (!startFor) show(s.id)
            return s
          } catch (e) {
            toast.error('Session not started', { description: clean(e as Error) })
            return null
          }
        }}
      />

      <ImageViewer />
      <SessionToolEffects sessions={sessions} />
      <EveningTimer onShow={show} />
      <ManagerActionToasts />
      <TicketChangeToasts />
      <DragLayer />
      <TicketGhost />
      <BoardOverlays />
      <ExtensionOverlays shown={shownTabs} />
      <Toaster
        theme={document.documentElement.classList.contains('dark') ? 'dark' : 'light'}
        // Top right, under the title bar and the pane tabs: at the bottom the toast lay over the chat box and hid what was typed.
        position="top-right"
        offset={{ top: 80, right: 16 }}
        style={
          {
            '--normal-bg': 'var(--surface)',
            '--normal-border': 'var(--border-strong)',
            '--normal-text': 'var(--text)',
            fontFamily: 'var(--font-sans)'
          } as React.CSSProperties
        }
        toastOptions={{ classNames: { toast: 'rounded-xl! shadow-[var(--shadow-lift)]! text-[12.5px]!' } }}
      />
    </div>
    </BoardsProvider>
    {/* Outside the boards: adding or removing a board rebuilds everything under BoardsProvider. */}
    <SettingsDialog
      theme={theme}
      onTheme={(m) => changeTheme(m)}
      sidebar={{ width: sideW.current, standard: SIDE.default, rail }}
      onSidebarReset={() => setSide(SIDE.default)}
      onRail={setRail}
    />
    </ExtensionsProvider>
    </TicketContext.Provider>
  )
}

/** "Open in Jira" (or whichever tracker the key belongs to) in a session's menu. */
function OpenInTracker({ ticket }: { ticket: string }) {
  const b = useBoards().boardFor(ticket)
  if (!b?.tracker.issueUrl) return null
  return (
    <ContextMenuItem onSelect={() => void window.board.browser(b.tracker.id, ticket)}>
      <ArrowUpRight /> Open in {toolName(b.tracker)}
    </ContextMenuItem>
  )
}

/** New session, then the boards, ticket, office, Forge and extension panels that are switched on (lib/nav.mts), at the top
 * of the list: a click brings them into view. */
/**
 * A count or dot on a sidebar entry. It scales in when news arrives and out when it is read; in zen it is just
 * there or gone, since the news is someone else's doing (as board/Card.tsx). `rail`: the dot that shows only in the
 * rail (styles.css, [data-rail-part]).
 */
function Badge({ show, zen, rail, className, children }: { show: boolean; zen: boolean; rail?: 'rail'; className: string; children?: React.ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.span
          initial={zen ? false : { scale: 0 }}
          animate={{ scale: 1 }}
          exit={zen ? undefined : { scale: 0 }}
          transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
          data-zen-hide
          data-rail-part={rail}
          className={className}
        >
          {children}
        </motion.span>
      )}
    </AnimatePresence>
  )
}

function BoardNav({ rail, shown, onShow, onNew }: { rail: boolean; shown: Set<string>; onShow: (id: string) => void; onNew: () => void }) {
  const all = useBoards()
  const x = useExtensions()
  const isOn = useNavOn()
  const boardBadges = usePref('sidebar.boardBadges')
  const zen = usePref('zen')
  const apps = useWebApps()
  const appBadge = useAppBadges()
  const facts = { boards: all.trackers.length }
  // A board's entry counts its own unread tickets; an extension's, what its panel reports; a web app's, the
  // count in its page's title.
  const badgeOf = (id: string, tab: string): number => {
    if (isAppNav(id)) return appBadge(id.slice('app:'.length))
    if (id !== 'board') return x.unread[id] ?? 0
    const t = L.trackerOfBoardTab(tab)
    return boardBadge((t ? all.boards[t] : all.primary)?.unreadCount ?? 0, boardBadges)
  }
  const items = [
    { id: NEW, label: 'New session', icon: <Plus size={14} />, badge: 0 },
    ...navItems(x.panels, appNav(apps ?? []))
      .filter((n) => isOn(n, facts))
      // One board: "Board", as always. Several: each by its tracker's name.
      .flatMap((n) => navTabs(n, all.trackers).map(({ tab, label }) => ({ id: tab, label, icon: <n.Icon size={14} />, badge: badgeOf(n.id, tab) })))
  ]
  return (
    <div className="mb-2 border-b border-line/70 pb-2">
      {items.map((it) => (
        // In the rail only the icons show, and several boards or web apps can share one: the name on hover. Not for +.
        // The label stays set and `cut` keeps it shut in the full sidebar: a label that came and went would swap the
        // tree under the button, and the button would show its new state without the fade.
        <Hint key={it.id} label={it.id !== NEW ? it.label : null} cut={!rail} side="right">
        <button
          aria-label={rail ? it.label : undefined}
          onClick={() => !justDragged() && (it.id === NEW ? onNew() : onShow(it.id))}
          onPointerDown={(e) => pressToDrag(e, { id: it.id, from: null, label: it.label, color: null })}
          className={[
            'flex h-8 w-full items-center gap-2.5 rounded-lg px-[13px] text-left transition-colors hover:bg-surface-2',
            shown.has(it.id) ? 'text-fg' : 'text-fg-2'
          ].join(' ')}
        >
          <span className="relative shrink-0 text-fg-3">
            {it.icon}
            <Badge show={it.badge > 0} zen={zen} rail="rail" className="absolute -top-1 -right-1 size-2 rounded-full bg-brand" />
          </span>
          <span data-rail-part="wide" aria-hidden={rail || undefined} inert={rail} className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="text-[12.5px] font-medium">{it.label}</span>
            <Badge show={it.badge > 0} zen={zen} className="ml-auto grid h-4 min-w-4 place-items-center rounded-full bg-brand px-1 text-[10px] font-semibold text-on-brand">
              {it.badge}
            </Badge>
          </span>
        </button>
        </Hint>
      ))}
    </div>
  )
}
