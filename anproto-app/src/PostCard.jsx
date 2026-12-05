import { human } from '../../legacy-wiredove/client/ui/format.js'
import { useEffect, useState } from 'react'
import { readWorkspaceGit } from '../../legacy-wiredove/client/runtime/workspace-git.js'
import { gitHref } from './git-route.js'
import { ChevronDown, ChevronRight, Ellipsis, FolderGit2, GitBranch, GitCommitHorizontal, MessageSquare, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { authorName, socialHref } from './messages'
import { gitCardLinks, gitCardType } from './git-records'
import { MessageAuthorHeader } from './MessageAuthorHeader'
import { PostBody } from './PostBody'
import { ShareLink } from './ShareLink'

const actionClass = 'max-sm:px-1.5 text-muted-foreground hover:bg-accent focus-visible:bg-accent dark:hover:bg-accent'
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function PostCard({ post, repoName, profile, replyContext, recipientContext, selected, versions, replyCount, branchExpanded, onToggleBranch, own, hidden, muted, blocked, onCompose, onModerate, composeDisabled, readOnly }) {
  const [dialog, setDialog] = useState(null)
  const author = profile?.name?.value || authorName(post)
  const latest = versions[0] || post
  const git = gitCardType(post.parsed)
  const gitLinks = gitCardLinks(git ? post : latest)
  const concealed = blocked || muted || hidden
  return (
    <Card size="sm" className={selected ? "min-w-0 gap-2 ring-muted-foreground/40" : "min-w-0 gap-2"}>
      <MessageAuthorHeader name={author} href={socialHref(post.author)}
        image={concealed ? undefined : profile?.image?.value ?? post.parsed.image}>
        <span className="shrink-0 whitespace-nowrap">
          <a href={socialHref(post.id)} className="hover:underline focus-visible:underline">
            <time dateTime={new Date(post.timestamp).toISOString()} title={dateFormat.format(post.timestamp)}>{human(post.timestamp)}</time>
          </a>
          {versions.length > 0 && ' · Edited'}
        </span>
        {!concealed && recipientContext && (
          <a className="min-w-0 truncate underline-offset-2 hover:underline focus-visible:underline"
            href={socialHref(recipientContext.id)}>To {recipientContext.name}</a>
        )}
      </MessageAuthorHeader>
      <CardContent>
        {!concealed && replyContext && (
          <a className="mb-2 block min-w-0 rounded-r-md border-l-2 border-muted-foreground/40 bg-muted/50 px-2 py-1 text-xs text-muted-foreground underline-offset-2 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            href={socialHref(replyContext.id)}>
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="min-w-0 truncate font-medium">
                {replyContext.author ? 'Replying to ' + replyContext.author : 'Replying to a message'}
              </span>
              {replyContext.parentEdited && <span className="shrink-0">Parent edited</span>}
            </span>
            {replyContext.excerpt && <span className="block truncate">{replyContext.excerpt}</span>}
          </a>
        )}
        {concealed
          ? (blocked ? 'Author blocked.' : muted ? 'Author muted.' : 'Message hidden.')
          : gitLinks ? <GitCardBody key={post.id + ':' + (gitLinks.commit || '')} post={post} links={gitLinks} repoName={repoName} />
            : <PostBody body={latest.parsed.body} attachment={post.parsed} />}
      </CardContent>
      <CardFooter className="flex flex-wrap gap-0.5 bg-transparent px-2 py-0.5">
        {!concealed && (
          <>
            {!readOnly && <Button variant="ghost" size="sm" className={actionClass} disabled={composeDisabled} onClick={event => onCompose('reply', post, '', event)}><MessageSquare /> Reply</Button>}
            {replyCount > 0 && onToggleBranch ? (
              <Button variant="ghost" size="sm" className={actionClass} aria-expanded={branchExpanded} onClick={onToggleBranch}>
                {branchExpanded ? <ChevronDown /> : <ChevronRight />}
                {replyCount} {replyCount === 1 ? 'reply' : 'replies'}
              </Button>
            ) : (
              <Button asChild variant="ghost" size="sm" className={actionClass}>
                <a href={socialHref(post.id)}>{replyCount} {replyCount === 1 ? 'reply' : 'replies'}</a>
              </Button>
            )}
            <ShareLink id={post.id} className={actionClass} />
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className={actionClass + ' ml-auto'} aria-label="More message actions"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {own && !git && !concealed && !readOnly && <DropdownMenuItem disabled={composeDisabled} onSelect={() => onCompose('edit', post, latest.parsed.body)}>Edit</DropdownMenuItem>}
            {!concealed && versions.length > 0 && <DropdownMenuItem onSelect={() => setDialog('history')}>Edit history</DropdownMenuItem>}
            {!concealed && (
              <DropdownMenuItem onSelect={() => setDialog('raw')}>
                <ShieldCheck aria-hidden="true" />
                Raw
              </DropdownMenuItem>
            )}
            {!concealed && <DropdownMenuSeparator />}
            {!blocked && !muted && <DropdownMenuItem onSelect={() => onModerate('hidden', post.id)}>{hidden ? 'Unhide message' : 'Hide message'}</DropdownMenuItem>}
            {!own && !blocked && <DropdownMenuItem onSelect={() => onModerate('muted', post.author)}>{muted ? 'Unmute author' : 'Mute author'}</DropdownMenuItem>}
            {!own && <DropdownMenuItem onSelect={() => onModerate('blocked', post.author)}>{blocked ? 'Unblock author' : 'Block author'}</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </CardFooter>
      <Dialog open={dialog !== null} onOpenChange={open => { if (!open) setDialog(null) }}>
        <DialogContent className="min-w-0" {...(dialog === 'raw' && { 'aria-describedby': undefined })}>
          <DialogHeader>
            <DialogTitle>{dialog === 'raw' ? 'Raw' : 'Edit history'}</DialogTitle>
            {dialog === 'history' && <DialogDescription>Signed versions from the original author.</DialogDescription>}
          </DialogHeader>
          {dialog === 'history' && (
            <ol className="max-h-[60vh] space-y-4 overflow-auto">
              {[...versions, post].map(version => (
                <li key={version.id} className="border-b pb-3">
                  <p className="text-sm text-muted-foreground"><time dateTime={new Date(version.timestamp).toISOString()} title={dateFormat.format(version.timestamp)}>{human(version.timestamp)}</time>{version === post && ' · Original'}</p>
                  <PostBody body={version.parsed.body} />
                </li>
              ))}
            </ol>
          )}
          {dialog === 'raw' && (
            <pre className="max-h-[60vh] overflow-auto rounded-md bg-muted p-3 text-xs">{latest.signature}{'\n\n'}{latest.content}</pre>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  )
}

function GitCardBody({ post, links, repoName }) {
  const { id, repo, repository, commit, ref, subject, comparison } = links
  const { gitSummary: summary, parsed: { description } } = post
  const [details, setDetails] = useState(null)
  const signedSubject = summary?.recent.find(item => item.hash === commit)?.subject
  useEffect(() => {
    if (!commit) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
    readWorkspaceGit({ repo, kind: 'commit', rev: commit }, { signal })
      .then(data => {
        if (signal.aborted || data.repository.id !== repo || data.revision.commit !== commit) return
        setDetails({
          name: data.repository.name.trim(),
          subject: typeof data.details.message === 'string' ? data.details.message.trim().split(/\r?\n/, 1)[0] : '',
          files: data.files.length,
        })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [repo, commit])

  const name = repoName || details?.name || (post.parsed.type === 'git-repo' && post.parsed.name.trim()) || 'Repository ' + id.slice(0, 12)
  const repoDescription = typeof description === 'string' ? description.trim().split(/\r?\n/, 1)[0] : ''
  return <div className="min-w-0 space-y-2">
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <a className="inline-flex min-w-0 max-w-full items-center gap-1.5 font-semibold underline-offset-4 hover:underline focus-visible:underline"
        href={repository} title={name + ' · ' + id}>
        <FolderGit2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{name}</span>
      </a>
      {ref && <span title={ref} className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground">
        <GitBranch aria-hidden="true" className="size-3 shrink-0" />
        <span className="truncate">{ref.slice('refs/heads/'.length)}</span>
      </span>}
    </div>
    {!commit && repoDescription && <p className="line-clamp-1 break-words text-sm">{repoDescription}</p>}
    {commit && <GitCommitList repo={repo} commit={commit}
      subject={signedSubject || details?.subject || subject} summary={summary}
      files={details?.files} comparison={comparison} />}
  </div>
}

function GitCommitList({ repo, commit, subject, summary, files, comparison }) {
  const commits = [
    { hash: commit, subject },
    ...(summary?.recent.filter(item => item.hash !== commit) || []),
  ]
  const count = Math.max(summary?.count || 0, commits.length)
  const remaining = commits.slice(3)
  return <>
    <GitCommitRows repo={repo} commits={commits.slice(0, 3)} />
    {remaining.length > 0 && <details className="group text-sm">
      <summary className="cursor-pointer py-1 text-muted-foreground hover:text-foreground">
        <span className="group-open:hidden">Show {remaining.length} more {remaining.length === 1 ? 'commit' : 'commits'}</span>
        <span className="hidden group-open:inline">Show fewer commits</span>
      </summary>
      <div className="max-h-64 overflow-y-auto">
        <GitCommitRows repo={repo} commits={remaining} />
      </div>
    </details>}
    {(files !== undefined || count > 1) && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {count > 1 && <span>{count} commits</span>}
      {files !== undefined && <span>{files} {files === 1 ? 'file' : 'files'} changed{count > 1 && ' in latest commit'}</span>}
      {comparison && count > 1 && <a className="underline underline-offset-4 hover:text-foreground" href={comparison}>Compare push</a>}
    </div>}
  </>
}

function GitCommitRows({ repo, commits }) {
  return <ul className="divide-y">
    {commits.map(({ hash, subject }) => <li key={hash} className="flex items-center gap-2 py-1.5 text-sm">
      <GitCommitHorizontal aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 line-clamp-2 break-words" title={subject || undefined}>{subject || 'Commit'}</span>
      <a href={gitHref({ repo, kind: 'commit', rev: hash })} title={hash}
        aria-label={'Open commit ' + hash} className="shrink-0 font-mono text-xs underline underline-offset-4">
        {hash.slice(0, 7)}
      </a>
    </li>)}
  </ul>
}
