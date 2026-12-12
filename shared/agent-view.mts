// How LARP shows a subagent and what it lets me do with one: its state, the line under its title, its nested
// agents, the tab that shows its transcript, and the messages LARP prepares for the session's Claude to pass on.
// Claude Code gives the person no way to reach a subagent from outside its own terminal UI, so a message or a
// stop goes to the session's Claude, which uses SendMessage or TaskStop. Pure, so it is tested without a renderer.
import { isWaitNote } from './background.mts'
import type { TranscriptItem } from './protocol.ts'

/** `waiting`: its run ended, but work it left in the background wakes it again (shared/agent-waits.mts). */
export type AgentInfo = Extract<TranscriptItem, { k: 'agent' }> & { waiting?: boolean }

/** Whether it does nothing itself right now. One that woke up keeps `waiting` until it reports. */
export const isIdle = (info: AgentInfo | undefined): boolean => !!info?.waiting && info.finished

export type AgentStatus = 'running' | 'done' | 'stopped' | 'failed'

/** What the chat knows about the Agent call itself: its result (or the notification that carried it). */
export interface AgentCall {
  result?: { ok: boolean; text: string; at?: string; stopped?: boolean }
  /** A background agent's launch receipt came back: it runs until it reports back. */
  launched?: boolean
}

/** Clock skew allowed between the result of an Agent call and the agent's own records. */
const SLACK_MS = 2000

/**
 * The state a card shows. The call's result ends an agent, unless the agent's own transcript went on after it: a
 * message can resume a finished agent. Without a result the agent's own files say it; without those, a
 * background agent runs until it reports back and a foreground one while its parent works.
 */
export function agentStatus(call: AgentCall, info: AgentInfo | undefined, live: boolean): AgentStatus {
  if (info?.waiting) return 'running'
  if (info?.type === 'Codex' && !info.finished) return 'running'
  const r = call.result
  if (r && info && !info.finished) {
    const at = Date.parse(r.at ?? '')
    const last = Date.parse(info.lastAt ?? '')
    if (Number.isFinite(at) && Number.isFinite(last) && last > at + SLACK_MS) return 'running'
  }
  if (r) return r.stopped || (r.ok && info?.stopped) ? 'stopped' : r.ok ? 'done' : 'failed'
  if (info) return !info.finished ? 'running' : info.stopped ? 'stopped' : 'done'
  return call.launched || live ? 'running' : 'done'
}

/** The first line of a text with its Markdown marks off. */
export function firstLine(t: string): string {
  return (
    t
      .split('\n')
      .map((l) => l.replace(/^\s*(#+|[-*+]|\d+[.)]|>)\s+/, '').replace(/[*_`]+/g, '').trim())
      .find((l) => l) ?? ''
  )
}

/** The one line under a card's title: what it does right now, or how it ended. */
export function agentLine(status: AgentStatus, info: AgentInfo | undefined, result?: { text: string }): string {
  if (status === 'running') return isIdle(info) ? 'Waiting on its background work' : info?.last ?? 'Starting…'
  const said = result ? firstLine(result.text) : ''
  if (status === 'stopped') return said && !/^\[?Request interrupted/i.test(said) ? said : 'Stopped before it finished'
  if (status === 'failed') return said || 'Failed'
  return said || 'Finished'
}

/** "Explore · Sonnet 4.5 · 12 tool calls". */
export function agentMeta(type: string, model: string | null | undefined, tools: number, label: (m: string) => string = (m) => m): string {
  return [type, model ? label(model) : null, tools > 0 ? `${tools} tool call${tools === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ')
}

/** Agents by the agent that started them; the session's own agents under null. Oldest first. */
export function agentChildren(list: Iterable<AgentInfo>): Map<string | null, AgentInfo[]> {
  const out = new Map<string | null, AgentInfo[]>()
  for (const a of list) {
    const k = a.parent ?? null
    out.set(k, [...(out.get(k) ?? []), a])
  }
  for (const l of out.values()) l.sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''))
  return out
}

/** Every agent below `agentId`, nearest first, each with its depth under it (1 for its own). */
export function descendants(children: Map<string | null, AgentInfo[]>, agentId: string): { info: AgentInfo; depth: number }[] {
  const out: { info: AgentInfo; depth: number }[] = []
  const seen = new Set<string>([agentId])
  const walk = (id: string, depth: number): void => {
    for (const c of children.get(id) ?? []) {
      if (seen.has(c.agentId)) continue
      seen.add(c.agentId)
      out.push({ info: c, depth })
      walk(c.agentId, depth + 1)
    }
  }
  walk(agentId, 1)
  return out
}

/** The ids of the agents from the agent itself up to the one the session started, for a trail of where it sits. */
export function ancestry(byId: Map<string, AgentInfo>, agentId: string): string[] {
  const out: string[] = []
  let cur: string | null | undefined = agentId
  while (cur && !out.includes(cur)) {
    out.unshift(cur)
    cur = byId.get(cur)?.parent
  }
  return out
}

// ---- The agent's own tab: `@agent:<session>:<agent id>`.

export const AGENT_TAB = '@agent:'
export const agentTab = (session: string, agentId: string): string => `${AGENT_TAB}${session}:${agentId}`
export const isAgentTab = (id: string | null | undefined): boolean => !!id && id.startsWith(AGENT_TAB)
export function parseAgentTab(id: string): { session: string; agentId: string } | null {
  if (!isAgentTab(id)) return null
  const rest = id.slice(AGENT_TAB.length)
  const i = rest.lastIndexOf(':')
  return i > 0 && i < rest.length - 1 ? { session: rest.slice(0, i), agentId: rest.slice(i + 1) } : null
}
/** The key the transcript store follows a subagent's own transcript by. */
export const agentTranscriptKey = (session: string, agentId: string): string => `${session}/agent/${agentId}`

// ---- What goes to the session's Claude. Only the id travels in a line that may be typed key by key: a title's
// `@` or `/` would open the CLI's completion. Text with a line break goes in as a paste.

const safeId = (id: string): string => id.replace(/[^\w-]/g, '')
const oneLine = (t: string): string => t.replace(/\s+/g, ' ').trim()

const LEAD = 'Pass the message below on to the background agent'

/**
 * The head of a message for an agent, put in front of what I type: Claude passes the rest on with SendMessage.
 * Two lines, so it always goes in as a paste.
 */
export function agentMessageHead(agentId: string, description: string): string {
  const d = oneLine(description)
  return `${LEAD} ${safeId(agentId)}${d ? ` ("${d}")` : ''} with SendMessage, word for word. It is from me and is not a task for you.\n---`
}

/**
 * Whether the composer's quotes hold a message head for an agent with nothing typed under it. Sending that would
 * spend a turn of the session's Claude on an empty message, so the composer does not send it.
 */
export function agentHeadWithoutText(quotes: readonly (string | { text: string; raw?: boolean })[], typed: string): boolean {
  return !typed.trim() && quotes.some((q) => typeof q !== 'string' && !!q.raw && q.text.startsWith(LEAD))
}

/** A message sent with agentMessageHead, read back for the chat: who it went to and what it said. */
export function readAgentMessage(text: string): { agentId: string; description: string; message: string } | null {
  const m = text.match(/^Pass the message below on to the background agent ([\w-]+)(?: \("(.*)"\))? with SendMessage, word for word\. It is from me and is not a task for you\.\n---\n*([\s\S]*)$/)
  return m ? { agentId: m[1], description: m[2] ?? '', message: m[3].trim() } : null
}

/** What the Stop button sends, after I confirm it: one line, the id only. */
export const agentStopRequest = (agentId: string): string =>
  `Stop the background agent ${safeId(agentId)} with TaskStop. This message asks for nothing else.`

/** A stop request read back for the chat. */
export function readAgentStop(text: string): string | null {
  return text.match(/^Stop the background agent ([\w-]+) with TaskStop\. This message asks for nothing else\.$/)?.[1] ?? null
}

/**
 * What the session's transcript says about the Agent call that started an agent: its result, or the notification
 * a background agent reported back with. An agent another agent started has its call in that agent's file: empty.
 */
export function callOf(items: TranscriptItem[], toolUseId: string): AgentCall {
  const out: AgentCall = {}
  if (!toolUseId) return out
  // A resumed agent's notification has the tool use id of the SendMessage call, so the agent's id counts as well.
  let task: string | undefined
  for (const it of items) {
    if (it.k === 'result' && it.id === toolUseId) {
      if (it.bg || /^Async agent launched/.test(it.text)) {
        out.launched = true
        task = it.bg
      } else out.result = { ok: it.ok, text: it.text, at: it.at }
    } else if (it.k === 'user' && it.text.includes('<task-notification>') && (it.text.includes(`<tool-use-id>${toolUseId}</tool-use-id>`) || (task && it.text.includes(`<task-id>${task}</task-id>`)))) {
      // A wait note's result only says that the report is still to come.
      if (isWaitNote(it.text)) continue
      const res = it.text.match(/<result>([\s\S]*?)<\/result>/)?.[1]?.trim()
      if (res != null) out.result = { ok: !/<status>failed/.test(it.text), text: res, at: it.at, ...(/<status>killed/.test(it.text) ? { stopped: true } : {}) }
    }
  }
  return out
}
