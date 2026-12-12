// What a session has going on besides its own turn: commands left running in the background, subagents, and the
// helper sessions it started through the LARP MCP server. Running ones as cards with a live clock, finished ones
// folded away below.
import { type ShownStore, useShownStore } from '@/lib/shown'
import {
  Ban,
  Bot,
  Check,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Plus,
  SquareTerminal,
  Trash2,
  Users,
  X
} from 'lucide-react'
import { motion, useReducedMotionConfig } from 'motion/react'
import { toast } from 'sonner'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Session } from '../../../../../shared/protocol'
import { type BgItem, bgItems, clock, codexBgItems, elapsed, groupBg } from '../../../../../shared/bg-panel.mts'
import { agentLine, descendants, isIdle, type AgentInfo, type AgentStatus } from '../../../../../shared/agent-view.mts'
import { openAgent, useAgentChildren, useAgents, useZen } from '@/lib/agents'
import { AgentClock, AgentMark, AgentRow, SwapLine } from '../AgentCard'
import { backgroundOf, groupOf, labelOf } from '@/lib/session'
import { useTranscript } from '@/lib/transcripts'
import { usePref } from '@/lib/prefs'
import { layoutTransition } from '@/lib/zen.mts'
import { Hint } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { canStartCodexCommand } from '../../../../../shared/codex-commands.mts'
import { Reveal } from '../Reveal'
import { StatusIcon } from '../StatusIcon'
import { ReaderButton } from './Reader'
import type { SideState } from '@/lib/sidepanel'
import type { SideCtx } from './SidePanel'

// Finished items cleared from view, per session. Only this view forgets them; the transcript keeps them.
const CLEARED = (sid: string): string => `bg-cleared:${sid}`
const clearSubs = new Set<() => void>()
const clearedCache = new Map<string, Set<string>>()
function cleared(sid: string): Set<string> {
  let c = clearedCache.get(sid)
  if (!c) {
    try {
      c = new Set(JSON.parse(localStorage.getItem(CLEARED(sid)) ?? '[]') as string[])
    } catch {
      c = new Set()
    }
    clearedCache.set(sid, c)
  }
  return c
}
function clearFinished(sid: string, ids: string[]): void {
  const next = new Set([...cleared(sid), ...ids])
  clearedCache.set(sid, next)
  localStorage.setItem(CLEARED(sid), JSON.stringify([...next]))
  for (const f of clearSubs) f()
}
function useCleared(sid: string): Set<string> {
  return useSyncExternalStore(
    (f) => {
      clearSubs.add(f)
      return () => clearSubs.delete(f)
    },
    () => cleared(sid)
  )
}

/** The session's background items, recomputed when its transcript changes. */
function useBg(s: Session): BgItem[] {
  const items = useTranscript(s.id)
  return useMemo(() => [...bgItems(items), ...codexBgItems(s.codexBackground ?? [])], [items, s.codexBackground])
}

/** A clock that ticks while `on` and the view shows. */
function useNow(on: boolean, shown: ShownStore): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!on) return
    let t: ReturnType<typeof setInterval> | undefined
    const run = (): void => {
      clearInterval(t)
      t = undefined
      if (!shown.now) return
      setNow(Date.now())
      t = setInterval(() => setNow(Date.now()), 1000)
    }
    run()
    const off = shown.on(run)
    return () => {
      off()
      clearInterval(t)
    }
  }, [on, shown])
  return now
}

/** The tab's count: what runs right now. */
export function TasksBadge({ s }: { s: Session }) {
  const n = useBg(s).filter((b) => b.status === 'running').length
  if (!n) return null
  return (
    <span data-tasks-badge data-zen-hide className="ml-auto shrink-0 rounded-full bg-[var(--warn)]/15 px-1.5 text-[10.5px] leading-[16px] font-semibold text-[var(--warn-text)] tabular-nums">
      {n}
    </span>
  )
}

function Mark({ b }: { b: BgItem }) {
  if (b.status === 'ok') return <Check size={12} className="text-[var(--ok)]" aria-label="Done" />
  if (b.status === 'failed')
    return (
      <Hint label={b.exit != null ? `Failed, exit code ${b.exit}` : 'Failed'}>
        <X size={12} className="text-[var(--bad)]" aria-label="Failed" />
      </Hint>
    )
  return (
    <Hint label={b.summary || b.endedAt != null ? 'Stopped' : 'Ended without a report, with an earlier run of the session'}>
      <Ban size={11} className="text-fg-3" aria-label="Stopped" />
    </Hint>
  )
}

const KindIcon = ({ b, size = 13 }: { b: BgItem; size?: number }) => (b.kind === 'agent' ? <Bot size={size} /> : <SquareTerminal size={size} />)

/** What an opened item shows besides an agent's calls: the command, and what Claude Code said at its end. */
function ItemDetail({ b }: { b: BgItem }) {
  const end = b.result ?? b.summary
  return (
    <>
      {b.kind === 'command' && b.detail && (
        <pre className="max-h-40 overflow-y-auto rounded-md bg-surface-2 px-2 py-1.5 font-mono text-[11px] leading-[1.45] break-all whitespace-pre-wrap text-fg-2">
          {b.detail}
        </pre>
      )}
      {b.codex && <div className="mt-1 truncate font-mono text-[11px] text-fg-3" title={b.codex.cwd}>{b.codex.cwd}</div>}
      {end && <pre className="mt-1.5 max-h-48 overflow-y-auto font-sans text-[11.5px] leading-[1.45] whitespace-pre-wrap text-fg-3">{end}</pre>}
    </>
  )
}

function RunningCard({
  s,
  b,
  now,
  open,
  onToggle,
  hit
}: {
  s: Session
  b: BgItem
  now: number
  open: boolean
  onToggle: () => void
  /** The task a show_in_panel card opened. */
  hit?: boolean
}) {
  const ms = elapsed(b, now)
  const [stopping, setStopping] = useState(false)
  const stop = (): void => {
    if (!b.codex || stopping) return
    setStopping(true)
    void window.larp.stopCodexBackground(s.id, b.codex.itemId, b.codex.processId).catch((error: Error) => {
      setStopping(false)
      toast.error('Could not stop the Codex command', { description: error.message })
    })
  }
  return (
    <div
      data-bg-card={b.id}
      data-task-hit={hit || undefined}
      data-zen-card
      className={['overflow-hidden rounded-lg border border-[var(--warn)]/35 bg-surface', hit ? 'ring-1 ring-[var(--warn)]/50' : ''].join(' ')}
    >
      <div className="flex items-center gap-1.5 py-1 pr-2.5 pl-1.5">
        <button onClick={onToggle} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-0.5 pl-0.5 text-left">
          <ChevronRight size={12} className={['shrink-0 text-fg-3 transition-transform', open ? 'rotate-90' : ''].join(' ')} />
          <span className="shrink-0 text-[var(--warn-text)]">
            <KindIcon b={b} />
          </span>
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-fg">{b.title}</span>
        </button>
        <span data-bg-clock data-zen-hide className="shrink-0 text-[11px] text-fg-3 tabular-nums">
          {ms != null ? clock(ms) : ''}
        </span>
        {b.codex && (
          <Hint label={stopping ? 'Stopping…' : 'Stop background command'}>
            <button type="button" aria-label="Stop background command" disabled={stopping} onClick={stop}
              className="grid size-6 shrink-0 place-items-center rounded text-fg-3 hover:bg-surface-2 hover:text-fg disabled:opacity-50">
              <Ban size={13} />
            </button>
          </Hint>
        )}
      </div>
      <CommandBody b={b} open={open} />
    </div>
  )
}

function CommandBody({ b, open }: { b: BgItem; open: boolean }) {
  return (
    <div className="px-2 pb-1.5 pl-[26px]">
      {open ? (
        <ItemDetail b={b} />
      ) : (
        b.detail &&
        b.detail !== b.title && <div className="truncate font-mono text-[11px] text-fg-3">{b.detail.split('\n')[0]}</div>
      )}
    </div>
  )
}

function FinishedRow({ sid, b, open, onToggle, hit }: { sid: string; b: BgItem; open: boolean; onToggle: () => void; hit?: boolean }) {
  const ms = elapsed(b, 0)
  return (
    <div data-bg-row={b.id} data-task-hit={hit || undefined} className={hit ? 'rounded-md bg-surface-2/60' : undefined}>
      <button onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-surface-2">
        <ChevronRight size={12} className={['shrink-0 text-fg-3 transition-transform', open ? 'rotate-90' : ''].join(' ')} />
        <span className="shrink-0 text-fg-3">
          <KindIcon b={b} size={12} />
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-fg-2">{b.title}</span>
        <span data-zen-hide className="shrink-0 text-[11px] text-fg-3 tabular-nums">{ms != null ? clock(ms) : ''}</span>
        <span className="grid w-4 shrink-0 place-items-center">
          <Mark b={b} />
        </span>
      </button>
      <Reveal show={open}>
        <div className="pt-0.5 pr-1.5 pb-2 pl-[26px]">
          <ItemDetail b={b} />
        </div>
      </Reveal>
    </div>
  )
}

const statusOf = (b: BgItem): AgentStatus => (b.status === 'ok' ? 'done' : b.status)

/**
 * How an item moves between Running and Finished: it slides to its new place. In zen only right after my own
 * click; under reduced motion it does not move at all.
 */
function useListMotion(): { layout: boolean; transition: object | undefined } {
  const zen = useZen()
  const reduced = !!useReducedMotionConfig()
  return { layout: !reduced, transition: layoutTransition(zen, { duration: 0.28, ease: [0.2, 0, 0, 1] }) }
}

/**
 * A subagent in the list: mark, task, clock, and one line of what it does or how it ended. Agents it started sit
 * under it. A click opens its transcript in the agent tab.
 */
function AgentItem({ sid, b, info, nested, hit }: { sid: string; b: BgItem; info: AgentInfo | undefined; nested: { info: AgentInfo; depth: number }[]; hit?: boolean }) {
  const status = statusOf(b)
  const running = status === 'running'
  const line = agentLine(status, info, b.result ? { text: b.result } : undefined)
  return (
    <div
      data-bg-agent={b.id}
      data-agent-state={status}
      data-task-hit={hit || undefined}
      data-zen-card
      className={[
        'rounded-lg border bg-surface transition-colors',
        running ? 'border-line-strong' : 'border-transparent',
        hit ? 'ring-1 ring-[var(--ring)]' : ''
      ].join(' ')}
    >
      <button
        onClick={() => b.agentId && openAgent(sid, b.agentId)}
        className="flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-surface-2"
      >
        <span className="mt-[2px]">
          <AgentMark status={status} size={13} quiet={running && b.background} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={['min-w-0 flex-1 truncate text-[12.5px]', running ? 'font-medium text-fg' : 'text-fg-2'].join(' ')}>{b.title}</span>
            <AgentClock from={info?.startedAt ?? (b.startedAt ? new Date(b.startedAt).toISOString() : null)} to={info?.lastAt ?? (b.endedAt ? new Date(b.endedAt).toISOString() : null)} running={running} className="text-[11px]" />
          </span>
          {(running || status !== 'done' || b.result) && (
            <SwapLine text={line} live={running && !!info?.last && !isIdle(info)} className={running ? 'text-fg-2' : status === 'failed' ? 'text-[var(--bad-text)]' : 'text-fg-3'} />
          )}
        </span>
      </button>
      {nested.length > 0 && (
        <div className="pb-1 pl-3">
          {nested.map((c) => (
            <AgentRow key={c.info.agentId} sid={sid} info={c.info} indent={c.depth - 1} />
          ))}
        </div>
      )}
    </div>
  )
}

function SectionHead({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-1.5 flex items-center gap-1.5 px-1 text-[11.5px] font-medium text-fg-3">{children}</h3>
}

const cap = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1)

function StartCommand({ s, onStarted }: { s: Session; onStarted(): void }) {
  const [open, setOpen] = useState(false)
  const [command, setCommand] = useState('')
  const [starting, setStarting] = useState(false)
  const submit = async (): Promise<void> => {
    if (starting || !command.trim()) return
    setStarting(true)
    try {
      await window.larp.startCodexBackground(s.id, command)
      setOpen(false)
      setCommand('')
      onStarted()
    } catch (error) {
      toast.error('Could not start the Codex command', { description: (error as Error).message })
    } finally {
      setStarting(false)
    }
  }
  return (
    <>
      <ReaderButton label="Start background command" onClick={() => setOpen(true)}>
        <Plus size={14} />
      </ReaderButton>
      <Dialog open={open} onOpenChange={(value) => { if (!starting) setOpen(value) }}>
        <DialogContent className="max-w-[440px] gap-3">
          <DialogTitle>Start background command</DialogTitle>
          <DialogDescription>Runs in the workspace sandbox for {s.dir}.</DialogDescription>
          <form onSubmit={(event) => { event.preventDefault(); void submit() }}>
            <input autoFocus aria-label="Shell command" value={command} onChange={(event) => setCommand(event.target.value)}
              placeholder="Shell command" className="h-9 w-full rounded-lg border border-line bg-surface-2 px-3 font-mono text-[13px]" />
            <div className="mt-4 flex justify-end">
              <button type="submit" disabled={starting || !command.trim()}
                className="h-8 rounded-lg bg-fg px-3.5 text-[12.5px] font-medium text-[var(--bg)] disabled:opacity-50">
                {starting ? 'Starting…' : 'Start command'}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

export function TasksTab({ s, state, ctx }: { s: Session; state?: SideState; ctx: SideCtx }) {
  const every = useBg(s)
  const byId = useAgents(s.id)
  const children = useAgentChildren(s.id)
  // An agent another agent started sits under that one. One that still runs after its parent is done is listed in
  // Running on its own, so everything counted there shows there.
  const runs = useMemo(() => new Set(every.filter((b) => b.kind === 'agent' && b.status === 'running').map((b) => b.agentId)), [every])
  const all = useMemo(
    () =>
      every.filter((b) => {
        const parent = b.kind === 'agent' ? byId.get(b.agentId ?? '')?.parent : null
        if (!parent || !byId.has(parent)) return true
        return b.status === 'running' && !runs.has(parent)
      }),
    [every, byId, runs]
  )
  const lm = useListMotion()
  const item = (b: BgItem, node: React.ReactNode): React.ReactNode => (
    <motion.div key={b.id} layoutId={`bg-${s.id}-${b.id}`} layout={lm.layout} transition={lm.transition}>
      {node}
    </motion.div>
  )
  const agentItem = (b: BgItem): React.ReactNode =>
    item(
      b,
      <AgentItem
        sid={s.id}
        b={b}
        info={byId.get(b.agentId ?? '')}
        // Under a parent that is done, only its own that are done too: one still running is listed in Running.
        nested={b.agentId ? descendants(children, b.agentId).filter((d) => b.status === 'running' || !runs.has(d.info.agentId)) : []}
        hit={b.id === hit}
      />
    )
  const hidden = useCleared(s.id)
  const { running, finished, failed } = useMemo(() => groupBg(all, hidden), [all, hidden])
  // The count takes nested agents too, as the tab's badge does; they are listed under their parent.
  const runningCount = useMemo(() => groupBg(every, hidden).running.length, [every, hidden])
  const helpers = Object.values(ctx.sessions).filter((x) => x.parent === s.id && !x.archived)
  // Zen hides the run times, so nothing needs the clock to tick; nor does a hidden view (useNow).
  const zen = usePref('zen')
  const now = useNow(running.length > 0 && !zen, useShownStore())
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const [showFinished, setShowFinished] = useState(false)
  const toggle = (id: string): void =>
    setOpen((o) => {
      const n = new Set(o)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const commandsRunning = running.filter((b) => b.kind === 'command')
  const allOpen = commandsRunning.every((b) => open.has(b.id)) && (showFinished || !finished.length)
  const expandAll = (): void => {
    if (allOpen) {
      setOpen(new Set())
      setShowFinished(false)
    } else {
      setOpen(new Set(commandsRunning.map((b) => b.id)))
      setShowFinished(true)
    }
  }
  const empty = !running.length && !finished.length && !helpers.length
  // A show_in_panel card's task: opened, scrolled to and marked; a note when the session has none by that id.
  const want = state?.task ?? null
  const isWanted = (b: BgItem): boolean => !!want && (b.id === want.id || b.task === want.id || b.agentId === want.id)
  const hit = want ? (all.find(isWanted)?.id ?? helpers.find((h) => h.id === want.id)?.id ?? null) : null
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!want || !hit) return
    setOpen((o) => new Set([...o, hit]))
    if (finished.some((b) => b.id === hit)) setShowFinished(true)
    requestAnimationFrame(() => {
      box.current?.querySelector('[data-task-hit]')?.scrollIntoView({ block: 'nearest' })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want?.at, hit])

  return (
    <div ref={box} data-side-tasks className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-0.5 pr-1.5 pl-3">
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-fg">Background tasks</span>
        {canStartCodexCommand(s, /^win/i.test(navigator.platform)) && (
          <StartCommand key={s.id} s={s} onStarted={() => setShowFinished(true)} />
        )}
        {finished.length > 0 && (
          <ReaderButton label="Clear finished" onClick={() => clearFinished(s.id, finished.map((b) => b.id))}>
            <Trash2 size={12} />
          </ReaderButton>
        )}
        {(running.length > 0 || finished.length > 0) && (
          <ReaderButton label={allOpen ? 'Collapse all' : 'Expand all'} onClick={expandAll}>
            {allOpen ? <ChevronsDownUp size={12} /> : <ChevronsUpDown size={12} />}
          </ReaderButton>
        )}
      </div>
      {want && !hit && (
        <div data-task-gone className="mx-2 mb-2 rounded-md bg-surface-2/60 px-2 py-1.5 text-[12px] text-fg-3">
          Task <span className="font-mono">{want.id}</span> is not in this session any more.
        </div>
      )}
      {empty ? (
        <div data-bg-empty className="grid flex-1 place-items-center p-6 text-center text-[12.5px] text-fg-3">
          No background tasks
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {running.length > 0 && (
            <section data-bg-running className="mb-3">
              <SectionHead>
                Running <span data-zen-hide className="tabular-nums">{runningCount}</span>
              </SectionHead>
              <div className="flex flex-col gap-1.5">
                {running.map((b) =>
                  b.kind === 'agent'
                    ? agentItem(b)
                    : item(b, <RunningCard hit={b.id === hit} s={s} b={b} now={now} open={open.has(b.id)} onToggle={() => toggle(b.id)} />)
                )}
              </div>
            </section>
          )}
          {finished.length > 0 && (
            <section data-bg-finished className="mb-3">
              <button
                onClick={() => setShowFinished((v) => !v)}
                aria-expanded={showFinished}
                className="mb-0.5 flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left text-[11.5px] font-medium text-fg-3 transition-colors hover:text-fg-2"
              >
                <ChevronRight size={12} className={['shrink-0 transition-transform', showFinished ? 'rotate-90' : ''].join(' ')} />
                <span>
                  Finished <span data-zen-hide className="tabular-nums">{finished.length}</span>
                  {failed > 0 && (
                    <span className="text-[var(--bad-text)]">
                      {' · '}
                      <span className="tabular-nums">{failed}</span> failed
                    </span>
                  )}
                </span>
              </button>
              <Reveal show={showFinished} className="flex flex-col gap-0.5">
                {finished.map((b) =>
                  b.kind === 'agent' ? agentItem(b) : item(b, <FinishedRow sid={s.id} b={b} open={open.has(b.id)} onToggle={() => toggle(b.id)} hit={b.id === hit} />)
                )}
              </Reveal>
            </section>
          )}
          {helpers.length > 0 && (
            <section className="mb-3">
              <SectionHead>Helper sessions</SectionHead>
              {helpers.map((h) => (
                <button
                  key={h.id}
                  onClick={() => ctx.show(h.id)}
                  data-task-hit={h.id === hit || undefined}
                  className={['flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-surface-2', h.id === hit ? 'bg-surface-2' : ''].join(' ')}
                >
                  <Users size={12} className="shrink-0 text-fg-3" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] text-fg">{h.name}</span>
                    <span className="block truncate text-[11.5px] text-fg-3">{cap(labelOf(h))}</span>
                  </span>
                  <StatusIcon group={groupOf(h)} size={11} background={backgroundOf(h)} />
                </button>
              ))}
            </section>
          )}
        </div>
      )}
    </div>
  )
}
