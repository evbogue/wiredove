import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
import { an } from '../vendor/anproto/an.js'
import { yaml } from '../vendor/apds/yaml.js'
import { createProtocol } from '../client/protocol.js'
import { createPublicShare } from '../server/public-share.js'
import { anprotoMark } from '../client/ui/anproto-mark.js'
import { createApplicationBackend } from '../application_backend.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
const protocol = createProtocol({ an, yaml })
const origin = 'https://share.example'
const webID = value => value.replace(/\+/g, '-').replace(/\//g, '_').slice(0, -1)

test('public shares resolve signed content, reserve collision-safe aliases, and verify after restart', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'wiredove-shares-'))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  const archive = await createApplicationBackend({ dataDir: join(dataDir, 'archive') })
  const key = await an.gen()
  const parent = await protocol.compose(key, "Parent post: I'm here & safe <script>alert(1)</script>", { name: 'Author <name>', bio: "I'm here & well", links: [{ label: 'My site', url: 'https://example.org/' }, { label: 'bad', url: 'javascript:alert(1)' }] })
  const image = 'B'.repeat(43)
  const reply = await protocol.compose(key, '[Link](https://example.org) <script>alert(0)</script>\n\n![Verified &#91;photo&#93; &#38; caption](/#' + image + ')\n\n![Unavailable photo](/#' + 'C'.repeat(43) + ')', { reply: parent.id })
  const audioID = 'D'.repeat(43)
  const audio = await protocol.compose(key, 'Audio caption\n\n/#' + audioID, {
    type: 'audio', mime: 'audio/mpeg', andfs: audioID, media_url: '/#' + audioID, media_name: 'Voice & notes.mp3',
  })
  const videoID = 'E'.repeat(43)
  const video = await protocol.compose(key, '/#' + videoID, {
    type: 'video', mime: 'video/mp4', andfs: videoID, media_url: '/#' + videoID, media_name: 'Phone clip.mp4',
  })
  const withPhoto = await protocol.compose(key, 'Photo post', { name: 'Author <name>', image: '/#' + image })
  const barePhoto = await protocol.compose(key, 'Bare hash photo post', { name: 'Author <name>', image: 'D'.repeat(43) + '=' })
  const noPhoto = await protocol.compose(key, 'No photo post', { name: 'Author <name>', image: '/#' + 'C'.repeat(43) })
  for (const record of [parent, reply, audio, video, withPhoto, barePhoto, noPhoto]) {
    const response = await archive.handleRequest(new Request(origin + '/api/application', { method: 'POST', body: JSON.stringify(record) }))
    assert.equal(response.status, 200)
  }
  const pathID = webID(reply.id)
  const conflict = pathID.slice(0, 8) + 'A'.repeat(35)
  await fs.writeFile(join(dataDir, 'aliases.json'), JSON.stringify([[pathID.slice(0, 8), conflict]]))
  const options = { origin, dataDir, readRecords: archive.readRecords, readMedia: request => {
    assert.equal(request.method, 'HEAD')
    if (request.url === origin + '/media/' + audioID) {
      return new Response(null, { headers: { 'Content-Type': 'audio/mpeg' } })
    }
    if (request.url === origin + '/media/' + videoID) {
      return new Response(null, { headers: { 'Content-Type': 'video/mp4' } })
    }
    if (request.url === origin + '/blobs/' + encodeURIComponent('D'.repeat(43) + '=')) {
      return new Response(null, { headers: { 'Content-Type': 'image/png' } })
    }
    if (request.url !== origin + '/media/' + image) return new Response(null, { status: 404 })
    return new Response(null, { headers: { 'Content-Type': 'image/png' } })
  } }
  let share = await createPublicShare(options)
  const request = (path, method) => share(new Request(origin + path, { method }))
  assert.equal(await request('/'), null)
  const home = await createPublicShare({ ...options, siteFeedAuthor: parent.author })
  const homepage = await home(new Request(origin))
  const homeHTML = await homepage.text()
  assert.equal(homepage.status, 200)
  assert.ok(homeHTML.includes('<link rel="canonical" href="' + origin + '/">'))
  assert.ok(homeHTML.includes('Parent post'))
  assert.ok(homeHTML.includes('I&#39;m here &amp; well'))
  assert.ok(homeHTML.includes('I&#39;m here &amp; safe &lt;script&gt;'))
  assert.ok(!homeHTML.includes('&amp;#39;'))
  assert.ok(!homeHTML.includes('<script>'))
  assert.ok(!homeHTML.includes('Unavailable photo'))
  assert.ok(homeHTML.includes('/app?interact=reply#' + parent.id))
  assert.ok(homeHTML.includes('/app?interact=follow#' + parent.author))
  assert.ok(homeHTML.includes('Join the conversation'))
  assert.ok(homeHTML.includes('name="apds-browser-database" content="wiredove-shadcn-preview-archive"'))
  assert.ok(homeHTML.includes('src="/client/ui/share-home.js"'))
  assert.ok(homeHTML.includes('Open ANProto App'))
  const homeMark = homeHTML.match(/<span class="bar-brand" role="img" aria-label="ANProto">(<svg[\s\S]*?<\/svg>)<\/span>/)?.[1]
  assert.ok(homeMark?.includes('<path d="' + anprotoMark.path + '"'))
  assert.ok(homeMark.includes('stroke="currentColor"'))
  assert.ok(homeMark.includes('<circle cx="' + anprotoMark.eye.cx + '"'))
  assert.ok(!homeMark.includes('M16 7h.01'))
  assert.ok(homeHTML.includes('aria-label="About ANProto"'))
  assert.ok(homeHTML.includes('role="tooltip"'))
  assert.ok(homeHTML.includes('href="https://example.org/"'))
  assert.ok(!homeHTML.includes('javascript:alert'))
  assert.ok(homeHTML.includes('href="/' + webID(parent.id) + '"'))
  const head = await home(new Request(origin, { method: 'HEAD' }))
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  const detail = await home(new Request(origin + '/' + webID(parent.id)))
  assert.ok((await detail.text()).includes('/app?interact=reply#' + parent.id))
  const issue = id => request('/api/share?id=' + id, 'POST').then(response => response.json())
  const [a, b] = await Promise.all([issue(pathID), issue(pathID)])
  assert.equal(a.url, origin + '/' + pathID.slice(0, 9))
  assert.deepEqual(a, b)

  share = await createPublicShare(options)
  assert.equal((await issue(pathID)).url, a.url)
  assert.equal((await request('/' + pathID.slice(0, 8))).status, 404)
  const response = await request('/' + pathID.slice(0, 9))
  const html = await response.text()
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/)
  assert.match(response.headers.get('content-security-policy'), /script-src 'self'/)
  assert(!html.includes('/client/ui/share-home.js'))
  assert(html.includes('<script type="module" src="/client/ui/share-gallery.js"></script>'))
  assert(html.includes('<div data-share-gallery><img src="/media/' + image))
  assert(html.includes('<meta property="og:url" content="' + origin + '/' + pathID + '">'))
  assert(html.includes('<meta property="og:image" content="' + origin + '/media/' + image + '">'))
  assert(html.includes('<img src="/media/' + image + '" alt="Verified [photo] &amp; caption" loading="lazy">'))
  assert(html.includes('Unavailable photo'))
  assert(!html.includes('/media/' + 'C'.repeat(43)))
  assert(html.includes('href="https://example.org/"'))
  assert(html.includes('Parent post'))
  assert(!html.includes('>Parent message<'))
  assert(html.includes('Author &lt;name&gt;'))
  assert(!html.includes('<script>'))
  assert(html.includes('aria-label="Author &lt;name&gt;">AU</a>'))
  const withPhotoHTML = await (await request('/' + webID(withPhoto.id))).text()
  assert(withPhotoHTML.includes('<a class="avatar" href="/' + webID(reply.author) + '" aria-label="Author &lt;name&gt;"><img src="/media/' + image + '" alt=""'))
  const barePhotoHTML = await (await request('/' + webID(barePhoto.id))).text()
  assert(barePhotoHTML.includes('<a class="avatar" href="/' + webID(reply.author) + '" aria-label="Author &lt;name&gt;"><img src="/blobs/' + 'D'.repeat(43) + '%3D" alt=""'))
  const noPhotoHTML = await (await request('/' + webID(noPhoto.id))).text()
  assert(noPhotoHTML.includes('aria-label="Author &lt;name&gt;">AU</a>'))
  assert(!noPhotoHTML.includes('<img src="/media/' + 'C'.repeat(43) + '"'))
  assert(!noPhotoHTML.includes('/blobs/'))
  assert(html.includes(homeMark))
  assert(!html.includes('M16 7h.01'))
  assert(html.includes('aria-label="App" title="App"'))
  assert(html.includes('M5 12h14'))
  assert(!html.includes('/dove_sm.png'))
  assert(html.includes('href="/?enter=shared#' + reply.id + '"'))
  assert(html.includes('class="date" href="/?enter=shared#' + reply.id + '"'))
  assert(html.includes('class="date" href="/?enter=shared#' + parent.id + '"'))
  assert.equal((await request('/' + pathID, 'HEAD')).body, null)
  assert.equal((await request('/api/share?id=' + pathID)).status, 405)
  assert.equal((await request('/' + pathID, 'POST')).status, 405)
  const profile = await issue(webID(reply.author))
  assert.equal(new URL(profile.url).pathname.length, 9)
  const profileHTML = await (await request(new URL(profile.url).pathname)).text()
  assert(profileHTML.includes('<h1>'))
  assert(profileHTML.includes('I&#39;m here &amp; well'))
  assert(profileHTML.includes('My site'))
  assert(profileHTML.includes('Join the conversation'))
  assert(profileHTML.includes('href="/?enter=shared#' + reply.author + '"'))
  assert(profileHTML.includes('/wiredove-share-bird.png'))
  const records = await (await request('/api/public-record?id=' + pathID)).json()
  assert.deepEqual(records.records.map(record => record.id), [reply.id, parent.id])

  const audioResponse = await request('/' + webID(audio.id))
  assert.match(audioResponse.headers.get('content-security-policy'), /media-src 'self'/)
  const audioHTML = await audioResponse.text()
  assert(audioHTML.includes('<audio controls preload="metadata" src="/media/' + audioID + '" aria-label="Voice &amp; notes.mp3">'))
  assert(audioHTML.includes('Audio caption'))
  assert(!audioHTML.includes('/#' + audioID))
  const videoHTML = await (await request('/' + webID(video.id))).text()
  assert(videoHTML.includes('<video controls playsinline preload="metadata" src="/media/' + videoID + '" aria-label="Phone clip.mp4">'))
  assert(!videoHTML.includes('/#' + videoID))
  share = await createPublicShare({ ...options, readMedia: undefined })
  const unavailableAudio = await (await request('/' + webID(audio.id))).text()
  assert(unavailableAudio.includes('Voice &amp; notes.mp3 (Audio unavailable)'))
  assert(!unavailableAudio.includes('<audio'))
  const unavailableVideo = await (await request('/' + webID(video.id))).text()
  assert(unavailableVideo.includes('Phone clip.mp4 (Video unavailable)'))
  assert(!unavailableVideo.includes('<video'))

  const appOrigin = 'http://127.0.0.1:5176'
  share = await createPublicShare({ ...options, appOrigin })
  const prototypeHTML = await (await request('/' + pathID)).text()
  assert(prototypeHTML.includes('href="' + appOrigin + '/#' + reply.id + '" aria-label="App"'))
  assert(prototypeHTML.includes('class="date" href="' + appOrigin + '/#' + parent.id + '"'))
  const prototypeProfile = await (await request(new URL(profile.url).pathname)).text()
  assert(prototypeProfile.includes('href="' + appOrigin + '/#' + reply.author + '" aria-label="App"'))
})
