const fallbackNotificationIcon = '/dove512x512.png'

async function notificationIcon(paths) {
  if (Array.isArray(paths)) {
    for (const path of paths.slice(0, 2)) {
      if (typeof path !== 'string' || !/^\/(?:media\/[A-Za-z0-9_-]{43}|blobs\/(?:[A-Za-z0-9]|%2B|%2F){43}%3D)$/.test(path)) continue
      try {
        const response = await fetch(path, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(2000) })
        if (response.ok && /^image\/(?:png|jpeg|webp|gif)(?:;|$)/i.test(response.headers.get('content-type') || '')) return path
      } catch {
        // An unavailable avatar must not suppress the notification.
      }
    }
  }
  return fallbackNotificationIcon
}

self.addEventListener('push', event => {
  let post
  try { post = event.data?.json() } catch { return }
  if (!/^[A-Za-z0-9+/]{43}=$/.test(post?.hash) || !(post.expiresAt > Date.now())) return
  event.waitUntil((async () => {
    const icon = await notificationIcon(post.avatarPaths)
    if (post.expiresAt <= Date.now()) return
    await self.registration.showNotification(post.title, {
      vibrate: [200], icon, body: post.body, tag: post.hash, data: { hash: post.hash },
    })
  })())
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const url = new URL(self.registration.scope)
  url.hash = event.notification.data.hash
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window' })
    const tab = windows.find(client => client.url === url.href) || windows[0]
    if (tab && (tab.url === url.href || await tab.navigate(url.href))) return tab.focus()
    return self.clients.openWindow(url.href)
  })())
})
