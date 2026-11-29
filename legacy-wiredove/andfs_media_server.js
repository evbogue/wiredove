import * as fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { an } from './vendor/anproto/an.js'
import { createAndFS, MAX_MANIFEST, validHash } from './vendor/andfs/andfs.js'
import { diskStore, memoryStore } from './vendor/andfs/stores.js'

import { DEFAULT_MEDIA_MIME as PUBLIC_MIME } from './client/andfs.js'

class APDSMediaError extends Error {}

const SIGNATURE_HASH = /^[A-Za-z0-9+/]{43}=$/
// APDS-era blob hashes: 44-character standard base64 (SHA-256 with padding).
const BLOB_HASH = /^[A-Za-z0-9+/=]{44}$/
const toBase64Url = hash => hash.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
// Legacy profile photos arrive as data URLs; only image payloads are served.
const LEGACY_DATA_URL = /^data:image\/(png|jpe?g|gif|webp);base64,([A-Za-z0-9+/=]+)$/
const sniffImageType = bytes => {
  if (!bytes || bytes.length < 4) return null
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return 'image/png'
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg'
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes.length > 11 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp'
  }
  return null
}
const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
})
const publicHeaders = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Range',
  'access-control-expose-headers': 'Accept-Ranges, Content-Length, Content-Range, Content-Type',
  'x-content-type-options': 'nosniff',
  'cache-control': 'public, max-age=31536000, immutable'
}

async function readLimited(body, limit) {
  if (!body) return new Uint8Array()
  const reader = body.getReader()
  const parts = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > limit) throw new Error('Media upload is too large')
      parts.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

function byteRange(header, size) {
  if (!header) return { start: 0, end: size, status: 200 }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2])) throw new Error('Invalid byte range')
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] ? (match[2] ? Math.min(size, Number(match[2]) + 1) : size) : size
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > size) {
    throw new Error('Invalid byte range')
  }
  return { start, end, status: 206 }
}

export async function createAndFsMediaService({
  dataDir = './data',
  apdsOrigin,
  maxMediaBytes = 32 * 1024 * 1024,
  quotaBytes = 1024 * 1024 * 1024,
  maxUploadsPerHour = 20,
  legacyUpstream = 'https://pub.wiredove.net',
  fetchImpl = fetch,
  legacyMaxBytes = 8 * 1024 * 1024,
  legacyQuotaBytes = 256 * 1024 * 1024
} = {}) {
  const andfsDir = `${dataDir}/andfs`
  const mediaDir = `${dataDir}/media`
  const legacyDir = `${dataDir}/legacy-blobs`
  await fs.mkdir(mediaDir, { recursive: true })
  await fs.mkdir(legacyDir, { recursive: true })
  const store = await diskStore(andfsDir)
  const historicalFiles = createAndFS({ store })
  const requestAPDS = async (path, options) => {
    let response
    try {
      response = await fetchImpl(new URL(path, apdsOrigin), {
        redirect: 'error', signal: AbortSignal.timeout(15000), ...options
      })
    } catch (cause) {
      throw new APDSMediaError('APDS media unavailable', { cause })
    }
    if (!response.ok && response.status !== 404) {
      throw new APDSMediaError('APDS media unavailable: HTTP ' + response.status)
    }
    return response
  }
  const apdsStore = {
    async get(id) {
      const response = await requestAPDS('/andfs/blocks/' + id)
      return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined
    },
    async put(id, bytes) {
      const response = await requestAPDS('/andfs/blocks/' + id, { method: 'PUT', body: bytes })
      if (!response.ok) throw new APDSMediaError('APDS block storage unavailable')
    }
  }
  const files = apdsOrigin ? createAndFS({ store: apdsStore }) : historicalFiles
  const blockFiles = apdsOrigin ? createAndFS({ store: {
    ...apdsStore,
    get: async id => await apdsStore.get(id) ?? await store.get(id)
  } }) : historicalFiles
  const media = new Map()
  const authorUploads = new Map()

  for (const entry of await fs.readdir(mediaDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    try {
      const row = JSON.parse(await fs.readFile(`${mediaDir}/${entry.name}`, 'utf8'))
      if (
        validHash(row.andfs) && PUBLIC_MIME.has(row.mime) &&
        Number.isSafeInteger(row.media_size) && row.media_size > 0 &&
        SIGNATURE_HASH.test(row.author || '')
      ) {
        media.set(row.andfs, row)
      }
    } catch (error) {
      console.warn('Skipping invalid media metadata', entry.name, error)
    }
  }

  const readMetadata = async id => {
    if (apdsOrigin) {
      const response = await requestAPDS('/andfs/media/' + id)
      if (response.ok) return { meta: await response.json(), source: files }
    }
    return { meta: media.get(id), source: historicalFiles }
  }

  const writeMetadata = async (row) => {
    if (apdsOrigin) {
      const response = await requestAPDS('/andfs/media/' + row.andfs, {
        method: 'PUT', body: JSON.stringify(row)
      })
      if (!response.ok) throw new APDSMediaError('APDS media metadata storage unavailable')
      return response.json()
    }
    const path = `${mediaDir}/${row.andfs}.json`
    const temp = `${path}.${crypto.randomUUID()}.tmp`
    try {
      await fs.writeFile(temp, JSON.stringify(row))
      await fs.rename(temp, path)
    } finally {
      await fs.unlink(temp).catch(() => {})
    }
    media.set(row.andfs, row)
    return row
  }

  const authorize = async (request) => {
    const signature = request.headers.get('X-ANProto-Signature')
    const content = request.headers.get('X-ANProto-Content')
    if (!signature || signature.length !== 208 || !content || content.length > 8192) throw new Error('Missing upload authorization')
    const author = signature.slice(0, 44)
    if (!SIGNATURE_HASH.test(author)) throw new Error('Invalid signer')
    let opened
    try {
      opened = await an.open(signature)
    } catch {
      throw new Error('Invalid ANProto signature')
    }
    if (!/^\d{13}[A-Za-z0-9+/]{43}=$/.test(opened)) throw new Error('Invalid signed upload authorization')
    const timestamp = Number(opened.slice(0, 13))
    if (Math.abs(Date.now() - timestamp) > 300000 || await an.hash(content) !== opened.slice(13)) {
      throw new Error('Upload authorization is invalid or expired')
    }
    let meta
    try {
      meta = JSON.parse(content)
    } catch {
      throw new Error('Invalid upload authorization JSON')
    }
    if (
      meta.action !== 'andfs-upload-v1' || !validHash(meta.andfs) ||
      !PUBLIC_MIME.has(meta.mime) || !Number.isSafeInteger(meta.media_size) ||
      meta.media_size < 1 || meta.media_size > maxMediaBytes ||
      (meta.reply !== undefined && !SIGNATURE_HASH.test(meta.reply)) ||
      (meta.replyto !== undefined && !SIGNATURE_HASH.test(meta.replyto)) ||
      ((meta.reply === undefined) !== (meta.replyto === undefined))
    ) throw new Error(`Unsupported media or size; maximum is ${Math.floor(maxMediaBytes / 1024 / 1024)} MiB`)
    return { author, meta }
  }

  const upload = async (request) => {
    try {
      const { author, meta } = await authorize(request)
      const current = apdsOrigin ? await (await requestAPDS('/andfs/media')).json() : [...media.values()]
      const previous = current.find(row => row.andfs === meta.andfs)
      if (previous) {
        if (previous.media_size !== meta.media_size || previous.mime !== meta.mime) throw new Error('Manifest metadata does not match the existing upload')
      }
      const now = Date.now()
      const recent = (authorUploads.get(author) || []).filter((time) => now - time < 3600000)
      if (!previous && recent.length >= maxUploadsPerHour) throw new Error('Media upload rate limit reached')
      const used = current.reduce((sum, item) => sum + item.media_size, 0)
      if (!previous && used + meta.media_size > quotaBytes) throw new Error('Media storage quota reached')
      const declaredLengthHeader = request.headers.get('content-length')
      const declaredLength = declaredLengthHeader === null ? null : Number(declaredLengthHeader)
      if (declaredLength !== null && (!Number.isSafeInteger(declaredLength) || declaredLength !== meta.media_size)) {
        throw new Error('Upload size does not match its authorization')
      }
      const bytes = await readLimited(request.body, meta.media_size)
      if (bytes.length !== meta.media_size) throw new Error('Incomplete media upload')
      const staging = createAndFS({ store: memoryStore() })
      const staged = await staging.add(bytes)
      if (staged.manifestHash !== meta.andfs) throw new Error('Media bytes do not match the signed AndFS manifest')
      // Store every verified block before committing the URL metadata.
      const saved = previous || { andfs: meta.andfs, mime: meta.mime, media_size: meta.media_size, author }
      await files.add(bytes)
      const committed = await writeMetadata(saved)
      if (!previous) authorUploads.set(author, [...recent, now])
      return json(committed, previous ? 200 : 201)
    } catch (error) {
      return json({ error: error.message || 'Media upload failed' }, error instanceof APDSMediaError ? 503 : 400)
    }
  }

  // Legacy APDS profile photos: 44-character blob hashes whose bytes live on
  // the APDS relay, not in the AndFS store. Served from disk when present;
  // otherwise fetched once from the relay, verified (SHA-256 of the data-URL
  // string must equal the hash, exactly as APDS clients verify), decoded to
  // raw image bytes, and cached. Only images are stored or served.
  const legacyFetching = new Map()
  const legacyMissing = new Map()
  const legacyFile = hash => `${legacyDir}/${toBase64Url(hash)}.bin`
  const legacyTotalBytes = async () => {
    let total = 0
    for (const entry of await fs.readdir(legacyDir, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile()) continue
      total += (await fs.stat(`${legacyDir}/${entry.name}`).catch(() => ({ size: 0 }))).size
    }
    return total
  }
  const fetchLegacy = hash => {
    const missingAt = legacyMissing.get(hash)
    if (missingAt && Date.now() - missingAt < 60000) return Promise.resolve(null)
    if (legacyFetching.has(hash)) return legacyFetching.get(hash)
    const pending = (async () => {
      if (!legacyUpstream) return null
      let response
      try {
        response = await fetchImpl(legacyUpstream.replace(/\/$/, '') + '/' + hash,
          { signal: AbortSignal.timeout(10000), redirect: 'error' })
      } catch {
        return null
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {})
        return null
      }
      const encoded = await readLimited(response.body, legacyMaxBytes).catch(() => null)
      if (!encoded) return null
      if (createHash('sha256').update(encoded).digest('base64') !== hash) return null
      const match = LEGACY_DATA_URL.exec(new TextDecoder().decode(encoded))
      if (!match) return null
      let raw
      try { raw = Buffer.from(match[2], 'base64') } catch { return null }
      if (!sniffImageType(raw)) return null
      try {
        if ((await legacyTotalBytes()) + raw.length > legacyQuotaBytes) return null
        const temp = `${legacyFile(hash)}.${crypto.randomUUID()}.tmp`
        try {
          await fs.writeFile(temp, raw)
          await fs.rename(temp, legacyFile(hash))
        } finally {
          await fs.unlink(temp).catch(() => {})
        }
      } catch {
        return null
      }
      return raw
    })()
    legacyFetching.set(hash, pending)
    pending.then(
      bytes => {
        if (!bytes) legacyMissing.set(hash, Date.now())
        else legacyMissing.delete(hash)
      },
      () => legacyMissing.set(hash, Date.now())
    ).finally(() => legacyFetching.delete(hash))
    return pending
  }
  const legacyResponse = async (request, hash) => {
    let bytes = await fs.readFile(legacyFile(hash)).catch(() => null)
    if (!bytes) bytes = await fetchLegacy(hash)
    if (!bytes) return new Response(null, { status: 404, headers: unavailableHeaders })
    const mime = sniffImageType(bytes)
    if (!mime) return new Response(null, { status: 404, headers: unavailableHeaders })
    const headers = new Headers({ ...publicHeaders, 'content-type': mime, 'content-length': String(bytes.length) })
    return new Response(request.method === 'HEAD' ? null : bytes, { headers })
  }

  const unavailableHeaders = { ...publicHeaders, 'cache-control': 'no-store' }

  const blockResponse = async (request, id) => {
    if (!validHash(id)) return json({ error: 'Invalid AndFS hash' }, 400)
    try {
      const bytes = await blockFiles.getBlock(id, { maxBytes: MAX_MANIFEST })
      const headers = new Headers({ ...publicHeaders, 'content-type': 'application/octet-stream', 'content-length': String(bytes.length) })
      return new Response(request.method === 'HEAD' ? null : bytes, { headers })
    } catch {
      return new Response(null, { status: 404, headers: unavailableHeaders })
    }
  }

  const mediaResponse = async (request, id) => {
    if (!validHash(id)) return json({ error: 'Invalid AndFS hash' }, 400)
    try {
      const { meta, source } = await readMetadata(id)
      if (!meta) return new Response(null, { status: 404, headers: unavailableHeaders })
      const manifest = await source.manifest(id)
      if (manifest.size !== meta.media_size) throw new Error('Stored media size does not match its manifest')
      let range
      try {
        range = byteRange(request.headers.get('range'), manifest.size)
      } catch {
        return new Response(null, { status: 416, headers: { ...publicHeaders, 'content-range': `bytes */${manifest.size}` } })
      }
      const headers = new Headers({
        ...publicHeaders,
        'content-type': meta.mime,
        'content-length': String(range.end - range.start),
        'accept-ranges': 'bytes'
      })
      if (range.status === 206) headers.set('content-range', `bytes ${range.start}-${range.end - 1}/${manifest.size}`)
      return new Response(request.method === 'HEAD' ? null : source.read(id, range), { status: range.status, headers })
    } catch {
      return new Response(null, { status: 502, headers: unavailableHeaders })
    }
  }

  // Serialize quota/rate checks and commits, including concurrent duplicate retries.
  let uploads = Promise.resolve()
  const enqueueUpload = (request) => {
    const result = uploads.then(() => upload(request))
    uploads = result.catch(() => {})
    return result
  }

  return {
    async handleRequest(request) {
      const url = new URL(request.url)
      if (url.pathname === '/api/media') {
        const uploadHeaders = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'X-ANProto-Content, X-ANProto-Signature, Content-Type' }
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: uploadHeaders })
        if (request.method === 'POST') {
          const response = await enqueueUpload(request)
          for (const [key, value] of Object.entries(uploadHeaders)) response.headers.set(key, value)
          return response
        }
      }
      // Legacy APDS blobs: 44-character hashes. Anything else under /blobs/
      // falls through to the AndFS match below and the other handlers
      // (notably anblob:v1: ids).
      const legacyMatch = /^\/blobs\/([^/]+)$/.exec(url.pathname)
      if (legacyMatch && ['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        let hash = null
        try { hash = decodeURIComponent(legacyMatch[1]) } catch {}
        if (hash && BLOB_HASH.test(hash)) {
          if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: publicHeaders })
          return await legacyResponse(request, hash)
        }
      }
      const match = /^\/(blobs|media)\/([A-Za-z0-9_-]{43})$/.exec(url.pathname)
      if (match && request.method === 'OPTIONS') return new Response(null, { status: 204, headers: publicHeaders })
      if (match && ['GET', 'HEAD'].includes(request.method)) {
        return match[1] === 'blobs'
          ? await blockResponse(request, match[2])
          : await mediaResponse(request, match[2])
      }
      return null
    }
  }
}
