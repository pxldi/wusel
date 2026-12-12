// Codex owns the login. LARP reads only the readiness status and plan limits from its App Server.
import { createRequire } from 'node:module'
import type { AccountUsage, UsageWindow } from '../shared/accounts.mts'
import { DEFAULT_CODEX_PROFILE, codexProfileUsageId, type CodexProfile } from '../shared/codex-profiles.mts'
import { codexProfileEnv } from './codex-profiles.mts'
import type { CodexAccountStatus } from '../shared/setup.ts'
import { withCodexAppServer } from './codex-app-server.mts'

const require = createRequire(import.meta.url)
const TTL = 60_000

type AccountRead = { account: { type: string } | null; requiresOpenaiAuth: boolean }
type Window = { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null }
type Bucket = { limitId: string | null; limitName: string | null; primary: Window | null; secondary: Window | null }
type LimitsRead = { rateLimits: Bucket; rateLimitsByLimitId: Record<string, Bucket | undefined> | null }

function bundled(): boolean {
  try {
    require.resolve('@openai/codex/package.json')
    return true
  } catch {
    return false
  }
}

function titleOf(minutes: number | null, backup: string): string {
  if (!minutes || !Number.isFinite(minutes) || minutes < 1) return backup
  if (minutes === 7 * 24 * 60) return 'Week'
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}d`
  if (minutes % 60 === 0) return `${minutes / 60}h`
  return `${minutes}m`
}

/** The current multi-bucket response takes precedence over its backward-compatible mirror. */
export function mapCodexLimits(reply: LimitsRead): UsageWindow[] {
  const limits = Object.entries(reply.rateLimitsByLimitId ?? {}).filter((entry): entry is [string, Bucket] => !!entry[1])
  const buckets: [string, Bucket][] = limits.length ? limits : [[reply.rateLimits.limitId ?? 'codex', reply.rateLimits]]
  const windows: UsageWindow[] = []
  for (const [id, bucket] of buckets) {
    const name = id === 'codex' ? null : bucket.limitName?.trim() || id
    for (const [role, window] of [['Primary', bucket.primary], ['Secondary', bucket.secondary]] as const) {
      if (!window || !Number.isFinite(window.usedPercent)) continue
      const title = titleOf(window.windowDurationMins, role)
      const reset = typeof window.resetsAt === 'number' && window.resetsAt > 0 ? new Date(window.resetsAt * 1000) : null
      windows.push({
        label: name ? `${title} · ${name}` : title,
        pct: window.usedPercent,
        resetsAt: reset && Number.isFinite(reset.getTime()) ? reset.toISOString() : null
      })
    }
  }
  return windows
}

const accountChecks = new Map<string | null, { at: number; answer: Promise<CodexAccountStatus> }>()
const quotas = new Map<string, { at: number; home: string | null; name: string; answer: Promise<AccountUsage | null> }>()

export function codexAccountStatus(fresh = false, profile: CodexProfile = DEFAULT_CODEX_PROFILE, now = Date.now()): Promise<CodexAccountStatus> {
  const accountCheck = accountChecks.get(profile.home)
  if (fresh) quotas.delete(profile.id)
  if (accountCheck && !fresh && now - accountCheck.at < TTL) return accountCheck.answer
  if (!bundled()) return Promise.resolve({ found: false, loggedIn: null })
  const answer = withCodexAppServer(async (app) => {
    const { account, requiresOpenaiAuth } = await app.request<AccountRead>('account/read', { refreshToken: false })
    return { found: true, loggedIn: account ? true : requiresOpenaiAuth ? false : null }
  }, codexProfileEnv(process.env, profile.home)).catch(() => ({ found: true, loggedIn: null }))
  accountChecks.set(profile.home, { at: now, answer })
  return answer
}

export function codexUsage(profile: CodexProfile = DEFAULT_CODEX_PROFILE, now = Date.now()): Promise<AccountUsage | null> {
  const quota = quotas.get(profile.id)
  if (quota && quota.home === profile.home && quota.name === profile.name && now - quota.at < TTL) return quota.answer
  const identity = { id: codexProfileUsageId(profile.id), name: profile.name, provider: 'codex' } as const
  if (!bundled()) return Promise.resolve(null)
  const base = { account: identity, updatedAt: new Date(now).toISOString() }
  const unavailable = { ...base, updatedAt: null, windows: [], problem: 'Usage not available' }
  const answer = withCodexAppServer(async (app) => {
    const { account } = await app.request<AccountRead>('account/read', { refreshToken: false })
    if (account?.type !== 'chatgpt') return null
    const windows = mapCodexLimits(await app.request<LimitsRead>('account/rateLimits/read', {}))
    return windows.length ? { ...base, windows, problem: null } : unavailable
  }, codexProfileEnv(process.env, profile.home)).catch(() => unavailable)
  quotas.set(profile.id, { at: now, home: profile.home, name: profile.name, answer })
  return answer
}
