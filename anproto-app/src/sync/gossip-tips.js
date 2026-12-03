import { isMessageHash } from '../../../legacy-wiredove/client/protocol.js'
import { followTip } from './reconcile-page.js'

const authorLimit = 8
const headsLimit = 16
const queueLimit = 256
const walkBudget = 64

// Each reader owns its queue. A different peer's answer can supply another
// branch or satisfy a previous gap without replacing existing discoveries.
export function createTipDiscovery(peer) {
  const pending = new Map()
  const settled = new Set()
  let authorOffset = 0
  const continuations = new Map()

  return async function discover(source, authors, readTips, readRecord, signal) {
    const eligible = [...new Set(authors)].filter(isMessageHash)
    const eligibleAuthors = new Set(eligible)
    for (const [key, tip] of pending) if (!eligibleAuthors.has(tip.author)) pending.delete(key)
    if (!continuations.has(source)) continuations.set(source, new Map())
    const pages = continuations.get(source)
    for (const author of pages.keys()) if (!eligibleAuthors.has(author)) pages.delete(author)
    const nextPage = pages.entries().next().value
    const start = authorOffset % (eligible.length || 1)
    const wanted = nextPage ? [nextPage[0]] : eligible.slice(start, start + authorLimit)
    if (!nextPage) authorOffset = start + wanted.length
    if (wanted.length) {
      const page = await readTips(wanted, signal, nextPage?.[1])
      if (page.version !== 2 || !Array.isArray(page.authors) || page.authors.length > wanted.length) {
        throw Error('Invalid gossip tip response')
      }
      if (nextPage) pages.delete(nextPage[0])
      for (const row of page.authors) {
        if (!wanted.includes(row?.author) || !Array.isArray(row.heads) || row.heads.length > headsLimit) {
          throw Error('Invalid gossip author tips')
        }
        const last = row.heads.at(-1)?.id
        if (row.more === true && isMessageHash(last) && last !== nextPage?.[1]) {
          pages.set(row.author, last)
        }
        for (const tip of row.heads) {
          if (tip?.author !== row.author || !isMessageHash(tip.id) || settled.has(tip.id)) continue
          const key = tip.author + ':' + tip.id
          if (pending.size < queueLimit && !pending.has(key)) {
            pending.set(key, { author: tip.author, id: tip.id, head: tip.id })
          }
        }
      }
    }
    // Rotate retryable branches so an unavailable tip cannot block others.
    for (const [key, tip] of [...pending].slice(0, walkBudget / 8)) {
      signal.throwIfAborted()
      const walk = await followTip(peer, tip, readRecord, { limit: 8, signal, settled })
      pending.delete(key)
      if (walk.status === 'root') settled.add(tip.head)
      if (walk.status === 'continue' || walk.status === 'unresolved') {
        pending.set(key, { ...tip, id: walk.id })
      }
    }
  }
}
