// Files in a session's side panel: which words in the chat are file references, whether a path lies inside a
// session's folder, and git's unified diff as data. Pure, so node --test runs it; the main process and the
// renderer use the same functions, so what the chat links is what main lets the reader open. No node: imports,
// the renderer loads it too.

import type { RangePick, ReviewRange, Rev, Vcs } from './review.mts'
import type { FindResult, TreeData } from './tree.mts'
import { panelCallArgs } from './panel.mts'

/** A file reference as the chat writes it: `src/a.ts`, `src/a.ts:42`, `src/a.ts:42:7`, `a.md#L12`, `file:///x`. */
export interface FileRef {
  path: string
  line: number | null
}

/** Extensions that make a bare name (no slash) a file: `App.tsx`, not `e.g` or `example.com`. */
const EXT =
  'ts|tsx|mts|cts|js|jsx|mjs|cjs|json|jsonc|md|mdx|css|scss|sass|less|html|htm|py|rs|go|c|h|cc|cpp|hpp|cxx|java|kt|kts|swift|rb|php|sh|bash|zsh|fish|toml|yaml|yml|xml|sql|lua|txt|svg|png|jpe?g|gif|webp|avif|bmp|mp4|webm|mov|m4v|ogv|blend|zip|ini|cfg|conf|lock|gd|gdshader|tscn|cs|vue|svelte|zig|nix|dart|scala|ex|exs|erl|hs|ml|log|csv|tsv|env|service|desktop|glsl|wgsl|hlsl|proto|graphql|tf|cmake|mk|patch|diff'
const NAMES = 'Makefile|Dockerfile|Justfile|LICENSE|README|CHANGELOG|Containerfile'
const SEG = "[\\w+.-]+"
/**
 * One path: absolute, `~/`, `./` or `../`, or relative with folders, ending in a name with an extension; or a
 * bare name whose extension is in EXT. Then an optional `:line[:col]` or `#Lline`. Not inside a URL or a word.
 */
const REF = new RegExp(
  `(?<![\\w/:.@~-])(?:file://)?(` +
    `(?:~/|\\.{1,2}/|/)(?:${SEG}/)*(?:${SEG}\\.[A-Za-z][\\w]{0,9}|${NAMES})` +
    `|(?:${SEG}/)+(?:${SEG}\\.[A-Za-z][\\w]{0,9}|${NAMES})` +
    `|[\\w+-][\\w+.-]*\\.(?:${EXT})` +
    `|(?:${NAMES})` +
    `)(?::(\\d+)(?::\\d+)?|#L(\\d+)(?:-L?\\d+)?)?(?![\\w/-]|\\.[\\w])`,
  'g'
)

/** Names of libraries and runtimes that look like files: `Node.js` is not a file in the chat. */
const NOT_FILES = /^(?:Node|Next|Nuxt|Vue|React|Express|Three|D3|Ember|Backbone|Angular|Socket\.io|Chart|Moment|Deno|Bun|Solid|Svelte|Alpine|Preact|Lit|Ext|Knockout|Meteor|Nest|Electron|Babylon|Pixi|Anime|Phaser|Paper|Fabric|Leaflet|Mapbox|Hammer|Chartist|Reveal|Impress|Video|Highlight|Prism|Marked|Day|Luxon|Zod|Yup|Joi)\.js$/i

/** Every file reference in a text, with where it starts and ends. */
export function findRefs(text: string): (FileRef & { start: number; end: number })[] {
  const out: (FileRef & { start: number; end: number })[] = []
  for (const m of text.matchAll(REF)) {
    if (NOT_FILES.test(m[1])) continue
    const line = m[2] ?? m[3]
    out.push({ path: m[1], line: line ? Number(line) : null, start: m.index, end: m.index + m[0].length })
  }
  return out
}

/** The text as one reference, or null when it is more (or less) than one. For code spans and link targets. */
export function asRef(text: string): FileRef | null {
  const t = text.trim()
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) && !t.startsWith('file://')) return null
  const r = findRefs(t)
  if (r.length !== 1 || r[0].start !== 0 || r[0].end !== t.length) return null
  return { path: r[0].path, line: r[0].line }
}

/** A link target of a Markdown link: a file reference when it has no scheme other than file:. */
export function hrefRef(href: string | null | undefined): FileRef | null {
  if (!href) return null
  let h = href
  try {
    h = decodeURI(href)
  } catch {
    /* keep it raw */
  }
  if (/^(?:https?|mailto|ftp|irc|ircs|xmpp|data|javascript|vbscript|blob):/i.test(h)) return null
  return asRef(h)
}

/**
 * The paths a transcript item mentions as the chat shows them: words in a prompt or an answer, and the file
 * arguments of a tool call. Not tool output: a `find` or a fetched page lists paths nobody linked.
 */
export function mentionedPaths(item: { k: string; text?: unknown; args?: unknown; tool?: unknown }): string[] {
  const out: string[] = []
  if ((item.k === 'assistant' || item.k === 'user') && typeof item.text === 'string') for (const r of findRefs(item.text)) out.push(r.path)
  if (item.k === 'tool' && item.args && typeof item.args === 'object') {
    // agy logs an MCP call's arguments inside the call (a show_in_panel card's path).
    const a = (typeof item.tool === 'string' && panelCallArgs({ tool: item.tool, args: item.args as Record<string, unknown> })) || (item.args as Record<string, unknown>)
    for (const k of ['file_path', 'notebook_path', 'path'])
      if (typeof a[k] === 'string' && a[k]) out.push(a[k] as string)
  }
  return out
}

// ---- Diffs

export type DiffStatus = 'added' | 'deleted' | 'modified' | 'renamed'

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx'
  text: string
  /** Line numbers in the old and the new file; null on the side the line does not exist. */
  old: number | null
  new: number | null
}

export interface DiffHunk {
  header: string
  lines: DiffLine[]
}

export interface DiffFile {
  /** The path now (for a deleted file: the path it had). */
  path: string
  /** The path before a rename. */
  oldPath: string | null
  status: DiffStatus
  binary: boolean
  /** Not in git yet. */
  untracked: boolean
  added: number
  removed: number
  hunks: DiffHunk[]
}

/** A path as git prints it in `---`/`+++`/`rename from`: maybe C-quoted, with an `a/` or `b/` prefix. */
function gitPath(raw: string, prefix: boolean): string | null {
  let p = raw.replace(/\t$/, '')
  if (p === '/dev/null') return null
  if (p.startsWith('"') && p.endsWith('"')) p = unquote(p.slice(1, -1))
  if (prefix && /^[ab]\//.test(p)) p = p.slice(2)
  return p
}

/** git's C quoting: \t, \n, \", \\ and octal bytes (UTF-8) as \303\244. */
function unquote(s: string): string {
  const bytes: number[] = []
  const utf8 = new TextEncoder()
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c !== '\\') {
      bytes.push(...utf8.encode(c))
      continue
    }
    const n = s[++i]
    if (/[0-7]/.test(n)) {
      bytes.push(parseInt(s.slice(i, i + 3), 8))
      i += 2
    } else bytes.push(({ t: 9, n: 10, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 } as Record<string, number>)[n] ?? n.charCodeAt(0))
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

/**
 * `git diff` output (unified, with `diff --git` headers) as files. The names come from the `---`/`+++` and
 * `rename from/to` lines, never from the `diff --git` line, whose two paths cannot be split when they hold
 * spaces; a binary or mode-only change has neither, so for those the `diff --git` line is split in the middle.
 */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = []
  let f: DiffFile | null = null
  let hunk: DiffHunk | null = null
  let oldNo = 0
  let newNo = 0
  let from: string | null | undefined
  let to: string | null | undefined
  let gitLine = ''
  const finish = (): void => {
    if (!f) return
    const named = to ?? from ?? fromGitLine(gitLine)
    f.path = named ?? f.path
    if (f.status === 'renamed' && f.oldPath === f.path) f.status = 'modified'
    if (f.status === 'modified' && from && to && from !== to) {
      f.status = 'renamed'
      f.oldPath = from
    }
    files.push(f)
  }
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      finish()
      f = { path: '', oldPath: null, status: 'modified', binary: false, untracked: false, added: 0, removed: 0, hunks: [] }
      hunk = null
      from = undefined
      to = undefined
      gitLine = line.slice('diff --git '.length)
      continue
    }
    if (!f) continue
    if (hunk) {
      const c = line[0]
      if (c === '+') {
        hunk.lines.push({ kind: 'add', text: line.slice(1), old: null, new: newNo++ })
        f.added++
        continue
      }
      if (c === '-') {
        hunk.lines.push({ kind: 'del', text: line.slice(1), old: oldNo++, new: null })
        f.removed++
        continue
      }
      if (c === ' ') {
        hunk.lines.push({ kind: 'ctx', text: line.slice(1), old: oldNo++, new: newNo++ })
        continue
      }
      if (c === '\\') continue
      if (line === '') continue
    }
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/)
    if (h) {
      oldNo = Number(h[1])
      newNo = Number(h[2])
      hunk = { header: line, lines: [] }
      f.hunks.push(hunk)
      continue
    }
    if (line.startsWith('new file mode')) f.status = 'added'
    else if (line.startsWith('deleted file mode')) f.status = 'deleted'
    else if (line.startsWith('rename from ')) {
      f.status = 'renamed'
      f.oldPath = gitPath(line.slice('rename from '.length), false)
    } else if (line.startsWith('rename to ')) to = gitPath(line.slice('rename to '.length), false)
    else if (line.startsWith('--- ')) from = gitPath(line.slice(4), true)
    else if (line.startsWith('+++ ')) to = gitPath(line.slice(4), true) ?? to
    else if (line.startsWith('Binary files ') || line === 'GIT binary patch') f.binary = true
  }
  finish()
  // A deleted file has `+++ /dev/null`: its name is the old one.
  for (const x of files) if (x.status === 'deleted' && !x.path) x.path = x.oldPath ?? ''
  return files
}

/** `a/x b/x` -> `x`, when both halves are the same path (a binary or mode change of one file). */
function fromGitLine(s: string): string | null {
  if (s.startsWith('"')) {
    const m = s.match(/^"((?:[^"\\]|\\.)*)"/)
    return m ? gitPath(`"${m[1]}"`, true) : null
  }
  const half = (s.length - 1) / 2
  if (Number.isInteger(half) && s[half] === ' ') {
    const a = s.slice(0, half)
    const b = s.slice(half + 1)
    if (a.slice(2) === b.slice(2)) return b.replace(/^[ab]\//, '')
  }
  return s.split(' ').pop()?.replace(/^[ab]\//, '') ?? null
}

// ---- What the reader shows

export type FileKind = 'image' | 'markdown' | 'code'

const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|svg|ico)$/i
export const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon'
}

export function kindOf(path: string): FileKind {
  if (IMAGE.test(path)) return 'image'
  if (/\.(md|mdx|markdown)$/i.test(path)) return 'markdown'
  return 'code'
}

const LANG: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  md: 'markdown',
  mdx: 'markdown',
  css: 'css',
  scss: 'scss',
  sass: 'scss',
  less: 'less',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  svg: 'xml',
  vue: 'xml',
  svelte: 'xml',
  py: 'python',
  rs: 'rust',
  go: 'go',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  rb: 'ruby',
  php: 'php',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  fish: 'bash',
  toml: 'ini',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  service: 'ini',
  desktop: 'ini',
  yaml: 'yaml',
  yml: 'yaml',
  sql: 'sql',
  lua: 'lua',
  cs: 'csharp',
  diff: 'diff',
  patch: 'diff',
  graphql: 'graphql',
  mk: 'makefile',
  gd: 'python'
}

/** The highlight.js language for a file, or null for plain text. */
export function langOf(path: string): string | null {
  const name = path.split('/').pop() ?? ''
  if (/^(Makefile|GNUmakefile)$/.test(name)) return 'makefile'
  if (/^(Dockerfile|Containerfile)$/.test(name)) return 'bash'
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
  return LANG[ext] ?? null
}

// ---- Between main and the renderer (window.files)

/** A file as the reader gets it. `path` is absolute and resolved; `rel` is relative to the session's folder. */
export type FileView =
  | { kind: 'text'; path: string; rel: string | null; text: string; size: number; mtime: number }
  | { kind: 'image'; path: string; rel: string | null; url: string; size: number; mtime: number }
  | { kind: 'binary' | 'too-large' | 'dir'; path: string; rel: string | null; size: number; mtime: number }
  | { kind: 'missing' | 'refused'; path: string; rel: string | null; reason: string }

export interface Changes {
  /** The folder the paths are relative to: the session's folder. Null outside git. */
  root: string | null
  /** What the diff is against, as a ref name and a short commit (`origin/main` · `d4e626a`). */
  base: { ref: string; commit: string } | null
  branch: string | null
  files: DiffFile[]
  /** Untracked files beyond the ones shown. */
  more: number
  error: string | null
}

/** The commits the range picker offers, and where the work left its base. */
export interface Revisions {
  vcs: Vcs | null
  branch: string | null
  base: { ref: string; node: string } | null
  /** The newest commits up to the working copy's parent, newest first. */
  revs: Rev[]
  error: string | null
}

/** A repository the Changes tab can show for a session. */
export interface RepoChoice {
  /** The folder Changes diffs: the session's own folder, or the repository's top folder. */
  dir: string
  vcs: Vcs
  name: string
  /** The session's own folders, Claude Code's additional directories, or a project root's repositories. */
  from: 'session' | 'added' | 'project'
}

/** A file of a repository's working copy as text, for finding review comments again. */
export type RepoText = { kind: 'text'; text: string } | { kind: 'missing' } | { kind: 'other' }

export interface FilesApi {
  /** A file of a session: inside its folder, or outside when the session's chat mentions it. */
  read(session: string, ref: string): Promise<FileView>
  /** A validated local image or video, served through LARP's media protocol. */
  media(session: string, ref: string): Promise<string | null>
  /** Select the file in the user's file manager after checking the session path. */
  reveal(session: string, ref: string): Promise<void>
  /**
   * What the session changed in its folder against the branch it started from, uncommitted work included.
   * `root`, here and below: another repository's folder picked in Changes (RepoChoice.dir); null: the session's.
   */
  changes(session: string, root?: string | null): Promise<Changes>
  /** The changes from one commit to another (`to` null: the working copy). Full hashes only. */
  diff(session: string, from: string, to: string | null, root?: string | null): Promise<Changes>
  /** Recent commits of the session's repository, git or hg. */
  revisions(session: string, root?: string | null): Promise<Revisions>
  /** A picked or typed range as commits; `error` says why the text names nothing. */
  resolve(session: string, pick: RangePick, root?: string | null): Promise<{ range: ReviewRange; commits: Rev[] } | { error: string }>
  /** The commits of a range, oldest first, for stepping through it. */
  commits(session: string, from: string, to: string | null, root?: string | null): Promise<Rev[]>
  /** A file at a commit (full hash), `path` relative to the root; null when it was not there. */
  show(session: string, node: string, path: string, root?: string | null): Promise<string | null>
  /** A file of the repository's working copy, `path` relative to the root, as text. */
  text(session: string, path: string, root?: string | null): Promise<RepoText>
  /** The repositories Changes can switch to for the session. */
  repos(session: string): Promise<RepoChoice[]>
  /** A folder dialog for a repository; null when cancelled. */
  pickRepo(): Promise<string | null>
  /**
   * The explorer: the entries of the session's folders named (relative, `''` is the root) and the git marks.
   * `fresh` lists the files again; otherwise the last list is used (opening a folder).
   */
  tree(session: string, dirs: string[], fresh: boolean): Promise<TreeData>
  /** Files of the session's folder whose path matches a fuzzy query, best first. */
  find(session: string, query: string, limit: number): Promise<FindResult>
  /** Open the file in the user's editor, at the line. Same check as read. */
  openInEditor(session: string, ref: string, line: number | null): Promise<void>
}
