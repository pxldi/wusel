// PreToolUse runs this companion before a Codex helper's shell tool executes.
// Only an explicit allow from the LARP daemon lets the command through.
import { request } from 'node:http'

type GateResult = { blocked: boolean; message?: string }
type GateCheck = (command: string) => Promise<unknown>
const MAX_INPUT_BYTES = 2 * 1024 * 1024
const unavailable: GateResult = { blocked: true, message: 'LARP could not check this helper command. Check that the LARP daemon is running.' }

export async function checkCodexHelperGate(payload: unknown, check: GateCheck): Promise<GateResult> {
  if (!payload || typeof payload !== 'object') return unavailable
  const input = payload as { hook_event_name?: unknown; tool_name?: unknown; tool_target_is_remote?: unknown; tool_input?: { command?: unknown } }
  const command = input.tool_input?.command
  if (input.hook_event_name !== 'PreToolUse' || !['Bash', 'exec_command', 'shell_command'].includes(String(input.tool_name))
    || input.tool_target_is_remote === true || typeof command !== 'string' || !command.trim()) return unavailable
  try {
    const result = await check(command)
    if (!result || typeof result !== 'object') return unavailable
    const { blocked, message } = result as Partial<GateResult>
    if (blocked === false) return { blocked: false }
    if (blocked === true && typeof message === 'string') return { blocked, message }
  } catch {
    return unavailable
  }
  return unavailable
}

function askDaemon(socket: string, session: string, command: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ command })
    const req = request({
      socketPath: socket, method: 'POST', path: `/sessions/${encodeURIComponent(session)}/gate`,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }
    }, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { raw += chunk })
      res.on('error', reject)
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('LARP gate endpoint did not return an allow decision'))
        try { resolve(JSON.parse(raw)) } catch (error) { reject(error) }
      })
    })
    req.on('error', reject)
    req.setTimeout(8000, () => req.destroy(new Error('LARP gate check timed out')))
    req.end(body)
  })
}

async function main(): Promise<void> {
  const [socket, session] = process.argv.slice(2)
  let outcome = unavailable
  try {
    if (!socket || !session) throw new Error('Missing gate hook arguments')
    let raw = ''
    process.stdin.setEncoding('utf8')
    for await (const chunk of process.stdin) {
      raw += chunk
      if (Buffer.byteLength(raw) > MAX_INPUT_BYTES) throw new Error('Gate hook input is too large')
    }
    outcome = await checkCodexHelperGate(JSON.parse(raw), (command) => askDaemon(socket, session, command))
  } catch {
    // Missing or malformed hook data is a denial, just like an unavailable daemon.
  }
  if (outcome.blocked) {
    process.stderr.write((outcome.message ?? unavailable.message) + '\n')
    process.exitCode = 2
  }
}

if (import.meta.main) await main()
