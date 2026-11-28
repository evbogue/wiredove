import { useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'

function subscribe(listener) {
  window.addEventListener('storage', listener)
  window.addEventListener('wiredove-follows', listener)
  return () => {
    window.removeEventListener('storage', listener)
    window.removeEventListener('wiredove-follows', listener)
  }
}

export function useFollows(identity) {
  const key = 'wiredove-shadcn:follows:' + identity
  const read = () => identity ? localStorage.getItem(key) : null
  const serialized = useSyncExternalStore(subscribe, read)
  const follows = useMemo(() => new Set(JSON.parse(serialized || '[]')), [serialized])
  async function choose(author, selected) {
    if (!identity || identity === author) return
    try {
      await navigator.locks.request(key, () => {
        const updated = new Set(JSON.parse(read() || '[]'))
        if (selected) updated.add(author)
        else updated.delete(author)
        localStorage.setItem(key, JSON.stringify([...updated]))
        window.dispatchEvent(new Event('wiredove-follows'))
      })
    } catch {
      toast.error('Could not save follows on this device.')
    }
  }
  return { follows, choose }
}
