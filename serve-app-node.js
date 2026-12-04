import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWiredoveHandler, createWorkspaceGitGateway } from './legacy-wiredove/server/handler.js'
import { createNodeServer } from './legacy-wiredove/server/node-http.js'
import { createStaticHandler } from './legacy-wiredove/server/static.js'

const project = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(project, 'anproto-app/dist')
const {
  DATA_DIR, HOST = '127.0.0.1', PORT = '8793', SITE_TITLE, APDS_RELAY_URL, APDS_ALTERNATE_RELAY_URL, APDS_BROWSER_DATABASE,
  VAPID_CONFIG_PATH, WIREDOVE_PUBLIC_SHARE_ORIGIN, WIREDOVE_PUBLIC_SHARE_APP_ORIGIN, SITE_FEED_AUTHOR,
} = process.env

if (!DATA_DIR) throw new Error('Set DATA_DIR to a dedicated ANProto App state directory')
const escapeHtml = value => value.replace(/[&<>"]/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
})[character])
let shell = await readFile(resolve(root, 'index.html'), 'utf8')
if (SITE_TITLE?.trim()) {
  shell = shell.replace(/<title>[^<]*<\/title>/, () => '<title>' + escapeHtml(SITE_TITLE.trim()) + '</title>')
}
for (const [name, address] of Object.entries({ APDS_RELAY_URL, APDS_ALTERNATE_RELAY_URL })) {
  if (address && !['ws:', 'wss:'].includes(new URL(address).protocol)) {
    throw Error(name + ' must be a WebSocket URL')
  }
}
const siteMetadata = [
  ['anproto-record-sync', process.env.ANPROTO_RECORD_SYNC === '1' ? '1' : ''],
  ['apds-relay', APDS_RELAY_URL], ['apds-alternate-relay', APDS_ALTERNATE_RELAY_URL],
  ['apds-browser-database', APDS_BROWSER_DATABASE],
  ['public-share-origin', WIREDOVE_PUBLIC_SHARE_ORIGIN || WIREDOVE_PUBLIC_SHARE_APP_ORIGIN],
  ['author-homepage', SITE_FEED_AUTHOR ? '1' : ''],
].filter(([, value]) => value).map(([name, value]) =>
  '<meta name="' + name + '" content="' + escapeHtml(value) + '">').join('\n')
if (siteMetadata) shell = shell.replace('</head>', () => siteMetadata + '\n</head>')
const backend = await createWiredoveHandler({
  root,
  siteFeedAuthor: SITE_FEED_AUTHOR,
  env: { ...process.env, DATA_DIR: resolve(DATA_DIR), VAPID_CONFIG_PATH: VAPID_CONFIG_PATH ? resolve(VAPID_CONFIG_PATH) : resolve(DATA_DIR, 'vapid.json') },
})
const shareAssets = createStaticHandler({ root: resolve(project, 'legacy-wiredove') })
const shareAssetPaths = new Set([
  '/public-share.css', '/wiredove-share-bird.png',
  '/client/ui/share-palette.css', '/vendor/source-sans-3/source-sans-3-latin-wght-normal.woff2',
  '/client/ui/share-gallery.js', '/client/ui/image-gallery.js', '/client/ui/image-popover.js',
  '/client/ui/share-home.js',
  '/client/ui/image-source.js', '/client/ui/styles.js', '/client/ui/image-gallery.css',
  '/client/andfs.js', '/vendor/andfs/andfs.js', '/vendor/andfs/stores.js',
  '/vendor/material-symbols/outlined-v382.ttf',
])
const apiPaths = new Set(['/api/application', '/api/record-sync', '/api/record-sync/tips', '/api/media', '/api/share'])
const notificationWrites = new Set(['/api/notifications/subscribe', '/api/notifications/unsubscribe'])
const previewFiles = new Set(['/post-notifications.js', '/vapid-public-key', '/manifest.webmanifest', '/dove512x512.png',
  '/anproto-icon.svg', '/anproto-icon-16.png', '/anproto-apple-touch.png', '/anproto-app-192.png', '/anproto-app-512.png',
])
const readPaths = /^(?:\/(?:blobs|media)\/.+|\/api\/(?:public-record|git\/.+)|\/sync\/status|\/[A-Za-z0-9_-]{8,43})$/

const sourceRepo = process.env.ANPROTO_GIT_REPO
const sourceGateway = createWorkspaceGitGateway(process.env.ANPROTO_GIT_UPSTREAM)
if ((sourceRepo || sourceGateway) && (!sourceGateway || !/^[A-Za-z0-9_-]{43}$/.test(sourceRepo || ''))) {
  throw Error('Set ANPROTO_GIT_REPO and ANPROTO_GIT_UPSTREAM for the source gateway')
}
const repositoryGateways = new Map(sourceGateway ? [[sourceRepo, sourceGateway]] : [])
if (process.env.ANPROTO_GIT_REPOSITORIES) {
  const repositories = JSON.parse(process.env.ANPROTO_GIT_REPOSITORIES)
  if (!repositories || typeof repositories !== 'object' || Array.isArray(repositories)) {
    throw Error('ANPROTO_GIT_REPOSITORIES must map full repository IDs to upstream origins')
  }
  for (const [id, origin] of Object.entries(repositories)) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(id) || repositoryGateways.has(id) || typeof origin !== 'string' || !origin) {
      throw Error('Invalid or duplicate repository in ANPROTO_GIT_REPOSITORIES')
    }
    repositoryGateways.set(id, createWorkspaceGitGateway(origin))
  }
}

const server = createNodeServer(async request => {
  const { pathname, search } = new URL(request.url)
  const read = request.method === 'GET' || request.method === 'HEAD'
  const returning = (request.headers.get('cookie') || '').split(';').some(part => part.trim() === 'anproto-app=1')
  if (read && SITE_FEED_AUTHOR && (pathname === '/' || pathname === '/index.html') && !returning) {
    const response = await backend(request)
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.set('Vary', 'Cookie')
    return response
  }
  if (read && (pathname === '/' || pathname === '/index.html' || (SITE_FEED_AUTHOR && pathname === '/app'))) {
    return new Response(request.method === 'HEAD' ? null : shell, { headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', 'vary': 'Cookie',
    } })
  }
  const transport = /^\/git\/([A-Za-z0-9_-]{43})\.git\/(.*)$/.exec(pathname)
  const browse = /^\/(?:api\/)?git\/([A-Za-z0-9_-]{43})\//.exec(pathname)
  if (repositoryGateways.size && (transport || browse)) {
    const gateway = repositoryGateways.get((transport || browse)[1])
    const advertise = request.method === 'GET' && transport?.[2] === 'info/refs' && search === '?service=git-upload-pack'
    const fetchPack = request.method === 'POST' && transport?.[2] === 'git-upload-pack' && !search
    if (gateway && (advertise || fetchPack || (read && browse))) {
      return await gateway(request) || new Response(null, { status: 404 })
    }
    return new Response(null, { status: 404 })
  }
  if (sourceGateway && request.method === 'GET' && pathname === '/gossip/poll') {
    return await sourceGateway(request) || new Response(null, { status: 404 })
  }
  if (shareAssetPaths.has(pathname)) return shareAssets(request)
  if ((request.method === 'POST' && notificationWrites.has(pathname)) || apiPaths.has(pathname) || (read && readPaths.test(pathname))
      || (read && (previewFiles.has(pathname) || pathname.startsWith('/assets/')))) {
    return backend(request)
  }
  return new Response(null, { status: 404 })
})

server.listen(Number(PORT), HOST, () => {
  console.log(`ANProto App listening on ${HOST}:${PORT}`)
})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  server.close(error => { process.exitCode = error ? 1 : 0 })
  setTimeout(() => server.closeAllConnections(), 5000).unref()
})
