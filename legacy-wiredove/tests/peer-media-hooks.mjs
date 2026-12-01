// Resolve hook for the peer-media test. peer-media.js imports the media
// store from anproto-app/src/social.js, which needs a browser (location,
// import.meta.env) at import time. Redirect just that import to a stub;
// every other './social' import resolves normally.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === './social' && context.parentURL.endsWith('anproto-app/src/peer-media.js')) {
    return { url: new URL('./peer-media-social-stub.mjs', import.meta.url).href, shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
