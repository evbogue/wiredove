// From the repo root: node anproto-app/scripts/test-image-slideshow-browser.mjs
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium } from '../../legacy-wiredove/node_modules/playwright/index.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({
  root,
  server: { host: '127.0.0.1', port: 0, hmr: false },
  plugins: [{
    name: 'slideshow-browser-fixture',
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url !== '/gallery-fixture.html') return next()
        const html = '<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div>' +
          '<script type="module" src="/gallery-fixture.mjs"></script>'
        res.writeHead(200, { 'content-type': 'text/html' }).end(await vite.transformIndexHtml(req.url, html))
      })
    },
    resolveId(id) { if (id === '/gallery-fixture.mjs') return root + 'gallery-fixture.mjs' },
    load(id) {
      if (id !== root + 'gallery-fixture.mjs') return
      return `
        import React from 'react'
        import { createRoot } from 'react-dom/client'
        import '/src/index.css'
        import { PostBody } from '/src/PostBody.jsx'
        import { DraftAttachmentsPreview } from '/src/MediaAttachments.jsx'
        const png = new Uint8Array([...atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDSsAAAAASUVORK5CYII=')].map(c => c.charCodeAt(0)))
        const photo = new Blob([png], { type: 'image/png' })
        const urls = Array.from({ length: 5 }, () => URL.createObjectURL(photo))
        URL.revokeObjectURL(urls[4])
        const body = [
          '![First description](' + urls[0] + ' "Explicit caption")',
          '![Second caption](' + urls[1] + ')',
          '![](' + urls[2] + ')',
          '![' + 'Long caption '.repeat(80).trim() + '](' + urls[3] + ')',
          '![Photo unavailable](' + urls[4] + ')',
        ].join('\\n')
        if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('dark')
        createRoot(document.getElementById('app')).render(React.createElement('main', null,
          React.createElement('section', { id: 'post' }, React.createElement(PostBody, { body })),
          React.createElement('section', { id: 'draft' }, React.createElement(DraftAttachmentsPreview, {
            attachments: [{ file: new File([png], 'draft.png', { type: 'image/png' }), alt: 'Draft caption' }],
          }))))
      `
    },
  }],
})
let browser
try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] })
  for (const colorScheme of ['light', 'dark']) {
    const mobile = colorScheme === 'dark'
    const context = await browser.newContext({
      colorScheme, reducedMotion: 'reduce', isMobile: mobile, hasTouch: mobile,
      viewport: mobile ? { width: 390, height: 360 } : { width: 1200, height: 800 },
    })
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin + '/gallery-fixture.html')
    const secondTile = page.locator('#post').getByRole('button', { name: /^Open image 2 of 5/ })
    await secondTile.click()
    const viewer = page.getByRole('dialog', { name: 'Image viewer' })
    const selected = viewer.locator('[data-slot=carousel-item]:not([inert])')
    const activePhoto = selected.getByRole('img')
    await viewer.getByText('2 of 5', { exact: true }).waitFor({ timeout: 8000 })
    await selected.getByText('Second caption', { exact: true }).waitFor()
    await selected.getByRole('link', { name: 'Open original' }).waitFor()
    assert.equal(await activePhoto.getAttribute('alt'), 'Second caption')
    const rect = await viewer.boundingBox()
    assert.ok(rect.x >= 0 && rect.x + rect.width <= (mobile ? 390 : 1200))
    await page.keyboard.press('ArrowLeft')
    await selected.getByText('Explicit caption', { exact: true }).waitFor()
    await activePhoto.waitFor()
    assert.equal(await activePhoto.getAttribute('alt'), 'First description')
    assert.equal(await viewer.getByRole('button', { name: 'Previous image' }).isDisabled(), true)
    const next = viewer.getByRole('button', { name: 'Next image' })
    if (mobile) {
      const session = await context.newCDPSession(page)
      const area = await viewer.locator('[data-slot=carousel-content]').boundingBox()
      const y = Math.round(area.y + 100)
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 310, y }] })
      for (const x of [280, 240, 190, 140, 85]) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await viewer.getByText('2 of 5', { exact: true }).waitFor({ timeout: 8000 })
    } else await next.click()
    await next.click()
    await viewer.getByText('3 of 5', { exact: true }).waitFor()
    assert.equal(await selected.locator('figcaption p').count(), 0)
    await next.click()
    const longCaption = selected.getByText(/^Long caption/)
    await longCaption.waitFor()
    assert.ok(await longCaption.evaluate(element => element.scrollHeight > element.clientHeight))
    assert.ok(await next.evaluate(button => button.getBoundingClientRect().bottom <= window.innerHeight))
    const dialogSize = await viewer.evaluate(dialog => ({ content: dialog.scrollHeight, available: dialog.clientHeight }))
    assert.ok(dialogSize.content <= dialogSize.available + 1, `A long caption must scroll independently of the viewer (${dialogSize.content} > ${dialogSize.available})`)
    await next.click()
    await viewer.getByText('5 of 5', { exact: true }).waitFor()
    await selected.getByText('Image hasn’t arrived', { exact: true }).waitFor()
    await selected.getByRole('button', { name: 'Retry image' }).click()
    await selected.getByRole('button', { name: 'Retry image' }).waitFor()
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Open image 2 of 5'))
    await page.locator('#draft .image-gallery-tile').scrollIntoViewIfNeeded()
    await page.locator('#draft').getByRole('button', { name: /^Open image 1 of 1/ }).click()
    await viewer.getByText('Draft caption', { exact: true }).waitFor()
    await viewer.getByRole('button', { name: 'Close', exact: true }).click()
    await viewer.waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
    await context.close()
  }
  console.log('Shadcn slideshow passed desktop/light and touch mobile/dark.')
} finally {
  await browser?.close()
  await server.close()
}
