import { attachmentDisplayBody } from '../../legacy-wiredove/client/andfs.js'
import { parseMessageBody } from '../../legacy-wiredove/client/ui/body.js'

const excerpts = new WeakMap()
const sourceLimit = 1600
const excerptLimit = 100

// Use the same Markdown structure as the post, but do not create links, load
// images, or render HTML inside the small context link.
export function replyExcerpt(original, latest = original) {
  if (excerpts.has(latest)) return excerpts.get(latest)

  const body = attachmentDisplayBody({ ...original.parsed, body: latest.parsed.body })
  const parts = []
  let hasImage = false
  function collect(block) {
    if (block.images) {
      hasImage = true
      parts.push(...block.images.map(image => image.title?.trim() || image.alt?.trim() || '').filter(Boolean))
    }
    if (block.code) parts.push(block.code)
    if (block.units) parts.push(block.units.map(unit => unit.br ? ' ' : unit.literal ? '' : unit.text).join(''))
    block.children?.forEach(collect)
  }
  parseMessageBody(body.slice(0, sourceLimit)).forEach(collect)
  const text = parts.join(' ').replace(/\s+/gu, ' ').trim()
    || (hasImage || original.parsed.type === 'image' ? 'Photo'
      : original.parsed.type === 'audio' ? 'Audio'
      : original.parsed.type === 'video' ? 'Video'
      : '')
  const chars = [...text]
  const excerpt = chars.length > excerptLimit
    ? chars.slice(0, excerptLimit - 1).join('').trimEnd() + '…'
    : text
  excerpts.set(latest, excerpt)
  return excerpt
}
