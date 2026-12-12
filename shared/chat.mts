// The session chat as rows: runs of tool calls folded into one line, subagents as cards, the plan under the
// newest message of its turn. Pure, so the rules can be tested without a renderer.
import { diffLines, parsePatch } from 'diff'
import { readAgentMessage, readAgentStop, type AgentInfo } from './agent-view.mts'
import { agentWaits, withWait } from './agent-waits.mts'
import { backgroundId, isWaitNote } from './background.mts'
import { isReviewShowCall } from './review.mts'
import { isPanelCall } from './panel.mts'
import { isStartHelperCall } from './helper-card.mts'
import { larpNote, type LarpNote } from './manager-note.mts'
import type { TranscriptItem } from './protocol.ts'
import { TaskList, type Task } from './tasks.mts'
import { toolPhraseInline } from './tool-phrases.mts'

export type CallData = {
  id: string
  /** When Claude made the call (the transcript's time of its message). */
  at?: string
  name: string
  tool: string
  summary: string
  args: Record<string, unknown>
  /** `at`: when it came; `stopped`: the notification of a background agent says it was stopped. */
  result?: { ok: boolean; text: string; images?: string[]; at?: string; stopped?: boolean; blocked?: string }
  /** A background agent's launch receipt came back: it runs until it reports back. */
  launched?: boolean
}

export type { AgentInfo }

export type Row =
  | { k: 'user'; id: string; text: string; images?: string[]; lead?: true }
  /** A message LARP typed into the manager (shared/manager-note.mts): a quiet row, not my prompt. */
  | { k: 'larp'; id: string; at: string; note: LarpNote }
  /** A message I sent a subagent through the session's Claude, or a stop I asked for (see agent-view.mts). */
  | { k: 'to-agent'; id: string; agentId: string; description: string; message: string; stop: boolean }
  | { k: 'assistant'; id: string; text: string }
  /** A run of tool calls between two texts, shown folded as one line. */
  | { k: 'tools'; id: string; calls: CallData[] }
  /** Subagents started next to each other: cards, side by side. */
  | { k: 'agents'; id: string; calls: CallData[] }
  /** An advisor call, after the tries before it that got no result; `over` once the turn went on after them (advisor.mts). */
  | { k: 'advisor'; id: string; calls: CallData[]; over: boolean }
  /** A question Claude asked me: its own line, so the answer stays visible. */
  | { k: 'ask'; id: string; call: CallData }
  /** A code review the agent put into the chat (review_show): a card that opens it in the side panel. */
  | { k: 'review'; id: string; call: CallData }
  /** A card the agent put into the chat (show_in_panel) that opens something in the side panel. */
  | { k: 'panel'; id: string; call: CallData }
  /** Helpers started next to each other (start_helper): cards, side by side, like subagents. */
  | { k: 'helpers'; id: string; calls: CallData[] }
  | { k: 'turn'; id: string; at: string; ms: number }
  /** A call auto mode blocked: a line of its own, never folded into a run of calls. */
  | { k: 'blocked'; id: string; call: CallData }
  /**
   * The end of a turn in which auto mode blocked calls, as Claude Code's own line after the turn. `ended`: the
   * transcript has the turn's end; without it the turn may still be under way.
   */
  | { k: 'blocks'; id: string; calls: CallData[]; ended: boolean }
  | { k: 'note'; id: string; text: string }
  | { k: 'recap'; id: string; at: string; text: string }
  /** Claude Code compacted the conversation here; `text` is its summary. */
  | { k: 'compact'; id: string; at: string; text: string }
  /** The task list as it stood when the turn ended; `live` for the latest turn. */
  | { k: 'plan'; id: string; tasks: Task[]; live: boolean }

const TASK_TOOLS = /^(TodoWrite|TaskCreate|TaskUpdate)$/
const isAgent = (tool: string): boolean => tool === 'Agent' || tool === 'Task'
const sameTasks = (a: Task[] | null, b: Task[] | null): boolean => JSON.stringify(a ?? []) === JSON.stringify(b ?? [])

/**
 * Transcript items as chat rows. `live` is the task list the daemon keeps from hooks: the transcript is written in
 * batches, so for the latest turn it can be ahead of what the items say.
 */
export function chatRows(
  items: TranscriptItem[],
  live?: Task[] | null,
  /** `manager`: the manager's chat, where LARP's own messages show as rows of their own. */
  opts: { manager?: boolean } = {}
): { rows: Row[]; images: string[]; agents: Map<string, AgentInfo>; turnStart: number } {
  const out: Row[] = []
  const images: string[] = []
  const agents = new Map<string, AgentInfo>()
  const tasks = new TaskList()
  const calls = new Map<string, CallData>()
  /** Agent calls by the id of the agent they started in the background. */
  const byAgent = new Map<string, CallData>()
  // The turn being built: where its prompt row is, and whether it touched the task list.
  let start = -1
  let startId = 'start'
  let touched = false
  // A compaction since the last prompt: the /compact command Claude Code writes after its summary is that same event.
  let compacted = false
  let note: LarpNote | null = null
  // Calls auto mode blocked since the turn began, for the notice at its end.
  let blocked: CallData[] = []

  const lastText = (): number => {
    for (let i = out.length - 1; i > start; i--) if (out[i].k === 'assistant') return i
    return start
  }
  const flush = (isLast: boolean): void => {
    let list = tasks.tasks()
    if (isLast && live?.length) {
      // A list the transcript has not caught up with yet belongs to this turn too.
      if (!touched && !sameTasks(live, list)) touched = true
      if (touched) list = live
    }
    if (!touched || !list?.length) return
    out.splice(lastText() + 1, 0, { k: 'plan', id: `plan-${startId}`, tasks: list, live: isLast })
  }

  for (const it of items) {
    const prev = out[out.length - 1]
    if (prev?.k === 'advisor' && (it.k === 'assistant' || it.k === 'turn' || (it.k === 'user' && !it.queued) || (it.k === 'tool' && it.tool !== 'advisor'))) prev.over = true
    if (it.k === 'tool' && TASK_TOOLS.test(it.tool)) {
      tasks.add([it])
      touched = true
      continue
    }
    if (it.k === 'result') tasks.add([it])
    if (it.k === 'tool') {
      const call: CallData = { id: it.id, at: it.at, name: it.name, tool: it.tool, summary: it.summary, args: it.args }
      calls.set(it.id, call)
      const last = out[out.length - 1]
      if (it.tool === 'advisor') {
        if (last?.k === 'advisor' && !last.over && !last.calls.at(-1)?.result) last.calls.push(call)
        else out.push({ k: 'advisor', id: `v-${it.id}`, calls: [call], over: false })
      } else if (it.tool === 'AskUserQuestion') out.push({ k: 'ask', id: it.id, call })
      else if (isReviewShowCall(it)) out.push({ k: 'review', id: it.id, call })
      else if (isPanelCall(it)) out.push({ k: 'panel', id: it.id, call })
      else if (isStartHelperCall(it)) {
        if (last?.k === 'helpers') last.calls.push(call)
        else out.push({ k: 'helpers', id: `h-${it.id}`, calls: [call] })
      }
      else if (isAgent(it.tool)) {
        if (last?.k === 'agents') last.calls.push(call)
        else out.push({ k: 'agents', id: `a-${it.id}`, calls: [call] })
      } else if (last?.k === 'tools') last.calls.push(call)
      else out.push({ k: 'tools', id: `g-${it.id}`, calls: [call] })
    } else if (it.k === 'result') {
      const c = calls.get(it.id)
      // A background agent's launch receipt is not its result; that comes later as a notification.
      if (c && isAgent(c.tool) && backgroundId(it, c.tool)) {
        c.launched = true
        if (it.bg) byAgent.set(it.bg, c)
      } else if (c) {
        c.result = { ok: it.ok, text: it.text, images: it.images, at: it.at, ...(it.blocked ? { blocked: it.blocked } : {}) }
        if (it.blocked) blocked.push(c)
      }
      if (it.images) images.push(...it.images)
    } else if (it.k === 'user' && it.text.trimStart().startsWith('<task-notification>')) {
      // A background agent reporting back: a quiet line, its result belongs to its card.
      const sum = it.text.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.trim()
      const tool = it.text.match(/<tool-use-id>([^<]+)<\/tool-use-id>/)?.[1]
      const res = it.text.match(/<result>([\s\S]*?)<\/result>/)?.[1]?.trim()
      const task = it.text.match(/<task-id>([^<]+)<\/task-id>/)?.[1]
      // A resumed agent's notification has the tool use id of the SendMessage call, so the agent's id comes first.
      const call = (task ? byAgent.get(task) : undefined) ?? (tool ? calls.get(tool) : undefined)
      if (call && res != null && !isWaitNote(it.text)) call.result = { ok: !/<status>failed/.test(it.text), text: res, at: it.at, ...(/<status>killed/.test(it.text) ? { stopped: true } : {}) }
      // A stopped agent's card says so; a second line in the chat would only repeat it.
      if (!(call && /<status>killed/.test(it.text))) out.push({ k: 'note', id: it.id, text: sum ?? 'A background agent reported back' })
    } else if (it.k === 'user' && /^\/compact\s*$/.test(it.text)) {
      // agy keeps the command as a prompt row; the summary after it is not shown.
      if (!compacted) out.push({ k: 'note', id: it.id, text: 'Conversation compacted' })
    } else if (it.k === 'compact') {
      // Not a prompt: the turn it lands in goes on, so `start` and the plan stay where they are.
      out.push(it)
      compacted = true
    } else if (it.k === 'user' && /^\/(model|effort|fast|autocompact)\b/.test(it.text)) {
      // Settings typed through the composer menus: a quiet note, not a prompt.
      const [cmd, arg] = it.text.slice(1).split(/\s+/)
      const what = cmd === 'model' ? 'Model' : cmd === 'effort' ? 'Effort' : cmd === 'fast' ? 'Fast mode' : 'Auto-compact'
      out.push({ k: 'note', id: it.id, text: arg ? `${what} → ${arg}` : what })
    } else if (it.k === 'user' && (readAgentMessage(it.text) || readAgentStop(it.text))) {
      // A message for a subagent or a stop I asked for: a prompt like any other, but it shows whom it is for.
      const m = readAgentMessage(it.text)
      const stop = m ? null : readAgentStop(it.text)
      if (!it.queued) {
        flush(false)
        touched = false
        compacted = false
        blocked = []
        start = out.length
        startId = it.id
      }
      out.push({ k: 'to-agent', id: it.id, agentId: m?.agentId ?? stop ?? '', description: m?.description ?? '', message: m?.message ?? '', stop: !m })
    } else if (it.k === 'user' && opts.manager && (note = larpNote(it.text))) {
      // Not mine, but a prompt all the same: it starts the manager's turn unless it was handed over mid-turn.
      if (!it.queued) {
        flush(false)
        touched = false
        compacted = false
        blocked = []
        start = out.length
        startId = it.id
      }
      out.push({ k: 'larp', id: it.id, at: it.at, note })
    } else if (it.k === 'user' && it.queued) {
      // Typed while Claude worked and handed over mid-turn: it joins the turn, so the turn's start and plan stay.
      out.push({ k: 'user', id: it.id, text: it.text, images: it.images, ...(it.from === 'lead' ? { lead: true as const } : {}) })
      if (it.images) images.push(...it.images)
    } else if (it.k === 'user') {
      flush(false)
      touched = false
      compacted = false
      blocked = []
      start = out.length
      startId = it.id
      out.push({ k: 'user', id: it.id, text: it.text, images: it.images, ...(it.from === 'lead' ? { lead: true as const } : {}) })
      if (it.images) images.push(...it.images)
    } else if (it.k === 'assistant') out.push({ k: 'assistant', id: it.id, text: it.text })
    else if (it.k === 'turn') {
      if (blocked.length) out.push({ k: 'blocks', id: `blocks-${blocked[0].id}`, calls: blocked, ended: true })
      blocked = []
      out.push(it)
    } else if (it.k === 'recap') out.push(it)
    else if (it.k === 'agent') agents.set(it.toolUseId, it)
  }
  // Blocks in a turn with no end in the transcript yet: the view shows the notice once Claude stopped working.
  if (blocked.length) out.push({ k: 'blocks', id: `blocks-${blocked[0].id}`, calls: blocked, ended: false })
  flush(true)
  splitBlocked(out)
  // The row of the turn Claude is in: its prompt, or the notification that woke it. After a finished turn none is.
  const turn = currentTurn(items)
  const first = items[turn.start]
  let turnStart = first ? out.findIndex((r) => r.id === first.id) : turn.from > 0 ? out.length : -1
  if (turnStart < 0) {
    turnStart = 0
    for (let i = out.length - 1; i >= 0; i--)
      if (out[i].k === 'user' || out[i].k === 'to-agent' || out[i].k === 'larp') {
        turnStart = i
        break
      }
  }
  const waits = agentWaits(items)
  for (const [use, a] of agents) agents.set(use, withWait(a, waits.get(a.agentId)))
  return { rows: out, images, agents, turnStart }
}

/**
 * Blocked calls out of their runs, each on a line of its own, in place: a run [a, b, c] with b blocked becomes [a],
 * b, [c]. Done at the end, since a call joins its run before its result says it was blocked.
 */
function splitBlocked(rows: Row[]): void {
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    if (r.k !== 'tools' || !r.calls.some((c) => c.result?.blocked)) continue
    const parts: Row[] = []
    let run: CallData[] = []
    const close = (): void => {
      if (run.length) parts.push({ k: 'tools', id: parts.length ? `g-${run[0].id}` : r.id, calls: run })
      run = []
    }
    for (const c of r.calls)
      if (c.result?.blocked) {
        close()
        parts.push({ k: 'blocked', id: `b-${c.id}`, call: c })
      } else run.push(c)
    close()
    rows.splice(i, 1, ...parts)
    i += parts.length - 1
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const base = (p: unknown): string => str(p).split('/').pop() || str(p)
/** Lines of a text; a trailing newline ends the last line, it does not start another. */
const lineCount = (s: string): number => (s ? s.replace(/\n$/, '').split('\n').length : 0)

export type LineStats = { add: number; del: number }

/** Lines added and removed by an edit or write; null for any other call. */
export function lineStats(c: Pick<CallData, 'tool' | 'args'>): LineStats | null {
  const count = (a: string, b: string): LineStats => {
    const s = { add: 0, del: 0 }
    // Without this a last line lacking its newline counts as changed on both sides.
    const nl = (x: string): string => (x && !x.endsWith('\n') ? `${x}\n` : x)
    for (const p of diffLines(nl(a), nl(b))) {
      if (p.added) s.add += lineCount(p.value)
      else if (p.removed) s.del += lineCount(p.value)
    }
    return s
  }
  if ((c.tool === 'Edit' || c.tool === 'Write') && typeof c.args.patch === 'string') {
    // Codex uses a unified patch for edits and raw file contents for additions and deletions.
    if (c.args.patch_kind === 'add' || c.tool === 'Write') return { add: lineCount(c.args.patch), del: 0 }
    if (c.args.patch_kind === 'delete') return { add: 0, del: lineCount(c.args.patch) }
    try {
      const hunks = parsePatch(c.args.patch).flatMap((file) => file.hunks)
      if (!hunks.length) return null
      const stats = { add: 0, del: 0 }
      for (const hunk of hunks) {
        for (const line of hunk.lines) {
          if (line.startsWith('+')) stats.add++
          else if (line.startsWith('-')) stats.del++
        }
      }
      return stats
    } catch {
      return null
    }
  }
  if (c.tool === 'Edit') return count(str(c.args.old_string), str(c.args.new_string))
  if (c.tool === 'MultiEdit' && Array.isArray(c.args.edits)) {
    const s = { add: 0, del: 0 }
    for (const e of c.args.edits as Record<string, unknown>[]) {
      const x = count(str(e.old_string), str(e.new_string))
      s.add += x.add
      s.del += x.del
    }
    return s
  }
  if (c.tool === 'Write') return { add: lineCount(str(c.args.content)), del: 0 }
  return null
}

/** "+12 −3"; a side that is zero is left out, unless both are. */
export function statsText(s: LineStats): string {
  const parts = [s.add || !s.del ? `+${s.add}` : '', s.del ? `−${s.del}` : ''].filter(Boolean)
  return parts.join(' ')
}

/** One phrase of a run's summary; `stats` for edits, shown coloured. */
export type Phrase = { text: string; stats?: LineStats; calls: number }

/** `blocked`: calls auto mode blocked, apart from the ones that failed. */
export type RunSummary = { phrases: Phrase[]; more: number; failed: number; blocked: number; images: string[] }

type Kind = 'command' | 'read' | 'search' | 'edit' | 'websearch' | 'fetch' | 'tools' | `skill:${string}` | `other:${string}`

function kind(c: CallData): Kind {
  if (/^(Bash|BashOutput|KillShell|Monitor)$/.test(c.tool)) return 'command'
  if (/^(Read|NotebookRead)$/.test(c.tool)) return 'read'
  if (/^(Grep|Glob|LS)$/.test(c.tool)) return 'search'
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(c.tool)) return 'edit'
  if (c.tool === 'WebSearch') return 'websearch'
  if (c.tool === 'WebFetch') return 'fetch'
  if (c.tool === 'ToolSearch') return 'tools'
  if (c.tool === 'Skill') return `skill:${str(c.args.skill) || 'a'}`
  return `other:${toolPhraseInline(c.tool, c.args)}`
}

const times = (n: number): string => (n === 1 ? '' : n === 2 ? ' twice' : ` ${n} times`)
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** How many phrases a summary line names before it says "and N more". */
export const SHOWN = 3

/** What a run of calls did, in a few phrases: "Ran 5 commands, read 3 files, edited server.ts +302 −12". */
export function summarize(calls: CallData[]): RunSummary {
  const groups = new Map<Kind, CallData[]>()
  for (const c of calls) {
    const k = kind(c)
    groups.set(k, [...(groups.get(k) ?? []), c])
  }
  const phrases: Phrase[] = []
  for (const [k, cs] of groups) {
    const n = cs.length
    if (k === 'command') phrases.push({ text: `ran ${plural(n, 'command')}`, calls: n })
    else if (k === 'read') {
      const files = new Set(cs.map((c) => str(c.args.file_path ?? c.args.notebook_path)))
      phrases.push({ text: files.size === 1 ? `read ${base([...files][0]) || 'a file'}` : `read ${plural(files.size, 'file')}`, calls: n })
    } else if (k === 'search') phrases.push({ text: `searched the code${times(n)}`, calls: n })
    else if (k === 'edit') {
      const files = new Set(cs.map((c) => str(c.args.file_path ?? c.args.notebook_path)))
      const stats = { add: 0, del: 0 }
      let any = false
      for (const c of cs) {
        const s = lineStats(c)
        if (!s) continue
        any = true
        stats.add += s.add
        stats.del += s.del
      }
      const verb = cs.every((c) => c.tool === 'Write') ? 'wrote' : 'edited'
      const what = files.size === 1 ? base([...files][0]) || 'a file' : plural(files.size, 'file')
      phrases.push({ text: `${verb} ${what}`, stats: any ? stats : undefined, calls: n })
    } else if (k === 'websearch') phrases.push({ text: `searched the web${times(n)}`, calls: n })
    else if (k === 'fetch') phrases.push({ text: n === 1 ? 'read a web page' : `read ${n} web pages`, calls: n })
    else if (k === 'tools') phrases.push({ text: 'loaded tools', calls: n })
    else if (k.startsWith('skill:')) phrases.push({ text: `used the ${k.slice(6)} skill`, calls: n })
    else phrases.push({ text: `${k.slice(6)}${times(n)}`, calls: n })
  }
  const shown = phrases.length > SHOWN + 1 ? phrases.slice(0, SHOWN) : phrases
  const more = phrases.slice(shown.length).reduce((a, p) => a + p.calls, 0)
  if (shown[0]) shown[0] = { ...shown[0], text: shown[0].text[0].toUpperCase() + shown[0].text.slice(1) }
  return {
    phrases: shown,
    more,
    failed: calls.filter((c) => c.result && !c.result.ok && !c.result.blocked).length,
    blocked: calls.filter((c) => c.result?.blocked).length,
    images: calls.flatMap((c) => c.result?.images ?? [])
  }
}

/** The summary as plain text, as a screen reader or a test reads it. */
export function summaryText(s: RunSummary): string {
  const parts = s.phrases.map((p) => (p.stats ? `${p.text} ${statsText(p.stats)}` : p.text))
  if (s.more) parts.push(`and ${plural(s.more, 'more action')}`)
  if (s.failed) parts.push(`${s.failed} failed`)
  if (s.blocked) parts.push(`${s.blocked} blocked`)
  return parts.join(', ')
}

/** Settings typed through the composer menus, and /compact: local commands, they never start a turn. */
const SETTING = /^\/(model|effort|fast|autocompact|compact)\b/
/** What Claude Code writes when the user stops a turn. It writes no turn_duration for such a turn. */
const INTERRUPT = /^\[Request interrupted by user/

export type CurrentTurn = {
  /** The item that began the turn Claude is in, or -1 when the transcript has not got it yet. */
  start: number
  /** The turn's first item: `start`, else the item after the last turn end (0 without one). */
  from: number
  /** When the last turn ended, when the transcript has no start after it (the new turn's record is still on its way). */
  endedAt: string | null
}

/**
 * The turn Claude is in, from the transcript. A typed prompt always starts a turn; a message Claude Code handed
 * over in the middle of one (`queued`) never does. A message Claude Code puts in by
 * itself (a `<task-notification>` when a background task or agent finishes, a `<scheduled-task>`) starts one only
 * after the last turn ended: after its `turn` record, an interrupt or Claude's reply. Right after a tool call or its
 * result it was handed over mid-turn, and the turn goes on.
 */
export function currentTurn(items: TranscriptItem[]): CurrentTurn {
  let start = -1
  let from = 0
  let endedAt: string | null = null
  // The newest item that tells where the conversation stands: a prompt, Claude's text, or a call.
  let last: 'none' | 'user' | 'assistant' | 'call' = 'none'
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.k === 'turn' || (it.k === 'user' && INTERRUPT.test(it.text))) {
      start = -1
      from = i + 1
      endedAt = it.at
      last = 'none'
    } else if (it.k === 'assistant') last = 'assistant'
    else if (it.k === 'tool' || it.k === 'result') last = 'call'
    else if (it.k === 'user' && it.queued) {
      // Handed over in the middle of the turn (a message typed meanwhile, a notification): the turn goes on.
    } else if (it.k === 'user' && !SETTING.test(it.text)) {
      // A message Claude Code put in right after another one, before Claude answered, joins that one's turn.
      const tagged = it.text.trimStart().startsWith('<')
      if (!tagged || start === -1 || last === 'assistant') {
        start = i
        from = i
        endedAt = null
      }
      last = 'user'
    }
  }
  return { start, from, endedAt }
}

/** No turn runs this long: a start further back belongs to an earlier one. */
const MAX_TURN = 6 * 3_600_000

/**
 * When the turn Claude works on began, in ms, as Claude Code's own counter counts. `since` is when this app saw the
 * work start; it stands in while the transcript lacks the turn's first record.
 */
export function turnStartTime(items: TranscriptItem[], since: number, now: number): number {
  const turn = currentTurn(items)
  const at = turn.start >= 0 ? Date.parse(items[turn.start].at) : NaN
  if (at <= now && now - at < MAX_TURN) return at
  // The new turn began after the last one ended, so `since` from before that end is stale.
  const ended = turn.start < 0 && turn.endedAt ? Date.parse(turn.endedAt) : NaN
  return ended <= now ? Math.max(since, ended) : since
}

/**
 * The turn the transcript ends with, if it ends with one: its finished line is drawn by the working line at the
 * end of the chat, so the done tick stays where the dots were and turns back into them when work starts again.
 * Items that draw no row of their own (usage, cost, remote, subagent updates, recaps) do not count.
 */
export function endedTurn(items: TranscriptItem[]): Extract<TranscriptItem, { k: 'turn' }> | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.k === 'turn') return it
    if (it.k === 'user' || it.k === 'assistant' || it.k === 'tool' || it.k === 'result' || it.k === 'compact') return null
  }
  return null
}

/** Whether the end of a scrolled box is out of view by more than `slack` pixels (the Latest button). */
export const endOutOfView = (scrollHeight: number, scrollTop: number, clientHeight: number, slack = 40): boolean =>
  scrollHeight - scrollTop - clientHeight >= slack
