// Build the app first. From repo root:
// APDS_TEST_CHECKOUT=/path/to/apds node anproto-app/scripts/test-share-qr-browser.mjs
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
import jsQR from 'jsqr'
import { publicPathID } from '../../legacy-wiredove/client/share-link.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const dir = await mkdtemp(join(tmpdir(), 'anproto-share-qr-'))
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
  const post = await protocol.compose(author, 'Share QR fixture', { name: 'QR Author', bio: 'Profile for the QR test.' })
  const key = (await protocol.verify(post.signature, post.content)).author
  app = spawn(process.execPath, ['serve-app-node.js'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dir, 'app'),
    // Exercise share routes with the signed HTTP archive; gossip sync is tested separately.
    APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_RECORD_SYNC: '0',
    APDS_RELAY_URL: relay.origin.replace('http:', 'ws:'),
    WIREDOVE_PUBLIC_SHARE_ORIGIN: origin, WIREDOVE_PUBLIC_SHARE_APP_ORIGIN: '', SITE_FEED_AUTHOR: key,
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
  const saved = await fetch(origin + '/api/application', { method: 'POST', body: JSON.stringify(post) })
  assert.ok(saved.ok, await saved.text())

  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    colorScheme: 'dark', serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'],
  })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.route('https://esm.sh/gh/evbogue/apds@4934fac/apds.js', route => route.fulfill({
    contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
    body: 'export const apds = { start: async () => {}, pubkey: async () => null, getOpenedLog: async () => [], getHashLog: async () => [], get: async () => null, getLatest: async () => null }',
  }))
  await context.routeWebSocket('**/*', route => route.close())
  const page = await context.newPage()
  // Share must not preserve browsing or interaction parameters.
  await page.goto(origin + '/app?unrelated=1#author/' + encodeURIComponent(key))
  await page.getByRole('heading', { name: 'QR Author' }).waitFor()
  const profileButton = page.getByRole('button', { name: 'Share profile' })
  assert.match(await profileButton.innerText(), /Share/)
  const profileQr = page.getByRole('button', { name: 'Profile QR code' })
  const postCard = page.locator('[data-post-id]').filter({ hasText: 'Share QR fixture' })
  const postButton = postCard.getByRole('button', { name: 'Share', exact: true })
  const postQr = postCard.getByRole('button', { name: 'Post QR code' })
  const dialog = page.getByRole('dialog')
  const qr = dialog.getByRole('img', { name: 'QR code for the share link' })
  async function decodeVisibleCode() {
    const { pixels, size } = await qr.evaluate(async element => {
      const svg = new XMLSerializer().serializeToString(element)
      const size = Number(element.viewBox.baseVal.width) * 8
      const img = new Image()
      img.src = 'data:image/svg+xml,' + encodeURIComponent(svg)
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, size, size)
      return { pixels: Array.from(ctx.getImageData(0, 0, size, size).data), size }
    })
    return jsQR(Uint8ClampedArray.from(pixels), size, size, { inversionAttempts: 'dontInvert' })?.data
  }
  for (const [trigger, qrTrigger, title, qrTitle, id, expectedText] of [
    [profileButton, profileQr, 'Share profile', 'Profile QR code', key, 'Profile for the QR test.'],
    [postButton, postQr, 'Share message', 'Post QR code', post.id, 'Share QR fixture'],
  ]) {
    await trigger.click()
    await dialog.getByRole('heading', { name: title }).waitFor()
    await dialog.getByText('Preparing short link…').waitFor({ state: 'hidden' })
    assert.equal(await qr.count(), 0)
    assert.equal(await dialog.getByRole('button', { name: /QR code/ }).count(), 0)
    const link = await dialog.getByRole('textbox', { name: 'Share link' }).inputValue()
    assert.equal(new URL(link).origin, origin)
    assert.equal(new URL(link).pathname, '/' + publicPathID(id).slice(0, 8))
    const shared = await fetch(link)
    assert.ok(shared.ok)
    const html = await shared.text()
    assert.ok(html.includes(expectedText))
    assert.ok(html.includes('/' + publicPathID(id) + '">'))
    await dialog.getByRole('button', { name: 'Copy link' }).click()
    await dialog.getByText('Link copied.').waitFor()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await trigger.evaluate(el => el === document.activeElement), true)
    assert.equal(await trigger.evaluate((el, sibling) => el.nextElementSibling === sibling,
      await qrTrigger.elementHandle()), true)
    await qrTrigger.click()
    await page.getByRole('dialog', { name: qrTitle }).waitFor()
    assert.ok(await dialog.getByRole('heading', { name: qrTitle }).evaluate(el => el.classList.contains('sr-only')))
    await dialog.getByText('Preparing short link…').waitFor({ state: 'hidden' })
    assert.equal(await decodeVisibleCode(), link)
    assert.equal(await qr.evaluate(el => getComputedStyle(el.parentElement).borderTopWidth), '0px')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await qrTrigger.evaluate(el => el === document.activeElement), true)
  }

  // An item absent on the public server can still be shared as a clean,
  // explicitly typed app route. No stale QR from a prior dialog should survive.
  await page.route('**/api/share?*', route => route.fulfill({ status: 404 }))
  await profileButton.click()
  await dialog.getByText('Not on the public share server.', { exact: false }).waitFor()
  assert.equal(await qr.count(), 0)
  const appLink = origin + '/app#author/' + encodeURIComponent(key)
  assert.equal(await dialog.getByRole('textbox', { name: 'App link' }).inputValue(), appLink)
  await page.keyboard.press('Escape')
  await profileQr.click()
  await dialog.getByText('Not on the public share server.', { exact: false }).waitFor()
  assert.equal(await decodeVisibleCode(), appLink)
  await page.keyboard.press('Escape')
  await page.unroute('**/api/share?*')
  let releaseRequest
  const heldRequest = new Promise(resolve => { releaseRequest = resolve })
  await page.route('**/api/share?*', async route => {
    await heldRequest
    await route.abort().catch(() => {})
  })
  try {
    await profileQr.click()
    const fullLink = origin + '/' + publicPathID(key)
    await dialog.getByText('Preparing short link…').waitFor()
    assert.equal(await decodeVisibleCode(), fullLink)
    const fallbackStatus = dialog.getByText('Using the full public link.')
    await fallbackStatus.waitFor({ timeout: 15000 })
    assert.ok(await fallbackStatus.evaluate(el => el.classList.contains('sr-only')))
    assert.equal(await decodeVisibleCode(), fullLink)
  } finally {
    releaseRequest()
  }
  if (process.env.SHARE_QR_SCREENSHOT) await page.screenshot({ path: process.env.SHARE_QR_SCREENSHOT })
  await context.close()
  console.log('Share QR passed: mobile profile and post links, QR decoding, clipboard, focus and unlisted profile fallback.')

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
