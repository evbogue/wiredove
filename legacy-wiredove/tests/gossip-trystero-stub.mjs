// Fake Trystero room for the gossip test: joinRoom returns a room the test
// can inspect; no WebRTC, no network. The test reads lastRoom after makeRoom.
export let lastRoom = null

export function joinRoom(config, pubkey) {
  const handlers = {}
  const sends = { hash: [], blob: [] }
  const room = {
    sends,
    handlers,
    getPeers: () => ({ 'peer-a': {}, 'peer-b': {}, 'peer-c': {} }),
    makeAction(name) {
      const send = (...args) => { sends[name].push(args) }
      const on = handler => { handlers[name] = handler }
      return [send, on]
    },
    onPeerJoin(handler) { handlers.join = handler },
    onPeerLeave(handler) { handlers.leave = handler },
    leave: async () => {}
  }
  lastRoom = room
  return room
}
