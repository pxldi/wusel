// Between the setup steps in the window and main: the checks that run on this machine.

export interface CodexAccountStatus {
  found: boolean
  loggedIn: boolean | null
}

export interface AgentCheck {
  kind: 'claude' | 'agy' | 'codex'
  name: string
  /** The executable the daemon runs (config.json `claude` / `agy`, else ~/.local/bin/…). */
  path: string
  found: boolean
  /** null: not found, or not known. */
  loggedIn: boolean | null
  /** The login is being asked right now (agy takes seconds); ask again shortly. */
  checking?: boolean
  /** The command that logs in, to copy. */
  login: string
  /** The command that installs it, when there is one to give. */
  install: string | null
}

/** A Claude Code config dir in home (~/.claude, ~/.claude-<name>). */
export interface ClaudeDir {
  configDir: string
  loggedIn: boolean
  /** The account's email, when Claude Code recorded it. */
  who: string | null
}

export interface RootsInfo {
  roots: { path: string; exists: boolean; repos: number }[]
  /** config.json lists its own roots; otherwise the usual places are searched. */
  custom: boolean
  /** Repos found, most recently touched first (at most 40). */
  repos: string[]
  defaults: string[]
}

/** Where a session started with "No folder" runs. */
export interface NoFolder {
  /** The folder it runs in: the one set in Settings if it exists, else `auto`. */
  path: string
  /** What config.json `noFolderDir` says, or null when it is not set. */
  custom: string | null
  /** The default: the common parent of the projects found, else ~/projects, else home. */
  auto: string
  /** The folder set in Settings does not exist (so `path` is `auto`). */
  missing: boolean
}

export interface McpConnection {
  url: string
  via: 'oauth' | 'token'
}

export interface SetupApi {
  agents(fresh?: boolean): Promise<AgentCheck[]>
  claudeDirs(): Promise<ClaudeDir[]>
  roots(): Promise<RootsInfo>
  setRoots(list: string[]): Promise<RootsInfo>
  /** The folder picker; null when cancelled. */
  pickRoot(): Promise<string | null>
  /** Set config.json `noFolderDir`; null goes back to the default. */
  setNoFolder(path: string | null): Promise<NoFolder>
  /** QUEST's tools for sessions: the connection, or null. Throws when the daemon is too old to have it. */
  mcp(): Promise<McpConnection | null>
  /** Log in for the sessions in the browser (a login of its own, "LARP sessions"). */
  mcpLogin(url: string): Promise<McpConnection>
  mcpToken(url: string, token: string): Promise<McpConnection>
  mcpOff(): Promise<void>
}
