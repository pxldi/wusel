// Read a known Codex subagent's history for LARP's existing side pane. The
// App Server's parentThreadId must agree with the session transcript.
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Session, TranscriptItem } from '../shared/protocol.ts'
import { withCodexAppServer } from './codex-app-server.mts'
import { STATE } from './state.mts'
import { readLines } from './transcript.mts'

type Subagent = Extract<TranscriptItem, { k: 'agent' }>
type Thread = { id: string; parentThreadId: string | null; updatedAt?: number }
type Turn = { id: string; items: WireItem[]; status: string; startedAt?: number; completedAt?: number; durationMs?: number }
type WireItem = Record<string, unknown> & { id: string; type: string }
type Rpc = { request<T>(method: string, params: object): Promise<T> }
type WithClient = <T>(task: (client: Rpc) => Promise<T>) => Promise<T>

const isThreadId = (id: unknown): id is string => typeof id === 'string'
  && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)
const intervalMs = 2500
const text = (value: unknown): string => typeof value === 'string' ? value : ''
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

function iso(value: unknown, fallback: string, factor = 1): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const date = new Date(value * factor)
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString()
}

function toolRows(
  item: WireItem, id: string, at: string, name: string, args: Record<string, unknown>, result: string
): TranscriptItem[] {
  const summary = name === 'Bash' ? text(args.command) : text(args.file_path) || text(item.tool)
  const running = item.status === 'inProgress'
  const ok = item.status === 'completed' && object(item.result).isError !== true
  return [
    { k: 'tool', id, at, name, tool: name, summary, args },
    ...(!running ? [{ k: 'result' as const, id, at, ok, text: result.slice(-32_000) }] : [])
  ]
}

function rowsOf(leaf: string, turn: Turn, fallback: string): TranscriptItem[] {
  const rows: TranscriptItem[] = []
  for (const item of turn.items) {
    const id = `codex-child:${leaf}:${turn.id}:${item.id}`
    const at = iso(item.startedAtMs ?? item.completedAtMs, iso(turn.startedAt, fallback, 1000))
    switch (item.type) {
      case 'userMessage': {
        const parts = Array.isArray(item.content) ? item.content.map(object) : []
        const message = parts.filter((part) => part.type === 'text').map((part) => text(part.text)).join('\n')
        const images = parts.filter((part) => part.type === 'localImage' && typeof part.path === 'string')
          .map((part) => pathToFileURL(part.path as string).href)
        if (message.trim() || images.length) rows.push({ k: 'user', id, at, text: message, images })
        break
      }
      case 'agentMessage':
        if (text(item.text).trim()) rows.push({ k: 'assistant', id, at, text: text(item.text) })
        break
      case 'commandExecution':
        rows.push(...toolRows(item, id, at, 'Bash', { command: text(item.command) }, text(item.aggregatedOutput)))
        break
      case 'mcpToolCall': {
        const result = object(item.result)
        const output = result.structuredContent !== undefined && result.structuredContent !== null
          ? JSON.stringify(result.structuredContent)
          : Array.isArray(result.content) ? result.content.map((part) => text(object(part).text)).filter(Boolean).join('\n') : ''
        rows.push(...toolRows(item, id, at, `mcp__${text(item.server)}__${text(item.tool)}`,
          object(item.arguments), text(object(item.error).message) || output))
        break
      }
      case 'fileChange':
        if (Array.isArray(item.changes)) item.changes.map(object).forEach((change, i) => {
          if (!text(change.path)) return
          const kind = text(object(change.kind).type)
          const tool = kind === 'add' ? 'Write' : 'Edit'
          rows.push(...toolRows(item, `${id}:${i}`, at, tool, { file_path: text(change.path), patch: text(change.diff), patch_kind: kind }, ''))
        })
        break
      case 'contextCompaction':
        rows.push({ k: 'compact', id, at, text: '' })
        break
    }
  }
  if (turn.status !== 'inProgress' && typeof turn.durationMs === 'number')
    rows.push({ k: 'turn', id: `codex-child:${leaf}:${turn.id}:turn`, at: iso(turn.completedAt, fallback, 1000), ms: turn.durationMs })
  return rows
}

/** Recheck the provider's metadata before reading even one turn of a child. */
export async function readCodexSubagent(client: Rpc, id: string, parentThreadId: string): Promise<TranscriptItem[]> {
  if (!isThreadId(id) || !isThreadId(parentThreadId) || id === parentThreadId) return []
  const { thread } = await client.request<{ thread: Thread }>('thread/read', { threadId: id })
  if (thread.id !== id || thread.parentThreadId !== parentThreadId) return []
  let cursor: string | null = null
  const seen = new Set<string>()
  const items: TranscriptItem[] = []
  do {
    const page: { data: Turn[]; nextCursor: string | null } = await client.request('thread/turns/list', {
      threadId: id, limit: 50, cursor, sortDirection: 'asc', itemsView: 'full'
    })
    for (const turn of page.data) items.push(...rowsOf(id, turn, iso(thread.updatedAt, '', 1000)))
    cursor = page.nextCursor
    if (cursor && seen.has(cursor)) break
    if (cursor) seen.add(cursor)
  } while (cursor)
  return items
}

async function knownSubagent(session: string, id: string): Promise<Subagent | null> {
  const { lines } = await readLines(join(STATE, `${session}.codex.jsonl`)).catch(() => ({ lines: [] as string[] }))
  for (const line of [...lines].reverse()) {
    if (!line.includes(id)) continue
    try {
      const item = JSON.parse(line) as TranscriptItem
      if (item.k === 'agent' && item.agentId === id) return item
    } catch {
      // Skip an incomplete transcript row.
    }
  }
  return null
}

/** Follow only a child already seen in the selected LARP session's transcript. */
export function followCodexSubagent(
  session: Pick<Session, 'id' | 'agentId'>, id: string, onItems: (items: TranscriptItem[]) => void, withClient: WithClient = withCodexAppServer
): () => void {
  if (!isThreadId(id) || !isThreadId(session.id)) return () => {}
  const seen = new Set<string>()
  let settled: string | null = null
  let busy = false
  let stopped = false
  const scan = async (): Promise<void> => {
    if (busy || stopped || !session.agentId || id === session.agentId) return
    busy = true
    try {
      const child = await knownSubagent(session.id, id)
      if (!child || stopped || (child.finished && settled === child.lastAt)) return
      const snapshot = await withClient((client) => readCodexSubagent(client, id, child.parent ?? session.agentId!))
      if (stopped) return
      const fresh = snapshot.filter((item) => {
        const key = `${item.k}:${item.id}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      if (fresh.length) onItems(fresh)
      if (child.finished && snapshot.length) settled = child.lastAt
    } catch {
      // A child can announce itself before Codex has saved its first turn.
    } finally {
      busy = false
    }
  }
  const timer = setInterval(() => void scan(), intervalMs)
  timer.unref()
  void scan()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
