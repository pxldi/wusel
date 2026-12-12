// Which CLIs a new session can run, for the app's New Session dialog: whether agy is installed, and its models.
// Also agy's quota for the sidebar meter (`agy usage`), as agy has no endpoint LARP could ask with a token.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { type AccountUsage, mapAgyUsage } from '../shared/accounts.mts'
import { AGENT_NAMES } from '../shared/agent-kind.mts'
import type { AgentInfo } from '../shared/protocol.ts'
import { agyPath } from './agy-cli.mts'
import { fetchCodexModels } from './codex-app-server.mts'
import { codexProfileEnv } from './codex-profiles.mts'
import type { CodexProfile } from '../shared/codex-profiles.mts'

/** `agy models` prints "slug<TAB>name" per line, after a "Fetching…" line. */
export function parseModels(out: string): { id: string; name: string }[] {
  return out
    .split('\n')
    .map((l) => l.split('\t'))
    .filter((p) => p.length >= 2 && /^[\w.-]+$/.test(p[0].trim()))
    .map((p) => ({ id: p[0].trim(), name: p[1].trim() }))
}

let models: { id: string; name: string }[] | null = null

async function agyModels(bin: string): Promise<{ id: string; name: string }[]> {
  if (models) return models
  const out = await new Promise<string>((ok) =>
    execFile(bin, ['models'], { timeout: 20_000 }, (err, stdout) => ok(err ? '' : String(stdout)))
  )
  const list = parseModels(out)
  // Asked once per daemon run; a failed answer is asked again next time.
  if (list.length) models = list
  return list
}

const codexCache = new Map<string | null, { at: number; models: Promise<AgentInfo['models']> }>()

export function codexModels(profile?: CodexProfile): Promise<AgentInfo['models']> {
  const home = profile?.home ?? null
  const cached = codexCache.get(home)
  if (cached && Date.now() - cached.at < 60_000) return cached.models
  const models = fetchCodexModels(codexProfileEnv(process.env, home)).catch(() => {
    codexCache.delete(home)
    return []
  })
  codexCache.set(home, { at: Date.now(), models })
  return models
}

export async function agentInfo(agy?: string, includeCodex = true): Promise<AgentInfo[]> {
  const bin = agyPath({ agy })
  const installed = existsSync(bin)
  const [codex, antigravity] = await Promise.all([includeCodex ? codexModels() : [], installed ? agyModels(bin) : []])
  return [
    { kind: 'claude', name: AGENT_NAMES.claude, installed: true, models: [] },
    { kind: 'codex', name: AGENT_NAMES.codex, installed: true, models: codex },
    { kind: 'agy', name: AGENT_NAMES.agy, installed, models: antigravity }
  ]
}

/** Ask agy at most this often; the app polls every 5 minutes and on focus. */
const USAGE_TTL = 60_000
let usage: { at: number; value: AccountUsage } | null = null

/**
 * Antigravity's quota as one meter; null when agy is not installed. agy's stderr is never passed on: its
 * output can carry the account's email, so only the parsed table lines leave this function.
 */
export async function agyUsage(agy?: string, now = Date.now()): Promise<AccountUsage | null> {
  const bin = agyPath({ agy })
  if (!existsSync(bin)) return null
  if (usage && now - usage.at < USAGE_TTL) return usage.value
  const out = await new Promise<string>((ok) =>
    execFile(bin, ['usage'], { timeout: 20_000 }, (err, stdout) => ok(err ? '' : String(stdout)))
  )
  const windows = mapAgyUsage(out)
  const value: AccountUsage = {
    account: { id: 'agy', name: AGENT_NAMES.agy, provider: 'agy' },
    windows: windows.length ? windows : (usage?.value.windows ?? []),
    problem: windows.length || usage?.value.windows.length ? null : 'Usage not available',
    hint: windows.length ? null : 'agy usage gave no numbers; is Antigravity CLI signed in?',
    updatedAt: windows.length ? new Date(now).toISOString() : (usage?.value.updatedAt ?? null)
  }
  usage = { at: now, value }
  return value
}
