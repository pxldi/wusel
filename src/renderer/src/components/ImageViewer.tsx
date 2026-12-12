import { ChevronLeft, ChevronRight, Copy, Download, Maximize, Minus, Plus, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { imageSize, rememberSize } from '@/lib/imagesize.mts'
import { fitScale, pinch, stepScale, toggleScale, zoomAround, type Pan } from './zoom.mts'

/**
 * A picture for the viewer. A plain string is a src the renderer can load. A ticket picture brings a small
 * `src` to show at once and `load` for the full size, which goes through the tracker's auth.
 */
export interface ViewerImage {
  src?: string | null
  load?: () => Promise<string | null>
  name?: string
  /** Shown next to the name ("14 KB"). */
  detail?: string
  /** The full picture's size, when known before it loads (the preview is shown at it). */
  width?: number | null
  height?: number | null
}
type Item = string | ViewerImage
const item = (i: Item): ViewerImage => (typeof i === 'string' ? { src: i } : i)

// One viewer for the whole app: any thumbnail opens it with its siblings, so arrows page through them.
let current: { images: Item[]; index: number } | null = null
const subs = new Set<() => void>()
const set = (v: typeof current): void => {
  current = v
  for (const s of subs) s()
}

export function openImage(images: Item[], index: number): void {
  if (images.length) set({ images, index: Math.min(Math.max(0, index), images.length - 1) })
}

/** A thumbnail that opens the viewer. */
export function Thumb({ src, all, className, maxH = 224, alt = '' }: { src: string; all: string[]; className?: string; maxH?: number; alt?: string }) {
  // Its place is kept before it loads when its size is known (lib/imagesize); otherwise it fades in once loaded.
  const size = imageSize(src)
  const [loaded, setLoaded] = useState(!!size)
  const box: React.CSSProperties | undefined = size
    ? { width: Math.min(size.w, (maxH * size.w) / size.h), aspectRatio: `${size.w} / ${size.h}`, height: 'auto' }
    : undefined
  return (
    <button
      onClick={() => openImage(all, Math.max(0, all.indexOf(src)))}
      className={[
        'group/thumb relative block overflow-hidden rounded-lg border border-line bg-surface-2 transition-colors hover:border-line-strong',
        className ?? ''
      ].join(' ')}
    >
      <img
        src={src}
        alt={alt}
        draggable={false}
        style={{ ...box, maxHeight: maxH }}
        onLoad={(e) => {
          rememberSize(src, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)
          if (!loaded) setLoaded(true)
        }}
        className={['block max-w-full object-contain', size ? '' : loaded ? 'sm-loaded' : 'sm-loading'].join(' ')}
      />
      <span className="absolute right-1.5 bottom-1.5 grid size-6 place-items-center rounded-md bg-black/55 text-white opacity-0 transition-opacity group-hover/thumb:opacity-100">
        <Maximize size={12} />
      </span>
    </button>
  )
}

const FIT: Pan = { scale: 0, x: 0, y: 0 }
type Point = { x: number; y: number }

export function ImageViewer() {
  const v = useSyncExternalStore(
    useCallback((cb: () => void) => {
      subs.add(cb)
      return () => subs.delete(cb)
    }, []),
    () => current
  )
  const it = v ? item(v.images[v.index]) : null
  // Full-size pictures loaded so far, by item; null when loading failed.
  const [full, setFull] = useState<Map<ViewerImage | string, string | null>>(new Map())
  const key = v ? v.images[v.index] : null
  const loaded = key != null ? full.get(key) : undefined
  const src = loaded ?? it?.src ?? null
  const failed = loaded === null && !it?.src
  const loading = !!it?.load && loaded === undefined

  // scale 0 = fit to the window; otherwise a real zoom factor with a pan offset.
  const [view, setView] = useState<Pan>(FIT)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const stage = useRef<HTMLDivElement>(null)
  const pic = useRef<HTMLImageElement>(null)
  /** Whether a screen point is on the picture; pointer capture sends every event to the stage, so targets don't tell. */
  const onPicture = (cx: number, cy: number): boolean => {
    const r = pic.current?.getBoundingClientRect()
    return !!r && cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom
  }
  const drag = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null)
  const touches = useRef(new Map<number, Point>())
  const pinchStart = useRef<{ view: Pan; a: Point; b: Point } | null>(null)

  useEffect(() => {
    if (!v) setFull(new Map())
  }, [v])

  // Load the full size of this picture and its neighbours.
  useEffect(() => {
    if (!v) return
    let alive = true
    for (const d of [0, 1, -1]) {
      const k = v.images[(v.index + d + v.images.length) % v.images.length]
      const i = item(k)
      if (!i.load || full.has(k)) continue
      i.load().then(
        (s) => alive && setFull((m) => new Map(m).set(k, s)),
        () => alive && setFull((m) => new Map(m).set(k, null))
      )
    }
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v])

  useEffect(() => {
    setView(FIT)
    setNatural(it?.width && it.height ? { w: it.width, h: it.height } : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  useEffect(() => {
    const el = stage.current
    if (!el) return
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [v != null])

  const fit = natural && box.w ? fitScale(natural, box) : 1
  const scale = view.scale || fit
  const pan: Pan = { scale, x: view.x, y: view.y }

  /** A screen point as an offset from the middle of the stage. */
  const rel = (cx?: number, cy?: number): Point => {
    const r = stage.current?.getBoundingClientRect()
    if (!r || cx == null || cy == null) return { x: 0, y: 0 }
    return { x: cx - (r.left + r.width / 2), y: cy - (r.top + r.height / 2) }
  }
  const zoomTo = (next: number, cx?: number, cy?: number): void => setView(zoomAround(pan, next, rel(cx, cy)))
  const reset = (): void => setView(FIT)

  const step = (d: number): void => {
    if (!v || v.images.length < 2) return
    set({ ...v, index: (v.index + d + v.images.length) % v.images.length })
  }
  const close = (): void => set(null)

  useEffect(() => {
    if (!v) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      // No plain key reaches the app under the viewer: the board moves the open ticket on 1–9.
      e.stopImmediatePropagation()
      if (e.key === 'Escape') close()
      else if (e.key === 'ArrowRight') step(1)
      else if (e.key === 'ArrowLeft') step(-1)
      else if (e.key === '+' || e.key === '=') zoomTo(stepScale(scale, 1))
      else if (e.key === '-') zoomTo(stepScale(scale, -1))
      else if (e.key === '0') reset()
      else if (e.key === '1') setView({ scale: 1, x: 0, y: 0 })
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  // React's onWheel is passive, so the page would zoom too on a pinch; a native listener can prevent that.
  const wheel = useRef<(e: WheelEvent) => void>(() => {})
  wheel.current = (e) => {
    e.preventDefault()
    // A trackpad pinch arrives as a wheel event with ctrlKey and small deltas.
    const k = e.ctrlKey ? 0.01 : 0.0015
    zoomTo(scale * Math.exp(-e.deltaY * k), e.clientX, e.clientY)
  }
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const on = (e: WheelEvent): void => wheel.current(e)
    el.addEventListener('wheel', on, { passive: false })
    return () => el.removeEventListener('wheel', on)
  }, [v != null])

  const save = async (): Promise<void> => {
    if (!src) return
    const ext = src.match(/^data:image\/(\w+)/)?.[1] ?? src.match(/\.(\w+)$/)?.[1] ?? 'png'
    const a = document.createElement('a')
    a.href = src
    a.download = it?.name || `image-${Date.now()}.${ext}`
    a.click()
  }

  const onPointerDown = (e: React.PointerEvent): void => {
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    e.currentTarget.setPointerCapture(e.pointerId)
    if (touches.current.size === 2) {
      const [a, b] = [...touches.current.values()]
      pinchStart.current = { view: pan, a: rel(a.x, a.y), b: rel(b.x, b.y) }
      drag.current = null
    } else if (touches.current.size === 1) {
      drag.current = { x: e.clientX, y: e.clientY, ox: view.x, oy: view.y, moved: false }
    }
  }
  const onPointerMove = (e: React.PointerEvent): void => {
    if (!touches.current.has(e.pointerId)) return
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const p = pinchStart.current
    if (p && touches.current.size === 2) {
      const [a, b] = [...touches.current.values()]
      setView(pinch(p.view, { a: p.a, b: p.b }, { a: rel(a.x, a.y), b: rel(b.x, b.y) }))
      return
    }
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true
    if (d.moved) setView({ scale, x: d.ox + dx, y: d.oy + dy })
  }
  const onPointerUp = (e: React.PointerEvent): void => {
    touches.current.delete(e.pointerId)
    if (touches.current.size < 2) pinchStart.current = null
    const d = drag.current
    drag.current = null
    // A click on the backdrop closes; the picture itself only reacts to a double-click.
    if (d && !d.moved && touches.current.size === 0 && !onPicture(e.clientX, e.clientY)) close()
  }

  const name = it?.name
  return (
    <AnimatePresence>
      {v && it && (
        <motion.div
          role="dialog"
          aria-label={name ? `Image ${name}` : 'Image'}
          className="fixed inset-0 z-[80] flex flex-col bg-[rgba(8,8,10,0.92)] text-white select-none"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          transition={{ duration: 0.16 }}
        >
          <div className="flex h-11 shrink-0 items-center gap-1 px-3 text-[12px] text-white/70">
            {name && <span className="mr-2 max-w-[30ch] truncate font-medium text-white/90">{name}</span>}
            {v.images.length > 1 && (
              <span className="mr-2 tabular-nums">
                {v.index + 1} / {v.images.length}
              </span>
            )}
            {natural && (
              <span className="mr-2 tabular-nums text-white/45">
                {natural.w} × {natural.h}
              </span>
            )}
            {it.detail && <span className="tabular-nums text-white/45">{it.detail}</span>}
            {loading && <span className="ml-2 text-white/45">Loading full size…</span>}
            <span className="ml-auto" />
            <Btn label="Zoom out (−)" onClick={() => zoomTo(stepScale(scale, -1))}>
              <Minus size={14} />
            </Btn>
            <span className="w-12 text-center tabular-nums" aria-live="polite">
              {Math.round(scale * 100)}%
            </span>
            <Btn label="Zoom in (+)" onClick={() => zoomTo(stepScale(scale, 1))}>
              <Plus size={14} />
            </Btn>
            <Btn label="Fit to window (0)" onClick={reset}>
              Fit
            </Btn>
            <Btn label="Actual size (1)" onClick={() => setView({ scale: 1, x: 0, y: 0 })}>
              1:1
            </Btn>
            <span className="mx-1 h-4 w-px bg-white/15" />
            <Btn label="Copy image" onClick={() => src && void window.larp.copyImage(src)}>
              <Copy size={14} />
            </Btn>
            <Btn label="Save" onClick={() => void save()}>
              <Download size={14} />
            </Btn>
            <Btn label="Close (Esc)" onClick={close}>
              <X size={16} />
            </Btn>
          </div>
          <div
            ref={stage}
            className="relative min-h-0 flex-1 touch-none overflow-hidden"
            style={{ cursor: drag.current?.moved ? 'grabbing' : 'grab' }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={(e) => {
              if (!onPicture(e.clientX, e.clientY)) return
              const next = toggleScale(scale, fit)
              if (next === fit) reset()
              else zoomTo(next, e.clientX, e.clientY)
            }}
          >
            {src && (
              <img
                ref={pic}
                key={String(v.index)}
                src={src}
                alt={name ?? ''}
                draggable={false}
                onLoad={(e) => {
                  // A preview has the full picture's size from the tracker; only the full picture sets it otherwise.
                  if (!it.width || !it.height || loaded)
                    setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                }}
                className="absolute top-1/2 left-1/2 max-w-none"
                style={{
                  width: natural ? natural.w * scale : undefined,
                  height: natural ? natural.h * scale : undefined,
                  transform: `translate(calc(-50% + ${view.x}px), calc(-50% + ${view.y}px))`,
                  // Above 100 % the pixels are the point (pixel art); smoothing would blur them.
                  imageRendering: scale > 1 ? 'pixelated' : 'auto',
                  opacity: natural ? 1 : 0
                }}
              />
            )}
            {failed && (
              <div className="pointer-events-none absolute inset-0 grid place-items-center text-[13px] text-white/60">
                This picture could not be loaded.
              </div>
            )}
            {v.images.length > 1 && (
              <>
                <Side onClick={() => step(-1)} left>
                  <ChevronLeft size={20} />
                </Side>
                <Side onClick={() => step(1)}>
                  <ChevronRight size={20} />
                </Side>
              </>
            )}
          </div>
          {v.images.length > 1 && (
            <div className="flex h-16 shrink-0 items-center justify-center gap-1.5 overflow-x-auto px-4">
              {v.images.map((im, i) => {
                const s = item(im).src ?? full.get(im) ?? null
                return (
                  <button
                    key={i}
                    aria-label={item(im).name}
                    onClick={() => set({ ...v, index: i })}
                    className={[
                      'h-11 min-w-11 shrink-0 overflow-hidden rounded-md border bg-white/5 transition-opacity',
                      i === v.index ? 'border-white/80 opacity-100' : 'border-white/15 opacity-50 hover:opacity-80'
                    ].join(' ')}
                  >
                    {s && <img src={s} alt="" className="h-full w-auto [image-rendering:pixelated]" draggable={false} />}
                  </button>
                )
              })}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function Btn({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
      <button
        aria-label={label}
        onClick={onClick}
        className="grid h-7 min-w-7 place-items-center rounded-md px-1.5 text-[12px] text-white/75 transition-colors hover:bg-white/10 hover:text-white"
      >
        {children}
      </button>
  )
}

function Side({ onClick, left, children }: { onClick: () => void; left?: boolean; children: React.ReactNode }) {
  return (
    <button
      aria-label={left ? 'Previous image' : 'Next image'}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={onClick}
      className={[
        'absolute top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-white/8 text-white/80 transition-colors hover:bg-white/15 hover:text-white',
        left ? 'left-4' : 'right-4'
      ].join(' ')}
    >
      {children}
    </button>
  )
}
