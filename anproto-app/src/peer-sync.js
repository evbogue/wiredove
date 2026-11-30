import { completeHashRequest, queueSend, subscribeHashRequest } from '../../legacy-wiredove/network_queue.js'
import { subscribeRenderer } from '../../legacy-wiredove/client/runtime/render-delivery.js'
import { isMessageHash } from '../../legacy-wiredove/client/protocol.js'
import { createBrowserStore } from '../../legacy-wiredove/client/runtime/browser-store.js'
import { an } from '../../legacy-wiredove/vendor/anproto/an.js'
import { hostedPreview, openIdentity, protocol, readStoredFeed } from './social'
import { fetchLegacyPeerImage, legacyImage, maxLegacyImageBytes } from './peer-media'

const maxRecordBytes = 2 * 1024 * 1024
const maxPending = 1800
const historyDepth = 32
const wantedImages = new Map()
const imageFetches = new Map()
let recentReady = false
let publishedRecentReady = false
const cache = createBrowserStore('wiredove-shadcn-peer-records-' + (hostedPreview ? 'hosted' : 'archive'))
const posts = new Map()
const listeners = new Set()
const signaturesByBody = new Map()
const requested = new Map()
const lookupListeners = new Map()
let startup
let publishQueued = false
let initializing = true
let snapshot = []

function changed() {
  if (initializing || publishQueued) return
  publishQueued = true
  setTimeout(() => {
    publishQueued = false
    snapshot = [...posts.values()].sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id))
    publishedRecentReady = recentReady
    listeners.forEach(listener => listener())
  }, 250)
}

export function subscribePeerPosts(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function peerPostsSnapshot() {
  return snapshot
}

export const recentPeerFeedReady = () => publishedRecentReady

export function primePeerFeed(relay) {
  if (!relay) return Promise.resolve()
  const origin = relay.replace(/^ws/, 'http')
  const refresh = async () => {
    try {
      const response = await fetch(new URL('/gossip/heads', origin), {
        signal: AbortSignal.timeout(10000), cache: 'no-store',
      })
      if (!response.ok) throw Error(`Head discovery failed (${response.status})`)
      const { heads } = await response.json()
      if (!Array.isArray(heads)) throw Error('Invalid feed heads')
      for (const head of heads) {
        if (isMessageHash(head?.author) && isMessageHash(head?.id) && !blocked(head.author)) {
          void requestHash(head.id, { priority: 'normal', author: head.author }).catch(() => {})
        }
      }
    } catch (error) {
      console.warn('Could not discover feed heads', error)
    }
  }
  void refresh()
  const timer = setInterval(refresh, 30000)
  return Promise.resolve(() => clearInterval(timer))
}

export function olderPeerPostsAvailable(author) {
  return [...posts.values()].some(post => (!author || post.author === author)
    && isMessageHash(post.parsed.previous) && !posts.has(post.parsed.previous))
}

export function requestOlderPeerPosts(author) {
  const missing = new Map()
  for (const post of posts.values()) {
    if ((!author || post.author === author) && isMessageHash(post.parsed.previous)
        && !posts.has(post.parsed.previous)) missing.set(post.parsed.previous, post.author)
  }
  for (const [id, owner] of missing) void requestHash(id, { priority: 'normal', retry: true, author: owner }).catch(() => {})
}

export async function acceptPeerBlob(blob) {
  if (typeof blob !== 'string') return false
  if (!/^data:(?:image|audio|video)\//i.test(blob)) return true
  if (blob.length > maxLegacyImageBytes || !legacyImage.test(blob)) return false
  return (wantedImages.get(await an.hash(blob)) || 0) > Date.now()
}

function remember(map, key, value) {
  if (map.size >= maxPending && !map.has(key)) map.delete(map.keys().next().value)
  map.set(key, value)
}

function blocked(author) {
  try {
    const policy = JSON.parse(localStorage.getItem('wiredove-shadcn:message-moderation') || '{}')
    return policy.blocked?.includes(author)
  } catch {
    return false
  }
}

async function accept(apds, signature, proof, { cached, retry = false } = {}) {
  if (blocked(proof.author)) return
  const id = await an.hash(signature)
  if (posts.has(id)) return posts.get(id)
  const request = requested.get(id) || requested.get(proof.author)
  if (request?.author && request.author !== proof.author) return
  const content = cached ? cached.content : await apds.get(proof.contentHash)
  if (typeof content !== 'string') {
    const waiting = signaturesByBody.get(proof.contentHash) || new Map()
    if (waiting.size < 16) waiting.set(id, signature)
    remember(signaturesByBody, proof.contentHash, waiting)
    for (const target of [id, proof.author]) {
      const lookup = requested.get(target)
      if (!lookup) continue
      lookup.body = proof.contentHash
      lookupListeners.get(target)?.forEach(listener => listener(proof.contentHash))
    }
    queueSend(proof.contentHash, { priority: request?.priority || 'normal', retry })
    return
  }
  const post = await protocol.verify(signature, content, { maxBytes: maxRecordBytes }).catch(() => null)
  if (!post || !post.parsed || typeof post.parsed !== 'object') return
  completeHashRequest(proof.contentHash)
  completeHashRequest(id)
  completeHashRequest(proof.author)
  requested.delete(id)
  requested.delete(proof.author)
  signaturesByBody.get(proof.contentHash)?.delete(id)
  if (posts.has(id)) return posts.get(id)
  posts.set(id, post)
  changed()
  if (!cached) {
    await cache.set(id, { signature, content }).catch(() => {})
    const previous = post.parsed.previous
    const depth = request?.depth ?? historyDepth
    if (depth > 0 && isMessageHash(previous) && previous !== id) {
      void requestHash(previous, { priority: 'low', depth: depth - 1, author: post.author }).catch(() => {})
    }
  }
  return post
}

async function received(apds, blob) {
  if (typeof blob !== 'string') return
  const image = legacyImage.test(blob)
  if (!image && blob.length > maxRecordBytes) return
  const id = await an.hash(blob)
  if (image) {
    wantedImages.delete(id)
    completeHashRequest(id)
    return
  }
  const waiting = signaturesByBody.get(id)
  if (waiting) {
    signaturesByBody.delete(id)
    await Promise.all([...waiting.values()].map(async signature => {
      const proof = await protocol.open(signature)
      await accept(apds, signature, proof)
    }))
  }
  const proof = await protocol.open(blob).catch(() => null)
  if (proof) await accept(apds, blob, proof)
}

export function startPeerSync() {
  startup ||= (async () => {
    initializing = true
    const apds = await openIdentity(hostedPreview)
    subscribeRenderer({
      shouldWe() {},
      blob: blob => received(apds, blob).catch(error => console.warn('Peer record processing failed', error)),
    })
    // APDS already persists its opened records in timestamp order. Verify the
    // local projection before publishing a single initial feed snapshot.
    const rows = await apds.getOpenedLog() || []
    const hashes = await apds.getHashLog()
    const retained = new Set(hashes)
    const indexed = new Set()
    for (const row of rows) {
      if (!row || typeof row.hash !== 'string' || !retained.has(row.hash) || typeof row.sig !== 'string') continue
      const proof = await protocol.open(row.sig).catch(() => null)
      if (!proof || await an.hash(row.sig) !== row.hash) continue
      const content = typeof row.text === 'string' ? row.text : await apds.get(proof.contentHash)
      if (typeof content === 'string') {
        const post = await accept(apds, row.sig, proof, { cached: { content } })
        if (post) indexed.add(row.hash)
      }
    }
    // The opened log can lag the hash log after interruption or a recent write.
    // Read only signatures missing from the opened log to reconcile that gap.
    for (const id of hashes) {
      if (indexed.has(id)) continue
      const signature = await apds.get(id)
      if (typeof signature !== 'string') continue
      const proof = await protocol.open(signature).catch(() => null)
      if (!proof || await an.hash(signature) !== id) continue
      const content = await apds.get(proof.contentHash)
      if (typeof content === 'string') await accept(apds, signature, proof, { cached: { content } })
    }
    // Older app versions stored verified peer records in a separate cache.
    const migrated = await cache.get('local-feed-migrated').catch(() => false)
    const records = migrated ? [] : await cache.entries().catch(() => [])
    for (const [, record] of records) {
      if (!record || typeof record !== 'object') continue
      const proof = await protocol.open(record.signature).catch(() => null)
      if (proof) {
        const post = await accept(apds, record.signature, proof, { cached: record })
        if (post) {
          if (!await apds.get(post.contentHash)) await apds.make(post.content)
          if (!await apds.get(post.id)) await apds.add(post.signature)
        }
      }
    }
    // Migrate snapshots written by the former remote-feed reader into APDS.
    if (!migrated) for (const browsing of [false, true]) {
      const snapshot = await readStoredFeed(browsing).catch(() => null)
      for (const record of snapshot?.posts || []) {
        const post = await protocol.verify(record.signature, record.content, { maxBytes: maxRecordBytes }).catch(() => null)
        if (!post || post.id !== record.id) continue
        if (!await apds.get(post.contentHash)) await apds.make(post.content)
        if (!await apds.get(post.id)) await apds.add(post.signature)
        if (!posts.has(post.id)) posts.set(post.id, post)
      }
    }
    await cache.set('local-feed-migrated', true).catch(() => {})
    initializing = false
    recentReady = true
    changed()
    return apds
  })().catch(error => { initializing = false; startup = undefined; throw error })
  return startup
}

export async function requestHash(id, { priority = 'high', retry = false, depth = historyDepth, author } = {}) {
  if (!isMessageHash(id) || posts.has(id)) return
  const apds = await startPeerSync()
  const prior = requested.get(id)
  if (!prior || priority === 'high' || (priority === 'normal' && prior.priority === 'low')) {
    remember(requested, id, { priority, depth, author })
  }
  const raw = await apds.get(id)
  const latest = raw ? null : await apds.getLatest(id)
  const proof = await protocol.open(raw || latest?.sig).catch(() => null)
  if (proof && (!raw || await an.hash(raw) === id)) {
    await accept(apds, raw || latest.sig, proof, { retry })
    return
  }
  queueSend(id, { priority, retry })
}

export function subscribePeerRequest(id, listener) {
  let body
  let stopBody
  const stop = subscribeHashRequest(id, status => {
    if (!body || status.state === 'received') listener(status)
  })
  function watchBody(hash) {
    if (body === hash) return
    stopBody?.()
    body = hash
    stopBody = subscribeHashRequest(hash, listener)
  }
  const watchers = lookupListeners.get(id) || new Set()
  watchers.add(watchBody)
  lookupListeners.set(id, watchers)
  const queuedBody = requested.get(id)?.body
  if (queuedBody) watchBody(queuedBody)
  return () => {
    stop()
    stopBody?.()
    watchers.delete(watchBody)
    if (!watchers.size) lookupListeners.delete(id)
  }
}

export async function resolvePeerImage(id, { retry } = {}) {
  if (!isMessageHash(id)) return null
  const apds = await startPeerSync()
  const value = await apds.get(id)
  if (typeof value === 'string' && legacyImage.test(value)
      && await an.hash(value) === id) return value
  remember(wantedImages, id, Date.now() + 60000)
  queueSend(id, { priority: 'normal', retry })
  if (!imageFetches.has(id)) {
    const lookup = fetchLegacyPeerImage(id).then(async image => {
      if (!image) return
      await apds.make(image)
      wantedImages.delete(id)
      completeHashRequest(id)
    }).catch(() => {}).finally(() => imageFetches.delete(id))
    imageFetches.set(id, lookup)
  }
  return null
}
resolvePeerImage.subscribe = subscribeHashRequest

export function announcePeerPost(record) {
  queueSend(record.content, { priority: 'normal' })
  queueSend(record.signature, { priority: 'normal' })
}

const mirrored = new Set()
let mirrorWork = Promise.resolve()

export function mirrorArchive(records) {
  const pending = records.filter(record => !mirrored.has(record.id))
  if (!pending.length) return mirrorWork
  pending.forEach(record => mirrored.add(record.id))
  mirrorWork = mirrorWork.then(async () => {
    const apds = await startPeerSync()
    for (const record of pending) {
      if (blocked(record.author)) {
        mirrored.delete(record.id)
        continue
      }
      try {
        if (!await apds.get(record.contentHash)) await apds.make(record.content)
        if (!await apds.get(record.id)) await apds.add(record.signature)
      } catch {
        mirrored.delete(record.id)
      }
    }
  }).catch(() => pending.forEach(record => mirrored.delete(record.id)))
  return mirrorWork
}
