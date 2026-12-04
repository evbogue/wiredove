import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious } from '@/components/ui/carousel'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { resolveImageSource, safeLinkURL, slideshowCaption } from '../../legacy-wiredove/client/ui/image-source.js'
import { imageRequestRetryVisible, imageRequestStatusText } from '../../legacy-wiredove/client/ui/image-gallery.js'

// Leave room for the title, caption, original links, and navigation on short screens.
const stageHeight = 'h-[clamp(5rem,calc(100dvh-16rem),min(58dvh,36rem))]'

function SlidePhoto({ item, resolveImage, mediaOptions }) {
  const [src, setSrc] = useState(null)
  const [ready, setReady] = useState(false)
  const [status, setStatus] = useState('Loading image…')
  const [canRetry, setCanRetry] = useState(false)
  const [attempt, setAttempt] = useState({ count: 0, retry: false })

  function loadAgain(retry) {
    setSrc(null)
    setReady(false)
    setStatus('Loading image…')
    setCanRetry(false)
    setAttempt(current => ({ count: current.count + 1, retry }))
  }

  useEffect(() => {
    const controller = new AbortController()
    let unsubscribe
    const { signal } = controller
    async function load() {
      const url = await resolveImageSource(item, resolveImage, signal, attempt.retry, mediaOptions).catch(() => null)
      if (signal.aborted) return
      if (url) { setSrc(url); return }
      setStatus('Image hasn’t arrived')
      setCanRetry(true)
      unsubscribe = resolveImage?.subscribe?.(item.src, ({ state }) => {
        if (signal.aborted) return
        if (state === 'received') {
          loadAgain(false)
          return
        }
        setStatus(imageRequestStatusText(state))
        setCanRetry(imageRequestRetryVisible(state))
      })
    }
    void load()
    return () => { controller.abort(); unsubscribe?.() }
  }, [item, resolveImage, mediaOptions, attempt])

  const caption = slideshowCaption(item)
  const originalLink = safeLinkURL(item.link)
  // src is often a multi-megabyte data: URL; opening that top-level crashes
  // Firefox on Android. Hand the browser a blob: URL for the same bytes.
  async function openOriginal(event) {
    if (!src?.startsWith('data:')) return
    event.preventDefault()
    const tab = window.open('', '_blank')
    try {
      const blob = await (await fetch(src)).blob()
      const url = URL.createObjectURL(blob)
      if (tab) tab.location = url
      else window.open(url, '_blank', 'noopener')
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch { tab?.close() }
  }
  return (
    <figure className="min-w-0">
      <div className={`relative grid ${stageHeight} place-items-center overflow-hidden bg-muted`}>
        {src && <img src={src} alt={item.alt || 'Post image'} draggable={false}
          className={ready ? 'absolute inset-0 size-full select-none object-contain' : 'invisible absolute'}
          onLoad={() => { setReady(true); setStatus(''); setCanRetry(false) }}
          onError={() => { setReady(false); setStatus('Image hasn’t arrived'); setCanRetry(true) }} />}
        {status && <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
          <span role="status">{status}</span>
          {canRetry && <Button type="button" variant="outline" onClick={() => loadAgain(true)}>Retry image</Button>}
        </div>}
      </div>
      {(caption || originalLink || ready) && <figcaption className="space-y-2 px-3 pt-3 text-center">
        {caption && <p tabIndex={0} className="mx-auto max-h-[4.5rem] max-w-[65ch] overflow-y-auto whitespace-pre-wrap leading-6 [overflow-wrap:anywhere]">{caption}</p>}
        {(originalLink || ready) && <div className="flex flex-wrap justify-center gap-x-4 text-sm">
          {originalLink && <a href={originalLink} target="_blank" rel="noopener noreferrer" className="underline">Original link</a>}
          {ready && <a href={src} target="_blank" rel="noopener noreferrer" className="underline" onClick={openOriginal}>Open original</a>}
        </div>}
      </figcaption>}
    </figure>
  )
}

export default function ImageSlideshow({ request, onClose }) {
  const [api, setApi] = useState()
  const [selected, setSelected] = useState(request.index)
  const heading = useRef(null)
  const { images, index, trigger, owner, resolveImage, mediaOptions } = request

  useEffect(() => {
    if (!api) return
    const update = () => setSelected(api.selectedScrollSnap())
    api.on('select', update).on('reInit', update)
    return () => { api.off('select', update).off('reInit', update) }
  }, [api])

  return (
    <Dialog open onOpenChange={value => { if (!value) onClose() }}>
      <DialogContent aria-describedby={undefined}
        className="top-1/2 left-1/2 max-h-[calc(100dvh-1rem)] min-w-0 gap-3 p-3 sm:max-w-[min(56rem,calc(100vw-2rem))]"
        onKeyDown={event => {
          if (event.defaultPrevented || !api) return
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            if (event.key === 'ArrowLeft') api.scrollPrev()
            else api.scrollNext()
          }
        }}
        onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus() }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          const target = trigger?.isConnected ? trigger : owner?.isConnected ? owner.querySelector('button') : null
          target?.focus({ preventScroll: true })
        }}>
        <Carousel opts={{ startIndex: index, align: 'start', loop: false,
          breakpoints: { '(prefers-reduced-motion: reduce)': { duration: 0 } } }}
          aria-label="Post photos" setApi={setApi} className="min-w-0 space-y-3">
          <DialogTitle ref={heading} tabIndex={-1} className="sr-only outline-none">Image viewer</DialogTitle>
          <CarouselContent className="ml-0 [touch-action:pan-y_pinch-zoom]">
            {images.map((item, i) => (
              <CarouselItem key={i} className="pl-0" aria-label={`${i + 1} of ${images.length}`}
                aria-hidden={i !== selected} inert={i !== selected}>
                {Math.abs(i - selected) <= 1
                  ? <SlidePhoto item={item} resolveImage={resolveImage} mediaOptions={mediaOptions} />
                  : <div className={stageHeight} />}
              </CarouselItem>
            ))}
          </CarouselContent>
          {images.length > 1 && <div className="flex items-center justify-center gap-3">
            <CarouselPrevious type="button" aria-label="Previous image" className="static m-0 size-11 translate-none" />
            <span role="status" aria-live="polite" aria-atomic="true" className="min-w-14 text-center tabular-nums">
              {selected + 1} of {images.length}
            </span>
            <CarouselNext type="button" aria-label="Next image" className="static m-0 size-11 translate-none" />
          </div>}
        </Carousel>
      </DialogContent>
    </Dialog>
  )
}
