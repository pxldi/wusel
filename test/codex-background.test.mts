import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import type { CodexBackgroundTerminal } from '../shared/protocol.ts'
import { CodexBackground } from '../daemon/codex-background.mts'

test('background stop uses the owning thread and rejects a process id reused by another command', async () => {
  const calls: { method: string; params: object }[] = []
  const command = { itemId: 'original', processId: '17', command: 'sleep 10', cwd: '/repo' }
  let terminals = [command]
  let live: CodexBackgroundTerminal[] = []
  const background = new CodexBackground({
    async request<T>(method: string, params: object): Promise<T> {
      calls.push({ method, params })
      if (method.endsWith('/list')) return { data: terminals } as T
      terminals = []
      return { terminated: true } as T
    }
  }, 'owning-thread', (items) => { live = items })
  const waitFor = async (itemId?: string): Promise<void> => {
    const until = Date.now() + 2000
    while (live[0]?.itemId !== itemId && Date.now() < until) await sleep(10)
    assert.equal(live[0]?.itemId, itemId)
  }
  try {
    background.refresh()
    await waitFor('original')
    assert.equal(await background.terminate('original', 'other'), false)
    terminals = [{ ...command, itemId: 'replacement' }]
    assert.equal(await background.terminate('original', '17'), false)
    assert.equal(calls.filter(({ method }) => method.endsWith('/terminate')).length, 0)
    await waitFor('replacement')
    assert.equal(await background.terminate('replacement', '17'), true)
    assert.deepEqual(calls.find(({ method }) => method.endsWith('/terminate')), {
      method: 'thread/backgroundTerminals/terminate',
      params: { threadId: 'owning-thread', processId: '17' }
    })
    await waitFor()
  } finally {
    background.close()
  }
})
