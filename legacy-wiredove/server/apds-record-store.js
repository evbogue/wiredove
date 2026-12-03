import { an } from '../vendor/anproto/an.js'

const MAX_BYTES = 2 * 1024 * 1024

export const createApdsRecordStore = ({ origin, fetchImpl = fetch, onSaved = () => {} } = {}) => {
  if (!origin) throw Error('Set APDS_ORIGIN to a running local APDS instance')
  const base = new URL(origin)
  if (!['http:', 'https:'].includes(base.protocol) || !['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname) ||
      base.href !== base.origin + '/') throw Error('APDS_ORIGIN must be a loopback HTTP origin')
  const requestAPDS = (path, options) => fetchImpl(new URL(path, base), {
    redirect: 'error', signal: AbortSignal.timeout(10000), ...options
  })

  async function readRecords(after = 0) {
    const response = await requestAPDS('/records?after=' + after)
    if (!response.ok) throw Error('APDS record inventory unavailable')
    const { records, cursor, more } = await response.json()
    const next = Number(cursor)
    if (!Array.isArray(records) || records.length > 100 || !Number.isSafeInteger(next) ||
        next < after || (more && next === after) || typeof more !== 'boolean') {
      throw Error('Invalid APDS record page')
    }
    return { records, cursor: next, more }
  }

  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'content-type': 'application/json', 'cache-control': 'no-store' }
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers })
  const unavailable = () => json({ error: 'APDS unavailable' }, 503)

  const handleRequest = async request => {
    const url = new URL(request.url)
    if (url.pathname === '/api/record-sync' || url.pathname === '/api/record-sync/tips') {
      if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } })
      try {
        const target = url.pathname.endsWith('/tips') ? '/gossip/heads/v2' : '/records/sync'
        const response = await requestAPDS(target + url.search)
        return new Response(response.body, { status: response.status, headers })
      } catch { return unavailable() }
    }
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
      let response
      try {
        response = await requestAPDS('/records', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, signature, content })
        })
        if (!response.ok) return unavailable()
        const receipt = await response.json()
        if (receipt.id !== id || receipt.saved !== true) return unavailable()
      } catch { return unavailable() }
      if (response.status === 201) onSaved({ id, signature, content })
      return json({ id, saved: true })
    } catch (error) { return json({ error: error.message }, 400) }
  }

  return { readRecords, handleRequest }
}
