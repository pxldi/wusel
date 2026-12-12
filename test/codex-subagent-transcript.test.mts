import { tmp } from './isolate.mts'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { TranscriptItem } from '../shared/protocol.ts'
import { followCodexSubagent, readCodexSubagent } from '../daemon/codex-subagent-transcript.mts'
import { STATE } from '../daemon/state.mts'
import { rmTmp } from './rm-tmp.mts'

after(() => rmTmp(tmp))

const root = '01900000-0000-7000-8000-000000000001'
const child = '01900000-0000-7000-8000-000000000002'
const unknown = '01900000-0000-7000-8000-000000000003'
const session = '01900000-0000-7000-8000-000000000004'
const at = '2026-01-01T00:00:00Z'

test('a provider mismatch does not expose a Codex child history', async () => {
  const methods: string[] = []
  const rpc = {
    async request<T>(method: string): Promise<T> {
      methods.push(method)
      return { thread: { id: child, parentThreadId: unknown } } as T
    }
  }
  assert.deepEqual(await readCodexSubagent(rpc, '../unrelated', root), [])
  assert.deepEqual(await readCodexSubagent(rpc, child, root), [])
  assert.deepEqual(methods, ['thread/read'])
})

test('known Codex child histories stream into the existing agent transcript', async () => {
  await mkdir(STATE, { recursive: true })
  const row: TranscriptItem = {
    k: 'agent', id: `agent:${child}`, at, agentId: child, toolUseId: `codex-agent-tool:${child}`,
    description: 'Check the fixtures', type: 'Codex', model: null, finished: true, background: true,
    parent: null, tools: 1, last: null, lastAt: at, startedAt: at
  }
  await writeFile(join(STATE, `${session}.codex.jsonl`), JSON.stringify(row) + '\n')
  const methods: string[] = []
  const rpc = {
    async request<T>(method: string, params: object): Promise<T> {
      methods.push(method)
      if (method === 'thread/read') {
        assert.deepEqual(params, { threadId: child })
        return { thread: { id: child, parentThreadId: root } } as T
      }
      assert.equal(method, 'thread/turns/list')
      return { nextCursor: null, data: [{ id: 'turn', status: 'completed', durationMs: 200, items: [
        { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: 'Check the fixtures' }] },
        { id: 'cmd', type: 'commandExecution', command: 'git status --short', status: 'completed', aggregatedOutput: 'clean' },
        { id: 'response', type: 'agentMessage', text: 'Fixtures are ready.' }
      ] }] } as T
    }
  }
  const withClient = <T>(task: (client: typeof rpc) => Promise<T>): Promise<T> => task(rpc)
  let stop = (): void => {}
  try {
    const items = await new Promise<TranscriptItem[]>((resolve) => {
      stop = followCodexSubagent({ id: session, agentId: root }, child, resolve, withClient)
    })
    assert.deepEqual(items.map((item) => item.k), ['user', 'tool', 'result', 'assistant', 'turn'])
    assert.deepEqual(methods, ['thread/read', 'thread/turns/list'])
    assert.ok(items.some((item) => item.k === 'tool' && item.summary === 'git status --short'))
    assert.ok(items.some((item) => item.k === 'assistant' && item.text === 'Fixtures are ready.'))
  } finally {
    stop()
  }
})
