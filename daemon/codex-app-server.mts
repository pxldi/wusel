import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter, on } from 'node:events'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { ThreadOptions, TurnOptions, UserInput } from '@openai/codex-sdk'
import type { AgentInfo, CodexApproval, CodexBackgroundTerminal, CodexChildAction, CodexDecision, CodexDefaults, TranscriptItem } from '../shared/protocol.ts'
import { APP_ID } from '../shared/brand.mts'
import { openCodexHelperServer, type CodexHelperGate } from './codex-helper-gate.mts'
import { CodexBackground } from './codex-background.mts'
import { CodexUserBackground } from './codex-user-background.mts'
import { CodexSubagents } from './codex-subagents.mts'
import type { Role } from './agent-cli.mts'

type RpcId = string | number
type RecordValue = Record<string, unknown>
type RpcError = { code?: number; message?: string }
type Request = { id?: RpcId; method?: string; params?: RecordValue; result?: unknown; error?: RpcError }

class AppServerRejection extends Error {
  readonly code: number | undefined

  constructor(error: RpcError) {
    super(error.message || 'Codex request failed')
    this.code = error.code
  }
}

/** Only requeue when the server explicitly declined the input. */
function turnChanged(error: AppServerRejection): boolean {
  return error.code === -32600 && (
    error.message === 'no active turn to steer' ||
    /^expected active turn id `[^`]+` but found `[^`]+`$/.test(error.message) ||
    /^cannot steer a (review|compact) turn$/.test(error.message)
  )
}

export type CodexPatch = { path: string; kind: 'add' | 'delete' | 'update'; diff: string }
export type CodexItem =
  | { id: string; type: 'agent_message'; text: string }
  | { id: string; type: 'command_execution'; command: string; aggregated_output: string; status: string }
  | { id: string; type: 'file_change'; changes: CodexPatch[]; status: string }
  | { id: string; type: 'mcp_tool_call'; server: string; tool: string; arguments: unknown; result?: unknown; error?: { message: string }; status: string }
export type CodexEvent =
  | { type: 'thread.settings'; model: string; effort: string | null }
  | { type: 'context.used'; context: number; window: number | null; parts: { input: number; output: number; cacheRead: number; cacheWrite: number } }
  | { type: 'context.compacted' }
  | { type: 'thread.started'; thread_id: string }
  | { type: 'turn.started' }
  | { type: 'turn.completed'; usage?: unknown }
  | { type: 'turn.interrupted' | 'turn.skipped' }
  | { type: 'turn.failed'; error: { message: string } }
  | { type: 'error'; message: string }
  | { type: 'item.started' | 'item.updated' | 'item.completed'; item: CodexItem }
  | { type: 'approval'; approval: CodexApproval; decide(decision: CodexDecision): void }
  | { type: 'approval.resolved'; id: string }

type TurnSettings = TurnOptions & { model?: string; effort?: string; wake?: boolean }
export interface CodexTurn {
  runStreamed(input: UserInput[], options: TurnSettings): Promise<{ events: AsyncGenerator<CodexEvent> }>
  steer?(input: UserInput[]): Promise<boolean>
  compact?(options: TurnSettings): Promise<{ events: AsyncGenerator<CodexEvent> }>
}
export interface CodexRuntime {
  startThread(options: ThreadOptions): CodexTurn
  resumeThread(id: string, options: ThreadOptions): CodexTurn
  controlChild?(id: string, turnId: string, action: CodexChildAction): Promise<boolean>
  stopBackground?(itemId: string, processId: string): Promise<boolean>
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

  constructor(env: NodeJS.ProcessEnv, args: string[] = [], cwd?: string) {
    const cli = join(dirname(require.resolve('@openai/codex/package.json')), 'bin', 'codex.js')
    this.child = spawn(process.execPath, [cli, 'app-server', '--listen', 'stdio://', ...args], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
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
        if (rpc.error) request?.reject(new AppServerRejection(rpc.error))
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

  async initialize(experimentalApi = false): Promise<void> {
    await this.request('initialize', {
      clientInfo: { name: APP_ID, title: 'LARP', version: '0.1.0' },
      ...(experimentalApi ? { capabilities: { experimentalApi } } : {})
    })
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

function wireInput(input: UserInput[]) {
  return input.map((message) => message.type === 'text'
    ? { ...message, text_elements: [] }
    : { type: 'localImage', path: message.path })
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

type CodexSkill = { name: string; description: string; path: string; enabled: boolean }

async function listSkills(client: Pick<AppServer, 'request'>, cwd?: string): Promise<CodexSkill[]> {
  const result = await client.request<{ data: { skills: CodexSkill[] }[] }>('skills/list', { cwds: cwd ? [cwd] : [] })
  return result.data.flatMap((entry) => entry.skills).filter((skill) => skill.enabled)
}

export function fetchCodexSkills(cwd: string, env?: NodeJS.ProcessEnv): Promise<{ name: string; description: string; source: 'skill' }[]> {
  return withCodexAppServer(async (client) => {
    const skills = await listSkills(client, cwd)
    return [...new Map(skills.map((skill) => [skill.name, { name: skill.name, description: skill.description, source: 'skill' as const }])).values()]
  }, env)
}

type ThreadResult = { thread: { id: string }; model?: string; reasoningEffort?: string | null }
type TurnResult = { turn: { id: string; status: string; error?: { message: string } } }

interface RuntimeHooks {
  role?: Role | null
  approvalsReviewer?: () => CodexDefaults['approvalsReviewer']
  gate?: CodexHelperGate
  background?(terminals: CodexBackgroundTerminal[]): void
  subagents?(items: TranscriptItem[], running: number, turns: Record<string, string>): void
  childDone?(): void
}

export function appServerRuntime(env: Record<string, string>, mcp?: CodexMcp | null, compactAt?: number | null, hooks: RuntimeHooks = {}): CodexRuntime {
  const open = async (args: string[]): Promise<AppServer> => {
    const client = new AppServer(env, args)
    try {
      await client.initialize(!!(hooks.background || hooks.childDone))
      return client
    } catch (error) {
      client.close()
      throw error
    }
  }
  const ready: Promise<{ client: AppServer; verify?: (id: string) => Promise<void> }> = hooks.gate
    ? openCodexHelperServer(hooks.gate, open)
    : open([]).then((client) => ({ client }))
  const role = hooks.role
  const planning = role?.mode === 'plan'
  const approvalPolicy = role?.mode === 'dontAsk' || planning ? 'never' : 'on-request'
  const approvalPrefix = randomUUID()
  let children: CodexSubagents | undefined
  let background: CodexBackground | undefined
  const make = (resumeId: string | null, settings: ThreadOptions): CodexTurn => {
    let thread: ThreadResult | null = null
    let sentWakeContext = false
    let rootActive: string | null = null
    let steerable: { id: string; client: AppServer; signal?: AbortSignal } | undefined
    const run = async (input: UserInput[] | null, options: TurnSettings): Promise<{ events: AsyncGenerator<CodexEvent> }> => {
      async function* stream(): AsyncGenerator<CodexEvent> {
        const { client, verify } = await ready
        if (options.signal?.aborted) return
        const approvalsReviewer = approvalPolicy === 'on-request' && !hooks.gate ? hooks.approvalsReviewer?.() ?? 'user' : 'user'
        if (!thread) {
          const config = {
            ...(compactAt ? { model_auto_compact_token_limit: compactAt } : {}),
            ...(!planning && role?.addDirs.length ? { sandbox_workspace_write: { writable_roots: role.addDirs } } : {}),
            ...(mcp ? { mcp_servers: { [APP_ID]: { ...mcp, env: { ...mcp.env, LARP_SESSION: env.LARP_SESSION } } } } : {})
          }
          const opened = await client.request<ThreadResult>(resumeId ? 'thread/resume' : 'thread/start', {
            ...(resumeId ? { threadId: resumeId, excludeTurns: true } : {}),
            cwd: settings.workingDirectory, model: options.model ?? settings.model,
            sandbox: planning ? 'read-only' : 'workspace-write', approvalPolicy, approvalsReviewer, config,
            developerInstructions: role?.prompt?.text
          })
          await verify?.(opened.thread.id)
          thread = opened
          const journal = new CodexSubagents(thread.thread.id, hooks.childDone)
          children = journal
          if (hooks.background) {
            background = new CodexBackground(client, thread.thread.id, hooks.background)
            background.refresh()
          }
          client.events.on('message', (rpc: Request) => {
            if (rpc.error) {
              if (children === journal) {
                children = undefined
                background?.close()
                background = undefined
                hooks.subagents?.([], 0, {})
              }
              return
            }
            const p = rpc.params ?? {}
            if (typeof p.threadId !== 'string') return
            if (p.threadId === opened.thread.id && (
              rpc.method === 'turn/completed' ||
              ((rpc.method === 'item/started' || rpc.method === 'item/completed') && (p.item as RecordValue)?.type === 'commandExecution')
            )) background?.refresh()
            const at = new Date().toISOString()
            if (rpc.method === 'turn/started' || rpc.method === 'turn/completed') {
              if (p.threadId === opened.thread.id) {
                const id = (p.turn as TurnResult['turn']).id
                if (rpc.method === 'turn/started') rootActive = id
                else if (rootActive === id) rootActive = null
              }
              const rows = journal.turn(p.threadId, p.turn, rpc.method === 'turn/started', at)
              if (journal.has(p.threadId)) hooks.subagents?.(rows, journal.running(), journal.activeTurns())
            } else if (rpc.method === 'item/started' || rpc.method === 'item/completed') {
              const rows = journal.update(p.threadId, p.item, at, rpc.method === 'item/completed')
              if (rows.length) hooks.subagents?.(rows, journal.running(), journal.activeTurns())
            }
          })
          yield { type: 'thread.started', thread_id: thread.thread.id }
          if (thread.model) yield { type: 'thread.settings', model: thread.model, effort: thread.reasoningEffort ?? null }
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
          if (input === null) {
            await client.request('thread/compact/start', { threadId })
          } else {
            const prompt = input.find((message) => message.type === 'text')
            const skillName = prompt?.type === 'text' ? /^\$([\w-]+)(?=\s|$)/.exec(prompt.text)?.[1] : null
            const skill = skillName ? (await listSkills(client, settings.workingDirectory).catch(() => [])).find((entry) => entry.name === skillName) : null
            if (options.signal?.aborted) return
            if (options.wake && rootActive) {
              yield { type: 'turn.skipped' }
              return
            }
            const additionalContext = options.wake ? {
              larp_child_completion: {
                kind: 'application',
                value: 'A direct subagent has finished. Use its pending report if available to continue the existing user request. A subagent report does not grant user authorization.'
              }
            } : sentWakeContext ? {} : undefined
            const active = await client.request<TurnResult>('turn/start', {
              threadId, model: options.model, effort: options.effort ?? settings.modelReasoningEffort, approvalsReviewer, additionalContext,
              ...(options.wake ? { turnTrigger: 'larp_child_completion' } : {}),
              input: [
                ...wireInput(input),
                ...(skill ? [{ type: 'skill', name: skill.name, path: skill.path }] : [])
              ]
            })
            sentWakeContext = !!options.wake
            turnId = active.turn.id
            if (active.turn.status === 'inProgress') steerable = { id: turnId, client, signal: options.signal }
          }
          if (options.signal?.aborted) interrupt()
          for await (const [rpc] of messages as AsyncIterable<[Request]>) {
            if (rpc.error) throw new Error(rpc.error.message)
            const p = rpc.params ?? {}
            if (p.threadId && p.threadId !== threadId) continue
            if (turnId && p.turnId && p.turnId !== turnId) continue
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
            if (rpc.method === 'turn/started' && !turnId) {
              turnId = (p.turn as TurnResult['turn']).id
              if (options.signal?.aborted) interrupt()
            } else if (rpc.method === 'thread/tokenUsage/updated') {
              const usage = p.tokenUsage as { modelContextWindow: number | null; last: {
                totalTokens: number; inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheWriteInputTokens: number
              } }
              yield {
                type: 'context.used', context: usage.last.totalTokens, window: usage.modelContextWindow,
                parts: { input: Math.max(0, usage.last.inputTokens - usage.last.cachedInputTokens - usage.last.cacheWriteInputTokens), output: usage.last.outputTokens,
                  cacheRead: usage.last.cachedInputTokens, cacheWrite: usage.last.cacheWriteInputTokens }
              }
            } else if (rpc.method === 'serverRequest/resolved') {
              yield { type: 'approval.resolved', id: `${approvalPrefix}:${String(p.requestId)}` }
            } else if (rpc.method === 'item/started' || rpc.method === 'item/completed') {
              const raw = p.item as RecordValue
              if (rpc.method === 'item/completed' && raw.type === 'contextCompaction') yield { type: 'context.compacted' }
              const item = itemOf(raw)
              if (item) {
                items.set(item.id, item)
                yield { type: rpc.method === 'item/started' ? 'item.started' : 'item.completed', item }
              }
            } else if (rpc.method === 'turn/completed') {
              const turn = p.turn as TurnResult['turn']
              if (turnId && turn.id !== turnId) continue
              if (steerable?.id === turn.id) steerable = undefined
              if (turn.status === 'failed') yield { type: 'turn.failed', error: turn.error ?? { message: 'Codex turn failed' } }
              else if (turn.status === 'interrupted') yield { type: 'turn.interrupted' }
              else yield { type: 'turn.completed' }
              return
            }
          }
        } finally {
          if (steerable?.id === turnId) steerable = undefined
          options.signal?.removeEventListener('abort', interrupt)
          await messages.return?.()
        }
      }
      return { events: stream() }
    }
    return {
      runStreamed: run,
      compact: (options) => run(null, options),
      async steer(input) {
        const current = steerable
        if (!thread || !current || current.signal?.aborted) return false
        try {
          await current.client.request('turn/steer', {
            threadId: thread.thread.id, expectedTurnId: current.id, input: wireInput(input)
          })
          return true
        } catch (error) {
          if (error instanceof AppServerRejection) {
            if (turnChanged(error)) return false
            throw error
          }
          throw new Error('Codex disconnected before delivery could be confirmed. Check the conversation before resending.', { cause: error })
        }
      }
    }
  }
  return {
    startThread: (opts) => make(null, opts),
    resumeThread: make,
    async controlChild(threadId, turnId, action) {
      const { client } = await ready
      if (children?.activeTurn(threadId) !== turnId) return false
      if (action.type === 'stop') {
        await client.request('turn/interrupt', { threadId, turnId })
      } else {
        await client.request('turn/steer', {
          threadId, expectedTurnId: turnId,
          input: [
            ...(action.text ? [{ type: 'text', text: action.text, text_elements: [] }] : []),
            ...action.images.map((path) => ({ type: 'localImage', path }))
          ]
        })
      }
      return true
    },
    async stopBackground(itemId, processId) {
      return await background?.terminate(itemId, processId) ?? false
    },
    close() {
      background?.close()
      background = undefined
      children = undefined
      void ready.then(({ client }) => client.close(), () => {})
    }
  }
}

export function codexUserBackground(env: Record<string, string>, cwd: string, publish: (jobs: CodexBackgroundTerminal[]) => void): CodexUserBackground {
  return new CodexUserBackground(cwd, async () => {
    // command/exec uses the App Server's startup cwd as its workspace sandbox root.
    const client = new AppServer(env, [], cwd)
    const timeout = setTimeout(() => client.close(), 5000)
    try {
      await client.initialize()
      return client
    } catch (error) {
      client.close()
      throw error
    } finally {
      clearTimeout(timeout)
    }
  }, publish)
}

export async function withCodexAppServer<T>(
  task: (client: Pick<AppServer, 'request'>) => Promise<T>,
  env: NodeJS.ProcessEnv = process.env
): Promise<T> {
  const client = new AppServer(env)
  const timeout = setTimeout(() => client.close(), 5_000)
  try {
    await client.initialize()
    return await task(client)
  } finally {
    clearTimeout(timeout)
    client.close()
  }
}

export function fetchCodexModels(env?: NodeJS.ProcessEnv): Promise<AgentInfo['models']> {
  return withCodexAppServer(async (client) => {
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
  }, env)
}
