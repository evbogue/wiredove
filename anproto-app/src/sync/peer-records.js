import { isMessageHash } from '../../../legacy-wiredove/client/protocol.js'

const maxRecordBytes = 2 * 1024 * 1024

// Each instance owns its verified records and derived index. Callers supply
// local persistence and use the same ingest path when replaying exact bytes.
export function createPeerRecords({ verify, chainLink, persist, onRecord = () => {} }) {
  const records = new Map()
  const pending = new Map()
  const tips = new Map()
  const gaps = new Map()

  function removeTip(author, id) {
    const authorTips = tips.get(author)
    authorTips?.delete(id)
    if (authorTips?.size === 0) tips.delete(author)
  }

  function index(record) {
    const { id, author, parent, inChain } = record
    records.set(id, record)
    const waiting = gaps.get(id)
    gaps.delete(id)
    if (!inChain) return

    if (!waiting?.has(author)) {
      if (!tips.has(author)) tips.set(author, new Set())
      tips.get(author).add(id)
    }
    if (!parent) return
    const predecessor = records.get(parent)
    if (predecessor) {
      if (predecessor.inChain && predecessor.author === author) removeTip(author, parent)
    } else {
      if (!gaps.has(parent)) gaps.set(parent, new Set())
      gaps.get(parent).add(author)
    }
  }

  async function accept(id, signature, content, authorHint) {
    const proof = await verify(signature, content, { maxBytes: maxRecordBytes })
    if (proof?.id !== id || !isMessageHash(proof.author)) throw Error('Invalid verified record')
    if (authorHint && proof.author !== authorHint) throw Error('Unexpected record author')
    const link = chainLink(proof)
    const envelope = Object.freeze({ id, signature, content })
    await persist(envelope)
    index({
      ...envelope,
      author: proof.author,
      inChain: link !== undefined,
      parent: isMessageHash(link) && link !== id ? link : null,
    })
    onRecord(proof)
  }

  async function ingest(item, { author } = {}) {
    const { id, signature, content } = item ?? {}
    if (!isMessageHash(id) || typeof signature !== 'string' || typeof content !== 'string') {
      throw Error('Invalid record envelope')
    }
    while (pending.has(id)) {
      try { await pending.get(id) } catch {
        // Another source may supply valid bytes after a failed attempt.
      }
    }
    const known = records.get(id)
    if (known) {
      if (author && known.author !== author) throw Error('Unexpected record author')
      return false
    }
    const write = accept(id, signature, content, author)
    pending.set(id, write)
    try {
      await write
      return true
    } finally {
      pending.delete(id)
    }
  }

  return {
    ingest,
    has: id => records.has(id),
    ids: () => records.keys(),
    chainEntry(id, author) {
      const record = records.get(id)
      if (record?.inChain && record.author === author) return { parent: record.parent }
      return null
    },
    heads: author => [...(tips.get(author) ?? [])].sort(),
    missing: () => [...gaps.keys()].sort(),
  }
}

// Undefined excludes a record from social chain traversal while still
// retaining it for ID-based discovery. A null link is an unlinked root.
export function socialChainLink({ parsed }) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      (typeof parsed.type === 'string' && parsed.type.startsWith('git-'))) return undefined
  return parsed.previous ?? null
}
