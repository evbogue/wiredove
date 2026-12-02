import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { attachMediaRoom, fetchConventionalImage, fetchPeerMedia } from '../../anproto-app/src/peer-media.js'
import { createAndFS } from '../vendor/andfs/andfs.js'
import { memoryStore } from '../vendor/andfs/stores.js'

// fetchPeerMedia reads location.origin; the room leg is the only one that
// can answer here (the primary URL points at a closed loopback port).
globalThis.location = new URL('http://localhost/')

const bytesFor = text => Buffer.from(text)
const idFor = bytes => createHash('sha256').update(bytes).digest('base64url')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

test('whole-image gateways skip a mismatched response and accept verified bytes', async t => {
  const image = bytesFor('gateway image')
  const id = (await createAndFS({ store: memoryStore() }).add(image)).manifestHash
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async url => new Response(url.startsWith('https://wiredove.net/') ? 'wrong' : image)
  const result = await fetchConventionalImage(id, { source: 'https://wiredove.net', maxBytes: 1024 })
  assert.deepEqual(Buffer.from(result), image)
})

// Minimal Trystero room: makeAction records sends and hands the test the
// receive handlers so it can play a peer answering.
function fakeRoom() {
  const handlers = {}
  const asks = []
  const sends = []
  return {
    asks,
    sends,
    handlers,
    makeAction(name) {
      const send = (...args) => { sends.push([name, ...args]); if (name === 'andfs-get') asks.push(args) }
      const on = handler => { handlers[name] = handler }
      return [send, on]
    }
  }
}

const answer = (room, bytes, peer) => room.handlers['andfs-block'](bytes, peer, { id: idFor(bytes) })

test('media asks go to one peer at a time, escalating in rotation', async t => {
  const room = fakeRoom()
  const detach = attachMediaRoom(room, () => ['peer-a', 'peer-b', 'peer-c'], { stepMs: 15, timeoutMs: 200 })
  t.after(detach)
  const bytes = bytesFor('rotating ask fixture')
  const id = idFor(bytes)
  const responsePromise = fetchPeerMedia(`http://127.0.0.1:9/blobs/${id}`)
  await delay(25)
  // Two 15ms steps have passed: exactly two asks, one peer each.
  assert.equal(room.asks.length, 2, `expected 2 asks, got ${JSON.stringify(room.asks)}`)
  assert.deepEqual(room.asks.map(([, targets]) => targets), [['peer-a'], ['peer-b']])
  // A late answer from the first peer asked still settles the request.
  answer(room, bytes, 'peer-a')
  const response = await responsePromise
  assert.equal(response.status, 200)
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array(bytes))
  const asksAfter = room.asks.length
  await delay(60)
  assert.equal(room.asks.length, asksAfter, 'asks continued after the block arrived')
})

test('concurrent block requests start on different peers', async t => {
  const room = fakeRoom()
  const detach = attachMediaRoom(room, () => ['peer-a', 'peer-b', 'peer-c'], { stepMs: 15, timeoutMs: 200 })
  t.after(detach)
  const bytes1 = bytesFor('first concurrent block')
  const bytes2 = bytesFor('second concurrent block')
  const p1 = fetchPeerMedia(`http://127.0.0.1:9/blobs/${idFor(bytes1)}`)
  const p2 = fetchPeerMedia(`http://127.0.0.1:9/blobs/${idFor(bytes2)}`)
  await delay(5)
  assert.deepEqual(room.asks.map(([, targets]) => targets), [['peer-a'], ['peer-b']])
  answer(room, bytes1, 'peer-a')
  answer(room, bytes2, 'peer-b')
  assert.equal((await p1).status, 200)
  assert.equal((await p2).status, 200)
})

test('an unanswered request asks each peer once, then stops', async t => {
  const room = fakeRoom()
  const detach = attachMediaRoom(room, () => ['peer-a', 'peer-b'], { stepMs: 15, timeoutMs: 90 })
  t.after(detach)
  const id = idFor(bytesFor('nobody has this'))
  const response = await fetchPeerMedia(`http://127.0.0.1:9/blobs/${id}`)
  assert.equal(response.status, 404)
  assert.deepEqual(room.asks.map(([, targets]) => targets), [['peer-a'], ['peer-b']])
})
