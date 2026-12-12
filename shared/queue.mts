// Messages sent while Claude works. Claude Code keeps them in a queue and logs each step of it in the transcript
// (`queue-operation` records): it hands them over at the next tool result (`remove`, then a `queued_command`), or
// makes the oldest the next turn's prompt once the turn ends or is stopped (`dequeue`, then a `user` record).
// Pure, so the record shapes can be tested without a renderer.
import type { TranscriptItem } from './protocol.ts'

export type Waiting = { id: string; at: string; text: string; images?: string[] }

/** Messages Claude Code puts in by itself (notifications, reminders, peers): not typed by me. */
const NOTICE = /^<(task-notification|scheduled-task|ci-monitor-event|system-reminder|cross-session-message|relay|project_claude_message|command-name|local-command|bash-)/
const INTERRUPT = /^\[Request interrupted by user/

const typed = (text: string): boolean => !!text.trim() && !NOTICE.test(text.trimStart())

/** The messages in Claude Code's queue right now, oldest first, as the transcript tells it. */
export function waiting(items: TranscriptItem[]): Waiting[] {
  let q: Waiting[] = []
  for (const [index, it] of items.entries()) {
    if (it.k === 'queue') {
      if (it.op === 'enqueue') q.push({ id: it.id, at: it.at, text: it.text ?? '', ...(it.images?.length ? { images: it.images } : {}) })
      else if (it.op === 'dequeue') q.shift()
      else if (it.op === 'popAll') q = []
      else {
        const i = it.text == null ? 0 : q.findIndex((x) => x.text === it.text)
        if (i >= 0) q.splice(i, 1)
      }
    } else if (it.k === 'user' && !it.queued && (typed(it.text) || it.images?.length) && !INTERRUPT.test(it.text)) {
      // A dequeued prompt leaves any later messages in the queue. An independent prompt starts a fresh queue.
      const previous = items[index - 1]
      if (previous?.k !== 'queue' || previous.op !== 'dequeue') q = []
    }
  }
  return q.filter((x) => typed(x.text) || x.images?.length)
}

/** How long a message can sit in the transcript's queue while the session is idle before it counts as stale. */
const STALE = 30_000

/**
 * The queue to show: while a turn runs (also held at a permission prompt), or briefly after (a stopped turn takes the
 * queue up as its next prompt).
 */
export function shownWaiting(items: TranscriptItem[], midTurn: boolean, now: number): Waiting[] {
  return waiting(items).filter((w) => midTurn || now - Date.parse(w.at) < STALE)
}

/** A message as it compares: without picture marks, pasted-text tags and spacing differences. */
const norm = (s: string): string =>
  s
    .replace(/\[Image #\d+\]/g, '')
    .replace(/<\/?pasted_content id="[^"]*">/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** A message the composer sent. `from`: how many transcript items there were when it went out. */
export type Sent = {
  id: string
  /** The text as it went to the terminal; `shown`, when the bubble says it shorter (ticket context). */
  text: string
  shown?: string
  images: string[]
  from: number
  /** Sent while Claude worked: it waits in the queue. */
  queued: boolean
  at: number
}

/**
 * Sent messages the transcript does not have yet. Each one is taken by the first later record of the same text: its
 * `enqueue`, or the prompt or handed-over message it became. A queued message whose text came out different (a
 * picture, a paste) is taken by the next `enqueue` after it, so it never shows twice; in a transcript without a
 * queue (agy), by the next prompt.
 */
export function unsent(sent: Sent[], items: TranscriptItem[]): Sent[] {
  const takers: { i: number; enqueue: boolean; text: string }[] = []
  items.forEach((it, i) => {
    if (it.k === 'queue' && it.op === 'enqueue' && typed(it.text ?? '')) takers.push({ i, enqueue: true, text: it.text ?? '' })
    else if (it.k === 'user' && !NOTICE.test(it.text.trimStart()) && !INTERRUPT.test(it.text)) takers.push({ i, enqueue: false, text: it.text })
  })
  const taken = new Set<number>()
  const left = new Set(sent)
  for (const s of sent) {
    const t = takers.find((t) => t.i >= s.from && !taken.has(t.i) && norm(t.text) === norm(s.text))
    if (t) {
      taken.add(t.i)
      left.delete(s)
    }
  }
  // agy logs no queue: there the prompt row it became takes it, also when several messages came out as one.
  const logsQueue = items.some((it) => it.k === 'queue')
  for (const s of sent) {
    if (!left.has(s) || !s.queued) continue
    if (!logsQueue && norm(s.text) && takers.some((t) => t.i >= s.from && norm(t.text).includes(norm(s.text)))) {
      left.delete(s)
      continue
    }
    const t = takers.find((t) => (t.enqueue || !logsQueue) && t.i >= s.from && !taken.has(t.i))
    if (t) {
      taken.add(t.i)
      left.delete(s)
    }
  }
  return sent.filter((s) => left.has(s))
}

/** A prompt sent while idle shows until the transcript has it, or this long. */
export const SENT_TIMEOUT = 20_000
/** A queued message the transcript never shows (agy logs no queue) goes once the session has been idle this long. */
export const QUEUED_IDLE_TIMEOUT = 15_000

/**
 * Whether a sent message should still show: `idleSince` is when the session's turn ended, null while one runs (a
 * turn held at a permission prompt runs too).
 */
export function sentAlive(s: Sent, now: number, idleSince: number | null): boolean {
  if (!s.queued) return now - s.at < SENT_TIMEOUT
  return idleSince == null || now - Math.max(idleSince, s.at) < QUEUED_IDLE_TIMEOUT
}
