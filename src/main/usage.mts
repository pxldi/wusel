// Plan usage per account for the meters in the sidebar, fetched from Anthropic's OAuth usage endpoint with
// each account's own login. Claude Code keeps that login in <config dir>/.credentials.json and renews it
// itself while a session runs; LARP only reads the file (renewing would rotate the refresh token under
// Claude Code's feet), so an account whose token ran out shows "Sign-in expired" until a session renews it.
// The token goes to api.anthropic.com and nowhere else: not into logs, errors or the cache file.
// Antigravity and each Codex profile have their own quota meters from the daemon.
// Every answer is also kept as a reading per limit, so each limit carries a forecast (shared/usage-forecast.mts).
import { join } from 'node:path'
import { type Account, type AccountUsage, expandHome, mapUsage } from '../../shared/accounts.mts'
import { addSample, KEEP_MS, seriesKey, type UsageSample, withForecasts } from '../../shared/usage-forecast.mts'
import { APP_ID } from '../../shared/brand.mts'

export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
/** How often each account is asked; the endpoint answers 429 when asked too often. */
export const POLL_MS = 5 * 60_000
/** A refresh asked for sooner than this after the last one reuses the numbers it has. */
const MIN_GAP_MS = 60_000

export interface UsageDeps {
  accounts: () => Promise<Account[]>
  /** A file's text, or null when it is missing. */
  readText: (path: string) => Promise<string | null>
  fetch: (url: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>
  home: string
  now?: () => number
  /** The current Antigravity and Codex plan meters; null when there is no applicable login. */
  agy?: () => Promise<AccountUsage | null>
  codex?: () => Promise<AccountUsage[] | AccountUsage | null>
}

const OWN_LOGINS = ['agy', 'codex'] as const
type OwnLogin = (typeof OWN_LOGINS)[number]

type Oauth = { accessToken?: string; expiresAt?: number }

export class UsagePoller {
  private deps: UsageDeps
  private onChange: (u: AccountUsage[]) => void
  private known: Account[] = []
  private byId = new Map<string, AccountUsage>()
  private fetchedAt = new Map<string, number>()
  /** No request for this account before then (after a 429). */
  private notBefore = new Map<string, number>()
  private running: Promise<AccountUsage[]> | null = null
  private own = new Map<OwnLogin, AccountUsage[]>()
  private ownAt = new Map<OwnLogin, number>()
  /** Readings per limit (seriesKey), oldest first. */
  private series = new Map<string, UsageSample[]>()
  /** What onChange got last: a forecast can turn stale with no new answer, so a run compares with this. */
  private emitted = ''

  constructor(deps: UsageDeps, onChange: (u: AccountUsage[]) => void) {
    this.deps = deps
    this.onChange = onChange
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** The meters in account order, each limit with its forecast. */
  list(): AccountUsage[] {
    const claude = this.known.length
      ? this.known.map((a) => this.byId.get(a.id) ?? { account: pick(a), windows: [], problem: null, updatedAt: null })
      : [...this.byId.values()]
    const now = this.now()
    return [...claude, ...this.ownMeters()].map((u) => withForecasts(u, (k) => this.series.get(k), now))
  }

  private ownMeters(): AccountUsage[] {
    return OWN_LOGINS.flatMap((agent) => this.own.get(agent) ?? [])
  }

  /** The readings, for the cache file. Limits with nothing recent are left out. */
  samples(): Record<string, UsageSample[]> {
    const cut = this.now() - KEEP_MS
    return Object.fromEntries([...this.series].filter(([, v]) => (v[v.length - 1]?.at ?? 0) >= cut))
  }

  /** Readings from an earlier run (the cache file), so a restart keeps the pace. */
  seedSamples(cached: unknown): void {
    if (!cached || typeof cached !== 'object') return
    for (const [k, v] of Object.entries(cached as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue
      let out: UsageSample[] = []
      for (const x of v as Partial<UsageSample>[]) {
        if (typeof x?.at === 'number' && typeof x.pct === 'number') out = addSample(out, { at: x.at, pct: x.pct, resetsAt: typeof x.resetsAt === 'string' ? x.resetsAt : null })
      }
      if (out.length) this.series.set(k, out)
    }
  }

  /** A reading per limit from each answer; one already kept (same fetch time) adds nothing. */
  private record(u: AccountUsage): void {
    if (u.problem || !u.updatedAt) return
    const at = Date.parse(u.updatedAt)
    for (const w of u.windows) {
      const k = seriesKey(u.account.id, w.label)
      this.series.set(k, addSample(this.series.get(k) ?? [], { at, pct: w.pct, resetsAt: w.resetsAt }))
    }
  }

  /** Numbers from an earlier run (the cache file), shown until the first answer. */
  seed(cached: AccountUsage[]): void {
    for (const u of cached) {
      const provider = u?.account?.provider
      if (provider === 'agy' || provider === 'codex') {
        const meters = this.own.get(provider) ?? []
        if (!meters.some((meter) => meter.account.id === u.account.id)) this.own.set(provider, [...meters, u])
      } else if (u?.account?.id && !this.byId.has(u.account.id)) this.byId.set(u.account.id, u)
    }
  }

  /** Ask every account that is due; with `force`, every account not asked within the last minute. */
  poll(force = false): Promise<AccountUsage[]> {
    this.running ??= this.run(force).finally(() => (this.running = null))
    return this.running
  }

  private async run(force: boolean): Promise<AccountUsage[]> {
    try {
      this.known = await this.deps.accounts()
    } catch {
      /* the daemon is away: keep the accounts we had */
    }
    const now = this.now()
    await Promise.all(
      this.known.map(async (a) => {
        const at = this.fetchedAt.get(a.id) ?? 0
        if (now - at < (force ? MIN_GAP_MS : POLL_MS - 5_000)) return
        if (now < (this.notBefore.get(a.id) ?? 0)) return
        this.fetchedAt.set(a.id, now)
        this.byId.set(a.id, await this.fetchOne(a))
      })
    )
    await Promise.all(OWN_LOGINS.map(async (agent) => {
      const meter = this.deps[agent]
      if (!meter || now - (this.ownAt.get(agent) ?? -Infinity) < (force ? MIN_GAP_MS : POLL_MS - 5_000)) return
      this.ownAt.set(agent, now)
      // A failed ask keeps the last reading. A successful answer with no quota removes the meter.
      const next = await meter().catch(() => this.own.get(agent) ?? null)
      if (next) this.own.set(agent, Array.isArray(next) ? next : [next])
      else this.own.delete(agent)
    }))
    for (const u of [...this.byId.values(), ...this.ownMeters()]) this.record(u)
    const after = this.list()
    const json = JSON.stringify(after)
    if (json !== this.emitted) {
      this.emitted = json
      this.onChange(after)
    }
    return after
  }

  private async fetchOne(a: Account): Promise<AccountUsage> {
    const prev = this.byId.get(a.id)
    const base = { account: pick(a), hint: null }
    const dir = expandHome(a.configDir, this.deps.home)
    const login = `CLAUDE_CONFIG_DIR=${a.configDir} claude /login`
    let oauth: Oauth | null = null
    try {
      const raw = await this.deps.readText(join(dir, '.credentials.json'))
      oauth = raw ? ((JSON.parse(raw) as { claudeAiOauth?: Oauth }).claudeAiOauth ?? null) : null
    } catch {
      oauth = null
    }
    if (!oauth?.accessToken)
      return { ...base, windows: [], problem: 'Not signed in', hint: `No Claude Code login in ${a.configDir}. Run: ${login}`, updatedAt: null }
    if (typeof oauth.expiresAt === 'number' && oauth.expiresAt <= this.now())
      return {
        ...base,
        windows: [],
        problem: 'Sign-in expired',
        hint: `Claude Code renews it while a session runs on ${a.name}; or run: ${login}`,
        updatedAt: prev?.updatedAt ?? null
      }
    let status = 0
    try {
      const res = await this.deps.fetch(USAGE_URL, {
        headers: { Authorization: `Bearer ${oauth.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20', Accept: 'application/json', 'User-Agent': APP_ID },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000)
      })
      status = res.status
      if (res.ok) return { ...base, windows: mapUsage(await res.json()), problem: null, updatedAt: new Date(this.now()).toISOString() }
    } catch {
      /* offline, timeout, bad JSON: status stays 0 */
    }
    if (status === 401 || status === 403)
      return { ...base, windows: [], problem: 'Sign-in expired', hint: `Anthropic refused the login. Run: ${login}`, updatedAt: prev?.updatedAt ?? null }
    if (status === 429) this.notBefore.set(a.id, this.now() + 2 * POLL_MS)
    // Keep the last numbers; say something only when there are none.
    if (prev?.windows.length) return { ...prev, account: pick(a) }
    return { ...base, windows: [], problem: status ? `Usage not available (HTTP ${status})` : 'Usage not available (offline)', updatedAt: null }
  }

  /** Poll now and then every POLL_MS; returns a function that stops it. */
  start(): () => void {
    void this.poll()
    const t = setInterval(() => void this.poll(), POLL_MS)
    return () => clearInterval(t)
  }
}

const pick = (a: Account): AccountUsage['account'] => ({ id: a.id, name: a.name, provider: a.provider })

/** Meters for LARP_DEMO screenshots: two made-up accounts, no network. Team's 5h limit runs out before its reset. */
export function demoUsage(now = Date.now()): AccountUsage[] {
  const at = new Date(now).toISOString()
  const safe = { k: 'safe' } as const
  return [
    {
      account: { id: 'default', name: 'Personal', provider: 'claude' },
      windows: [
        { label: 'Week', pct: 41, resetsAt: new Date(now + 4 * 86_400_000).toISOString(), forecast: safe },
        { label: 'Week · Fable', pct: 18, resetsAt: new Date(now + 4 * 86_400_000).toISOString(), forecast: { k: 'sparse' } }
      ],
      problem: null,
      updatedAt: at
    },
    {
      account: { id: 'team', name: 'Team', provider: 'claude' },
      windows: [
        { label: '5h', pct: 63, resetsAt: new Date(now + 2.6 * 3_600_000).toISOString(), forecast: { k: 'out', at: new Date(now + 1.9 * 3_600_000).toISOString() } },
        { label: 'Week', pct: 27, resetsAt: new Date(now + 6 * 86_400_000).toISOString(), forecast: safe }
      ],
      problem: null,
      updatedAt: at
    },
    {
      account: { id: 'agy', name: 'Antigravity', provider: 'agy' },
      windows: [
        { label: '5h · Gemini', pct: 22, resetsAt: new Date(now + 3.1 * 3_600_000).toISOString() },
        { label: 'Week · Gemini', pct: 35, resetsAt: new Date(now + 5 * 86_400_000).toISOString() },
        { label: '5h · Claude & GPT', pct: 4, resetsAt: new Date(now + 1.4 * 3_600_000).toISOString() },
        { label: 'Week · Claude & GPT', pct: 9, resetsAt: new Date(now + 6 * 86_400_000).toISOString() }
      ],
      problem: null,
      updatedAt: at
    }
  ]
}
