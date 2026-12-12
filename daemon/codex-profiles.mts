// Named profiles use Codex's own config, credentials, and thread history under CODEX_HOME.
import { lstat, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { CODEX_PROFILE_AUTH_ENV, DEFAULT_CODEX_PROFILE, type CodexProfile } from '../shared/codex-profiles.mts'

const PROFILE_ID = /^[a-z0-9][a-z0-9_-]*$/
const CONTROLS = /[\x00-\x1f\x7f]/
const AMBIENT_AUTH = new Set<string>(CODEX_PROFILE_AUTH_ENV)

export interface CodexProfilePaths {
  homeDir?: string
  defaultHome?: string
  platform?: NodeJS.Platform
}

function pathContext(options: CodexProfilePaths) {
  const windows = (options.platform ?? process.platform) === 'win32'
  const path = windows ? win32 : posix
  const homeDir = options.homeDir ?? homedir()
  const absolute = (value: string): string | null => {
    if (CONTROLS.test(value)) return null
    const expanded = value === '~' ? homeDir
      : value.startsWith('~/') || (windows && value.startsWith('~\\')) ? path.join(homeDir, value.slice(2))
      : value
    // A drive-relative or current-drive rooted Windows path is not a stable account location.
    if (!(windows ? /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(expanded) : path.isAbsolute(expanded))) return null
    if (windows && /^[\\/]{2}[?.][\\/]/.test(expanded)) return null
    const normalized = path.normalize(expanded)
    const root = path.parse(normalized).root
    return normalized.length > root.length ? normalized.replace(windows ? /[\\/]+$/ : /\/+$/, '') : null
  }
  const key = (value: string): string => windows ? value.toLowerCase() : value
  const defaultHome = absolute(options.defaultHome ?? process.env.CODEX_HOME ?? '') ?? path.join(homeDir, '.codex')
  return { path, absolute, key, defaultHome }
}

/**
 * Parse optional named profiles from config.json. The implicit default is always available, and cannot be
 * replaced by a named profile. An invalid configured profile must never fall back to another login.
 */
export function parseCodexProfiles(raw: unknown, options: CodexProfilePaths = {}): CodexProfile[] {
  const profiles: CodexProfile[] = [{ ...DEFAULT_CODEX_PROFILE }]
  if (raw == null) return profiles
  if (!Array.isArray(raw)) throw new Error('codexProfiles must be a list')
  const { absolute, key, defaultHome } = pathContext(options)
  const ids = new Set([DEFAULT_CODEX_PROFILE.id])
  const homes = new Set([key(defaultHome)])

  for (const [index, value] of raw.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`codexProfiles[${index}] must be an object`)
    const item = value as Record<string, unknown>
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!PROFILE_ID.test(id)) throw new Error(`codexProfiles[${index}].id: use lowercase letters, digits, hyphens, and underscores`)
    if (ids.has(id)) throw new Error(`Codex profile id "${id}" is already in use`)
    const name = typeof item.name === 'string' ? item.name : ''
    if (CONTROLS.test(name)) throw new Error(`Codex profile "${id}" has an invalid name`)
    const home = typeof item.home === 'string' && !CONTROLS.test(item.home) ? absolute(item.home.trim()) : null
    if (!home) throw new Error(`Codex profile "${id}" needs an absolute directory or a path starting with ~/`)
    if (homes.has(key(home))) throw new Error(`Codex profile "${id}" must use its own directory`)
    ids.add(id)
    homes.add(key(home))
    profiles.push({ id, name: name.trim() || id, home })
  }
  return profiles
}

/**
 * Reject aliases of the same state directory, including existing symlinks. New profile directories can
 * be selected before the user signs in; resolve the nearest existing parent in that case.
 */
export async function validateCodexProfileHomes(profiles: readonly CodexProfile[], options: CodexProfilePaths = {}): Promise<CodexProfile[]> {
  const { path, absolute, key, defaultHome } = pathContext(options)
  async function canonical(location: string): Promise<string> {
    try {
      const resolved = await realpath(location)
      if (!(await stat(resolved)).isDirectory()) throw new Error('A Codex profile home is not a directory')
      return resolved
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const existing = await lstat(location).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err
        return null
      })
      if (existing?.isSymbolicLink()) throw new Error('A Codex profile directory is a link to a missing location')
      const parent = path.dirname(location)
      return parent === location ? location : path.join(await canonical(parent), path.basename(location))
    }
  }

  const seen = new Set<string>()
  const resolved: CodexProfile[] = []
  for (const profile of profiles) {
    const location = await canonical(profile.home ?? defaultHome)
    if (profile.home && !absolute(location)) throw new Error(`Codex profile "${profile.id}" needs a state directory`)
    if (seen.has(key(location))) throw new Error(`Codex profile "${profile.id}" must use its own directory`)
    seen.add(key(location))
    // Pin named homes so a later symlink edit cannot switch a saved session.
    resolved.push({ ...profile, home: profile.home ? location : null })
  }
  return resolved
}

/** A saved thread must not follow a replacement symlink to another account. */
export async function assertCodexSessionHome(profile: CodexProfile | undefined): Promise<void> {
  if (!profile?.home) return
  const [current] = await validateCodexProfileHomes([profile])
  if (current.home !== profile.home) throw new Error(`The Codex directory for "${profile.name}" now points to a different location`)
}

/** Pin the named account's session and auth namespace. The implicit default leaves existing env-based auth alone. */
export function codexProfileEnv(base: NodeJS.ProcessEnv, home: string | null | undefined): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(base).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  )
  if (!home) return env
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase()
    if (upper === 'CODEX_HOME' || AMBIENT_AUTH.has(upper)) delete env[key]
  }
  env.CODEX_HOME = home
  return env
}
