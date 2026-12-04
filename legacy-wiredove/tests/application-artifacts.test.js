import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
import { test as nodeTest } from 'node:test'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const test = globalThis.Deno?.test || nodeTest
const temporaryDirectory = () => globalThis.Deno ? Deno.makeTempDir() : fs.mkdtemp(join(tmpdir(), 'wiredove-test-'))
import { an } from '../vendor/anproto/an.js'
import { createApplicationBackend } from '../application_backend.js'
import { createArtifactSession } from '../client/runtime/artifact-session.js'
const assert = (condition, message = 'Assertion failed') => { if (!condition) throw Error(message) }
const rejects = async operation => { let rejected = false; try { await operation() } catch { rejected = true } assert(rejected, 'Expected rejection') }
const signed = async content => { const signature = await an.sign(await an.hash(content), await an.gen()); return { id: await an.hash(signature), signature, content } }
test('application archive verifies, deduplicates concurrent retries and survives restart', async () => {
  const dataDir = await temporaryDirectory()
  try {
    let backend = await createApplicationBackend({ dataDir })
    const record = await signed('signed archive fixture')
    const post = value => backend.handleRequest(new Request('http://local/api/application', { method: 'POST', body: JSON.stringify(value) }))
    assert((await post({ ...record, content: 'tampered' })).status === 400)
    assert((await post({ ...record, signature: 'invalid' })).status === 400)
    const responses = await Promise.all([post(record), post(record)])
    assert(responses.every(response => response.status === 200))
    backend = await createApplicationBackend({ dataDir })
    const page = await (await backend.handleRequest(new Request('http://local/api/application'))).json()
    assert(page.records.length === 1 && page.records[0].signature === record.signature)
    assert(page.scope === 'backend-archive' && page.cursor === 1 && !page.more)
  } finally { await fs.rm(dataDir, { recursive: true }) }
})
test('artifact retry preserves exact bytes across restart, blocks another signature and rejects corrupt reads', async () => {
  const keypair = await an.gen(), state = new Map(), blobs = new Map(), received = []
  const store = { get: key => state.get(key), set: (key, value) => state.set(key, structuredClone(value)) }
  const protocol = { keypair: () => keypair, pubkey: () => keypair.slice(0,44), get: key => blobs.get(key), put: (key,value) => blobs.set(key,value), make: async value => blobs.set(await an.hash(value),value), add: async signature => blobs.set(await an.hash(signature),signature), getHashLog: () => [], getOpenedLog: () => [], createYaml: (metadata,body) => JSON.stringify({ ...metadata, body }) }
  let available = false, failStorage = false
  const writes = [], attempts = []
  const fetchImpl = async (_url, options) => {
    if (options.method === 'POST') {
      assert(available, 'Archive must wait for the attachment transfer')
      const record = JSON.parse(options.body); writes.push(record)
      return Response.json({ id: record.id, saved: true })
    }
    return Response.json({ scope: 'backend-archive', records: received, cursor: received.length, more: false })
  }
  const create = () => createArtifactSession({ protocol, store: { ...store, set: (...args) => { if (failStorage) throw Error('disk full'); return store.set(...args) } }, endpoint: 'http://local/api/application', fetchImpl, beforeDeliver: record => {
    assert(state.get('outbox')?.[0].id === record.id && blobs.has(record.id))
    attempts.push(record.id)
    if (!available) throw Error('Attachment transfer unavailable')
  } })
  let session = create()
  failStorage = true
  await rejects(() => session.publish('must remain a draft'))
  assert(!state.has('outbox') && !blobs.has('previous'))
  failStorage = false
  const result = await session.publish('exact pending bytes')
  assert(result.saved && !result.relayed && !writes.length && (await session.pending()).length === 1)
  await rejects(() => session.publish('must not sign twice'))
  await session.stop(); session = create(); available = true
  await session.retry()
  assert(writes.length === 1 && writes[0].signature === result.signature && writes[0].content === result.content)
  assert(attempts.length === 2 && attempts.every(id => id === result.id))
  assert(!(await session.pending()).length)
  let changes = 0
  const unsubscribe = session.subscribe(() => { changes++ })
  const untrusted = await signed('untrusted content')
  received.push({ ...untrusted, content: 'tampered' })
  await rejects(() => session.pull())
  assert(!blobs.has(untrusted.id) && session.error && changes === 0)
  received[0] = untrusted
  await session.pull()
  assert(changes === 1 && blobs.has(untrusted.id))
  await session.pull()
  assert(changes === 1, 'Duplicate retrieval must not notify again')
  unsubscribe()
  received.push(await signed('after disposal'))
  await session.pull()
  assert(changes === 1, 'Unsubscribed listener was retained')
})

test('a staged artifact can render before delivery and remains retryable', async () => {
  const keypair = await an.gen(), state = new Map(), blobs = new Map()
  const store = { get: key => state.get(key), set: (key, value) => state.set(key, structuredClone(value)) }
  const protocol = { keypair: () => keypair, pubkey: () => keypair.slice(0,44), get: key => blobs.get(key), put: (key,value) => blobs.set(key,value), make: async value => blobs.set(await an.hash(value),value), add: async signature => blobs.set(await an.hash(signature),signature), getHashLog: () => [], getOpenedLog: () => [], createYaml: (meta,body) => JSON.stringify({ ...meta, body }) }
  let release, started
  const barrier = new Promise(resolve => { release = resolve })
  const delivering = new Promise(resolve => { started = resolve })
  const written = []
  const session = createArtifactSession({ protocol, store, endpoint: 'http://local/api/application', fetchImpl: async (_url, options) => {
    const record = JSON.parse(options.body)
    written.push(record)
    started()
    if (written.length === 1) await barrier
    return Response.json({ id: record.id, saved: true, relayed: written.length > 1 })
  } })
  const parent = await an.hash('thread parent'), recipient = keypair.slice(0,44)
  const staged = []
  const publishing = session.publish('Show me in the thread', { reply: parent, replyto: recipient }, async record => {
    assert((await session.pending())[0]?.id === record.id, 'Staging must follow durable outbox write')
    assert(written.length === 0, 'Staging must precede delivery')
    assert(JSON.parse(record.content).reply === parent)
    staged.push(record)
    throw Error('A renderer failure does not block delivery')
  })
  await delivering
  assert(staged.length === 1 && staged[0].id === written[0].id)
  assert((await session.pending())[0]?.id === staged[0].id)
  release()
  const offline = await publishing
  assert(!offline.relayed)
  await session.retry()
  assert(written.length === 2
    && written[1].signature === staged[0].signature
    && written[1].content === staged[0].content
    && !(await session.pending()).length)
})

test('backend local save without relay confirmation retains exact outbox bytes', async () => {
  const keypair = await an.gen(), state = new Map(), blobs = new Map()
  const store = { get: key => state.get(key), set: (key, value) => state.set(key, value) }
  const protocol = { keypair: () => keypair, pubkey: () => keypair.slice(0,44), get: key => blobs.get(key), put: (key,value) => blobs.set(key,value), make: async value => blobs.set(await an.hash(value),value), add: async signature => blobs.set(await an.hash(signature),signature), getHashLog: () => [], getOpenedLog: () => [], createYaml: (meta,body) => JSON.stringify({ ...meta, body }) }
  let relayed = false
  const delivered = []
  const session = createArtifactSession({ protocol, store, endpoint: 'http://local/api/application', fetchImpl: async (_url, options) => {
    const record = JSON.parse(options.body); delivered.push(record)
    return Response.json({ id: record.id, saved: true, relayed })
  } })
  const result = await session.publish('Retain this exact signature')
  assert(!result.relayed && (await session.pending()).length === 1)
  relayed = true
  await session.retry()
  assert(delivered[0].signature === delivered[1].signature && delivered[0].content === delivered[1].content)
  assert((await session.pending()).length === 0)
})

test('historical image failures retry after archive cursor advances and notify mounted readers only with verified bytes', async () => {
  const source = 'data:image/png;base64,AAAA', hash = await an.hash(source)
  const record = await signed(JSON.stringify({ image: hash, body: `![](${hash})` }))
  const blobs = new Map(), received = [], cursors = []
  const protocol = { get: key => blobs.get(key), put: (key,value) => blobs.set(key,value), make: async value => blobs.set(await an.hash(value),value), add: async signature => blobs.set(await an.hash(signature),signature), parseYaml: JSON.parse, getHashLog: () => [], getOpenedLog: () => [] }
  let attempts = 0
  const session = createArtifactSession({ protocol, store: {}, endpoint: 'http://local/api/application', legacyImageURL: 'http://local/api/image', receive: value => received.push(value), fetchImpl: async value => {
    const url = new URL(value)
    if (url.pathname === '/api/image') {
      attempts++
      if (attempts === 1) return new Response(null, { status: 503 })
      return Response.json({ source: attempts === 2 ? source + 'tampered' : source })
    }
    const after = Number(url.searchParams.get('after')); cursors.push(after)
    return Response.json({ scope: 'backend-archive', records: after === 0 ? [record] : [], cursor: 1, more: false })
  } })
  await session.pull()
  assert(attempts === 1 && !blobs.has(hash))
  await session.pull()
  assert(attempts === 2 && !blobs.has(hash), 'Tampered image was accepted')
  await session.pull()
  assert(blobs.get(hash) === source && received.includes(source), 'Mounted reader was not notified')
  await session.pull()
  assert(attempts === 3, 'Cached image fetched again')
  assert(JSON.stringify(cursors) === '[0,1,1,1]', 'Image retry rewound the archive')
})


test('ANBot Social verifies fetched signature pairs and retries exact signed bytes', async () => {
  const keypair = await an.gen(), state = new Map(), blobs = new Map()
  const protocol = { keypair: () => keypair, pubkey: () => keypair.slice(0,44),
    get: key => blobs.get(key), put: (key, value) => blobs.set(key, value),
    make: async value => blobs.set(await an.hash(value), value),
    add: async signature => blobs.set(await an.hash(signature), signature),
    parseYaml: JSON.parse, createYaml: (meta, body) => JSON.stringify({ ...meta, body }),
    getHashLog: () => [], getOpenedLog: () => [] }
  const image = 'data:image/png;base64,AAAA'
  const imageHash = await an.hash(image)
  const existing = await signed(JSON.stringify({ image: imageHash, body: 'Published before the UI move' }))
  let available = false
  const writes = [], cursors = []
  const session = createArtifactSession({ protocol,
    store: { get: key => state.get(key), set: (key, value) => state.set(key, value) },
    endpoint: 'http://local/api/application', anbotSocial: true,
    fetchImpl: async (request, options) => {
      const url = new URL(request)
      if (url.pathname === '/gossip/poll') {
        const since = Number(url.searchParams.get('since'))
        cursors.push(since)
        return Response.json({ messages: since ? [] : [existing.signature, existing.content], nextSince: 1 })
      }
      if (url.pathname === '/wiredove/image') {
        assert(url.searchParams.get('hash') === imageHash && url.searchParams.get('id') === existing.id)
        return new Response(Uint8Array.of(0, 0, 0), { headers: { 'content-type': 'image/png' } })
      }
      const record = JSON.parse(options.body)
      writes.push({ path: url.pathname, ...record })
      if (!available) return new Response(null, { status: 503 })
      return Response.json({ id: record.id, status: 'published' })
    },
  })
  await session.pull()
  assert(blobs.has(existing.id) && cursors.join(',') === '0,1')
  assert(blobs.get(imageHash) === image)
  const message = await session.publish('Continue the discussion')
  assert(!message.relayed && writes[0].path === '/posts')
  available = true
  await session.retry()
  assert(writes[1].signature === message.signature && writes[1].content === message.content)
  assert((await session.pending()).length === 0)
  assert((await session.publish('', { name: 'Updated profile' })).relayed && writes[2].path === '/profiles')
})
