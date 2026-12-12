// A session's subagents in the renderer: their latest items from the session's transcript, opening one's own
// transcript in the side panel or a tab, and the two things LARP can ask of one through the session's Claude.
import { usePref } from './prefs'
import { actedWithin } from './zen.mts'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { agentChildren, agentMessageHead, agentStopRequest, agentTab, type AgentInfo } from '../../../../shared/agent-view.mts'
import { agentWaits, withWait } from '../../../../shared/agent-waits.mts'
import { modalUp, readScreen } from '../../../../shared/screen.mts'
import { addQuote } from './quotes'
import { setSide } from './sidepanel'
import { screen, submit } from './terms'
import { useTranscript } from './transcripts'

/** The session's subagents by agent id, from the `agent` items its transcript carries. */
export function useAgents(session: string): Map<string, AgentInfo> {
  const items = useTranscript(session)
  return useMemo(() => {
    const m = new Map<string, AgentInfo>()
    const waits = agentWaits(items)
    for (const it of items) if (it.k === 'agent') m.set(it.agentId, withWait(it, waits.get(it.agentId)))
    return m
  }, [items])
}

/** The same, by the agent that started them (null: the session itself). */
export function useAgentChildren(session: string): Map<string | null, AgentInfo[]> {
  const byId = useAgents(session)
  return useMemo(() => agentChildren(byId.values()), [byId])
}

/** Show an agent's own transcript in the session's side panel. */
export function openAgent(session: string, agentId: string): void {
  setSide(session, () => ({ open: true, tab: 'agent', agent: { id: agentId, at: Date.now() } }))
  dispatchEvent(new CustomEvent('larp:side-show', { detail: session }))
}

/** Show a tab in the layout (App listens): an agent's tab, or the session itself. */
export function showTab(id: string): void {
  dispatchEvent(new CustomEvent('larp:show-tab', { detail: id }))
}

/** Show an agent's own transcript in a tab of its own. */
export function openAgentTab(session: string, agentId: string): void {
  showTab(agentTab(session, agentId))
}

/**
 * Start a message to an agent: a chip in the session's composer says whom it is for, and I type the message
 * under it. The composer sends it directly to the active Codex turn or asks Claude to pass it on.
 */
export function messageAgent(session: string, info: Pick<AgentInfo, 'agentId' | 'description'>, opts: { showSession?: boolean; codexTurn?: string } = {}): void {
  if (opts.showSession) showTab(session)
  const codexChild = opts.codexTurn ? { id: info.agentId, turnId: opts.codexTurn } : undefined
  addQuote(session, codexChild ? `Codex agent ${info.agentId}` : agentMessageHead(info.agentId, info.description), {
    codexChild,
    raw: true,
    label: `To ${info.description || 'the agent'}`,
    // One recipient at a time: a second Message click replaces the chip of the first.
    replace: (q) => !!q.codexChild || (!!q.raw && q.text.startsWith('Pass the message below on to the background agent'))
  })
}

/** Whether the session's terminal shows a question or permission prompt: typed text would land in it. */
export function promptUp(session: string): boolean {
  const lines = screen(session)
  return !lines.length || modalUp(readScreen(lines))
}

// Stops asked for, by session and agent: the button waits for the transcript instead of asking twice.
const asked = new Map<string, number>()
const askedSubs = new Set<() => void>()
const STOP_WAIT = 60_000

/** Send the stop request for an agent, after I confirmed it. False when a prompt in the session is up. */
export function stopAgent(session: string, agentId: string): boolean {
  if (promptUp(session)) return false
  asked.set(`${session}:${agentId}`, Date.now())
  for (const f of askedSubs) f()
  void submit(session, agentStopRequest(agentId), [])
  return true
}

/** Whether a stop for this agent went out in the last minute. */
export function useStopAsked(session: string, agentId: string): boolean {
  const key = `${session}:${agentId}`
  const at = useSyncExternalStore(
    (f) => {
      askedSubs.add(f)
      return () => askedSubs.delete(f)
    },
    () => asked.get(key) ?? 0
  )
  const [, tick] = useState(0)
  const left = at ? STOP_WAIT - (Date.now() - at) : 0
  useEffect(() => {
    if (left <= 0) return
    const t = setTimeout(() => tick((n) => n + 1), left)
    return () => clearTimeout(t)
  }, [left])
  return left > 0
}

/** A clock that ticks once a second while `on`. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [on])
  return now
}

// ---- Calm: in zen nothing moves on its own; motion that follows my own click may still run (lib/zen.mts).

/** Whether zen mode is on. */
export const useZen = (): boolean => usePref('zen')

/** Whether I pressed something just now: a change that follows my own click may animate in zen. */
export const actedJustNow = (): boolean => actedWithin(performance.now())
