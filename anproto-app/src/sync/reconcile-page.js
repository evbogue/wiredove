import { isMessageHash } from '../../../legacy-wiredove/client/protocol.js'

export const recordPageLimit = 100

// Advertised IDs only schedule work. An unavailable or invalid response
// leaves the ID eligible for a later attempt from this or another source.
export async function reconcilePage(peer, ids, fetchRecord, { signal } = {}) {
  if (!Array.isArray(ids) || ids.length > recordPageLimit || !ids.every(isMessageHash)) {
    throw Error('Invalid discovery page')
  }
  const unresolved = []
  for (const id of new Set(ids)) {
    signal?.throwIfAborted()
    if (peer.has(id)) continue
    try {
      const record = await fetchRecord(id, signal)
      signal?.throwIfAborted()
      if (record?.id !== id) throw Error('Response did not contain the requested record')
      await peer.ingest(record)
    } catch {
      signal?.throwIfAborted()
      if (!peer.has(id)) unresolved.push(id)
    }
  }
  return unresolved
}

// Walk an advertised tip within a bounded budget. The returned position
// belongs to this reader and can be retried against any available source.
export async function followTip(peer, tip, fetchRecord, { limit = 32, signal, settled } = {}) {
  const { author } = tip
  let { id } = tip
  if (!isMessageHash(author) || !isMessageHash(id) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > recordPageLimit) {
    throw Error('Invalid chain traversal request')
  }
  const seen = new Set()
  for (let step = 0; id && step < limit; step++) {
    signal?.throwIfAborted()
    if (seen.has(id)) return { status: 'invalid-link', id }
    seen.add(id)
    if (!peer.has(id)) {
      try {
        const record = await fetchRecord(id, signal)
        signal?.throwIfAborted()
        if (record?.id !== id) return { status: 'unresolved', id }
        await peer.ingest(record, { author })
      } catch {
        signal?.throwIfAborted()
        return { status: 'unresolved', id }
      }
    }
    const entry = peer.chainEntry(id, author)
    if (!entry) return { status: 'invalid-link', id }
    if (!entry.parent || settled?.has(id)) {
      if (settled) for (const visited of seen) settled.add(visited)
      return { status: 'root' }
    }
    id = entry.parent
  }
  return id ? { status: 'continue', id } : { status: 'root' }
}
