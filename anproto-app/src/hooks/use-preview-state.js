import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

export function usePreference(key, fallback) {
  const storageKey = 'wiredove-shadcn:' + key
  const [value, setValue] = useState(() => localStorage.getItem(storageKey) ?? fallback)
  useEffect(() => localStorage.setItem(storageKey, value), [storageKey, value])
  return [value, setValue]
}

export function useHash() {
  const [hash, setHash] = useState(() => location.hash.slice(1))
  const goBack = useRef(() => { location.hash = '' })
  useEffect(() => {
    const previousRestoration = history.scrollRestoration
    history.scrollRestoration = 'manual'
    const positions = new Map()
    const stateKey = '__anprotoScrollEntry'
    const previousKey = '__anprotoPreviousEntry'
    const newEntry = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`
    let entry = history.state?.[stateKey] || newEntry()
    history.replaceState({ ...history.state, [stateKey]: entry }, '')
    positions.set(entry, window.scrollY)
    let destination = null
    goBack.current = () => {
      if (positions.has(history.state?.[previousKey])) history.back()
      else location.hash = ''
    }
    const savePosition = () => positions.set(entry, window.scrollY)
    const onPopState = event => {
      const next = event.state?.[stateKey]
      destination = next && positions.has(next) ? positions.get(next) : 0
      const previous = entry
      entry = next || newEntry()
      if (!next) history.replaceState({ ...history.state, [stateKey]: entry, [previousKey]: previous }, '')
    }
    const update = () => {
      const hash = location.hash
      if (hash === '#feed' || hash === '#workspace/') history.replaceState(history.state, '', '#')
      else if (hash.startsWith('#workspace/git/')) history.replaceState(history.state, '', '#' + hash.slice(11))
      if (destination !== null) {
        flushSync(() => setHash(location.hash.slice(1)))
        window.scrollTo({ top: destination, behavior: 'instant' })
        positions.set(entry, window.scrollY)
        destination = null
      } else setHash(location.hash.slice(1))
    }
    const onClick = event => {
      const link = event.target.closest?.('a[href="#"]')
      if (link && !location.hash && !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        window.scrollTo({ top: 0, behavior: 'instant' })
      }
    }
    update()
    window.addEventListener('scroll', savePosition, { passive: true })
    window.addEventListener('popstate', onPopState)
    window.addEventListener('hashchange', update)
    document.addEventListener('click', onClick)
    return () => {
      history.scrollRestoration = previousRestoration
      window.removeEventListener('scroll', savePosition)
      window.removeEventListener('popstate', onPopState)
      window.removeEventListener('hashchange', update)
      document.removeEventListener('click', onClick)
    }
  }, [])
  return [hash, () => goBack.current()]
}
