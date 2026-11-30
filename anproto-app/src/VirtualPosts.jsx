import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

const estimatedHeight = 280
const overscan = 1200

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

  useLayoutEffect(() => { measureViewport() }, [posts, measureViewport])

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

  const layout = useMemo(() => {
    let total = 0
    const offsets = []
    for (const post of posts) { offsets.push(total); total += heights.get(post.id) || estimatedHeight }
    return { offsets, total }
  }, [posts, heights])

  const startAt = Math.max(0, viewport.top - overscan)
  const endAt = viewport.top + viewport.height + overscan
  let start = 0
  while (start < posts.length && layout.offsets[start] + (heights.get(posts[start].id) || estimatedHeight) < startAt) start++
  let end = start
  while (end < posts.length && layout.offsets[end] < endAt) end++
  const before = layout.offsets[start] ?? layout.total
  const after = layout.total - (layout.offsets[end] ?? layout.total)

  return <div ref={root}>
    {before > 0 && <div aria-hidden="true" style={{ height: before }} />}
    {posts.slice(start, end).map(post => <MeasuredPost key={post.id} post={post} renderPost={renderPost} observer={observer} />)}
    {after > 0 && <div aria-hidden="true" style={{ height: after }} />}
  </div>
}
