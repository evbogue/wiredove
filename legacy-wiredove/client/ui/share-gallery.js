import { createImageGallery } from './image-gallery.js'

// Public pages follow the system unless the visitor chose an app override.
try {
  const theme = localStorage.getItem('wiredove-shadcn:theme')
  if (theme === 'light' || theme === 'dark') document.documentElement.style.colorScheme = theme
} catch { /* Keep the system preference when storage is unavailable. */ }

// Keep the server-rendered images as a no-JavaScript fallback. Only enhance
// verified same-origin image paths that the share renderer already exposed.
for (const group of document.querySelectorAll('[data-share-gallery]')) {
  const nodes = [...group.querySelectorAll('img')]
  if (!nodes.length) continue
  const sources = new Map(nodes.map((image, index) => ['share-image-' + index, image.src]))
  const images = nodes.map((image, index) => ({ src: 'share-image-' + index, alt: image.alt }))
  const gallery = createImageGallery({ images, layout: 'card', document,
    mediaOptions: { resolveLocalBlob: src => sources.get(src) } })
  nodes[0].before(gallery)
  nodes.forEach(image => image.remove())
}
