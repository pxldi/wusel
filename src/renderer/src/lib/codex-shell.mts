import { CODEX_PROFILE_AUTH_ENV, type CodexProfile } from '../../../../shared/codex-profiles.mts'

const quote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'"

/** PowerShell also treats typographic quotes as delimiters. Pass arbitrary paths as encoded UTF-8. */
function powershellString(value: string): string {
  const bytes = new TextEncoder().encode(value)
  const base64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
  return `([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${base64}')))`
}

export const codexShellPlatform = (platform: string): 'posix' | 'win32' => /^win/i.test(platform) ? 'win32' : 'posix'

/** Use Codex's own login or thread on the same state directory the app selected. */
export function codexShellCommand(
  profile: CodexProfile | undefined,
  platform: 'posix' | 'win32',
  resume?: { thread: string; dir: string }
): string {
  const argument = platform === 'posix' ? quote : powershellString
  const args = resume ? `resume --cd ${argument(resume.dir)} -- ${argument(resume.thread)}` : 'login'
  if (!profile?.home) return `codex ${args}`
  if (platform === 'posix') return `env ${CODEX_PROFILE_AUTH_ENV.map((key) => `-u ${key}`).join(' ')} CODEX_HOME=${quote(profile.home)} codex ${args}`

  const keys = [...CODEX_PROFILE_AUTH_ENV, 'CODEX_HOME'].map(quote).join(', ')
  return [
    `& { $keys = ${keys}; $old = @{};`,
    'foreach ($key in $keys) { $old[$key] = [Environment]::GetEnvironmentVariable($key); [Environment]::SetEnvironmentVariable($key, $null) };',
    `try { $env:CODEX_HOME = ${powershellString(profile.home)}; codex ${args} }`,
    'finally { foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $old[$key]) } } }'
  ].join(' ')
}
