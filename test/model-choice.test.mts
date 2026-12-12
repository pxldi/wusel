// Auto model choice, the pure part (shared/model-choice.mts): reading the classifier's answer, the labels, the tier
// table with agents that are missing, when a session escalates (once), how a session ended, and the history table.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  aggregate,
  asksStronger,
  briefOf,
  classifyInput,
  escalationDue,
  type Escalation,
  historyLines,
  MODEL_CHOICE_DEFAULTS,
  type ModelPick,
  type ModelRecord,
  normalLabel,
  outcomeOf,
  parseClassified,
  parseModelChoice,
  parseRecords,
  patchModelChoice,
  pickLine,
  recentByModel,
  resolveTier,
  signalsFrom
} from '../shared/model-choice.mts'

test('the classifier answer: JSON alone, in prose or a code fence; a bad tier or broken JSON gives null', () => {
  assert.deepEqual(parseClassified('{"tier":"light","label":"Docs","reason":"one line in the README"}'), { tier: 'light', label: 'docs', reason: 'one line in the README', questions: [], notes: [] })
  assert.deepEqual(parseClassified('Here:\n```json\n{"tier": "Heavy", "label": "Bug Fix", "reason": "race in the scheduler"}\n```'), {
    tier: 'heavy',
    label: 'bugfix',
    reason: 'race in the scheduler',
    questions: [],
    notes: []
  })
  assert.equal(parseClassified('{"tier":"huge","label":"x","reason":"y"}'), null)
  assert.equal(parseClassified('{"tier":"light",'), null)
  assert.equal(parseClassified('light'), null)
  assert.equal(parseClassified(''), null)
  // No label: "other"; a long reason is cut.
  const r = parseClassified(`{"tier":"standard","reason":"${'word '.repeat(60)}"}`)!
  assert.equal(r.label, 'other')
  assert.ok(r.reason.length <= 140 && r.reason.endsWith('…'))
})

test('labels: lowercase, hyphenated, synonyms merged, short', () => {
  assert.equal(normalLabel('UI fix'), 'ui-fix')
  assert.equal(normalLabel('bug_fix'), 'bugfix')
  assert.equal(normalLabel('Feature'), 'new-feature')
  assert.equal(normalLabel('Documentation'), 'docs')
  assert.equal(normalLabel('asset pipeline'), 'asset-pipeline')
  assert.equal(normalLabel('  Rückbau / Café  '), 'ruckbau-cafe')
  assert.equal(normalLabel('a-very-long-label-that-goes-on-and-on'), 'a-very-long-label-that-g')
  assert.equal(normalLabel('!!!'), 'other')
  assert.equal(normalLabel(42), 'other')
})

test('the tier table: defaults, agy missing or its slug gone, an agent the start names', () => {
  const cfg = parseModelChoice({ tiers: { light: { agent: 'agy', model: 'gemini-4-flash' } } })
  const none = { agy: false, agyModels: [] }
  const both = { agy: true, agyModels: ['gemini-4-flash', 'gemini-4-pro'] }
  assert.deepEqual(resolveTier('light', cfg, both), { agent: 'agy', model: 'gemini-4-flash', effort: null, note: null })
  // Not installed: the Claude Code default of that tier.
  assert.deepEqual(resolveTier('light', cfg, none), { ...MODEL_CHOICE_DEFAULTS.tiers.light, note: 'Antigravity is not installed' })
  // Installed, but the slug is no longer offered: agy's own model.
  const gone = resolveTier('light', cfg, { agy: true, agyModels: ['gemini-5'] })
  assert.equal(gone.agent, 'agy')
  assert.equal(gone.model, null)
  assert.match(gone.note!, /not among/)
  // Models not known yet: the slug stands.
  assert.equal(resolveTier('light', cfg, { agy: true, agyModels: [] }).model, 'gemini-4-flash')
  // A start that names Claude Code keeps it.
  assert.deepEqual(resolveTier('light', cfg, both, 'claude'), { ...MODEL_CHOICE_DEFAULTS.tiers.light, note: null })
  // One that names agy on a Claude tier gets agy's own model; without agy, Claude.
  assert.deepEqual(resolveTier('heavy', cfg, both, 'agy'), { agent: 'agy', model: null, effort: null, note: null })
  assert.equal(resolveTier('heavy', cfg, none, 'agy').agent, 'claude')
  assert.deepEqual(resolveTier('standard', cfg, none), { agent: 'claude', model: 'opus', effort: 'medium', note: null })
})

test('Codex Auto tiers use model-specific effort and keep the existing helper restrictions', () => {
  const available = {
    agy: false,
    agyModels: [],
    codex: true,
    codexModels: [
      { id: 'gpt-fast', name: 'Fast', efforts: ['minimal', 'medium'], defaultEffort: 'minimal', isDefault: true },
      { id: 'gpt-deep', name: 'Deep', efforts: ['medium', 'ultra'], defaultEffort: 'medium' }
    ],
    codexDefaults: { model: 'gpt-fast', effort: 'medium' }
  }
  const config = patchModelChoice(MODEL_CHOICE_DEFAULTS, {
    tiers: { light: { agent: 'codex' }, heavy: { agent: 'codex', model: 'gpt-deep', effort: 'ultra' } }
  })
  assert.deepEqual(resolveTier('light', config, available), { agent: 'codex', model: 'gpt-fast', effort: 'medium', note: null })
  assert.deepEqual(resolveTier('heavy', config, available), { agent: 'codex', model: 'gpt-deep', effort: 'ultra', note: null })
  assert.deepEqual(resolveTier('standard', config, available, 'codex'), { agent: 'codex', model: 'gpt-fast', effort: 'medium', note: null })
  const otherwise = resolveTier('heavy', config, available, null, true)
  assert.equal(otherwise.agent, 'claude')
  assert.match(otherwise.note!, /not available for LARP helpers/)
  assert.equal(resolveTier('heavy', config, { ...available, codexHelpers: true }, null, true).agent, 'codex')

  const unsupported = parseModelChoice({ tiers: { heavy: { agent: 'codex', model: 'gpt-deep', effort: 'minimal' } } })
  assert.deepEqual(resolveTier('heavy', unsupported, available), {
    agent: 'codex', model: 'gpt-deep', effort: 'medium', note: 'minimal reasoning is not available on gpt-deep'
  })
  const retired = parseModelChoice({ tiers: { heavy: { agent: 'codex', model: 'retired', effort: 'ultra' } } })
  assert.deepEqual(resolveTier('heavy', retired, available), {
    agent: 'codex', model: 'gpt-fast', effort: 'medium', note: "retired is not among Codex's models"
  })
  assert.throws(() => patchModelChoice(config, { tiers: { heavy: { agent: 'codex', model: 'gpt-deep', effort: 'extreme' } } }), /Codex reasoning effort/)
})

test('config: broken values fall back, a patch is checked', () => {
  const c = parseModelChoice({ tiers: { heavy: { agent: 'claude', model: 'bad model!', effort: 'extreme' } }, helpers: false })
  assert.deepEqual(c.tiers.heavy, MODEL_CHOICE_DEFAULTS.tiers.heavy)
  assert.equal(c.helpers, false)
  assert.equal(c.escalate, true)
  const p = patchModelChoice(c, { tiers: { light: { agent: 'claude', model: 'haiku', effort: 'low' } }, escalate: false })
  assert.deepEqual(p.tiers.light, { agent: 'claude', model: 'haiku', effort: 'low' })
  assert.equal(p.escalate, false)
  assert.deepEqual(p.tiers.standard, c.tiers.standard)
  assert.throws(() => patchModelChoice(c, { tiers: { huge: { agent: 'claude' } } }), /no tier/)
  assert.throws(() => patchModelChoice(c, { tiers: { light: { agent: 'gpt' } } }), /claude, agy or codex/)
  assert.throws(() => patchModelChoice(c, { helpers: 'yes' }), /true or false/)
  assert.throws(() => patchModelChoice(c, { other: 1 }), /no setting/)
})

const pick = (tier: ModelPick['tier']): ModelPick => ({ tier, label: 'docs', reason: 'r', agent: 'claude', model: 'sonnet', effort: 'medium', by: 'classifier', at: '2026-12-11T10:00:00Z' })
const esc = (state: Escalation['state']): Escalation => ({ state, kind: 'stuck', why: 'w', from: 'light', to: 'standard', agent: 'claude', model: 'opus', effort: 'medium', how: 'switch', at: '2026-12-11T10:00:00Z' })

test('escalation: only a picked lower tier, at two repeats, stuck or asked; never twice on its own', () => {
  const s = { pick: pick('light'), running: true }
  assert.equal(escalationDue(s, { errors: 1, asked: false }), null)
  assert.equal(escalationDue(s, { errors: 2, errorText: 'npm test failed', asked: false })!.kind, 'errors')
  assert.equal(escalationDue({ ...s, stuck: { k: 'quiet', text: 'working, nothing new for 15+ min' } }, { errors: 0, asked: false })!.kind, 'stuck')
  // A full context is not something a stronger model fixes.
  assert.equal(escalationDue({ ...s, stuck: { k: 'context', text: 'context 95 % full' } }, { errors: 0, asked: false }), null)
  assert.equal(escalationDue(s, { errors: 0, asked: true })!.kind, 'asked')
  // Heavy has nowhere to go; no pick, the manager, stopped or archived sessions never.
  assert.equal(escalationDue({ ...s, pick: pick('heavy') }, { errors: 5, asked: true }), null)
  assert.equal(escalationDue({ running: true }, { errors: 5, asked: true }), null)
  assert.equal(escalationDue({ ...s, running: false }, { errors: 5, asked: false }), null)
  assert.equal(escalationDue({ ...s, manager: true }, { errors: 5, asked: false }), null)
  // Once: proposed, done or taken back stops it for good.
  for (const st of ['proposed', 'done', 'undone'] as const) assert.equal(escalationDue({ ...s, escalation: esc(st) }, { errors: 5, asked: true }), null, st)
  // Dismissed: only an explicit ask brings it back.
  assert.equal(escalationDue({ ...s, escalation: esc('dismissed') }, { errors: 5, asked: false }), null)
  assert.equal(escalationDue({ ...s, escalation: esc('dismissed') }, { errors: 0, asked: true })!.kind, 'asked')
})

test('asking for a stronger model: English and German, not LARP notes', () => {
  assert.ok(asksStronger('Please use a stronger model for this.'))
  assert.ok(asksStronger('switch to a smarter model and try again'))
  assert.ok(asksStronger('Can you escalate the model?'))
  assert.ok(asksStronger('Nimm bitte ein stärkeres Modell'))
  assert.ok(!asksStronger('The model is stronger now'))
  assert.ok(!asksStronger('[larp manager] use a stronger model'))
  assert.ok(!asksStronger('<task-notification>use a stronger model</task-notification>'))
  assert.ok(!asksStronger('Add a stronger password rule to the user model'))
})

test('how a session ended', () => {
  assert.equal(outcomeOf({}, 3, false), 'done')
  assert.equal(outcomeOf({}, 0, false), 'abandoned')
  assert.equal(outcomeOf({}, 3, true), 'abandoned')
  assert.equal(outcomeOf({ pr: { state: 'closed' } }, 3, false), 'abandoned')
  assert.equal(outcomeOf({ pr: { state: 'merged' } }, 3, false), 'done')
  assert.equal(outcomeOf({ archiveReason: 'gave up' }, 3, false), 'abandoned')
  assert.equal(outcomeOf({ stuck: { k: 'quiet' } }, 3, false), 'abandoned')
  assert.equal(outcomeOf({ escalation: esc('done') }, 3, false), 'escalated')
  assert.equal(outcomeOf({ escalation: esc('done') }, 3, false, { ignoreEscalation: true }), 'done')
  assert.equal(outcomeOf({ escalation: esc('undone') }, 3, false), 'done')
})

const rec = (id: string, label: string, tier: ModelRecord['tier'], outcome: ModelRecord['outcome'], usd: number | null, extra: Partial<ModelRecord> = {}): ModelRecord => ({
  id,
  at: '2026-12-11T10:00:00Z',
  label,
  tier,
  agent: 'claude',
  model: tier === 'light' ? 'sonnet' : 'opus',
  project: null,
  outcome,
  turns: 3,
  usd,
  ...extra
})

test('the history table: tier that worked, first-time rate, average cost; escalations count for both tiers', () => {
  const records = [
    rec('1', 'docs', 'light', 'done', 0.1),
    rec('2', 'docs', 'light', 'done', 0.3),
    rec('3', 'docs', 'light', 'abandoned', 0.2),
    rec('4', 'bugfix', 'light', 'escalated', 0.4, { endTier: 'standard', endOk: true }),
    rec('5', 'bugfix', 'standard', 'done', 1.0),
    rec('6', 'bugfix', 'standard', 'done', null, { agent: 'agy', model: null }),
    rec('7', 'refactor', 'heavy', 'abandoned', 2)
  ]
  const t = aggregate(records)
  const docs = t.find((l) => l.label === 'docs')!
  assert.equal(docs.runs, 3)
  assert.equal(docs.worked, 'light')
  assert.equal(Math.round(docs.rate * 100), 67)
  assert.equal(Math.round(docs.avgUsd! * 100), 20)
  const bug = t.find((l) => l.label === 'bugfix')!
  assert.equal(bug.runs, 3)
  assert.equal(bug.worked, 'standard')
  assert.deepEqual(
    bug.tiers.map((x) => [x.tier, x.ok, x.runs]),
    [
      ['light', 0, 1],
      ['standard', 3, 3]
    ]
  )
  // The agy run has no cost: left out of the average.
  assert.equal(Math.round(bug.avgUsd! * 100), 70)
  assert.equal(t.find((l) => l.label === 'refactor')!.worked, null)
  // Light finished 5 of 6, standard 1 of 1: light worked (the cheapest tier at 75 % or more).
  const docs6 = aggregate([...[1, 2, 3, 4, 5].map((i) => rec(`d${i}`, 'docs', 'light', 'done', 0.1)), rec('d6', 'docs', 'light', 'escalated', 0.1, { endTier: 'standard', endOk: true })])
  assert.equal(docs6[0].worked, 'light')
  // Below 75 % everywhere: the best rate.
  assert.equal(aggregate([rec('x1', 'x', 'light', 'done', 0), rec('x2', 'x', 'light', 'abandoned', 0), rec('x3', 'x', 'standard', 'done', 0), rec('x4', 'x', 'standard', 'done', 0), rec('x5', 'x', 'standard', 'abandoned', 0)])[0].worked, 'standard')
  // Most runs first.
  assert.deepEqual(t.map((l) => l.label), ['bugfix', 'docs', 'refactor'])
  assert.deepEqual(historyLines(records, 2), ['bugfix: light 0 of 1, standard 3 of 3; worked: standard', 'docs: light 2 of 3; worked: light'])
  const recent = recentByModel(records, Date.parse('2026-12-12T10:00:00Z'))
  assert.deepEqual(recent.find((m) => m.model === 'Sonnet'), { model: 'Sonnet', sessions: 4, done: 2, escalated: 1, abandoned: 1, usd: 1 })
  assert.equal(recentByModel(records, Date.parse('2027-01-30T10:00:00Z')).length, 0)
  assert.equal(parseRecords([...records, { id: 'x' }, null, 'y']).length, records.length)
})

test('what the classifier reads: the brief, file-name facts, the history; a ticket title for a bare slash command', () => {
  const sig = signalsFrom(['src/a.ts', 'src/b.tsx', 'src/a.test.ts', 'README.md', 'scenes/main.tscn', 'player.gd'], true)
  assert.deepEqual(sig, { files: 6, languages: ['TypeScript', 'Markdown', 'Godot scene', 'GDScript'], tests: true, git: true })
  assert.equal(signalsFrom(['main.py', 'util.py'], false).tests, false)
  assert.ok(signalsFrom(['pkg/x_test.go'], true).tests)
  const input = classifyInput({ brief: 'Fix the typo in the README', signals: sig, history: ['docs: light 2 of 3; worked: light'] })
  assert.match(input, /<task>\nFix the typo in the README\n<\/task>/)
  assert.match(input, /6 files \(small\)/)
  assert.match(input, /- docs: light 2 of 3/)
  assert.ok(classifyInput({ brief: 'x'.repeat(5000), signals: null, history: [] }).includes('…'))
  assert.equal(briefOf({ prompt: '/ticket ACME-1', title: 'Totals rounded twice', key: 'ACME-1' }), 'ACME-1: Totals rounded twice')
  assert.equal(briefOf({ prompt: '/ticket ACME-1 only the cart', title: 'Totals rounded twice', key: 'ACME-1' }), 'ACME-1: Totals rounded twice\n\nonly the cart')
  assert.equal(briefOf({ prompt: 'Rename the button' }), 'Rename the button')
  assert.equal(briefOf({ prompt: '/compact' }), '')
  assert.equal(pickLine({ ...pick('light'), label: 'docs', reason: 'a one-line README fix' }), 'Auto: Sonnet · medium (light, docs): a one-line README fix')
})
