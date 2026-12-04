import { isMessageHash } from '../../../legacy-wiredove/client/protocol.js'
import { createTipDiscovery } from './gossip-tips.js'
import { createPeerRecords, socialChainLink } from './peer-records.js'
import { recordPageLimit, reconcilePage } from './reconcile-page.js'

const batchSize = 8

export function createArchiveSync({ endpoint, verify, store, onRecord, fetchImpl = fetch }) {
  let hydrating = false
  let initialized = false
  let cursor
  const peer = createPeerRecords({
    verify, chainLink: socialChainLink, onRecord,
    persist: record => hydrating ? undefined : store.set(record.id, record),
  })

  async function hydrate(legacy, signal) {
    if (initialized) return
    hydrating = true
    try {
      for (const record of await store.values()) {
        signal.throwIfAborted()
        await peer.ingest(record).catch(() => {})
      }
    } finally {
      hydrating = false
    }
    for (const record of legacy ?? []) {
      signal.throwIfAborted()
      await peer.ingest(record).catch(() => {})
    }
    initialized = true
  }

  const discover = createTipDiscovery(peer)

  async function request(params, signal, source = endpoint) {
    const url = new URL(source)
    url.search = params
    const response = await fetchImpl(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    })
    if (!response.ok) throw Error(`Record sync unavailable (${response.status})`)
    return response.json()
  }

  function validIds(ids) {
    return Array.isArray(ids) && ids.length <= recordPageLimit && ids.every(isMessageHash)
  }

  async function retrieve(ids, signal, onPage) {
    const missing = [...new Set(ids)].filter(id => !peer.has(id))
    let complete = true
    for (let offset = 0; offset < missing.length; offset += batchSize) {
      const wanted = missing.slice(offset, offset + batchSize)
      const batch = new URLSearchParams()
      for (const id of wanted) batch.append('id', id)
      const { records } = await request(batch, signal)
      if (!Array.isArray(records) || records.length > wanted.length) throw Error('Invalid record sync batch')
      const byId = new Map(records.map(record => [record?.id, record]))
      const unresolved = await reconcilePage(peer, wanted, id => byId.get(id), { signal })
      if (unresolved.length) complete = false
      onPage()
    }
    return complete
  }

  async function refresh(signal, onPage = () => {}) {
    if (!cursor && peer.ids().next().done) {
      const { ids } = await request(new URLSearchParams({ recent: '1' }), signal)
      if (!validIds(ids)) throw Error('Invalid recent record list')
      await retrieve([...ids].reverse(), signal, onPage)
    }
    let next = cursor
    let retryFrom
    let retry = false
    do {
      const params = new URLSearchParams()
      if (next) params.set('cursor', next)
      const page = await request(params, signal)
      if (!validIds(page.ids) || typeof page.cursor !== 'string' ||
          !/^[0-9a-f-]{36}:\d+$/.test(page.cursor) || typeof page.more !== 'boolean' ||
          typeof page.reset !== 'boolean' ||
          (page.more && (!page.ids.length || page.cursor === next))) {
        throw Error('Invalid record sync page')
      }
      // A reset invalidates only this relay's pagination token. Records
      // already verified in this reader's own store remain available.
      if (page.reset) {
        cursor = undefined
        retry = false
        next = undefined
      }
      if (!await retrieve(page.ids, signal, onPage) && !retry) {
        retryFrom = next
        retry = true
      }
      next = page.cursor
      if (!retry) cursor = next
      if (!page.more) break
    } while (!signal.aborted)
    signal.throwIfAborted()
    if (retry) {
      cursor = retryFrom
      throw Error('Some signed records could not be retrieved. Sync will retry.')
    }
  }

  async function refreshTips(authors, signal, source = {}) {
    const recordsURL = source.recordsURL ?? endpoint
    const tipsURL = source.tipsURL ?? new URL(new URL(endpoint).pathname + '/tips', endpoint)
    return discover(String(tipsURL), authors, (wanted, requestSignal, after) => {
      const params = new URLSearchParams()
      for (const author of wanted) params.append('author', author)
      if (after) params.set('after', after)
      return request(params, requestSignal, tipsURL)
    }, async (id, requestSignal) => {
      const { records } = await request(new URLSearchParams({ id }), requestSignal, recordsURL)
      return records?.find(record => record?.id === id)
    }, signal)
  }

  return { hydrate, refresh, refreshTips }
}
