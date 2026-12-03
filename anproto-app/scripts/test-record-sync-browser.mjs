import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createProtocol } from '../../legacy-wiredove/client/protocol.js'
import { createArchiveSync } from '../src/sync/archive-sync.js'
import { chromium } from '../../legacy-wiredove/node_modules/playwright/index.mjs'

const apds = resolve(process.argv[2] ?? '../apds')
const app = fileURLToPath(new URL('../../', import.meta.url))
const temp = await mkdtemp(join(tmpdir(), 'anproto-record-sync-'))
const children = []
let browser

function launch(directory, entry, settings) {
  const child = spawn(process.execPath, [entry], {
    cwd: directory, env: { ...process.env, ...settings }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  return { child, output: () => output }
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  await exited
}

async function listening(process, pattern) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const port = process.output().match(pattern)?.[1]
    if (port) return `http://127.0.0.1:${port}`
    if (process.child.exitCode !== null) break
    await delay(50)
  }
  throw Error(process.output())
}

function startRelay(name) {
  return launch(apds, 'serve-node.mjs', {
    APDS_HOST: '127.0.0.1', APDS_PORT: '0', APDS_PEER: '', APDS_GIT_REPOS: '',
    APDS_DATA_DIR: join(temp, name),
  })
}

async function publish(origin, records) {
  for (const record of records) {
    const response = await fetch(origin + '/records', { method: 'POST', body: JSON.stringify(record) })
    assert.equal(response.status, 201, await response.text())
  }
}

try {
  const { an } = await import(pathToFileURL(join(apds, 'lib/an.js')))
  const { yaml } = await import(pathToFileURL(join(apds, 'lib/yaml.js')))
  const author = await an.gen()
  async function signed(body, previous) {
    const content = await yaml.create(previous ? { previous } : {}, body)
    const signature = await an.sign(await an.hash(content), author)
    return { id: await an.hash(signature), signature, content }
  }
  const shared = await signed('Shared sync fixture')
  const firstOnly = await signed('Fixture from relay one', shared.id)
  const secondOnly = await signed('Fixture from relay two', shared.id)
  const live = await signed('Fixture published after relay switch', secondOnly.id)
  const first = startRelay('first')
  const second = startRelay('second')
  const [a, b] = await Promise.all([first, second].map(process =>
    listening(process, /APDS Node listening on 127\.0\.0\.1:(\d+)/)))
  await Promise.all([publish(a, [shared, firstOnly]), publish(b, [secondOnly, shared])])

  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(done => socket.close(done))
  async function startApp(relay) {
    const process = launch(app, 'serve-app-node.js', {
      HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(temp, 'app'),
      APDS_ORIGIN: relay, ANPROTO_RECORD_SYNC: '1',
      APDS_RELAY_URL: relay.replace('http:', 'ws:'),
    })
    const origin = await listening(process, /ANProto App listening on 127\.0\.0\.1:(\d+)/)
    return { ...process, origin }
  }

  const firstApp = await startApp(a)
  const nodeRecords = new Map()
  const nodeStore = {
    values: () => [...nodeRecords.values()],
    set: (id, value) => nodeRecords.set(id, value),
  }
  const signal = AbortSignal.timeout(90000)
  const nodePeer = createArchiveSync({
    endpoint: firstApp.origin + '/api/record-sync',
    verify: createProtocol({ an, yaml }).verify,
    store: nodeStore,
    onRecord: () => {},
  })
  await nodePeer.hydrate([], signal)
  await nodePeer.refresh(signal)
  assert.deepEqual(nodeRecords, new Map([shared, firstOnly].map(record => [record.id, record])))

  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === firstApp.origin
    ? route.continue() : route.abort())
  await context.routeWebSocket('**/*', route => route.close())
  const page = await context.newPage()
  const originalPage = page.waitForResponse(response => response.url().endsWith('/api/record-sync') && response.ok())
  await page.goto(firstApp.origin)
  const original = await (await originalPage).json()
  await page.getByText('Fixture from relay one', { exact: true }).waitFor()
  const warm = await fetch(firstApp.origin + '/api/record-sync?' + new URLSearchParams({ cursor: original.cursor }))
  assert.deepEqual(await warm.json(), { ids: [], cursor: original.cursor, reset: false, more: false })

  await stop(firstApp.child)
  const secondApp = await startApp(b)
  const switched = await page.waitForResponse(response => response.url().includes('/api/record-sync?cursor=') &&
    response.ok(), { timeout: 25000 })
  const discovery = await switched.json()
  assert.equal(discovery.reset, true)
  assert.ok(discovery.ids.includes(secondOnly.id))
  await page.getByText('Fixture from relay two', { exact: true }).waitFor()
  await page.getByText('Fixture from relay one', { exact: true }).waitFor()

  await publish(b, [live])
  await page.getByText('Fixture published after relay switch', { exact: true }).waitFor({ timeout: 20000 })
  assert.equal(nodeRecords.has(secondOnly.id), false)
  await nodePeer.refresh(signal)
  assert.deepEqual(nodeRecords, new Map([shared, firstOnly, secondOnly, live].map(record => [record.id, record])))

  await stop(second.child)
  await page.reload()
  await page.getByText('Fixture from relay one', { exact: true }).waitFor()
  await page.getByText('Fixture from relay two', { exact: true }).waitFor()
  await page.getByText('Fixture published after relay switch', { exact: true }).waitFor()
  await stop(secondApp.child)
  console.log('Browser and Node sync passed: warm poll, relay replacement, incremental publication, and offline reload')
} finally {
  await browser?.close()
  await Promise.all(children.map(stop))
  await rm(temp, { recursive: true, force: true })
}
