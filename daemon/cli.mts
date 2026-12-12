// LARP CLI: talk to the daemon over its unix socket.
import { request } from 'node:http'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { isAgentKind } from '../shared/agent-kind.mts'
import { daemonWs } from '../shared/ipc.mts'
import type { DaemonEvent, Session } from '../shared/protocol.ts'
import { backgroundOf, waitsOn, withBackground, waitsOnText } from '../shared/held.mts'
import { blockedLabel, endedBlocked } from '../shared/blocked.mts'
import { findProject, membership, moveTarget, type Project } from '../shared/projects.mts'
import { runDaemon, SOCKET } from './daemon.mts'
import { runMcp } from './mcp.mts'

const DETACH = '\x1d' // Ctrl+]

function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  return new Promise((ok, fail) => {
    const req = request({ socketPath: SOCKET, method, path, headers: { 'content-type': 'application/json' } }, (res) => {
      let raw = ''
      res.on('data', (c) => (raw += c))
      res.on('end', () => {
        const data = raw ? JSON.parse(raw) : {}
        if ((res.statusCode ?? 500) >= 400) fail(new Error(data.error ?? `HTTP ${res.statusCode}`))
        else ok(data as T)
      })
    })
    req.on('error', (e: NodeJS.ErrnoException) =>
      fail(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? new Error(`daemon not running (${SOCKET})`) : e)
    )
    req.end(body ? JSON.stringify(body) : undefined)
  })
}

const DOT: Record<Session['status'], string> = {
  new: '\x1b[90m○\x1b[0m',
  working: '\x1b[33m●\x1b[0m',
  attention: '\x1b[31m●\x1b[0m',
  waiting: '\x1b[32m●\x1b[0m'
}
const LABEL: Record<Session['status'], string> = { new: 'new', working: 'working', attention: 'needs you', waiting: 'your turn' }

function ago(iso: string | null): string {
  if (!iso) return ''
  const s = (Date.now() - Date.parse(iso)) / 1000
  return s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`
}

/** `project`: only the sessions in the project of that name (any case); "other" for the ones in none. */
async function ls(project?: string): Promise<void> {
  const [list, projects] = await Promise.all([
    api<Session[]>('GET', '/sessions'),
    // A daemon from before projects has none.
    api<Project[]>('GET', '/projects').catch(() => [] as Project[])
  ])
  const of = membership(list, projects)
  const nameOf = (s: Session): string | null => projects.find((p) => p.id === of.get(s.id))?.name ?? null
  let all = list
  if (project !== undefined) {
    const want = project.trim().toLowerCase()
    const p = projects.find((x) => x.name.toLowerCase() === want)
    if (!p && want !== 'other') throw new Error(`no project named ${project}${projects.length ? ` (projects: ${projects.map((x) => x.name).join(', ')}, other)` : ''}`)
    all = list.filter((s) => (of.get(s.id) ?? null) === (p?.id ?? null))
  }
  if (!all.length) return console.log(project !== undefined ? `no sessions in ${project}` : 'no sessions')
  const width = Math.min(16, Math.max(5, ...projects.map((p) => p.name.length)))
  for (const s of all) {
    const held = waitsOn(s)
    // A turn that ended while helpers or background agents work on: not my turn yet.
    const state = !s.running
      ? `\x1b[90m◌ stopped  \x1b[0m`
      : held
        ? `\x1b[33m◎\x1b[0m ${waitsOnText(held)}`
        : endedBlocked(s)
          ? `${DOT[s.status]} ${blockedLabel(endedBlocked(s)!)}`
          : `${DOT[s.status]} ${withBackground(LABEL[s.status], backgroundOf(s)).padEnd(9)}`
    const dir = s.dir.replace(process.env.HOME ?? '', '~')
    // The project column only once there are projects.
    const proj = projects.length ? `${(nameOf(s) ?? '·').slice(0, width).padEnd(width)}  ` : ''
    console.log(`${state}  ${proj}${(s.key ?? s.name).padEnd(12)} ${ago(s.statusAt ?? s.createdAt).padStart(4)}  ${dir}  \x1b[90m${s.id.slice(0, 8)}\x1b[0m`)
  }
}

/** Raw terminal <-> session until Ctrl+] (detach) or the session ends. */
function attach(target: string): Promise<void> {
  return new Promise((done) => {
    const { columns: cols = 120, rows = 34 } = process.stdout
    const ws = daemonWs(SOCKET, `/sessions/${encodeURIComponent(target)}/attach?cols=${cols}&rows=${rows}`)
    const stdin = process.stdin
    const restore = (): void => {
      if (stdin.isTTY) stdin.setRawMode(false)
      stdin.pause()
      process.stdout.off('resize', onResize)
    }
    const onResize = (): void =>
      ws.send(JSON.stringify({ t: 'resize', cols: process.stdout.columns, rows: process.stdout.rows }))
    ws.on('open', () => {
      if (stdin.isTTY) stdin.setRawMode(true)
      stdin.resume()
      stdin.on('data', (d) => {
        const s = d.toString('utf8')
        if (s === DETACH) return ws.close()
        ws.send(JSON.stringify({ t: 'in', d: s }))
      })
      process.stdout.on('resize', onResize)
    })
    ws.on('message', (d) => process.stdout.write(d.toString()))
    ws.on('close', (code, reason) => {
      restore()
      process.stdout.write(code === 4004 ? `\nlarp: ${reason}\n` : '\n\x1b[90m[detached]\x1b[0m\n')
      done()
    })
    ws.on('error', (e) => {
      restore()
      console.error(`larp: ${e.message}`)
      done()
    })
  })
}

/** `larp project …`: the sidebar's projects (shared/projects.mts). */
async function project([sub = 'ls', ...args]: string[]): Promise<void> {
  const list = await api<Project[]>('GET', '/projects')
  switch (sub) {
    case 'ls': {
      if (!list.length) return console.log('no projects')
      const sessions = await api<Session[]>('GET', '/sessions')
      const of = membership(sessions, list)
      for (const p of list) {
        const n = sessions.filter((s) => !s.archived && of.get(s.id) === p.id).length
        console.log(`${p.name}  \x1b[90m${p.id} · ${p.color} · ${n} session${n === 1 ? '' : 's'}\x1b[0m`)
        for (const f of p.folders) console.log(`  ${f.replace(homedir(), '~')}`)
      }
      return
    }
    case 'add': {
      if (!args[0]) throw new Error('larp project add NAME [FOLDER…]')
      const p = await api<Project>('POST', '/projects', { name: args[0], folders: args.slice(1).map((f) => (f.startsWith('~') || isAbsolute(f) ? f : resolve(f))) })
      return console.log(`made ${p.name} (${p.id})`)
    }
    case 'rename': {
      if (args.length < 2) throw new Error('larp project rename NAME NEW')
      const p = await api<Project>('PATCH', `/projects/${findProject(list, args[0]).id}`, { name: args.slice(1).join(' ') })
      return console.log(`renamed to ${p.name}`)
    }
    case 'rm': {
      if (!args[0]) throw new Error('larp project rm NAME')
      const p = findProject(list, args.join(' '))
      await api('DELETE', `/projects/${p.id}`)
      return console.log(`deleted ${p.name}`)
    }
  }
  throw new Error(`larp project: no command ${sub} (ls, add, rename, rm)`)
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2)
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf(`--${name}`)
    return i >= 0 ? rest.splice(i, 2)[1] : undefined
  }
  switch (cmd) {
    case undefined:
    case 'ls':
      return ls(flag('project'))
    case 'mcp':
      return runMcp()
    case 'daemon':
      return runDaemon()
    case 'new': {
      const agent = flag('agent')
      if (agent !== undefined && !isAgentKind(agent)) throw new Error('--agent must be claude, agy or codex')
      const key = flag('key')
      const prompt = flag('prompt')
      const account = flag('account')
      const name = flag('name')
      const dir = rest[0] ?? process.cwd()
      const { columns: cols, rows } = process.stdout
      const s = await api<Session>('POST', '/sessions', { dir, key, prompt, account, name, agent, cols, rows })
      return attach(s.id)
    }
    case 'attach':
    case 'a': {
      const s = await api<Session>('GET', `/sessions/${encodeURIComponent(rest[0] ?? '')}`)
      if (!s.running) await api('POST', `/sessions/${s.id}/resume`, { cols: process.stdout.columns, rows: process.stdout.rows })
      return attach(s.id)
    }
    case 'kill':
      await api('POST', `/sessions/${encodeURIComponent(rest[0])}/kill`)
      return
    case 'rm':
      await api('DELETE', `/sessions/${encodeURIComponent(rest[0])}`)
      return
    case 'project':
      return project(rest)
    case 'mv': {
      // larp mv <session> <project|other|auto>
      if (rest.length < 2) throw new Error('larp mv <session> <project | other | auto>')
      const list = await api<Project[]>('GET', '/projects')
      const s = await api<Session>('PATCH', `/sessions/${encodeURIComponent(rest[0])}`, { project: moveTarget(list, rest.slice(1).join(' ')) })
      const p = membership([s], list).get(s.id)
      return console.log(`${s.key ?? s.name}: ${list.find((x) => x.id === p)?.name ?? 'Other'}${s.project === undefined ? ' (by folder)' : ''}`)
    }
    case 'watch': {
      const ws = daemonWs(SOCKET, '/events')
      ws.on('message', (d) => {
        const e = JSON.parse(d.toString()) as DaemonEvent
        if (e.type === 'session')
          console.log(`${DOT[e.session.status]} ${e.session.key ?? e.session.name}  ${e.session.running ? LABEL[e.session.status] : 'stopped'}`)
        else if (e.type === 'removed') console.log(`removed ${e.id}`)
        else if (e.type === 'projects') console.log(`projects: ${e.projects.map((p) => p.name).join(', ') || 'none'}`)
        else if (e.type === 'project-change') console.log(`${e.byName} ${e.text}`)
        else if (e.type === 'manager-action') console.log(`${e.byName} ${e.action.what} (${e.action.why})`)
      })
      return
    }
    default:
      console.log(`larp — LARP, Live Agent Runtime Panel: agent sessions that keep running

  larp [ls] [--project NAME]         list sessions (NAME "other": the ones in no project)
  larp new [dir] [--key K] [--prompt P] [--account A] [--name N] [--agent claude|agy|codex]
                                      start one and attach
  larp attach <key|id>               attach (resumes a stopped one); Ctrl+] detaches
  larp kill <key|id>                 stop the agent (resumable)
  larp rm <key|id>                   forget a session
  larp project [ls]                  list projects with their folders
  larp project add NAME [FOLDER…]    make a project
  larp project rename NAME NEW       rename one
  larp project rm NAME               delete one (its sessions go back to their folders' project)
  larp mv <key|id> <project|other|auto>
                                      put a session in a project by hand; auto: by its folder again
  larp watch                         follow status changes
  larp daemon                        run the daemon (usually via systemd)`)
  }
}

main().catch((e: Error) => {
  console.error(`larp: ${e.message}`)
  process.exit(1)
})
