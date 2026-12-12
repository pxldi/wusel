/**
 * Exercise the bundled Codex App Server's native relay with a synthetic profile
 * and a loopback WebSocket. Run with Node from the checkout. No real account,
 * relay, device or LARP daemon is used.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { type WebSocket, WebSocketServer } from 'ws'

type Turn = { id: string; status: string }
type Thread = { id: string }
type Packet = {
  id?: number
  method?: string
  params?: {
    [key: string]: unknown
    environmentId?: string
    turnId?: string
    turn?: Turn
    requestId?: number
  }
  result?: unknown
  error?: { message?: string }
}

async function within<T>(promise: Promise<T>, label: string): Promise<T> {
  const timer = AbortSignal.timeout(8_000)
  return Promise.race([
    promise,
    once(timer, 'abort').then(() => { throw new Error(`Timed out waiting for ${label}`) })
  ])
}

function rpc(send: (message: Packet) => void) {
  let sequence = 0
  const received: Packet[] = []
  async function waitFor(match: (message: Packet) => boolean, label: string): Promise<Packet> {
    for (let attempt = 0; attempt < 160; attempt++) {
      const value = received.find(match)
      if (value) return value
      await sleep(50)
    }
    throw new Error(`Timed out waiting for ${label}`)
  }
  return {
    add(message: Packet) { received.push(message) },
    answer(id: number, result: object) { send({ id, result }) },
    notify(method: string, params = {}) { send({ method, params }) },
    async call<Result = unknown>(method: string, params: Packet['params'] = {}) {
      const id = ++sequence
      send({ id, method, params })
      const response = await waitFor((message) => message.id === id && !message.method, method)
      if (response.error) throw new Error(`${method}: ${response.error.message}`)
      return response.result as Result
    },
    waitFor
  }
}

const root = await mkdtemp(join(tmpdir(), 'larp-codex-remote-'))
const profile = join(root, 'test-profile')
const workspace = join(root, 'workspace')
await mkdir(profile)
await mkdir(workspace)
await mkdir(join(root, 'tmp'))

const marker = 'fixture outside the Codex workspace and profile'
const sibling = join(root, 'sibling.txt')
await writeFile(sibling, marker)

const initial = Promise.withResolvers<void>()
const continueModel = Promise.withResolvers<void>()
const interruptModel = Promise.withResolvers<void>()
const interruptReceived = Promise.withResolvers<void>()
const modelRequests: unknown[] = []
let approvalRequested = false
let interruptRequested = false
const relay = new WebSocketServer({ noServer: true })
const enrollment = {
  server_id: 'mock-server',
  environment_id: 'mock-environment',
  remote_control_token: 'mock-remote-control-token',
  expires_at: '3026-05-22T12:34:56Z'
}
const server = createServer(async (req, res) => {
  const path = req.url?.split('?')[0]
  if (path === '/backend-api/wham/remote/control/server/enroll') {
    res.end(JSON.stringify(enrollment))
    return
  }
  if (path === '/backend-api/wham/remote/control/server/pair') {
    res.end(JSON.stringify({ ...enrollment, pairing_code: 'mock-pairing', manual_pairing_code: 'ABCD-EFGH' }))
    return
  }
  if (path === '/backend-api/wham/settings/user' || path === '/v1/models') {
    res.end(JSON.stringify({ models: [], commit_attribution_enabled: false }))
    return
  }
  if (path !== '/v1/responses' || req.method !== 'POST') {
    res.writeHead(404).end()
    return
  }
  let raw = ''
  for await (const part of req) raw += part
  modelRequests.push(JSON.parse(raw))
  const number = modelRequests.length
  if (number === 1) {
    initial.resolve()
    await continueModel.promise
  }
  if (!interruptRequested && raw.includes('ISOLATED_INTERRUPT_PROBE')) {
    interruptRequested = true
    interruptReceived.resolve()
    await interruptModel.promise
  }
  const id = `mock-response-${number}`
  const requestApproval = raw.includes('ISOLATED_APPROVAL_PROBE') && !approvalRequested
  if (requestApproval) approvalRequested = true
  const command = requestApproval
    ? { cmd: 'echo approval-probe', workdir: workspace, sandbox_permissions: 'require_escalated', justification: 'May the fixture print a harmless line?' }
    : { cmd: 'echo remote-probe', workdir: workspace }
  const item = number === 1 || requestApproval
    ? { type: 'function_call', name: 'exec_command', call_id: `isolated-command-${number}`, arguments: JSON.stringify(command) }
    : { type: 'message', role: 'assistant', id: `msg-${number}`, content: [{ type: 'output_text', text: 'Isolated probe.' }] }
  const events = [
    { type: 'response.created', response: { id } },
    { type: 'response.output_item.done', item },
    { type: 'response.completed', response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }
  ]
  res.writeHead(200, { 'content-type': 'text/event-stream' })
    .end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
})
server.on('upgrade', (req, socket, head) => {
  if (req.url?.split('?')[0] !== '/backend-api/wham/remote/control/server') {
    socket.destroy()
    return
  }
  relay.handleUpgrade(req, socket, head, (ws) => relay.emit('connection', ws))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const port = (server.address() as { port: number }).port
const origin = `http://127.0.0.1:${port}`
await writeFile(join(profile, 'config.toml'), `
chatgpt_base_url = "${origin}/backend-api/"
cli_auth_credentials_store = "file"
model = "gpt-5.4"
model_provider = "mock"
[model_providers.mock]
name = "Isolated fake model"
base_url = "${origin}/v1"
wire_api = "responses"
requires_openai_auth = false
[features]
plugins = false
[analytics]
enabled = false
`)
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const fakeId = [encode({ alg: 'none', typ: 'JWT' }),
  encode({ 'https://api.openai.com/auth': { chatgpt_account_id: 'mock-account' } }), 'fixture'].join('.')
await writeFile(join(profile, 'auth.json'), JSON.stringify({
  auth_mode: 'chatgpt',
  tokens: { id_token: fakeId, account_id: 'mock-account', access_token: 'mock-access', refresh_token: 'mock-refresh' },
  last_refresh: new Date().toISOString()
}), { mode: 0o600 })

const require = createRequire(import.meta.url)
const cli = join(dirname(require.resolve('@openai/codex/package.json')), 'bin', 'codex.js')
const environment: NodeJS.ProcessEnv = {
  CODEX_HOME: profile,
  HOME: root,
  PATH: process.env.PATH,
  TMPDIR: join(root, 'tmp'),
  USERPROFILE: root,
  SystemRoot: process.env.SystemRoot,
  ComSpec: process.env.ComSpec,
  PATHEXT: process.env.PATHEXT,
  XDG_CONFIG_HOME: join(root, 'config'),
  XDG_DATA_HOME: join(root, 'data'),
  XDG_CACHE_HOME: join(root, 'cache'),
  XDG_STATE_HOME: join(root, 'state')
}
const confined = process.argv.includes('--confined')
if (confined && process.platform !== 'linux') throw new Error('--confined requires Bubblewrap on Linux')
const cliRoot = dirname(dirname(cli))
const targetArch = process.arch === 'arm64' ? 'arm64' : 'x64'
const platformPackage = confined ? dirname(require.resolve(`@openai/codex-linux-${targetArch}/package.json`)) : ''
const sandboxCodex = '/opt/remote-probe/node_modules/@openai/codex'
const sandboxArgs = confined ? [
  '--unshare-all', '--share-net', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
  '--ro-bind', '/usr', '/usr',
  '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib', '/lib64',
  '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
  '--bind', profile, profile, '--bind', workspace, workspace, '--dir', join(root, 'tmp'),
  '--ro-bind', cliRoot, sandboxCodex,
  '--ro-bind', platformPackage, `/opt/remote-probe/node_modules/@openai/codex-linux-${targetArch}`,
  '--chdir', workspace, '--', process.execPath, join(sandboxCodex, 'bin', 'codex.js')
] : [cli]
const child = spawn(confined ? 'bwrap' : process.execPath, [...sandboxArgs, 'app-server', '--listen', 'stdio://'], {
  env: environment, cwd: workspace, stdio: ['pipe', 'pipe', 'pipe']
})
const exited = once(child, 'close').catch(() => undefined)
let stderr = ''
child.stderr.on('data', (data) => { stderr = (stderr + String(data)).slice(-6000) })
child.stdin.on('error', () => {})
const local = rpc((message) => child.stdin.write(JSON.stringify(message) + '\n'))
const reader = createInterface({ input: child.stdout })
reader.on('line', (line) => local.add(JSON.parse(line)))
const connected = once(relay, 'connection')
const enableClient = (name: string) => ({ clientInfo: { name, version: '0.1.0' }, capabilities: { experimentalApi: true } })
const input = (text: string) => [{ type: 'text', text, text_elements: [] }]
try {
  await local.call('initialize', enableClient('larp-remote-probe'))
  local.notify('initialized')
  const { thread } = await local.call<{ thread: Thread }>('thread/start', { cwd: workspace, sandbox: 'workspace-write', approvalPolicy: 'on-request' })
  const { turn } = await local.call<{ turn: Turn }>('turn/start', { threadId: thread.id, input: input('Start an isolated turn.') })
  await within(initial.promise, 'first model request')

  const enabled = await local.call<{ status: string }>('remoteControl/enable', { ephemeral: true })
  assert.notEqual(enabled.status, 'disabled')
  const ws: WebSocket = (await within(connected, 'remote WebSocket'))[0]
  let seq = 0
  const remote = rpc((message) => ws.send(JSON.stringify({
    type: 'client_message', client_id: 'mock-client', stream_id: 'test-stream', seq_id: seq++, message
  })))
  ws.on('message', (raw) => {
    const envelope = JSON.parse(String(raw))
    if (envelope.type === 'server_message') remote.add(envelope.message)
  })
  await remote.call('initialize', enableClient('mock-phone'))
  remote.notify('initialized')

  await local.waitFor((event) => event.method === 'remoteControl/status/changed' && event.params?.environmentId === enrollment.environment_id, 'remote enrollment')
  const paired = await local.call<{ manualPairingCode: string }>('remoteControl/pairing/start', { manualCode: true })
  assert.equal(paired.manualPairingCode, 'ABCD-EFGH')
  const seen = await remote.call<{ thread: Thread & { turns: Turn[] } }>('thread/read', { threadId: thread.id, includeTurns: true })
  assert.equal(seen.thread.id, thread.id)
  assert.ok(seen.thread.turns.some((active: { id: string }) => active.id === turn.id))

  const subscribed = await remote.call<{ thread: Thread }>('thread/resume', { threadId: thread.id, excludeTurns: true })
  assert.equal(subscribed.thread.id, thread.id)
  const steering = 'ISOLATED_PHONE_STEER'
  await remote.call('turn/steer', { threadId: thread.id, expectedTurnId: turn.id, input: input(steering) })
  continueModel.resolve()
  const first = await local.waitFor((event) => event.method === 'turn/completed' && event.params?.turn?.id === turn.id, 'steered turn')
  assert.equal(first.params?.turn?.status, 'completed')
  assert.ok(modelRequests.slice(1).some((request) => JSON.stringify(request).includes(steering)))

  const next = await local.call<{ turn: Turn }>('turn/start', { threadId: thread.id, input: input('ISOLATED_INTERRUPT_PROBE') })
  await within(interruptReceived.promise, 'interrupt model request')
  await remote.call('turn/interrupt', { threadId: thread.id, turnId: next.turn.id })
  const stopped = await local.waitFor((event) => event.method === 'turn/completed' && event.params?.turn?.id === next.turn.id, 'interrupted turn')
  assert.equal(stopped.params?.turn?.status, 'interrupted')

  const approval = await local.call<{ turn: Turn }>('turn/start', { threadId: thread.id, input: input('ISOLATED_APPROVAL_PROBE') })
  const pendingApproval = (packet: Packet) => packet.method === 'item/commandExecution/requestApproval'
    && packet.params?.turnId === approval.turn.id
  const [localApproval, remoteApproval] = await Promise.all([
    local.waitFor(pendingApproval, 'local command approval'),
    remote.waitFor(pendingApproval, 'remote command approval')
  ])
  assert.equal(remoteApproval.id, localApproval.id)
  assert.ok(remoteApproval.id !== undefined)
  remote.answer(remoteApproval.id, { decision: 'decline' })
  await local.waitFor((event) => event.method === 'serverRequest/resolved' && event.params?.requestId === localApproval.id, 'remote decision received locally')
  await local.waitFor((event) => event.method === 'turn/completed' && event.params?.turn?.id === approval.turn.id, 'approval turn')
  console.log('Both subscribers received the same command approval, and declining from the phone settled it locally.')

  const startedByPhone = await remote.call<{ turn: Turn }>('turn/start', { threadId: thread.id, input: input('Start a turn from the mock phone.') })
  const observed = await local.waitFor((event) => event.method === 'turn/completed'
    && event.params?.turn?.id === startedByPhone.turn.id, 'remote-origin turn locally')
  assert.equal(observed.params?.turn?.status, 'completed')
  console.log('The local App Server subscriber also received the turn started from the phone.')

  // Only test data is read. This deliberately checks the scope of the API,
  // not anything in the operator's real home or repository.
  if (confined) {
    await assert.rejects(remote.call('fs/readFile', { path: sibling }), /no such file|not found/i)
    console.log('Bubblewrap kept the sibling fixture outside the App Server filesystem.')
  } else {
    const exposed = await remote.call<{ dataBase64: string }>('fs/readFile', { path: sibling })
    assert.equal(Buffer.from(exposed.dataBase64, 'base64').toString(), marker)
    console.log('An unconfined App Server exposed a synthetic file outside its configured profile and workspace.')
  }
  await local.call('remoteControl/disable', { ephemeral: true })
  console.log('Mock device paired, observed and steered the owning turn, then interrupted another turn.')
} catch (error) {
  if (stderr) console.error(stderr)
  throw error
} finally {
  continueModel.resolve()
  interruptModel.resolve()
  reader.close()
  child.kill()
  for (const ws of relay.clients) ws.terminate()
  server.closeAllConnections()
  server.close()
  relay.close()
  await exited
  await rm(root, { force: true, recursive: true })
}
