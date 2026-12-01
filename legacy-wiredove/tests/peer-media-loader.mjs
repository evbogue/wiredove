// Preload for the peer-media test: registers the resolve hook that stubs
// './social' for peer-media.js (see peer-media-hooks.mjs).
import { register } from 'node:module'

register('./peer-media-hooks.mjs', import.meta.url)
