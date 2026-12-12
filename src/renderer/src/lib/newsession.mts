// What the New session dialog sends and what it starts with: the start request from the form, the name it
// shows before anyone types one, and the choices it remembers from the last start. Pure, so node --test runs it.
import type { CodexDefaults, StartRequest } from '../../../../shared/protocol'
import type { AgentKind } from '../../../../shared/agent-kind.mts'
import { firstPrompt, shortTitle } from './firstprompt.mts'
import { AUTO_MODEL } from '../../../../shared/model-choice.mts'

export interface Form {
  /** The folder picked; null: "No folder", the session runs in `noFolder`. */
  dir: string | null
  /** Where a session with "No folder" runs (Settings → Projects). */
  noFolder: string
  prompt: string
  images: string[]
  /** A complete ticket key, or '' for none. */
  key: string
  /** The ticket's title, for the branch name of its worktree. */
  title: string | null
  /** A name typed by hand; '' or null takes the one the dialog shows. */
  name: string | null
  /** With a ticket: work in the ticket's own worktree (only in a folder picked, never with "No folder"). */
  worktree: boolean
  agent: AgentKind
  /** Claude: alias and effort; model "auto" lets the daemon pick (shared/model-choice.mts). */
  model: string
  effort: string
  /** agy: a slug from `agy models`, null for agy's own default. */
  agyModel: string | null
  codexProfile?: string
  codexModel?: string | null
  codexEffort?: string | null
  account: string | null
}

/** The prompt a Claude session for a ticket gets when nothing is typed: the /ticket skill. agy has no skills. */
export const autoPrompt = (agent: AgentKind, key: string): string => (agent === 'claude' && key ? `/ticket ${key}` : '')

/**
 * What a session starts with: for a Claude session with a ticket, /ticket KEY with anything typed going along
 * as its words; a slash command typed by hand runs as it is. Otherwise what was typed.
 */
export function promptFor(agent: AgentKind, key: string, typed: string): string {
  const t = typed.trim()
  const auto = autoPrompt(agent, key)
  if (!auto || t.startsWith('/')) return t
  return t ? `${auto} ${t}` : auto
}

/** The name the session gets unless one is typed: the ticket key, else the first words of the prompt. */
export function autoName(prompt: string, key: string): string {
  if (key) return key
  const p = prompt.trim()
  return p && !p.startsWith('/') ? shortTitle(p) : ''
}

/** The start request, and what to type into the session once it is up (pictures go in that way). */
export function startRequest(f: Form): { req: StartRequest; send: { text: string; images: string[] } | null } {
  const claude = f.agent === 'claude'
  const first = firstPrompt(promptFor(f.agent, f.key, f.prompt), f.images)
  const typed = f.name?.trim() || undefined
  const req: StartRequest = {
    dir: f.dir ?? f.noFolder,
    agent: f.agent,
    prompt: first.prompt,
    // Left out, the daemon names the session after the key or the prompt, as the dialog showed it. With
    // pictures the prompt waits, so the dialog passes the name the prompt would have given, unless a key names it.
    name: typed ?? (f.key ? undefined : first.name),
    // That name is only the prompt's first words: the daemon may give the session a better title.
    autoName: !typed && !f.key && first.name ? true : undefined,
    ...(f.agent === 'codex' && f.codexProfile ? { codexProfile: f.codexProfile } : {}),
    ...(f.key ? { key: f.key, worktree: f.dir != null && f.worktree, title: f.title ?? undefined } : {}),
    ...(claude && f.model === AUTO_MODEL
      ? // Auto: the daemon picks model and effort, and the agent too (Settings → Agents → Model choice).
        { agent: undefined, model: AUTO_MODEL, ...(f.account ? { account: f.account } : {}) }
      : claude
      ? { model: f.model, effort: f.effort, ...(f.account ? { account: f.account } : {}) }
      : f.agent === 'agy' && f.agyModel
        ? { model: f.agyModel }
        : f.agent === 'codex' && f.codexModel
          ? { model: f.codexModel, effort: f.codexEffort ?? undefined }
          : {})
  }
  for (const k of Object.keys(req) as (keyof StartRequest)[]) if (req[k] === undefined) delete req[k]
  return { req, send: first.send }
}

/** What the dialog keeps from the last start (localStorage). */
export interface Last {
  /** The folder of the last start; offered in the list, never picked by itself. */
  dir?: string
  agent?: AgentKind
  model?: string
  effort?: string
  /** The default model and effort (the account's, else the daemon config's) when `model` and `effort` were picked. */
  base?: { model: string; effort: string }
  /** The account they were picked for. */
  account?: string | null
  agyModel?: string | null
  /** The daemon config's agyModel when `agyModel` was picked. */
  agyBase?: string | null
  codexProfile?: string
  codexModel?: string | null
  codexEffort?: string | null
  codexBase?: Pick<CodexDefaults, 'model' | 'effort'>
}

export const LAST_KEY = 'larp.new-session'

export function parseLast(raw: string | null): Last {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    // Kept from before 2026-12-11, when a start could make an orchestrator: no longer a choice.
    const { orchestrator: _o, maxHelpers: _m, delegation: _d, ...last } = v as Last & Record<string, unknown>
    return last
  } catch {
    return {}
  }
}

/** What to remember of a start. */
export function lastOf(f: Form, base: { model: string; effort: string }, agyBase: string | null, codexBase?: CodexDefaults): Last {
  return {
    dir: f.dir ?? undefined,
    agent: f.agent,
    model: f.model,
    effort: f.effort,
    base,
    account: f.account,
    agyModel: f.agyModel,
    agyBase,
    ...(f.agent === 'codex' ? { ...(f.codexProfile ? { codexProfile: f.codexProfile } : {}), codexModel: f.codexModel, codexEffort: f.codexEffort, ...(codexBase && !f.codexProfile ? { codexBase: { model: codexBase.model, effort: codexBase.effort } } : {}) } : {})
  }
}

/**
 * Model and effort for a start on `account`: the last ones if they were picked for that account and its default
 * (`startDefaults`, what Settings edits) has not changed since. Otherwise the account's default.
 */
export function modelFrom(last: Last, base: { model: string; effort: string }, account: string | null): { model: string; effort: string } {
  const same =
    last.base && last.base.model === base.model && last.base.effort === base.effort && (last.account === undefined || last.account === account)
  return same && last.model && last.effort ? { model: last.model, effort: last.effort } : { model: base.model, effort: base.effort }
}

/** The Antigravity model for a start: the last one, unless the config's agyModel changed since it was picked. */
export function agyModelFrom(last: Last, agyModel: string | null): string | null {
  return last.agyModel !== undefined && (last.agyBase ?? null) === agyModel ? last.agyModel : agyModel
}

/** The last agent if it is still installed, else Claude Code. */
export function agentFrom(last: Last, installed: AgentKind[]): AgentKind {
  return last.agent && installed.includes(last.agent) ? last.agent : 'claude'
}
