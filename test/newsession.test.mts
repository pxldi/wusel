// The New session dialog's start request, its shown name, and the choices it remembers.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentFrom, agyModelFrom, autoName, lastOf, modelFrom, parseLast, promptFor, startRequest, type Form } from '../src/renderer/src/lib/newsession.mts'
import { projectOf, rememberDir, suggestDir } from '../shared/ticket-dir.mts'

const form = (over: Partial<Form> = {}): Form => ({
  dir: '/r/app',
  noFolder: '/h/projects',
  prompt: '',
  images: [],
  key: '',
  title: null,
  name: null,
  worktree: true,
  agent: 'claude',
  model: 'opus',
  effort: 'medium',
  agyModel: null,
  account: 'work',
  ...over
})

test('an empty prompt starts a blank Claude session', () => {
  assert.deepEqual(startRequest(form()), {
    req: { dir: '/r/app', agent: 'claude', model: 'opus', effort: 'medium', account: 'work' },
    send: null
  })
})

test('a linked ticket runs /ticket when nothing is typed, in its own worktree', () => {
  const { req } = startRequest(form({ key: 'SN-12', title: 'Fix login' }))
  assert.equal(req.prompt, '/ticket SN-12')
  assert.equal(req.key, 'SN-12')
  assert.equal(req.worktree, true)
  assert.equal(req.title, 'Fix login')
  assert.equal(req.name, undefined)
})

test('without a ticket there is no key, worktree or title', () => {
  const { req } = startRequest(form({ prompt: 'fix the login' }))
  assert.equal(req.prompt, 'fix the login')
  assert.equal('key' in req, false)
  assert.equal('worktree' in req, false)
  assert.equal('title' in req, false)
})

test('a typed name wins; a blank one leaves naming to the daemon', () => {
  assert.equal(startRequest(form({ prompt: 'x', name: '  Login work ' })).req.name, 'Login work')
  assert.equal(startRequest(form({ prompt: 'x', name: '  ' })).req.name, undefined)
})

test('pictures wait for the session and name it after the prompt', () => {
  const r = startRequest(form({ prompt: 'what is wrong here', images: ['/tmp/a.png'] }))
  assert.equal(r.req.prompt, undefined)
  assert.equal(r.req.name, 'what is wrong here')
  assert.equal(r.req.autoName, true, 'only the first words: an automatic title may replace it')
  assert.deepEqual(r.send, { text: 'what is wrong here', images: ['/tmp/a.png'] })
  const typed = startRequest(form({ prompt: 'what is wrong here', images: ['/tmp/a.png'], name: 'Header bug' })).req
  assert.equal(typed.name, 'Header bug')
  assert.equal('autoName' in typed, false, 'a typed name is the user\'s')
  assert.equal('autoName' in startRequest(form({ prompt: 'x' })).req, false)
})

test('with a ticket and pictures the key still names the session', () => {
  const r = startRequest(form({ key: 'SN-12', prompt: 'look at this', images: ['/tmp/a.png'] }))
  assert.equal(r.req.name, undefined)
  assert.equal(r.req.key, 'SN-12')
  assert.equal('autoName' in r.req, false)
})

test('a start sends no kind: every session may lead helpers; a remembered orchestrator choice is dropped', () => {
  const { req } = startRequest(form())
  assert.equal('kind' in req, false)
  const last = parseLast(JSON.stringify({ agent: 'claude', orchestrator: true, maxHelpers: 5, delegation: 'subagents-only', model: 'opus' }))
  assert.deepEqual(last, { agent: 'claude', model: 'opus' })
})

test('Antigravity gets no account, kind, effort or /ticket, and its own model only when picked', () => {
  const agy = form({ agent: 'agy', key: 'SN-12' })
  const { req } = startRequest(agy)
  assert.equal(req.agent, 'agy')
  assert.equal(req.prompt, undefined)
  for (const k of ['account', 'effort', 'model'] as const) assert.equal(k in req, false, k)
  assert.equal(startRequest({ ...agy, agyModel: 'gemini-3-pro' }).req.model, 'gemini-3-pro')
})

test('the shown name follows the ticket key, else the first words of the prompt', () => {
  assert.equal(autoName('fix the login', 'SN-12'), 'SN-12')
  assert.equal(autoName('fix the login\nand more', ''), 'fix the login')
  assert.equal(autoName('/compact', ''), '')
  assert.equal(autoName('  ', ''), '')
})

test('the last model wins for the same account until its default changes', () => {
  const last = lastOf(form({ model: 'sonnet', effort: 'high', account: 'work' }), { model: 'opus', effort: 'medium' }, null)
  assert.deepEqual(modelFrom(last, { model: 'opus', effort: 'medium' }, 'work'), { model: 'sonnet', effort: 'high' })
  assert.deepEqual(modelFrom(last, { model: 'fable', effort: 'medium' }, 'work'), { model: 'fable', effort: 'medium' })
  // Another account starts on its own default, even when that default is the same.
  assert.deepEqual(modelFrom(last, { model: 'opus', effort: 'medium' }, 'home'), { model: 'opus', effort: 'medium' })
  assert.deepEqual(modelFrom({}, { model: 'opus', effort: 'low' }, null), { model: 'opus', effort: 'low' })
  // Remembered before the account was kept: only the default decides.
  const old = { model: 'sonnet', effort: 'high', base: { model: 'opus', effort: 'medium' } }
  assert.deepEqual(modelFrom(old, { model: 'opus', effort: 'medium' }, 'home'), { model: 'sonnet', effort: 'high' })
})

test("the last Antigravity model wins until the config's agyModel changes", () => {
  const last = lastOf(form({ agent: 'agy', agyModel: 'gemini-pro' }), { model: 'opus', effort: 'medium' }, 'gemini-flash')
  assert.equal(agyModelFrom(last, 'gemini-flash'), 'gemini-pro')
  assert.equal(agyModelFrom(last, 'claude-sonnet'), 'claude-sonnet')
  assert.equal(agyModelFrom({}, 'gemini-flash'), 'gemini-flash')
  assert.equal(agyModelFrom({ agyModel: null }, null), null)
})

test('"No folder" starts in the projects folder, without a worktree even for a ticket', () => {
  assert.deepEqual(startRequest(form({ dir: null })).req, { dir: '/h/projects', agent: 'claude', model: 'opus', effort: 'medium', account: 'work' })
  const t = startRequest(form({ dir: null, key: 'PROJ-7', title: 'Login' })).req
  assert.equal(t.dir, '/h/projects')
  assert.equal(t.worktree, false)
  assert.equal(startRequest(form({ key: 'PROJ-7' })).req.worktree, true)
  // Nothing to remember here: the place of a start is kept apart (lib/place.mts).
  assert.equal(lastOf(form({ dir: null }), { model: 'opus', effort: 'medium' }, null).dir, undefined)
})

test('the last agent comes back only while it is installed', () => {
  assert.equal(agentFrom({ agent: 'agy' }, ['claude', 'agy']), 'agy')
  assert.equal(agentFrom({ agent: 'agy' }, ['claude']), 'claude')
  assert.equal(agentFrom({}, ['claude', 'agy']), 'claude')
})

test('stored choices that are not an object read as none', () => {
  assert.deepEqual(parseLast(null), {})
  assert.deepEqual(parseLast('not json'), {})
  assert.deepEqual(parseLast('[1]'), {})
  assert.deepEqual(parseLast('{"agent":"agy"}'), { agent: 'agy' })
})

test('with a ticket, typed words go along with /ticket; a typed slash command runs as it is', () => {
  assert.equal(promptFor('claude', 'PROJ-123', ''), '/ticket PROJ-123')
  assert.equal(promptFor('claude', 'PROJ-123', ' only the tests '), '/ticket PROJ-123 only the tests')
  assert.equal(promptFor('claude', 'PROJ-123', '/review'), '/review')
  assert.equal(promptFor('agy', 'PROJ-123', 'fix it'), 'fix it')
  assert.equal(promptFor('claude', '', 'fix it'), 'fix it')
  assert.equal(startRequest(form({ key: 'PROJ-123', prompt: 'only the tests' })).req.prompt, '/ticket PROJ-123 only the tests')
})

test('a ticket starts where it last did, else its named repo, its epic, then its project', () => {
  const d = { 'PROJ-1': '/r/one', 'epic:PROJ-9': '/r/epic', 'project:PROJ': '/r/proj' }
  assert.equal(suggestDir(d, 'PROJ-1', 'PROJ-9', '/r/named'), '/r/one')
  assert.equal(suggestDir(d, 'PROJ-2', 'PROJ-9', '/r/named'), '/r/named')
  assert.equal(suggestDir(d, 'PROJ-2', 'PROJ-9', null), '/r/epic')
  assert.equal(suggestDir(d, 'PROJ-2', null, null), '/r/proj')
  assert.equal(suggestDir(d, 'OTHER-2', null, null), null)
})

test('a start is remembered for the ticket, its epic and its project', () => {
  assert.equal(projectOf('proj-12'), 'PROJ')
  assert.deepEqual(rememberDir({ 'project:PROJ': '/r/old' }, 'PROJ-3', 'PROJ-9', '/r/new'), {
    'PROJ-3': '/r/new',
    'epic:PROJ-9': '/r/new',
    'project:PROJ': '/r/new'
  })
  assert.deepEqual(rememberDir({}, 'PROJ-3', null, '/r/a'), { 'PROJ-3': '/r/a', 'project:PROJ': '/r/a' })
})

test('the selected Codex profile travels with Codex starts only', () => {
  const scoped = form({ agent: 'codex', codexProfile: 'team', codexModel: 'gpt-test', codexEffort: 'high' })
  assert.deepEqual(startRequest(scoped).req, { dir: '/r/app', agent: 'codex', codexProfile: 'team', model: 'gpt-test', effort: 'high' })
  assert.equal(startRequest({ ...scoped, agent: 'claude' }).req.codexProfile, undefined)
  assert.equal(startRequest({ ...scoped, codexProfile: undefined }).req.codexProfile, undefined)
  assert.equal(lastOf(scoped, { model: 'opus', effort: 'medium' }, null).codexProfile, 'team')
})
