import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

const estimatedHeight = 280
const overscan = 1200

function firstOffsetAtOrAfter(offsets, target, start = 0) {
  let end = offsets.length
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2)
    if (offsets[middle] < target) start = middle + 1
    else end = middle
  }
  return start
}

function MeasuredPost({ post, renderPost, observer }) {
  const node = useRef(null)
  useLayoutEffect(() => {
    const element = node.current
    if (!element || !observer.current) return
    const active = observer.current
    active.observe(element)
    return () => active.unobserve(element)
  }, [observer])
  return <div data-post-id={post.id} ref={node} style={{ paddingBottom: 8 }}>{renderPost(post)}</div>
}

// Keep a bounded set of post cards in the DOM while preserving their scroll space.
export function VirtualPosts({ posts, renderPost }) {
  const root = useRef(null)
  const observer = useRef(null)
  const [heights, setHeights] = useState(() => new Map())
  const [viewport, setViewport] = useState({ top: 0, height: typeof window === 'undefined' ? 800 : window.innerHeight })

  const measureViewport = useCallback(() => {
    if (!root.current) return
    const top = -root.current.getBoundingClientRect().top
    const height = window.innerHeight
    setViewport(previous => previous.top === top && previous.height === height ? previous : { top, height })
  }, [])

  useEffect(() => {
    let frame
    const update = () => {
      if (frame) return
      frame = requestAnimationFrame(() => { frame = null; measureViewport() })
    }
    measureViewport()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => { window.removeEventListener('scroll', update); window.removeEventListener('resize', update); if (frame) cancelAnimationFrame(frame) }
  }, [measureViewport])

  useLayoutEffect(() => { measureViewport() }, [posts, renderPost, measureViewport])

  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    observer.current = new ResizeObserver(entries => {
      const measurements = entries.map(entry => [entry.target.dataset.postId, entry.target.getBoundingClientRect().height])
      setHeights(previous => {
        const next = new Map(previous)
        let changed = false
        for (const [id, height] of measurements) {
          if (id && height && previous.get(id) !== height) { next.set(id, height); changed = true }
        }
        return changed ? next : previous
      })
    })
    for (const node of root.current?.querySelectorAll('[data-post-id]') || []) observer.current.observe(node)
    return () => { observer.current?.disconnect(); observer.current = null }
  }, [])

  const offsets = useMemo(() => {
    let total = 0
    const boundaries = [total]
    for (const post of posts) {
      total += heights.get(post.id) || estimatedHeight
      boundaries.push(total)
    }
    return boundaries
  }, [posts, heights])

  const startAt = Math.max(0, viewport.top - overscan)
  const endAt = viewport.top + viewport.height + overscan
  // Search row ends for the first visible row and row starts for the exclusive end.
  const start = firstOffsetAtOrAfter(offsets, startAt, 1) - 1
  const end = Math.min(posts.length, firstOffsetAtOrAfter(offsets, endAt, start))
  const before = offsets[start]
  const after = offsets[posts.length] - offsets[end]

  return <div ref={root}>
    {before > 0 && <div aria-hidden="true" style={{ height: before }} />}
    {posts.slice(start, end).map(post => <MeasuredPost key={post.id} post={post} renderPost={renderPost} observer={observer} />)}
    {after > 0 && <div aria-hidden="true" style={{ height: after }} />}
  </div>
}
