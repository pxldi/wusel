// Auto model choice in the daemon (daemon/model-choice.mts, daemon/classify.mts) with a fake claude: the pick sets
// model and effort at the start, a failed or slow classifier never stops it (standard), helpers get Auto by default,
// a resume keeps the pick, one escalation per session (card, Switch, Not now, Auto with the manager's log and Undo),
// and the history of archived sessions.
import { tmp } from './isolate.mts'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Account } from '../shared/accounts.mts'
import type { DaemonEvent, Session, TranscriptItem } from '../shared/protocol.ts'
import { MANAGER_DEFAULTS, type ManagerAction, type ManagerConfig } from '../shared/manager.mts'
import { AUTO_DEFAULTS } from '../shared/manager-auto.mts'
import { type Classified, MODEL_CHOICE_DEFAULTS, type ModelChoiceConfig, parseModelChoice } from '../shared/model-choice.mts'
import { fakeCli } from './fake-cli.mts'
import { rmTmp } from './rm-tmp.mts'

process.env.FAKE_DIR = join(tmp, 'fake')
mkdirSync(process.env.FAKE_DIR, { recursive: true })
const { Sessions, STATE } = await import('../daemon/sessions.mts')
const { Manager } = await import('../daemon/manager.mts')
const { ModelChoice } = await import('../daemon/model-choice.mts')
const { classify } = await import('../daemon/classify.mts')
const { CostLedger } = await import('../daemon/costs.mts')

const fake = fakeCli(tmp, { argv: '$FAKE_DIR/$LARP_SESSION.argv', input: '$FAKE_DIR/$LARP_SESSION.in', stay: true })
const repo = join(tmp, 'acme-docs')
mkdirSync(join(repo, 'src'), { recursive: true })
writeFileSync(join(repo, 'README.md'), '# acme\n')
writeFileSync(join(repo, 'src', 'cart.ts'), 'export {}\n')

const account: Account = { id: 'only', name: 'Only', provider: 'claude', configDir: join(tmp, 'claude-config') }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(what: string, ok: () => boolean, ms = 6000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (ok()) return
  throw new Error(`timed out: ${what}`)
}
const read = (f: string): string => (existsSync(f) ? readFileSync(f, 'utf8') : '')
const typed = (id: string): string => read(join(process.env.FAKE_DIR!, `${id}.in`))
const argv = (id: string): string[] => read(join(process.env.FAKE_DIR!, `${id}.argv`)).split('\n')
const flag = (id: string, f: string): string | null => {
  const a = argv(id)
  const i = a.indexOf(f)
  return i < 0 ? null : a[i + 1]
}
/** The session's last launch was a resume on this model and effort. */
const resumedOn = (id: string, model: string, effort: string): boolean => argv(id).includes('--resume') && flag(id, '--model') === model && flag(id, '--effort') === effort

// The classifier stand-in: answers by the brief; "fail" gives no answer.
const asked: { brief: string; history: string[] }[] = []
const answer = (brief: string): Classified | null => {
  if (/fail/.test(brief)) return null
  if (/typo|readme/i.test(brief)) return { tier: 'light', label: 'docs', reason: 'a one-line README fix' }
  if (/race|crash/i.test(brief)) return { tier: 'heavy', label: 'bugfix', reason: 'hard debugging' }
  return { tier: 'standard', label: 'new-feature', reason: 'ordinary feature work' }
}
let mc: ModelChoiceConfig = MODEL_CHOICE_DEFAULTS
let agyThere = false
let codexThere = false
const codexModels = [
  { id: 'gpt-fast', name: 'Fast', efforts: ['minimal', 'medium'], defaultEffort: 'minimal', isDefault: true },
  { id: 'gpt-deep', name: 'Deep', efforts: ['medium', 'ultra'], defaultEffort: 'medium' }
]
const told: ManagerAction[] = []
let cfg: ManagerConfig = { ...MANAGER_DEFAULTS, on: false }
const a = new Sessions(
  {
    claude: fake.command,
    remoteControl: false,
    args: fake.args,
    autoCompactWindow: null,
    model: 'opus',
    effort: 'medium',
    accounts: async () => [account],
    noteDelays: [30],
    settleMs: 0,
    managerRole: (s) => m.role(s),
    onItems: (s, items) => m.items(s, items),
    models: { pick: (req, parent) => models.pick(req, parent), helpers: async () => mc.helpers }
  },
  (e: DaemonEvent) => {
    m.observe(e)
    models.observe(e)
  }
)
const m = new Manager(a, { config: async () => cfg, gatherMs: 300, everyMs: 600, stuckEveryMs: 100000, dir: join(tmp, 'manager'), told: (x) => void told.push(x), undoModel: (s) => models.undo(s) })
const models = new ModelChoice({
  sessions: a,
  config: async () => mc,
  available: async () => ({
    agy: agyThere,
    agyModels: agyThere ? ['gemini-flash'] : [],
    codex: codexThere,
    codexModels: codexThere ? codexModels : []
  }),
  accounts: async () => [account],
  configDirOf: () => null,
  signedIn: () => null,
  claude: fake.command,
  dir: join(tmp, 'models'),
  ledger: new CostLedger(),
  projectOf: () => 'Acme',
  autoGate: () => m.auto.gate('escalate'),
  log: (x) => m.log(x),
  undoAction: (id) => m.undo(id),
  classify: async (c) => {
    asked.push({ brief: c.brief, history: c.history })
    return { result: answer(c.brief), usd: 0.0002, model: 'claude-haiku-5-5' }
  },
  typeGapMs: 150
})
await m.load()
await models.load()
after(() => {
  m.stop()
  models.stop()
  a.stopAll()
  return rmTmp(tmp)
})

/** The fake claude writes its argv once node has started it, a moment after start() returns (agy is no fake). */
const started = async (s: Session): Promise<Session> => {
  if ((s.agent ?? 'claude') === 'claude') await until(`${s.id} launched`, () => argv(s.id).length > 1)
  return s
}
const start = async (prompt: string, extra: Record<string, unknown> = {}): Promise<Session> =>
  started(await a.start({ dir: repo, prompt, model: 'auto', account: 'only', ...extra }))
const fail = (n: number): TranscriptItem[] =>
  Array.from({ length: n }, (_, i) => ({ k: 'result' as const, id: `r${Date.now()}${i}`, at: new Date().toISOString(), ok: false, text: 'npm test: 3 failing' }) as TranscriptItem)

test('Auto at the start: the tier sets model and effort, and the pick says why', async () => {
  const s = await start('Fix the typo in the README')
  assert.equal(flag(s.id, '--model'), 'sonnet')
  assert.equal(flag(s.id, '--effort'), 'medium')
  assert.deepEqual([s.pick!.tier, s.pick!.label, s.pick!.by, s.pick!.reason], ['light', 'docs', 'classifier', 'a one-line README fix'])
  const h = await start('A race in the job queue crashes the worker')
  assert.equal(flag(h.id, '--model'), 'opus')
  assert.equal(flag(h.id, '--effort'), 'high')
  // A start that names its model gets no pick.
  const own = await started(await a.start({ dir: repo, prompt: 'Fix the typo', model: 'haiku', effort: 'low', account: 'only' }))
  assert.equal(own.pick, undefined)
  assert.equal(flag(own.id, '--model'), 'haiku')
})

test('a failed or hanging classifier never stops the start: standard, with the reason', async () => {
  const s = await start('this one should fail')
  assert.equal(s.pick!.tier, 'standard')
  assert.equal(s.pick!.by, 'fallback')
  assert.equal(flag(s.id, '--model'), 'opus')
  assert.equal(flag(s.id, '--effort'), 'medium')
  // No brief at all: no call.
  const before = asked.length
  const blank = await a.start({ dir: repo, model: 'auto', account: 'only' })
  assert.equal(asked.length, before)
  assert.match(blank.pick!.reason, /no brief/)
})

// The classifier starts the CLI as one program, so its fake has to be one; a sh script cannot run on Windows.
test('the real classifier call: JSON answer read; a CLI that hangs or fails gives null within the timeout', { skip: process.platform === 'win32' && 'needs a sh fake CLI' }, async () => {
  const cli = join(tmp, 'classify-cli')
  const out = { type: 'result', is_error: false, result: '{"tier":"light","label":"UI fix","reason":"button colour"}', total_cost_usd: 0.0003, modelUsage: { 'claude-haiku-5-5': {} } }
  writeFileSync(join(tmp, 'classify.out'), JSON.stringify(out))
  writeFileSync(
    cli,
    `#!/bin/sh\ncat > "${tmp}/classify.stdin"\nprintf '%s\\n' "$@" > "${tmp}/classify.argv"\ncase "$CLASSIFY_MODE" in hang) sleep 30;; fail) exit 1;; esac\ncat "${tmp}/classify.out"\n`
  )
  chmodSync(cli, 0o755)
  const call = { claude: cli, configDir: null, brief: 'Make the save button blue', signals: null, history: ['ui-fix: light 3 of 3; worked: light'], cwd: join(tmp, 'classify') }
  const ok = await classify(call)
  assert.deepEqual(ok, { result: { tier: 'light', label: 'ui-fix', reason: 'button colour', questions: [], notes: [] }, usd: 0.0003, model: 'claude-haiku-5-5' })
  assert.match(read(join(tmp, 'classify.stdin')), /<task>\nMake the save button blue\n<\/task>[\s\S]*- ui-fix: light 3 of 3/)
  const args = read(join(tmp, 'classify.argv')).split('\n')
  for (const f of ['-p', '--no-session-persistence', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands']) assert.ok(args.includes(f), f)
  assert.equal(args[args.indexOf('--model') + 1], 'haiku')
  process.env.CLASSIFY_MODE = 'hang'
  const t0 = Date.now()
  assert.equal((await classify({ ...call, timeoutMs: 300 })).result, null)
  assert.ok(Date.now() - t0 < 3000)
  process.env.CLASSIFY_MODE = 'fail'
  assert.equal((await classify(call)).result, null)
  delete process.env.CLASSIFY_MODE
})

test('helpers get Auto when they name no model, unless it is off; a missing agy falls back to Claude Code', { skip: process.platform === 'win32' && 'agy is Linux-only for now' }, async () => {
  const lead = await a.start({ dir: repo, prompt: 'Lead the docs work', model: 'opus', account: 'only' })
  const h = await started(await a.start({ dir: repo, prompt: 'Fix the typo in the README intro', parent: lead.id }))
  assert.equal(h.pick?.tier, 'light')
  assert.equal(flag(h.id, '--model'), 'sonnet')
  mc = parseModelChoice({ helpers: false })
  const h2 = await started(await a.start({ dir: repo, prompt: 'Fix the typo in the README footer', parent: lead.id }))
  assert.equal(h2.pick, undefined)
  // Light set to agy, agy not installed: the Claude Code default of the tier.
  mc = parseModelChoice({ tiers: { light: { agent: 'agy', model: 'gemini-flash' } } })
  const c = await start('Fix the typo in the docs')
  assert.equal(c.agent ?? 'claude', 'claude')
  assert.equal(flag(c.id, '--model'), 'sonnet')
  assert.match(c.pick!.note!, /not installed/)
  // With agy there: an agy session on its slug.
  agyThere = true
  const g = await start('Fix the typo in the changelog')
  assert.equal(g.agent, 'agy')
  assert.equal(g.pick!.model, 'gemini-flash')
  a.kill(g)
  agyThere = false
  mc = MODEL_CHOICE_DEFAULTS
})

test('Codex Auto starts on the configured tier and escalation changes the same thread', async () => {
  codexThere = true
  mc = parseModelChoice({
    tiers: {
      standard: { agent: 'codex', model: 'gpt-fast', effort: 'minimal' },
      heavy: { agent: 'codex', model: 'gpt-deep', effort: 'ultra' }
    }
  })
  try {
    // An empty session lets us exercise the daemon without opening a network turn.
    const s = await a.start({ dir: repo, model: 'auto' })
    assert.deepEqual([s.agent, s.pick?.tier, s.live?.model, s.live?.effort], ['codex', 'standard', 'gpt-fast', 'minimal'])
    const thread = 'existing-codex-thread'
    s.agentId = thread
    s.escalation = await models.target(s, 'asked', 'User requested a stronger model')
    assert.equal(s.escalation?.how, 'switch')
    await models.act(s, 'apply')
    assert.deepEqual([s.live?.model, s.live?.effort, s.agentId, s.running], ['gpt-deep', 'ultra', thread, true])
    await models.act(s, 'undo')
    assert.deepEqual([s.live?.model, s.live?.effort, s.agentId, s.running], ['gpt-fast', 'minimal', thread, true])
    await a.stopped(s)
    await a.resume(s)
    assert.deepEqual([s.live?.model, s.live?.effort, s.agentId], ['gpt-fast', 'minimal', thread])

    const lead = await started(await a.start({ dir: repo, model: 'opus' }))
    const checked = await models.check({ dir: repo, prompt: 'Implement ordinary work', parent: lead.id }, lead)
    assert.equal(checked.pick!.agent, 'claude')
    assert.match(checked.pick!.note!, /not available for LARP helpers/)
  } finally {
    codexThere = false
    mc = MODEL_CHOICE_DEFAULTS
  }
})

test('a resume keeps the model the session ran on', async () => {
  const s = await start('Fix the typo in CONTRIBUTING')
  await a.stopped(s)
  await a.resume(s)
  await until('resumed', () => argv(s.id).includes('--resume'))
  assert.equal(flag(s.id, '--model'), 'sonnet')
  assert.equal(flag(s.id, '--effort'), 'medium')
})

test('escalation: two repeats give a card; Switch restarts on the stronger model; never a second card', async () => {
  const s = await start('Fix the typo in the install guide')
  models.items(s, fail(1))
  await sleep(50)
  assert.equal(s.escalation, undefined)
  models.items(s, fail(1))
  await until('card', () => s.escalation?.state === 'proposed')
  assert.deepEqual([s.escalation!.from, s.escalation!.to, s.escalation!.model, s.escalation!.effort, s.escalation!.how], ['light', 'standard', 'opus', 'medium', 'switch'])
  await models.act(s, 'apply')
  // A resume with --model and --effort: typed /model would ask "Switch model?" and change the account's default.
  await until('restarted on opus', () => resumedOn(s.id, 'opus', 'medium'))
  assert.ok(!typed(s.id).includes('/model'))
  assert.equal(s.escalation!.state, 'done')
  assert.equal(s.escalation!.by, 'user')
  // Done: more failures and an explicit ask change nothing.
  models.items(s, fail(3))
  models.items(s, [{ k: 'user', id: 'u1', at: new Date().toISOString(), text: 'use a stronger model' }])
  await sleep(100)
  assert.equal(s.escalation!.state, 'done')
  // Undo from the card: back on the old model and effort.
  await models.act(s, 'undo')
  await until('back on sonnet', () => resumedOn(s.id, 'sonnet', 'medium'))
  assert.equal(s.escalation!.state, 'undone')
  models.items(s, fail(3))
  await sleep(100)
  assert.equal(s.escalation!.state, 'undone')
})

test('a switch while the session works waits for the turn end or a stuck mark; Undo before that restarts nothing', async () => {
  const s = await start('Fix the typo in the support page')
  s.status = 'working'
  models.items(s, fail(2))
  await until('card', () => s.escalation?.state === 'proposed')
  await models.act(s, 'apply')
  assert.equal(s.escalation!.state, 'done')
  assert.equal(s.escalation!.queued, true)
  await sleep(300)
  assert.ok(!argv(s.id).includes('--resume'))
  s.status = 'waiting'
  models.observe({ type: 'session', session: s })
  await until('restarted at the turn end', () => resumedOn(s.id, 'opus', 'medium'))
  assert.equal(s.escalation!.queued, false)
  // Working, then marked stuck (a turn that may never end): the restart does not wait.
  const q = await start('Fix the typo in the pricing table')
  q.status = 'working'
  models.items(q, fail(2))
  await until('card', () => q.escalation?.state === 'proposed')
  await models.act(q, 'apply')
  assert.equal(q.escalation!.queued, true)
  q.stuck = { k: 'quiet', text: 'working, nothing new for 15+ min', since: Date.now() }
  models.observe({ type: 'session', session: q })
  await until('restarted while stuck', () => resumedOn(q.id, 'opus', 'medium'))
  // Again on another session, taken back before the turn ends: nothing typed at all.
  const t = await start('Fix the typo in the about box')
  t.status = 'working'
  models.items(t, fail(2))
  await until('card', () => t.escalation?.state === 'proposed')
  await models.act(t, 'apply')
  await models.act(t, 'undo')
  assert.equal(t.escalation!.state, 'undone')
  t.status = 'waiting'
  models.observe({ type: 'session', session: t })
  await sleep(400)
  assert.ok(!argv(t.id).includes('--resume'))
})

test('Not now; only an explicit ask brings the card back; heavy never escalates', async () => {
  const s = await start('Fix the typo in the FAQ')
  models.items(s, fail(2))
  await until('card', () => s.escalation?.state === 'proposed')
  await models.act(s, 'dismiss')
  assert.equal(s.escalation!.state, 'dismissed')
  models.items(s, fail(3))
  await sleep(100)
  assert.equal(s.escalation!.state, 'dismissed')
  models.items(s, [{ k: 'user', id: 'u2', at: new Date().toISOString(), text: 'Please switch to a stronger model.' }])
  await until('asked card', () => s.escalation?.state === 'proposed' && s.escalation.kind === 'asked')
  const h = await start('A crash in the parser')
  models.items(h, fail(4))
  await sleep(100)
  assert.equal(h.escalation, undefined)
})

test('Auto level: the switch happens by itself, logged with Undo, once; off: a card', async () => {
  cfg = { ...MANAGER_DEFAULTS, on: false, level: 'auto', auto: { ...AUTO_DEFAULTS, models: true, perHour: 100 } }
  // The manager off: only a card.
  const c = await start('Fix the typo in the about page')
  models.items(c, fail(2))
  await until('card', () => c.escalation?.state === 'proposed')
  cfg = { ...cfg, on: true }
  await m.apply(cfg)
  const s = await start('Fix the typo in the pricing page')
  models.items(s, fail(2))
  await until('auto switch', () => s.escalation?.state === 'done')
  assert.equal(s.escalation!.by, 'auto')
  await until('restarted on opus', () => resumedOn(s.id, 'opus', 'medium'))
  const entry = told.find((x) => x.rule === 'autoModel' && x.session === s.id)!
  assert.ok(entry)
  assert.equal(entry.undo, 'model')
  assert.equal(s.escalation!.action, entry.id)
  // Undo from the manager's log.
  await m.undo(entry.id)
  assert.equal(s.escalation!.state, 'undone')
  await until('back on sonnet', () => resumedOn(s.id, 'sonnet', 'medium'))
  models.items(s, fail(5))
  await sleep(100)
  assert.equal(told.filter((x) => x.rule === 'autoModel' && x.session === s.id).length, 1)
  // The switch off: a card again.
  cfg = { ...cfg, auto: { ...cfg.auto, models: false } }
  await m.apply(cfg)
  const d = await start('Fix the typo in the terms')
  models.items(d, fail(2))
  await until('card', () => d.escalation?.state === 'proposed')
  cfg = { ...MANAGER_DEFAULTS, on: false }
  await m.apply(cfg)
})

test('learning: an archived picked session is recorded once with its outcome; the history feeds the next pick', async () => {
  const s = await start('Fix the typo in the glossary')
  a.rename(s, undefined, undefined, true)
  await until('recorded', () => models.history().some((r) => r.id === s.id))
  const r = models.history().find((x) => x.id === s.id)!
  assert.deepEqual([r.label, r.tier, r.model, r.project, r.outcome, r.turns], ['docs', 'light', 'sonnet', 'Acme', 'abandoned', 0])
  // Archived again after an unarchive: still one record.
  a.rename(s, undefined, undefined, false)
  a.rename(s, undefined, undefined, true)
  await sleep(100)
  assert.equal(models.history().filter((x) => x.id === s.id).length, 1)
  const file = JSON.parse(read(join(tmp, 'models', 'history.json'))) as unknown[]
  assert.ok(file.length >= 1)
  assert.ok(models.stats().labels.some((l) => l.label === 'docs'))
  await start('Fix the typo in the index')
  assert.ok(asked.at(-1)!.history.some((h) => h.startsWith('docs: light')))
  // A fallback pick has no label from the task: not recorded.
  const f = await start('this one should fail too')
  a.rename(f, undefined, undefined, true)
  await sleep(150)
  assert.ok(!models.history().some((x) => x.id === f.id))
})
