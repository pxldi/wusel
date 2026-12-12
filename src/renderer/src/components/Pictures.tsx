// Pictures attached to a message in the composer, an empty pane or the New Session dialog.
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { useCallback, useRef, useState } from 'react'
import type { Session } from '../../../../shared/protocol'
import { isReady, pasteTooSoon } from '@/lib/firstprompt.mts'
import { submit } from '@/lib/terms'
import { Thumb } from './ImageViewer'
import { Reveal } from './Reveal'

export const IMG = /\.(png|jpe?g|gif|webp|bmp|avif)$/i
export const fileUrl = (p: string): string => `adfile://${encodeURI(p)}`

/** The files of a paste that are pictures or files on disk; an empty list leaves the paste to the text field. */
export const pastedFiles = (e: React.ClipboardEvent): File[] =>
  [...e.clipboardData.files].filter((f) => f.type.startsWith('image/') || window.larp.pathFor(f))

/**
 * Pictures waiting to go out with a message, as file paths. `add` saves pasted image data to a file first and
 * returns the paths of other (non-picture) files, which the caller types into its text.
 */
export function usePictureFiles() {
  const [files, setFiles] = useState<string[]>([])
  const add = useCallback(async (list: File[]): Promise<string[]> => {
    const paths: string[] = []
    const plain: string[] = []
    for (const f of list) {
      const path = window.larp.pathFor(f)
      if (path && IMG.test(path)) paths.push(path)
      else if (path) plain.push(path)
      else if (f.type.startsWith('image/')) paths.push(await window.larp.saveImage(new Uint8Array(await f.arrayBuffer()), f.type))
    }
    if (paths.length) setFiles((x) => [...x, ...paths.filter((p) => !x.includes(p))])
    return plain
  }, [])
  const remove = useCallback((p: string) => setFiles((x) => x.filter((y) => y !== p)), [])
  const clear = useCallback(() => setFiles([]), [])
  return { files, add, remove, clear }
}

/**
 * Guards a text field against the middle click that made it appear: on Linux a tab closed with the middle
 * button leaves the pointer over the new field, and X11 pastes the primary selection into it.
 */
export function useEarlyPasteGuard(): (e: React.ClipboardEvent) => boolean {
  const mounted = useRef(performance.now())
  return useCallback((e: React.ClipboardEvent) => {
    if (!pasteTooSoon(mounted.current, performance.now())) return false
    e.preventDefault()
    return true
  }, [])
}

/** The pictures as small thumbnails, each with a remove button. */
export function PictureStrip({ files, onRemove, className }: { files: string[]; onRemove: (p: string) => void; className?: string }) {
  return (
    <Reveal show={files.length > 0} clip="moving">
    <div className={['flex flex-wrap gap-1.5', className ?? ''].join(' ')}>
      {files.map((p) => (
        <div key={p} className="sm-swap group/att relative">
          <Thumb src={fileUrl(p)} all={files.map(fileUrl)} maxH={64} />
          <button
            aria-label="Remove image"
            onClick={() => onRemove(p)}
            className="absolute -top-1.5 -right-1.5 grid size-4 place-items-center rounded-full border border-line-strong bg-surface text-fg-3 opacity-0 transition-opacity group-focus-within/att:opacity-100 group-hover/att:opacity-100 hover:text-fg"
          >
            <X size={9} />
          </button>
        </div>
      ))}
    </div>
    </Reveal>
  )
}

/**
 * Send the first message with pictures. Terminal sessions wait for the CLI to draw its input.
 */
export function sendWhenReady(s: Session, text: string, images: string[], timeoutMs = 20_000): Promise<void> {
  if (s.agent === 'codex') return window.larp.say(s.id, text, images).catch((error: Error) => {
    toast.error('Could not send the Codex message', { description: error.message })
  })
  return new Promise((resolve) => {
    let done = false
    const go = (): void => {
      if (done) return
      done = true
      off()
      clearTimeout(timer)
      // A moment for the input box to take focus after the first frame.
      setTimeout(() => void submit(s.id, text, images).then(resolve), 400)
    }
    const off = window.larp.onSession((x) => x.id === s.id && isReady(x) && go())
    const timer = setTimeout(go, timeoutMs)
    if (isReady(s)) go()
  })
}
