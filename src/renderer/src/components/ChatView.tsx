import { Hint } from '@/components/ui/tooltip'
import { getPref } from '@/lib/prefs'
import { diffLines } from 'diff'
import {
  ArrowDown,
  Check,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleStop,
  CircleX,
  Clock,
  Copy,
  CornerDownRight,
  FileSymlink,
  Gauge,
  GitPullRequest,
  Hand,
  History,
  Hourglass,
  Inbox,
  KanbanSquare,
  ListTodo,
  type LucideIcon,
  MessageCircleQuestion,
  MessageSquareText,
  Minus,
  Network,
  ShieldAlert,
  Square,
  Moon,
  Sunrise,
  Wallet,
  X,
  Zap
} from 'lucide-react'
import { createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotionConfig } from 'motion/react'
import { FOLD, Reveal, useHeightTween } from './Reveal'
import Markdown from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { onReveal, revealTarget } from '@/lib/reveal'
import { linkTickets, TicketContext } from '@/lib/tickets'
import { FileSession, linkFiles, urlTransform } from '@/lib/filelinks'
import { useReviews } from '@/lib/reviews'
import { linkReviews, parseReviewHref } from '../../../../shared/review.mts'
import { ReviewCardText, ReviewShowCard, useReviewCard } from './ReviewCard'
import { ReviewChip } from './ReviewChip'
import { openDiff, openFile } from '@/lib/sidepanel'
import { openLink } from '@/lib/browser'
import { splitLocal } from '../../../../shared/browser.mts'
import { hrefRef } from '../../../../shared/files.mts'
import { mediaOf } from '../../../../shared/session-tools.mts'
import { type AgentKind, AGENT_NAMES } from '../../../../shared/agent-kind.mts'
import { issueUrl, keyInHref } from '../../../../shared/keys.mts'
import type { Task } from '../../../../shared/tasks.mts'
import { chatRows, endedTurn, endOutOfView, lineStats, statsText, summarize, type CallData, type LineStats, type Row } from '../../../../shared/chat.mts'
import { isHelperNote, withoutBrief } from '../../../../shared/subsessions.mts'
import { advisorLook } from '../../../../shared/advisor.mts'
import { toolPhrase } from '../../../../shared/tool-phrases.mts'
import { useTranscript, useTranscriptLoaded } from '@/lib/transcripts'
import { useShown } from '@/lib/shown'
import { FreshRows } from '@/lib/fresh.mts'
import type { ExitInfo } from '../../../../shared/protocol'
import { ExitReport } from './ExitReport'
import { AgentCard } from './AgentCard'
import { agentChildren, descendants, readAgentMessage, readAgentStop, type AgentInfo } from '../../../../shared/agent-view.mts'
import { openAgent, showTab } from '@/lib/agents'
import { useIsManager, useSession } from '@/lib/helpers'
import { type LarpNote, type NoteEvent, noteEvents, type NoteKind, noteTitle } from '../../../../shared/manager-note.mts'
import { PanelCallCard } from './PanelCard'
import { HelperCallCard } from './HelperCard'
import { openImage, Thumb } from './ImageViewer'
import { ActivityLoader, MiniLoader, type ActivityKind } from './Activity'
import { currentKind } from './WorkingLine'
import { MessageActions, QuotedText } from './Quotes'
import { RunInBackground } from './RunInBackground'
import { type BlockActions, BlockedCall, BlocksNotice } from './Blocked'

// Only a fence that names its language is highlighted: guessing turned plain prose into "perl".
const md = { remarkPlugins: [remarkGfm, linkFiles], rehypePlugins: [[rehypeHighlight, { detect: false, ignoreMissing: true }]] as never, urlTransform }
/** Text of a rendered node tree (for copying a code block). */
function textOf(n: React.ReactNode): string {
  if (n == null || typeof n === 'boolean') return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map(textOf).join('')
  if (typeof n === 'object' && 'props' in n) return textOf((n as { props: { children?: React.ReactNode } }).props.children)
  return ''
}

/** A code block: language on top, copy on hover, lines wrap instead of scrolling sideways. Markdown shows
 * rendered by default, with a switch to its source. */
function CodeBlock({ children }: { children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false)
  const code = Array.isArray(children) ? children[0] : children
  const cls = (code as { props?: { className?: string } } | undefined)?.props?.className ?? ''
  const lang = cls.match(/language-([\w+#-]+)/)?.[1]
  const isMd = lang === 'markdown' || lang === 'md'
  const [preview, setPreview] = useState(true)
  const pill = useId()
  const source = textOf(children).replace(/\n$/, '')
  return (
    <div className="group/code relative">
      <div className="flex h-8 items-center justify-between rounded-t-lg border border-b-0 border-line bg-surface-2 px-2 pl-3 text-[11px] text-fg-3 select-none">
        <span className="font-mono">{lang ?? 'text'}</span>
        <span className="flex items-center gap-1.5">
          <button
            onClick={() => {
              window.larp.copy(source)
              setCopied(true)
              setTimeout(() => setCopied(false), 1200)
            }}
            className="flex items-center gap-1 px-1 opacity-0 transition-opacity group-hover/code:opacity-100 hover:text-fg"
          >
            {copied ? <Check size={11} /> : <Copy size={11} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
          {isMd && (
            <span className="flex rounded-md bg-[var(--border)] p-px">
              {(['Preview', 'Code'] as const).map((m) => {
                const on = (m === 'Preview') === preview
                return (
                  <button
                    key={m}
                    onClick={() => setPreview(m === 'Preview')}
                    className={['relative h-[22px] rounded-[5px] px-2 text-[11px] font-medium transition-colors', on ? 'text-fg' : 'text-fg-3 hover:text-fg-2'].join(' ')}
                  >
                    {/* The white pill glides to the picked side; one per code block. */}
                    {on && <motion.span data-seg-pill layoutId={pill} layoutDependency={preview} transition={FOLD} className="absolute inset-0 rounded-[5px] bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.15)]" />}
                    <span className="relative">{m}</span>
                  </button>
                )
              })}
            </span>
          )}
        </span>
      </div>
      {isMd && preview ? (
        <div className="chat-md rounded-b-lg border border-line px-4 py-3">
          <Markdown {...md} components={{ ...link, pre: ({ children: c }) => <pre>{c}</pre> }}>
            {source}
          </Markdown>
        </div>
      ) : (
        <pre className="!mt-0 rounded-t-none">{children}</pre>
      )}
    </div>
  )
}

/** Output a tool printed, with the dev server addresses in it as links to the side panel's browser. */
function Printed({ text }: { text: string }) {
  const session = useContext(FileSession)
  const parts = useMemo(() => (session ? splitLocal(text) : [text]), [session, text])
  return (
    <>
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          p
        ) : (
          <a key={i} href={p.url} className="page-link" onClick={(e) => openLink(session, p.url, e) && e.preventDefault()} onAuxClick={(e) => e.button === 1 && openLink(session, p.url, e) && e.preventDefault()}>
            {p.text}
          </a>
        )
      )}
    </>
  )
}

function ChatMedia({ session, path, kind, alt, video }: {
  session: string; path: string; kind: 'image' | 'video'; alt?: string; video?: React.RefObject<HTMLVideoElement | null>
}) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void window.files.media(session, path).then((value) => { if (alive) setUrl(value) }).catch(() => {})
    return () => { alive = false }
  }, [session, path])
  if (!url) return alt ? <span data-chat-file={path}>{alt}</span> : null
  return (
    <span data-chat-file={path} className="my-2 block max-w-full">
      {kind === 'image' ? <Thumb src={url} all={[url]} alt={alt} />
        : <video ref={video} src={url} controls preload="metadata" aria-label={alt || path.split(/[\\/]/).pop()}
          className="block max-h-80 max-w-full rounded-lg border border-line" />}
    </span>
  )
}

/** A link in an answer; links to a ticket of a tracker look like one. */
function Link({ href, title, children }: { href?: string; title?: string; children?: React.ReactNode }) {
  const { links } = useContext(TicketContext)
  const session = useContext(FileSession)
  const video = useRef<HTMLVideoElement>(null)
  const rv = session ? parseReviewHref(href) : null
  if (rv) return <ReviewChip session={session!} review={rv.review} n={rv.n}>{children}</ReviewChip>
  const ticket = keyInHref(href, Object.values(links))
  const file = session ? hrefRef(href) : null
  if (session && file) {
    const media = mediaOf(file.path)
    return (
      <>
        <a
          href="#"
          className="file-link"
          data-chat-file={file.path}
          onClick={(e) => {
            e.preventDefault()
            if (video.current) {
              const player = video.current
              player.scrollIntoView({ block: 'nearest' })
              void player.play().catch(() => player.focus())
            } else openFile(session, file.path, file.line)
          }}
        >
          {children}
        </a>
        {media && <ChatMedia key={`${session}:${file.path}`} session={session} path={file.path} kind={media} video={video} />}
      </>
    )
  }
  return (
    // A ticket link has its own hover card; a second tooltip with its title would cover it.
    <Hint label={ticket ? undefined : title}>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className={ticket ? 'ticket-link' : undefined}
        // Web pages open in the side panel's browser; Ctrl, Shift or the middle button: the person's browser.
        onClick={(e) => openLink(session, href, e) && e.preventDefault()}
        onAuxClick={(e) => e.button === 1 && openLink(session, href, e) && e.preventDefault()}
      >
        {children}
      </a>
    </Hint>
  )
}

function ChatImage({ src, alt }: { src?: string | Blob; alt?: string }) {
  const session = useContext(FileSession)
  const raw = typeof src === 'string' ? src : ''
  const ref = hrefRef(raw)
  if (session && ref) return <ChatMedia key={`${session}:${ref.path}`} session={session} path={ref.path} kind="image" alt={alt} />
  const url = raw.startsWith('/') ? `adfile://${encodeURI(raw)}` : raw.startsWith('file://') ? raw.replace(/^file:/, 'adfile:') : raw
  return url ? <Thumb src={url} all={[url]} alt={alt} className="my-2 inline-block" /> : <span>{alt}</span>
}

const link = { a: Link, pre: CodeBlock, img: ChatImage }

const Text = memo(function Text({ text }: { text: string }) {
  const tickets = useContext(TicketContext)
  const reviews = useReviews(useContext(FileSession))
  const plugins = useMemo(() => [remarkGfm, linkTickets(tickets), linkReviews(reviews), linkFiles], [tickets, reviews])
  return (
    <div className="chat-md">
      <Markdown remarkPlugins={plugins} rehypePlugins={md.rehypePlugins} urlTransform={urlTransform} components={link}>
        {text}
      </Markdown>
    </div>
  )
})

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Line diff of an edit: removed lines red, added green, a little context around them. */
function Diff({ before, after }: { before: string; after: string }) {
  const parts = diffLines(before, after)
  return (
    <pre className="chat-pre chat-diff">
      {parts.map((p, i) => {
        const lines = p.value.replace(/\n$/, '').split('\n')
        const kind = p.added ? 'add' : p.removed ? 'del' : 'ctx'
        const shown = kind === 'ctx' && lines.length > 6 ? [...lines.slice(0, 2), '⋯', ...lines.slice(-2)] : lines
        return shown.map((l, k) => (
          <span key={`${i}-${k}`} className={`dl dl-${kind}`}>
            {kind === 'add' ? '+ ' : kind === 'del' ? '- ' : '  '}
            {l}
            {'\n'}
          </span>
        ))
      })}
    </pre>
  )
}

function Detail({ c }: { c: CallData }) {
  const res = c.result && (
    <pre className={['chat-pre', c.result.ok ? '' : 'text-[var(--bad-text)]'].join(' ')}>{c.result.text ? <Printed text={c.result.text} /> : '(no output)'}</pre>
  )
  if (typeof c.args.patch === 'string') return (
    <pre className="chat-pre chat-diff">{c.args.patch.split('\n').map((line, i) => (
      <div key={i} className={line.startsWith('+') ? 'text-[var(--ok-text)]' : line.startsWith('-') ? 'text-[var(--bad-text)]' : undefined}>
        {line || ' '}
      </div>
    ))}</pre>
  )
  if (c.tool === 'Edit') return <Diff before={str(c.args.old_string)} after={str(c.args.new_string)} />
  if (c.tool === 'MultiEdit' && Array.isArray(c.args.edits))
    return (
      <>
        {(c.args.edits as Record<string, unknown>[]).map((e, i) => (
          <Diff key={i} before={str(e.old_string)} after={str(e.new_string)} />
        ))}
      </>
    )
  if (c.tool === 'Write') return <Diff before="" after={str(c.args.content)} />
  if (c.tool === 'Bash')
    return (
      <>
        <pre className="chat-pre text-fg">
          <span className="text-fg-3">$ </span>
          {str(c.args.command)}
        </pre>
        {res}
      </>
    )
  return (
    <>
      <pre className="chat-pre">{JSON.stringify(c.args, null, 2)}</pre>
      {res}
    </>
  )
}

/** The answers in an AskUserQuestion result: …"Which color?"="Blue"… -> Blue */
function answers(text: string): string | null {
  const all = [...text.matchAll(/"[^"]*"="([^"]*)"/g)].map((m) => m[1])
  return all.length ? all.join(' · ') : null
}

/** The session a running command or subagent can be moved to the background in (Ctrl+B); null where it cannot. */
const BgSession = createContext<string | null>(null)

function Call({ c, live }: { c: CallData; live: boolean }) {
  const [open, setOpen] = useState(false)
  // No result yet: running while Claude works, otherwise waiting (for a permission, or it was cut off).
  const state = c.result ? (c.result.ok ? 'ok' : 'err') : live ? 'run' : 'wait'
  const bgSession = useContext(BgSession)
  const bg = state === 'run' && bgSession ? <RunInBackground key={c.id} session={bgSession} tool={c.tool} at={c.at} /> : null
  const answer = c.tool === 'AskUserQuestion' && c.result?.ok ? answers(c.result.text) : null
  const st = useMemo(() => lineStats(c), [c])
  return (
    <div>
      <button
        onClick={() => setOpen((o) => !o)}
        className="group flex w-full min-w-0 items-center gap-2 rounded-md py-[3px] text-left text-[12px] text-fg-3 transition-colors hover:text-fg-2"
      >
        <span className="grid size-3.5 shrink-0 place-items-center">
          {state === 'run' ? (
            <MiniLoader size={12} color="var(--warn)" />
          ) : state === 'err' ? (
            <X size={12} className="text-[var(--bad)]" />
          ) : state === 'wait' ? (
            <Circle size={9} className="opacity-60" />
          ) : (
            <Check size={12} className="opacity-60" />
          )}
        </span>
        <span className={['shrink-0 font-medium text-fg-2', state === 'run' ? 'shimmer' : ''].join(' ')}>{toolPhrase(c.tool, c.args, state === 'run')}</span>
        {answer ? (
          <span className="min-w-0 truncate text-fg-2">→ {answer}</span>
        ) : (
          // A skill's name is in the phrase already.
          c.tool !== 'Skill' && <span className="min-w-0 truncate font-mono text-[11.5px]">{c.summary}</span>
        )}
        {st && <Stats s={st} />}
        <OpenInPanel c={c} />
        {bg && <span className="ml-auto flex shrink-0">{bg}</span>}
        <ChevronRight size={12} className={['shrink-0 opacity-0 transition group-hover:opacity-60', bg ? '' : 'ml-auto', open ? 'rotate-90' : ''].join(' ')} />
      </button>
      {c.result?.images && (
        <div className="mt-1 mb-2 ml-5 flex flex-wrap gap-2">
          {c.result.images.map((im, i) => (
            <Thumb key={i} src={im} all={c.result!.images!} className="max-w-[320px]" />
          ))}
        </div>
      )}
      <Reveal show={open}>
        <div className="mt-1 mb-2 ml-5 space-y-1.5">
          <Detail c={c} />
        </div>
      </Reveal>
    </div>
  )
}

/** A tool call on a file (Read, Edit, Write): opens that file in the side panel, at the line a Read started. */
function OpenInPanel({ c }: { c: CallData }) {
  const session = useContext(FileSession)
  const path = str(c.args.file_path ?? c.args.notebook_path)
  if (!session || !path) return null
  const line = typeof c.args.offset === 'number' && c.args.offset > 0 ? c.args.offset : null
  const changed = c.result?.ok && typeof c.args.diff_path === 'string' ? c.args.diff_path : null
  const label = changed ? 'Open in Changes' : 'Open in the side panel'
  return (
    <Hint label={label}>
      <span
        role="button"
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation()
          if (changed) openDiff(session, changed)
          else openFile(session, path, line)
        }}
        className="grid size-5 shrink-0 place-items-center rounded text-fg-3 opacity-0 transition-opacity group-hover:opacity-70 hover:!opacity-100 hover:text-fg"
      >
        <FileSymlink size={11} />
      </span>
    </Hint>
  )
}

/** Lines added in green, removed in red. */
function Stats({ s }: { s: LineStats }) {
  return (
    <span className="inline-flex shrink-0 gap-1 font-mono text-[11px]">
      {statsText(s)
        .split(' ')
        .map((x) => (
          <span key={x} className={x.startsWith('+') ? 'text-[var(--ok-text)]' : 'text-[var(--bad-text)]'}>
            {x}
          </span>
        ))}
    </span>
  )
}

/** Opening something stops the chat from following the end, so the opened part stays where I clicked. */
const Hold = createContext<() => void>(() => {})

/** A run of tool calls as one line: what kinds ran, how many failed, the images; the calls behind the chevron. */
function ToolRun({ calls, live }: { calls: CallData[]; live: boolean }) {
  const [open, setOpen] = useState(() => getPref('chat.toolsOpen'))
  const hold = useContext(Hold)
  const sum = useMemo(() => summarize(calls), [calls])
  const toggle = (): void => {
    if (!open) hold()
    setOpen((o) => !o)
  }
  const thumbs = sum.images.slice(0, 4)
  return (
    <div>
      <div data-zen-meta data-tool-keep={sum.failed > 0 || sum.images.length > 0 ? '' : undefined} className="group flex min-w-0 items-center gap-2 py-[3px] text-[12.5px] text-fg-3">
        <button onClick={toggle} aria-expanded={open} className="min-w-0 truncate text-left transition-colors group-hover:text-fg-2">
          {sum.phrases.map((p, i) => (
            <span key={i}>
              {i > 0 && ', '}
              {p.text}
              {p.stats && (
                <>
                  {' '}
                  <Stats s={p.stats} />
                </>
              )}
            </span>
          ))}
          {sum.more > 0 && `, and ${sum.more} more action${sum.more === 1 ? '' : 's'}`}
          {sum.failed > 0 && (
            <>
              , <span className="text-[var(--bad-text)]">{sum.failed} failed</span>
            </>
          )}
        </button>
        {thumbs.length > 0 && (
          <span className="flex shrink-0 items-center gap-1">
            {thumbs.map((im, i) => (
              <button key={i} onClick={() => openImage(sum.images, i)} className="overflow-hidden rounded-[4px] border border-line transition-colors hover:border-line-strong">
                <img src={im} alt="" draggable={false} className="block h-5 w-auto max-w-10 object-cover" />
              </button>
            ))}
            {sum.images.length > thumbs.length && <span className="text-[11px]">+{sum.images.length - thumbs.length}</span>}
          </span>
        )}
        <button onClick={toggle} tabIndex={-1} aria-hidden className="shrink-0 transition-colors group-hover:text-fg-2">
          <ChevronRight size={13} className={['transition-transform', open ? 'rotate-90' : ''].join(' ')} />
        </button>
      </div>
      <Reveal show={open}>
        <div className="mt-0.5 mb-1.5 ml-1 border-l border-line pl-3">
          {calls.map((c) => (
            <Call key={c.id} c={c} live={live} />
          ))}
        </div>
      </Reveal>
    </div>
  )
}

/** The advisor (a second model reading along): working, done or failed. Its answer is encrypted. */
function AdvisorRow({ calls, over, live }: { calls: CallData[]; over: boolean; live: boolean }) {
  const a = advisorLook(calls, over, live)
  return (
    <div data-advisor={a.state} className="flex min-w-0 items-center gap-2 py-[3px] text-[12.5px] text-fg-3">
      <span className="grid size-3.5 shrink-0 place-items-center">
        {a.state === 'run' ? (
          <MiniLoader size={12} color="var(--warn)" />
        ) : a.state === 'err' ? (
          <X size={12} className="text-[var(--bad)]" />
        ) : a.state === 'ok' ? (
          <Check size={12} className="text-[var(--ok)]" />
        ) : (
          <Circle size={9} className="opacity-60" />
        )}
      </span>
      <span className={['shrink-0 font-medium text-fg-2', a.state === 'run' ? 'shimmer' : ''].join(' ')}>{a.title}</span>
      <span className="min-w-0 truncate">
        {[a.model, a.detail, a.ms != null && a.ms >= 1000 ? duration(a.ms) : ''].filter(Boolean).join(' · ')}
      </span>
    </div>
  )
}

/** Claude's task list, under the newest message of the turn that made it; it stays there when the turn ends. */
function PlanCard({ tasks }: { tasks: Task[] }) {
  const done = tasks.filter((t) => t.status === 'completed').length
  return (
    <div data-zen-card className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
      <div className="mb-1.5 flex items-center gap-2 text-[12px] text-fg-3">
        <ListTodo size={13} />
        <span className="font-medium text-fg-2">
          {done}/{tasks.length}
        </span>
        {done === tasks.length && <span>all done</span>}
      </div>
      <ul className="space-y-1">
        {tasks.map((t, i) => (
          <li key={i} className="flex items-start gap-2.5 text-[12.5px] leading-[1.45]">
            <span className="mt-[2px] grid size-3.5 shrink-0 place-items-center">
              {t.status === 'completed' ? (
                <Check size={12} className="text-fg-3" />
              ) : t.status === 'in_progress' ? (
                <span className="size-1.5 rounded-full bg-fg" />
              ) : (
                <Circle size={10} className="text-fg-3" />
              )}
            </span>
            <span className={t.status === 'completed' ? 'text-fg-3' : t.status === 'in_progress' ? 'font-medium text-fg' : 'text-fg-2'}>{t.content}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

// One formatter for every row: toLocaleTimeString with options builds a new one on each call.
const CLOCK = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const clock = (iso: string): string => (iso ? CLOCK.format(new Date(iso)) : '')

export function duration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

/** The end of an earlier turn: how long Claude worked and when it was done. The latest one is the working line's. */
function Turn({ ms, at, fresh, grow }: { ms: number; at: string; fresh: boolean; grow: boolean }) {
  const line = (
    <div data-zen-hide className={['flex items-center gap-1.5 pt-0.5 text-[11.5px] text-fg-3', fresh && !grow ? 'chat-in' : ''].join(' ')}>
      <Check size={12} className="opacity-70" />
      <span>
        Worked for {duration(ms)}
        {at && <span className="text-fg-3/80"> · done {clock(at)}</span>}
      </span>
    </div>
  )
  // Back from the working line (the next turn began): it opens its room, so what is below moves down instead of
  // jumping. The gap under it (space-y-3) is padding inside the fold, so it grows too; zen hides the whole fold.
  return grow ? (
    <Reveal show appear className="mb-0" data-zen-hide="">
      <div className="pb-3">{line}</div>
    </Reveal>
  ) : (
    line
  )
}

/** Claude Code's recap of where things stand (written while I was away). */
function Recap({ text, at, fresh }: { text: string; at: string; fresh: boolean }) {
  return (
    <div className={['rounded-xl border border-line bg-surface-2/50 px-3.5 py-2.5', fresh ? 'chat-in' : ''].join(' ')}>
      <div className="mb-1 flex items-center gap-1.5 text-[11.5px] font-medium text-fg-2">
        <History size={12} className="text-fg-3" />
        Recap
        <span className="font-normal text-fg-3">· {clock(at)}</span>
      </div>
      <div className="text-[13px] leading-[1.55] text-fg">{text}</div>
    </div>
  )
}

/**
 * Where Claude Code compacted the conversation: a quiet divider with the time. The summary it goes on from sits
 * folded behind the chevron; it is Claude Code's text, so it must not look like a prompt of mine.
 */
function Compacted({ text, at, fresh }: { text: string; at: string; fresh: boolean }) {
  const [open, setOpen] = useState(false)
  const hold = useContext(Hold)
  return (
    <div data-compact className={fresh ? 'chat-in' : ''}>
      <div className="flex items-center gap-2 py-0.5 text-[11.5px] text-fg-3">
        <span className="h-px flex-1 bg-[var(--border)]" />
        <button
          onClick={() => {
            if (!open) hold()
            setOpen((o) => !o)
          }}
          disabled={!text}
          aria-expanded={open}
          className="flex shrink-0 items-center gap-1 transition-colors enabled:hover:text-fg-2"
        >
          Conversation compacted
          {at && <span className="text-fg-3/80">· {clock(at)}</span>}
          {text && <ChevronRight size={12} className={['transition-transform', open ? 'rotate-90' : ''].join(' ')} />}
        </button>
        <span className="h-px flex-1 bg-[var(--border)]" />
      </div>
      <Reveal show={open}>
        <div data-zen-card className="chat-compact mt-2 max-h-[420px] overflow-y-auto rounded-xl border border-line bg-surface-2/50 px-3.5 py-2.5">
          <Text text={text} />
        </div>
      </Reveal>
    </div>
  )
}

const NOTE_ICON: Record<NoteKind, LucideIcon> = { batch: Inbox, brief: MessageSquareText, away: MessageSquareText, daily: Sunrise, evening: Moon, limit: Gauge, budget: Wallet }

/** An event's icon. Shapes differ wherever colours do, so zen (grey) still tells CI red from green. */
function eventIcon(e: NoteEvent): { Icon: LucideIcon; tone?: string } {
  switch (e.k) {
    case 'finished':
      return { Icon: Check }
    case 'asks':
      return { Icon: e.what.startsWith('asks') ? MessageCircleQuestion : Hand, tone: 'text-[var(--amber)]' }
    case 'stuck':
      return { Icon: Hourglass, tone: 'text-[var(--amber)]' }
    case 'blocked':
      return { Icon: ShieldAlert, tone: 'text-[var(--amber)]' }
    case 'pr':
      return { Icon: GitPullRequest }
    case 'exited':
      return { Icon: CircleStop }
    case 'ci':
      return e.green ? { Icon: CircleCheck, tone: 'text-[var(--ok)]' } : { Icon: CircleX, tone: 'text-[var(--bad)]' }
    case 'ticket':
      return { Icon: KanbanSquare }
    case 'acted':
      return { Icon: Zap }
    case 'budget':
      return { Icon: Wallet }
    case 'usage':
      return { Icon: Gauge, tone: 'text-[var(--amber)]' }
    default:
      return { Icon: Minus }
  }
}

/** The session or ticket an event names: a link that opens it, plain text when there is nothing to open. */
function EventName({ e }: { e: NoteEvent }) {
  const known = useSession(e.session ?? null)
  const { links } = useContext(TicketContext)
  const session = useContext(FileSession)
  const cls = 'font-medium text-fg-2 underline-offset-2 hover:text-fg hover:underline'
  if (e.session && known)
    return (
      <button type="button" onClick={() => showTab(e.session!)} className={cls}>
        {e.name}
      </button>
    )
  const prefix = e.ticket?.split('-')[0]
  const url = e.k === 'ticket' && e.ticket && prefix && links[prefix] ? issueUrl(links[prefix], e.ticket) : null
  if (url)
    return (
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        data-ticket-link
        className={cls}
        onClick={(ev) => openLink(session, url, ev) && ev.preventDefault()}
        onAuxClick={(ev) => ev.button === 1 && openLink(session, url, ev) && ev.preventDefault()}
      >
        {e.name}
      </a>
    )
  return e.name ? <span className="font-medium text-fg-2">{e.name}</span> : null
}

/**
 * A message LARP typed into the manager (a batch of changes, a brief or plan request, a notice): one quiet row with
 * the time, its events behind the chevron. The CLI got the full text with ids and LARP's instructions; the user
 * needs neither.
 */
function LarpNoteRow({ note, at, fresh }: { note: LarpNote; at: string; fresh: boolean }) {
  const [open, setOpen] = useState(false)
  const hold = useContext(Hold)
  const events = noteEvents(note)
  const Icon = NOTE_ICON[note.parts[0].kind]
  return (
    <div data-larp-note={note.parts[0].kind} className={['mt-4 first:mt-0', fresh ? 'chat-in' : ''].join(' ')}>
      <div data-zen-meta className="flex items-center gap-2 py-0.5 text-[11.5px] text-fg-3">
        <span className="h-px flex-1 bg-[var(--border)]" />
        <button
          type="button"
          onClick={() => {
            if (!open) hold()
            setOpen((o) => !o)
          }}
          disabled={!events.length}
          aria-expanded={events.length ? open : undefined}
          className="flex min-w-0 shrink items-center gap-1.5 transition-colors enabled:hover:text-fg-2"
        >
          <Icon size={12} className="shrink-0" aria-hidden />
          <span className="truncate">{noteTitle(note)}</span>
          {at && <span className="shrink-0 text-fg-3/80">· {clock(at)}</span>}
          {events.length > 0 && <ChevronRight size={12} className={['shrink-0 transition-transform', open ? 'rotate-90' : ''].join(' ')} aria-hidden />}
        </button>
        <span className="h-px flex-1 bg-[var(--border)]" />
      </div>
      {events.length > 0 && (
        <Reveal show={open}>
          <ul data-zen-card className="mx-auto mt-2 max-w-[600px] space-y-1.5 rounded-xl border border-line bg-surface-2/50 px-3.5 py-2.5 text-[12.5px] leading-[1.5]">
            {events.map((e, i) => {
              const { Icon: EventIcon, tone } = eventIcon(e)
              return (
                <li key={i} data-larp-event={e.k} className="flex gap-2">
                  <EventIcon size={13} className={['mt-[3px] shrink-0', tone ?? 'text-fg-3'].join(' ')} aria-hidden />
                  <div className="min-w-0">
                    <div className="text-fg-2">
                      <EventName e={e} /> {e.what}
                    </div>
                    {e.quote && <div className="line-clamp-2 text-fg-3">“{e.quote}”</div>}
                    {e.detail && <div className="line-clamp-2 text-fg-3">{e.detail}</div>}
                  </div>
                </li>
              )
            })}
          </ul>
        </Reveal>
      )}
    </div>
  )
}

/** The session as a conversation: prompts, answers as markdown, tool calls as quiet lines. */
/** One of my prompts; very long ones (pasted logs, specs) start folded. */
function PendingImages({ images }: { images: string[] }) {
  if (!images.length) return null
  return (
    <div className="mb-2 flex flex-wrap gap-2 opacity-70">
      {images.map((im) => (
        <img key={im} src={im} alt="" className="max-h-24 rounded-md border border-line" />
      ))}
    </div>
  )
}

/** My prompt's bubble; a message still on its way (ChatView's `pending`) is the same bubble, dimmed (`.sm-sending`). */
export const BUBBLE = 'ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-surface-2 px-3.5 py-2.5 text-[13px] text-fg'

function UserText({ text, images, all, fresh, settle, sending = false }: { text: string; images?: string[]; all: string[]; fresh: boolean; settle: boolean; sending?: boolean }) {
  const shown = text.replace(/^(\[Image #\d+\]\s*)+/, '')
  // A review I sent shows as a card; only the text around it counts towards folding.
  const card = useReviewCard(shown)
  const rest = card ? `${card.before}\n${card.after}`.trim() : text
  const long = rest.length > 900 || rest.split('\n').length > 12
  const [open, setOpen] = useState(!long)
  const hold = useContext(Hold)
  const [box, mark] = useHeightTween<HTMLDivElement>()
  return (
    // A row that takes the place of the message as it was sent (pending) only brightens to its full colours.
    <div ref={box} className={[BUBBLE, sending ? 'chat-in sm-sending' : settle ? 'sm-settle' : fresh ? 'chat-in' : ''].join(' ')}>
      {images && images.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {images.map((im, i) => (
            <Thumb key={i} src={im} all={all} className="max-w-[260px]" />
          ))}
        </div>
      )}
      {text &&
        (card ? (
          <ReviewCardText card={card} className={['select-text', open ? '' : 'line-clamp-6'].join(' ')} />
        ) : (
          <QuotedText text={shown} className={['select-text', open ? '' : 'line-clamp-6'].join(' ')} />
        ))}
      {long && (
        <button
          onClick={() => {
            mark()
            if (!open) hold()
            setOpen((o) => !o)
          }}
          className="mt-1 text-[11.5px] text-fg-3 transition-colors hover:text-fg"
        >
          {open ? 'Show less' : `Show more (${rest.split('\n').length} lines)`}
        </button>
      )}
    </div>
  )
}

const findAgent = (agents: Map<string, AgentInfo>, agentId: string): AgentInfo | undefined => {
  for (const a of agents.values()) if (a.agentId === agentId) return a
  return undefined
}

/**
 * A message I sent a subagent through the session's Claude, or a stop I asked for: my bubble, with whom it is for
 * on top. The name opens the agent.
 */
function ToAgent({ row, session, known, fresh }: { row: Extract<Row, { k: 'to-agent' }>; session: string; known: AgentInfo | undefined | false; fresh: boolean }) {
  // A stop request carries the id only; the agent's own record has its name.
  const name = row.description || (known && known.description) || `agent ${row.agentId.slice(0, 8)}`
  return (
    <div data-to-agent={row.agentId} className={['mt-5 ml-auto w-fit max-w-[85%] first:mt-0', fresh ? 'chat-in' : ''].join(' ')}>
      <div className="mb-1 flex items-center justify-end gap-1 pr-1 text-[11px] text-fg-3">
        {row.stop ? <Square size={9} fill="currentColor" aria-hidden /> : <CornerDownRight size={11} aria-hidden />}
        <span>{row.stop ? 'Asked to stop' : 'To'}</span>
        {known ? (
          <button onClick={() => openAgent(session, row.agentId)} className="max-w-[240px] truncate text-fg-2 underline-offset-2 hover:text-fg hover:underline">
            {name}
          </button>
        ) : (
          <span className="max-w-[240px] truncate text-fg-2">{name}</span>
        )}
      </div>
      {!row.stop && row.message && (
        <div className="rounded-2xl rounded-br-md bg-surface-2 px-3.5 py-2.5 text-[13px] text-fg">
          <QuotedText text={row.message} className="select-text" />
        </div>
      )}
    </div>
  )
}

/** A helper's brief, at the top of its chat: what its lead asked of it. */
function Brief({ text, lead, onLead }: { text: string; lead: string | null; onLead?: () => void }) {
  const long = text.length > 600 || text.split('\n').length > 8
  const [open, setOpen] = useState(!long)
  const hold = useContext(Hold)
  const [box, mark] = useHeightTween<HTMLDivElement>()
  return (
    <div ref={box} data-zen-card className="rounded-xl border border-line bg-surface-2/50 px-3.5 py-2.5 text-[12.5px]">
      <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-medium text-fg-3">
        <CornerDownRight size={12} />
        Brief
        {lead && (
          <>
            <span>from</span>
            {onLead ? (
              <button onClick={onLead} className="truncate text-fg-2 underline-offset-2 hover:text-fg hover:underline">
                {lead}
              </button>
            ) : (
              <span className="truncate text-fg-2">{lead}</span>
            )}
          </>
        )}
      </div>
      <div className={['whitespace-pre-wrap text-fg-2', open ? '' : 'line-clamp-5'].join(' ')}>{text.trim()}</div>
      {long && (
        <button
          onClick={() => {
            mark()
            if (!open) hold()
            setOpen((o) => !o)
          }}
          className="mt-1 text-[11.5px] text-fg-3 transition-colors hover:text-fg"
        >
          {open ? 'Show less' : `Show all (${text.split('\n').length} lines)`}
        </button>
      )}
    </div>
  )
}

/** A note LARP typed into a lead when one of its helpers ended a turn: shown as what it is, not as my prompt. */
function HelperNote({ text, fresh }: { text: string; fresh: boolean }) {
  return (
    <div data-zen-card data-zen-meta className={['mt-5 flex gap-2.5 rounded-xl border border-dashed border-line-strong px-3.5 py-2.5 text-[12.5px] first:mt-0', fresh ? 'chat-in' : ''].join(' ')}>
      <Network size={13} className="mt-[3px] shrink-0 text-fg-3" />
      <div className="min-w-0 space-y-2 whitespace-pre-wrap text-fg-2">
        {text.split(/\n\n(?=\[(?:larp|wusel)\] )/).map((n, i) => {
          const [head, ...quote] = n.replace(/^\[(?:larp|wusel)\] /, '').split('\n')
          return (
            <div key={i}>
              <div className="text-fg-3">{head.replace(/ \([0-9a-f-]{8,}\)/, '').replace(/ Its last answer, quoted below,.*$/, '')}</div>
              {quote.length > 0 && <div className="mt-1 border-l-2 border-line-strong pl-2.5">{quote.map((l) => l.replace(/^> ?/, '')).join('\n')}</div>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/**
 * Back to the end of the chat. Shown while the end is out of view; while the session works it shows the working
 * line's spinner (more is being written below), which turns into the arrow on hover or keyboard focus.
 */
function JumpToEnd({ show, working, kind, onJump }: { show: boolean; working: boolean; kind: ActivityKind | 'done'; onJump: () => void }) {
  // Under reduced motion it only fades, from the first frame on.
  const rise = useReducedMotionConfig() ? 0 : 6
  return (
    <AnimatePresence initial={false}>
      {show && (
        // The wrapper centres the button; motion's y would overwrite a translate on the button itself.
        <motion.div
          key="jump"
          initial={{ opacity: 0, y: rise }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: rise }}
          transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
          className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center"
        >
          <button
            type="button"
            onClick={onJump}
            aria-label={working ? 'Jump to latest, still working' : 'Jump to latest'}
            data-working={working || undefined}
            className="jump-end pointer-events-auto grid size-9 place-items-center rounded-full border border-line-strong bg-surface text-fg-2 shadow-[var(--shadow-card)] transition-colors hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:outline-none"
          >
            <span className="jump-dots" aria-hidden>
              <ActivityLoader kind={kind} size={18} />
            </span>
            <ArrowDown size={16} strokeWidth={2} className="jump-arrow" aria-hidden />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** Rows a chat mounts from its end; scrolling near its top mounts this many more. */
const ROWS_AT_ONCE = 150

/**
 * Where a session's chat was scrolled when its view went away: at the end, or a row and how far below the top of
 * the box that row started, with the rows mounted then. A view made again for the session (a tab its pane let
 * go, a maximized pane, chat after terminal) starts there. A row is steadier than a scrollTop: rows that came
 * meanwhile or a new width change the heights.
 */
type Place = { atEnd: boolean; shown: number; row: string | null; offset: number }
const places = new Map<string, Place>()

function placeOf(el: HTMLElement, atEnd: boolean, shown: number): Place {
  if (atEnd) return { atEnd, shown: ROWS_AT_ONCE, row: null, offset: 0 }
  const top = el.getBoundingClientRect().top
  for (const r of el.querySelectorAll<HTMLElement>('[data-row]')) {
    const b = r.getBoundingClientRect()
    if (b.bottom > top) return { atEnd, shown, row: r.dataset.row ?? null, offset: b.top - top }
  }
  return { atEnd: true, shown: ROWS_AT_ONCE, row: null, offset: 0 }
}

export function ChatView({
  id,
  brief,
  working,
  pending,
  queued,
  starting,
  agent = 'claude',
  nested,
  tasks,
  tail,
  foldLastTurn = false,
  exit,
  endNote,
  background = null,
  blockActions = null,
  agentInfos,
  agentSession
}: {
  id: string
  /** A subagent's own chat: the session's agents by their Agent call, for the cards of the agents it started. */
  agentInfos?: Map<string, AgentInfo>
  /** The session a subagent's own chat belongs to. */
  agentSession?: string
  /** A helper's brief from its lead, shown at the top (its own first prompt row then goes). */
  brief?: { text: string; lead: string | null; onLead?: () => void } | null
  working: boolean
  /** The task list as the daemon keeps it (live); without it, the one in the transcript. */
  tasks?: Task[] | null
  /** A subagent's conversation inside its card: tighter. */
  nested?: boolean
  /** Prompts I just sent that the transcript does not have yet. */
  pending?: { id: string; text: string; images: string[] }[]
  /** Messages I sent while Claude works, waiting in its queue: under the working line, above the composer. */
  queued?: { id: string; text: string; images: string[] }[]
  /** A fresh session whose transcript does not exist yet. */
  starting?: boolean
  /** The CLI the session runs, named while it starts. */
  agent?: AgentKind
  /** What Claude is doing right now: the last line of the chat. */
  tail?: React.ReactNode
  /** The tail draws the turn the transcript ends with (its done tick), so that row is left out here. */
  foldLastTurn?: boolean
  /** The CLI exited on its own with a failure: its code and last terminal lines end the chat. */
  exit?: ExitInfo | null
  /** A system line that ends the chat (a session that archived itself). */
  endNote?: string | null
  /** The session to send Ctrl+B to, for "Run in background" on a running command or subagent; null hides it. */
  background?: string | null
  /** The buttons of the newest auto mode notice, while the session waits for me; null shows the notice without them. */
  blockActions?: BlockActions | null
}) {
  const all = useTranscript(id)
  const loaded = useTranscriptLoaded(id)
  const briefText = brief?.text
  const items = useMemo(() => withoutBrief(all, briefText), [all, briefText])
  // In a subagent's own chat `id` is its session's; LARP never types into a subagent.
  const manager = useIsManager(agentSession ? null : id)
  const { rows: list, images, agents: own, turnStart } = useMemo(() => chatRows(items, tasks, { manager }), [items, tasks, manager])
  const agents = useMemo(() => (agentInfos ? new Map([...own, ...agentInfos]) : own), [own, agentInfos])
  // Agents by the agent that started them, for the rows under each card.
  const children = useMemo(() => agentChildren(agents.values()), [agents])
  const folded = useMemo(() => (foldLastTurn ? (endedTurn(items)?.id ?? null) : null), [foldLastTurn, items])
  const box = useRef<HTMLDivElement>(null)
  // Whether the chat follows the end as it grows. The button below shows whether the end is out of view.
  const place = nested ? undefined : places.get(id)
  const atBottom = useRef(place?.atEnd ?? true)
  // The place to go back to once its row is mounted (see the layout effect below).
  const restore = useRef(place && !place.atEnd ? place : null)
  const [below, setBelow] = useState(false)
  // A long chat mounts only its last rows; scrolling near the top mounts more (see onScroll). With all rows of a
  // 400-turn chat mounted, the working loader's frames alone kept the renderer at about 60 % of a core.
  const [shown, setShown] = useState(place?.shown ?? ROWS_AT_ONCE)
  // Rows that were there when the pane opened appear at once; later ones fade in. By id, since the plan moves.
  // The same view can switch to another session (a tab in the pane): that one counts as just opened, at its end.
  // The end of the chat (a failed exit, a self-archive line) fades in only when it comes while the chat shows.
  const endAtMount = useRef({ exit: !!exit, note: !!endNote })
  const initialFor = useRef(id)
  if (initialFor.current !== id) {
    initialFor.current = id
    const p = nested ? undefined : places.get(id)
    atBottom.current = p?.atEnd ?? true
    restore.current = p && !p.atEnd ? p : null
    endAtMount.current = { exit: !!exit, note: !!endNote }
    if (below) setBelow(false)
    if (shown !== (p?.shown ?? ROWS_AT_ONCE)) setShown(p?.shown ?? ROWS_AT_ONCE)
  }
  const lastLen = useRef(list.length)
  if (list.length !== lastLen.current) {
    // While I read older rows, rows that come at the end must not unmount the ones I read.
    if (!atBottom.current && list.length > lastLen.current) setShown(shown + list.length - lastLen.current)
    lastLen.current = list.length
  }
  const from = Math.max(0, list.length - shown)
  const seen = useRef(new FreshRows())
  seen.current.update(id, loaded, list.map((r) => r.id))
  // Hidden, the chat held its rows; the ones that came meanwhile do not fade in when it shows.
  const tabShown = useShown()
  const wasShown = useRef(tabShown)
  if (tabShown && !wasShown.current) seen.current.settle(list.map((r) => r.id))
  wasShown.current = tabShown
  // My message as sent (pending) gives way to the transcript's row of it: that row is the same bubble, so it does
  // not fade in again; it only brightens (`settled`). Counted by how many pending messages went in this render.
  const settled = useRef(new Set<string>())
  const sentBefore = useRef(pending?.length ?? 0)
  const sentNow = pending?.length ?? 0
  if (sentNow < sentBefore.current) {
    let n = sentBefore.current - sentNow
    for (let i = list.length - 1; i >= 0 && n > 0; i--) {
      const r = list[i]
      if (r.k !== 'user' || !seen.current.fresh(r.id) || settled.current.has(r.id)) continue
      seen.current.seen(r.id)
      settled.current.add(r.id)
      n--
    }
  }
  sentBefore.current = sentNow
  // The turn the working line showed as done comes back as a row when the next turn starts: it is new here.
  const foldedBefore = useRef(folded)
  const grown = useRef(new Set<string>())
  if (foldedBefore.current !== folded) {
    if (foldedBefore.current && list.some((r) => r.id === foldedBefore.current)) {
      seen.current.renew(foldedBefore.current)
      grown.current.add(foldedBefore.current)
    }
    foldedBefore.current = folded
  }
  const fresh = (rid: string): boolean => seen.current.fresh(rid)
  /** Shows the button exactly while the end is out of view, from the box as it is now. */
  const sync = useCallback((el: HTMLElement): boolean => {
    const away = endOutOfView(el.scrollHeight, el.scrollTop, el.clientHeight)
    setBelow(away)
    return away
  }, [])
  const jump = useCallback(() => {
    const el = box.current
    if (!el) return
    // At once: a smooth scroll aims at the height it started with and falls short while rows keep arriving.
    el.scrollTop = el.scrollHeight
    atBottom.current = true
    setBelow(false)
    setShown(ROWS_AT_ONCE)
  }, [])
  const anchorOff = useRef<number | undefined>(undefined)
  const hold = useMemo(
    () => () => {
      atBottom.current = false
      // Scroll anchoring would otherwise keep a row below the opened part in place and push the clicked line up.
      const el = box.current
      if (!el) return
      // Off for as long as the part grows (Reveal), and a frame more.
      el.style.overflowAnchor = 'none'
      clearTimeout(anchorOff.current)
      anchorOff.current = window.setTimeout(() => (el.style.overflowAnchor = ''), FOLD.duration * 1000 + 50)
    },
    []
  )

  // The view goes: keep where it was scrolled for the next view of this session. A layout effect, so the rows are
  // still there to measure.
  const shownNow = useRef(shown)
  shownNow.current = shown
  useLayoutEffect(() => {
    if (nested) return
    return () => {
      const el = box.current
      if (el) places.set(id, placeOf(el, atBottom.current, shownNow.current))
    }
  }, [id, nested])

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const back = restore.current
    if (back) {
      const row = back.row ? el.querySelector<HTMLElement>(`[data-row="${CSS.escape(back.row)}"]`) : null
      if (row) {
        el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - back.offset
        restore.current = null
        atBottom.current = false
        sync(el)
        return
      }
      // Not there yet: wait for the history. Once it is in and the row is not, the chat starts at its end.
      if (!loaded) return
      restore.current = null
      atBottom.current = true
    }
    if (atBottom.current) {
      el.scrollTop = el.scrollHeight
      // Following the end again after reading older rows: let them go.
      if (shown > ROWS_AT_ONCE) setShown(ROWS_AT_ONCE)
    }
    // Only when the end is really out of view: with less than a screen of chat there is nothing to scroll to,
    // and no scroll event would ever take the button away again.
    else sync(el)
  }, [list, pending, queued, id, sync, shown, loaded])
  // Pane resized, an image loaded, a tool run opened, the working line came: keep following the end if I was
  // there, else show or hide the button for the new height.
  useEffect(() => {
    const el = box.current
    const inner = el?.firstElementChild
    if (!el || !inner) return
    const ro = new ResizeObserver(() => {
      // A place to go back to waits for its row; the empty chat before the history is not the end.
      if (restore.current) return
      if (atBottom.current) el.scrollTop = el.scrollHeight
      // The chat shrank or the pane grew until the end is in view: following it again.
      else if (!sync(el)) atBottom.current = true
    })
    ro.observe(el)
    ro.observe(inner)
    return () => ro.disconnect()
  }, [sync])

  // A search hit in this session: scroll to it (once the transcript has it) and flash it.
  const [seek, setSeek] = useState(() => revealTarget())
  useEffect(() => onReveal(() => setSeek(revealTarget())), [])
  // A hidden tab keeps a hit for when it shows: its rows cannot be scrolled to while hidden.
  // Set while a hit is older than the rows mounted, so the next run, with the rows there, jumps to it at once.
  const far = useRef(false)
  // A layout effect: the rows mounted for a far hit would otherwise show the end for a frame, and the resize
  // observer above would take that as following the end again.
  useLayoutEffect(() => {
    if (!seek || seek.session !== id || !tabShown) return
    const el = box.current?.querySelector(`[data-row="${CSS.escape(seek.item)}"]`)
    if (!el) {
      // The hit is older than the rows mounted: mount down to it, then this runs again.
      const at = list.findIndex((r) => r.id === seek.item)
      if (at < 0 || at >= from) return
      // Not following the end any more, or the layout effect would let the older rows go again.
      atBottom.current = false
      far.current = true
      setShown(list.length - at + ROWS_AT_ONCE / 2)
      return
    }
    atBottom.current = false
    el.scrollIntoView({ block: 'center', behavior: far.current ? 'instant' : 'smooth' })
    far.current = false
    el.classList.remove('chat-flash')
    void (el as HTMLElement).offsetWidth
    el.classList.add('chat-flash')
    setSeek(null)
  }, [seek, id, list, from, tabShown])

  // The rows as elements, made again only when what they show changes: the pane around the chat re-renders
  // on every terminal draw and every key typed in the composer, and must not take hundreds of rows with it.
  // The brief's lead link is a new function each render; the rows read it through a ref.
  const leadRef = useRef(brief)
  leadRef.current = brief
  const leadName = brief?.lead ?? null
  // The notice's buttons, through a ref for the same reason; only whether there are any changes the rows.
  const blockRef = useRef(blockActions)
  blockRef.current = blockActions
  const canAct = !!blockActions
  const stableActions = useMemo<BlockActions>(
    () => ({ review: () => blockRef.current?.review() ?? Promise.resolve('busy' as const), carryOn: () => blockRef.current?.carryOn() }),
    []
  )
  // Only the newest notice, with no prompt of mine after it, gets the buttons.
  const actOn = useMemo(() => {
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i]
      if (r.k === 'blocks') return r.id
      if (r.k === 'user' || r.k === 'to-agent' || r.k === 'larp') return null
    }
    return null
  }, [list])
  const rows = useMemo(
    () =>
      list.slice(from).map((r, j) => {
        const i = from + j
        // Calls of the turn Claude is still in may be running; older ones without a result were cut off.
        const live = working && i > turnStart
        return r.k === 'user' && isHelperNote(r.text) ? (
          <div key={r.id} data-row={r.id} className="rounded-md">
            <HelperNote text={r.text} fresh={fresh(r.id)} />
          </div>
        ) : r.k === 'user' && agentSession && /^\[Request interrupted by user/.test(r.text) ? (
          // In an agent's own transcript this is where it was stopped, not something anyone typed.
          <div key={r.id} data-row={r.id} data-agent-stopped-here className="flex items-center gap-2 py-0.5 text-[11.5px] text-fg-3">
            <span className="h-px flex-1 bg-[var(--border)]" />
            Stopped here
            <span className="h-px flex-1 bg-[var(--border)]" />
          </div>
        ) : r.k === 'user' ? (
          <div key={r.id} data-row={r.id} className="rounded-md">
            {r.lead && (
              // A message the agent's lead passed on: say whose it is, as the session's chat says where it went.
              <div data-from-lead className="mt-5 mb-1 flex items-center justify-end gap-1 pr-1 text-[11px] text-fg-3">
                <CornerDownRight size={11} aria-hidden />
                From
                {leadRef.current?.onLead ? (
                  <button onClick={() => leadRef.current?.onLead?.()} className="max-w-[240px] truncate text-fg-2 underline-offset-2 hover:text-fg hover:underline">
                    {leadName}
                  </button>
                ) : (
                  <span className="max-w-[240px] truncate text-fg-2">{leadName ?? 'its lead'}</span>
                )}
              </div>
            )}
            {r.lead ? (
              <div className="[&>div]:!mt-0">
                <UserText text={r.text} images={r.images} all={images} fresh={fresh(r.id)} settle={settled.current.has(r.id)} />
              </div>
            ) : (
              <UserText text={r.text} images={r.images} all={images} fresh={fresh(r.id)} settle={settled.current.has(r.id)} />
            )}
          </div>
        ) : r.k === 'larp' ? (
          <div key={r.id} data-row={r.id}>
            <LarpNoteRow note={r.note} at={r.at} fresh={fresh(r.id)} />
          </div>
        ) : r.k === 'note' ? (
          <div key={r.id} data-zen-hide={/failed/i.test(r.text) ? undefined : ''} data-zen-meta className={['flex items-center gap-2 py-0.5 text-[11.5px] text-fg-3', fresh(r.id) ? 'chat-in' : ''].join(' ')}>
            <span className="h-px flex-1 bg-[var(--border)]" />
            {r.text}
            <span className="h-px flex-1 bg-[var(--border)]" />
          </div>
        ) : r.k === 'blocked' ? (
          <div key={r.id} data-row={r.id}>
            <BlockedCall c={r.call} fresh={fresh(r.id)} />
          </div>
        ) : r.k === 'blocks' ? (
          // A turn without its end in the transcript may still be under way: Claude can find another way.
          r.ended || !working ? (
            <div key={r.id} data-row={r.id}>
              <BlocksNotice calls={r.calls} actions={canAct && r.id === actOn && !working ? stableActions : null} fresh={fresh(r.id)} />
            </div>
          ) : null
        ) : r.k === 'turn' ? (
          r.id === folded ? null : <Turn key={r.id} ms={r.ms} at={r.at} fresh={fresh(r.id)} grow={grown.current.has(r.id) && fresh(r.id)} />
        ) : r.k === 'compact' ? (
          <div key={r.id} data-row={r.id}>
            <Compacted text={r.text} at={r.at} fresh={fresh(r.id)} />
          </div>
        ) : r.k === 'recap' ? (
          <div key={r.id} data-row={r.id} data-zen-hide>
            <Recap text={r.text} at={r.at} fresh={fresh(r.id)} />
          </div>
        ) : r.k === 'assistant' ? (
          <div
            key={r.id}
            data-row={r.id}
            className={['rounded-md', fresh(r.id) ? 'chat-reveal' : ''].join(' ')}
            // The transcript has whole messages only, so a new one is revealed top to bottom, faster when short.
            style={{ '--reveal-dur': `${Math.min(2.4, Math.max(0.5, r.text.length / 900))}s` } as React.CSSProperties}
          >
            <Text text={r.text} />
          </div>
        ) : r.k === 'plan' ? (
          <div key={r.id} className={fresh(r.id) ? 'chat-in' : ''}>
            <PlanCard tasks={r.tasks} />
          </div>
        ) : r.k === 'advisor' ? (
          <div key={r.id} data-zen-tools={nested || r.calls.at(-1)?.result?.ok === false ? undefined : ''} className={fresh(r.id) ? 'chat-in' : ''}>
            <AdvisorRow calls={r.calls} over={r.over} live={live} />
          </div>
        ) : r.k === 'ask' ? (
          <div key={r.id} className={fresh(r.id) ? 'chat-in' : ''}>
            <Call c={r.call} live={live} />
          </div>
        ) : r.k === 'review' ? (
          <div key={r.id} className={fresh(r.id) ? 'chat-in' : ''}>
            <ReviewShowCard session={id.split('/')[0]} call={r.call} fallback={<ToolRun calls={[r.call]} live={live} />} />
          </div>
        ) : r.k === 'panel' ? (
          <div key={r.id} className={fresh(r.id) ? 'chat-in' : ''}>
            <PanelCallCard session={id.split('/')[0]} call={r.call} fallback={<ToolRun calls={[r.call]} live={live} />} />
          </div>
        ) : r.k === 'helpers' ? (
          <div key={r.id} className={['grid items-start gap-2', fresh(r.id) ? 'chat-in' : '', r.calls.length > 1 ? '@[640px]/pane:grid-cols-2' : ''].join(' ')}>
            {r.calls.map((c) => (
              <HelperCallCard key={c.id} call={c} fallback={<ToolRun calls={[c]} live={live} />} />
            ))}
          </div>
        ) : r.k === 'agents' ? (
          <div key={r.id} className={['grid gap-2', r.calls.length > 1 ? '@[640px]/pane:grid-cols-2' : ''].join(' ')}>
            {r.calls.map((c) => {
              const info = agents.get(c.id)
              return (
                <AgentCard
                  key={c.id}
                  sid={agentSession ?? id.split('/')[0]}
                  call={c}
                  desc={str(c.args.description)}
                  type={str(c.args.subagent_type) || 'general-purpose'}
                  info={info}
                  nested={info ? descendants(children, info.agentId) : []}
                  live={live}
                  at={c.at}
                  fresh={fresh(r.id)}
                  background={background && !nested ? <RunInBackground key={c.id} session={background} tool={c.tool} at={c.at} /> : null}
                />
              )
            })}
          </div>
        ) : r.k === 'to-agent' ? (
          <div key={r.id} data-row={r.id} className="rounded-md">
            <ToAgent row={r} session={agentSession ?? id.split('/')[0]} known={findAgent(agents, r.agentId)} fresh={fresh(r.id)} />
          </div>
        ) : (
          // Zen hides a run of tool calls in the main chat unless one failed or it has images; an agent's own transcript
          // keeps them.
          <div key={r.id} data-zen-tools={nested ? undefined : ''} className={fresh(r.id) ? 'chat-in' : ''}>
            <ToolRun calls={r.calls} live={live} />
          </div>
        )
      }),
    // fresh() changes only with the session and its history loading, both in here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list, from, working, turnStart, folded, images, agents, children, id, background, nested, loaded, agentSession, leadName, canAct, actOn, stableActions]
  )

  return (
    <FileSession.Provider value={id.split('/')[0]}>
    <Hold.Provider value={hold}>
    <BgSession.Provider value={nested ? null : background}>
    <MessageActions box={box} rows={list} session={id.split('/')[0]} />
      <div
        className={nested ? 'relative' : 'relative h-full min-h-0'}
        onKeyDown={(e) => {
          if (e.key !== 'End' || e.shiftKey || e.altKey) return
          const t = e.target as HTMLElement
          if (t.isContentEditable || t.closest('input, textarea, select')) return
          // A subagent's chat inside a card handles its own End; the chat around it stays where it is.
          e.stopPropagation()
          e.preventDefault()
          jump()
        }}
      >
        <div
          ref={box}
          // Clicking into the chat focuses it, so End reaches the handler above.
          tabIndex={-1}
          onScroll={(e) => {
            // Scrolling up stops following the end and shows the button; scrolling back down does both the other way.
            const el = e.currentTarget
            atBottom.current = !sync(el)
            // Near the top: mount the next older rows. Scroll anchoring keeps the rows in view where they are.
            if (from > 0 && el.scrollTop < el.clientHeight) setShown((n) => Math.max(n, list.length - from + ROWS_AT_ONCE))
          }}
          className={['chat-scroll overflow-y-auto outline-none', nested ? 'max-h-[380px] px-3.5 pt-2.5 pb-5 text-[0.96em]' : 'h-full px-5 pt-3 pb-8'].join(' ')}
        >
          <div className="mx-auto max-w-[760px] space-y-3">
            {brief && <Brief text={brief.text} lead={brief.lead} onLead={brief.onLead} />}
            {list.length === 0 && !pending?.length && !queued?.length && !exit && (
              // Before the history is in, the line waits a moment: most chats have rows by then.
              <p className={['flex items-center justify-center gap-2 pt-6 text-[12px] text-fg-3', loaded || starting ? '' : 'sm-late'].join(' ')}>
                {starting && <MiniLoader size={12} color="var(--muted)" />}
                {starting ? `Starting ${AGENT_NAMES[agent]} …` : 'Nothing yet'}
              </p>
            )}
            {rows}
            {/* Wrapped like a row, so it sits where the transcript's row of it will. */}
            {pending?.map((p) => {
              const m = readAgentMessage(p.text)
              const stop = m ? null : readAgentStop(p.text)
              return m || stop ? (
                <div key={p.id} data-pending className="rounded-md opacity-70">
                  <ToAgent row={{ k: 'to-agent', id: p.id, agentId: m?.agentId ?? stop ?? '', description: m?.description ?? '', message: m?.message ?? '', stop: !m }} session={agentSession ?? id.split('/')[0]} known={false} fresh />
                </div>
              ) : (
                <div key={p.id} data-pending className="rounded-md">
                  <UserText text={p.text} images={p.images} all={p.images} fresh={false} settle={false} sending />
                </div>
              )
            })}
            {tail}
            {/* Claude has not seen these yet, so they come after its live turn, where Claude Code's terminal shows
                its queue too: under the spinner, above the input. */}
            {queued && queued.length > 0 && (
              <div data-queued className="space-y-1.5">
                {queued.map((q) => (
                  <div key={q.id} data-queued-item className="chat-in ml-auto w-fit max-w-[85%]">
                    <div className="rounded-2xl rounded-br-md border border-dashed border-line-strong bg-surface-2/40 px-3.5 py-2.5 text-[13px] whitespace-pre-wrap text-fg-3">
                      <PendingImages images={q.images} />
                      {q.text.replace(/^(\[Image #\d+\]\s*)+/, '') ? (
                        <QuotedText text={q.text.replace(/^(\[Image #\d+\]\s*)+/, '')} className="line-clamp-6" />
                      ) : (
                        !q.images.length && <span className="italic">Picture</span>
                      )}
                    </div>
                    <div className="mt-1 flex items-center justify-end gap-1 pr-1 text-[11px] text-fg-3">
                      <Clock size={11} aria-hidden />
                      Queued
                    </div>
                  </div>
                ))}
              </div>
            )}
            {exit && (
              <div className={endAtMount.current.exit ? undefined : 'chat-in'}>
                <ExitReport exit={exit} agent={agent} />
              </div>
            )}
            {endNote && (
              <div data-end-note className={['flex items-center gap-2 py-0.5 text-[11.5px] text-fg-3', endAtMount.current.note ? '' : 'chat-in'].join(' ')}>
                <span className="h-px flex-1 bg-[var(--border)]" />
                {endNote}
                <span className="h-px flex-1 bg-[var(--border)]" />
              </div>
            )}
          </div>
        </div>
        {/* Not working, the button hides its dots; a pattern that never comes to rest would keep every frame drawn. */}
        <JumpToEnd show={below} working={working} kind={working ? currentKind(items) : 'done'} onJump={jump} />
      </div>
    </BgSession.Provider>
    </Hold.Provider>
    </FileSession.Provider>
  )
}
