// @ts-types="npm:@types/web-push@3.6.4"
import defaultWebpush from 'web-push'
import * as fs from 'node:fs/promises'
import { env } from 'node:process'
import { serverProtocol as apds } from './server/protocol.js'
import { andfsImageMetadata } from './client/andfs.js'

const notificationLifetimeMs = 300000
const maxPendingRelaySignatures = 128

const DEFAULTS = {
  dataDir: './data',
  subsFile: './data/subscriptions.json',
  stateFile: './data/state.json',
  configFile: './config.json',
  vapidSubject: 'mailto:ops@wiredove.net',
  pushIconUrl: 'https://wiredove.net/dovepurple_sm.png',
  feedRowsUpstream: 'https://pub.wiredove.net',
  relayUrl: 'https://pub.wiredove.net',
  // Relay-fed push is on by default so assistant posts notify subscribers
  // without a production env opt-in; NOTIFICATIONS_RELAY_POLL_MS=0 disables.
  relayPollIntervalMs: 5000,
  relayPollOverlapMs: 60000,
}

async function readJsonFile(path, fallback) {
  try {
    const raw = await fs.readFile(path, 'utf8')
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

async function writeJsonFile(path, value) {
  const raw = JSON.stringify(value, null, 2)
  const temporary = `${path}.${crypto.randomUUID()}.tmp`
  try { await fs.writeFile(temporary, raw, { mode: 0o600 }); await fs.rename(temporary, path) }
  finally { await fs.unlink(temporary).catch(() => {}) }
}

async function ensureVapidConfig(configPath, subject, webpush) {
  let config, missing = false
  try { config = JSON.parse(await fs.readFile(configPath, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error; missing = true }
  if (missing) {
    const keys = webpush.generateVAPIDKeys()
    const nextConfig = {
      vapidPublicKey: keys.publicKey,
      vapidPrivateKey: keys.privateKey,
      vapidSubject: subject,
    }
    await writeJsonFile(configPath, nextConfig)
    return nextConfig
  }

  if (!config.vapidPublicKey || !config.vapidPrivateKey) throw Error('VAPID config is missing keys; restore the existing keypair instead of rotating it')

  if (!config.vapidSubject) {
    config.vapidSubject = subject
    await writeJsonFile(configPath, config)
  }

  return config
}

function subscriptionId(endpoint) {
  return btoa(endpoint).replaceAll('=', '')
}

async function parsePostText(text) {
  if (!text || typeof text !== 'string') return {}

  const raw = text.trim()
  let yamlBlock = ''
  let bodyText = ''

  if (raw.startsWith('---')) {
    const lines = raw.split('\n')
    const endIndex = lines.indexOf('---', 1)
    if (endIndex !== -1) {
      yamlBlock = lines.slice(1, endIndex).join('\n')
      bodyText = lines.slice(endIndex + 1).join('\n')
    }
  }

  let name
  let yamlBody
  try {
    const parsed = await apds.parseYaml(raw)
    if (parsed && typeof parsed === 'object') {
      name = typeof parsed.name === 'string' ? parsed.name.trim() : undefined
      yamlBody = typeof parsed.body === 'string' ? parsed.body.trim() : undefined
    }
  } catch {
    if (yamlBlock) {
      try {
        const parsed = await apds.parseYaml(yamlBlock)
        if (parsed && typeof parsed === 'object') {
          name = typeof parsed.name === 'string' ? parsed.name.trim() : undefined
          yamlBody = typeof parsed.body === 'string' ? parsed.body.trim() : undefined
        }
      } catch {
        // Fall back to raw body if YAML parsing fails.
      }
    }
  }

  const body = bodyText.trim() || (yamlBody || '').trim()

  return {
    name: name || undefined,
    body: body || undefined,
  }
}

// Allow only hash-addressed photos served by the notification's own site.
function pushAvatarPaths(image) {
  if (typeof image !== 'string' || !image.trim()) return []
  const value = image.trim()
  if (/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    const hash = value.slice(0, 43).replaceAll('+', '-').replaceAll('/', '_')
    return ['/media/' + hash, '/blobs/' + encodeURIComponent(value)]
  }
  if (/^[A-Za-z0-9_-]{43}$/.test(value)) return ['/media/' + value]
  const meta = andfsImageMetadata(value, 'https://wiredove.net')
  return meta ? ['/media/' + meta.andfs] : []
}

function formatPushTitle(name, author) {
  const authorLabel = name || (author ? author.substring(0, 10) : 'Someone')
  return authorLabel
}

function formatPushBody(body) {
  if (body && body.trim()) return body.trim()
  return 'Tap to view the latest update'
}

function parseOpenedTimestamp(opened) {
  if (!opened || typeof opened !== 'string' || opened.length < 13) return 0
  const ts = Number.parseInt(opened.substring(0, 13), 10)
  return Number.isFinite(ts) ? ts : 0
}

function summarizeText(text, maxLen = 140) {
  if (!text || typeof text !== 'string') return ''
  const single = text.replace(/\s+/g, ' ').trim()
  if (single.length <= maxLen) return single
  return single.substring(0, maxLen) + '...'
}

async function extractFeedRows(messages, limit = 40) {
  if (!Array.isArray(messages) || !messages.length) return []
  const contentByHash = new Map()
  const rowsByHash = new Map()
  const replyCountByParent = new Map()

  for (const msg of messages) {
    if (typeof msg !== 'string' || !msg.length) continue
    const opened = await apds.open(msg)
    if (opened) {
      const hash = await apds.hash(msg)
      if (!hash) continue
      const ts = parseOpenedTimestamp(opened)
      const contentHash = opened.substring(13)
      rowsByHash.set(hash, {
        hash,
        ts,
        opened,
        author: msg.substring(0, 44),
        contentHash,
      })
      continue
    }
    const contentHash = await apds.hash(msg)
    if (!contentHash) continue
    try {
      const yaml = await apds.parseYaml(msg)
      if (!yaml || typeof yaml !== 'object') continue
      const replyParent = typeof yaml.replyHash === 'string' && yaml.replyHash.length === 44
        ? yaml.replyHash
        : (typeof yaml.reply === 'string' && yaml.reply.length === 44 ? yaml.reply : '')
      if (replyParent) {
        replyCountByParent.set(replyParent, (replyCountByParent.get(replyParent) || 0) + 1)
      }
      contentByHash.set(contentHash, {
        name: typeof yaml.name === 'string' ? yaml.name.trim() : '',
        preview: summarizeText(
          (typeof yaml.body === 'string' && yaml.body) ||
          (typeof yaml.bio === 'string' && yaml.bio) ||
          ''
        ),
        replyParent,
      })
    } catch {
      // Ignore invalid YAML content blobs.
    }
  }

  const rows = Array.from(rowsByHash.values()).map((row) => {
    const content = contentByHash.get(row.contentHash) || {}
    return {
      hash: row.hash,
      ts: row.ts,
      opened: row.opened,
      author: row.author,
      contentHash: row.contentHash,
      name: content.name || '',
      preview: content.preview || '',
      replyCount: replyCountByParent.get(row.hash) || 0,
    }
  })

  rows.sort((a, b) => b.ts - a.ts)
  return rows.slice(0, Math.max(1, Math.min(200, limit)))
}

async function fetchPollRows(upstreamBase, since, limit) {
  const upstream = new URL('/gossip/poll', upstreamBase)
  upstream.searchParams.set('since', String(since))
  const res = await fetch(upstream.toString(), { cache: 'no-store' })
  if (!res.ok) {
    throw new Error('upstream poll unavailable')
  }
  const data = await res.json()
  const messages = Array.isArray(data?.messages) ? data.messages : []
  const rows = await extractFeedRows(messages, limit)
  const nextSince = Number.isFinite(data?.nextSince) ? data.nextSince : since
  return { rows, nextSince }
}

async function toPushPayload(latest, pushIconUrl) {
  const record = latest && typeof latest === 'object' ? latest : null
  const hash = record && typeof record.hash === 'string' ? record.hash : ''
  const explicitUrl = record && typeof record.url === 'string' ? record.url : ''
  const targetUrl = explicitUrl || (hash ? `https://wiredove.net/#${hash}` : 'https://wiredove.net/')
  const rawText = record && typeof record.text === 'string' ? record.text : ''
  const parsed = rawText ? await parsePostText(rawText) : {}
  const bodyText = parsed.body || ''
  if (!bodyText.trim()) return null
  const title = formatPushTitle(parsed.name, record?.author)
  const body = formatPushBody(bodyText)
  return JSON.stringify({
    title,
    body,
    url: targetUrl,
    hash,
    icon: pushIconUrl,
    latest,
  })
}

export async function createNotificationsService({ webpush = defaultWebpush, ...options } = {}) {
  const settings = {
    dataDir: DEFAULTS.dataDir,
    subsFile: DEFAULTS.subsFile,
    stateFile: DEFAULTS.stateFile,
    configFile: env.VAPID_CONFIG_PATH ?? DEFAULTS.configFile,
    vapidSubject: env.VAPID_SUBJECT ?? DEFAULTS.vapidSubject,
    pushIconUrl: env.PUSH_ICON_URL ?? DEFAULTS.pushIconUrl,
    feedRowsUpstream: env.FEED_ROWS_UPSTREAM ?? DEFAULTS.feedRowsUpstream,
    relayUrl: env.NOTIFICATIONS_RELAY_URL ?? DEFAULTS.relayUrl,
    relayPollIntervalMs: env.NOTIFICATIONS_RELAY_POLL_MS ?? DEFAULTS.relayPollIntervalMs,
    relayPollOverlapMs: env.NOTIFICATIONS_RELAY_POLL_OVERLAP_MS,
    fetchImpl: fetch,
    ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)),
  }
  settings.relayUrl = settings.relayUrl || DEFAULTS.relayUrl
  settings.relayPollIntervalMs = Math.max(0, Number(settings.relayPollIntervalMs) || 0)
  settings.relayPollOverlapMs = Math.max(0, Number(settings.relayPollOverlapMs ?? DEFAULTS.relayPollOverlapMs) || 0)
  settings.relayStateFile = settings.relayStateFile || settings.dataDir + '/notification-relay-state.json'

  await fs.mkdir(settings.dataDir, { recursive: true })

  const config = await ensureVapidConfig(settings.configFile, settings.vapidSubject, webpush)
  webpush.setVapidDetails(
    config.vapidSubject,
    config.vapidPublicKey,
    config.vapidPrivateKey,
  )

  async function loadSubscriptions() {
    return await readJsonFile(settings.subsFile, [])
  }

  async function saveSubscriptions(subs) {
    await writeJsonFile(settings.subsFile, subs)
  }

  async function loadState() {
    return await readJsonFile(settings.stateFile, {})
  }

  async function saveState(state) {
    await writeJsonFile(settings.stateFile, state)
  }

  async function sendPayloadToSubscriptions(payload, preview = false, expiresAt = null) {
    const subs = await loadSubscriptions()
    if (subs.length === 0) {
      return { sent: false, reason: 'no subscriptions' }
    }

    const now = new Date().toISOString()
    const nextSubs = []

    for (const sub of subs) {
      if (Boolean(sub.preview) !== preview || (expiresAt && expiresAt <= Date.now())) {
        nextSubs.push(sub)
        continue
      }
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: sub.keys,
          },
          payload,
          expiresAt ? {
            TTL: Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)),
            urgency: 'high',
            topic: JSON.parse(payload).hash?.replaceAll('+', '-').replaceAll('/', '_').slice(0, 32),
          } : undefined,
        )
        nextSubs.push({ ...sub, lastNotifiedAt: now })
      } catch (err) {
        const status = err && typeof err === 'object' ? err.statusCode : undefined
        if (status === 404 || status === 410) {
          console.warn(`Removing expired subscription: ${sub.id}`)
          continue
        }
        console.error(`Push failed for ${sub.id}`, err)
        nextSubs.push(sub)
      }
    }

    await saveSubscriptions(nextSubs)
    return { sent: true }
  }

  async function handleRequest(req) {
    const url = new URL(req.url)

    if (req.method === 'GET' && url.pathname === '/vapid-public-key') {
      return Response.json({ key: config.vapidPublicKey })
    }

    if (req.method === 'POST' && ['/subscribe', '/api/notifications/subscribe'].includes(url.pathname)) {
      const body = await req.json().catch(() => null)
      if (!body || typeof body !== 'object') {
        return Response.json({ error: 'invalid subscription' }, { status: 400 })
      }

      const sub = body
      if (!sub.endpoint || !sub.keys?.p256dh || !sub.keys?.auth) {
        return Response.json({ error: 'missing fields' }, { status: 400 })
      }

      const subs = await loadSubscriptions()
      const id = subscriptionId(sub.endpoint)
      const existing = subs.find((item) => item.id === id)
      if (!existing) {
        subs.push({
          id,
          ...(url.pathname.startsWith('/api/') ? { preview: true } : {}),
          endpoint: sub.endpoint,
          keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
          createdAt: new Date().toISOString(),
        })
        await saveSubscriptions(subs)
      } else {
        existing.keys = { p256dh: sub.keys.p256dh, auth: sub.keys.auth }
        existing.preview = url.pathname.startsWith('/api/')
        await saveSubscriptions(subs)
      }

      return new Response('ok', { status: 200 })
    }

    if (req.method === 'POST' && ['/unsubscribe', '/api/notifications/unsubscribe'].includes(url.pathname)) {
      const body = await req.json().catch(() => null)
      const endpoint = body?.endpoint
      if (!endpoint) {
        return Response.json({ error: 'missing endpoint' }, { status: 400 })
      }

      const subs = await loadSubscriptions()
      const id = subscriptionId(endpoint)
      const nextSubs = subs.filter((item) => item.id !== id)
      if (nextSubs.length !== subs.length) await saveSubscriptions(nextSubs)

      return new Response('ok', { status: 200 })
    }

    if (req.method === 'POST' && url.pathname === '/push-now') {
      const body = await req.json().catch(() => null)
      if (!body || typeof body !== 'object') {
        return Response.json({ error: 'invalid payload' }, { status: 400 })
      }
      const record = {
        hash: typeof body.hash === 'string' ? body.hash : undefined,
        author: typeof body.author === 'string' ? body.author : undefined,
        text: typeof body.text === 'string' ? body.text : undefined,
        url: typeof body.url === 'string' ? body.url : undefined,
      }

      const payload = await toPushPayload(record, settings.pushIconUrl)
      if (!payload) {
        return Response.json({ sent: false, reason: 'no content' })
      }

      if (record.hash) {
        await saveState({ lastSeenId: record.hash })
      }

      const sendResult = await sendPayloadToSubscriptions(payload)
      return Response.json({
        sent: sendResult.sent,
        reason: sendResult.reason,
      })
    }

    if (req.method === 'GET' && url.pathname === '/feed-rows/home') {
      const sinceRaw = url.searchParams.get('since') || '0'
      const limitRaw = url.searchParams.get('limit') || '40'
      const since = Number.parseInt(sinceRaw, 10)
      const limit = Number.parseInt(limitRaw, 10)
      const safeSince = Number.isFinite(since) && since > 0 ? since : 0
      const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 40
      try {
        const { rows, nextSince } = await fetchPollRows(settings.feedRowsUpstream, safeSince, safeLimit)
        return Response.json({ rows, nextSince })
      } catch (err) {
        console.error('feed rows fetch failed', err)
        return Response.json({ error: 'feed-rows-failed' }, { status: 500 })
      }
    }

    if (req.method === 'GET' && url.pathname.startsWith('/feed-rows/author/')) {
      const pubkey = decodeURIComponent(url.pathname.substring('/feed-rows/author/'.length))
      const sinceRaw = url.searchParams.get('since') || '0'
      const limitRaw = url.searchParams.get('limit') || '40'
      const since = Number.parseInt(sinceRaw, 10)
      const limit = Number.parseInt(limitRaw, 10)
      const safeSince = Number.isFinite(since) && since > 0 ? since : 0
      const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 40
      try {
        const { rows, nextSince } = await fetchPollRows(settings.feedRowsUpstream, safeSince, safeLimit * 4)
        const filtered = rows.filter((row) => row.author === pubkey).slice(0, safeLimit)
        return Response.json({ rows: filtered, nextSince })
      } catch (err) {
        console.error('author feed rows fetch failed', err)
        return Response.json({ error: 'feed-rows-author-failed' }, { status: 500 })
      }
    }

    if (req.method === 'GET' && url.pathname.startsWith('/feed-rows/alias/')) {
      const alias = decodeURIComponent(url.pathname.substring('/feed-rows/alias/'.length))
      const sinceRaw = url.searchParams.get('since') || '0'
      const limitRaw = url.searchParams.get('limit') || '40'
      const since = Number.parseInt(sinceRaw, 10)
      const limit = Number.parseInt(limitRaw, 10)
      const safeSince = Number.isFinite(since) && since > 0 ? since : 0
      const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 40
      try {
        const aliasUrl = new URL('/' + alias, settings.feedRowsUpstream)
        const aliasRes = await fetch(aliasUrl.toString(), { cache: 'no-store' })
        if (!aliasRes.ok) {
          return Response.json({ rows: [], nextSince: safeSince })
        }
        const aliasData = await aliasRes.json().catch(() => [])
        const authors = new Set(Array.isArray(aliasData) ? aliasData.filter((item) => typeof item === 'string') : [])
        if (!authors.size) {
          return Response.json({ rows: [], nextSince: safeSince })
        }
        const { rows, nextSince } = await fetchPollRows(settings.feedRowsUpstream, safeSince, safeLimit * 4)
        const filtered = rows.filter((row) => authors.has(row.author)).slice(0, safeLimit)
        return Response.json({ rows: filtered, nextSince })
      } catch (err) {
        console.error('alias feed rows fetch failed', err)
        return Response.json({ error: 'feed-rows-alias-failed' }, { status: 500 })
      }
    }

    return null
  }

  // Keep read/modify/write operations ordered within one server process. Run
  // only one runtime against these files at a time; this is not a process lock.
  let writes = Promise.resolve()
  function serialize(operation) {
    const result = writes.then(operation)
    writes = result.catch(() => {})
    return result
  }

  async function confirmPost({ id, signature, content }) {
    const opened = await apds.open(signature)
    if (!/^\d{13}/.test(opened) || opened.slice(13) !== await apds.hash(content) || id !== await apds.hash(signature)) return
    const timestamp = Number(opened.slice(0, 13))
    const expiresAt = timestamp + notificationLifetimeMs
    const post = await apds.parseYaml(content)
    const body = typeof post?.body === 'string' && post.body.trim() ? post.body
      : typeof post?.text === 'string' && post.text.trim() ? post.text : ''
    if (!post || post.edit || (!body && !post.media_url)) return
    return serialize(async () => {
      const now = Date.now()
      if (timestamp > now || expiresAt <= now) return
      const file = settings.dataDir + '/preview-notified.json'
      let entries
      try { entries = JSON.parse(await fs.readFile(file, 'utf8')) }
      catch (error) { if (error.code !== 'ENOENT') throw error; entries = {} }
      if (entries[id]) return
      entries = Object.fromEntries(Object.entries(entries).filter(([, expiry]) => expiry > now))
      entries[id] = expiresAt
      await writeJsonFile(file, entries)
      const payload = JSON.stringify({
        hash: id, author: signature.slice(0, 44), timestamp, expiresAt,
        title: summarizeText(typeof post.name === 'string' ? post.name : '', 60) || signature.slice(0, 10),
        body: summarizeText(body, 120) || 'Shared media',
        avatarPaths: pushAvatarPaths(post.image),
      })
      await sendPayloadToSubscriptions(payload, true, expiresAt)
    })
  }
  async function relayRequest(path, init = {}) {
    const url = new URL(path, settings.relayUrl)
    if (!['http:', 'https:'].includes(url.protocol)) throw Error('Notification relay URL must be HTTP or HTTPS')
    const response = await settings.fetchImpl(url, {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000), ...init,
    })
    if (!response.ok) throw Error('Notification relay returned HTTP ' + response.status)
    return response.json()
  }

  async function lookupRelayMessage(hash) {
    const data = await relayRequest('/gossip', {
      method: 'POST', headers: { 'content-type': 'text/plain' }, body: hash,
    })
    const messages = Array.isArray(data?.messages) ? data.messages : []
    for (const message of messages) {
      if (typeof message === 'string' && await apds.hash(message) === hash) return message
    }
    return undefined
  }

  async function recordsFromRelayMessages(messages, pending, lookedUp) {
    const contents = new Map()
    const signatures = new Map()
    const now = Date.now()
    for (const message of [...pending, ...messages]) {
      if (typeof message !== 'string' || !message || signatures.has(message)) continue
      const opened = await apds.open(message)
      if (/^\d{13}[A-Za-z0-9+/]{43}=$/.test(opened || '')) {
        const timestamp = Number(opened.slice(0, 13))
        if (timestamp <= now && timestamp + notificationLifetimeMs > now) {
          signatures.set(message, { contentHash: opened.slice(13), timestamp })
        }
      } else {
        contents.set(await apds.hash(message), message)
      }
    }
    // Resolve each missing hash at most once per poll, with bounded parallel I/O.
    const hashes = [...new Set([...signatures.values()].map(item => item.contentHash))]
      .filter(hash => !contents.has(hash) && !lookedUp.has(hash))
      .slice(0, Math.max(0, maxPendingRelaySignatures - lookedUp.size))
    for (let index = 0; index < hashes.length; index += 8) {
      await Promise.all(hashes.slice(index, index + 8).map(async hash => {
        lookedUp.set(hash, await lookupRelayMessage(hash))
      }))
    }
    const records = []
    const unresolved = []
    for (const [signature, { contentHash, timestamp }] of signatures) {
      const content = contents.get(contentHash) ?? lookedUp.get(contentHash)
      if (content === undefined) {
        unresolved.push({ signature, timestamp })
        continue
      }
      records.push({ id: await apds.hash(signature), signature, content })
    }
    // The signature can arrive pages or polls before its content, even outside
    // the overlap window. Keep only a bounded set of still-notifiable records.
    const nextPending = unresolved.sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, maxPendingRelaySignatures).map(item => item.signature)
    return { records, pending: nextPending }
  }

  let relayPoll = null
  async function pollRelayOnce() {
    if (relayPoll) return relayPoll
    relayPoll = (async () => {
      const state = await readJsonFile(settings.relayStateFile, {})
      let cursor = Number.isSafeInteger(state.cursor) && state.cursor > 0 ? state.cursor : Date.now() - notificationLifetimeMs
      let since = Math.max(0, cursor - settings.relayPollOverlapMs)
      let seen = 0
      const lookedUp = new Map()
      let pending = Array.isArray(state.pending) ? state.pending.slice(0, maxPendingRelaySignatures) : []
      for (let page = 0; page < 20; page++) {
        const data = await relayRequest('/gossip/poll?since=' + encodeURIComponent(since))
        const messages = Array.isArray(data?.messages) ? data.messages : []
        const nextSince = Number.isSafeInteger(data?.nextSince) ? data.nextSince : since
        const result = await recordsFromRelayMessages(messages, pending, lookedUp)
        const { records } = result
        pending = result.pending
        seen += records.length
        for (const record of records) await confirmPost(record)
        cursor = Math.max(cursor, nextSince)
        await writeJsonFile(settings.relayStateFile, { cursor, pending, updatedAt: new Date().toISOString() })
        if (!messages.length || nextSince <= since) break
        since = nextSince
      }
      return { cursor, seen }
    })()
    try { return await relayPoll }
    finally { relayPoll = null }
  }

  let relayTimer = null
  function stopRelayPolling() {
    if (relayTimer) clearInterval(relayTimer)
    relayTimer = null
  }
  function startRelayPolling(intervalMs = settings.relayPollIntervalMs) {
    const interval = Math.max(0, Number(intervalMs) || 0)
    if (!interval || relayTimer) return stopRelayPolling
    const poll = () => pollRelayOnce().catch(error => console.warn('Relay notification poll failed', error.message))
    void poll()
    relayTimer = setInterval(poll, interval)
    relayTimer.unref?.()
    return stopRelayPolling
  }

  return {
    config, confirmPost, pollRelayOnce, startRelayPolling, stopRelayPolling,
    handleRequest(request) {
      if (request.method !== 'POST') return handleRequest(request)
      return serialize(() => handleRequest(request))
    },
  }
}
