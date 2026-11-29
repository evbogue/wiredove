// Export content-addressed browser data without exporting the private identity.
const hashKey = value => typeof value === 'string' && /^[A-Za-z0-9+/_=-]{43,44}$/.test(value)

async function readStore(name, storeName, accept = () => true) {
  if (!globalThis.indexedDB) return []
  return new Promise((resolve, reject) => {
    let created = false
    const request = indexedDB.open(name)
    request.onupgradeneeded = () => { created = true; request.transaction.abort() }
    request.onerror = () => created ? resolve([]) : reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(storeName)) { db.close(); resolve([]); return }
      const rows = []
      const tx = db.transaction(storeName, 'readonly')
      const cursor = tx.objectStore(storeName).openCursor()
      cursor.onsuccess = () => {
        const entry = cursor.result
        if (!entry) return
        if (accept(entry.key)) rows.push([entry.key, entry.value])
        entry.continue()
      }
      tx.oncomplete = () => { db.close(); resolve(rows) }
      tx.onerror = () => { db.close(); reject(tx.error) }
      tx.onabort = () => { db.close(); reject(tx.error || Error('Database export interrupted')) }
    }
  })
}

async function encode(value) {
  if (typeof value === 'string') return { encoding: 'text', data: value }
  let bytes
  if (value instanceof Blob) bytes = new Uint8Array(await value.arrayBuffer())
  else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value)
  else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  else throw Error('Unsupported stored data type')
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return { encoding: 'base64', data: btoa(binary) }
}

export async function exportBrowserData() {
  const entries = []
  for (const [key, value] of await readStore('wiredovedbversion1', 'kv', hashKey)) {
    entries.push({ store: 'apds', key, ...await encode(value) })
  }
  if (globalThis.caches && (await caches.keys()).includes('wiredovedbversion1')) {
    const cache = await caches.open('wiredovedbversion1')
    for (const request of await cache.keys()) {
      const prefix = 'http://localhost:8000/'
      if (!request.url.startsWith(prefix)) continue
      const key = request.url.slice(prefix.length)
      if (!hashKey(key)) continue
      const response = await cache.match(request)
      if (response) entries.push({ store: 'legacy-cache', key, encoding: 'text', data: await response.text() })
    }
  }
  for (const [key, value] of await readStore('anproto-blobs', 'blobs')) {
    entries.push({ store: 'anproto-blobs', key, ...await encode(value) })
  }
  return { format: 'wiredove-browser-data-v1', exportedAt: new Date().toISOString(), entries }
}

export async function downloadBrowserData() {
  const data = await exportBrowserData()
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `wiredove-browser-data-${new Date().toISOString().slice(0, 10)}.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
  return data.entries.length
}
