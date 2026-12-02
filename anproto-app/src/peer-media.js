import { createAndFS, hash, MAX_MANIFEST, validHash } from '../../legacy-wiredove/vendor/andfs/andfs.js'
import { memoryStore } from '../../legacy-wiredove/vendor/andfs/stores.js'
import { an } from '../../legacy-wiredove/vendor/anproto/an.js'
import { previewMediaStore } from './social'

const wiredoveMediaOrigin = 'https://wiredove.net'
const anprotoMediaOrigin = 'https://anproto.com'
export const maxLegacyImageBytes = 32 * 1024 * 1024
export const legacyImage = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,/i
const relayOrigins = new Map()
let roomTransport
const slots = 8

export function setMediaRelay(url, enabled) {
  const origin = new URL(url.replace(/^ws/, 'http')).origin
  if (enabled) relayOrigins.set(url, origin)
  else relayOrigins.delete(url)
}

export function attachMediaRoom(room, peers, options = {}) {
  const [ask, onAsk] = room.makeAction('andfs-get')
  const [send, onBlock] = room.makeAction('andfs-block')
  const pending = new Map()
  const serving = new Map()
  let transfers = 0
  // Ask one peer at a time, rotating across the room, instead of asking
  // everyone at once: with 150 peers a single block would otherwise be
  // sent 150 times. Escalate to the next peer every stepMs until the
  // block arrives or the overall timeout fires; a peer that answers
  // late still settles the request, it just isn't asked again.
  const stepMs = options.stepMs ?? 600
  const timeoutMs = options.timeoutMs ?? 4500
  let nextPeer = 0
  const transport = {
    async get(id) {
      if (!peers().length) return
      const existing = pending.get(id)
      if (existing) return existing.promise
      if (pending.size >= slots) return
      let finish
      const promise = new Promise(resolve => { finish = resolve })
      const entry = { promise, settle, asked: new Set() }
      function settle(bytes) {
        clearTimeout(entry.stepTimer)
        clearTimeout(entry.deadline)
        pending.delete(id)
        finish(bytes)
      }
      function askNext() {
        const targets = peers()
        if (!targets.length) return
        // Round-robin from the shared cursor so consecutive asks (for
        // this block and for other blocks) go to different peers.
        const start = nextPeer
        let peer = null
        for (let i = 0; i < targets.length; i++) {
          const candidate = targets[(start + i) % targets.length]
          if (!entry.asked.has(candidate)) {
            peer = candidate
            nextPeer = start + i + 1
            break
          }
        }
        if (!peer) return
        entry.asked.add(peer)
        entry.stepTimer = setTimeout(askNext, stepMs)
        void Promise.resolve().then(() => ask(id, [peer])).catch(() => settle())
      }
      entry.deadline = setTimeout(() => settle(), timeoutMs)
      pending.set(id, entry)
      void Promise.resolve().then(askNext)
      return promise
    },
  }
  onAsk(async (id, peer) => {
    const active = serving.get(peer) || 0
    if (!validHash(id) || !peers().includes(peer) || transfers >= slots || active >= 2) return
    serving.set(peer, active + 1)
    transfers++
    try {
      const bytes = await previewMediaStore.get(id)
      if (bytes && roomTransport === transport && peers().includes(peer)) await send(bytes, peer, { id })
    } catch {
      // Missing blocks are left for other peers or sources.
    } finally {
      transfers--
      const remaining = serving.get(peer) - 1
      if (remaining) serving.set(peer, remaining)
      else serving.delete(peer)
    }
  })
  onBlock(async (data, peer, meta) => {
    const id = meta?.id
    const entry = pending.get(id)
    if (!entry || !peers().includes(peer)) return
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data
    if (bytes instanceof Uint8Array && bytes.byteLength <= MAX_MANIFEST && await hash(bytes) === id
        && pending.get(id) === entry) entry.settle(bytes)
  })
  roomTransport = transport
  return () => {
    if (roomTransport === transport) roomTransport = undefined
    for (const entry of pending.values()) entry.settle()
  }
}

async function readResponse(url, signal, maxBytes) {
  const response = await fetch(url, { signal, redirect: 'error' })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    return
  }
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxBytes) return
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

export async function fetchLegacyPeerImage(id) {
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
  try {
    return await Promise.any([...new Set(relayOrigins.values())].map(async origin => {
      // Older APDS relays serve the original hashed data URL under the raw hash,
      // including any slash characters in its standard base64 encoding.
      const bytes = await readResponse(origin + '/' + id, signal, maxLegacyImageBytes)
      const value = bytes && new TextDecoder().decode(bytes)
      if (!value || !legacyImage.test(value) || await an.hash(value) !== id) throw new Error('Image unavailable')
      return value
    }))
  } catch {
    return null
  } finally {
    controller.abort()
  }
}

export async function fetchPeerMedia(url, { signal } = {}) {
  const primary = new URL(url, location.origin)
  const id = primary.pathname.split('/').at(-1)
  if (!validHash(id)) return new Response(null, { status: 404 })
  const candidates = new Set([primary.href, ...[...relayOrigins.values()].map(origin => origin + '/blobs/' + id)])
  if (primary.origin === location.origin) candidates.add(wiredoveMediaOrigin + '/blobs/' + id)
  const controller = new AbortController()
  const scoped = AbortSignal.any([controller.signal, AbortSignal.timeout(5000), ...(signal ? [signal] : [])])
  const sources = [...candidates].map(async candidate => {
    const bytes = await readResponse(candidate, scoped, MAX_MANIFEST)
    if (bytes && await hash(bytes) === id) return bytes
  })
  if (roomTransport) sources.push(roomTransport.get(id))
  try {
    const bytes = await Promise.any(sources.map(async source => {
      const value = await source
      if (!value) throw new Error('Block unavailable')
      return value
    }))
    return new Response(bytes)
  } catch {
    signal?.throwIfAborted()
    return new Response(null, { status: 404 })
  } finally {
    controller.abort()
  }
}

// Conventional gateways serve the assembled file, not a content-addressed
// block. The caller verifies the rebuilt AndFS manifest before caching it.
export async function fetchConventionalImage(id, { source, signal, maxBytes }) {
  if (!validHash(id)) return null
  const origins = new Set([source])
  if ([wiredoveMediaOrigin, anprotoMediaOrigin].includes(new URL(source).origin)) {
    origins.add(wiredoveMediaOrigin)
    origins.add(anprotoMediaOrigin)
  }
  const controller = new AbortController()
  const scoped = AbortSignal.any([controller.signal, AbortSignal.timeout(15000), ...(signal ? [signal] : [])])
  try {
    return await Promise.any([...origins].map(async origin => {
      const bytes = await readResponse(origin.replace(/\/$/, '') + '/media/' + id, scoped, maxBytes)
      if (!bytes || (await createAndFS({ store: memoryStore() }).add(bytes, { signal: scoped })).manifestHash !== id) {
        throw Error('Image unavailable or invalid')
      }
      return bytes
    }))
  } finally {
    controller.abort()
  }
}
