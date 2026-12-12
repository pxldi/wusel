// Text selection in the chat: a right-click menu on messages (copy, quote), a Quote pill over a selection
// inside one message, the quote chips in the composer, and quote blocks in my sent messages.
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from '@/components/ui/context-menu'
import { Hint } from '@/components/ui/tooltip'
import { addQuote, removeQuote, type Quote } from '@/lib/quotes'
import { Copy, FileCode, FolderOpen, MessageSquareCode, Reply, TextQuote, X } from 'lucide-react'
import { micromark } from 'micromark'
import { gfm, gfmHtml } from 'micromark-extension-gfm'
import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import type { Row } from '../../../../shared/chat.mts'
import { isHelperNote } from '../../../../shared/subsessions.mts'
import { quoteLine, splitQuotes } from '../../../../shared/quotes.mts'

type Message = Extract<Row, { k: 'user' | 'assistant' }>

const IMAGE_MARKS = /^(\[Image #\d+\]\s*)+/

/** An answer's Markdown as the plain text it reads as. */
function markdownToPlain(md: string): string {
  const doc = new DOMParser().parseFromString(micromark(md, { extensions: [gfm()], htmlExtensions: [gfmHtml()] }), 'text/html')
  doc.querySelectorAll('ol').forEach((ol) => ol.querySelectorAll(':scope > li').forEach((li, i) => li.prepend(`${i + 1}. `)))
  doc.querySelectorAll('ul > li').forEach((li) => li.prepend('- '))
  doc.querySelectorAll('td, th').forEach((c) => c.append('\t'))
  doc.querySelectorAll('li, tr, br').forEach((el) => el.append('\n'))
  doc.querySelectorAll('p, h1, h2, h3, h4, h5, h6, pre, blockquote, ul, ol, table, hr').forEach((el) => el.append('\n\n'))
  return (doc.body.textContent ?? '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** My prompt as it reads in the chat: the quotes without their `>`, then the text. */
function userPlain(text: string): string {
  return splitQuotes(text.replace(IMAGE_MARKS, ''))
    .map((p) => p.text)
    .join('\n\n')
}

const plainOf = (m: Message): string => (m.k === 'user' ? userPlain(m.text) : markdownToPlain(m.text))
const markdownOf = (m: Message): string => (m.k === 'user' ? m.text.replace(IMAGE_MARKS, '') : m.text)

/** The chat row a node is in. */
function rowEl(n: Node | null): HTMLElement | null {
  const el = n && (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement)
  return (el?.closest('[data-row]') as HTMLElement | null) ?? null
}

/**
 * The right-click menu and the Quote pill for one chat view. `box` is its scroll box; rows of a nested chat
 * (a subagent's, inside a card) belong to that chat's own view. Quotes go to `session`'s composer.
 */
export function MessageActions({ box, rows, session }: { box: React.RefObject<HTMLDivElement | null>; rows: Row[]; session: string }) {
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  /** The message a row element shows, if it is one of mine or one of Claude's answers. */
  const messageAt = (el: HTMLElement | null): Message | null => {
    if (!el || el.closest('.chat-scroll') !== box.current) return null
    const r = rowsRef.current.find((x) => x.id === el.dataset.row)
    return r && (r.k === 'assistant' || (r.k === 'user' && !isHelperNote(r.text))) ? r : null
  }

  // ---- Right-click menu ----
  const trigger = useRef<HTMLSpanElement>(null)
  const [menu, setMenu] = useState<{ m: Message; sel: string; file: string | null } | null>(null)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const onMenu = (e: MouseEvent): void => {
      if (e.defaultPrevented) return
      const row = rowEl(e.target as Node)
      const m = messageAt(row)
      if (!m || !row) return
      e.preventDefault()
      const s = window.getSelection()
      const sel = s && !s.isCollapsed && s.rangeCount && s.getRangeAt(0).intersectsNode(row) ? s.toString().trim() : ''
      const file = (e.target as Element | null)?.closest?.<HTMLElement>('[data-chat-file]')?.dataset.chatFile ?? null
      setMenu({ m, sel, file })
      // The menu opens where the click was: Radix reads the point from the event on its trigger.
      trigger.current?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }))
    }
    el.addEventListener('contextmenu', onMenu)
    return () => el.removeEventListener('contextmenu', onMenu)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box])

  const quote = (text: string): void => {
    window.getSelection()?.removeAllRanges()
    addQuote(session, text)
  }

  // ---- Quote pill over a selection in one message ----
  const [pill, setPill] = useState<{ text: string; x: number; y: number; below: boolean } | null>(null)
  const pillEl = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let down = false
    // Escape, or a click that leaves the selection as it was (on a part of the window that cannot be
    // selected), hides the pill until the selection changes.
    type Mark = [Node | null, number, Node | null, number]
    const mark = (s: Selection | null): Mark | null => (s && !s.isCollapsed ? [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset] : null)
    const same = (a: Mark | null, b: Mark | null): boolean => !!a && !!b && a.every((v, i) => v === b[i])
    let dismissed: Mark | null = null
    let held: Mark | null = null
    const place = (): void => {
      const s = window.getSelection()
      if (!s || s.isCollapsed || !s.rangeCount) return setPill(null)
      const text = s.toString().trim()
      const row = rowEl(s.anchorNode)
      if (!text || !row || row !== rowEl(s.focusNode) || !messageAt(row)) return setPill(null)
      if (same(dismissed, mark(s))) return setPill(null)
      dismissed = null
      const r = s.getRangeAt(0).getBoundingClientRect()
      const view = box.current!.getBoundingClientRect()
      // Scrolled out of the chat's view: gone until it is back.
      if (r.bottom < view.top || r.top > view.bottom) return setPill(null)
      const below = r.top - 44 < view.top
      setPill({ text, x: Math.min(Math.max(r.left + r.width / 2, view.left + 40), view.right - 40), y: below ? r.bottom + 8 : r.top - 8, below })
    }
    const inPill = (e: Event): boolean => !!pillEl.current?.contains(e.target as Node)
    const onDown = (e: PointerEvent): void => {
      if (inPill(e)) return
      down = true
      held = mark(window.getSelection())
      setPill(null)
    }
    const onUp = (e: PointerEvent): void => {
      if (!down || inPill(e)) return
      down = false
      setTimeout(() => {
        const now = mark(window.getSelection())
        if (same(held, now)) dismissed = now
        place()
      }, 0)
    }
    const onChange = (): void => {
      if (!down) place()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      const s = window.getSelection()
      if (!s || s.isCollapsed || !messageAt(rowEl(s.anchorNode))) return
      dismissed = mark(s)
      setPill(null)
    }
    const onScroll = (): void => {
      if (!down) place()
    }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('pointerup', onUp, true)
    document.addEventListener('selectionchange', onChange)
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('pointerup', onUp, true)
      document.removeEventListener('selectionchange', onChange)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box])

  return (
    <>
      <ContextMenu modal={false} onOpenChange={(open) => !open && setMenu(null)}>
        <ContextMenuTrigger asChild>
          <span ref={trigger} aria-hidden className="hidden" />
        </ContextMenuTrigger>
        {menu && (
          <ContextMenuContent className="w-56" onCloseAutoFocus={(e) => e.preventDefault()}>
            {menu.file && (
              <>
                <ContextMenuItem onSelect={() => void window.files.reveal(session, menu.file!).catch((e: Error) => {
                  toast.error('Could not show the file', { description: e.message })
                })}>
                  <FolderOpen /> Show in file manager
                </ContextMenuItem>
                <ContextMenuSeparator />
              </>
            )}
            {menu.sel && (
              <>
                <ContextMenuItem onSelect={() => window.larp.copy(menu.sel)}>
                  <Copy /> Copy
                  <ContextMenuShortcut>Ctrl+C</ContextMenuShortcut>
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => quote(menu.sel)}>
                  <Reply /> Quote
                </ContextMenuItem>
                <ContextMenuSeparator />
              </>
            )}
            <ContextMenuItem onSelect={() => window.larp.copy(plainOf(menu.m))}>
              <TextQuote /> Copy message
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => window.larp.copy(markdownOf(menu.m))}>
              <FileCode /> Copy message as Markdown
            </ContextMenuItem>
          </ContextMenuContent>
        )}
      </ContextMenu>
      {/* The open menu has its own Quote. */}
      {createPortal(
        <AnimatePresence>
          {pill && !menu && (
          <motion.div
            key="pill"
            ref={pillEl}
            data-quote-pill
            onMouseDown={(e) => e.preventDefault()}
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.1 } }}
            transition={{ duration: 0.14, ease: [0.2, 0, 0, 1] }}
            className="ad-pop fixed z-50 flex p-[3px] select-none"
            style={{ left: pill.x, top: pill.y, translate: pill.below ? '-50% 0' : '-50% -100%', transformOrigin: pill.below ? '50% 0' : '50% 100%' }}
          >
              <button
                onClick={() => {
                  quote(pill.text)
                  setPill(null)
                }}
                className="flex h-7 items-center gap-1.5 rounded-[9px] px-2.5 text-[12.5px] font-medium text-fg transition-colors hover:bg-surface-2"
              >
                <Reply size={13} className="text-fg-3" /> Quote
              </button>
          </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </>
  )
}

/** A quote block in a sent message: muted, with a line on its left. */
function QuoteBlock({ text }: { text: string }) {
  return <div className="border-l-2 border-line-strong pl-2.5 whitespace-pre-wrap text-fg-3">{text}</div>
}

/** My prompt's text with its blockquotes drawn as quote blocks instead of `>` lines. */
export function QuotedText({ text, className }: { text: string; className?: string }) {
  const parts = splitQuotes(text)
  if (!parts.some((p) => p.quote)) return <div className={['whitespace-pre-wrap', className ?? ''].join(' ')}>{text}</div>
  return (
    <div className={['space-y-1.5', className ?? ''].join(' ')}>
      {parts.map((p, i) => (p.quote ? <QuoteBlock key={i} text={p.text} /> : <div key={i} className="whitespace-pre-wrap">{p.text}</div>))}
    </div>
  )
}

/** The quotes waiting in a composer, one chip each. */
export function QuoteChips({ session, quotes }: { session: string; quotes: Quote[] }) {
  return (
    <>
      {quotes.map((q) => (
        <span key={q.id} data-quote-chip={q.raw ? 'raw' : ''} className="sm-swap flex h-7 max-w-[360px] min-w-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-2 text-[12px]">
          {q.raw ? <MessageSquareCode size={12} className="shrink-0 text-brand" /> : <Reply size={12} className="shrink-0 text-fg-3" />}
          {/* A review's message is not on the chip, only its label; a plain quote shows whole when the chip cuts it. */}
          <Hint label={q.text.length > 400 ? `${q.text.slice(0, 400)} …` : q.text} cut={!q.raw} className={q.raw ? 'line-clamp-[14] max-w-[460px] font-mono text-[11px] whitespace-pre-wrap' : 'line-clamp-6'}>
            <span className={['min-w-0 truncate', q.raw ? 'font-medium text-fg' : 'text-fg-2'].join(' ')}>{q.label ?? quoteLine(q.text)}</span>
          </Hint>
          <button
            aria-label="Remove quote"
            onClick={() => removeQuote(session, q.id)}
            className="grid size-4 shrink-0 place-items-center rounded text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <X size={10} />
          </button>
        </span>
      ))}
    </>
  )
}
