// The `usage` MCP tool's answer: every account's plan limits as the app last sent them (daemon/usage.mts), with
// the forecast, how old each reading is, the account a new helper would get, and today's estimated spend. Pure, so
// tests can feed it made-up readings. Names only: no account ids, config folders or sign-in hints, which carry paths.
import type { AccountUsage, UsageWindow } from './accounts.mts'
import type { Tally } from './costs.mts'
import { type BestAccount, PICK_STALE_MS, whenText } from './usage-forecast.mts'

export interface ReportInput {
  /** The Claude Code accounts in config.json, in its order. */
  accounts: readonly { id: string; name: string }[]
  /** What the app last sent (PUT /usage). */
  list: readonly AccountUsage[]
  /** Whether the agy binary is there: without a meter from the app it is then listed as missing. */
  agyInstalled: boolean
  /** bestAccount's pick for a new session of the caller (its account wins a tie). */
  best: BestAccount | null
  /** Today's spend per account id; null when it is not known. */
  costs: Readonly<Record<string, Tally>> | null
  /** One account by name (any case); empty: all. */
  only?: string | null
  now: number
}

export interface ReportLimit {
  limit: string
  used: number
  resets: string | null
  resetsText?: string
  forecast: string
  runsOut?: string
  runsOutText?: string
}

export interface ReportAccount {
  name: string
  kind: 'claude' | 'antigravity' | 'codex'
  best?: true
  reading: { at: string; age: string; stale?: true } | null
  problem?: string
  limits: ReportLimit[]
  today?: { usd: number; tokens: number }
}

export interface UsageReport {
  now: string
  best: { account: string | null; why: string }
  accounts: ReportAccount[]
  note: string
}

const AGY_NAME = 'Antigravity'
const NOTE =
  'Percent used per plan limit, as the LARP app last fetched it (every 5 min per account while it runs). A reading older than 20 min is stale and gets no forecast. today: estimated from transcripts at API list prices, not what a plan pays.'

/** "in 12 min", "in 3 h 20 min", "in 2 d 4 h"; "now" for a time past. */
export function inText(iso: string, now: number): string {
  const m = Math.round((Date.parse(iso) - now) / 60_000)
  if (m <= 0) return 'now'
  if (m < 60) return `in ${m} min`
  if (m < 24 * 60) return `in ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
  const h = Math.round(m / 60)
  return `in ${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''}`
}

/** "4 min ago", "2 h ago". */
function ageText(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000))
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`
}

const at = (iso: string, now: number): string => `${whenText(iso, now)}, ${inText(iso, now)}`

function limitOf(w: UsageWindow, stale: boolean, now: number): ReportLimit {
  const resetPast = !!w.resetsAt && Date.parse(w.resetsAt) <= now
  const out: ReportLimit = {
    limit: w.label,
    used: Math.round(w.pct),
    resets: w.resetsAt,
    ...(w.resetsAt && !resetPast ? { resetsText: at(w.resetsAt, now) } : {}),
    forecast: ''
  }
  const f = w.forecast
  // The forecast was made when the app sent it; a stale one would repeat an old "runs out at".
  if (resetPast) out.forecast = 'reset since this reading'
  else if (w.pct >= 100 || f?.k === 'full') out.forecast = 'used up'
  else if (stale || !f) out.forecast = 'unknown: no fresh reading'
  else if (f.k === 'sparse') out.forecast = 'not enough readings yet'
  else if (f.k === 'safe') out.forecast = 'resets before it runs out'
  else {
    out.forecast = 'runs out before reset'
    out.runsOut = f.at
    out.runsOutText = at(f.at, now)
  }
  return out
}

function accountOf(name: string, kind: ReportAccount['kind'], u: AccountUsage | undefined, now: number): ReportAccount {
  const updated = u?.updatedAt ? Date.parse(u.updatedAt) : NaN
  const fresh = Number.isFinite(updated) && now - updated <= PICK_STALE_MS
  const reading = Number.isFinite(updated) ? { at: u!.updatedAt!, age: ageText(now - updated), ...(fresh ? {} : { stale: true as const }) } : null
  return {
    name,
    kind,
    reading,
    ...(u?.problem ? { problem: u.problem } : !u ? { problem: 'no numbers from the LARP app yet' } : !reading ? { problem: 'no reading yet' } : {}),
    limits: (u?.windows ?? []).map((w) => limitOf(w, !fresh, now))
  }
}

/** One line per account: "Work (best for new work): Week 79%, resets Mon 09:00; 5h 12%, resets 16:00; ~$3.10 today". */
export function reportLine(a: ReportAccount, now: number): string {
  const head = [a.best ? 'best for new work' : '', a.reading?.stale ? `stale reading, ${a.reading.age}` : ''].filter(Boolean).join('; ')
  const parts: string[] = []
  if (a.problem) parts.push(a.problem)
  for (const l of a.limits) {
    let s = `${l.limit} ${l.used}%`
    if (l.forecast === 'used up') s += ' (used up)'
    if (l.runsOut) s += `, runs out ${whenText(l.runsOut, now)} at this pace`
    if (l.forecast === 'reset since this reading') s += ', reset since'
    else if (l.resets) s += `, resets ${whenText(l.resets, now)}`
    parts.push(s)
  }
  if (!a.problem && !a.limits.length) parts.push('no limits reported')
  if (a.today) parts.push(`~$${a.today.usd.toFixed(2)} today`)
  return `${a.name}${head ? ` (${head})` : ''}: ${parts.join('; ')}`
}

/** The report, or an error naming the accounts when `only` matches none. */
export function usageReport(r: ReportInput): UsageReport {
  const out: ReportAccount[] = r.accounts.map((acc) => {
    const a = accountOf(acc.name, 'claude', r.list.find((u) => u.account.provider === 'claude' && u.account.id === acc.id), r.now)
    if (r.best?.id === acc.id) a.best = true
    if (r.costs) {
      const t = r.costs[acc.id]
      a.today = { usd: Math.round((t?.usd ?? 0) * 100) / 100, tokens: t?.tokens ?? 0 }
    }
    return a
  })
  const agy = r.list.find((u) => u.account.provider === 'agy')
  if (agy || r.agyInstalled) out.push(accountOf(agy?.account.name || AGY_NAME, 'antigravity', agy, r.now))
  const codex = r.list.find((u) => u.account.provider === 'codex')
  if (codex) out.push(accountOf(codex.account.name, 'codex', codex, r.now))
  const best = r.best ? r.accounts.find((a) => a.id === r.best!.id) : undefined
  const why =
    best && r.best
      ? r.best.why
      : r.accounts.length < 2
        ? 'only one Claude Code account: new work runs on it'
        : "no account with fresh numbers and room left: new work runs on the caller's account"
  const q = r.only?.trim().toLowerCase()
  const shown = q ? out.filter((a) => a.name.toLowerCase() === q || (a.kind === 'antigravity' && (q === 'agy' || q === 'antigravity'))) : out
  if (q && !shown.length) throw new Error(`no account named ${r.only!.trim()}; LARP knows ${out.map((a) => a.name).join(', ') || 'none'}`)
  return { now: new Date(r.now).toISOString(), best: { account: best?.name ?? null, why }, accounts: shown, note: NOTE }
}

/** The tool's text: a line per account, then the whole report as one line of JSON. */
export const reportText = (rep: UsageReport, now: number): string =>
  [...rep.accounts.map((a) => reportLine(a, now)), `Best for new work: ${rep.best.account ? `${rep.best.account}, ${rep.best.why}` : rep.best.why}`, '', JSON.stringify(rep)].join('\n')
