import { createProtocol } from '../../legacy-wiredove/client/protocol.js'
import { an } from '../../legacy-wiredove/vendor/anproto/an.js'
import nacl from '../../legacy-wiredove/vendor/anproto/lib/nacl-fast-es.js'
import { yaml } from '../../legacy-wiredove/vendor/apds/yaml.js'
import { createPeerRecords, socialChainLink } from '../src/sync/peer-records.js'
import { followTip, reconcilePage } from '../src/sync/reconcile-page.js'

function equal(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  }
}

export async function runConformance() {
  nacl.setPRNG((bytes, size) => bytes.set(crypto.getRandomValues(new Uint8Array(size))))
  const protocol = createProtocol({ an, yaml })
  const alice = await an.gen()
  const bob = await an.gen()
  const root = await protocol.compose(alice, 'root')
  const left = await protocol.compose(alice, 'left', { previous: root.id })
  const right = await protocol.compose(alice, 'right', { previous: root.id })
  const disconnected = await protocol.compose(alice, 'disconnected')
  const otherAuthor = await protocol.compose(bob, 'another author', { previous: left.id })
  const git = await protocol.compose(alice, 'git', { type: 'git-update', previous: left.id })
  const fixture = [left, right, root, disconnected, otherAuthor, git]
  const manifest = new Map(fixture.map(record => [record.id, record]))
  const savedA = new Map()
  let fail = false
  const makePeer = persist => createPeerRecords({ verify: protocol.verify, chainLink: socialChainLink, persist })
  const a = makePeer(record => {
    if (fail) throw Error('Simulated persistence failure')
    savedA.set(record.id, record)
  })
  const savedB = new Map()
  const b = makePeer(record => savedB.set(record.id, record))

  await a.ingest(left)
  await a.ingest(right)
  equal(a.missing(), [root.id])
  fail = true
  equal(await reconcilePage(a, [root.id], id => manifest.get(id)), [root.id])
  equal(a.missing(), [root.id])
  equal(a.has(root.id), false)
  fail = false

  for (const record of [...fixture].reverse()) await b.ingest(record)
  equal(savedA.size, 2)
  equal(savedB.size, fixture.length)
  equal(await reconcilePage(a, [root.id], () => ({ ...root, content: 'corrupted' })), [root.id])
  equal(await reconcilePage(a, [root.id], () => left), [root.id])
  equal(await reconcilePage(a, [], () => { throw Error('unexpected fetch') }), [])
  equal(a.missing(), [root.id])
  const accepted = await Promise.all([a.ingest(root), a.ingest(root)])
  equal(accepted.sort(), [false, true])
  equal(await reconcilePage(a, [...b.ids()], id => savedB.get(id)), [])

  for (const peer of [a, b]) {
    // Full-scan oracle from the fixture's author and chain relationships.
    const social = fixture.filter(record => record.id !== git.id)
    for (const author of [root.author, otherAuthor.author]) {
      const own = social.filter(record => record.author === author)
      const expected = own.filter(parent => !own.some(child => child.parsed.previous === parent.id))
      equal(peer.heads(author), expected.map(record => record.id).sort())
    }
    equal(peer.missing(), [])
    equal([...peer.ids()].sort(), [...manifest.keys()].sort())
  }

  const walking = makePeer(() => {})
  equal(await followTip(walking, { author: root.author, id: left.id }, id => manifest.get(id), { limit: 1 }),
    { status: 'continue', id: root.id })
  equal(await followTip(walking, { author: root.author, id: root.id }, () => null),
    { status: 'unresolved', id: root.id })
  equal(await followTip(walking, { author: root.author, id: root.id }, id => manifest.get(id)), { status: 'root' })
  equal(await followTip(walking, { author: otherAuthor.author, id: otherAuthor.id }, id => manifest.get(id)),
    { status: 'invalid-link', id: left.id })
  equal(walking.heads(root.author), [left.id])

  const rebuilt = makePeer(() => {})
  for (const record of [...savedA.values()].reverse()) await rebuilt.ingest(record)
  equal(rebuilt.heads(root.author), a.heads(root.author))
  equal(rebuilt.missing(), [])
  for (const [id, record] of savedA) {
    const { signature, content } = manifest.get(id)
    equal(record, { id, signature, content })
  }
}
