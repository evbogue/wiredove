import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoom, sendTry } from '../gossip.js'
import { lastRoom } from './gossip-trystero-stub.mjs'

const order = ['peer-a', 'peer-b', 'peer-c']

test('hash requests go to one peer at a time, rotating across the room', async () => {
  await makeRoom('test-peer', {})
  const room = lastRoom
  assert.ok(room, 'room was created')
  const hash = 'A'.repeat(44)
  const before = room.sends.hash.length
  sendTry(hash)
  sendTry(hash)
  sendTry(hash)
  sendTry(hash)
  const asked = room.sends.hash.slice(before).map(([, targets]) => targets)
  assert.equal(asked.length, 4)
  for (const targets of asked) assert.equal(targets.length, 1, 'hash ask went to more than one peer')
  // Rotation from wherever the shared cursor currently sits.
  const start = order.indexOf(asked[0][0])
  assert.notEqual(start, -1)
  assert.deepEqual(asked, [0, 1, 2, 3].map(i => [order[(start + i) % order.length]]))
})

test('interleaved hash retries each reach every peer', async () => {
  await makeRoom('test-peer', {})
  const room = lastRoom
  const hashes = ['B', 'C', 'D'].map(letter => letter.repeat(44))
  const before = room.sends.hash.length
  for (let attempt = 0; attempt < order.length; attempt++) {
    for (const hash of hashes) sendTry(hash)
  }
  const sent = room.sends.hash.slice(before)
  for (const hash of hashes) {
    const peers = sent.filter(([asked]) => asked === hash).map(([, [peer]]) => peer)
    assert.equal(peers.length, order.length)
    assert.deepEqual([...new Set(peers)].sort(), order)
  }
})

test('blob publications still go to every enabled peer', async () => {
  await makeRoom('test-peer', {})
  const room = lastRoom
  const before = room.sends.blob.length
  sendTry('x'.repeat(200))
  const sent = room.sends.blob.slice(before)
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0][1], order)
})
