import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { an } from '../vendor/anproto/an.js'
import { yaml } from '../vendor/apds/yaml.js'
import { createApdsRecordStore } from '../server/apds-record-store.js'

const repository = resolve(import.meta.dirname, '..')

async function signedRecord(key, body, name = 'APDS Tester') {
  const content = await yaml.create({ name }, body)
  const signature = await an.sign(await an.hash(content), key)
  return { id: await an.hash(signature), signature, content }
}

const webID = value => value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

// A signed record whose signature carries an explicit timestamp, for
// simulating equal timestamps and late arrivals. Same construction as
// an.sign, with the timestamp supplied instead of Date.now().
const backdated = async (keypair, content, ts) => {
  const hash = await an.hash(content)
  const secret = new Uint8Array(Buffer.from(keypair.substring(44), 'base64'))
  const signed = nacl.sign(new TextEncoder().encode(String(ts) + hash), secret)
  const signature = keypair.substring(0, 44) + Buffer.from(signed).toString('base64')
  return { id: await an.hash(signature), signature, content }
}

// In-memory APDS relay: POST /gossip stores blobs and signed records,
// GET /gossip/poll pages by timestamp, GET /blobs/<hash> serves exact
// content bytes, GET /<raw-id> serves the stored record.
const createFakeApds = () => {
  const blobs = new Map()
  const records = []
  let down = false
  let corruptBlobs = false
  const inject = ({ sig, text, ts }) => records.push({ sig, text, ts })
  const fetchImpl = async (url, init = {}) => {
    if (down) throw Error('fake APDS down')
    const u = new URL(url)
    if (u.pathname === '/gossip' && init.method === 'POST') {
      const body = String(init.body)
      let opened = null
      try { opened = await an.open(body) } catch {}
      if (opened && /^\d{13}/.test(opened)) {
        records.push({ sig: body, text: blobs.get(opened.substring(13)) ?? null, ts: Number(opened.slice(0, 13)) })
      } else {
        blobs.set(await an.hash(body), body)
      }
      return new Response(JSON.stringify({ messages: [] }), { status: 200 })
    }
    if (u.pathname === '/gossip/poll') {
      const since = Number(u.searchParams.get('since') || '0')
      const messages = []
      let nextSince = since
      for (const record of records) {
        if (!record.ts || record.ts <= since) continue
        messages.push(record.sig)
        if (record.text !== null) messages.push(record.text)
        if (record.ts > nextSince) nextSince = record.ts
        if (messages.length >= 200) break
      }
      return new Response(JSON.stringify({ messages, nextSince }), { status: 200 })
    }
    if (u.pathname.startsWith('/blobs/')) {
      const hash = decodeURIComponent(u.pathname.slice('/blobs/'.length))
      if (corruptBlobs) return new Response('corrupt', { status: 200 })
      if (!blobs.has(hash)) return new Response(null, { status: 404 })
      return new Response(blobs.get(hash), { status: 200 })
    }
    const id = decodeURIComponent(u.pathname.slice(1))
    // The relay keys records by signature hash, so resolve by recomputing it.
    for (const record of records) {
      if (record.text === null) continue
      if ((await an.hash(record.sig)) === id) {
        return new Response(JSON.stringify([{ sig: record.sig, text: record.text }]), { status: 200 })
      }
    }
    return new Response(null, { status: 404 })
  }
  return {
    fetchImpl, records, blobs, inject,
    set down(value) { down = value },
    set corruptBlobs(value) { corruptBlobs = value },
  }
}

const storeFixture = async (fake, onSaved) => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'apds-store-'))
  const store = await createApdsRecordStore({ origin: 'https://apds.test', dataDir, fetchImpl: fake.fetchImpl, onSaved })
  return { dataDir, store, close: () => fs.rm(dataDir, { recursive: true, force: true }) }
}

const post = (store, record) => store.handleRequest(new Request('http://store.test/api/application', {
  method: 'POST', body: JSON.stringify(record),
}))
const getPage = (store, after = 0) => store.handleRequest(new Request(`http://store.test/api/application?after=${after}`))

test('APDS write is acknowledged only after readback and pages keep the archive API', async () => {
  const fake = createFakeApds()
  const saved = []
  const f = await storeFixture(fake, record => saved.push(record))
  try {
    const key = await an.gen()
    const record = await signedRecord(key, 'First APDS post')
    const ack = await post(f.store, record)
    assert.equal(ack.status, 200)
    assert.deepEqual(await ack.json(), { id: record.id, saved: true })
    assert.deepEqual(saved, [record])
    assert.equal(fake.records.length, 1)
    assert.equal(fake.records[0].sig, record.signature)
    const page = await getPage(f.store)
    assert.equal(page.status, 200)
    const body = await page.json()
    assert.equal(body.scope, 'backend-archive')
    assert.deepEqual(body.records, [record])
    assert.equal(body.cursor, 1)
    assert.equal(body.more, false)
  } finally { await f.close() }
})

test('APDS outage is a retryable 503 with no acknowledgement or notification', async () => {
  const fake = createFakeApds()
  const saved = []
  const f = await storeFixture(fake, record => saved.push(record))
  try {
    fake.down = true
    const key = await an.gen()
    const record = await signedRecord(key, 'Unreachable post')
    assert.equal((await post(f.store, record)).status, 503)
    assert.equal((await getPage(f.store)).status, 503)
    assert.deepEqual(saved, [])
    fake.down = false
    assert.equal((await post(f.store, record)).status, 200)
    assert.deepEqual(saved, [record])
  } finally { await f.close() }
})

test('duplicate writes return the same ID without duplicating the record', async () => {
  const fake = createFakeApds()
  const f = await storeFixture(fake)
  try {
    const key = await an.gen()
    const record = await signedRecord(key, 'Once only')
    assert.equal((await post(f.store, record)).status, 200)
    assert.equal((await post(f.store, record)).status, 200)
    const body = await (await getPage(f.store)).json()
    assert.deepEqual(body.records, [record])
    assert.equal(fake.records.length, 1)
  } finally { await f.close() }
})

test('equal timestamps are both served and late arrivals are caught by the overlap window', async () => {
  const fake = createFakeApds()
  const f = await storeFixture(fake)
  try {
    const key = await an.gen()
    const ts = 1795900000000
    const firstContent = await yaml.create({ name: 'APDS Tester' }, 'Equal time one')
    const secondContent = await yaml.create({ name: 'APDS Tester' }, 'Equal time two')
    const first = await backdated(key, firstContent, ts)
    const second = await backdated(key, secondContent, ts)
    fake.inject({ sig: first.signature, text: first.content, ts })
    fake.inject({ sig: second.signature, text: second.content, ts })
    const page = await (await getPage(f.store)).json()
    assert.deepEqual(page.records.map(record => record.id), [first.id, second.id])
    assert.equal(page.cursor, 2)
    // A record signed before the watermark that arrives late is inside the
    // 60s overlap window, so the next sync picks it up. (The store throttles
    // re-polls to one per 2s, so wait past the throttle first.)
    const lateContent = await yaml.create({ name: 'APDS Tester' }, 'Late arrival')
    const late = await backdated(key, lateContent, ts - 30000)
    fake.inject({ sig: late.signature, text: late.content, ts: ts - 30000 })
    await delay(2100)
    const refreshed = await (await getPage(f.store)).json()
    assert.deepEqual(refreshed.records.map(record => record.id), [first.id, second.id, late.id])
    // Outside the overlap window it stays unseen until a full replay.
    const olderContent = await yaml.create({ name: 'APDS Tester' }, 'Older than the window')
    const older = await backdated(key, olderContent, ts - 120000)
    fake.inject({ sig: older.signature, text: older.content, ts: ts - 120000 })
    const missed = await (await getPage(f.store)).json()
    assert.equal(missed.records.length, 3)
    await f.store.resync()
    const replayed = await (await getPage(f.store)).json()
    assert.deepEqual(replayed.records.map(record => record.id), [first.id, second.id, late.id, older.id])
  } finally { await f.close() }
})

test('tampered poll records are skipped and the mirror survives restart', async () => {
  const fake = createFakeApds()
  const f = await storeFixture(fake)
  try {
    const key = await an.gen()
    const good = await signedRecord(key, 'Good record')
    const tampered = await signedRecord(key, 'Tampered body')
    fake.inject({ sig: tampered.signature, text: 'different content', ts: 1795900000001 })
    fake.inject({ sig: good.signature, text: good.content, ts: 1795900000002 })
    fake.inject({ sig: 'not a signature', text: 'noise', ts: 1795900000003 })
    const page = await (await getPage(f.store)).json()
    assert.deepEqual(page.records.map(record => record.id), [good.id])
    const reopened = await createApdsRecordStore({ origin: 'https://apds.test', dataDir: f.dataDir, fetchImpl: fake.fetchImpl })
    const again = await (await getPage(reopened)).json()
    assert.deepEqual(again.records.map(record => record.id), [good.id])
  } finally { await f.close() }
})

test('a write whose readback fails is not acknowledged', async () => {
  const fake = createFakeApds()
  fake.corruptBlobs = true
  const saved = []
  const f = await storeFixture(fake, record => saved.push(record))
  try {
    const key = await an.gen()
    const record = await signedRecord(key, 'Corrupt readback')
    assert.equal((await post(f.store, record)).status, 503)
    assert.deepEqual(saved, [])
    // The write committed to APDS before readback failed; with blobs
    // healthy, retrying the same bytes acknowledges the same ID without
    // duplicating the record (the lost-response path).
    fake.corruptBlobs = false
    const retry = await post(f.store, record)
    assert.equal(retry.status, 200)
    assert.deepEqual(await retry.json(), { id: record.id, saved: true })
    assert.deepEqual(saved, [record])
    const page = await (await getPage(f.store)).json()
    assert.deepEqual(page.records, [record])
  } finally { await f.close() }
})

test('exact-ID lookup accepts the share-link form and misses are null', async () => {
  const fake = createFakeApds()
  const f = await storeFixture(fake)
  try {
    const key = await an.gen()
    const record = await signedRecord(key, 'Lookup me')
    await post(f.store, record)
    assert.deepEqual(await f.store.lookup(webID(record.id)), record)
    assert.deepEqual(await f.store.lookup(record.id), record)
    assert.equal(await f.store.lookup('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), null)
  } finally { await f.close() }
})

test('the real server serves /api/application through APDS when APDS_ORIGIN is set', async () => {
  const fake = createFakeApds()
  const apdsServer = createServer(async (req, res) => {
    try {
      const body = req.method === 'POST' ? await new Promise(resolve => { const chunks = []; req.on('data', chunk => chunks.push(chunk)); req.on('end', () => resolve(Buffer.concat(chunks).toString())) }) : undefined
      const response = await fake.fetchImpl(`http://apds.test${req.url}`, { method: req.method, body })
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()))
      res.end(response.body ? Buffer.from(await response.arrayBuffer()) : undefined)
    } catch {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  })
  apdsServer.listen(0, '127.0.0.1')
  await once(apdsServer, 'listening')
  const root = await fs.mkdtemp(join(tmpdir(), 'wiredove-apds-server-'))
  const data = join(root, 'private-state')
  await fs.mkdir(data)
  for (const name of ['index.html', 'client/test.js', 'dist/app-v1/app-embed.js', 'style.css']) {
    await fs.mkdir(resolve(root, name, '..'), { recursive: true })
    await fs.writeFile(join(root, name), name.endsWith('.html') ? '<!doctype html><title>Wiredove</title>' : '/* fixture */')
  }
  const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: data, VAPID_CONFIG_PATH: join(data, 'vapid.json'), APDS_ORIGIN: `http://127.0.0.1:${apdsServer.address().port}` }
  const child = spawn(process.execPath, [join(repository, 'serve-node.js')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let logs = ''
  let server
  try {
    const origin = await new Promise((resolveOrigin, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(Error('Server startup timed out: ' + logs)) }, 30000)
      const read = bytes => { logs += bytes; const match = /127\.0\.0\.1:(\d+)/.exec(logs); if (match) { clearTimeout(timer); resolveOrigin(`http://127.0.0.1:${match[1]}`) } }
      child.stdout.on('data', read); child.stderr.on('data', read)
      child.once('error', error => { clearTimeout(timer); reject(error) })
      child.once('exit', code => { clearTimeout(timer); reject(Error(`Server exited ${code}: ${logs}`)) })
    })
    server = { origin, async stop() { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited } }
    const key = await an.gen()
    const record = await signedRecord(key, 'Through the real server')
    const ack = await fetch(origin + '/api/application', { method: 'POST', body: JSON.stringify(record) })
    assert.equal(ack.status, 200)
    assert.deepEqual(await ack.json(), { id: record.id, saved: true })
    const page = await (await fetch(origin + '/api/application')).json()
    assert.equal(page.scope, 'backend-archive')
    assert.deepEqual(page.records, [record])
    assert.equal(fake.records.length, 1)
    fake.down = true
    await delay(2100)
    assert.equal((await fetch(origin + '/api/application')).status, 503)
  } finally {
    await server?.stop()
    apdsServer.closeAllConnections?.()
    await new Promise(resolve => apdsServer.close(resolve))
    await fs.rm(root, { recursive: true, force: true })
  }
})
