// Translate Codex's subagent events into the same transcript rows LARP already
// uses for agent cards. The journal only tracks descendants of its own thread.
import { activity } from '../shared/tool-phrases.mts'
import type { TranscriptItem } from '../shared/protocol.ts'

type AgentItem = Extract<TranscriptItem, { k: 'agent' }>
type AgentState = 'pendingInit' | 'running' | 'interrupted' | 'completed' | 'errored' | 'shutdown' | 'notFound'
type Update = { id: string; parent: string; create: boolean; model?: string; description?: string; state?: AgentState; message?: string; addTool?: boolean; finishedTurn?: string }
type Tracked = { row: AgentItem; state: AgentState | undefined }

const active = new Set<AgentState>(['pendingInit', 'running'])
const states = new Set<AgentState>([...active, 'interrupted', 'completed', 'errored', 'shutdown', 'notFound'])
const isAgentState = (value: unknown): value is AgentState => states.has(value as AgentState)
const isChildId = (id: unknown): id is string => typeof id === 'string'
  && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)
const short = (value: unknown, length = 200): string | undefined =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, length) || undefined : undefined

function agentUpdates(threadId: string, value: Record<string, unknown>): Update[] {
  if (value.type === 'subAgentActivity' && isChildId(value.agentThreadId)) {
    const id = value.agentThreadId
    switch (value.kind) {
      case 'started':
        return [{ id, parent: threadId, create: true, model: short(value.model), state: 'running' }]
      case 'completed': {
        const finishedTurn = typeof value.id === 'string' ? /^subagent-completed-(.+)$/.exec(value.id)?.[1] : undefined
        return [{ id, parent: threadId, create: false, state: 'completed', ...(isChildId(finishedTurn) ? { finishedTurn } : {}) }]
      }
      case 'interrupted':
        return [{ id, parent: threadId, create: false, state: 'interrupted' }]
      default:
        return []
    }
  }
  if (value.type !== 'collabAgentToolCall' || value.senderThreadId !== threadId) return []
  const create = value.tool === 'spawnAgent'
  const ids = Array.isArray(value.receiverThreadIds) ? value.receiverThreadIds.filter(isChildId) : []
  const details = value.agentsStates && typeof value.agentsStates === 'object'
    ? value.agentsStates as Record<string, { status?: unknown; message?: unknown }>
    : {}
  return [...new Set([...ids, ...Object.keys(details).filter(isChildId)])].map((id) => {
    const info = Object.hasOwn(details, id) ? details[id] : undefined
    return {
      id, parent: threadId, create, model: create ? short(value.model) : undefined,
      description: create ? short(value.prompt) : undefined,
      state: isAgentState(info?.status) ? info.status : undefined,
      message: short(info?.message)
    }
  })
}

export class CodexSubagents {
  private readonly root: string
  private readonly agents = new Map<string, Tracked>()
  private readonly turns = new Map<string, { id: string; state: AgentState }>()

  private readonly childDone?: () => void

  constructor(root: string, childDone?: () => void) {
    this.root = root
    this.childDone = childDone
  }

  has(id: string): boolean {
    return this.agents.has(id)
  }

  running(): number {
    return [...this.agents.values()].filter(({ row }) => !row.finished).length
  }

  activeTurns(): Record<string, string> {
    return Object.fromEntries([...this.turns].flatMap(([id, turn]) =>
      this.has(id) && turn.state === 'running' ? [[id, turn.id]] : []))
  }

  activeTurn(id: string): string | undefined {
    const turn = this.turns.get(id)
    return this.has(id) && turn?.state === 'running' ? turn.id : undefined
  }

  turn(threadId: string, value: unknown, started: boolean, at: string): TranscriptItem[] {
    if (threadId === this.root || !isChildId(threadId) || !value || typeof value !== 'object') return []
    const { id, status } = value as { id?: unknown; status?: unknown }
    if (!isChildId(id)) return []
    const previous = this.turns.get(threadId)
    if (started ? previous?.id === id : previous?.id !== id || previous.state !== 'running') return []
    if (!started && status !== 'interrupted' && status !== 'failed' && status !== 'completed') return []
    // A native child can send its start notification before its parent's spawn receipt.
    // Its turn grants no access until the receipt establishes the child in this journal.
    const state = started ? 'running' : status === 'interrupted' ? 'interrupted' : status === 'failed' ? 'errored' : 'completed'
    this.turns.set(threadId, { id, state })
    const tracked = this.agents.get(threadId)
    if (!tracked) return []
    return this.apply([{ id: threadId, parent: tracked.row.parent ?? this.root, create: false, ...(started ? { message: 'Working…' } : {}) }], at)
  }

  update(threadId: string, value: unknown, at: string, completed = false): TranscriptItem[] {
    if ((threadId !== this.root && !this.has(threadId)) || !value || typeof value !== 'object') return []
    const item = value as Record<string, unknown>
    const updates = agentUpdates(threadId, item).filter(({ id }) => id !== threadId)
    const row = this.agents.get(threadId)?.row
    if (row && this.activeTurn(threadId)) {
      const command = item.type === 'commandExecution'
      const message = command ? activity('Bash', { command: item.command }, !completed)
        : completed && item.type === 'agentMessage' ? short(item.text, 120) : undefined
      if (message) updates.push({ id: threadId, parent: row.parent ?? this.root, create: false, message, addTool: command && !completed })
    }
    return this.apply(updates, at)
  }

  private apply(updates: Update[], at: string): TranscriptItem[] {
    const out: TranscriptItem[] = []
    for (const update of updates) {
      if (update.id === this.root) continue
      const tracked = this.agents.get(update.id)
      if (!tracked && !update.create) continue
      const previous = tracked?.row
      // An interaction from another agent may update a card, but it doesn't
      // change which agent originally started it.
      const parent = previous ? previous.parent : update.parent === this.root ? null : update.parent
      const description = update.description ?? previous?.description ?? 'Subagent'
      const turn = this.turns.get(update.id)
      if (update.finishedTurn && turn && update.finishedTurn !== turn.id) continue
      // The parent-side completion can arrive before the child-side turn/completed.
      if (update.finishedTurn && turn?.state === 'running') turn.state = 'completed'
      const state = turn?.state ?? update.state ?? tracked?.state
      const finished = state !== undefined && !active.has(state)
      const stopped = state === 'interrupted' || state === 'shutdown'
      const model = update.model ?? previous?.model ?? null
      const tools = (previous?.tools ?? 0) + (update.addTool ? 1 : 0)
      const last = update.message ?? previous?.last ?? (state === 'running' ? 'Working…' : null)
      if (previous && state === tracked?.state && description === previous.description && model === previous.model
        && last === previous.last && tools === previous.tools) continue
      const toolUseId = `codex-agent-tool:${update.id}`
      const row: AgentItem = {
        k: 'agent', id: `agent:${update.id}`, at, agentId: update.id, toolUseId,
        type: 'Codex', model, description, parent, background: true, finished, stopped,
        tools, last, startedAt: previous?.startedAt ?? at, lastAt: at
      }
      this.agents.set(update.id, { row, state })
      if (parent === null && (state === 'completed' || state === 'errored')
        && (previous ? !previous.finished : !!turn)) this.childDone?.()
      if (!previous) out.push({
        k: 'tool', id: toolUseId, at, name: 'Agent', tool: 'Agent', summary: description,
        args: { description, subagent_type: 'Codex' }
      })
      out.push(row)
      if (finished) out.push({
        k: 'result', id: toolUseId, at, ok: state === 'completed' || stopped, text: update.message ?? ''
      })
    }
    return out
  }
}
