// A Codex helper must have its LARP gate hook trusted in this App Server
// process before it can start a turn. Project and user hooks keep their own
// trust state.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const MATCHER = '^(Bash|exec_command|shell_command)$'
const STATUS = 'Checking LARP helper gates'
const TIMEOUT_SECONDS = 12

type AppServer = {
  request<T>(method: string, params: object): Promise<T>
  close(): void
}

type Hook = {
  key: string
  source: string
  eventName: string
  handlerType: string
  command?: string
  matcher: string | null
  currentHash: string
  trustStatus: string
  enabled: boolean
  async?: boolean
  timeoutSec: number
  statusMessage: string | null
}

type HookList = { data: { hooks: Hook[] }[] }

export type CodexHelperGate = { session: string; socket: string; cwd: string }

const sh = (value: string): string => "'" + value.replace(/'/g, "'\\''") + "'"
const powershell = (value: string): string => "'" + value.replace(/'/g, "''") + "'"
const q = (value: string): string => JSON.stringify(value)

/** Provision only the LARP-owned command, and trust only its exact server-reported identity. */
export async function openCodexHelperServer<T extends AppServer>(
  gate: CodexHelperGate,
  open: (args: string[]) => Promise<T>
): Promise<{ client: T; verify(threadId: string): Promise<void> }> {
  const args = [
    process.execPath, '--no-warnings', join(import.meta.dirname, 'codex-helper-gate-hook.mts'),
    gate.socket, gate.session, randomUUID()
  ]
  const command = args.map(sh).join(' ')
  const commandWindows = '& ' + args.map(powershell).join(' ') + '; exit $LASTEXITCODE'
  const configure = 'hooks.PreToolUse=[{matcher=' + q(MATCHER) + ',hooks=[{type="command",command='
    + q(command) + ',command_windows=' + q(commandWindows) + ',timeout=' + TIMEOUT_SECONDS
    + ',onFailure="block",statusMessage=' + q(STATUS) + '}]}]'
  const list = (client: AppServer, params: object): Promise<HookList> =>
    client.request<HookList>('hooks/list', params)
  const find = (result: HookList): Hook => {
    const hooks = result.data.flatMap((entry) => entry.hooks).filter((hook) =>
      hook.source === 'sessionFlags' && hook.eventName === 'preToolUse' && hook.handlerType === 'command'
      && (hook.command === command || hook.command === commandWindows) && hook.matcher === MATCHER
      && hook.statusMessage === STATUS && hook.timeoutSec === TIMEOUT_SECONDS && hook.async === false)
    if (hooks.length !== 1 || !hooks[0].enabled || !/^sha256:[a-f0-9]{64}$/.test(hooks[0].currentHash))
      throw new Error('Codex did not load the LARP helper gate. The helper cannot run.')
    return hooks[0]
  }
  const probe = await open(['-c', configure])
  let gateHook: Hook
  try {
    gateHook = find(await list(probe, { cwds: [gate.cwd] }))
  } finally {
    probe.close()
  }

  const trust = 'hooks.state={' + q(gateHook.key) + '={trusted_hash=' + q(gateHook.currentHash) + '}}'
  const client = await open(['-c', configure, '-c', trust])
  return {
    client,
    async verify(threadId) {
      try {
        const hook = find(await list(client, { threadId }))
        if (hook.key !== gateHook.key || hook.currentHash !== gateHook.currentHash || hook.trustStatus !== 'trusted')
          throw new Error('Codex did not trust the LARP helper gate. The helper cannot run.')
      } catch (error) {
        client.close()
        throw error
      }
    }
  }
}
