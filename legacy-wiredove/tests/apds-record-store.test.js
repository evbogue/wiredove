import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchAPDS } from './fixtures/apds.mjs'
import { an } from '../vendor/anproto/an.js'
import { createAndFS } from '../vendor/andfs/andfs.js'
import { memoryStore } from '../vendor/andfs/stores.js'
import { yaml } from '../vendor/apds/yaml.js'
import { createApdsRecordStore } from '../server/apds-record-store.js'
import { createWiredoveHandler } from '../server/handler.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))

async function signedRecord(body) {
  const content = await yaml.create({ name: 'APDS Tester' }, body)
  const signature = await an.sign(await an.hash(content), await an.gen())
  return { id: await an.hash(signature), signature, content }
}

const appOrigin = 'http://127.0.0.1:8794'
const request = (path, record) => new Request(appOrigin + path, record && {
  method: 'POST', body: JSON.stringify(record)
})

test('application adapter requires a matching durable receipt and preserves cursor compatibility', async () => {
  const record = await signedRecord('Hello APDS')
  let status = 503
  let receipt = { id: record.id, saved: false }
  const notifications = []
  const store = createApdsRecordStore({
    origin: 'http://127.0.0.1:9000',
    onSaved: item => notifications.push(item),
    fetchImpl(url, options) {
      if (options.method === 'POST') {
        assert.equal(url.pathname, '/records')
        assert.deepEqual(JSON.parse(options.body), record)
        return Response.json(receipt, { status })
      }
      assert.equal(url.search, '?after=0')
      return Response.json({ records: [record], cursor: '1', more: false })
    }
  })
  const write = () => store.handleRequest(request('/api/application', record))
  assert.equal((await write()).status, 503)
  status = 201
  assert.equal((await write()).status, 503)
  receipt = { id: record.id, saved: true }
  assert.deepEqual(await (await write()).json(), receipt)
  status = 200
  assert.equal((await write()).status, 200)
  assert.deepEqual(notifications, [record])
  assert.deepEqual(await (await store.handleRequest(request('/api/application'))).json(), {
    scope: 'backend-archive', records: [record], cursor: 1, more: false
  })
  assert.equal((await store.handleRequest(request('/api/application', { ...record, content: 'changed' }))).status, 400)
})

test('Wiredove records, shares, and media survive both restarts', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiredove-records-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const data = join(root, 'app')
  const app = origin => createWiredoveHandler({ root, env: {
    APDS_ORIGIN: origin, DATA_DIR: data, WIREDOVE_PUBLIC_SHARE_ORIGIN: appOrigin,
    WIREDOVE_PUBLIC_SHARE_FEED_ORIGIN: 'https://unused.example'
  } })
  await assert.rejects(app(undefined), /APDS_ORIGIN/)
  let apds = await launchAPDS(join(root, 'apds'))
  t.after(() => apds.stop())
  let handler = await app(apds.origin)
  const record = await signedRecord('A durable public post')
  const ack = await handler(request('/api/application', record))
  assert.equal(ack.status, 200)
  const lookup = await fetch(apds.origin + '/records/' + encodeURIComponent(record.id))
  assert.deepEqual(await lookup.json(), record)
  const bytes = Uint8Array.from({ length: 8192 }, (_, index) => index % 251)
  const { manifestHash } = await createAndFS({ store: memoryStore() }).add(bytes)
  const uploadContent = JSON.stringify({
    action: 'andfs-upload-v1', andfs: manifestHash, mime: 'audio/mpeg', media_size: bytes.length
  })
  const uploadSignature = await an.sign(await an.hash(uploadContent), await an.gen())
  const upload = body => handler(new Request(appOrigin + '/api/media', {
    method: 'POST', body,
    headers: { 'X-ANProto-Signature': uploadSignature, 'X-ANProto-Content': uploadContent }
  }))
  assert.equal((await upload(bytes.subarray(1))).status, 400)
  assert.equal((await fetch(apds.origin + '/andfs/media/' + manifestHash)).status, 404)
  assert.equal((await upload(bytes)).status, 201)
  assert.equal((await upload(bytes)).status, 200)
  await apds.stop()
  assert.equal((await handler(request('/api/application'))).status, 503)
  assert.equal((await handler(request('/api/application', record))).status, 503)
  await assert.rejects(fs.stat(join(data, 'application')), { code: 'ENOENT' })
  assert.equal((await handler(request('/media/' + manifestHash))).status, 502)
  await fs.rm(join(data, 'andfs'), { recursive: true, force: true })
  await fs.rm(join(data, 'media'), { recursive: true, force: true })

  apds = await launchAPDS(join(root, 'apds'))
  handler = await app(apds.origin)
  const page = await (await handler(request('/api/application'))).json()
  assert.deepEqual(page.records, [record])
  const share = await handler(request('/' + Buffer.from(record.id, 'base64').toString('base64url')))
  assert.equal(share.status, 200)
  assert.match(await share.text(), /A durable public post/)
  const media = await handler(request('/media/' + manifestHash))
  assert.equal(media.status, 200)
  assert.deepEqual(new Uint8Array(await media.arrayBuffer()), bytes)
  const range = await handler(new Request(appOrigin + '/media/' + manifestHash, { headers: { range: 'bytes=20-51' } }))
  assert.equal(range.status, 206)
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()), bytes.subarray(20, 52))
  await apds.stop()
})
