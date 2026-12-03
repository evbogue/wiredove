import { chan, getPeers, hasRoom, makeRoom, stopRoom } from '../../legacy-wiredove/gossip.js'
import { resumeQueue } from '../../legacy-wiredove/network_queue.js'
import { makeWs, stopWs } from '../../legacy-wiredove/websocket.js'
import { acceptPeerBlob, primePeerFeed } from './peer-sync'
import { preparePeerStorage } from './peer-apds'
import { attachMediaRoom, setMediaRelay } from './peer-media'

export const defaultRelay = document.querySelector('meta[name="apds-relay"]')?.content || 'wss://pub.wiredove.net/'
const relayPreference = 'wiredove-shadcn:default-relay-enabled'
const roomPreference = 'wiredove-shadcn:trystero-enabled'
let startup
const stopHeadDiscovery = new Map()
let detachMediaRoom

export function additionalTipSources() {
  return [...stopHeadDiscovery.keys()].filter(relay => relay !== defaultRelay).map(relay => {
    const origin = relay.replace(/^ws/, 'http')
    return {
      tipsURL: new URL('/gossip/heads/v2', origin),
      recordsURL: new URL('/records/sync', origin),
    }
  })
}

function defaultEnabled(key) {
  try { return localStorage.getItem(key) !== 'false' }
  catch { return true }
}

function savePreference(key, enabled) {
  try { localStorage.setItem(key, String(enabled)) }
  catch { /* The connection can still be changed for this tab. */ }
}

async function updateRelay(url, enabled, beforePoll) {
  if (!enabled) {
    stopHeadDiscovery.get(url)?.()
    stopHeadDiscovery.delete(url)
    setMediaRelay(url, false)
    stopWs(url)
    return
  }

  await preparePeerStorage()
  resumeQueue()
  try {
    await makeWs(url, { waitForReady: false, catchUp: false, startNow: true, beforePoll, acceptBlob: acceptPeerBlob })
    setMediaRelay(url, true)
    if (!stopHeadDiscovery.has(url)) stopHeadDiscovery.set(url, await primePeerFeed(url))
  } catch (error) {
    stopWs(url)
    throw error
  }
}

async function updateRoom(enabled) {
  if (!enabled) {
    detachMediaRoom?.()
    detachMediaRoom = undefined
    await stopRoom()
    return
  }

  await preparePeerStorage()
  if (hasRoom()) return
  resumeQueue()
  await makeRoom('wiredovev1', { acceptBlob: acceptPeerBlob })
  try {
    detachMediaRoom = attachMediaRoom(chan, () => getPeers().filter(peer => peer.enabled).map(peer => peer.id))
  } catch (error) {
    await stopRoom()
    throw error
  }
}

export function startDefaultPeers() {
  if (startup) return startup
  const enabled = defaultEnabled(relayPreference)
  const recent = Promise.resolve()
  startup = Promise.allSettled([
    enabled ? updateRelay(defaultRelay, true, recent) : recent,
    defaultEnabled(roomPreference) ? updateRoom(true) : undefined,
  ]).then(results => {
    for (const result of results) {
      if (result.status === 'rejected') console.warn('Could not start a default peer connection', result.reason)
    }
  })
  return startup
}

export async function setRelayEnabled(url, enabled) {
  await startDefaultPeers()
  await updateRelay(url, enabled)
  if (url === defaultRelay) savePreference(relayPreference, enabled)
}

export async function setRoomEnabled(enabled) {
  await startDefaultPeers()
  await updateRoom(enabled)
  savePreference(roomPreference, enabled)
}
