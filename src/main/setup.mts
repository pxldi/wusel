// What the setup steps check on this machine: the agent CLIs the daemon would run and their logins, the Claude
// Code config dirs in home, and the folders repos are found in. No Electron in here, so the tests run it.
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import type { AgentCheck, ClaudeDir, CodexAccountStatus, NoFolder, RootsInfo } from '../../shared/setup.ts'
import { DEFAULT_ROOTS, noFolder, projectRoots, recentRepos } from './repos.mts'
import { APP_ID } from '../../shared/brand.mts'
import { baseDirs, defaultClaude, expandHome } from '../../shared/paths.mts'

export interface Env {
  home: string
  /** XDG_CONFIG_HOME */
  config: string
  /** Runs a program; resolves with its exit code and output (the agy login check). */
  run?: (bin: string, args: string[]) => Promise<{ code: number; out: string }>
  /** The daemon checks the bundled Codex executable and its active login. */
  codex?: (fresh: boolean) => Promise<CodexAccountStatus>
}

export const env = (): Env => ({ home: homedir(), config: baseDirs().config })

const configPath = (e: Env): string => join(e.config, APP_ID, 'config.json')

async function readConfig(e: Env): Promise<Record<string, unknown>> {
  try {
    const c = JSON.parse(await readFile(configPath(e), 'utf8')) as unknown
    return c && typeof c === 'object' ? (c as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** Change some fields of config.json, keeping the rest (the daemon owns most of it). */
export async function patchConfig(e: Env, change: Record<string, unknown>): Promise<void> {
  const next = { ...(await readConfig(e)), ...change }
  for (const [k, v] of Object.entries(change)) if (v === undefined) delete next[k]
  await mkdir(join(e.config, APP_ID), { recursive: true })
  await writeFile(`${configPath(e)}.tmp`, `${JSON.stringify(next, null, 2)}\n`)
  await rename(`${configPath(e)}.tmp`, configPath(e))
}

const short = (p: string, home: string): string => (p === home ? '~' : p.startsWith(`${home}${sep}`) ? `~${p.slice(home.length)}` : p)
const expand = (p: string, home: string): string => expandHome(p, home)

const executable = (p: string): Promise<boolean> =>
  access(p, constants.X_OK).then(
    () => stat(p).then((s) => s.isFile()),
    () => false
  )

const runFile = (bin: string, args: string[]): Promise<{ code: number; out: string }> =>
  new Promise((ok) =>
    execFile(bin, args, { timeout: 20_000, env: { ...process.env, BROWSER: '/bin/true' } }, (err, stdout) =>
      ok({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(stdout) })
    )
  )

/** A Claude Code config dir is signed in when its credentials hold an OAuth login. */
async function claudeLogin(dir: string): Promise<boolean> {
  try {
    const c = JSON.parse(await readFile(join(dir, '.credentials.json'), 'utf8')) as { claudeAiOauth?: { accessToken?: string; refreshToken?: string } }
    return !!(c.claudeAiOauth?.refreshToken || c.claudeAiOauth?.accessToken)
  } catch {
    return false
  }
}

/** The account's email from Claude Code's own config, to tell logins apart. */
async function claudeWho(dir: string, home: string): Promise<string | null> {
  // Without CLAUDE_CONFIG_DIR, Claude Code keeps ~/.claude's main config in ~/.claude.json.
  const file = dir === join(home, '.claude') ? join(home, '.claude.json') : join(dir, '.claude.json')
  try {
    const c = JSON.parse(await readFile(file, 'utf8')) as { oauthAccount?: { emailAddress?: string } }
    return c.oauthAccount?.emailAddress ?? null
  } catch {
    return null
  }
}

/** agy says nothing about its login in a file; `agy usage` works only when signed in. Asked at most once a minute. */
let agyCache: { at: number; bin: string; ok: boolean } | null = null
let agyAsking: Promise<boolean> | null = null
/** Bumped by a fresh check, so an older `agy usage` still running cannot write its answer over the new one. */
let agyRound = 0

/**
 * `wait: false` answers at once: when agy's login is not known yet, it is asked behind the answer, which says
 * `checking`, and the next call has it. The app polls, so its rows show at once and agy's badge follows.
 */
export async function checkAgents(e: Env, fresh = false, wait = true): Promise<AgentCheck[]> {
  const cfg = await readConfig(e)
  const claude = typeof cfg.claude === 'string' && cfg.claude ? expand(cfg.claude, e.home) : defaultClaude(e.home)
  const agy = typeof cfg.agy === 'string' && cfg.agy ? expand(cfg.agy, e.home) : join(e.home, '.local/bin/agy')
  const codex = e.codex?.(fresh).catch(() => ({ found: true, loggedIn: null }))
  const [hasClaude, hasAgy] = await Promise.all([executable(claude), executable(agy)])
  let agyIn: boolean | null = null
  let checking = false
  if (hasAgy) {
    const ask = async (): Promise<boolean> => {
      const round = agyRound
      const r = await (e.run ?? runFile)(agy, ['usage'])
      const ok = r.code === 0 && /\t/.test(r.out)
      if (round === agyRound) agyCache = { at: Date.now(), bin: agy, ok }
      return ok
    }
    const behind = (): void => {
      const p: Promise<boolean> = ask().finally(() => agyAsking === p && (agyAsking = null))
      agyAsking = p
    }
    // "Check again": the old answer is dropped, so the polls in between say checking instead of showing it.
    if (fresh) {
      agyCache = null
      agyRound++
    }
    const known = agyCache?.bin === agy ? agyCache : null
    if (!known && !wait) {
      if (fresh || !agyAsking) behind()
      checking = true
    } else if (!known) agyIn = await ask()
    else {
      // An older answer is shown at once (`agy usage` takes seconds) and asked again behind it.
      agyIn = known.ok
      if (Date.now() - known.at >= 60_000 && !agyAsking) behind()
    }
  }
  const codexStatus = await codex
  return [
    {
      kind: 'claude',
      name: 'Claude Code',
      path: short(claude, e.home),
      found: hasClaude,
      loggedIn: hasClaude ? await claudeLogin(join(e.home, '.claude')) : null,
      login: 'claude /login',
      install: process.platform === 'win32' ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash'
    },
    {
      kind: 'agy',
      name: 'Antigravity CLI',
      path: short(agy, e.home),
      found: hasAgy,
      loggedIn: agyIn,
      ...(checking ? { checking } : {}),
      login: 'agy',
      install: null
    },
    ...(codexStatus ? [{
      kind: 'codex' as const,
      name: 'Codex',
      path: 'Bundled App Server',
      ...codexStatus,
      login: 'codex login',
      install: null
    }] : [])
  ]
}

/** Claude Code config dirs in home: ~/.claude and ~/.claude-<name>, each with its login. */
export async function claudeDirs(e: Env): Promise<ClaudeDir[]> {
  const names = await readdir(e.home).catch(() => [] as string[])
  const dirs: string[] = []
  for (const n of names.sort()) {
    if (!/^\.claude(-[\w.-]+)?$/.test(n)) continue
    if (await stat(join(e.home, n)).then((s) => s.isDirectory(), () => false)) dirs.push(n)
  }
  return Promise.all(
    dirs.map(async (n) => {
      const abs = join(e.home, n)
      return { configDir: `~/${n}`, loggedIn: await claudeLogin(abs), who: await claudeWho(abs, e.home) }
    })
  )
}

/** The folders repos are found in, whether config.json lists them, and the repos found there. */
export async function roots(e: Env): Promise<RootsInfo> {
  const cfg = await readConfig(e)
  const custom = Array.isArray(cfg.projectRoots) && cfg.projectRoots.some((r) => typeof r === 'string' && r.trim())
  const list = await projectRoots(e.home, e.config)
  const there = await Promise.all(list.map((r) => stat(r).then((s) => s.isDirectory(), () => false)))
  const repos = await recentRepos(list, 40)
  return {
    roots: list.map((r, i) => ({ path: short(r, e.home), exists: there[i], repos: repos.filter((x) => x.startsWith(`${r}${sep}`)).length })),
    custom,
    repos: repos.map((r) => short(r, e.home)),
    defaults: DEFAULT_ROOTS.map((r) => `~/${r}`)
  }
}

/** Write config.json `projectRoots`; an empty list goes back to the usual places. */
export async function setRoots(e: Env, list: string[]): Promise<RootsInfo> {
  // Through expand: a typed ~/x is stored as Windows writes it (~\x); on Linux it comes back the same.
  const clean = [...new Set(list.map((r) => short(expand(String(r).trim().replace(/\/+$/, ''), e.home), e.home)).filter(Boolean))]
  await patchConfig(e, { projectRoots: clean.length ? clean : undefined })
  return roots(e)
}

/** Write config.json `noFolderDir` (kept as ~/… when under home); null or '' goes back to the default. */
export async function setNoFolder(e: Env, path: string | null): Promise<NoFolder> {
  const clean = path ? short(String(path).trim().replace(/(.)\/+$/, '$1'), e.home) : ''
  await patchConfig(e, { noFolderDir: clean || undefined })
  return noFolder(e.home, e.config)
}
