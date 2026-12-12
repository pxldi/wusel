import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CodexUserBackground } from '../daemon/codex-user-background.mts'
import { canStartCodexCommand } from '../shared/codex-commands.mts'
import { codexBgItems, groupBg } from '../shared/bg-panel.mts'
import type { CodexBackgroundTerminal } from '../shared/protocol.ts'

test('standalone Codex background commands are available only in an ordinary live session on a supported platform', () => {
  const ordinary = { agent: 'codex', running: true, archived: false, parent: null } as const
  assert.ok(canStartCodexCommand(ordinary, false))
  assert.ok(!canStartCodexCommand(ordinary, true))
  assert.ok(!canStartCodexCommand({ ...ordinary, agent: 'claude' }, false))
  assert.ok(!canStartCodexCommand({ ...ordinary, running: false }, false))
  assert.ok(!canStartCodexCommand({ ...ordinary, archived: true }, false))
  assert.ok(!canStartCodexCommand({ ...ordinary, parent: 'lead' }, false))
  assert.ok(!canStartCodexCommand({ ...ordinary, kind: 'helper' }, false))
  assert.ok(!canStartCodexCommand({ ...ordinary, manager: true }, false))
})

test('starts in the workspace sandbox, verifies a stop belongs to this job and keeps the outcome', async () => {
  const calls: [string, object][] = []
  let shown: CodexBackgroundTerminal[] = []
  let closeCount = 0
  let finish: (result: { exitCode: number; stdout: string; stderr: string }) => void = () => {}
  const complete = new Promise((resolve) => { finish = resolve })
  const runner = new CodexUserBackground('/workspace', async () => ({
    async request<T>(method: string, params: object): Promise<T> {
      calls.push([method, params])
      return (method === 'command/exec' ? await complete : {}) as T
    },
    close() { closeCount++ }
  }), (jobs) => { shown = jobs })
  await runner.start('printf output; sleep 40')
  const [job] = shown
  assert.equal(groupBg(codexBgItems(shown)).running.length, 1)
  assert.deepEqual(calls, [['command/exec', {
    processId: job.processId,
    cwd: '/workspace',
    command: ['/bin/sh', '-c', 'printf output; sleep 40'],
    outputBytesCap: 4096,
    disableTimeout: true,
    sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true },
    env: { LARP_SESSION: null, LARP_SOCKET: null }
  }]])
  assert.equal(await runner.stop('native-item', job.processId), undefined)
  assert.equal(await runner.stop(job.itemId, 'different-process'), false)
  assert.equal(await runner.stop(job.itemId, job.processId), true)
  assert.deepEqual(calls.at(-1), ['command/exec/terminate', { processId: job.processId }])
  finish({ exitCode: 143, stdout: 'output', stderr: '' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  const { running, finished } = groupBg(codexBgItems(shown))
  assert.equal(running.length, 0)
  assert.deepEqual(finished.map(({ status, result }) => [status, result]), [['stopped', 'output']])
  assert.equal(await runner.stop(job.itemId, job.processId), false)
  assert.equal(closeCount, 1)
})

test('a session closed during connection setup does not run the command', async () => {
  let opened: () => void = () => {}
  let closed = false
  let requested = false
  const connector = new Promise<void>((resolve) => { opened = resolve })
  const runner = new CodexUserBackground('/workspace', async () => {
    await connector
    return {
      async request<T>(): Promise<T> { requested = true; return {} as T },
      close() { closed = true }
    }
  }, () => {})
  const starting = runner.start('printf late')
  runner.close()
  opened()
  await assert.rejects(starting, /session has ended/)
  assert.equal(closed, true)
  assert.equal(requested, false)
})
