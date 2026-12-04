import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { once } from 'node:events'
import { runInNewContext } from 'node:vm'
import { an } from '../vendor/anproto/an.js'
import { yaml } from '../vendor/apds/yaml.js'
import { createNotificationsService } from '../notifications_server.js'
import { launchAPDS } from './fixtures/apds.mjs'
import { createAndFS } from '../vendor/andfs/andfs.js'
import { memoryStore } from '../vendor/andfs/stores.js'
import { createAndFSMediaClient, readAndFSMedia } from '../client/andfs.js'

const repository = resolve(import.meta.dirname, '..')
const fixture = async ({ withAPDS = true } = {}) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiredove-server-'))
  const data = join(root, 'private-state')
  await fs.mkdir(data)
  for (const name of ['index.html', 'client/test.js', 'dist/app-v1/app-embed.js', 'style.css']) {
    await fs.mkdir(resolve(root, name, '..'), { recursive: true })
    await fs.writeFile(join(root, name), name.endsWith('.html') ? '<!doctype html><title>Wiredove</title>' : '/* fixture */')
  }
  const apds = withAPDS ? await launchAPDS(join(root, 'apds')) : null
  const env = { ...process.env, APDS_ORIGIN: apds?.origin, HOST: '127.0.0.1', PORT: '0', DATA_DIR: data, VAPID_CONFIG_PATH: join(data, 'vapid.json') }
  return { root, data, env, async close() { await apds?.stop(); await fs.rm(root, { recursive: true, force: true }) } }
}

async function start(f, runtime = 'node') {
  const executable = runtime === 'node' ? process.execPath : process.env.DENO_EXECUTABLE || 'deno'
  const args = runtime === 'node' ? [join(repository, 'serve-node.js')] : ['run', ...(process.env.DENO_NODE_MODULES === 'manual' ? ['--node-modules-dir=manual'] : []), ...(process.env.DENO_CACHED_ONLY === '1' ? ['--cached-only'] : []), '--allow-net', '--allow-read', '--allow-write', '--allow-env', join(repository, 'serve.js')]
  const child = spawn(executable, args, { cwd: f.root, env: f.env, stdio: ['ignore', 'pipe', 'pipe'] })
  let logs = ''
  const origin = await new Promise((resolveOrigin, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(Error('Server startup timed out: ' + logs)) }, 30000)
    const read = bytes => {
      logs += bytes
      const match = /127\.0\.0\.1:(\d+)/.exec(logs)
      if (match) { clearTimeout(timer); resolveOrigin(`http://127.0.0.1:${match[1]}`) }
    }
    child.stdout.on('data', read); child.stderr.on('data', read)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => { clearTimeout(timer); reject(Error(`Server exited ${code}: ${logs}`)) })
  })
  return { origin, async stop() {
    const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited
  } }
}

test('Workspace Git gateway sends legacy page links to Wiredove and forwards status', async () => {
  const f = await fixture()
  const upstream = createServer((req, res) => {
    if (req.url !== '/sync/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ path: req.url, method: req.method, range: req.headers.range }))
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ selection: { repoId: 'a'.repeat(43) + '=' } }))
  })
  const listening = once(upstream, 'listening')
  upstream.listen(0, '127.0.0.1')
  await listening
  let server
  try {
    f.env.WORKSPACE_GIT_UPSTREAM = 'http://127.0.0.1:' + upstream.address().port
    server = await start(f)
    const hash = 'a'.repeat(40)
    const cases = [
      ['/git', '#workspace/'],
      ['/tree/sub?rev=main', '#workspace/git/' + 'a'.repeat(43) + '/tree/sub?rev=main'],
      ['/git/demo/tree/sub?rev=main', '#workspace/git/demo/tree/sub?rev=main'],
      ['/git/demo/commit/' + hash + '/diff/file%20name', '#workspace/git/demo/diff/file%20name?rev=' + hash],
      ['/git/demo/compare/feature%2Fx...main?diff=file%20name', '#workspace/git/demo/compare/file%20name?base=feature%2Fx&head=main'],
    ]
    for (const [path, target] of cases) {
      const response = await fetch(server.origin + path, { redirect: 'manual' })
      assert.equal(response.status, 307)
      assert.equal(response.headers.get('location'), '/' + target)
    }
    assert.deepEqual(await (await fetch(server.origin + '/sync/status')).json(), { selection: { repoId: 'a'.repeat(43) + '=' } })
    assert.equal((await fetch(server.origin + '/sync/status', { method: 'POST' })).status, 405)
    const id = 'a'.repeat(43)
    for (const route of ['/gossip/poll', '/gossip/poll?since=0', '/gossip/heads', '/posts/' + id, '/blocks/' + id, '/profiles?author=test']) {
      assert.deepEqual(await (await fetch(server.origin + route)).json(), { path: route, method: 'GET' })
    }
    const media = '/media/' + id + '/' + id
    assert.deepEqual(await (await fetch(server.origin + media, { headers: { range: 'bytes=0-5' } })).json(),
      { path: media, method: 'GET', range: 'bytes=0-5' })
    for (const [route, method] of [['/gossip', 'POST'], ['/uploads/' + id + '/' + id, 'PUT']]) {
      assert.deepEqual(await (await fetch(server.origin + route, { method, body: 'fixture' })).json(), { path: route, method })
      assert.equal((await fetch(server.origin + route)).status, 405)
    }
  } finally {
    await server?.stop()
    await new Promise(resolve => upstream.close(resolve))
    await f.close()
  }
})

test('Node HTTP routes, signatures, media, notifications and disk restart', async t => {
  const f = await fixture()
  let server
  const key = await an.gen()
  const content = await yaml.create({ name: 'Ev fixture', links: ['https://example.test'] }, 'Original body — unchanged')
  const signature = await an.sign(await an.hash(content), key)
  const record = { id: await an.hash(signature), signature, content }
  const upstream = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(req.url.startsWith('/gossip/poll') ? JSON.stringify({ messages: [content, signature], nextSince: 123 }) : JSON.stringify([key.slice(0, 44)]))
  })
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening')
  f.env.FEED_ROWS_UPSTREAM = `http://127.0.0.1:${upstream.address().port}`
  try {
    server = await start(f)
    const get = (path, init) => fetch(server.origin + path, init)
    await t.test('static MIME, HEAD, conditional reads, ranges, CORS and private paths', async () => {
      const response = await get('/')
      assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /text\/html/)
      const text = await response.text()
      const head = await get('/', { method: 'HEAD' })
      assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(text))); assert.equal(await head.text(), '')
      assert.equal((await get('/', { headers: { 'if-none-match': response.headers.get('etag') } })).status, 304)
      const partial = await get('/', { headers: { range: 'bytes=0-3' } }); assert.equal(partial.status, 206); assert.equal(await partial.text(), text.slice(0, 4))
      assert.equal((await get('/', { headers: { range: 'bytes=99999-' } })).status, 416)
      for (const path of ['/client/test.js', '/dist/app-v1/app-embed.js', '/style.css']) assert.equal((await get(path)).headers.get('access-control-allow-origin'), '*')
      await fs.symlink(f.env.VAPID_CONFIG_PATH, join(f.root, 'leaked.json'))
      for (const path of ['/config.json', '/private-state/vapid.json', '/leaked.json', '/.git/config', '/%2egit/config', '/data%2Fsubscriptions.json', '/node_modules/web-push/package.json', '/missing']) assert.equal((await get(path)).status, 404, path)
      assert.equal((await get('/%ZZ')).status, 400)
      assert.equal((await get('/', { method: 'POST' })).status, 405)
    })
    await t.test('verified archive preserves exact bytes and rejects changed content', async () => {
      const post = value => get('/api/application', { method: 'POST', body: JSON.stringify(value) })
      assert.equal((await post({ ...record, content: 'changed' })).status, 400)
      assert.equal((await post(record)).status, 200); assert.equal((await post(record)).status, 200)
      assert.deepEqual((await (await get('/api/application')).json()).records, [record])
      const tooLarge = await get('/api/application', { method: 'POST', body: 'x'.repeat(2 * 1024 * 1024 + 1) })
      assert.equal(tooLarge.status, 413)
      const streamed = await get('/api/application', { method: 'POST', duplex: 'half', body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); c.close() } }) })
      assert.equal(streamed.status, 413)
      // An actual interrupted client must not persist partial JSON or poison
      // the next connection; no public transport is involved.
      const aborted = httpRequest(server.origin + '/api/application', { method: 'POST', headers: { 'content-length': '100' } })
      aborted.on('error', () => {})
      const closed = once(aborted, 'close').catch(() => {})
      aborted.write('{'); aborted.destroy(); await closed
      assert.deepEqual((await (await get('/api/application')).json()).records, [record])
    })
    let attachment, original
    await t.test('signed media upload, verified download, range, HEAD and invalid upload', async () => {
      original = Uint8Array.from({ length: 300000 }, (_, i) => i % 251)
      const client = createAndFSMediaClient({ files: createAndFS({ store: memoryStore() }), origin: () => server.origin, fetchImpl: (url, init) => fetch(new URL(url, server.origin), init), signPayload: async value => an.sign(await an.hash(value), key) })
      attachment = await client.upload(new File([original], 'fixture.png', { type: 'image/png' }))
      assert.deepEqual(await readAndFSMedia(attachment, { store: memoryStore(), baseURL: server.origin, fetchImpl: fetch }), original)
      const range = await get('/media/' + attachment.andfs, { headers: { range: 'bytes=262130-262170' } })
      assert.equal(range.status, 206); assert.deepEqual(new Uint8Array(await range.arrayBuffer()), original.slice(262130, 262171))
      assert.equal((await get('/media/' + attachment.andfs, { method: 'HEAD' })).headers.get('content-length'), String(original.length))
      assert.equal((await get('/api/media', { method: 'POST', body: original })).status, 400)
    })
    const blobID = 'anblob:v1:raw:sha256:legacy-fixture'
    await t.test('historical blob PUT/GET/HEAD and invalid IDs', async () => {
      const path = '/blobs/' + encodeURIComponent(blobID)
      assert.equal((await get(path, { method: 'PUT', body: 'historical bytes' })).status, 204)
      const response = await get(path); assert.equal(await response.text(), 'historical bytes'); assert.equal(response.headers.get('access-control-allow-origin'), '*')
      assert.equal((await get(path, { method: 'HEAD' })).headers.get('content-length'), '16')
      assert.equal((await get('/blobs/invalid')).status, 400)
      assert.equal((await get(path, { method: 'POST' })).status, 405)
    })
    const publicKey = (await (await get('/vapid-public-key')).json()).key
    const configBytes = await fs.readFile(f.env.VAPID_CONFIG_PATH)
    await t.test('subscription persistence, feed rows and no-recipient push', async () => {
      const subscription = { endpoint: 'https://example.invalid/disposable', keys: { p256dh: 'fixture', auth: 'fixture' } }
      for (let i = 0; i < 2; i++) assert.equal((await get('/subscribe', { method: 'POST', body: JSON.stringify(subscription) })).status, 200)
      assert.equal(JSON.parse(await fs.readFile(join(f.data, 'subscriptions.json'), 'utf8')).length, 1)
      assert.equal((await get('/unsubscribe', { method: 'POST', body: JSON.stringify(subscription) })).status, 200)
      assert.deepEqual(await (await get('/push-now', { method: 'POST', body: JSON.stringify({ hash: record.id, text: content }) })).json(), { sent: false, reason: 'no subscriptions' })
      for (const path of ['/feed-rows/home', '/feed-rows/author/' + encodeURIComponent(key.slice(0, 44)), '/feed-rows/alias/test']) {
        const data = await (await get(path)).json()
        assert.equal(data.rows[0].hash, record.id); assert.equal(data.rows[0].preview, 'Original body — unchanged'); assert.equal(data.nextSince, 123)
      }
    })
    await server.stop(); server = null
    // Deno is optional for Node-only installs; CI explicitly enables parity.
    const runtimes = process.env.TEST_DENO_PARITY === '1' ? ['deno', 'node'] : ['node']
    const expectedRecords = [record]
    for (const runtime of runtimes) {
      await t.test(`${runtime} restart reads identical keys, archive, media and legacy blobs`, async () => {
        server = await start(f, runtime)
        assert.equal((await (await get('/vapid-public-key')).json()).key, publicKey)
        assert.deepEqual(await fs.readFile(f.env.VAPID_CONFIG_PATH), configBytes)
        assert.deepEqual((await (await get('/api/application')).json()).records, expectedRecords)
        assert.deepEqual(new Uint8Array(await (await get('/media/' + attachment.andfs)).arrayBuffer()), original)
        assert.equal(await (await get('/blobs/' + encodeURIComponent(blobID))).text(), 'historical bytes')
        assert.deepEqual(JSON.parse(await fs.readFile(join(f.data, 'state.json'), 'utf8')), { lastSeenId: record.id })
        if (runtime === 'deno') {
          const content = await yaml.create({ name: 'Deno fixture' }, 'Written through the Deno listener')
          const signature = await an.sign(await an.hash(content), key)
          const next = { id: await an.hash(signature), signature, content }
          assert.equal((await get('/api/application', { method: 'POST', body: JSON.stringify(next) })).status, 200)
          expectedRecords.push(next)
          assert.equal((await get('/blobs/' + encodeURIComponent(blobID), { method: 'PUT', body: 'historical bytes' })).status, 204)
        }
        await server.stop(); server = null
      })
    }
  } finally {
    await server?.stop(); await new Promise(resolve => upstream.close(resolve)); await f.close()
  }
})

test('push payload and expired subscription pruning use injected delivery only', async () => {
  const f = await fixture({ withAPDS: false }), sent = []
  try {
    const webpush = {
      generateVAPIDKeys: () => ({ publicKey: 'fixture-public', privateKey: 'fixture-private' }), setVapidDetails() {},
      async sendNotification(subscription, payload) { sent.push(JSON.parse(payload)); const error = Error('expired'); error.statusCode = 410; throw error },
    }
    const service = await createNotificationsService({ dataDir: f.data, subsFile: join(f.data, 'subscriptions.json'), stateFile: join(f.data, 'state.json'), configFile: f.env.VAPID_CONFIG_PATH, webpush })
    const request = (path, body) => service.handleRequest(new Request('http://local' + path, { method: 'POST', body: JSON.stringify(body) }))
    await request('/subscribe', { endpoint: 'https://example.invalid/expired', keys: { p256dh: 'fixture', auth: 'fixture' } })
    await request('/push-now', { hash: 'fixture', text: await yaml.create({ name: 'Fixture' }, 'A message') })
    assert.equal(sent[0].title, 'Fixture'); assert.equal(sent[0].body, 'A message')
    assert.deepEqual(JSON.parse(await fs.readFile(join(f.data, 'subscriptions.json'), 'utf8')), [])
    await fs.writeFile(f.env.VAPID_CONFIG_PATH, '{invalid')
    await assert.rejects(createNotificationsService({ dataDir: f.data, configFile: f.env.VAPID_CONFIG_PATH, webpush }))
    assert.equal(await fs.readFile(f.env.VAPID_CONFIG_PATH, 'utf8'), '{invalid')
  } finally { await f.close() }
})

test('preview alerts include fresh replies and media, suppress old posts and replays across restarts', async () => {
  const f = await fixture({ withAPDS: false })
  const sent = []
  const options = {
    dataDir: f.data, subsFile: join(f.data, 'subscriptions.json'), configFile: f.env.VAPID_CONFIG_PATH,
    webpush: {
      generateVAPIDKeys: () => ({ publicKey: 'fixture', privateKey: 'fixture' }), setVapidDetails() {},
      async sendNotification(sub, bytes, options) { sent.push({ post: JSON.parse(bytes), ttl: options.TTL, endpoint: sub.endpoint }) },
    },
  }
  try {
    const service = await createNotificationsService(options)
    const register = path => service.handleRequest(new Request('https://local' + path, {
      method: 'POST', body: JSON.stringify({ endpoint: 'https://example.invalid' + path, keys: { auth: 'fixture', p256dh: 'fixture' } }),
    }))
    await register('/subscribe')
    await register('/api/notifications/subscribe')
    const key = await an.gen()
    async function sign(metadata, body, age) {
      const content = await yaml.create(metadata, body)
      const message = String(Date.now() - age) + await an.hash(content)
      const signed = nacl.sign(new TextEncoder().encode(message), Buffer.from(key.slice(44), 'base64'))
      const signature = key.slice(0, 44) + Buffer.from(signed).toString('base64')
      return { id: await an.hash(signature), signature, content }
    }
    const avatar = 'a'.repeat(43)
    const reply = await sign({ reply: 'parent', name: 'Named author', image: '/#' + avatar }, 'A reply', 1000)
    const media = await sign({ media_url: '/#fixture', image: 'https://example.invalid/tracker.png' }, '', 1000)
    await service.confirmPost(await sign({}, 'Late arrival', 300001))
    await service.confirmPost(await sign({}, 'Future timestamp', -60000))
    await service.confirmPost({ ...reply, content: 'changed' })
    await Promise.all([service.confirmPost(reply), service.confirmPost(media), service.confirmPost(reply)])
    await (await createNotificationsService(options)).confirmPost(reply)
    assert.deepEqual(sent.map(item => item.post.hash).sort(), [reply.id, media.id].sort())
    assert.equal(sent.find(item => item.post.hash === reply.id).post.title, 'Named author')
    assert.deepEqual(sent.find(item => item.post.hash === reply.id).post.avatarPaths, ['/media/' + avatar])
    assert.equal(sent.find(item => item.post.hash === media.id).post.title, key.slice(0, 10))
    assert.deepEqual(sent.find(item => item.post.hash === media.id).post.avatarPaths, [])
    assert.ok(sent.every(item => item.ttl <= 300 && item.ttl > 0 && item.endpoint.endsWith('/api/notifications/subscribe')))
  } finally { await f.close() }
})

test('relay-fed notifications deliver fresh relay posts once, including content lookup', async () => {
  const f = await fixture({ withAPDS: false })
  const sent = []
  try {
    const key = await an.gen()
    async function sign(body) {
      const content = await yaml.create({ name: 'Relay fixture' }, body)
      const signature = await an.sign(await an.hash(content), key)
      return { id: await an.hash(signature), signature, content }
    }
    const inline = await sign('Inline relay post')
    const lookup = await sign('Lookup relay post')
    const lookupContentHash = await an.hash(lookup.content)
    const nextSince = Date.now()
    const service = await createNotificationsService({
      dataDir: f.data, subsFile: join(f.data, 'subscriptions.json'), configFile: f.env.VAPID_CONFIG_PATH,
      relayUrl: 'https://relay.example', relayPollOverlapMs: 60000,
      webpush: {
        generateVAPIDKeys: () => ({ publicKey: 'fixture', privateKey: 'fixture' }), setVapidDetails() {},
        async sendNotification(sub, bytes) { sent.push(JSON.parse(bytes).hash) },
      },
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(url)
        if (parsed.pathname === '/gossip/poll') {
          const since = Number(parsed.searchParams.get('since'))
          return Response.json(since >= nextSince
            ? { messages: [], nextSince }
            : { messages: [inline.content, inline.signature, lookup.signature], nextSince })
        }
        if (parsed.pathname === '/gossip' && init.body === lookupContentHash) {
          return Response.json({ messages: [lookup.content] })
        }
        return Response.json({ messages: [] })
      },
    })
    await service.handleRequest(new Request('https://local/api/notifications/subscribe', {
      method: 'POST', body: JSON.stringify({ endpoint: 'https://example.invalid/device', keys: { auth: 'fixture', p256dh: 'fixture' } }),
    }))
    assert.equal((await service.pollRelayOnce()).seen, 2)
    assert.deepEqual(sent.sort(), [inline.id, lookup.id].sort())
    await service.pollRelayOnce()
    assert.equal(sent.length, 2)
    const state = JSON.parse(await fs.readFile(join(f.data, 'notification-relay-state.json'), 'utf8'))
    assert.ok(Number.isSafeInteger(state.cursor))
  } finally { await f.close() }
})

test('relay polling retries still-fresh missing content after cursor advance and restart', async () => {
  const f = await fixture({ withAPDS: false })
  const delivered = []
  try {
    const key = await an.gen()
    const content = await yaml.create({ name: 'Relay author' }, 'Content arrived late')
    const hash = await an.hash(content)
    const signature = await an.sign(hash, key)
    const id = await an.hash(signature)
    const cursor = Date.now()
    let ready = false
    let lookups = 0
    const options = {
      dataDir: f.data, subsFile: join(f.data, 'subscriptions.json'), configFile: f.env.VAPID_CONFIG_PATH,
      relayUrl: 'https://relay.example', relayPollOverlapMs: 0,
      webpush: {
        generateVAPIDKeys: () => ({ publicKey: 'fixture', privateKey: 'fixture' }), setVapidDetails() {},
        async sendNotification(sub, bytes) { delivered.push(JSON.parse(bytes).hash) },
      },
      fetchImpl: async (url, init = {}) => {
        const { pathname, searchParams } = new URL(url)
        if (pathname === '/gossip/poll') {
          return Response.json({
            messages: Number(searchParams.get('since')) < cursor ? [signature, signature] : [], nextSince: cursor,
          })
        }
        assert.equal(pathname, '/gossip')
        assert.equal(init.body, hash)
        lookups++
        return Response.json({ messages: ready ? [content] : [] })
      },
    }
    const service = await createNotificationsService(options)
    await service.handleRequest(new Request('https://local/api/notifications/subscribe', {
      method: 'POST', body: JSON.stringify({ endpoint: 'https://example.invalid/device', keys: { auth: 'fixture', p256dh: 'fixture' } }),
    }))
    assert.equal((await service.pollRelayOnce()).seen, 0)
    assert.equal(lookups, 1)
    assert.deepEqual(delivered, [])
    assert.deepEqual(JSON.parse(await fs.readFile(join(f.data, 'notification-relay-state.json'), 'utf8')).pending, [signature])
    ready = true
    const restarted = await createNotificationsService(options)
    assert.equal((await restarted.pollRelayOnce()).seen, 1)
    assert.deepEqual(delivered, [id])
    assert.equal((await restarted.pollRelayOnce()).seen, 0)
    assert.equal(lookups, 2)
    assert.deepEqual(delivered, [id])
  } finally { await f.close() }
})

test('app notification worker shows author avatar and background-syncs verified records', async () => {
  const listeners = new Map(), sent = [], requested = []
  const databases = new Map()
  const indexedDB = {
    open(name) {
      const request = {}
      queueMicrotask(() => {
        if (!databases.has(name)) {
          databases.set(name, new Map())
          request.result = { createObjectStore() {}, transaction: () => { throw Error('not ready') }, close() {} }
          request.onupgradeneeded?.()
        }
        const values = databases.get(name)
        request.result = {
          close() {},
          transaction() {
            const transaction = {}
            transaction.objectStore = () => ({
              get(key) {
                const getRequest = { result: values.get(key) }
                queueMicrotask(() => transaction.oncomplete?.())
                return getRequest
              },
              put(value, key) {
                values.set(key, value)
                const putRequest = { result: key }
                queueMicrotask(() => transaction.oncomplete?.())
                return putRequest
              },
            })
            return transaction
          },
        }
        request.onsuccess?.()
      })
      return request
    },
  }
  const key = await an.gen()
  const content = await yaml.create({ name: 'Named author' }, 'Background synced post')
  const signature = await an.sign(await an.hash(content), key)
  const hash = await an.hash(signature)
  const record = { id: hash, signature, content }
  const imagePath = '/media/' + 'b'.repeat(43)
  const badTypePath = '/media/' + 'c'.repeat(43)
  const legacyPath = '/blobs/' + 'd'.repeat(41) + '%2B%2F%3D'
  const workerSelf = {
    addEventListener: (name, listener) => listeners.set(name, listener),
    registration: { showNotification: (title, options) => sent.push({ title, icon: options.icon }) },
  }
  let recordFetchFails = false
  runInNewContext(await fs.readFile(new URL('../../anproto-app/public/post-notifications.js', import.meta.url), 'utf8'), {
    AbortSignal, URLSearchParams, TextEncoder, TextDecoder, atob, btoa, crypto, indexedDB,
    async fetch(path, options = {}) {
      requested.push(path)
      if (path.startsWith('/api/record-sync?recent=1')) return Response.json({ ids: [hash] })
      if (path.startsWith('/api/record-sync?')) {
        return recordFetchFails ? new Response(null, { status: 503 }) : Response.json({ records: [record] })
      }
      assert.equal(options.method, 'HEAD')
      assert.equal(options.redirect, 'error')
      return new Response(null, {
        status: path === imagePath || path === legacyPath || path === badTypePath ? 200 : 404,
        headers: { 'content-type': path === badTypePath ? 'text/html' : 'image/png' },
      })
    },
    self: workerSelf,
  })
  async function deliver(avatarPaths, expiresAt = Date.now() + 10000) {
    let work
    listeners.get('push')({ data: { json: () => ({ hash, title: 'Named author', expiresAt, avatarPaths }) }, waitUntil: promise => { work = promise } })
    await work
  }
  await deliver([imagePath])
  const stored = databases.get('wiredove-shadcn-preview-archive:verified-site-records-v1').get(hash)
  assert.equal(stored.id, record.id)
  assert.equal(stored.signature, record.signature)
  assert.equal(stored.content, record.content)
  await deliver([badTypePath, legacyPath])
  await deliver(['https://example.invalid/tracker.png', '//example.invalid/media/' + 'b'.repeat(43)])
  await deliver(['/media/' + 'e'.repeat(43)])
  await deliver([imagePath], Date.now() - 1)
  assert.deepEqual(requested.filter(path => !path.startsWith('/api/record-sync')),
    [imagePath, badTypePath, legacyPath, '/media/' + 'e'.repeat(43)])
  assert.deepEqual(sent, [imagePath, legacyPath, '/anproto-app-192.png?v=2', '/anproto-app-192.png?v=2']
    .map(icon => ({ title: 'Named author', icon })))
  let periodicWork
  listeners.get('periodicsync')({ tag: 'anproto-posts', waitUntil: promise => { periodicWork = promise } })
  await periodicWork

  const records = databases.get('wiredove-shadcn-preview-archive:verified-site-records-v1')
  records.delete(hash)
  const retry = () => {
    let work
    listeners.get('sync')({ tag: 'anproto-posts-retry', waitUntil: promise => { work = promise } })
    return work
  }
  recordFetchFails = true
  await assert.rejects(retry(), /Some records could not be synced yet/)
  assert.equal(records.has(hash), false)
  recordFetchFails = false
  await retry()
  assert.equal(records.get(hash).signature, signature)
})

test('archive and hosted gateway receipts trigger preview delivery for the exact post', async () => {
  const { createWiredoveHandler } = await import('../server/handler.js')
  const f = await fixture()
  const records = new Map()
  const upstream = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json')
    if (request.url === '/posts') {
      let text = ''
      for await (const chunk of request) text += chunk
      const record = JSON.parse(text)
      records.set(record.id, record)
      response.end(JSON.stringify({ id: record.id, status: 'published' }))
    } else {
      const id = new URL(request.url, 'http://fixture').searchParams.get('post')
      response.end(JSON.stringify(records.get(id)))
    }
  })
  try {
    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const messages = []
    const handler = await createWiredoveHandler({
      root: f.root, env: { ...f.env, WORKSPACE_GIT_UPSTREAM: 'http://127.0.0.1:' + upstream.address().port },
      notificationsOptions: { webpush: {
        generateVAPIDKeys: () => ({ publicKey: 'fixture', privateKey: 'fixture' }), setVapidDetails() {},
        async sendNotification(sub, payload) { messages.push(JSON.parse(payload).hash) },
      } },
    })
    const post = (path, value) => handler(new Request('http://fixture' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
    }))
    await post('/api/notifications/subscribe', { endpoint: 'https://example.invalid/device', keys: { auth: 'fixture', p256dh: 'fixture' } })
    const key = await an.gen()
    for (const path of ['/api/application', '/posts']) {
      const content = await yaml.create({}, 'Published via ' + path)
      const signature = await an.sign(await an.hash(content), key)
      const record = { id: await an.hash(signature), content, signature }
      assert.ok((await post(path, record)).ok)
      for (let attempt = 0; attempt < 100 && !messages.includes(record.id); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      assert.ok(messages.includes(record.id), path)
    }
    assert.equal(messages.length, 2)
  } finally { await new Promise(resolve => upstream.close(resolve)); await f.close() }
})
