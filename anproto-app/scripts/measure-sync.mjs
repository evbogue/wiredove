import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { createApdsRecordStore } from '../../legacy-wiredove/server/apds-record-store.js'
import { an } from '../../legacy-wiredove/vendor/anproto/an.js'

const [apdsCheckout, countArg = '200', runsArg = '5'] = process.argv.slice(2)
const count = Number(countArg)
const runs = Number(runsArg)
if (!apdsCheckout || !Number.isSafeInteger(count) || count < 3 ||
    !Number.isSafeInteger(runs) || runs < 1) {
  throw Error('Usage: node anproto-app/scripts/measure-sync.mjs <APDS checkout> [records >= 3] [runs >= 1]')
}

const root = await mkdtemp(join(tmpdir(), 'anproto-sync-'))
const children = []
const apdsCwd = resolve(apdsCheckout)

async function startRelay(name) {
  const child = spawn(process.execPath, ['serve-node.mjs'], {
    cwd: apdsCwd,
    env: {
      ...process.env, APDS_HOST: '127.0.0.1', APDS_PORT: '0', APDS_PEER: '',
      APDS_GIT_REPOS: '', APDS_DATA_DIR: join(root, name),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  children.push(child)
  const lines = createInterface({ input: child.stdout })
  const origin = await new Promise((resolveOrigin, reject) => {
    const timer = setTimeout(() => reject(Error('Relay startup timed out')), 10000)
    const cleanup = () => clearTimeout(timer)
    child.once('error', error => { cleanup(); reject(error) })
    child.once('exit', code => { cleanup(); reject(Error('Relay exited with code ' + code)) })
    lines.on('line', line => {
      const address = line.match(/^APDS Node listening on (127\.0\.0\.1:\d+)$/)?.[1]
      if (address) {
        cleanup()
        resolveOrigin('http://' + address)
      }
    })
  })
  const archive = createApdsRecordStore({ origin })
  return async (after = 0, item) => {
    const response = await archive.handleRequest(new Request(
      'http://localhost/api/application?after=' + after,
      item && { method: 'POST', body: JSON.stringify(item) },
    ))
    if (!response.ok) assert.fail(`archive returned ${response.status}: ${await response.text()}`)
    return response.text()
  }
}

async function readArchive(archive, previous = { cursor: 0, records: new Map() }) {
  let cursor = previous.cursor
  const records = new Map(previous.records)
  let pages = 0
  let bytes = 0
  let verificationCount = 0
  let firstPageMs = null
  const start = performance.now()
  while (true) {
    const raw = await archive(cursor)
    pages++
    bytes += Buffer.byteLength(raw)
    const page = JSON.parse(raw)
    for (const record of page.records) {
      const opened = await an.open(record.signature)
      assert.equal(opened.slice(13), await an.hash(record.content))
      assert.equal(await an.hash(record.signature), record.id)
      verificationCount++
      records.set(record.id, record)
    }
    if (page.records.length && firstPageMs === null) firstPageMs = performance.now() - start
    cursor = page.cursor
    if (!page.more) break
  }
  return { cursor, records, metrics: { pages, bytes, verificationCount, firstPageMs, totalMs: performance.now() - start } }
}

try {
  // Use the same signer implementation as the relay and the app verifier above.
  const { an: signer } = await import(pathToFileURL(join(apdsCwd, 'lib/an.js')).href)
  const key = await signer.gen()
  const fixture = []
  for (let index = 0; index < count; index++) {
    const previous = fixture.at(-1)?.id
    const content = `---\n${previous ? 'previous: ' + previous + '\n' : ''}---\nFixture post ${index}`
    const signature = await signer.sign(await signer.hash(content), key)
    fixture.push({ id: await signer.hash(signature), signature, content })
  }
  const [first, second] = await Promise.all([startRelay('first'), startRelay('second')])
  const targetOrder = [fixture.at(-1), ...fixture.slice(0, -1).reverse()]
  await Promise.all([
    (async () => { for (const record of fixture.slice(0, -1)) await first(0, record) })(),
    (async () => { for (const record of targetOrder) await second(0, record) })(),
  ])
  const manifest = new Map(fixture.map(record => [record.id, record]))
  for (let run = 1; run <= runs; run++) {
    const baseline = await readArchive(first)
    const warm = await readArchive(first, baseline)
    const switched = await readArchive(second, baseline)
    const replay = await readArchive(second, { ...baseline, cursor: 0 })
    assert.equal(baseline.records.size, count - 1)
    assert.equal(warm.metrics.verificationCount, 0)
    assert.deepEqual([...manifest.keys()].filter(id => !switched.records.has(id)), [fixture.at(-1).id])
    assert.deepEqual(replay.records, manifest)
    console.log(JSON.stringify({
      run, count, coldReader: baseline.metrics, warmPoll: warm.metrics,
      unsafeSwitch: { ...switched.metrics, missing: 1 }, resetReplay: replay.metrics,
    }))
  }
} finally {
  await Promise.all(children.map(async child => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill('SIGKILL')
    await exited
  }))
  await rm(root, { recursive: true, force: true })
}
