// The Background tasks panel's view of a transcript: background commands and subagents, split into running and
// finished, with how long each took and how it ended. Running comes from what the rest of the app already uses
// (background() for commands, the subagent's own `finished`). A subagent also ends at a TaskStop or a notification
// that names it, unless it went on after that. This file adds the end time and the outcome, which it reads from
// Claude Code's <task-notification> message. Pure, so it is tested without a renderer.
import { agentWaits, withWait } from './agent-waits.mts'
import { background, backgroundId, stoppedTask, waitSummary } from './background.mts'
import type { CodexBackgroundTerminal, TranscriptItem } from './protocol.ts'
import { tasksOf, type Task } from './tasks.mts'
import { toolPhrase } from './tool-phrases.mts'

export type BgStatus = 'running' | 'ok' | 'failed' | 'stopped'

export interface BgItem {
  /** The tool call that started it. */
  id: string
  kind: 'command' | 'agent'
  title: string
  /** The command, or the subagent's type. */
  detail: string | null
  /** The id Claude Code knows it by: the background task id of a command, the agent id of a subagent. */
  task: string | null
  /** Whether it runs in the background (a subagent can also run as part of the turn). */
  background: boolean
  startedAt: number | null
  endedAt: number | null
  status: BgStatus
  exit: number | null
  /** What Claude Code said when it ended: the notification's summary and result. */
  summary: string | null
  result: string | null
  codex?: Pick<CodexBackgroundTerminal, 'itemId' | 'processId' | 'cwd'>
  agentId?: string
  /** Subagents: tool calls so far. */
  tools?: number
}

/** App Server reports live terminals independently of the transcript and its tool-call receipts. */
export function codexBgItems(terminals: CodexBackgroundTerminal[]): BgItem[] {
  return terminals.map(({ itemId, processId, command, cwd, seenAt, outcome }) => ({
    id: `codex:${itemId}:${processId}`,
    kind: 'command',
    title: commandTitle({ args: { command } }),
    detail: command,
    task: processId,
    background: true,
    startedAt: seenAt,
    endedAt: outcome?.at ?? null,
    status: outcome?.status ?? 'running',
    exit: outcome?.exit ?? null,
    summary: null,
    result: outcome?.text ?? null,
    codex: { itemId, processId, cwd }
  }))
}

export interface Notice {
  task: string | null
  use: string | null
  status: string | null
  exit: number | null
  at: number
  summary: string | null
  result: string | null
}

type Tool = Extract<TranscriptItem, { k: 'tool' }>
type Agent = Extract<TranscriptItem, { k: 'agent' }>

const tag = (text: string, name: string): string | null => text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1].trim() ?? null
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)
const time = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isFinite(t) ? t : null
}

/** A `<task-notification>` message, read field by field; null for any other text. Like background(), it finds the
 * block anywhere in the message, since text can come before it. */
export function notice(message: string, at: string): Notice | null {
  const text = message.match(/<task-notification>[\s\S]*?<\/task-notification>/)?.[0]
  if (!text) return null
  const summary = tag(text, 'summary')
  const exit = summary?.match(/exit code (-?\d+)/)?.[1]
  return {
    task: tag(text, 'task-id'),
    use: tag(text, 'tool-use-id'),
    status: tag(text, 'status'),
    exit: exit == null ? null : Number(exit),
    at: time(at) ?? 0,
    summary,
    result: tag(text, 'result')
  }
}

/** How a notification's status reads here. `failed`, or a non-zero exit, is a failure; `killed` and the rest a stop. */
export function outcome(n: Pick<Notice, 'status' | 'exit'>): Exclude<BgStatus, 'running'> {
  if (n.status === 'failed' || (n.exit != null && n.exit !== 0)) return 'failed'
  if (n.status === 'completed') return 'ok'
  return 'stopped'
}

/** A command's title: Claude's description of it, or its first line. */
export function commandTitle(t: Pick<Tool, 'args'>): string {
  const cmd = str(t.args.command)?.split('\n')[0].replace(/^(cd \S+ &&\s*)+/, '')
  return str(t.args.description) ?? cmd ?? 'A command'
}

/** Nothing runs for days in the background; older ones died with an earlier run of the session. */
const STALE_MS = 12 * 3_600_000
/** Clock skew allowed between a stop or a notification and the agent's own last record. */
const SLACK_MS = 2000

/** Every background command and every subagent in the transcript, each with its state. */
export function bgItems(items: TranscriptItem[], now = Date.now()): BgItem[] {
  const calls = new Map<string, Tool>()
  const results = new Map<string, Extract<TranscriptItem, { k: 'result' }>>()
  const agents = new Map<string, Agent>()
  const byTask = new Map<string, Notice>()
  const byUse = new Map<string, Notice>()
  /** Background commands in the order they were handed over: task id -> the call. */
  const commands = new Map<string, Tool>()
  /** Tasks stopped with TaskStop: task id -> when. The session can stop an agent that one of its agents started. */
  const stops = new Map<string, number>()
  for (const it of items) {
    if (it.k === 'tool') calls.set(it.id, it)
    else if (it.k === 'agent') agents.set(it.id, it)
    else if (it.k === 'result') {
      results.set(it.id, it)
      const t = calls.get(it.id)
      if (t?.tool === 'TaskStop') {
        const task = stoppedTask(t.args, it.text)
        if (task) stops.set(task, time(it.at) ?? 0)
        continue
      }
      if (!t || t.tool === 'Agent' || t.tool === 'Task') continue
      const task = backgroundId(it, t.tool)
      if (task) commands.set(task, t)
    } else if (it.k === 'user') {
      const n = notice(it.text, it.at)
      if (!n) continue
      if (n.task) byTask.set(n.task, n)
      if (n.use) byUse.set(n.use, n)
    }
  }
  const waits = agentWaits(items, now)
  const running = new Set(background(items, now).map((b) => b.tool.id))
  const out: BgItem[] = []
  for (const [task, t] of commands) {
    const live = running.has(t.id)
    const n = live ? null : (byTask.get(task) ?? byUse.get(t.id) ?? null)
    out.push({
      id: t.id,
      kind: 'command',
      title: commandTitle(t),
      detail: str(t.args.command),
      task,
      background: true,
      startedAt: time(t.at),
      endedAt: n?.at ?? null,
      // Without a notification it ended with an earlier run of the session: no outcome to show.
      status: live ? 'running' : n ? outcome(n) : 'stopped',
      exit: n?.exit ?? null,
      summary: n?.summary ?? null,
      result: n?.result ?? null
    })
  }
  for (const raw of agents.values()) {
    const a = withWait(raw, waits.get(raw.agentId))
    // The latest of the two: after a SendMessage a notification has that call's tool use id.
    const said = [byUse.get(a.toolUseId), byTask.get(a.agentId)].reduce((x, y) => (x && (!y || x.at > y.at) ? x : y)) ?? null
    // A wait note is no report: it neither ends the agent nor says how it ended.
    const n = said && waitSummary(said.summary) ? null : said
    const res = results.get(a.toolUseId)
    // A background agent's first result is its launch receipt, not its end.
    const final = res && !(a.background && /^Async agent launched/.test(res.text)) ? res : null
    const last = time(a.lastAt) ?? time(a.startedAt)
    // Claude Code marks no end in a stopped agent's meta. A stop or a report counts unless the agent went on after it
    // (it can be resumed).
    const after = (t: number | null | undefined): boolean => t != null && (last == null || t >= last - SLACK_MS)
    const stopAt = stops.get(a.agentId)
    const stoppedHere = !a.finished && after(stopAt)
    const noted = !a.finished && !!n && after(n.at)
    const stale = !a.finished && !stoppedHere && !noted && last != null && now - last >= STALE_MS
    const status: BgStatus = a.waiting
      ? 'running'
      : a.finished || noted ? (n ? outcome(n) : a.stopped ? 'stopped' : final && !final.ok ? 'failed' : 'ok') : stoppedHere || stale ? 'stopped' : 'running'
    out.push({
      id: a.toolUseId || a.id,
      kind: 'agent',
      title: a.description || a.type || 'Subagent',
      detail: a.type || null,
      task: a.agentId || null,
      background: a.background,
      startedAt: time(a.startedAt) ?? time(calls.get(a.toolUseId)?.at),
      // A stale one has no known end, like a command that ended with an earlier run.
      endedAt: status === 'running' || stale ? null : (time(a.lastAt) ?? n?.at ?? stopAt ?? null),
      status,
      exit: null,
      summary: n?.summary ?? null,
      result: n?.result ?? final?.text ?? null,
      agentId: a.agentId,
      tools: a.tools
    })
  }
  return out
}

/** The panel's two lists: running oldest first, finished latest first. `hidden`: finished ids cleared from view. */
export function groupBg(list: BgItem[], hidden: ReadonlySet<string> = new Set()): { running: BgItem[]; finished: BgItem[]; failed: number } {
  const running = list.filter((b) => b.status === 'running').sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
  const finished = list
    .filter((b) => b.status !== 'running' && !hidden.has(b.id))
    .sort((a, b) => (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0))
  return { running, finished, failed: finished.filter((b) => b.status === 'failed').length }
}

/** How long it ran: up to now while it runs, null when the start or the end is unknown. */
export function elapsed(b: Pick<BgItem, 'startedAt' | 'endedAt' | 'status'>, now: number): number | null {
  if (b.startedAt == null) return null
  const end = b.status === 'running' ? now : b.endedAt
  return end == null ? null : Math.max(0, end - b.startedAt)
}

/** "8s", "4m 05s", "2h 03m". */
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

export interface Step {
  id: string
  text: string
  /** The call's argument, as its row shows it. */
  sub: string | null
  status: 'running' | 'ok' | 'failed'
}

/** A subagent's tool calls from its own transcript, in plain words, and its task list. */
export function agentSteps(items: TranscriptItem[]): { steps: Step[]; todos: Task[] | null } {
  const ok = new Map<string, boolean>()
  for (const it of items) if (it.k === 'result') ok.set(it.id, it.ok)
  const steps = items.flatMap((it): Step[] => {
    if (it.k !== 'tool') return []
    const done = ok.get(it.id)
    return [
      {
        id: it.id,
        text: toolPhrase(it.tool, it.args, done == null),
        sub: it.summary || null,
        status: done == null ? 'running' : done ? 'ok' : 'failed'
      }
    ]
  })
  return { steps, todos: tasksOf(items) }
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** The line under a running card's title: "14 tool calls, 1 running · 3 of 5 todos done". */
export function stepsLine(steps: Step[], todos: Task[] | null): string {
  const live = steps.filter((s) => s.status === 'running').length
  const parts = [steps.length ? `${plural(steps.length, 'tool call')}${live ? `, ${live} running` : ''}` : 'No tool calls yet']
  if (todos?.length) parts.push(`${todos.filter((t) => t.status === 'completed').length} of ${plural(todos.length, 'todo')} done`)
  return parts.join(' · ')
}
