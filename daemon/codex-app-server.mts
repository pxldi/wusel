import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter, on } from 'node:events'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { ThreadOptions, TurnOptions, UserInput } from '@openai/codex-sdk'
import type { AgentInfo, CodexApproval, CodexDecision } from '../shared/protocol.ts'
import { APP_ID } from '../shared/brand.mts'

type RpcId = string | number
type RecordValue = Record<string, unknown>
type Request = { id?: RpcId; method?: string; params?: RecordValue; result?: unknown; error?: { message?: string } }

export type CodexPatch = { path: string; kind: 'add' | 'delete' | 'update'; diff: string }
export type CodexItem =
  | { id: string; type: 'agent_message'; text: string }
  | { id: string; type: 'command_execution'; command: string; aggregated_output: string; status: string }
  | { id: string; type: 'file_change'; changes: CodexPatch[]; status: string }
  | { id: string; type: 'mcp_tool_call'; server: string; tool: string; arguments: unknown; result?: unknown; error?: { message: string }; status: string }
export type CodexEvent =
  | { type: 'thread.started'; thread_id: string }
  | { type: 'turn.started' }
  | { type: 'turn.completed'; usage?: unknown }
  | { type: 'turn.interrupted' }
  | { type: 'turn.failed'; error: { message: string } }
  | { type: 'error'; message: string }
  | { type: 'item.started' | 'item.updated' | 'item.completed'; item: CodexItem }
  | { type: 'approval'; approval: CodexApproval; decide(decision: CodexDecision): void }
  | { type: 'approval.resolved'; id: string }

type TurnSettings = TurnOptions & { model?: string; effort?: string }
export interface CodexTurn {
  runStreamed(input: UserInput[], options: TurnSettings): Promise<{ events: AsyncGenerator<CodexEvent> }>
}
export interface CodexRuntime {
  startThread(options: ThreadOptions): CodexTurn
  resumeThread(id: string, options: ThreadOptions): CodexTurn
  close?(): void
}
export type CodexMcp = { command: string; args: string[]; env: Record<string, string> }

const require = createRequire(import.meta.url)

class AppServer {
  readonly events = new EventEmitter()
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  private sequence = 0
  private child: ReturnType<typeof spawn>
  private failure: Error | null = null

  constructor(env: NodeJS.ProcessEnv) {
    const cli = join(dirname(require.resolve('@openai/codex/package.json')), 'bin', 'codex.js')
    this.child = spawn(process.execPath, [cli, 'app-server', '--listen', 'stdio://'], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    const reader = createInterface({ input: this.child.stdout!, crlfDelay: Infinity })
    reader.on('line', (line) => {
      let rpc: Request
      try {
        rpc = JSON.parse(line) as Request
      } catch {
        return
      }
      if (rpc.method) this.events.emit('message', rpc)
      else if (typeof rpc.id === 'number') {
        const request = this.pending.get(rpc.id)
        this.pending.delete(rpc.id)
        if (rpc.error) request?.reject(new Error(rpc.error.message || 'Codex request failed'))
        else request?.resolve(rpc.result)
      }
    })
    this.child.stdin!.on('error', (error) => this.fail(error))
    this.child.once('error', (error) => this.fail(error))
    this.child.once('close', (code) => this.fail(new Error(`Codex App Server stopped (${code ?? 'signal'})`)))
  }

  private fail(error: Error): void {
    if (this.failure) return
    this.failure = error
    for (const request of this.pending.values()) request.reject(error)
    this.pending.clear()
    this.events.emit('message', { error: { message: error.message } })
  }

  private write(message: object): void {
    this.child.stdin!.write(JSON.stringify(message) + '\n')
  }

  async initialize(): Promise<void> {
    await this.request('initialize', { clientInfo: { name: APP_ID, title: 'LARP', version: '0.1.0' } })
    this.write({ method: 'initialized' })
  }

  request<T>(method: string, params: object): Promise<T> {
    if (this.failure) return Promise.reject(this.failure)
    const id = ++this.sequence
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject })
      this.write({ id, method, params })
    })
  }

  reply(id: RpcId, result: object): void {
    if (!this.failure) this.write({ id, result })
  }

  refuse(id: RpcId): void {
    if (!this.failure) this.write({ id, error: { code: -32601, message: 'LARP does not handle this interactive request' } })
  }

  close(): void {
    this.child.stdin?.end()
    this.child.kill()
  }
}

function itemOf(item: RecordValue): CodexItem | null {
  const id = String(item.id)
  const status = String(item.status)
  switch (item.type) {
    case 'agentMessage':
      return { id, type: 'agent_message', text: String(item.text ?? '') }
    case 'commandExecution':
      return { id, type: 'command_execution', command: String(item.command ?? ''), aggregated_output: String(item.aggregatedOutput ?? ''), status }
    case 'fileChange':
      return { id, type: 'file_change', changes: (item.changes as { path: string; kind: { type: CodexPatch['kind'] }; diff: string }[]).map((change) => ({
        path: change.path, kind: change.kind.type, diff: change.diff
      })), status }
    case 'mcpToolCall':
      return {
        id, type: 'mcp_tool_call', server: String(item.server), tool: String(item.tool),
        arguments: item.arguments, result: item.result, error: item.error as { message: string } | undefined, status
      }
    default:
      return null
  }
}

function approvalOf(rpc: Request, items: Map<string, CodexItem>, id: string): CodexApproval | null {
  const p = rpc.params ?? {}
  const item = items.get(String(p.itemId))
  const reason = typeof p.reason === 'string' ? p.reason : null
  if (rpc.method === 'item/commandExecution/requestApproval') {
    const network = p.networkApprovalContext as { protocol: string; host: string } | undefined
    const detail = network ? `${network.protocol}: ${network.host}`
      : typeof p.command === 'string' ? p.command : item?.type === 'command_execution' ? item.command : ''
    const available = Array.isArray(p.availableDecisions) ? p.availableDecisions : null
    if (!detail || (available && !available.includes('accept'))) return null
    return { id, title: network ? 'Network access' : 'Bash command', detail, cwd: typeof p.cwd === 'string' ? p.cwd : null, reason }
  }
  if (rpc.method === 'mcpServer/elicitation/request' && p.mode === 'form' && typeof p.message === 'string') {
    const schema = p.requestedSchema as { properties?: RecordValue; required?: string[] } | undefined
    if (schema?.required?.length || Object.keys(schema?.properties ?? {}).length) return null
    return { id, title: `MCP · ${String(p.serverName)}`, detail: p.message, cwd: null, reason: null }
  }
  if (rpc.method === 'item/fileChange/requestApproval') {
    const paths = item?.type === 'file_change' ? item.changes.map((change) => change.path) : []
    if (!paths.length && typeof p.grantRoot !== 'string') return null
    return { id, title: 'File changes', detail: paths.join('\n'), cwd: typeof p.grantRoot === 'string' ? p.grantRoot : null, reason }
  }
  return null
}

type ThreadResult = { thread: { id: string } }
type TurnResult = { turn: { id: string; status: string; error?: { message: string } } }

export function appServerRuntime(env: Record<string, string>, mcp?: CodexMcp | null): CodexRuntime {
  const client = new AppServer(env)
  const ready = client.initialize()
  const approvalPrefix = randomUUID()
  const make = (resumeId: string | null, settings: ThreadOptions): CodexTurn => {
    let thread: ThreadResult | null = null
    return {
      async runStreamed(input, options) {
        async function* stream(): AsyncGenerator<CodexEvent> {
          await ready
          if (options.signal?.aborted) return
          if (!thread) {
            const config = mcp ? { mcp_servers: { [APP_ID]: { ...mcp, env: { ...mcp.env, LARP_SESSION: env.LARP_SESSION } } } } : undefined
            thread = await client.request<ThreadResult>(resumeId ? 'thread/resume' : 'thread/start', {
              ...(resumeId ? { threadId: resumeId, excludeTurns: true } : {}),
              cwd: settings.workingDirectory, model: options.model ?? settings.model,
              sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user', config
            })
            yield { type: 'thread.started', thread_id: thread.thread.id }
          }
          if (options.signal?.aborted) return
          const threadId = thread.thread.id
          const messages = on(client.events, 'message')
          const items = new Map<string, CodexItem>()
          let turnId: string | null = null
          const interrupt = (): void => {
            if (turnId) void client.request('turn/interrupt', { threadId, turnId }).catch(() => {})
          }
          options.signal?.addEventListener('abort', interrupt)
          try {
            const active = await client.request<TurnResult>('turn/start', {
              threadId, model: options.model, effort: options.effort ?? settings.modelReasoningEffort,
              input: input.map((message) => message.type === 'text'
                ? { ...message, text_elements: [] }
                : { type: 'localImage', path: message.path })
            })
            turnId = active.turn.id
            if (options.signal?.aborted) interrupt()
            for await (const [rpc] of messages as AsyncIterable<[Request]>) {
              if (rpc.error) throw new Error(rpc.error.message)
              const p = rpc.params ?? {}
              if (p.threadId && p.threadId !== threadId) continue
              if (p.turnId && p.turnId !== turnId) continue
              if (rpc.id !== undefined) {
                const approval = approvalOf(rpc, items, `${approvalPrefix}:${rpc.id}`)
                const id = rpc.id
                const elicitation = rpc.method === 'mcpServer/elicitation/request'
                const decide = (decision: CodexDecision): void => client.reply(id, elicitation
                  ? { action: decision, content: decision === 'accept' ? {} : null, _meta: null }
                  : { decision })
                if (approval && !options.signal?.aborted) {
                  yield { type: 'approval', approval, decide }
                } else if (elicitation || rpc.method === 'item/commandExecution/requestApproval' || rpc.method === 'item/fileChange/requestApproval') {
                  decide('decline')
                } else if (rpc.method === 'item/permissions/requestApproval') {
                  client.reply(id, { permissions: {}, scope: 'turn' })
                } else {
                  client.refuse(id)
                }
                continue
              }
              if (rpc.method === 'serverRequest/resolved') {
                yield { type: 'approval.resolved', id: `${approvalPrefix}:${String(p.requestId)}` }
              } else if (rpc.method === 'item/started' || rpc.method === 'item/completed') {
                const item = itemOf(p.item as RecordValue)
                if (item) {
                  items.set(item.id, item)
                  yield { type: rpc.method === 'item/started' ? 'item.started' : 'item.completed', item }
                }
              } else if (rpc.method === 'turn/completed') {
                const turn = p.turn as TurnResult['turn']
                if (turn.id !== turnId) continue
                if (turn.status === 'failed') yield { type: 'turn.failed', error: turn.error ?? { message: 'Codex turn failed' } }
                else if (turn.status === 'interrupted') yield { type: 'turn.interrupted' }
                else yield { type: 'turn.completed' }
                return
              }
            }
          } finally {
            options.signal?.removeEventListener('abort', interrupt)
            await messages.return?.()
          }
        }
        return { events: stream() }
      }
    }
  }
  return { startThread: (opts) => make(null, opts), resumeThread: make, close: () => client.close() }
}

export async function fetchCodexModels(): Promise<AgentInfo['models']> {
  const client = new AppServer(process.env)
  const timeout = setTimeout(() => client.close(), 5_000)
  try {
    await client.initialize()
    type Model = {
      model: string; displayName: string; isDefault: boolean; defaultReasoningEffort?: string
      supportedReasoningEfforts: { reasoningEffort: string }[]
    }
    const models: AgentInfo['models'] = []
    let cursor: string | null = null
    do {
      const page: { data: Model[]; nextCursor: string | null } = await client.request('model/list', { cursor, limit: 50 })
      models.push(...page.data.map((model) => ({
        id: model.model, name: model.displayName, efforts: model.supportedReasoningEfforts.map((x) => x.reasoningEffort),
        ...(model.defaultReasoningEffort ? { defaultEffort: model.defaultReasoningEffort } : {}), isDefault: model.isDefault
      })))
      cursor = page.nextCursor
    } while (cursor)
    return models
  } finally {
    clearTimeout(timeout)
    client.close()
  }
}
