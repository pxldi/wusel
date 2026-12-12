import { tmp } from './isolate.mts'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { once, EventEmitter } from 'node:events'
import { after, test } from 'node:test'
import type { ThreadOptions, TurnOptions, UserInput } from '@openai/codex-sdk'
import type { CodexEvent } from '../daemon/codex-app-server.mts'
import type { CodexDecision, Session } from '../shared/protocol.ts'
import { waiting } from '../shared/queue.mts'
import { codexCli } from '../daemon/codex-agent.mts'
import { STATE } from '../daemon/state.mts'
import { parseLines, readLines } from '../daemon/transcript.mts'
import { rmTmp } from './rm-tmp.mts'

mkdirSync(STATE, { recursive: true })
after(() => rmTmp(tmp))

test('Codex streams a transcript, queues messages with images, interrupts and reopens the same thread', async () => {
  const events = new EventEmitter()
  const turns: UserInput[][] = []
  const threads: { id: string | null; options: ThreadOptions }[] = []
  const threadId = '01900000-0000-7000-8000-000000000001'
  const session: Session = {
    id: 'test-codex', key: null, name: 'Codex test', dir: tmp, prompt: 'First prompt',
    createdAt: new Date().toISOString(), status: 'new', statusAt: null, running: false,
    remote: null, worktree: null, parent: null, agent: 'codex', agentId: null
  }
  const continueFirst = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const picture = join(tmp, 'a picture.png')
  const decision = Promise.withResolvers<CodexDecision>()
  const runtime = (id: string | null, options: ThreadOptions) => {
    threads.push({ id, options })
    return {
      async compact() {
        return { events: (async function* (): AsyncGenerator<CodexEvent> {
          yield { type: 'context.compacted' }
          yield { type: 'turn.completed' }
        })() }
      },
      async runStreamed(input: UserInput[], { signal }: TurnOptions): Promise<{ events: AsyncGenerator<CodexEvent> }> {
        const first = !turns.length
        turns.push(input)
        return {
          events: (async function* () {
            if (input[0]?.type === 'text' && input[0].text === 'Please wait') {
              yield { type: 'turn.started' }
              events.emit('cancellable')
              await once(signal!, 'abort')
              return
            }
            if (first) {
              yield { type: 'thread.started', thread_id: threadId }
              yield { type: 'thread.settings', model: 'gpt-test', effort: 'medium' }
              started.resolve()
              await continueFirst.promise
              yield {
                type: 'approval',
                approval: { id: 'check-1', title: 'Bash command', detail: 'git status', cwd: tmp, reason: null },
                decide: decision.resolve
              }
              await decision.promise
            }
            const command = { id: 'command', type: 'command_execution' as const, command: 'git status', aggregated_output: 'clean' }
            yield { type: 'item.started', item: { ...command, status: 'in_progress' } }
            yield { type: 'item.completed', item: { ...command, status: 'completed' } }
            yield { type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: 'Ready.' } }
            yield { type: 'context.used', context: 120, window: 1000, parts: { input: 80, cacheRead: 10, cacheWrite: 10, output: 20 } }
            yield { type: 'turn.completed', usage: { input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 } }
          })()
        }
      }
    }
  }
  const cli = codexCli(() => ({ startThread: (opts) => runtime(null, opts), resumeThread: runtime }))
  const notify = {
    thread: (id: string) => { session.agentId = id },
    state: (state: string) => { events.emit(state) },
    approval: (value: Session['codexApproval']) => { events.emit('approval', value) },
    live: (info: NonNullable<Session['live']>) => { session.live = info }
  }
  const launch = await cli.start(session, { model: null, effort: null })
  assert.ok('open' in launch)
  const process = launch.open({}, notify)
  await started.promise
  process.write('\x1b[200~Second prompt\nwith two lines\x1b[201~')
  process.write('\r')
  process.submit?.('', [picture])
  const idle = once(events, 'idle')
  const prompt = once(events, 'approval')
  continueFirst.resolve()
  const [approval] = await prompt
  assert.equal(approval.detail, 'git status')
  assert.equal(process.approve?.('stale', 'accept'), false)
  assert.equal(process.approve?.(approval.id, 'accept'), true)
  assert.equal(process.approve?.(approval.id, 'accept'), false)
  assert.equal(await decision.promise, 'accept')
  await idle
  assert.deepEqual(turns, [
    [{ type: 'text', text: 'First prompt' }],
    [{ type: 'text', text: 'Second prompt\nwith two lines' }],
    [{ type: 'local_image', path: picture }]
  ])
  assert.equal(threads[0].options.workingDirectory, tmp)
  assert.equal(threads[0].options.sandboxMode, 'workspace-write')
  assert.equal(threads[0].options.approvalPolicy, 'on-request')
  const path = cli.transcriptPath(session)!
  const history = parseLines((await readLines(path)).lines, cli.parser())
  assert.equal(history.filter((item) => item.k === 'assistant').length, 3)
  assert.equal(history.filter((item) => item.k === 'tool').length, 3)
  assert.equal(history.filter((item) => item.k === 'result' && item.ok).length, 3)
  assert.equal(history.filter((item) => item.k === 'queue').length, 4)
  const secondPrompt = history.findIndex((item) => item.k === 'user' && item.text.startsWith('Second prompt'))
  assert.deepEqual(waiting(history.slice(0, secondPrompt + 1)).map((item) => item.images), [[pathToFileURL(picture).href]])
  assert.deepEqual(waiting(history), [])
  assert.equal((await cli.lastReply(session))?.text, 'Ready.')
  assert.deepEqual(session.live, { model: 'gpt-test', modelName: 'gpt-test', effort: 'medium', context: 120, window: 1000 })
  const compaction = once(events, 'idle')
  assert.equal(process.compact?.(), true)
  assert.equal(process.compact?.(), false)
  await compaction
  const afterCompact = parseLines((await readLines(path)).lines, cli.parser())
  assert.equal(afterCompact.filter((item) => item.k === 'compact').length, 1)
  assert.equal(afterCompact.filter((item) => item.k === 'user').length, 3)
  process.kill()

  const resumed = await cli.resume(session)
  assert.ok(resumed && 'open' in resumed)
  const next = resumed.open({}, notify)
  const finished = once(events, 'idle')
  next.submit?.('After resume')
  await finished
  assert.deepEqual(threads.map((thread) => thread.id), [null, threadId])
  assert.equal(turns.length, 4)

  const beforeInterrupt = once(events, 'cancellable')
  next.submit?.('Please wait')
  await beforeInterrupt
  next.submit?.('After interrupt')
  const afterInterrupt = once(events, 'idle')
  next.interrupt?.()
  await afterInterrupt
  assert.deepEqual(turns.at(-1), [{ type: 'text', text: 'After interrupt' }])
  assert.deepEqual(threads.map((thread) => thread.id), [null, threadId])

  const beforeStop = once(events, 'cancellable')
  next.submit?.('Please wait')
  await beforeStop
  next.submit?.('Discard this')
  const stopped = new Promise((resolve) => next.onExit(resolve))
  next.kill()
  assert.deepEqual(await stopped, { exitCode: 0 })
  const afterStop = parseLines((await readLines(path)).lines, cli.parser())
  const last = afterStop.at(-1)
  assert.ok(last?.k === 'queue' && last.op === 'popAll')
  assert.equal(turns.length, 7)
})

test('Codex steers the active turn and queues only messages that the turn cannot take', async () => {
  const events = new EventEmitter()
  const turns: UserInput[][] = []
  const steering: UserInput[][] = []
  const started = Promise.withResolvers<void>()
  const showApproval = Promise.withResolvers<void>()
  const decision = Promise.withResolvers<CodexDecision>()
  const finish = Promise.withResolvers<void>()
  const picture = join(tmp, 'steering picture.png')
  const session: Session = {
    id: 'test-codex-steer', key: null, name: 'Codex steering test', dir: tmp, prompt: null,
    createdAt: new Date().toISOString(), status: 'new', statusAt: null, running: false,
    remote: null, worktree: null, parent: null, agent: 'codex', agentId: null
  }
  const runtime = {
    async runStreamed(input: UserInput[]): Promise<{ events: AsyncGenerator<CodexEvent> }> {
      turns.push(input)
      const first = turns.length === 1
      return { events: (async function* () {
        if (first) {
          started.resolve()
          await showApproval.promise
          yield {
            type: 'approval',
            approval: { id: 'permission', title: 'Bash command', detail: 'git status', cwd: tmp, reason: null },
            decide: decision.resolve
          }
          await decision.promise
          await finish.promise
        }
        yield { type: 'turn.completed' }
      })() }
    },
    async steer(input: UserInput[]): Promise<boolean> {
      steering.push(input)
      const message = input[0]
      if (message.type !== 'text') throw new Error('test expected text')
      if (message.text === 'Unconfirmed') throw new Error('Unconfirmed delivery')
      return message.text !== 'Turn ended'
    }
  }
  const cli = codexCli(() => ({ startThread: () => runtime, resumeThread: () => runtime }))
  const launch = await cli.start(session, { model: null, effort: null })
  assert.ok('open' in launch)
  const process = launch.open({}, {
    thread: () => {},
    state: (state) => { events.emit(state) },
    approval: (value) => { events.emit('approval', value) }
  })
  const idle = once(events, 'idle')
  await process.sendMessage?.('Start', [], false)
  await started.promise
  await process.sendMessage?.('Steered', [picture], false)
  await process.sendMessage?.('Explicit queue', [], true)
  await process.sendMessage?.('Turn ended', [], false)
  await assert.rejects(process.sendMessage!('Unconfirmed', [], false), /Unconfirmed delivery/)
  const approval = once(events, 'approval')
  showApproval.resolve()
  await approval
  await process.sendMessage?.('Wait for approval', [], false)
  assert.equal(process.approve?.('permission', 'decline'), true)
  finish.resolve()
  await idle
  assert.deepEqual(steering, [
    [{ type: 'text', text: 'Steered' }, { type: 'local_image', path: picture }],
    [{ type: 'text', text: 'Turn ended' }],
    [{ type: 'text', text: 'Unconfirmed' }]
  ])
  assert.deepEqual(turns, ['Start', 'Explicit queue', 'Turn ended', 'Wait for approval'].map((text) => [{ type: 'text', text }]))
  const history = parseLines((await readLines(cli.transcriptPath(session)!)).lines, cli.parser())
  const steered = history.filter((item) => item.k === 'user' && item.queued)
  assert.equal(steered.length, 1)
  assert.ok(steered[0].k === 'user')
  assert.equal(steered[0].text, 'Steered')
  assert.deepEqual(steered[0].images, [pathToFileURL(picture).href])
  assert.deepEqual(waiting(history), [])
  assert.ok(!history.some((item) => 'text' in item && item.text === 'Unconfirmed'))
  process.kill()
})

test('an idle Codex parent coalesces native child wakes and records them without a user prompt', async () => {
  const events = new EventEmitter()
  const turns: Array<{ input: UserInput[]; wake: boolean }> = []
  const states: Array<{ state: string; wake?: boolean }> = []
  const threadId = '01900000-0000-7000-8000-000000000088'
  const session: Session = {
    id: 'test-codex-native-wake', key: null, name: 'Codex test', dir: tmp, prompt: 'First prompt',
    createdAt: new Date().toISOString(), status: 'new', statusAt: null, running: true,
    remote: null, worktree: null, parent: null, agent: 'codex', agentId: null
  }
  const done = Promise.withResolvers<() => void>()
  const proceed = Promise.withResolvers<void>()
  const thread = {
    async runStreamed(input: UserInput[], options: TurnOptions & { wake?: boolean }) {
      turns.push({ input, wake: !!options.wake })
      return { events: (async function* (): AsyncGenerator<CodexEvent> {
        yield { type: 'thread.started', thread_id: threadId }
        if (input.some((part) => part.type === 'text' && part.text === 'User has the turn')) {
          events.emit('held')
          await proceed.promise
        }
        yield { type: 'turn.completed' }
      })() }
    }
  }
  const cli = codexCli((_env, _session, _role, _agents, _background, childDone) => {
    done.resolve(childDone)
    return { startThread: () => thread, resumeThread: () => thread }
  })
  const launch = await cli.start(session, { model: null, effort: null })
  assert.ok('open' in launch)
  const firstIdle = once(events, 'idle')
  const process = launch.open({}, {
    thread: (id) => { session.agentId = id },
    state: (state, wake) => {
      states.push({ state, wake })
      events.emit(state)
    }
  })
  const childDone = await done.promise
  await firstIdle
  const pause = () => new Promise((ok) => setTimeout(ok, 320))
  const woke = once(events, 'idle')
  childDone()
  childDone()
  // Keep the mock process alive until its unref'ed debounce fires.
  await Promise.all([woke, pause()])
  assert.deepEqual(turns, [
    { input: [{ type: 'text', text: 'First prompt' }], wake: false },
    { input: [], wake: true }
  ])
  assert.ok(states.some(({ state, wake }) => state === 'working' && wake))
  const history = parseLines((await readLines(cli.transcriptPath(session)!)).lines, cli.parser())
  assert.equal(history.filter((item) => item.k === 'user').length, 1)
  assert.equal(history.filter((item) => item.k === 'turn').length, 2)

  const held = once(events, 'held')
  process.submit?.('User has the turn')
  await held
  childDone()
  await pause()
  const idle = once(events, 'idle')
  proceed.resolve()
  await idle
  assert.equal(turns.length, 3)

  const nextWake = once(events, 'idle')
  childDone()
  await Promise.all([nextWake, pause()])
  assert.deepEqual(turns.at(-1), { input: [], wake: true })
  assert.equal(turns.length, 4)

  childDone()
  process.interrupt?.()
  childDone()
  await pause()
  assert.equal(turns.length, 4)
  process.kill()
})
