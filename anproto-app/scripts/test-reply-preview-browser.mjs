// Build the app first. From repo root:
// APDS_TEST_CHECKOUT=/path/to/apds node anproto-app/scripts/test-reply-preview-browser.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from '../../legacy-wiredove/node_modules/playwright/index.mjs'
import { launchAPDS } from '../../legacy-wiredove/tests/fixtures/apds.mjs'
import { createProtocol } from '../../legacy-wiredove/client/protocol.js'
import { an } from '../../legacy-wiredove/vendor/anproto/an.js'
import { yaml } from '../../legacy-wiredove/vendor/apds/yaml.js'
import nacl from '../../legacy-wiredove/vendor/anproto/lib/nacl-fast-es.js'
import { replyExcerpt } from '../src/reply-preview.js'

const record = parsed => ({ parsed })
assert.equal(replyExcerpt(record({ body: '**Hello** [again](https://example.com)\n\n> next line' })), 'Hello again next line')
assert.equal(replyExcerpt(record({ body: '![](/#image)' })), 'Photo')
assert.equal(replyExcerpt(record({ body: '![Alt](/#image "Caption")' })), 'Caption')
assert.equal(replyExcerpt(record({ type: 'video', andfs: 'x', body: '/#video', media_url: '/#video' })), 'Video')
const long = replyExcerpt(record({ body: '🛶'.repeat(120) }))
assert.equal([...long].length, 100)
assert.ok(long.endsWith('…'))

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const dir = await mkdtemp(join(tmpdir(), 'reply-context-'))
let relay, app, browser
try {
  relay = await launchAPDS(join(dir, 'apds'))
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(done => socket.close(done))
  const origin = 'http://127.0.0.1:' + port
  const protocol = createProtocol({ an, yaml })
  const author = await an.gen()
  const replier = await an.gen()
  app = spawn(process.execPath, ['serve-app-node.js'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dir, 'app'),
    // Use verified HTTP records; the preview test does not exercise WebSocket sync.
    APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_RECORD_SYNC: '0',
    SITE_FEED_AUTHOR: author.slice(0, 44), WIREDOVE_PUBLIC_SHARE_ORIGIN: origin,
    APDS_RELAY_URL: relay.origin.replace('http:', 'ws:'),
  } })
  await new Promise((ready, fail) => {
    let logs = ''
    const timeout = setTimeout(() => fail(Error('App startup timed out: ' + logs)), 10000)
    app.stderr.on('data', chunk => { logs += chunk })
    app.stdout.on('data', chunk => {
      logs += chunk
      if (logs.includes('ANProto App listening on 127.0.0.1:' + port)) { clearTimeout(timeout); ready() }
    })
    app.once('error', error => { clearTimeout(timeout); fail(error) })
    app.once('exit', code => { clearTimeout(timeout); fail(Error('App exited: ' + code + '\n' + logs)) })
  })
  async function publish(key, body, meta) {
    const { id, signature, content } = await protocol.compose(key, body, meta)
    const r = await fetch(origin + '/api/application', { method: 'POST', body: JSON.stringify({ id, signature, content }) })
    assert.ok(r.ok, await r.text())
    return id
  }
  const parent = await publish(author, 'Original parent text', { name: 'Parent Author' })
  await publish(replier, 'Reply with a visible parent', { name: 'Replier', reply: parent, replyto: author.slice(0, 44) })
  await publish(replier, 'Reply with an unavailable parent', { name: 'Replier', reply: 'a'.repeat(43) + '=' })
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
  for (const hidden of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', serviceWorkers: 'block' })
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await context.route('https://esm.sh/gh/evbogue/apds@4934fac/apds.js', route => route.fulfill({
      contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
      body: 'export const apds = { start: async () => {}, pubkey: async () => null, getOpenedLog: async () => [], getHashLog: async () => [], get: async () => null, getLatest: async () => null }',
    }))
    await context.routeWebSocket('**/*', route => route.close())
    if (hidden) {
      await context.addInitScript(id => localStorage.setItem('wiredove-shadcn:message-moderation', JSON.stringify({ hidden: [id] })), parent)
    }
    const page = await context.newPage()
    await page.goto(origin + '/app#author/' + encodeURIComponent(replier.slice(0, 44)))
    const missingLink = page.locator('a').filter({ hasText: 'Replying to a message' }).and(page.locator('[href="#' + 'a'.repeat(43) + '="]'))
    await missingLink.waitFor()
    assert.equal((await missingLink.textContent()).trim(), 'Replying to a message')
    assert.equal(await missingLink.getByText('Parent edited', { exact: true }).count(), 0)
    const parentLink = page.locator('a').filter({ hasText: hidden ? 'Replying to a message' : 'Replying to Parent Author' })
      .and(page.locator('[href="#' + parent + '"]'))
    await parentLink.waitFor()
    if (hidden) {
      assert.equal((await parentLink.textContent()).trim(), 'Replying to a message')
      assert.equal(await page.getByText('The updated parent excerpt.', { exact: true }).count(), 0)
      assert.equal(await page.getByText('Parent edited', { exact: true }).count(), 0)
    } else {
      await parentLink.getByText('Original parent text', { exact: true }).waitFor()
      assert.equal(await parentLink.getByText('Parent edited', { exact: true }).count(), 0)
      await publish(author, 'The **updated** parent [excerpt](https://example.com).', { name: 'Parent Author', edit: parent })
      await page.reload()
      await parentLink.getByText('The updated parent excerpt.', { exact: true }).waitFor()
      await parentLink.getByText('Parent edited', { exact: true }).waitFor()
      assert.equal(await parentLink.getByText('Original parent text', { exact: true }).count(), 0)
      const replyCard = parentLink.locator('xpath=ancestor::*[@data-slot="card"][1]')
      assert.equal(await replyCard.getByText(/· Edited/).count(), 0)
      assert.equal(await parentLink.locator('a, img').count(), 0)
      await parentLink.click()
      await page.getByRole('list', { name: 'Thread' }).waitFor()
      assert.equal(new URL(page.url()).hash, '#' + parent)
    }
    await context.close()
  }
  console.log('Reply previews passed: plain text, edit labels after reload, missing and hidden parents, and thread navigation.')
} finally {
  await browser?.close()
  if (app && app.exitCode === null && app.signalCode === null) {
    const exited = once(app, 'exit')
    app.kill('SIGTERM')
    await exited
  }
  await relay?.stop()
  await rm(dir, { recursive: true, force: true })
}
