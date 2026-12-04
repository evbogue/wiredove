import { useCallback, useState } from 'react'

export function useImageSlideshow() {
  const [request, setRequest] = useState(null)
  const close = useCallback(() => setRequest(null), [])
  const open = useCallback(next => {
    setRequest(next)
    // The shared thumbnail gallery calls this when its owner is removed.
    return () => setRequest(current => current === next ? null : current)
  }, [])
  return { request, open, close }
}
