import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapCodexLimits } from '../daemon/codex-account.mts'
import { POLL_MS, UsagePoller } from '../src/main/usage.mts'
import { usageReport } from '../shared/usage-report.mts'
import type { AccountUsage } from '../shared/accounts.mts'

const RESET = Date.parse('2026-12-13T16:00:15Z') / 1000
const main = {
  limitId: 'codex', limitName: 'Codex',
  primary: { usedPercent: 17.5, windowDurationMins: 300, resetsAt: RESET },
  secondary: { usedPercent: 42, windowDurationMins: 10_080, resetsAt: null }
}
const scoped = {
  limitId: 'codex-other', limitName: 'Other model',
  primary: { usedPercent: 24, windowDurationMins: 300, resetsAt: 0 },
  secondary: null
}

test('Codex rate limits use the current bucket list without duplicating the legacy view', () => {
  const windows = mapCodexLimits({ rateLimits: main, rateLimitsByLimitId: { codex: main, 'codex-other': scoped } })
  assert.deepEqual(windows, [
    { label: '5h', pct: 17.5, resetsAt: '2026-12-13T16:00:15.000Z' },
    { label: 'Week', pct: 42, resetsAt: null },
    { label: '5h · Other model', pct: 24, resetsAt: null }
  ])
  assert.deepEqual(mapCodexLimits({ rateLimits: main, rateLimitsByLimitId: null }), windows.slice(0, 2))
})

test('Codex quota uses the existing meter and report, preserving a reading through a failed poll', async () => {
  let now = Date.parse('2026-12-13T15:00:00Z')
  let result: AccountUsage | null = {
    account: { id: '@codex', name: 'Codex', provider: 'codex' },
    windows: mapCodexLimits({ rateLimits: main, rateLimitsByLimitId: null }),
    problem: null,
    updatedAt: new Date(now).toISOString()
  }
  let offline = false
  const p = new UsagePoller({
    accounts: async () => [{ id: 'claude', name: 'Personal', provider: 'claude', configDir: '~/.claude' }],
    home: '/home/user',
    readText: async () => null,
    fetch: async () => { throw new Error('unexpected network request') },
    now: () => now,
    codex: async () => {
      if (offline) throw new Error('daemon unavailable')
      return result
    }
  }, () => {})
  const first = await p.poll()
  assert.deepEqual(first.map((u) => u.account.provider), ['claude', 'codex'])
  assert.deepEqual(usageReport({ accounts: [], list: first, agyInstalled: false, best: null, costs: null, only: 'codex', now }).accounts.map((a) => a.kind), ['codex'])
  now += POLL_MS
  offline = true
  assert.equal((await p.poll()).at(-1)?.account.provider, 'codex')
  now += POLL_MS
  offline = false
  result = null
  assert.deepEqual((await p.poll()).map((u) => u.account.provider), ['claude'])
  const q = new UsagePoller({ accounts: async () => [], home: '/home/user', readText: async () => null, fetch: async () => { throw new Error('unexpected network request') } }, () => {})
  q.seed(first)
  assert.deepEqual(q.list().map((u) => u.account.provider), ['claude', 'codex'])
})

test('each Codex profile keeps its own cached quota and forecast history', async () => {
  const now = Date.parse('2026-12-13T15:00:00Z')
  const meters = ['Codex', 'Team'].map((name, i): AccountUsage => ({
    account: { id: i ? '@codex:team' : '@codex', name, provider: 'codex' },
    windows: [{ label: '5h', pct: i ? 50 : 25, resetsAt: null }],
    problem: null,
    updatedAt: new Date(now).toISOString()
  }))
  const p = new UsagePoller({
    accounts: async () => [],
    home: '/home/user',
    readText: async () => null,
    fetch: async () => { throw new Error('unexpected network request') },
    now: () => now,
    codex: async () => meters
  }, () => {})
  p.seed(meters)
  assert.deepEqual(p.list().map((u) => u.account.name), ['Codex', 'Team'])
  const list = await p.poll()
  assert.deepEqual(list.map((u) => u.windows[0].pct), [25, 50])
  assert.equal(Object.keys(p.samples()).length, 2)
  assert.deepEqual(usageReport({ accounts: [], list, agyInstalled: false, best: null, costs: null, now }).accounts.map((a) => a.name), ['Codex', 'Team'])
})
