// Quotes picked from a chat wait as chips in that session's composer until the next message goes out.
// They are kept in localStorage like the composer's draft, so they survive a tab switch and a reload.
import { useCallback, useSyncExternalStore } from 'react'

export interface Quote {
  id: string
  text: string
  /** Sent as it is, not as a blockquote: a review message from the Changes tab. */
  raw?: boolean
  /** What its chip says instead of the text's first line. */
  label?: string
  codexChild?: { id: string; turnId: string }
}

const NONE: Quote[] = []
const storeKey = (session: string): string => `larp.quotes.${session}`
const cache = new Map<string, Quote[]>()
const subs = new Map<string, Set<() => void>>()
const added = new Map<string, Set<() => void>>()

function load(session: string): Quote[] {
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey(session)) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((q): q is Quote => typeof q?.id === 'string' && typeof q?.text === 'string') : NONE
  } catch {
    return NONE
  }
}

export function quotesOf(session: string): Quote[] {
  let list = cache.get(session)
  if (!list) cache.set(session, (list = load(session)))
  return list
}

function put(session: string, list: Quote[]): void {
  cache.set(session, list)
  try {
    if (list.length) localStorage.setItem(storeKey(session), JSON.stringify(list))
    else localStorage.removeItem(storeKey(session))
  } catch {
    /* storage off: the quotes last until a reload */
  }
  for (const f of subs.get(session) ?? []) f()
}

const listeners = (m: Map<string, Set<() => void>>, session: string, f: () => void): (() => void) => {
  if (!m.has(session)) m.set(session, new Set())
  m.get(session)!.add(f)
  return () => m.get(session)?.delete(f)
}

export function addQuote(session: string, text: string, opts: Pick<Quote, 'raw' | 'label' | 'codexChild'> & { replace?: (q: Quote) => boolean } = {}): void {
  const t = text.trim()
  if (!t) return
  // `replace`: a newer review message takes the place of the one still waiting for the same review.
  const list = opts.replace ? quotesOf(session).filter((q) => !opts.replace!(q)) : quotesOf(session)
  if (!list.some((q) => q.text === t)) {
    const { replace: _replace, ...fields } = opts
    put(session, [...list, { id: crypto.randomUUID(), text: t, ...fields }])
  }
  else if (list !== quotesOf(session)) put(session, list)
  // Focus goes to the composer even for a quote that is there already.
  for (const f of added.get(session) ?? []) f()
}

export function removeQuote(session: string, id: string): void {
  put(
    session,
    quotesOf(session).filter((q) => q.id !== id)
  )
}

export function clearQuotes(session: string): void {
  if (quotesOf(session).length) put(session, [])
}

/** Called after a quote was added to this session (the composer takes focus). */
export function onQuoteAdded(session: string, f: () => void): () => void {
  return listeners(added, session, f)
}

export function useQuotes(session: string): Quote[] {
  const subscribe = useCallback((f: () => void) => listeners(subs, session, f), [session])
  return useSyncExternalStore(subscribe, () => quotesOf(session))
}
