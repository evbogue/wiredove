import test from 'node:test'
import assert from 'node:assert/strict'
import { makeWs, sendWs, stopNetwork, getRelayStatus } from '../websocket.js'

test('HTTP fallback preserves backoff, outgoing order and exact bytes', async t => {
  const originalFetch = globalThis.fetch
  const OriginalWebSocket = globalThis.WebSocket
  const sent = []
  let attempts = 0
  globalThis.WebSocket = class {
    static OPEN = 1
    static CONNECTING = 0
    readyState = 0
    close() { this.readyState = 3; this.onclose?.() }
  }
  globalThis.fetch = async (url, options = {}) => {
    if (options.method === 'POST') {
      sent.push(options.body)
      if (++attempts === 1) return new Response('', { status: 503 })
      return Response.json({ messages: [] })
    }
    return Response.json({ messages: [], nextSince: 0 })
  }
  t.after(() => { stopNetwork(); globalThis.fetch = originalFetch; globalThis.WebSocket = OriginalWebSocket })
  const relay = 'wss://relay.example/'
  await makeWs(relay, { waitForReady: false, waitForInitialPoll: true })
  assert.equal(getRelayStatus(relay).polling, 'Active')
  const body = 'signed fixture bytes'
  const second = 'another signed fixture'
  await sendWs(body)
  await sendWs(second)
  assert.deepEqual(sent, [body], 'new outgoing bytes should not bypass retry backoff')
  await new Promise(resolve => setTimeout(resolve, 1200))
  assert.deepEqual(sent, [body, body, second])
})
