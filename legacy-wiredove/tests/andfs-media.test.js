import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
import { test as nodeTest } from 'node:test'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const test = globalThis.Deno?.test || nodeTest
const temporaryDirectory = () => globalThis.Deno ? Deno.makeTempDir() : fs.mkdtemp(join(tmpdir(), 'wiredove-test-'))
import { strict as assert } from 'node:assert';
import { createAndFsMediaService } from '../andfs_media_server.js';
import { an } from '../vendor/anproto/an.js';
import { createAndFS, SIZE } from '../vendor/andfs/andfs.js';
import { memoryStore } from '../vendor/andfs/stores.js';
import { createAndFSMediaClient, readAndFSMedia } from '../client/andfs.js';

async function fixture(options = {}) {
  const dataDir = await temporaryDirectory();
  const key = await an.gen();
  let service = await createAndFsMediaService({ dataDir, ...options });
  const fetchImpl = (url, init) => service.handleRequest(new Request(new URL(url, 'http://wiredove.test'), { ...init, duplex: 'half' }));
  const files = createAndFS({ store: memoryStore() });
  const client = createAndFSMediaClient({ files, fetchImpl, origin: () => 'http://wiredove.test', signPayload: async content => an.sign(await an.hash(content), key) });
  return { dataDir, key, files, client, fetchImpl,
    restart: async () => { service = await createAndFsMediaService({ dataDir, ...options }); },
    close: () => fs.rm(dataDir, { recursive: true }) };
}
function bytes(size = SIZE * 2 + 731) {
  return Uint8Array.from({ length: size }, (_, i) => i % 251);
}
async function authorized(f, data, changes = {}, body = data, signatureTransform = value => value) {
  const { manifestHash } = await f.files.add(data);
  const content = JSON.stringify({ action: 'andfs-upload-v1', andfs: manifestHash, mime: 'video/webm', media_size: data.length, ...changes });
  const signature = signatureTransform(await an.sign(await an.hash(content), f.key));
  return await f.fetchImpl('/api/media', { method: 'POST', headers: { 'X-ANProto-Content': content, 'X-ANProto-Signature': signature }, body });
}

test('image/audio/video uploads replicate to a fresh verified store, survive restart, and support ranges', async () => {
  const f = await fixture();
  try {
    for (const [index, mime] of ['audio/wav', 'video/webm', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'].entries()) {
      const data = bytes();
      data[0] = index;
      const meta = await f.client.upload(new File([data], 'fixture', { type: mime }));
      assert.equal(meta.type, mime.split('/')[0]);
      assert.equal('blob' in meta, false);
      assert.equal(meta.media_url, '/#' + meta.andfs);
      assert.equal('media_source' in meta, false);
      const signedMetadata = JSON.stringify(meta);
      for (const viewingNode of ['https://node-one.test', 'https://node-two.test']) {
        const requested = [];
        const result = await readAndFSMedia(meta, { baseURL: viewingNode, fetchImpl: (url, init) => {
          requested.push(url);
          assert.equal(new URL(url).origin, viewingNode);
          return f.fetchImpl(url, init);
        } });
        assert.deepEqual(result, data);
        assert.ok(requested.length > 1);
        assert.equal(JSON.stringify(meta), signedMetadata);
      }
      await f.restart();
      // A second client has no uploader cache. Download every block over the public API.
      const replica = memoryStore();
      assert.deepEqual(await readAndFSMedia(meta, { store: replica, baseURL: 'http://wiredove.test', fetchImpl: f.fetchImpl }), data);
      const original = await f.files.manifest(meta.andfs);
      const copied = createAndFS({ store: replica });
      assert.deepEqual(await copied.manifest(meta.andfs), original);
      for (const id of [meta.andfs, ...original.chunks]) assert.deepEqual(await replica.get(id), await f.files.getBlock(id, { maxBytes: 1024 * 1024 }));
      const full = await f.fetchImpl('http://wiredove.test/media/' + meta.andfs);
      assert.equal(full.status, 200);
      assert.deepEqual(new Uint8Array(await full.arrayBuffer()), data);
      for (const [range, start, end] of [['bytes=262130-262170', 262130, 262171], ['bytes=-99', data.length - 99, data.length], ['bytes=524280-', 524280, data.length]]) {
        const response = await f.fetchImpl('http://wiredove.test/media/' + meta.andfs, { headers: { range } });
        assert.equal(response.status, 206);
        assert.equal(response.headers.get('content-range'), `bytes ${start}-${end - 1}/${data.length}`);
        assert.deepEqual(new Uint8Array(await response.arrayBuffer()), data.slice(start, end));
      }
      const head = await f.fetchImpl('http://wiredove.test/media/' + meta.andfs, { method: 'HEAD' });
      assert.equal(head.headers.get('content-length'), String(data.length));
      assert.equal((await head.arrayBuffer()).byteLength, 0);
      for (const range of ['bytes=999999-', 'bytes=-0', 'bytes=3-2', 'bytes=1-2,4-5']) assert.equal((await f.fetchImpl('http://wiredove.test/media/' + meta.andfs, { headers: { range } })).status, 416);
      const preflight = await f.fetchImpl('http://wiredove.test/media/' + meta.andfs, { method: 'OPTIONS' });
      assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    }
  } finally { await f.close(); }
});

test('invalid, expired, changed, empty, oversized and interrupted uploads never become available', async () => {
  const f = await fixture({ maxMediaBytes: 100 });
  try {
    const data = bytes(80);
    assert.equal((await f.fetchImpl('/api/media', { method: 'POST', body: data })).status, 400);
    assert.equal((await authorized(f, data, {}, data, sig => sig.slice(0, -8) + 'AAAAAAAA')).status, 400);
    const changed = data.slice(); changed[0]++;
    assert.equal((await authorized(f, data, {}, changed)).status, 400);
    assert.equal((await authorized(f, data, {}, data.slice(1))).status, 400);
    assert.equal((await authorized(f, new Uint8Array())).status, 400);
    assert.equal((await authorized(f, bytes(101))).status, 400);
    assert.equal((await authorized(f, data, { reply: 'A'.repeat(43) + '=' })).status, 400);
    const originalNow = Date.now;
    let oldSignature;
    const content = JSON.stringify({ action: 'andfs-upload-v1', andfs: (await f.files.add(data)).manifestHash, mime: 'audio/wav', media_size: data.length });
    try { Date.now = () => originalNow() - 600001; oldSignature = await an.sign(await an.hash(content), f.key); }
    finally { Date.now = originalNow; }
    assert.equal((await f.fetchImpl('/api/media', { method: 'POST', headers: { 'X-ANProto-Content': content, 'X-ANProto-Signature': oldSignature }, body: data })).status, 400);
    const interrupted = new ReadableStream({ start(c) { c.enqueue(data.slice(0, 5)); c.error(new Error('connection lost')); } });
    assert.equal((await authorized(f, data, {}, interrupted)).status, 400);
    assert.equal((await fs.readdir(`${f.dataDir}/media`)).length, 0);
    assert.equal((await fs.readdir(`${f.dataDir}/andfs/blocks`)).length, 0);
    assert.equal((await authorized(f, data)).status, 201, 'retry after interrupted upload failed');
  } finally { await f.close(); }
});

test('duplicate retries repair missing/corrupt blocks without duplicate quota or metadata', async () => {
  const f = await fixture({ quotaBytes: SIZE * 3, maxUploadsPerHour: 1 });
  try {
    const data = bytes();
    const meta = await f.client.upload(new File([data], 'clip.webm', { type: 'video/webm' }));
    const manifest = await f.files.manifest(meta.andfs);
    const block = `${f.dataDir}/andfs/blocks/${manifest.chunks[0]}`;
    for (const corrupt of [false, true]) {
      if (corrupt) await fs.writeFile(block, new Uint8Array([0]));
      else await fs.rm(block);
      const missing = await f.fetchImpl(`/blobs/${manifest.chunks[0]}`);
      assert.equal(missing.status, 404);
      assert.equal(missing.headers.get('cache-control'), 'no-store');
      const gateway = await f.fetchImpl('http://wiredove.test/media/' + meta.andfs);
      await assert.rejects(() => gateway.arrayBuffer());
      await assert.rejects(() => readAndFSMedia(meta, { baseURL: 'http://wiredove.test', fetchImpl: f.fetchImpl }));
      assert.equal((await authorized(f, data)).status, 200);
      assert.deepEqual(await readAndFSMedia(meta, { baseURL: 'http://wiredove.test', fetchImpl: f.fetchImpl }), data);
    }
    assert.equal((await fs.readdir(`${f.dataDir}/media`)).length, 1);
    assert.equal((await authorized(f, bytes(12))).status, 400, 'rate limit was bypassed');
  } finally { await f.close(); }
});

test('concurrent uploads respect quota and duplicate uploads are idempotent', async () => {
  const f = await fixture({ quotaBytes: 100 });
  try {
    const data = bytes(80);
    const other = data.slice(); other[0]++;
    const results = await Promise.all([authorized(f, data), authorized(f, other)]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 400]);
    const accepted = results[0].status === 201 ? data : other;
    const duplicate = await Promise.all([authorized(f, accepted), authorized(f, accepted)]);
    assert.deepEqual(duplicate.map(r => r.status), [200, 200]);
  } finally { await f.close(); }
});

test('legacy APDS profile photos are fetched once from the relay, verified, cached, and served', async () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4])
  const pngDataUrl = 'data:image/png;base64,' + Buffer.from(png).toString('base64')
  const pngHash = await an.hash(pngDataUrl)
  const textDataUrl = 'data:text/plain;base64,' + Buffer.from('not an image').toString('base64')
  const textHash = await an.hash(textDataUrl)
  const tamperedHash = 'Z'.repeat(43) + '='
  let relayFetches = 0
  const relay = async url => {
    relayFetches++
    if (url === 'http://relay.test/' + pngHash) return new Response(pngDataUrl)
    if (url === 'http://relay.test/' + textHash) return new Response(textDataUrl)
    if (url === 'http://relay.test/' + tamperedHash) return new Response(pngDataUrl)
    return new Response('not found', { status: 404 })
  }
  const f = await fixture({ legacyUpstream: 'http://relay.test', fetchImpl: relay })
  try {
    const encoded = encodeURIComponent(pngHash)
    const first = await f.fetchImpl('http://wiredove.test/blobs/' + encoded)
    assert.equal(first.status, 200)
    assert.equal(first.headers.get('content-type'), 'image/png')
    assert.deepEqual(new Uint8Array(await first.arrayBuffer()), png)
    assert.equal(relayFetches, 1)
    const head = await f.fetchImpl('http://wiredove.test/blobs/' + encoded, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), String(png.length))
    assert.equal((await head.arrayBuffer()).byteLength, 0)
    assert.equal(relayFetches, 1, 'the second request served from disk')
    await f.restart()
    const afterRestart = await f.fetchImpl('http://wiredove.test/blobs/' + encoded)
    assert.equal(afterRestart.status, 200)
    assert.deepEqual(new Uint8Array(await afterRestart.arrayBuffer()), png)
    assert.equal(relayFetches, 1, 'the cached photo survived restart')
    assert.equal((await f.fetchImpl('http://wiredove.test/blobs/' + encodeURIComponent(textHash))).status, 404, 'non-images are never served')
    assert.equal((await f.fetchImpl('http://wiredove.test/blobs/' + encodeURIComponent(tamperedHash))).status, 404, 'bytes whose hash does not match are never served')
    const unknown = 'A'.repeat(43) + '='
    assert.equal((await f.fetchImpl('http://wiredove.test/blobs/' + encodeURIComponent(unknown))).status, 404)
    const fetched = relayFetches
    assert.equal((await f.fetchImpl('http://wiredove.test/blobs/' + encodeURIComponent(unknown))).status, 404)
    assert.equal(relayFetches, fetched, 'a missing photo is not re-fetched within the cooldown')
    assert.equal(await f.fetchImpl('http://wiredove.test/blobs/not-a-hash'), null, 'a malformed hash is left for the other handlers')
    assert.deepEqual(await fs.readdir(`${f.dataDir}/legacy-blobs`), [pngHash.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + '.bin'])
  } finally { await f.close(); }
});

test('uploader rejects missing server confirmation and reader rejects tampering and signed size mismatch', async () => {
  const f = await fixture();
  try {
    const meta = await f.client.upload(new File([bytes(10)], 'audio.wav', { type: 'audio/wav' }));
    await assert.rejects(() => readAndFSMedia({ ...meta, media_size: 11 }, { baseURL: 'http://wiredove.test', fetchImpl: f.fetchImpl }), /size/);
    await assert.rejects(() => readAndFSMedia(meta, { baseURL: 'http://wiredove.test', fetchImpl: async () => new Response('tampered') }), /verified source/);
    await assert.rejects(() => readAndFSMedia({ ...meta, media_source: 'javascript:alert(1)' }), /source URL/);
    const client = createAndFSMediaClient({ files: f.files, signPayload: async () => 'signature', fetchImpl: async () => Response.json({}) });
    await assert.rejects(() => client.upload(new File(['clip'], 'clip.webm', { type: 'video/webm' })), /did not confirm/);
  } finally { await f.close(); }
});
