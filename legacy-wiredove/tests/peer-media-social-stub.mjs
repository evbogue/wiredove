// Stand-in for anproto-app/src/social.js for the peer-media test.
// peer-media.js only needs the media store from it; the serving side
// (onAsk reading the store) is not under test here.
export const previewMediaStore = { get: async () => undefined }
