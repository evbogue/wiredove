// Resolve hook for the gossip test. gossip.js imports the APDS store, the
// Trystero bundle and the moderation module, none of which load in Node.
// Redirect just those imports (from gossip.js only) to stubs; every other
// import resolves normally.
const stubs = {
  apds: './gossip-apds-stub.mjs',
  './trystero-torrent.min.js': './gossip-trystero-stub.mjs',
  './moderation.js': './gossip-moderation-stub.mjs'
}

export async function resolve(specifier, context, nextResolve) {
  if ((context.parentURL?.endsWith('legacy-wiredove/gossip.js') || context.parentURL?.endsWith('legacy-wiredove/websocket.js')) && stubs[specifier]) {
    return { url: new URL(stubs[specifier], import.meta.url).href, shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
