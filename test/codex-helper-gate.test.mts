import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openCodexHelperServer } from '../daemon/codex-helper-gate.mts'
import { checkCodexHelperGate } from '../daemon/codex-helper-gate-hook.mts'

const hash = 'sha256:' + 'a'.repeat(64)
const key = '/<session-flags>/config.toml:pre_tool_use:0:0'

function fakeAppServer(change?: { enabled?: boolean; trustStatus?: string; currentHash?: string }) {
  const closed: number[] = []
  const opened: string[][] = []
  const observed: object[] = []
  const open = async (args: string[]) => {
    const n = opened.push(args)
    const quoted = /,command=("(?:[^"\\]|\\.)*")/.exec(args[1])?.[1]
    assert.ok(quoted)
    const command: string = JSON.parse(quoted)
    const own = {
      key, command, source: 'sessionFlags', eventName: 'preToolUse', handlerType: 'command',
      matcher: '^(Bash|exec_command|shell_command)$', currentHash: hash, enabled: true,
      async: false, timeoutSec: 12, statusMessage: 'Checking LARP helper gates'
    }
    return {
      async request<T>(method: string, params: object): Promise<T> {
        assert.equal(method, 'hooks/list')
        observed.push(params)
        const trustStatus = n === 1 ? 'untrusted' : 'trusted'
        return { data: [{ hooks: [
          { ...own, key: 'other', source: 'user', trustStatus: 'untrusted' },
          { ...own, trustStatus, ...(n === 2 ? change : {}) }
        ] }] } as T
      },
      close() { closed.push(n) }
    }
  }
  return { open, opened, closed, observed }
}

test('a Codex helper trusts only its own gate on its own App Server', async () => {
  const app = fakeAppServer()
  const { verify } = await openCodexHelperServer({ session: 'helper', socket: '/tmp/larp-test.sock', cwd: '/repo' }, app.open)
  await verify('real-thread')
  assert.deepEqual(app.observed, [{ cwds: ['/repo'] }, { threadId: 'real-thread' }])
  assert.deepEqual(app.closed, [1])
  assert.match(app.opened[0][1], /onFailure="block"/)
  assert.equal(app.opened[1][3], `hooks.state={"${key}"={trusted_hash="${hash}"}}`)
})

test('a missing, disabled, or untrusted Codex helper gate stops the App Server before a turn', async () => {
  for (const change of [{ enabled: false }, { trustStatus: 'untrusted' }, { currentHash: 'sha256:' + 'b'.repeat(64) }]) {
    const app = fakeAppServer(change)
    const { verify } = await openCodexHelperServer({ session: 'helper', socket: '/tmp/larp-test.sock', cwd: '/repo' }, app.open)
    await assert.rejects(verify('real-thread'), /helper cannot run/)
    assert.deepEqual(app.closed, [1, 2])
  }
})

test('a Codex helper hook lets through only an explicit allow from LARP', async () => {
  const command = 'printf "read-only check"'
  const payload = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }
  assert.deepEqual(await checkCodexHelperGate(payload, async (input) => {
    assert.equal(input, command)
    return { blocked: false }
  }), { blocked: false })
  assert.deepEqual(await checkCodexHelperGate(payload, async () => ({
    blocked: true, message: 'This gate is shut.'
  })), { blocked: true, message: 'This gate is shut.' })
  assert.equal((await checkCodexHelperGate(payload, async () => ({ blocked: 'false' }))).blocked, true)
  assert.equal((await checkCodexHelperGate(payload, async () => { throw new Error('daemon unavailable') })).blocked, true)
  for (const invalid of [{}, { ...payload, tool_target_is_remote: true }, { ...payload, tool_input: { command: '' } }]) {
    let asked = false
    const result = await checkCodexHelperGate(invalid, async () => {
      asked = true
      return { blocked: false }
    })
    assert.equal(result.blocked, true)
    assert.equal(asked, false)
  }
})
