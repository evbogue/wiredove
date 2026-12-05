import { attachmentDisplayBody, isAndFSPlayableMedia } from '../client/andfs.js'
import { isMessageHash } from '../client/protocol.js'
import { anprotoMark } from '../client/ui/anproto-mark.js'
import { human } from '../client/ui/format.js'
import { parseMessageBody } from '../client/ui/body.js'
import { safeLinkURL } from '../client/ui/image-source.js'

const icon = paths => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths.map(d => `<path d="${d}"/>`).join('')}</svg>`
const bird = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="${anprotoMark.strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${anprotoMark.path}"/><circle cx="${anprotoMark.eye.cx}" cy="${anprotoMark.eye.cy}" r="${anprotoMark.eye.r}" fill="currentColor" stroke="none"/></svg>`
// Lucide ArrowRight.
const appIcon = icon(['M5 12h14', 'm12 5 7 7-7 7'])
// Lucide CircleHelp, matching the in-app HelpPopover.
const helpIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>`

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char])
const altText = value => String(value ?? '').replace(/&(?:amp|quot|lt|gt|#(?:39|38|91|92|93));/g, entity => ({
  '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>', '&#39;': "'", '&#38;': '&',
  '&#91;': '[', '&#92;': '\\', '&#93;': ']',
})[entity])
const nameOf = post => (typeof post.parsed?.name === 'string' && post.parsed.name.trim()) || post.author.slice(0, 12)
const clip = (value, max) => Array.from(value.trim().replace(/\s+/g, ' ')).slice(0, max).join('')

function textFrom(blocks) {
  return blocks.flatMap(block => [
    ...(block.units || []).map(unit => unit.literal ? unit.text || '' : altText(unit.text)),
    ...(block.images || []).map(image => altText(image.alt)),
    block.code || '',
    ...(block.children ? [textFrom(block.children)] : []),
  ]).join(' ')
}

function markdownHTML(blocks, webID, imagePaths) {
  return blocks.map(block => {
    if (block.images) return '<div data-share-gallery>' + block.images.map(image => {
      const path = imagePaths.get(image.src)
      return path ? '<img src="' + escape(path) + '" alt="' + escape(altText(image.alt)) + '" loading="lazy">' : escape(altText(image.alt))
    }).join(' ') + '</div>'
    if (block.tag === 'hr') return '<hr>'
    if (block.code !== undefined) return '<pre><code>' + escape(block.code) + '</code></pre>'
    const inline = (block.units || []).map(unit => {
      if (unit.br) return '<br>'
      const value = unit.literal ? unit.text : altText(unit.text)
      let text = unit.code ? '<code>' + escape(value) + '</code>' : escape(value)
      for (const wrap of [...(unit.parents || [])].reverse()) {
        if (wrap.tag === 'a') {
          const raw = altText(wrap.href)
          const ref = raw.replace(/^\/?#/, '')
          const url = isMessageHash(ref) ? '/' + webID(ref) : safeLinkURL(raw)
          if (url && !url.startsWith('#')) text = '<a href="' + escape(url) + '" rel="noreferrer">' + text + '</a>'
        } else {
          text = '<' + wrap.tag + '>' + text + '</' + wrap.tag + '>'
        }
      }
      return text
    }).join('')
    const children = block.children ? markdownHTML(block.children, webID, imagePaths) : ''
    const start = block.tag === 'ol' && Number.isSafeInteger(block.start) ? ' start="' + block.start + '"' : ''
    return '<' + block.tag + start + '>' + inline + children + '</' + block.tag + '>'
  }).join('')
}

function card(post, webID, imagePaths, appHref, playbackPaths, avatarPath, sitePage) {
  const author = nameOf(post)
  const initials = Array.from(author).slice(0, 2).join('').toUpperCase()
  const date = new Date(post.timestamp)
  const playable = isAndFSPlayableMedia(post.parsed)
  const tag = post.parsed.type === 'video' ? 'video' : 'audio'
  const kind = tag === 'video' ? 'Video' : 'Audio'
  const label = escape(post.parsed.media_name || kind)
  const path = playbackPaths.get(post.id)
  const inline = tag === 'video' ? ' playsinline' : ''
  const player = path ? `<div class="playback"><span>${label}</span><${tag} controls${inline} preload="metadata" src="${escape(path)}" aria-label="${label}"></${tag}></div>`
    : playable ? `<p>${label} (${kind} unavailable)</p>` : ''
  const body = playable ? attachmentDisplayBody(post.parsed) : post.parsed.body
  const avatar = avatarPath
    ? `<img src="${escape(avatarPath)}" alt="" loading="lazy">`
    : escape(initials)
  return `<article class="card"><header class="card-header">
    <a class="avatar" href="/${webID(post.author)}" aria-label="${escape(author)}">${avatar}</a>
    <div><a class="author" href="/${webID(post.author)}">${escape(author)}</a>
    <a class="date" href="${escape(sitePage ? '/' + webID(post.id) : appHref(post.id))}"><time datetime="${date.toISOString()}" title="${date.toISOString()}">${human(post.timestamp)}</time></a></div>
  </header><div class="body">${markdownHTML(parseMessageBody(body), webID, imagePaths)}${player}</div>${sitePage ? `<footer class="site-actions"><a href="/app?interact=reply#${escape(post.id)}">Reply</a></footer>` : ''}</article>`
}

export function renderSharePage({ canonicalOrigin, canonical, id, post, profile, parent, items, webID, appHref, homepage, sitePage, browserDatabase, previewImage, imagePaths, playbackPaths, avatarPaths, profileAvatar }) {
  const name = nameOf(post || profile)
  const title = clip(name, 100) + (homepage ? '' : ' on Wiredove')
  const parsed = (post || profile).parsed
  const body = homepage ? parsed.bio : isAndFSPlayableMedia(parsed) ? attachmentDisplayBody(parsed) : parsed.body
  const description = clip(textFrom(parseMessageBody(body || '')), 200) || title
  const image = canonicalOrigin + (previewImage?.path || '/wiredove-share-bird.png')
  const imageAlt = altText(previewImage?.alt) || 'Wiredove'
  const avatarFor = item => avatarPaths?.get(item.id)
  const profileAvatarImage = profileAvatar
    ? `<img src="${escape(profileAvatar)}" alt="" loading="lazy">`
    : escape(Array.from(name).slice(0, 2).join('').toUpperCase())
  const followHref = homepage ? '/app?interact=follow#' + id : appHref(id)
  const shortKey = id.slice(0, 8) + '…' + id.slice(-5)
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<link rel="canonical" href="${escape(canonical)}"><link rel="stylesheet" href="/public-share.css">
<meta property="og:type" content="website"><meta property="og:site_name" content="Wiredove">
<meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}">
<meta property="og:url" content="${escape(canonical)}"><meta property="og:image" content="${image}">
<meta property="og:image:alt" content="${escape(imageAlt)}"><meta name="twitter:card" content="${previewImage ? 'summary_large_image' : 'summary'}">
${homepage ? `<meta name="apds-browser-database" content="${escape(browserDatabase || 'wiredove-shadcn-preview-archive')}"><script type="module" src="/client/ui/share-home.js"></script>` : ''}
<link rel="stylesheet" href="/client/ui/image-gallery.css"><script type="module" src="/client/ui/share-gallery.js"></script>
</head><body>
<header class="bar"><div><span class="bar-brand" role="img" aria-label="ANProto">${bird}</span>
<a class="button" href="${escape(appHref(id))}" aria-label="App" title="App">${appIcon}</a></div></header>
<main>
${post ? `${parent ? '<section aria-label="Parent message">' + card(parent, webID, imagePaths, appHref, playbackPaths, avatarFor(parent)) + '</section>' : ''}${card(post, webID, imagePaths, appHref, playbackPaths, avatarFor(post), sitePage)}`
      : `<section class="card profile"><header class="profile-header"><a class="avatar profile-avatar" href="/${webID(profile.author)}" aria-label="${escape(name)}">${profileAvatarImage}</a><div class="profile-heading"><h1>${escape(name)}</h1><code class="key" title="${escape(id)}">${escape(shortKey)}</code></div><a class="profile-follow" href="${escape(followHref)}">Follow</a></header>
      ${typeof profile.parsed.bio === 'string' ? '<div class="body">' + markdownHTML(parseMessageBody(profile.parsed.bio), webID, imagePaths) + '</div>' : ''}
      ${(profile.parsed.links || []).length ? `<ul class="profile-links" aria-label="Profile links">${profile.parsed.links.map(({ url, label }) =>
        `<li><a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)} ↗</a></li>`).join('')}</ul>` : ''}
      </section><section class="card join-card"><div><div class="join-heading"><h2>Join the conversation</h2><span class="anproto-help"><button type="button" aria-label="About ANProto" aria-describedby="anproto-explanation">${helpIcon}</button><span id="anproto-explanation" role="tooltip">ANProto uses public keys and signatures to verify who created a post. Your private key lets you sign your own posts.</span></span></div><p>Follow ${escape(name)}, reply to posts, and share your own in the ANProto App.</p></div><a class="join-button" href="${escape(followHref)}">Open ANProto App ${appIcon}</a></section>${items.map(item => card(item, webID, imagePaths, appHref, playbackPaths, avatarFor(item), sitePage)).join('')}`}
</main></body></html>`
}
