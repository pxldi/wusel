// The setup checks against a throwaway home: agent CLIs, Claude Code config dirs, project roots.
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { after, test } from 'node:test'
import { checkAgents, claudeDirs, type Env, roots, setNoFolder, setRoots } from '../src/main/setup.mts'

const root = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), 'larp-setup-'))
after(() => rmSync(root, { recursive: true, force: true }))

function home(name: string, run?: Env['run']): Env {
  const h = join(root, name)
  mkdirSync(h, { recursive: true })
  return { home: h, config: join(h, '.config'), run }
}
/** Paths as this system writes them: ~\\x on Windows. */
const local = (p: string): string => p.replaceAll('/', sep)
const CLAUDE_EXE = process.platform === 'win32' ? 'claude.exe' : 'claude'
const put = (path: string, text: string, mode = 0o644): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
  chmodSync(path, mode)
}

test('agents: the binaries the daemon runs, and their logins', async () => {
  let asked = 0
  const e = home('agents', async () => (asked++, { code: 0, out: 'Gemini Models\tWeekly\t80%\n' }))
  let [claude, agy] = await checkAgents(e, true)
  assert.equal(claude.found, false)
  assert.equal(claude.loggedIn, null)
  assert.equal(agy.found, false)
  assert.equal(asked, 0)
  put(join(e.home, `.local/bin/${CLAUDE_EXE}`), '#!/bin/sh\n', 0o755)
  put(join(e.home, 'bin/agy'), '#!/bin/sh\n', 0o755)
  put(join(e.config, 'larp/config.json'), JSON.stringify({ agy: '~/bin/agy' }))
  ;[claude, agy] = await checkAgents(e, true)
  assert.deepEqual([claude.found, claude.loggedIn, claude.path], [true, false, local(`~/.local/bin/${CLAUDE_EXE}`)])
  assert.deepEqual([agy.found, agy.loggedIn, agy.path], [true, true, local('~/bin/agy')])
  put(join(e.home, '.claude/.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'x', refreshToken: 'y' } }))
  ;[claude] = await checkAgents(e)
  assert.equal(claude.loggedIn, true)
  // The agy check is a network call: asked again only when fresh or after a minute.
  await checkAgents(e)
  assert.equal(asked, 1)
})

test('agents: Codex readiness comes from the daemon and refresh asks for a fresh reading', async () => {
  const calls: boolean[] = []
  const e: Env = {
    ...home('codex'),
    codex: async (fresh) => {
      calls.push(fresh)
      return { found: true, loggedIn: fresh }
    }
  }
  assert.deepEqual((await checkAgents(e)).find((a) => a.kind === 'codex'), {
    kind: 'codex', name: 'Codex', path: 'Bundled App Server', found: true, loggedIn: false, login: 'codex login', install: null
  })
  assert.equal((await checkAgents(e, true)).find((a) => a.kind === 'codex')?.loggedIn, true)
  assert.deepEqual(calls, [false, true])
  const down: Env = { ...e, codex: async () => { throw new Error('daemon unavailable') } }
  assert.equal((await checkAgents(down)).find((a) => a.kind === 'codex')?.loggedIn, null)
})

test('agents without waiting: agy is checking at first, known on the next call', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => (release = r))
  const e = home('nowait', async () => (await gate, { code: 0, out: 'Gemini Models\tWeekly\t80%\n' }))
  put(join(e.home, '.local/bin/agy'), '#!/bin/sh\n', 0o755)
  let [, agy] = await checkAgents(e, true, false)
  assert.deepEqual([agy.found, agy.loggedIn, agy.checking], [true, null, true])
  release()
  await new Promise((r) => setTimeout(r, 10))
  ;[, agy] = await checkAgents(e, false, false)
  assert.deepEqual([agy.loggedIn, agy.checking], [true, undefined])
})

test('check again: the old login is not shown while agy is asked again', async () => {
  let signedIn = true
  let release: () => void = () => {}
  const e = home('again', async () => {
    const out = signedIn ? 'Gemini Models\tWeekly\t80%\n' : ''
    await new Promise<void>((r) => (release = r))
    return { code: signedIn ? 0 : 1, out }
  })
  put(join(e.home, '.local/bin/agy'), '#!/bin/sh\n', 0o755)
  await checkAgents(e, true, false)
  release()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal((await checkAgents(e, false, false))[1].loggedIn, true)
  signedIn = false
  assert.equal((await checkAgents(e, true, false))[1].checking, true)
  // A poll while it is asked: still checking, not the old "signed in".
  assert.deepEqual([(await checkAgents(e, false, false))[1].loggedIn, (await checkAgents(e, false, false))[1].checking], [null, true])
  release()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal((await checkAgents(e, false, false))[1].loggedIn, false)
})

test('a claude on PATH elsewhere is not the one the daemon runs', async () => {
  const e = home('path')
  put(join(e.home, 'other/claude'), '#!/bin/sh\n', 0o755)
  const [claude] = await checkAgents({ ...e, run: async () => ({ code: 1, out: '' }) }, true)
  assert.equal(claude.found, false)
})

test('config dirs: ~/.claude and ~/.claude-*, with login and email', async () => {
  const e = home('dirs')
  put(join(e.home, '.claude/.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshToken: 'y' } }))
  put(join(e.home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'robin@example.com' } }))
  mkdirSync(join(e.home, '.claude-side'), { recursive: true })
  put(join(e.home, '.claude-side/.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'kit@example.org' } }))
  put(join(e.home, '.claude-notadir'), '')
  mkdirSync(join(e.home, '.claudex'), { recursive: true })
  assert.deepEqual(await claudeDirs(e), [
    { configDir: '~/.claude', loggedIn: true, who: 'robin@example.com' },
    { configDir: '~/.claude-side', loggedIn: false, who: 'kit@example.org' }
  ])
})

test('roots: the usual places until config.json lists its own; the rest of config.json stays', async () => {
  const e = home('roots')
  mkdirSync(join(e.home, 'projects/alpha/.git'), { recursive: true })
  mkdirSync(join(e.home, 'mine/beta/.git'), { recursive: true })
  put(join(e.config, 'larp/config.json'), JSON.stringify({ model: 'opus', accounts: [] }))
  let r = await roots(e)
  assert.equal(r.custom, false)
  assert.deepEqual(r.repos, [local('~/projects/alpha')])
  r = await setRoots(e, ['~/mine/', join(e.home, 'projects'), '~/mine'])
  assert.equal(r.custom, true)
  assert.deepEqual(r.roots.map((x) => [x.path, x.repos]), [[local('~/mine'), 1], [local('~/projects'), 1]])
  const cfg = JSON.parse(readFileSync(join(e.config, 'larp/config.json'), 'utf8'))
  assert.deepEqual(cfg, { model: 'opus', accounts: [], projectRoots: [local('~/mine'), local('~/projects')] })
  r = await setRoots(e, [])
  assert.equal(r.custom, false)
  assert.equal('projectRoots' in JSON.parse(readFileSync(join(e.config, 'larp/config.json'), 'utf8')), false)
})

// The vault (removed 2026-12-11) kept its folder in config.json, and the helper cap (#75) too. LARP reads neither
// now; a save from Settings keeps them in the file as they are.
test('a config.json from before keeps its vault and maxHelpers keys through a save', async () => {
  const e = home('old-keys')
  put(join(e.config, 'larp/config.json'), JSON.stringify({ vault: '~/notes', maxHelpers: 3, model: 'opus' }))
  await setRoots(e, ['~/projects'])
  await setNoFolder(e, '~/projects')
  const cfg = JSON.parse(readFileSync(join(e.config, 'larp/config.json'), 'utf8'))
  assert.equal(cfg.vault, '~/notes')
  assert.equal(cfg.maxHelpers, 3)
  assert.deepEqual(cfg.projectRoots, [local('~/projects')])
})
