// Agent accounts: which login a session runs on. Kept in ~/.config/larp/config.json as `accounts`, a list
// of { id, name, provider, configDir, model?, effort? }. Only the `claude` provider exists so far: a Claude Code config dir
// (CLAUDE_CONFIG_DIR) with its own login, settings and transcripts.
import type { Forecast } from './usage-forecast.mts'

export type Provider = 'claude'

export interface Account {
  id: string
  name: string
  provider: Provider
  /** The config dir as written in the file (`~/.claude-work`); see `expandHome` for the absolute path. */
  configDir: string
  /** What a new session on this account starts with when the start names none; unset: config.json's model/effort. */
  model?: string
  effort?: string
}

export const MODEL = /^[\w[\].-]+$/
export const EFFORT = /^(low|medium|high|xhigh|max)$/

/**
 * The model and effort a new Claude Code session starts with on `account`: the account's own, else the config's.
 * New session shows these when an account is picked; the daemon applies the same rule when a start names none.
 */
export function startDefaults(
  cfg: { model: string; effort: string; accounts: Account[] },
  account: string | null | undefined
): { model: string; effort: string } {
  const a = account ? cfg.accounts.find((x) => x.id === account) : undefined
  return { model: a?.model ?? cfg.model, effort: a?.effort ?? cfg.effort }
}

export const DEFAULT_ACCOUNTS: Account[] = [{ id: 'default', name: 'Default', provider: 'claude', configDir: '~/.claude' }]

const ID = /^[a-z0-9][a-z0-9_-]*$/

/**
 * Windows homes also take `~\…`, and the result has backslashes only, as Node's own paths do there. This module runs
 * in the renderer too, so it reads the platform off the home.
 */
export const expandHome = (p: string, home: string): string => {
  if (!/^[A-Za-z]:/.test(home)) return p.replace(/^~(?=\/|$)/, home).replace(/\/+$/, '') || '/'
  return p.replace(/^~(?=[\\/]|$)/, home).replace(/\//g, '\\').replace(/\\+$/, '')
}

/**
 * The `accounts` field of config.json, checked. A missing or empty list gives the default account; anything
 * wrong throws with a message for the user, so a form can show it.
 */
export function parseAccounts(raw: unknown): Account[] {
  if (raw == null) return DEFAULT_ACCOUNTS
  if (!Array.isArray(raw)) throw new Error('"accounts" must be a list')
  if (!raw.length) return DEFAULT_ACCOUNTS
  const seen = new Set<string>()
  return raw.map((x, n): Account => {
    const a = (x ?? {}) as Record<string, unknown>
    const id = typeof a.id === 'string' ? a.id.trim() : ''
    if (!ID.test(id)) throw new Error(`accounts[${n}].id: lower-case letters, digits, - and _ only`)
    if (seen.has(id)) throw new Error(`Two accounts have the id "${id}"`)
    seen.add(id)
    const provider = a.provider ?? 'claude'
    if (provider !== 'claude') throw new Error(`${id}: provider "${String(provider)}" is not supported (only "claude")`)
    const configDir = typeof a.configDir === 'string' ? a.configDir.trim() : ''
    if (!configDir.startsWith('/') && !configDir.startsWith('~') && !/^([A-Za-z]:[\\/]|\\\\)/.test(configDir)) throw new Error(`${id}: configDir must be an absolute path or start with ~`)
    if (a.model != null && (typeof a.model !== 'string' || !MODEL.test(a.model))) throw new Error(`${id}: model must be a model id like opus`)
    if (a.effort != null && (typeof a.effort !== 'string' || !EFFORT.test(a.effort))) throw new Error(`${id}: effort must be low, medium, high, xhigh or max`)
    return {
      id,
      name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : id,
      provider,
      configDir,
      ...(typeof a.model === 'string' ? { model: a.model } : {}),
      ...(typeof a.effort === 'string' ? { effort: a.effort } : {})
    }
  })
}

/** What the daemon needs to pick an account for a new session: the sessions it has, oldest or newest first. */
export interface AccountUse {
  account?: string | null
  dir: string
  worktree?: { repo: string } | null
  key?: string | null
  createdAt: string
  id?: string
}

/** The repo a session belongs to: its worktree's repo, else its folder. */
export const repoOf = (s: { dir: string; worktree?: { repo: string } | null }): string => s.worktree?.repo ?? s.dir

const prefixOf = (key: string | null | undefined): string | null => key?.match(/^([A-Z][A-Z0-9]+)-\d+$/)?.[1] ?? null

/**
 * The account a new session runs on when the start does not name one: the parent's (helpers stay on their
 * lead's login), else the one last used in the same repo, else the one last used for a ticket of the same
 * project, else the first account. Accounts no longer in the list are skipped.
 */
export function pickAccount(
  accounts: Account[],
  sessions: AccountUse[],
  req: { account?: string | null; dir: string; key?: string | null; parent?: string | null }
): Account {
  const known = (id: string | null | undefined): Account | undefined => (id ? accounts.find((a) => a.id === id) : undefined)
  const asked = known(req.account)
  if (asked) return asked
  if (req.parent) {
    const p = known(sessions.find((s) => s.id === req.parent)?.account)
    if (p) return p
  }
  const newest = [...sessions].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  const byRepo = newest.find((s) => known(s.account) && (repoOf(s) === req.dir || s.dir === req.dir))
  if (byRepo) return known(byRepo.account)!
  const prefix = prefixOf(req.key)
  const byProject = prefix ? newest.find((s) => known(s.account) && prefixOf(s.key) === prefix) : undefined
  if (byProject) return known(byProject.account)!
  return accounts[0] ?? DEFAULT_ACCOUNTS[0]
}

// ---- Plan usage, as Anthropic's OAuth usage endpoint reports it.

export interface UsageWindow {
  label: string
  pct: number
  resetsAt: string | null
  /** When it runs out at the current pace (shared/usage-forecast.mts); main adds it, the endpoint does not. */
  forecast?: Forecast
}

/** One account's meter in the sidebar. Antigravity and Codex each expose their current login. */
export interface AccountUsage {
  account: { id: string; name: string; provider: Provider | 'agy' | 'codex' }
  windows: UsageWindow[]
  /** Why there are no current numbers ("Not signed in", "Sign-in expired"); null when all is well. */
  problem: string | null
  /** What to do about it, for the tooltip. */
  hint?: string | null
  /** When the numbers were fetched; null before the first answer. */
  updatedAt: string | null
}

type Limit = {
  kind?: string | null
  group?: string | null
  percent?: number | null
  percent_precise?: number | null
  resets_at?: string | null
  scope?: { model?: { display_name?: string | null } | null; surface?: { display_name?: string | null } | string | null } | null
}
type Window = { utilization?: number | null; resets_at?: string | null } | null

const words = (s: string): string => {
  const t = s.replace(/_/g, ' ').trim()
  return t ? t[0].toUpperCase() + t.slice(1) : t
}

/** "Week", "5h", or the kind in words for a kind this version does not know. */
function windowName(l: Limit): string {
  const g = `${l.group ?? ''} ${l.kind ?? ''}`.toLowerCase()
  if (/week|seven_day/.test(g)) return 'Week'
  if (/session|five_hour|5h|hour/.test(g)) return '5h'
  if (/month/.test(g)) return 'Month'
  if (/day/.test(g)) return 'Day'
  return words(l.kind ?? l.group ?? 'Limit')
}

function scopeName(l: Limit): string | null {
  const s = l.scope
  if (!s) return null
  const surface = typeof s.surface === 'string' ? s.surface : s.surface?.display_name
  return s.model?.display_name || surface || null
}

/**
 * One bar per limit the plan has, from `limits[]`: "Week", "Week · Fable", "5h" when there is a five-hour
 * window. Limits without a percentage are left out. Older answers without `limits` fall back to the
 * five-hour and seven-day windows, again only those that exist.
 */
export function mapUsage(body: unknown): UsageWindow[] {
  const j = (body ?? {}) as { limits?: Limit[] | null; five_hour?: Window; seven_day?: Window }
  if (Array.isArray(j.limits)) {
    const out: UsageWindow[] = []
    for (const l of j.limits) {
      const pct = l?.percent_precise ?? l?.percent
      if (typeof pct !== 'number') continue
      const scope = scopeName(l)
      out.push({ label: scope ? `${windowName(l)} · ${scope}` : windowName(l), pct, resetsAt: l.resets_at ?? null })
    }
    // Shortest window first, then the plan-wide one before model-scoped ones.
    const rank = (w: UsageWindow): number => (w.label.startsWith('5h') ? 0 : w.label.startsWith('Day') ? 1 : w.label.startsWith('Week') ? 2 : 3)
    return out.map((w, i) => ({ w, i })).sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i).map((x) => x.w)
  }
  const old: [string, Window | undefined][] = [
    ['5h', j.five_hour],
    ['Week', j.seven_day]
  ]
  return old
    .filter(([, w]) => typeof w?.utilization === 'number')
    .map(([label, w]) => ({ label, pct: w!.utilization!, resetsAt: w!.resets_at ?? null }))
}

// ---- Antigravity's quota, as `agy usage` prints it: "bucket<TAB>window<TAB>NN%<TAB>reset" per line, the
// percentage being what is left. LARP's meters show what is used.

const BUCKET: Record<string, string> = { 'gemini models': 'Gemini', 'claude and gpt models': 'Claude & GPT' }

export function mapAgyUsage(out: string): UsageWindow[] {
  const rows: (UsageWindow & { rank: number; i: number })[] = []
  for (const line of out.split('\n')) {
    const f = line.split('\t').map((x) => x.trim())
    if (f.length < 3) continue
    const left = f[2].match(/^(\d+(?:\.\d+)?)%$/)
    if (!left) continue
    const bucket = BUCKET[f[0].toLowerCase()] ?? f[0].replace(/\s+models$/i, '')
    const win = /five.hour|5.?h/i.test(f[1]) ? '5h' : /week/i.test(f[1]) ? 'Week' : f[1].replace(/\s+limit remaining$/i, '')
    const reset = f[3] && /^\d{4}-\d\d-\d\dT/.test(f[3]) && !f[3].startsWith('1970-') ? f[3] : null
    rows.push({ label: `${win} · ${bucket}`, pct: Math.max(0, 100 - Number(left[1])), resetsAt: reset, rank: win === '5h' ? 0 : 1, i: rows.length })
  }
  // Per bucket, shortest window first, buckets in agy's order.
  const order = [...new Set(rows.map((r) => r.label.split(' · ')[1]))]
  return rows
    .sort((a, b) => order.indexOf(a.label.split(' · ')[1]) - order.indexOf(b.label.split(' · ')[1]) || a.rank - b.rank || a.i - b.i)
    .map(({ label, pct, resetsAt }) => ({ label, pct, resetsAt }))
}
