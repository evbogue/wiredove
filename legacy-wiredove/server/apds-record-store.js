import * as fs from 'node:fs/promises'
import { an } from '../vendor/anproto/an.js'

// APDS-backed verified record store. APDS is the authority for signed
// records; this module keeps a durable append-ordered mirror (full records
// plus the poll watermark) so /api/application keeps its exact index-cursor
// API ({ records, cursor, more, scope: 'backend-archive' }, pages of at most
// 100) and the share handler keeps its readRecords source.
//
// The mirror is a cache, never the source of truth: it is built by polling
// APDS and rebuilt by replay with ID deduplication. Writes are acknowledged
// only after APDS readback confirms the exact signature and content.
// APDS outages produce retryable errors (503); nothing is served from a
// stale local archive as if it were the record source.
//
// Polling notes: the APDS poll is timestamp-cursored, so equal timestamps
// and late arrivals can be missed by a naive watermark. Every sync polls
// from (pollSince - OVERLAP_MS) and deduplicates by record ID, which also
// covers messages that shared a timestamp with the previous page boundary.
const OVERLAP_MS = 60 * 1000
const SYNC_THROTTLE_MS = 2000
const MAX_POLL_PAGES = 1000
const MAX_BYTES = 2 * 1024 * 1024

const standardId = value => {
  const base = String(value).replace(/-/g, '+').replace(/_/g, '/')
  return base + '='.repeat((4 - (base.length % 4)) % 4)
}

export const createApdsRecordStore = async ({ origin, dataDir = './data/application', fetchImpl = fetch, onSaved = () => {} } = {}) => {
  if (!origin) throw Error('APDS origin is required')
  const base = String(origin).replace(/\/+$/, '')
  await fs.mkdir(dataDir, { recursive: true })
  const file = `${dataDir}/apds-records.json`
  let state
  try { state = JSON.parse(await fs.readFile(file, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error; state = { records: [], pollSince: 0 } }
  if (!Array.isArray(state.records)) state.records = []
  if (!Number.isSafeInteger(state.pollSince)) state.pollSince = 0
  const byId = new Map(state.records.map(record => [record.id, record]))
  let queue = Promise.resolve()
  const serial = fn => { const result = queue.then(fn); queue = result.catch(() => {}); return result }
  let lastSyncAt = 0
  let lastSyncError = null

  const persist = async () => {
    const temporary = `${file}.${crypto.randomUUID()}.tmp`
    await fs.writeFile(temporary, JSON.stringify(state))
    await fs.rename(temporary, file)
  }

  const verifyPair = async (signature, content) => {
    if (typeof signature !== 'string' || typeof content !== 'string') return null
    let opened
    try { opened = await an.open(signature) } catch { return null }
    if (!/^\d{13}/.test(opened)) return null
    if (opened.substring(13) !== await an.hash(content)) return null
    const id = await an.hash(signature)
    return { id, signature, content, ts: Number(opened.slice(0, 13)) }
  }

  const fetchBlob = async hash => {
    const response = await fetchImpl(`${base}/blobs/${encodeURIComponent(hash)}`)
    if (response.status === 404) return null
    if (!response.ok) throw Error('APDS unavailable')
    return await response.text()
  }

  const isSignature = async value => {
    if (typeof value !== 'string') return false
    try { return /^\d{13}/.test(await an.open(value)) } catch { return false }
  }

  // Poll APDS from the watermark (minus the overlap window), paging until
  // nextSince stops increasing. Verified new records are appended in poll
  // order; duplicates and unverifiable messages are skipped.
  const sync = async ({ force = false } = {}) => {
    const now = Date.now()
    if (!force && now - lastSyncAt < SYNC_THROTTLE_MS && !lastSyncError) return
    await serial(async () => {
      if (!force && Date.now() - lastSyncAt < SYNC_THROTTLE_MS && !lastSyncError) return
      let since = Math.max(0, state.pollSince - OVERLAP_MS)
      let changed = false
      let maxTs = state.pollSince
      const append = record => {
        if (!record || byId.has(record.id)) { if (record) maxTs = Math.max(maxTs, record.ts); return }
        byId.set(record.id, { id: record.id, signature: record.signature, content: record.content })
        state.records.push({ id: record.id, signature: record.signature, content: record.content })
        maxTs = Math.max(maxTs, record.ts)
        changed = true
      }
      try {
        for (let page = 0; page < MAX_POLL_PAGES; page++) {
          const response = await fetchImpl(`${base}/gossip/poll?since=${since}`)
          if (!response.ok) throw Error('APDS unavailable')
          const { messages = [], nextSince = since } = await response.json()
          for (let i = 0; i < messages.length; i++) {
            const signature = messages[i]
            if (!await isSignature(signature)) continue
            const next = messages[i + 1]
            if (typeof next === 'string' && !await isSignature(next)) {
              i++
              append(await verifyPair(signature, next))
            } else {
              // Signature without its content on this page: resolve the
              // content through the blob route instead of dropping it.
              let opened
              try { opened = await an.open(signature) } catch { continue }
              const blob = await fetchBlob(opened.substring(13))
              append(blob === null ? null : await verifyPair(signature, blob))
            }
          }
          if (!messages.length || nextSince <= since) break
          since = nextSince
        }
        state.pollSince = Math.max(state.pollSince, maxTs)
        if (changed) await persist()
        lastSyncAt = Date.now()
        lastSyncError = null
      } catch (error) {
        lastSyncError = error
        throw error
      }
    })
  }

  const readRecords = async after => {
    await sync()
    const start = Math.max(0, after | 0)
    const page = state.records.slice(start, start + 100)
    return { records: page, cursor: start + page.length, more: start + page.length < state.records.length }
  }

  // Exact-ID lookup for the share handler. Accepts the canonical standard
  // base64 ID or its base64url form from share links. A confirmed miss is
  // null; an unreachable APDS is a retryable error.
  const lookup = async value => {
    const id = standardId(value)
    await sync()
    if (byId.has(id)) return byId.get(id)
    let response
    try { response = await fetchImpl(`${base}/${id}`) }
    catch { throw Error('APDS unavailable') }
    if (response.status === 404) return null
    if (!response.ok) throw Error('APDS unavailable')
    const body = await response.text()
    const candidates = []
    try {
      const parsed = JSON.parse(body)
      const items = Array.isArray(parsed) ? parsed : [parsed]
      for (const item of items) {
        if (typeof item === 'string') candidates.push(item)
        else if (item && typeof item === 'object') {
          if (typeof item.sig === 'string') candidates.push(item.sig, item.text)
          if (typeof item.signature === 'string') candidates.push(item.signature, item.content)
        }
      }
    } catch { candidates.push(body) }
    for (let i = 0; i < candidates.length; i++) {
      const signature = candidates[i]
      const content = candidates[i + 1]
      const record = await verifyPair(signature, content)
      if (record && record.id === id) {
        if (!byId.has(id)) {
          byId.set(id, { id, signature, content })
          state.records.push({ id, signature, content })
          await persist()
        }
        return byId.get(id)
      }
      // A lone signature in the lookup response: resolve its content.
      if (typeof signature === 'string' && typeof content !== 'string') {
        let opened
        try { opened = await an.open(signature) } catch { continue }
        if (!/^\d{13}/.test(opened)) continue
        const blob = await fetchBlob(opened.substring(13))
        const found = blob === null ? null : await verifyPair(signature, blob)
        if (found && found.id === id) {
          if (!byId.has(id)) {
            byId.set(id, { id, signature, content: found.content })
            state.records.push({ id, signature, content: found.content })
            await persist()
          }
          return byId.get(id)
        }
      }
    }
    return null
  }

  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'content-type': 'application/json', 'cache-control': 'no-store' }
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers })
  const unavailable = () => json({ error: 'APDS unavailable' }, 503)

  const handleRequest = async request => {
    const url = new URL(request.url)
    if (url.pathname !== '/api/application') return null
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    try {
      if (request.method === 'GET') {
        const after = Math.max(0, Number(url.searchParams.get('after')) || 0)
        try {
          const page = await readRecords(after)
          // The scope label is preserved for reader compatibility (the
          // legacy reader rejects any other value); the source is APDS.
          return json({ ...page, scope: 'backend-archive' })
        } catch { return unavailable() }
      }
      if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
      if (Number(request.headers.get('content-length')) > MAX_BYTES) return json({ error: 'Artifact too large' }, 413)
      const reader = request.body?.getReader()
      const parts = []
      let size = 0
      if (reader) while (true) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > MAX_BYTES) { await reader.cancel(); return json({ error: 'Artifact too large' }, 413) }
        parts.push(value)
      }
      const bytes = new Uint8Array(size)
      let offset = 0
      for (const part of parts) { bytes.set(part, offset); offset += part.byteLength }
      const text = new TextDecoder().decode(bytes)
      if (text.length > MAX_BYTES) return json({ error: 'Artifact too large' }, 413)
      const { id: claimedID, signature, content } = JSON.parse(text)
      if (typeof signature !== 'string' || typeof content !== 'string') throw Error('Missing signed artifact')
      const opened = await an.open(signature)
      if (!/^\d{13}/.test(opened) || opened.substring(13) !== await an.hash(content)) throw Error('Artifact verification failed')
      const id = await an.hash(signature)
      if (claimedID !== undefined && claimedID !== id) throw Error('Artifact ID mismatch')
      return await serial(async () => {
        if (byId.has(id)) return json({ id, saved: true })
        // Already on APDS (e.g. a retry after a lost response)? Confirm
        // the readback and acknowledge the same ID without republishing.
        let onApds = false
        try {
          const existing = await fetchImpl(`${base}/${id}`)
          onApds = existing.status === 200
        } catch { return unavailable() }
        if (!onApds) {
          for (const body of [content, signature]) {
            let published
            try { published = await fetchImpl(`${base}/gossip`, { method: 'POST', body }) }
            catch { return unavailable() }
            if (!published.ok) return unavailable()
            await published.text().catch(() => {})
          }
        }
        // Durability is established by readback, never by the 200 alone:
        // the exact content bytes and the signature must both be readable.
        let durable = false
        try {
          const blob = await fetchBlob(opened.substring(13))
          if (blob === content) {
            const recordResponse = await fetchImpl(`${base}/${id}`)
            durable = recordResponse.status === 200 && (await recordResponse.text()).includes(signature)
          }
        } catch { return unavailable() }
        if (!durable) return unavailable()
        byId.set(id, { id, signature, content })
        state.records.push({ id, signature, content })
        await persist()
        onSaved({ id, signature, content })
        return json({ id, saved: true })
      })
    } catch (error) { return json({ error: error.message }, 400) }
  }

  // Full replay from the start of APDS history with ID deduplication, for
  // migration and repair. The mirror keeps what it already has.
  const resync = async () => {
    state.pollSince = 0
    lastSyncAt = 0
    await sync({ force: true })
  }

  return { readRecords, lookup, handleRequest, resync }
}
