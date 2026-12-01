// The public page remains usable if storage is unavailable or JavaScript is off.
// Check for the key's presence without reading or transmitting its contents.
async function hasIdentity(name) {
  try {
    const exists = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name)
      request.onupgradeneeded = () => request.transaction.abort()
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        if (!db.objectStoreNames.contains('kv')) { db.close(); resolve(false); return }
        const tx = db.transaction('kv', 'readonly')
        const count = tx.objectStore('kv').count('keypair')
        tx.oncomplete = () => { db.close(); resolve(count.result > 0) }
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error) }
      }
    })
    if (exists) return true
  } catch { /* Check the legacy Cache API store below. */ }
  try {
    if (!('caches' in globalThis) || !(await caches.has(name))) return false
    return Boolean(await (await caches.open(name)).match('http://localhost:8000/keypair'))
  } catch { return false }
}

const database = document.querySelector('meta[name="apds-browser-database"]')?.content
if (database && await hasIdentity(database)) {
  document.cookie = 'anproto-app=1; Path=/; Max-Age=31536000; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '')
  if (document.cookie.split(';').some(part => part.trim() === 'anproto-app=1')) location.reload()
}
