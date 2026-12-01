// Preload for the gossip test: registers the resolve hook that stubs
// gossip.js's browser/network imports (see gossip-hooks.mjs).
import { register } from 'node:module'

register('./gossip-hooks.mjs', import.meta.url)
