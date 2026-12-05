import { additionalTipSources } from './peer-connections'
import { useFollows } from './hooks/use-follows'
import { ChoosePeople, FollowButton } from './Following'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { ArrowLeft, KeyRound, MessagesSquare, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { usePostPages } from './hooks/use-post-pages'
import { usePreference } from './hooks/use-preview-state'
import { clearComposerDraft, createSiteFeedSync, hostedPreview as hosted, isFeedPost, pendingPost, publishPost, publishProfile, readComposerDraft, readFeed, readGitFeed, readLocalPost, readLocalProfile, readPendingPublication, retryPost, saveComposerDraft } from './social'

import { authorName, collectThread, indexMessages, replyParentId, socialHref, socialRoute } from './messages'
import { DraftAttachmentsPreview, MediaAttachments, MediaPicker } from './MediaAttachments'
import { HelpPopover } from './HelpPopover'
import { MessageAuthorHeader } from './MessageAuthorHeader'
import { PostBody } from './PostBody'
import { PostCard } from './PostCard'
import { replyExcerpt } from './reply-preview.js'
import { VirtualPosts } from './VirtualPosts'
import { gitCardType, gitRepositoryId } from './git-records'
import { ProfileEditorPopover } from './ProfileEditorPopover'
import { AuthorProfile } from './AuthorProfile'
import { isProfileUpdate } from '../../legacy-wiredove/client/ui/profile-update.js'
import { isMessageHash } from '../../legacy-wiredove/client/protocol.js'
import { mergeAuthorProfile } from '../../legacy-wiredove/client/author-profiles.js'
import { getQueueStatusSnapshot, subscribeQueueStatus } from '../../legacy-wiredove/network_queue.js'
import { announcePeerPost, peerPostsSnapshot, recentPeerFeedReady, olderPeerPostsAvailable, requestOlderPeerPosts, requestHash, saveFirstPage, startPeerSync, subscribePeerPosts, subscribePeerRequest } from './peer-sync'

const feedPollInterval = 10000
const feedReconnectDelays = [500, 1500]

function isFeedConnectionError(error) {
  return error?.name === 'TimeoutError' || (error instanceof TypeError &&
    /failed to fetch|networkerror|load failed|network request failed|dynamically imported module|importing a module script failed/i.test(error.message))
}
const homeFeedDays = 30
const homeFeedMaxAge = homeFeedDays * 24 * 60 * 60 * 1000

function ComposerAction({ label, icon: Icon, ...props }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label={label} {...props}>
          <Icon aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

const emptyPosts = []
const emptyThread = { rows: [], path: new Set() }
const newestFirst = (a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id)

function usePageablePosts({ searching, posts, edits, blocked, needle, routeKind, recentReady, followingAuthors, localIds, authorBlocked, authorPosts }) {
  const [homeCutoff, setHomeCutoff] = useState(() => Date.now() - homeFeedMaxAge)
  useEffect(() => {
    if (routeKind) return
    const updateCutoff = () => setHomeCutoff(Date.now() - homeFeedMaxAge)
    updateCutoff()
    const timer = setInterval(updateCutoff, 60_000)
    return () => clearInterval(timer)
  }, [routeKind])

  return useMemo(() => {
    if (searching) return posts.filter(post => {
      const latest = edits.get(post.id)?.[0] || post
      return !blocked(post.author) && latest.content.toUpperCase().includes(needle)
    })
    if (!routeKind) {
      return posts.filter(post => post.timestamp >= homeCutoff && (recentReady || localIds.has(post.id))
        && !blocked(post.author) && (!followingAuthors || followingAuthors.has(post.author)))
    }
    return routeKind === 'author' && !authorBlocked ? authorPosts : emptyPosts
  }, [searching, posts, edits, blocked, needle, routeKind, homeCutoff, recentReady, followingAuthors, localIds, authorBlocked, authorPosts])
}

function useVirtualPage({ target, threadRows, visiblePage, blocked, sentReplies, searching, byId }) {
  return useMemo(() => {
    const visiblePosts = target ? threadRows.map(row => row.post) : visiblePage
    const visibleIds = new Set(visiblePosts.filter(post => post && !blocked(post.author)).map(post => post.id))
    const threadIds = target ? new Set(visiblePosts.map(post => post.id)) : null
    const placedInline = new Set()
    const repliesByParent = new Map()
    for (const reply of sentReplies) {
      if (searching) break
      const parentId = replyParentId(reply)
      if (!visibleIds.has(parentId) || blocked(reply.author)
          || (target && (visibleIds.has(reply.id) || threadIds.has(parentId)))) continue
      const replies = repliesByParent.get(parentId) || []
      replies.push(byId.get(reply.id))
      repliesByParent.set(parentId, replies)
      placedInline.add(reply.id)
      visibleIds.add(reply.id)
    }
    const virtualPage = placedInline.size ? visiblePage.filter(post => !placedInline.has(post.id)) : visiblePage
    return { virtualPage, visibleIds, repliesByParent }
  }, [target, threadRows, visiblePage, blocked, sentReplies, searching, byId])
}

export function Feed({ siteApp, readOnly, waitingForIdentity, active, hash, name, onNameChange, identity, onIdentityChange, onOwnProfileChange, draft, setDraft, composer, profileSetup, onChooseKey, composerOpen, setComposerOpen, composeTrigger }) {
  const [draftAttachments, setDraftAttachments] = useState([])
  const draftMediaInput = useRef(null)
  const actionMediaInput = useRef(null)
  const [feed, setFeed] = useState(() => ({ posts: [], authors: new Set() }))
  const [gitPosts, setGitPosts] = useState([])
  const [busy, setBusy] = useState(null)
  const [pending, setPending] = useState(null)
  const [notice, setNotice] = useState(null)
  const [expandedBranches, setExpandedBranches] = useState(() => new Set())
  const [localPost, setLocalPost] = useState(null)
  const [sentPosts, setSentPosts] = useState([])
  const [localProfile, setLocalProfile] = useState(null)
  const [sentReplies, setSentReplies] = useState([])
  const [feedError, setFeedError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const [profileEdit, setProfileEdit] = useState(null)
  const profileDrafts = useRef(new Map())
  const [profileSaveStatus, setProfileSaveStatus] = useState(null)
  const storeProfileDraft = useCallback((author, draft) => {
    profileDrafts.current.set(author, draft)
  }, [])
  useEffect(() => {
    if (!profileSaveStatus) return
    const timer = setTimeout(() => setProfileSaveStatus(null), 6000)
    return () => clearTimeout(timer)
  }, [profileSaveStatus])
  const [openedProfileSetup, setOpenedProfileSetup] = useState(null)
  const [review, setReview] = useState(null)
  const reviewHeading = useRef(null)
  const [openComposition, setComposition] = useState(null)
  const composition = openComposition?.identity === identity ? openComposition : null
  const { follows, choose } = useFollows(identity)
  const [view, setView] = useState('Everyone')
  const following = Boolean(identity) && view === 'Following'
  const followingAuthors = useMemo(() => following ? new Set([identity, ...follows]) : null, [following, identity, follows])
  const [policy, setPolicy] = usePreference('message-moderation', '{}')
  const actionField = useRef(null)
  const replyTrigger = useRef(null)
  const selectedReply = useRef(null)
  const sentReply = useRef(null)
  const peerPosts = useSyncExternalStore(subscribePeerPosts, peerPostsSnapshot)
  const recentReady = useSyncExternalStore(subscribePeerPosts, recentPeerFeedReady)
  const [lookup, setLookup] = useState(null)
  const [online, setOnline] = useState(false)

  const firstPageAuthors = useRef(null)
  useLayoutEffect(() => {
    firstPageAuthors.current = hash ? null : followingAuthors
  }, [followingAuthors, hash])

  useEffect(() => {
    void startPeerSync(() => firstPageAuthors.current).catch(() => {})
    const update = ({ wsReady, gossipReady }) => setOnline(wsReady || gossipReady)
    update(getQueueStatusSnapshot())
    return subscribeQueueStatus(update)
  }, [])
  const moderation = useMemo(() => JSON.parse(policy), [policy])
  const blocked = useCallback(author => moderation.blocked?.includes(author), [moderation])
  const messages = useMemo(() => {
    const byId = new Map(feed.posts.map(post => [post.id, post]))
    for (const post of gitPosts) byId.set(post.id, post)
    for (const post of peerPosts) {
      if (!byId.has(post.id) && isFeedPost(post.parsed)) byId.set(post.id, post)
    }
    const archived = new Set(byId.keys())
    const local = [...sentPosts, ...sentReplies].filter(post => !archived.has(post.id))
    if (localPost && isFeedPost(localPost.parsed) && !archived.has(localPost.id) && !local.some(post => post.id === localPost.id)) local.push(localPost)
    // Keep newly staged cards ahead of remote arrivals and dedupe when synced.
    return indexMessages([...local.sort(newestFirst), ...[...byId.values()].sort(newestFirst)])
  }, [feed.posts, gitPosts, localPost, peerPosts, sentPosts, sentReplies])
  const authors = useMemo(() => new Set([...feed.authors, ...gitPosts.map(post => post.author), ...peerPosts.map(post => post.author)]), [feed.authors, gitPosts, peerPosts])
  const profiles = useMemo(() => {
    const merged = new Map(feed.profiles)
    if (!feed.profiles) for (const post of feed.posts) mergeAuthorProfile(merged, post)
    for (const post of peerPosts) mergeAuthorProfile(merged, post)
    if (localPost) mergeAuthorProfile(merged, localPost)
    if (identity && localProfile?.author === identity) mergeAuthorProfile(merged, localProfile)
    return merged
  }, [feed.profiles, feed.posts, peerPosts, localPost, localProfile, identity])
  const ownProfile = profiles.get(identity)
  const ownPhoto = ownProfile?.image?.value
  const ownName = ownProfile?.name?.value
  useEffect(() => {
    onOwnProfileChange({ identity, photo: ownPhoto, name: ownName })
  }, [identity, ownPhoto, ownName, onOwnProfileChange])
  const route = socialRoute(hash, messages, authors, identity)
  const target = route?.kind === 'message' ? messages.byId.get(route.id) : null
  const tipAuthors = useRef([])
  useLayoutEffect(() => {
    const currentAuthor = route?.kind === 'author' ? route.id : target?.author
    tipAuthors.current = [currentAuthor, ...follows].filter(author => isMessageHash(author) && !blocked(author))
  }, [route?.kind, route?.id, target?.author, follows, blocked])
  const parentId = target && replyParentId(target)
  const selectedReplyId = loaded && parentId ? target.id : null
  const { rows: threadRows, path: threadPath, boundaryId } = target
    ? collectThread(target, messages.byId, expandedBranches, visibleReplies,
      post => blocked(post.author) || moderation.muted?.includes(post.author) || moderation.hidden?.includes(post.id))
    : emptyThread
  const boundary = messages.byId.get(boundaryId)
  const threadIds = new Set(threadRows.map(row => row.post.id))
  const authorPosts = route?.kind === 'author' ? messages.byAuthor.get(route.id) ?? emptyPosts : emptyPosts
  const profile = route?.kind === 'author' ? profiles.get(route.id) : null
  const profileName = profile?.name?.value || (route?.id === identity && name.trim()) ||
    (authorPosts[0] ? authorName(authorPosts[0]) : route?.id?.slice(0, 12))
  const ownProfilePage = route?.kind === 'author' && route.id === identity && !blocked(route.id)
  const editingProfile = ownProfilePage && profileEdit?.id === identity
  const profileMessage = route?.kind === 'author' && composition?.recipient === route.id && !blocked(route.id)
  const missingId = route?.id && (route.kind === 'author'
    ? !blocked(route.id) && route.id !== identity && !authors.has(route.id) && !authorPosts.length
    : !target) ? route.id : null
  const missingParent = boundaryId && !boundary && !moderation.hidden?.includes(boundaryId) ? boundaryId : null

  useEffect(() => {
    if (!missingId) return
    let sent = false
    const stop = subscribePeerRequest(missingId, ({ state }) => {
      if (state === 'requested' || state === 'queued') sent = true
      setLookup({ id: missingId, state: state === 'idle' && sent ? 'timeout' : state })
    })
    void requestHash(missingId).catch(() => setLookup({ id: missingId, state: 'error' }))
    return stop
  }, [missingId])

  useEffect(() => {
    if (missingParent) void requestHash(missingParent).catch(() => {})
  }, [missingParent])

  function retryLookup() {
    setLookup({ id: missingId, state: 'queued' })
    void requestHash(missingId, { retry: true }).catch(() => setLookup({ id: missingId, state: 'error' }))
  }

  const latestReply = sentReplies.at(-1)
  const searching = route?.kind === 'search'
  const needle = searching ? route.query.toUpperCase() : ''
  const pagedView = searching ? hash : !route ? (following ? 'following:' + identity : 'feed') : route.kind === 'author' ? 'author:' + route.id : null
  const routeKind = route?.kind
  const authorBlocked = routeKind === 'author' && blocked(route.id)
  const { posts, edits, byId } = messages
  const localIds = useMemo(() => new Set([...sentPosts, ...sentReplies].map(post => post.id).concat(localPost?.id || [])), [sentPosts, sentReplies, localPost])
  const pageablePosts = usePageablePosts({
    searching, posts, edits, blocked, needle, routeKind, recentReady, followingAuthors, localIds, authorBlocked, authorPosts,
  })
  const { posts: visiblePage, pendingCount, hasMore, sentinel, loadMore, showNewPosts } =
    usePostPages(pageablePosts, { view: pagedView, active, localIds })
  // A failed refresh is non-essential when cached/peer posts are already
  // visible; keep it in the console and let the next poll retry silently.
  const showFeedError = Boolean(feedError && !pageablePosts.length && !target && !authorPosts.length)
  const { virtualPage, visibleIds, repliesByParent } = useVirtualPage({
    target, threadRows, visiblePage, blocked, sentReplies, searching, byId,
  })
  const statusTarget = pending?.postId || notice?.postId
  const inlineStatus = statusTarget && visibleIds.has(statusTarget)

  useEffect(() => {
    if (!selectedReplyId) return
    const reply = selectedReply.current
    reply?.focus({ preventScroll: true })
    if (!reply) return
    const previous = reply.previousElementSibling
    const fits = previous && reply.getBoundingClientRect().bottom - previous.getBoundingClientRect().top <= window.innerHeight - 64
    const anchor = fits ? previous : reply
    anchor.scrollIntoView({ block: 'start' })
  }, [selectedReplyId])

  useEffect(() => {
    if (latestReply) sentReply.current?.scrollIntoView({ block: 'nearest' })
  }, [latestReply])

  function beginComposition(kind, post, value, event, recipient) {
    if (readOnly || busy || pending !== false || identity === undefined) return
    replyTrigger.current = event?.currentTarget || null
    const key = `composer-draft:${identity || 'anonymous'}:${kind}:${post?.id || recipient}`
    if (composition?.key !== key) {
      const token = Symbol()
      // Mount the field during the tap so mobile browsers can open the keyboard.
      flushSync(() => {
        setComposition({ key, token, identity, kind, post, recipient, body: value, attachments: [], loading: true })
        setNotice(null)
      })
      readComposerDraft(key).then(saved => {
        setComposition(current => current?.token === token ? { ...current, ...saved, loading: false } : current)
      }).catch(() => {
        setComposition(current => current?.token === token
          ? { ...current, loading: false, draftError: 'Could not restore this draft.' } : current)
      })
    }
    actionField.current?.focus({ preventScroll: true })
    actionField.current?.scrollIntoView({ block: 'nearest' })
  }

  function updateComposition(context, changes) {
    const { body, attachments } = { ...context, ...changes }
    const revision = crypto.randomUUID()
    setComposition({ ...context, body, attachments, revision, draftError: null })
    saveComposerDraft(context.key, { body, attachments, revision }).catch(() => {
      setComposition(current => current?.revision === revision
        ? { ...current, draftError: 'Could not save this draft on this device.' } : current)
    })
  }

  function cancelComposition() {
    setComposition(null)
    setNotice(null)
    replyTrigger.current?.focus({ preventScroll: true })
  }

  async function discardComposition(context) {
    try {
      await clearComposerDraft(context.key, context.revision)
      setComposition(current => current?.revision === context.revision &&
        current?.token === context.token ? null : current)
      replyTrigger.current?.focus({ preventScroll: true })
    } catch {
      setComposition(current => current?.token === context.token
        ? { ...current, draftError: 'Could not discard this draft.' } : current)
    }
  }

  function toggleModeration(kind, key) {
    const values = new Set(moderation[kind])
    if (values.has(key)) values.delete(key)
    else values.add(key)
    setPolicy(JSON.stringify({ ...moderation, [kind]: [...values] }))
  }

  function visibleReplies(post) {
    return (messages.replies.get(post.id) || []).filter(reply => reply.id !== post.id && !blocked(reply.author))
  }

  function toggleBranch(id) {
    setExpandedBranches(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function renderPost(post, { showParent = true, selected = false } = {}) {
    const repository = messages.byId.get(gitRepositoryId(post))
    const repoName = gitCardType(repository?.parsed) === 'Repository' ? repository.parsed.name.trim() : undefined
    const id = showParent && replyParentId(post)
    const parentPost = messages.byId.get(id)
    const parentHidden = parentPost && (blocked(parentPost.author) || moderation.muted?.includes(parentPost.author)
      || moderation.hidden?.includes(id))
    const visibleParent = parentPost && !parentHidden
    const parentEdit = visibleParent ? messages.edits.get(id)?.[0] : undefined
    const replyContext = id && {
      id,
      author: visibleParent ? profiles.get(parentPost.author)?.name?.value || authorName(parentPost) : null,
      excerpt: visibleParent ? replyExcerpt(parentPost, parentEdit || parentPost) : '',
      parentEdited: Boolean(parentEdit),
    }
    const recipient = !replyParentId(post) && post.parsed.replyto
    const recipientContext = isMessageHash(recipient) && !blocked(recipient) && {
      id: recipient,
      name: profiles.get(recipient)?.name?.value || recipient.slice(0, 12),
    }
    return (
      <Fragment key={post.id}>
        <PostCard post={post} repoName={repoName} profile={profiles.get(post.author)} replyContext={replyContext} recipientContext={recipientContext} selected={selected} own={post.author === identity}
          versions={messages.edits.get(post.id) || []}
          replyCount={visibleReplies(post).length}
          branchExpanded={expandedBranches.has(post.id)}
          onToggleBranch={threadIds.has(post.id) && !threadPath.has(post.id) ? () => toggleBranch(post.id) : undefined}
          hidden={moderation.hidden?.includes(post.id)} muted={moderation.muted?.includes(post.author)}
          blocked={blocked(post.author)} onCompose={beginComposition} onModerate={toggleModeration}
          composeDisabled={Boolean(busy) || pending !== false || identity === undefined} readOnly={readOnly} />
        {!readOnly && composition?.post?.id === post.id && renderInlineComposer(composition)}
        {inlineStatus && post.id === statusTarget && <div className="mt-2 space-y-2">{renderDeliveryStatus()}</div>}
        {repliesByParent.get(post.id)?.map(reply => (
          <div key={reply.id} ref={reply.id === latestReply?.id ? sentReply : null} className="mt-2 scroll-mt-14">
            {renderPost(reply)}
          </div>
        ))}
      </Fragment>
    )
  }

  useEffect(() => {
    if (!identity) return
    let active = true
    readLocalProfile(identity).then(record => {
      if (!active) return
      setLocalProfile(current => current?.author === identity && (!record || current.timestamp >= record.timestamp)
        ? current : record)
    }).catch(() => {})
    return () => { active = false }
  }, [identity])

  const rememberPublication = useCallback(post => {
    setLocalPost(post)
    if (post.parsed.edit || !isFeedPost(post.parsed)) return
    const parent = replyParentId(post)
    const remember = previous => previous.some(row => row.id === post.id) ? previous : [...previous.slice(-19), post]
    if (parent) {
      setSentReplies(remember)
      setExpandedBranches(previous => previous.has(parent) ? previous : new Set(previous).add(parent))
    } else setSentPosts(remember)
  }, [])

  useEffect(() => {
    if (readOnly) return
    let active = true
    readPendingPublication(hosted).then(post => { if (active && post) rememberPublication(post) }).catch(() => {})
    pendingPost(hosted).then(value => { if (active) setPending(value) }).catch(error => {
      if (active) setNotice({ message: error.message })
    })
    return () => { active = false }
  }, [readOnly, rememberPublication])

  useEffect(() => {
    if (waitingForIdentity) return
    const controller = new AbortController()
    let timer
    let running = false
    let reconnectAttempts = 0
    let gitCheckpoint
    let siteCheckpoint
    const siteSync = document.querySelector('meta[name="anproto-record-sync"]')?.content === '1'
      ? createSiteFeedSync() : null
    function showSiteSnapshot(snapshot) {
      if (controller.signal.aborted || snapshot === siteCheckpoint) return
      siteCheckpoint = snapshot
      setFeed(snapshot)
      saveFirstPage(snapshot.posts)
      setLoaded(true)
    }

    async function refreshGit(signal) {
      try {
        const value = await readGitFeed(signal, gitCheckpoint)
        if (controller.signal.aborted || value === gitCheckpoint) return
        gitCheckpoint = value
        setGitPosts(value.posts)
      } catch (error) {
        if (!signal.aborted) console.warn('Could not refresh Git activity', error)
      }
    }

    async function refresh() {
      if (controller.signal.aborted || document.hidden || running) return
      running = true
      let nextDelay = feedPollInterval
      try {
        if (siteSync) await siteSync(controller.signal, showSiteSnapshot, tipAuthors.current, additionalTipSources())
        else if (siteApp) showSiteSnapshot(await readFeed(false, controller.signal, siteCheckpoint, false))
        setLoaded(true)
        await startPeerSync()
        if (!controller.signal.aborted) {
          setLoaded(true)
          reconnectAttempts = 0
          setFeedError('')
        }
        await refreshGit(AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]))
      } catch (error) {
        if (!controller.signal.aborted) {
          console.warn('Could not refresh feed', error)
          setLoaded(true)
          // On mobile, visibility can return before the browser can fetch.
          // Retain the current snapshot and retry briefly before showing an error.
          const connectionError = isFeedConnectionError(error)
          if (connectionError && reconnectAttempts < feedReconnectDelays.length) {
            nextDelay = feedReconnectDelays[reconnectAttempts++]
          } else {
            setFeedError(connectionError ? 'Couldn’t reconnect to refresh the feed.' : error.message)
          }
        }
      } finally {
        running = false
        if (!controller.signal.aborted && !document.hidden) timer = setTimeout(refresh, nextDelay)
      }
    }

    function handleVisibility() {
      clearTimeout(timer)
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', handleVisibility)
    void refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [attempt, readOnly, siteApp, waitingForIdentity])

  function openProfileEditor(draft) {
    setProfileEdit({
      id: identity,
      name: profile?.name?.value || name.trim(),
      bio: profile?.bio?.value || '',
      links: profile?.links?.value || [],
      image: profile?.image?.value,
      photoState: profile?.photoState,
      draft,
    })
  }

  if (profileEdit && !ownProfilePage) setProfileEdit(null)

  if (ownProfilePage && profileSetup === identity && openedProfileSetup !== profileSetup) {
    setOpenedProfileSetup(profileSetup)
    openProfileEditor()
  }

  function discardProfileDraft(author) {
    profileDrafts.current.delete(author)
    setProfileEdit(null)
  }

  function restoreProfileIdentity(key) {
    if (key === identity) return
    onIdentityChange(key)
    onNameChange('')
    setProfileEdit(null)
    location.hash = socialHref(key)
  }

  async function saveProfile(metadata, photo) {
    if (readOnly || !editingProfile || busy || pending !== false) {
      throw Error('Profile editing is unavailable.')
    }
    setBusy('profile')
    setNotice(null)
    try {
      const { image, photoState } = profileEdit
      if (!photo && image) {
        metadata = { ...metadata, image, image_original: photoState?.original || '', image_crop: photoState?.crop || null }
      }
      const result = await publishProfile(hosted, profileEdit.id, metadata, photo)
      const waiting = result.relayed === false
      setPending(waiting ? { postId: null } : false)
      onNameChange(metadata.name)
      setLocalPost(await readLocalPost(result))
      discardProfileDraft(profileEdit.id)
      setProfileSaveStatus(waiting ? null : { id: profileEdit.id, message: 'Profile published' })
      setAttempt(n => n + 1)
      if (!waiting) {
        if (online) announcePeerPost(result)
      }
    } finally {
      setBusy(null)
    }
  }

  function isReviewing(context, body, attachments) {
    return review?.hash === hash && review.identity === identity && review.token === context?.token
      && review.body === body && review.attachments === attachments
  }

  async function submit(context = null, retry = false) {
    const body = context ? context.body : draft
    const attachments = context ? context.attachments : draftAttachments
    if (readOnly || busy || (!retry && (!identity || !isReviewing(context, body, attachments) || pending !== false))) return
    setBusy(retry ? 'retry' : context ? 'inline' : 'post')
    setNotice(null)
    try {
      const post = context?.post
      const editing = context?.kind === 'edit'
      const metadata = editing ? { edit: post.id } : post ? { reply: post.id, replyto: post.author }
        : context?.recipient ? { replyto: context.recipient } : {}
      const result = retry
        ? await retryPost(hosted)
        : await publishPost(hosted, identity, body.trim(), name.trim(), metadata, editing ? post.author : undefined, attachments, async record => {
          const local = await readLocalPost(record)
          rememberPublication(local)
          setPending({ postId: editing ? post.id : local.id, sending: true })
          if (context) setComposition(null)
          else {
            setComposerOpen(false)
            if (!route) window.scrollTo({ top: 0 })
          }
        })
      if (!retry) {
        setReview(null)
        if (context) {
          setComposition(null)
          if (context.revision) {
            await clearComposerDraft(context.key, context.revision)
              .catch(() => toast.error('Published draft could not be cleared from this device.'))
          }
        } else {
          setDraft('')
          setDraftAttachments([])
        }
        onIdentityChange(result.signature.slice(0, 44))
      }
      const waiting = result?.relayed === false
      setPending(waiting ? { postId: editing ? post.id : result.id } : false)
      if (waiting && result.error) setNotice({ message: result.error, postId: editing ? post.id : result.id })
      if (!context && !waiting) setComposerOpen(false)
      setAttempt(n => n + 1)
      if (result) {
        const local = await readLocalPost(result).catch(() => null)
        if (local) rememberPublication(local)
        const target = result.target || (editing ? post.id : result.id)
        if (!waiting) {
          if (online) announcePeerPost(result)
          if (isProfileUpdate(local?.parsed)) setProfileSaveStatus({ id: local.author, message: 'Profile published' })
          else toast.success('Published', {
            action: { label: 'View post', onClick: () => { location.hash = socialHref(target) } },
          })
        }
      }
    } catch (error) {
      setNotice({ message: error.message, postId: context?.post?.id || pending?.postId })
      const waiting = await pendingPost(hosted).catch(() => null)
      if (waiting !== null) setPending(waiting)
    } finally {
      setBusy(null)
    }
  }

  function renderComposer(context = null) {
    const popup = !context && composerOpen
    const body = context ? context.body : draft
    const editing = context?.kind === 'edit'
    const attachments = context ? context.attachments : draftAttachments
    const setAttachments = context ? attachments => updateComposition(context, { attachments }) : setDraftAttachments
    const mediaInput = context ? actionMediaInput : draftMediaInput
    const sending = busy === (context ? 'inline' : 'post')
    const attachmentsDisabled = Boolean(busy) || context?.loading
    const reviewing = isReviewing(context, body, attachments)
    const publicationDisabled = !identity || (!body.trim() && !attachments.length) || attachmentsDisabled || pending !== false
    const label = editing ? 'Edit message' : context?.recipient ? 'Public message to ' + profileName
      : context ? 'Replying to ' + authorName(context.post) : 'Message'
    const placeholder = editing ? 'Edit your message…' : context?.recipient ? label + '…'
      : context ? 'Reply to ' + authorName(context.post) + '…' : 'Write a post…'
    return (
      <div className="space-y-3">
        <MessageAuthorHeader name={ownName || name.trim() || identity?.slice(0, 12) || 'You'} image={ownPhoto}
          href={identity && !popup ? socialHref(identity) : undefined} className="px-0">
          <span>Now</span>
        </MessageAuthorHeader>
        {reviewing ? (
          <section className="space-y-3" aria-label={`Preview · ${label}`}>
            <h2 ref={reviewHeading} tabIndex={-1} className="sr-only">
              {context ? `Preview · ${label}` : 'Preview'}
            </h2>
            <PostBody body={body.trim()} attachment={editing ? context.post.parsed : undefined} />
            {attachments.length > 0 && <DraftAttachmentsPreview attachments={attachments} />}
            <div className="flex flex-wrap items-center gap-2">
              <ComposerAction label="Back to editing" icon={ArrowLeft} disabled={Boolean(busy)} onClick={() => {
                flushSync(() => setReview(null))
                const field = context ? actionField : composer
                field.current?.focus({ preventScroll: true })
              }} />
              <HelpPopover label="About publishing">
                Signed posts can be copied by other peers, so they can’t be recalled after publishing.
              </HelpPopover>
              <Button type="button" className="ml-auto" disabled={publicationDisabled} onClick={() => submit(context)}>
                {sending ? 'Publishing…' : 'Publish'}
              </Button>
            </div>
          </section>
        ) : <form className="space-y-3" onSubmit={event => {
          event.preventDefault()
          if (publicationDisabled) return
          flushSync(() => setReview({ hash, identity, token: context?.token, body, attachments }))
          reviewHeading.current?.focus({ preventScroll: true })
        }}>
          <Textarea aria-label={label} className="bg-muted dark:bg-muted" ref={context ? actionField : composer} value={body}
            onChange={event => context ? updateComposition(context, { body: event.target.value }) : setDraft(event.target.value)}
            readOnly={context?.loading} placeholder={placeholder} rows={3} maxLength={16000} disabled={sending} />
          {context?.draftError && <p role="alert" className="text-sm text-destructive">{context.draftError}</p>}
          {!editing && <MediaAttachments key={context?.key || 'draft'} attachments={attachments} onChange={setAttachments} input={mediaInput} disabled={attachmentsDisabled} />}
          <div className="flex flex-wrap items-center gap-2">
            {!editing && <MediaPicker input={mediaInput} disabled={attachmentsDisabled} />}
            {!identity && onChooseKey
              ? <ComposerAction label="Choose a public key" icon={KeyRound} variant="default" onClick={() => {
                  if (popup) {
                    composeTrigger.current = null
                    setComposerOpen(false)
                  }
                  onChooseKey()
                }} />
              : <Button type="submit" disabled={publicationDisabled}>Preview</Button>}
            {context && <ComposerAction label="Close" icon={X} disabled={Boolean(busy)} onClick={cancelComposition} />}
            {context?.revision && <ComposerAction label="Discard draft" icon={Trash2}
              disabled={Boolean(busy)} onClick={() => discardComposition(context)} />}
          </div>
        </form>}
      </div>
    )
  }

  function renderInlineComposer(context = null) {
    return <Card className={context ? 'mt-2 py-3' : 'py-4'}>
      <CardContent>{renderComposer(context)}</CardContent>
    </Card>
  }

  function renderDeliveryStatus() {
    return (
      <>
        {pending && (
          <Alert role="status">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{pending.sending || busy === 'retry' ? 'Sending…' : 'Saved on this device. Delivery pending.'}</span>
              {!pending.sending && <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => submit(null, true)}>
                {busy === 'retry' ? 'Retrying…' : 'Retry delivery'}
              </Button>}
            </AlertDescription>
          </Alert>
        )}
        {notice && <Alert variant="destructive"><AlertDescription>{notice.message}</AlertDescription></Alert>}
      </>
    )
  }

  const loading = (!loaded && !recentReady) || (!route && !recentReady)
  return (
    <div className="space-y-5">
      {!route && identity && <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Social feed" className="flex gap-1">
          {['Everyone', 'Following'].map(label => <Button key={label} size="sm" aria-pressed={view === label}
            variant={view === label ? 'secondary' : 'ghost'} onClick={() => setView(label)}>{label}</Button>)}
        </div>
        <ChoosePeople {...{ authors, profiles, messages, identity, moderation, follows, choose }}
          onOpen={() => setView('Following')} />
      </div>}
      {!route && pendingCount > 0 && (
        <div className="sticky top-12 z-10 flex justify-center py-2">
          <Button size="sm" onClick={showNewPosts}>
            Show {pendingCount} new {pendingCount === 1 ? 'post' : 'posts'}
          </Button>
        </div>
      )}
      {!readOnly && !route && !composerOpen && renderInlineComposer()}
      {!readOnly && !inlineStatus && !composerOpen && renderDeliveryStatus()}
      {!readOnly && (
        <Dialog open={composerOpen} onOpenChange={open => { if (!busy) setComposerOpen(open) }}>
          <DialogContent aria-describedby={undefined} showCloseButton={!busy}
            className="flex min-h-0 flex-col overflow-hidden pt-10 sm:max-w-xl"
            onOpenAutoFocus={event => {
              const field = composer.current || reviewHeading.current
              if (field) {
                event.preventDefault()
                field.focus({ preventScroll: true })
              }
            }}
            onCloseAutoFocus={event => {
              event.preventDefault()
              composeTrigger.current?.focus({ preventScroll: true })
            }}>
            <DialogTitle className="sr-only">New post</DialogTitle>
            <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-1 pb-1">
              {composerOpen && renderComposer()}
              {renderDeliveryStatus()}
            </div>
          </DialogContent>
        </Dialog>
      )}
      {route?.kind === 'author'
        ? <AuthorProfile id={route.id} profile={profile} blocked={blocked(route.id)} name={profileName}
            followControl={identity && route.id !== identity && authors.has(route.id) &&
              <FollowButton name={profileName} selected={follows.has(route.id)} onClick={() => choose(route.id, !follows.has(route.id))} />}
            onMessage={!readOnly && route.id !== identity
              ? event => beginComposition('message', null, '', event, route.id) : undefined}
            saveStatus={profileSaveStatus?.id === route.id && ownProfilePage ? profileSaveStatus.message : ''}
            profileEditControl={ownProfilePage && (
              <ProfileEditorPopover open={editingProfile} saving={busy === 'profile'} identity={identity} initial={profileEdit}
                onOpen={() => openProfileEditor(profileDrafts.current.get(identity))} onClose={() => setProfileEdit(null)}
                onCancel={() => discardProfileDraft(identity)} onDraft={storeProfileDraft} onSave={saveProfile}
                onRestore={restoreProfileIdentity} busy={Boolean(busy)} canSave={!readOnly && pending === false} />
            )}
            messageDisabled={Boolean(busy) || pending !== false}
            onUnblock={() => toggleModeration('blocked', route.id)} />
        : <h2 className={route ? 'font-semibold' : 'sr-only'}>{searching ? 'Search results' : route?.kind === 'message' ? 'Thread' : route ? 'Lookup' : 'Feed'}</h2>}
      {!readOnly && profileMessage && renderInlineComposer(composition)}
      {loading && <p role="status" className="text-muted-foreground">Loading feed…</p>}
      {showFeedError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {feedError}
            <Button variant="outline" size="sm" onClick={() => setAttempt(n => n + 1)}>Retry feed</Button>
          </AlertDescription>
        </Alert>
      )}
      {!route && moderation.blocked?.length > 0 && (
        <details className="text-sm">
          <summary>Blocked authors</summary>
          <ul className="mt-2 space-y-1">
            {moderation.blocked.map(key => (
              <li key={key}><Button asChild variant="link" size="sm">
                <a href={socialHref(key)}>{authorName(messages.byAuthor.get(key)?.[0] || { author: key, parsed: {} })}</a>
              </Button></li>
            ))}
          </ul>
        </details>
      )}
      {route?.kind === 'message' && target && (
        <ol aria-label="Thread" className="thread-replies space-y-3">
          {boundaryId && <li className="scroll-mt-14">
            <Button asChild variant="ghost" size="sm" className="text-muted-foreground">
              <a href={socialHref(boundaryId)}>{boundary && blocked(boundary.author) ? 'Parent author blocked'
                : boundary || moderation.hidden?.includes(boundaryId) ? 'Parent message concealed' : 'Parent message unavailable'}</a>
            </Button>
          </li>}
          {threadRows.map(({ post, depth }) => {
            const selected = Boolean(parentId && post.id === target.id)
            return <li key={post.id} ref={selected ? selectedReply : post.id === latestReply?.id ? sentReply : null}
              tabIndex={selected ? -1 : undefined} aria-current={selected ? 'location' : undefined}
              aria-label={selected ? 'Selected reply' : undefined}
              className="scroll-mt-14 focus:outline-none" style={{ '--thread-depth': Math.min(depth, 3) }}>
              <div className={depth ? 'thread-child' : undefined}>
                {renderPost(post, { showParent: depth > 1, selected })}
              </div>
            </li>
          })}
        </ol>
      )}
      {(!route || searching || (route.kind === 'author' && !blocked(route.id))) &&
        <VirtualPosts posts={virtualPage} renderPost={renderPost} />}
      {hasMore && (
        <div ref={sentinel} className="flex justify-center">
          <Button variant="outline" onClick={loadMore}>Load more posts</Button>
        </div>
      )}
      {!hasMore && route?.kind === 'author' && olderPeerPostsAvailable(route.id) && (
        <div className="flex justify-center">
          <Button variant="outline" onClick={() => requestOlderPeerPosts(route.id)}>Load older posts</Button>
        </div>
      )}
      {missingId && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><MessagesSquare /></EmptyMedia>
            <EmptyTitle>Looking up {route.kind === 'author' ? 'profile' : 'record'}</EmptyTitle>
            <EmptyDescription role="status">
              {lookup?.id === missingId && lookup.state === 'timeout' ? 'No peer answered this request.' :
                lookup?.id === missingId && lookup.state === 'error' ? 'Peer lookup is unavailable.' :
                  !online ? 'Waiting for a peer connection.' : 'Requesting from peers…'}
            </EmptyDescription>
          </EmptyHeader>
          <Button variant="outline" onClick={retryLookup}>Retry lookup</Button>
          {!online && <Button variant="link" asChild><a href="#peers">Open Peers</a></Button>}
        </Empty>
      )}
      {!missingId && !loading && !showFeedError && (searching ? !pageablePosts.length : route ? (route.kind === 'message' ? !target : !blocked(route.id) && !authorPosts.length) : !pageablePosts.length) && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><MessagesSquare /></EmptyMedia>
            <EmptyTitle>{searching ? 'No matching posts' : route?.kind === 'author' ? 'No posts by this author yet' : route ? 'Nothing found' : following ? (follows.size ? 'No recent posts from you or people you follow' : 'No recent posts from you') : 'No recent posts'}</EmptyTitle>
            {!route && <EmptyDescription>The home feed shows posts from the last {homeFeedDays} days.</EmptyDescription>}
            {route && !searching && route.kind !== 'author' && <EmptyDescription>This ID was not found in the current feed source.</EmptyDescription>}
          </EmptyHeader>
        </Empty>
      )}
    </div>
  )
}
