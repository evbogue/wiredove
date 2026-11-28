import { isMessageHash } from '../../legacy-wiredove/client/protocol.js'

export const shortPublicKey = key => key.slice(0, 8) + '…' + key.slice(-5)
export const socialHref = id => '#' + id
export const replyParentId = post => [post.parsed.replyHash, post.parsed.reply].find(isMessageHash)

export function socialTarget(hash) {
  // Recognize links from earlier preview builds as well as Wiredove's bare IDs.
  const [, legacy, value] = /^(author|message|post)\/(.*)$/.exec(hash) || []
  let id
  try { id = decodeURIComponent(legacy ? value : hash) }
  catch { return legacy ? { id: null } : null }
  if (!isMessageHash(id)) return legacy ? { id: null } : null
  return { id, legacy }
}

export function searchQuery(hash) {
  if (!hash.startsWith('?')) return null
  const query = hash.slice(1)
  try { return decodeURIComponent(query) } catch { return query }
}

export function socialRoute(hash, messages, authors, identity) {
  const query = searchQuery(hash)
  if (query !== null) return { kind: 'search', query }
  const target = socialTarget(hash)
  if (!target) return null
  const { id, legacy } = target
  if (!id) return { kind: 'unknown', id: null }
  if (legacy === 'author') return { kind: 'author', id }
  if (legacy || messages.byId.has(id)) return { kind: 'message', id }
  if (id === identity || authors.has(id)) return { kind: 'author', id }
  return { kind: 'unknown', id }
}

export function authorName(post) {
  const name = post.parsed.type !== 'git-repo' && typeof post.parsed.name === 'string' && post.parsed.name.trim()
  return name || post.author.slice(0, 12)
}

export function indexMessages(records) {
  const posts = records.filter(post => !post.parsed.edit)
  const byId = new Map(posts.map(post => [post.id, post]))
  const byAuthor = new Map()
  const replies = new Map()
  const edits = new Map()
  function add(index, id, record) {
    if (!index.has(id)) index.set(id, [])
    index.get(id).push(record)
  }

  for (const post of posts) add(byAuthor, post.author, post)
  for (const post of records) {
    const original = byId.get(post.parsed.edit)
    if (original && original.author === post.author && post.timestamp >= original.timestamp) {
      add(edits, original.id, post)
    }
    const parent = replyParentId(post)
    if (!post.parsed.edit && parent) add(replies, parent, post)
  }
  return { posts, byId, byAuthor, edits, replies }
}

export function collectThread(target, byId, expanded, repliesFor, concealed) {
  const path = new Set([target.id])
  const pathChild = new Map()
  let root = target
  let boundaryId
  while (!concealed(root)) {
    const id = replyParentId(root)
    if (!id || path.has(id)) break
    const parent = byId.get(id)
    if (!parent || concealed(parent)) {
      boundaryId = id
      break
    }
    pathChild.set(id, root.id)
    path.add(id)
    root = parent
  }

  const rows = []
  const seen = new Set([boundaryId])
  const stack = [{ post: root, depth: boundaryId ? 1 : 0 }]
  while (stack.length) {
    const row = stack.pop()
    if (seen.has(row.post.id)) continue
    seen.add(row.post.id)
    rows.push(row)
    if (concealed(row.post) || !(path.has(row.post.id) || expanded.has(row.post.id))) continue
    const replies = repliesFor(row.post)
    const next = pathChild.get(row.post.id)
    for (const post of replies) {
      if (post.id !== next) stack.push({ post, depth: row.depth + 1 })
    }
    if (next) stack.push({ post: byId.get(next), depth: row.depth + 1 })
  }
  return { rows, path, boundaryId }
}
