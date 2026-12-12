// One subagent's whole transcript, in the side panel's agent tab or in a tab of its own (`@agent:<session>:<id>`).
// Message and Stop use the active Codex turn or ask the session's Claude to act on its subagent.
// The chat follows the subagent's own transcript while it runs.
import { AppWindow, MessageSquare, PanelRight, Square } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { Session } from '../../../../shared/protocol'
import { agentMeta, agentStatus, agentStopRequest, agentTranscriptKey, ancestry, callOf, type AgentInfo } from '../../../../shared/agent-view.mts'
import { agentOf } from '../../../../shared/agent-kind.mts'
import { messageAgent, openAgent, openAgentTab, promptUp, showTab, stopAgent, useAgents, useStopAsked } from '@/lib/agents'
import { useTranscript } from '@/lib/transcripts'
import { AgentClock, AgentMark } from './AgentCard'
import { ChatView } from './ChatView'
import { modelLabel } from './ComposerMenus'

const label = (m: string): string => (m.startsWith('claude-') ? modelLabel(m) : m)

function StopAgent({ s, info, codex, turnId }: { s: Session; info: AgentInfo; codex: boolean; turnId?: string }) {
  const [open, setOpen] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [stopping, setStopping] = useState(false)
  const asked = useStopAsked(s.id, info.agentId)
  const stop = (): void => {
    if (!codex) {
      if (stopAgent(s.id, info.agentId)) setOpen(false)
      else setBlocked(true)
    } else if (turnId && !stopping) {
      setStopping(true)
      void window.larp.controlCodexChild(s.id, info.agentId, turnId, { type: 'stop' }).then(() => setOpen(false)).catch((error: Error) => {
        setStopping(false)
        toast.error('Could not stop the Codex agent', { description: error.message })
      })
    }
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o && !codex) setBlocked(promptUp(s.id))
      }}
    >
      <Popover.Trigger
        data-agent-stop
        disabled={codex ? !turnId || stopping : asked}
        className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium text-fg-2 transition-colors hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:text-fg-3 data-[state=open]:bg-surface-2"
      >
        <Square size={10} fill="currentColor" />
        {codex ? stopping ? 'Stopping…' : 'Stop' : asked ? 'Stop asked' : 'Stop'}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-agent-stop-confirm
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="ad-pop z-50 w-[300px] p-3.5 text-[12.5px] outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <div className="font-medium text-fg">Stop “{info.description || info.type}”?</div>
          {codex ? (
            <p className="mt-1 text-fg-2">This interrupts the agent’s active turn and keeps its work so far.</p>
          ) : (
            <>
              <p className="mt-1 text-fg-2">LARP sends this to {s.name}. Its Claude stops the agent with TaskStop:</p>
              <pre className="mt-2 rounded-md bg-surface-2 px-2 py-1.5 font-mono text-[11px] leading-[1.45] break-words whitespace-pre-wrap text-fg-2">{agentStopRequest(info.agentId)}</pre>
              <p className="mt-2 text-[11.5px] text-fg-3">What it did so far stays. A later message to it carries on.</p>
            </>
          )}
          {blocked && <p className="mt-2 text-[11.5px] text-[var(--warn-text)]">{s.name} waits on a question or permission. Answer it first.</p>}
          <div className="mt-3 flex justify-end gap-1.5">
            <Popover.Close className="h-7 rounded-lg px-2.5 text-[12px] font-medium text-fg-2 transition-colors hover:bg-surface-2 hover:text-fg">Cancel</Popover.Close>
            <button
              data-agent-stop-send
              disabled={codex ? !turnId || stopping : blocked}
              onClick={stop}
              className="h-7 rounded-lg bg-[var(--bad)] px-2.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {codex ? 'Stop agent' : 'Send stop request'}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** The trail from the session's own agent down to this one; each step opens that agent. */
function Trail({ sid, byId, agentId, where }: { sid: string; byId: Map<string, AgentInfo>; agentId: string; where: 'side' | 'tab' }) {
  const path = ancestry(byId, agentId)
  if (path.length < 2) return null
  return (
    <div data-agent-trail className="mb-1 flex min-w-0 items-center gap-1 text-[11.5px] text-fg-3">
      {path.slice(0, -1).map((id) => (
        <span key={id} className="flex min-w-0 items-center gap-1">
          <button
            onClick={() => (where === 'side' ? openAgent(sid, id) : openAgentTab(sid, id))}
            className="min-w-0 truncate transition-colors hover:text-fg-2"
          >
            {byId.get(id)?.description || 'Agent'}
          </button>
          <span aria-hidden>/</span>
        </span>
      ))}
    </div>
  )
}

const ACTION = 'flex h-7 min-w-0 items-center gap-1.5 truncate rounded-lg px-2 text-[12px] font-medium text-fg-2 transition-colors hover:bg-surface-2 hover:text-fg'

export function AgentView({ s, agentId, where }: { s: Session; agentId: string; where: 'side' | 'tab' }) {
  const sid = s.id
  const byId = useAgents(sid)
  const info = byId.get(agentId)
  const items = useTranscript(sid)
  const call = useMemo(() => callOf(items, info?.toolUseId ?? ''), [items, info?.toolUseId])
  const status = agentStatus(call, info, false)
  const running = status === 'running'
  const key = agentTranscriptKey(sid, agentId)
  const own = useTranscript(key)
  // Its task: the first message in its file, from whoever started it.
  const task = useMemo(() => {
    const first = own.find((it) => it.k === 'user')
    return first && first.k === 'user' ? first.text : null
  }, [own])
  const byTool = useMemo(() => new Map([...byId.values()].map((a) => [a.toolUseId, a])), [byId])
  const parent = info?.parent ? byId.get(info.parent) : undefined
  const provider = agentOf(s)
  const codex = provider === 'codex'
  const canClaude = s.running && provider === 'claude'
  const turnId = codex && s.running ? s.codexChildTurns?.[agentId] : undefined
  if (!info)
    return (
      <div data-agent-view={agentId} className="grid h-full place-items-center p-6 text-center text-[12.5px] text-fg-3">
        {items.length ? 'This agent is not in the session any more.' : 'Loading…'}
      </div>
    )
  return (
    <div data-agent-view={agentId} data-agent-state={status} className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-line px-3.5 pt-2.5 pb-2">
        <Trail sid={sid} byId={byId} agentId={agentId} where={where} />
        <div className="flex items-center gap-2">
          <AgentMark status={status} quiet={running && info.background} />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">{info.description || 'Subagent'}</span>
          <AgentClock from={info.startedAt} to={info.lastAt} running={running} />
        </div>
        <div className="mt-0.5 truncate pl-[22px] text-[11.5px] text-fg-3">{agentMeta(info.type, info.model, info.tools, label)}</div>
        <div className="mt-2 flex items-center gap-0.5 pl-[16px]">
          {(codex || canClaude) && (
            <button
              data-agent-message
              disabled={codex && !turnId}
              onClick={() => messageAgent(sid, info, { showSession: where === 'tab', codexTurn: turnId })}
              className={`${ACTION} disabled:pointer-events-none disabled:text-fg-3`}
            >
              <MessageSquare size={12} />
              Message
            </button>
          )}
          {(codex || (canClaude && running)) && <StopAgent key={turnId ?? 'idle'} s={s} info={info} codex={codex} turnId={turnId} />}
          <span className="flex-1" />
          {where === 'side' ? (
            <button data-agent-totab onClick={() => openAgentTab(sid, agentId)} className={ACTION}>
              <AppWindow size={12} />
              Open as tab
            </button>
          ) : (
            <button
              data-agent-toside
              onClick={() => {
                showTab(sid)
                openAgent(sid, agentId)
              }}
              className={ACTION}
            >
              <PanelRight size={12} />
              Show next to {s.name}
            </button>
          )}
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <ChatView
          id={key}
          working={running}
          brief={task ? { text: task, lead: parent ? parent.description || 'its parent agent' : s.name, onLead: parent ? () => (where === 'side' ? openAgent(sid, parent.agentId) : openAgentTab(sid, parent.agentId)) : undefined } : null}
          agentInfos={byTool}
          agentSession={sid}
        />
      </div>
    </div>
  )
}

/** The side panel's agent tab. */
export function AgentSideTab({ s, state }: { s: Session; state: { agent?: { id: string } | null } }) {
  const id = state.agent?.id
  if (!id) return null
  return <AgentView key={id} s={s} agentId={id} where="side" />
}

/** The agent tab's label in the panel's strip: what the agent is for. */
export function AgentTabLabel({ s, state }: { s: Session; state: { agent?: { id: string } | null } }) {
  const info = useAgents(s.id).get(state.agent?.id ?? '')
  return <>{info?.description || 'Agent'}</>
}
