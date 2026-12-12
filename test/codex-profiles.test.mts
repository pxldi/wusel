import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { test } from 'node:test'
import { codexProfileEnv, parseCodexProfiles, validateCodexProfileHomes } from '../daemon/codex-profiles.mts'
import { codexProfileUsageId, DEFAULT_CODEX_PROFILE } from '../shared/codex-profiles.mts'

const posixHome = { platform: 'linux' as const, homeDir: '/home/lin', defaultHome: '/home/lin/.codex' }
const windowsHome = { platform: 'win32' as const, homeDir: 'C:/Users/Lin', defaultHome: 'C:/Users/Lin/.codex' }

test('named Codex profiles preserve the old default and normalize a selected home', () => {
  assert.deepEqual(parseCodexProfiles(undefined, posixHome), [DEFAULT_CODEX_PROFILE])
  assert.deepEqual(parseCodexProfiles([{ id: 'team-one', name: ' Team ', home: '~/Team Codex/./' }], posixHome), [
    DEFAULT_CODEX_PROFILE,
    { id: 'team-one', name: 'Team', home: '/home/lin/Team Codex' }
  ])
  assert.equal(parseCodexProfiles([{ id: 'team', home: ['~', 'Team Codex'].join(win32.sep) }], windowsHome)[1].home, win32.normalize('C:/Users/Lin/Team Codex'))
  assert.equal(parseCodexProfiles([{ id: 'team', home: '//host/share/Team Codex' }], windowsHome)[1].home, win32.normalize('//host/share/Team Codex'))
  assert.equal(codexProfileUsageId('default'), '@codex')
  assert.equal(codexProfileUsageId('team-one'), '@codex:team-one')
})

test('Codex rejects reserved identifiers, aliases of the default, and unstable paths', () => {
  assert.throws(() => parseCodexProfiles([{ id: 'default', home: '/home/lin/work' }], posixHome), /already in use/)
  assert.throws(() => parseCodexProfiles([{ id: 'team', home: '~/.codex-copy/../.codex/' }], posixHome), /own directory/)
  assert.throws(() => parseCodexProfiles([{ id: 'team', home: '/different' }], { ...posixHome, defaultHome: '/different' }), /own directory/)
  assert.throws(() => parseCodexProfiles([
    { id: 'team', home: 'C:/Users/Lin/Codex-Work' },
    { id: 'other', home: 'c:/users/lin/codex-work/' }
  ], windowsHome), /own directory/)
  for (const home of ['relative', '../other', '~someone/cache', '/with\nnewline', '/']) {
    assert.throws(() => parseCodexProfiles([{ id: 'team', home }], posixHome), /absolute directory/)
  }
  for (const home of ['C:relative', '/rooted', 'D:/', '//./pipe/login']) {
    assert.throws(() => parseCodexProfiles([{ id: 'team', home }], windowsHome), /absolute directory/)
  }
})

test('Codex profile directories must be distinct even when an existing parent is a symlink', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'larp-codex-profiles-'))
  try {
    const real = join(dir, 'real')
    const alias = join(dir, 'alias')
    await mkdir(real)
    await symlink(real, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const options = { homeDir: dir, defaultHome: join(dir, 'default') }
    const choose = (a: string, b: string) => parseCodexProfiles([{ id: 'a', home: a }, { id: 'b', home: b }], options)
    await assert.rejects(() => validateCodexProfileHomes(choose(real, alias), options), /own directory/)
    await assert.rejects(() => validateCodexProfileHomes(choose(join(real, 'future'), join(alias, 'future')), options), /own directory/)
    const distinct = await validateCodexProfileHomes(choose(join(real, 'new-a'), join(alias, 'new-b')), options)
    assert.equal(distinct[2].home, join(await realpath(real), 'new-b'))
    const file = join(real, 'regular-file')
    await writeFile(file, '')
    await assert.rejects(() => validateCodexProfileHomes(choose(file, alias), options), /not a directory/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('named Codex profiles use their own login instead of ambient credential overrides', () => {
  const base = {
    PATH: '/usr/bin',
    CODEX_HOME: '/home/lin/.codex',
    CODEX_API_KEY: 'synthetic-key',
    Codex_Access_Token: 'synthetic-token',
    OPENAI_API_KEY: 'synthetic-api-key',
    UNSET: undefined
  }
  assert.deepEqual(codexProfileEnv(base, '/home/lin/team'), { PATH: '/usr/bin', CODEX_HOME: '/home/lin/team' })
  const { UNSET: _, ...existing } = base
  assert.deepEqual(codexProfileEnv(base, null), existing)
  assert.equal(base.CODEX_HOME, '/home/lin/.codex')
})

test('a POSIX login command keeps a home with shell metacharacters in one argument', async () => {
  const { codexShellCommand } = await import('../src/renderer/src/lib/codex-shell.mts')
  assert.equal(codexShellCommand(undefined, 'posix'), 'codex login')
  const home = "/home/lin/O'Brien \$(printf shell) 漢字"
  const profile = { id: 'team', name: 'Team', home }
  const posix = codexShellCommand(profile, 'posix')
  assert.equal(posix, "env -u CODEX_API_KEY -u CODEX_ACCESS_TOKEN -u OPENAI_API_KEY CODEX_HOME='/home/lin/O'\\''Brien \$(printf shell) 漢字' codex login")
  assert.equal(codexShellCommand(undefined, 'posix', { thread: '1', dir: '/work/Team One' }), "codex resume --cd '/work/Team One' -- '1'")
  const windows = codexShellCommand(profile, 'win32')
  assert.doesNotMatch(windows, /printf/)
  assert.equal(Buffer.from(windows.match(/FromBase64String\('([^']+)'\)/)?.[1] ?? '', 'base64').toString('utf8'), home)
})

test('a saved session keeps its canonical Codex directory when its profile is changed or removed', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'larp-codex-snapshot-'))
  process.env.CODEX_HOME = join(temp, 'default')
  process.env.XDG_STATE_HOME = join(temp, 'state')
  process.env.XDG_CONFIG_HOME = join(temp, 'config')
  process.env.XDG_CACHE_HOME = join(temp, 'cache')
  process.env.XDG_DATA_HOME = join(temp, 'data')
  const { Sessions } = await import('../daemon/sessions.mts')
  const real = join(temp, 'first')
  const next = join(temp, 'next')
  const alias = join(temp, 'alias')
  const original = { id: 'team', name: 'Team', home: alias }
  let configured = original
  const options = {
    claude: 'unused',
    remoteControl: false,
    autoCompactWindow: null,
    model: 'opus',
    effort: 'medium',
    codex: { model: 'gpt-default', effort: 'high', compactAt: null },
    accounts: async () => [],
    codexProfile: async (id: string) => {
      if (id !== configured.id) throw new Error('No such Codex profile')
      return (await validateCodexProfileHomes(parseCodexProfiles([configured])))[1]
    },
    git: { branch: async () => null, pr: async () => null, repo: async () => null }
  }
  const first = new Sessions(options, () => {})
  const second = new Sessions(options, () => {})
  let firstLoaded = false
  let secondLoaded = false
  try {
    await mkdir(real)
    await mkdir(next)
    await symlink(real, alias, process.platform === 'win32' ? 'junction' : 'dir')
    await first.load()
    firstLoaded = true
    const saved = await first.start({ dir: temp, agent: 'codex', codexProfile: 'team' })
    assert.deepEqual(saved.codexProfile, { ...original, home: await realpath(real) })
    assert.equal(saved.live?.model, undefined, 'named sessions keep their own Codex default')
    const inferred = await first.start({ dir: temp, agent: 'codex' })
    assert.equal(inferred.codexProfile, undefined)
    assert.equal(inferred.live?.model, 'gpt-default')
    await assert.rejects(first.start({ dir: temp, agent: 'codex', codexProfile: 'missing' }), /No such Codex profile/)
    first.stopAll()
    firstLoaded = false

    configured = { id: 'replacement', name: 'Replacement', home: next }
    await second.load()
    secondLoaded = true
    const resumed = second.find(saved.id)!
    assert.deepEqual(resumed.codexProfile, saved.codexProfile)
    assert.equal(resumed.running, true)
    const replacement = await second.start({ dir: temp, agent: 'codex', codexProfile: 'replacement' })
    assert.equal(replacement.codexProfile?.home, await realpath(next))
    const helper = await second.start({ dir: temp, parent: resumed.id })
    assert.deepEqual(helper.codexProfile, saved.codexProfile, 'helpers inherit the lead’s saved profile even after removal')
    const defaultHelper = await second.start({ dir: temp, parent: resumed.id, codexProfile: 'default' })
    assert.equal(defaultHelper.codexProfile, undefined)
  } finally {
    if (firstLoaded) first.stopAll()
    if (secondLoaded) second.stopAll()
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
