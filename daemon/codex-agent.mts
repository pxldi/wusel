import type { ThreadOptions, UserInput } from '@openai/codex-sdk'
import { appendFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { canStartCodexCommand } from '../shared/codex-commands.mts'
import { EventEmitter } from 'node:events'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CodexBackgroundTerminal, CodexDecision, Session, TranscriptItem } from '../shared/protocol.ts'
import type { AgentCli, Launch, Role, SessionProcess } from './agent-cli.mts'
import { STATE } from './state.mts'
import { preview, readLines } from './transcript.mts'
import { appServerRuntime, codexUserBackground, type CodexEvent, type CodexItem, type CodexMcp, type CodexRuntime, type CodexTurn } from './codex-app-server.mts'
import { findVcsRoot } from '../shared/vcs-root.mts'

const transcript = (s: Session): string => join(STATE, `${s.id}.codex.jsonl`)

function parse(line: string): TranscriptItem[] {
  try {
    const item = JSON.parse(line) as TranscriptItem | null
    return item?.k ? [item] : []
  } catch {
    return []
  }
}

async function lastReply(s: Session, raw = 0): Promise<Session['last']> {
  const path = transcript(s)
  const size = await stat(path).then((f) => f.size, () => 0)
  const from = Math.max(0, size - Math.max(raw * 2, 400_000))
  const { lines } = await readLines(path, from)
  const answer = lines.flatMap(parse).findLast((i) => i.k === 'assistant' && i.text.trim())
  return answer?.k === 'assistant' ? { text: raw ? answer.text.slice(0, raw) : preview(answer.text), at: answer.at } : null
}

type Notify = Parameters<Extract<Launch, { open: unknown }>['open']>[1]
type Message = { text: string; images: string[]; queued?: boolean; compact?: boolean; wake?: boolean }
const CHILD_WAKE_MS = 250
type CreateRuntime = (
  env: Record<string, string>, session: Session, role: Role | null,
  subagents: (items: TranscriptItem[], count: number, turns: Record<string, string>) => void,
  background: (terminals: CodexBackgroundTerminal[]) => void, childDone: () => void
) => CodexRuntime | Promise<CodexRuntime>
type PendingApproval = Extract<CodexEvent, { type: 'approval' }>

function connect(s: Session, env: Record<string, string>, notify: Notify, options: ThreadOptions, resumeId: string | null, role: Role | null, createRuntime: CreateRuntime): SessionProcess {
  let thread: CodexTurn | null = null
  let runtime: CodexRuntime | null = null
  const approvals = new Map<string, PendingApproval>()
  const publishApproval = (): void => {
    notify.approval?.(approvals.values().next().value?.approval ?? null)
  }
  const io = new EventEmitter()
  const pending: Message[] = []
  let active: AbortController | null = null
  let wakeTimer: ReturnType<typeof setTimeout> | undefined
  let wakeStopped = false
  // A stopped session remains attached until its active SDK turn has released the thread.
  let exitCode: number | null = null
  let input = ''
  let nativeCommands: CodexBackgroundTerminal[] = []
  let userCommands: CodexBackgroundTerminal[] = []
  const publishBackground = (): void => {
    if (exitCode === null) notify.background?.([...nativeCommands, ...userCommands])
  }
  const commands = codexUserBackground(env, s.dir, (jobs) => {
    userCommands = jobs
    publishBackground()
  })

  const show = (text: string): void => {
    // Agent output is text, including when a client follows it in the terminal.
    const safe = text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
    io.emit('data', safe.replace(/\n/g, '\r\n') + '\r\n')
  }
  const record = (item: TranscriptItem): void => {
    appendFileSync(transcript(s), JSON.stringify(item) + '\n', { mode: 0o600 })
  }

  const userInput = (text: string, images: string[]): UserInput[] => [
    ...(text ? [{ type: 'text' as const, text }] : []),
    ...images.map((path) => ({ type: 'local_image' as const, path }))
  ]
  const recordInput = (id: string, text: string, images: string[], steered = false): void => {
    record({
      k: 'user', id, at: new Date().toISOString(), text, images: images.map((p) => pathToFileURL(p).href),
      ...(steered ? { queued: true } : {})
    })
    show(`› ${text}`)
  }

  const clearWake = (): void => {
    clearTimeout(wakeTimer)
    wakeTimer = undefined
  }

  const childDone = (): void => {
    if (exitCode !== null || wakeStopped || role?.mode === 'plan') return
    // Let Codex deliver its native report and collect completions that arrive together.
    clearWake()
    wakeTimer = setTimeout(() => {
      wakeTimer = undefined
      // A regular turn can consume the native mailbox itself. Never interrupt it or the user's queue.
      if (active || pending.length || exitCode !== null || wakeStopped) return
      pending.push({ text: '', images: [], wake: true })
      void drain()
    }, CHILD_WAKE_MS)
    wakeTimer.unref()
  }

  async function turn(message: Message, signal: AbortSignal): Promise<void> {
    const id = randomUUID()
    const started = Date.now()
    const now = (): string => new Date().toISOString()
    const calls = new Set<string>()
    const repo = await findVcsRoot(s.dir)
    if (exitCode !== null || signal.aborted) return
    const add = (item: CodexItem, complete: boolean): void => {
      const itemId = `${id}:${item.id}`
      if (item.type === 'agent_message' && complete && item.text.trim()) {
        record({ k: 'assistant', id: itemId, at: now(), text: item.text, model: options.model })
        show(item.text)
      }
      if (item.type === 'file_change' && complete) {
        item.changes.forEach((change, index) => {
          const path = resolve(s.dir, change.path)
          const local = repo ? relative(repo.top, path) : null
          const diffPath = local && local !== '..' && !local.startsWith('../') && !local.startsWith('..\\') && !isAbsolute(local) ? local : null
          const changeId = `${itemId}:${index}`
          const tool = change.kind === 'add' ? 'Write' : 'Edit'
          const args = { file_path: path, diff_path: diffPath, patch: change.diff, patch_kind: change.kind }
          record({ k: 'tool', id: changeId, at: now(), name: tool, tool, summary: change.path, args })
          record({ k: 'result', id: changeId, at: now(), ok: item.status === 'completed', text: '' })
        })
        return
      }
      if (item.type !== 'command_execution' && item.type !== 'mcp_tool_call') return
      if (!calls.has(itemId)) {
        const command = item.type === 'command_execution'
        const name = command ? 'Bash' : `mcp__${item.server}__${item.tool}`
        const summary = command ? item.command : item.tool
        const args = command ? { command: item.command }
          : item.arguments && typeof item.arguments === 'object' && !Array.isArray(item.arguments)
            ? item.arguments as Record<string, unknown> : {}
        calls.add(itemId)
        record({ k: 'tool', id: itemId, at: now(), name, tool: name, summary, args })
        show(summary)
      }
      if (complete) {
        const response = item.type === 'mcp_tool_call' ? item.result as {
          structuredContent?: unknown; content?: { type: string; text?: string }[]
        } | undefined : undefined
        const text = item.type === 'command_execution' ? item.aggregated_output
          : item.error?.message ?? (response?.structuredContent != null ? JSON.stringify(response.structuredContent)
            : response?.content?.flatMap((part) => part.text ?? []).join('\n') ?? '')
        record({ k: 'result', id: itemId, at: now(), ok: item.status === 'completed', text: text.slice(-32_000) })
      }
    }
    if (message.queued) record({ k: 'queue', id: `${id}:dequeue`, at: now(), op: 'dequeue' })
    if (!message.compact && !message.wake) recordInput(id, message.text, message.images)
    const content = userInput(message.text, message.images)
    let skipped = false
    try {
      if (!thread) {
        runtime ??= await createRuntime(env, s, role, (items, count, turns) => {
          if (exitCode !== null) return
          items.forEach(record)
          notify.agents?.(count, turns)
        }, (terminals) => {
          nativeCommands = terminals
          publishBackground()
        }, childDone)
        if (signal.aborted) return
        thread = resumeId ? runtime.resumeThread(resumeId, options) : runtime.startThread(options)
      }
      const turnOptions = { signal, model: s.live?.model || undefined, effort: s.live?.effort || undefined, wake: message.wake }
      if (message.compact && !thread.compact) throw new Error('This Codex runtime cannot compact the conversation')
      const { events } = message.compact ? await thread.compact!(turnOptions) : await thread.runStreamed(content, turnOptions)
      let complete = false
      let compacted = false
      for await (const event of events) {
        if (exitCode !== null) return
        if (event.type === 'thread.started') notify.thread(event.thread_id)
        if (event.type === 'thread.settings' && !s.live?.model) {
          notify.live?.({ model: event.model, modelName: event.model, effort: event.effort, context: 0, window: 0 })
        }
        if (event.type === 'context.used') {
          const model = s.live?.model || 'Codex'
          const context = event.context
          if (event.window) {
            notify.live?.({ model, modelName: s.live?.modelName || model, effort: s.live?.effort ?? null, context, window: event.window })
            record({ k: 'usage', id: randomUUID(), at: now(), model, context, parts: event.parts })
          }
        }
        if (event.type === 'context.compacted') {
          compacted = true
          record({ k: 'compact', id: `${id}:compact`, at: now(), text: 'Codex compacted the conversation.' })
        }
        if (event.type === 'approval') {
          approvals.set(event.approval.id, event)
          publishApproval()
        }
        if (event.type === 'approval.resolved' && approvals.delete(event.id)) publishApproval()
        if (event.type === 'item.started' || event.type === 'item.completed') add(event.item, event.type === 'item.completed')
        if (event.type === 'turn.failed') throw new Error(event.error.message)
        if (event.type === 'error') throw new Error(event.message)
        if (event.type === 'turn.skipped') {
          skipped = true
          return
        }
        if (event.type === 'turn.completed' || event.type === 'turn.interrupted') complete = true
        if (event.type === 'turn.completed' && message.compact && !compacted)
          record({ k: 'compact', id: `${id}:compact`, at: now(), text: 'Codex compacted the conversation.' })
      }
      if (!complete && !signal.aborted) throw new Error('The reply stream ended before the turn completed.')
    } catch (error) {
      if (exitCode === null && !signal.aborted) {
        const text = `Codex: ${error instanceof Error ? error.message : String(error)}`
        record({ k: 'assistant', id: `${id}:error`, at: now(), text })
        show(text)
      }
    } finally {
      if (approvals.size) {
        approvals.clear()
        publishApproval()
      }
      if (exitCode === null && !skipped) record({ k: 'turn', id: `${id}:turn`, at: now(), ms: Date.now() - started })
    }
  }

  async function drain(): Promise<void> {
    if (active || exitCode !== null) return
    try {
      for (let message = pending.shift(); message && exitCode === null; message = pending.shift()) {
        active = new AbortController()
        notify.state('working', !!message.wake)
        await turn(message, active.signal)
      }
    } catch (error) {
      show(error instanceof Error ? error.message : String(error))
      exitCode = 1
      commands.close()
    } finally {
      active = null
      if (exitCode !== null) {
        runtime?.close?.()
        io.emit('exit', { exitCode })
      } else notify.state('idle')
    }
  }

  const submit = (text: string, attachments: string[] = []): void => {
    if (exitCode !== null || (!text.trim() && !attachments.length)) return
    wakeStopped = false
    clearWake()
    const message = { text: text.trim(), images: attachments, queued: !!active }
    pending.push(message)
    if (message.queued) record({
      k: 'queue', id: randomUUID(), at: new Date().toISOString(), op: 'enqueue',
      text: message.text, images: message.images.map((p) => pathToFileURL(p).href)
    })
    void drain()
  }
  const sendMessage = async (text: string, images: string[], queue: boolean): Promise<void> => {
    if (exitCode !== null) throw new Error('session is not running')
    const typed = text.trim()
    // Skill mentions are resolved as part of a new turn. Approvals stay with their existing prompt card.
    const steer = !queue && active && !active.signal.aborted && !approvals.size && !/^\$[\w-]+(?:\s|$)/.test(typed)
    if (steer && await thread?.steer?.(userInput(typed, images))) {
      recordInput(randomUUID(), typed, images, true)
      return
    }
    if (exitCode !== null) throw new Error('session is not running')
    submit(typed, images)
  }
  queueMicrotask(() => {
    if (exitCode !== null) return
    show('Codex')
    if (!resumeId && s.prompt) submit(s.prompt)
  })

  const interrupt = (): void => {
    wakeStopped = true
    clearWake()
    active?.abort()
    input = ''
  }
  return {
    onData: (listener) => io.on('data', listener),
    onExit: (listener) => io.on('exit', listener),
    submit,
    sendMessage,
    interrupt,
    async startBackground(command) {
      if (exitCode !== null || !canStartCodexCommand(s, process.platform === 'win32')) throw new Error('This Codex session cannot start background commands.')
      await commands.start(command)
    },
    async stopBackground(itemId, processId) {
      if (exitCode !== null) return false
      return (await commands.stop(itemId, processId)) ?? (await runtime?.stopBackground?.(itemId, processId)) ?? false
    },
    async controlChild(id, turnId, action) {
      return exitCode === null && await runtime?.controlChild?.(id, turnId, action) === true
    },
    compact() {
      if (!s.agentId || active || pending.length || exitCode !== null) return false
      pending.push({ text: '', images: [], compact: true })
      void drain()
      return true
    },
    approve(id: string, decision: CodexDecision) {
      if (id !== approvals.keys().next().value) return false
      const request = approvals.get(id)!
      request.decide(decision)
      approvals.delete(id)
      publishApproval()
      return true
    },
    write(data) {
      if (exitCode !== null) return
      if (data === '\x1b' || data === '\x03') {
        interrupt()
        return
      }
      const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data)
      if (paste) {
        input += paste[1]
        return
      }
      if (data.startsWith('\x1b')) return
      for (const [i, line] of data.split(/\r\n|\r|\n/).entries()) {
        if (i > 0) {
          submit(input)
          input = ''
        }
        for (const ch of line) {
          if (ch === '\x7f' || ch === '\b') input = Array.from(input).slice(0, -1).join('')
          else if (ch >= ' ') input += ch
        }
      }
    },
    resize() {},
    kill() {
      if (exitCode !== null) return
      exitCode = 0
      clearWake()
      commands.close()
      if (pending.length) record({ k: 'queue', id: randomUUID(), at: new Date().toISOString(), op: 'popAll' })
      pending.length = 0
      if (active) active.abort()
      else {
        runtime?.close?.()
        queueMicrotask(() => io.emit('exit', { exitCode: 0 }))
      }
    }
  }
}

export function codexCli(createRuntime: CreateRuntime = (env, _session, _role, subagents, background, childDone) => appServerRuntime(env, undefined, undefined, { subagents, background, childDone })): AgentCli {
  const open = (s: Session, model: string | null, effort: string | null, resumeId: string | null, role: Role | null): Launch => {
    const options: ThreadOptions = {
      workingDirectory: s.dir,
      skipGitRepoCheck: true,
      sandboxMode: 'workspace-write',
      approvalPolicy: 'on-request',
      ...(model ? { model } : {}),
      ...(effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'xhigh' ? { modelReasoningEffort: effort } : {})
    }
    return { open: (env, notify) => connect(s, env, notify, options, resumeId, role, createRuntime) }
  }
  return {
    kind: 'codex',
    async start(s, o) {
      return open(s, o.model ?? s.live?.model ?? null, o.effort ?? s.live?.effort ?? null, null, o.role ?? null)
    },
    async resume(s, role) {
      return s.agentId ? open(s, s.live?.model ?? null, s.live?.effort ?? null, s.agentId, role ?? null) : null
    },
    transcriptPath: transcript,
    parser: () => parse,
    lastReply,
    runningAgents: async () => null,
    followAgents: () => () => {},
    agentFile: () => null,
    readScreen: () => ({ working: null, mode: null, effort: null, prompt: null }),
    readLine: () => ({ live: null, cwd: null }),
    hookFile: (s) => join(STATE, `${s.id}.hooks.jsonl`),
    readHook: () => ({}),
    status: (sig) => sig.pending ? 'attention' : sig.state === 'working' ? 'working' : sig.state === 'idle' ? 'waiting' : null,
    files: (s) => [transcript(s), join(STATE, `${s.id}.status`)]
  }
}
