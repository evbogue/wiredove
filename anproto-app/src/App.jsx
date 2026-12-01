import { gitHref } from './git-route.js'
import { birdPaths } from '../../legacy-wiredove/client/ui/wiredove-bird.js'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ArrowLeft, FolderGit2, createLucideIcon, Menu, MessagesSquare, PanelLeft, Radio, Search, Settings as SettingsIcon, SquarePen, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from '@/components/ui/sidebar'
import { useSidebar } from '@/hooks/use-sidebar'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Feed } from './Feed'
import { searchQuery, socialHref, socialTarget } from './messages'
import { useHash, usePreference } from './hooks/use-preview-state'
import { readPublicIdentity, remotePreviewFeed } from './social'
import { Profile } from './Profile'
import { ChoosePublicKey } from './ChoosePublicKey'
import { Settings } from './Settings'
import { Repository } from './Workspace'

const sourceRepo = import.meta.env.ANPROTO_GIT_REPO
const sourceHref = sourceRepo && gitHref({ repo: sourceRepo, kind: 'tree', path: 'anproto-app' })

const Peers = lazy(() => import('./Peers'))

const Bird = createLucideIcon('Bird', birdPaths.map(d => ['path', { d, key: d }]))

function WorkspaceSidebar({ repository, profile }) {
  const { setOpenMobile } = useSidebar()
  const closeDrawer = () => setOpenMobile(false)
  return (
    <Sidebar side="left" className="top-12 h-[calc(100svh-3rem)]">
      <SidebarHeader className="flex-row items-center justify-between">
        <h2 className="px-2 py-1 text-sm font-semibold">Workspace</h2>
        <Button variant="ghost" size="icon" className="md:hidden" aria-label="Close Workspace navigation" onClick={closeDrawer}><X /></Button>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu>
            <SidebarMenuItem><SidebarMenuButton asChild isActive={!repository}><a href="#" onClick={closeDrawer}><MessagesSquare /> Feed</a></SidebarMenuButton></SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="border-t">
        <SidebarMenu>
          <SidebarMenuItem><Profile {...profile} onNavigate={closeDrawer} /></SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  )
}

function WorkspaceToggle() {
  const { isMobile, open, openMobile, toggleSidebar } = useSidebar()
  const expanded = isMobile ? openMobile : open
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant={expanded ? 'secondary' : 'ghost'} size="icon" className="size-8 shrink-0 sm:size-10"
          aria-label="Workspaces" aria-expanded={expanded} onClick={toggleSidebar}>
          <PanelLeft aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{expanded ? 'Close Workspaces' : 'Open Workspaces'}</TooltipContent>
    </Tooltip>
  )
}

export default function App() {
  const hash = useHash()
  const searchInput = useRef(null)
  useEffect(() => {
    searchInput.current.value = searchQuery(hash) ?? ''
  }, [hash])
  const [draft, setDraft] = usePreference('draft', '')
  const composer = useRef(null)
  const [composerOpen, setComposerOpen] = useState(false)
  const composeTrigger = useRef(null)

  function openComposer(trigger, nextDraft = draft) {
    composeTrigger.current = trigger
    flushSync(() => {
      setDraft(nextDraft)
      setComposerOpen(true)
    })
    composer.current?.focus({ preventScroll: true })
  }

  function discussCommit(url, trigger) {
    const nextDraft = draft.trim() ? draft + '\n\n' + url : url
    if (nextDraft.length > 16000) {
      toast.error('There is no room in the draft. Use Copy commit link to save it.')
      return
    }
    openComposer(trigger, nextDraft)
  }

  const [name, setName] = usePreference('name', '')
  const [theme, setTheme] = usePreference('theme', 'system')
  const repository = hash === 'git' || hash.startsWith('git/')
  const peers = hash === 'peers'
  const [identity, setIdentity] = useState(undefined)
  const readOnly = remotePreviewFeed && !identity
  const [identityError, setIdentityError] = useState(false)
  const [siteApp] = useState(() => location.pathname === '/app' || document.querySelector('meta[name="author-homepage"]')?.content === '1')
  const interaction = siteApp && new URLSearchParams(location.search).get('interact')
  useEffect(() => {
    if (siteApp && location.pathname === '/app' && (identity || new URLSearchParams(location.search).get('home') === '1')) {
      const params = new URLSearchParams(location.search)
      params.delete('home')
      if (identity) params.delete('interact')
      const query = params.toString()
      history.replaceState(history.state, '', '/' + (query ? '?' + query : '') + location.hash)
    }
  }, [identity, siteApp])
  const joining = interaction === 'reply' || interaction === 'follow'
  const [choosingKey, setChoosingKey] = useState(joining)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [profileSetup, setProfileSetup] = useState(null)
  useEffect(() => {
    let active = true
    readPublicIdentity().then(key => { if (active) setIdentity(key || null) })
      .catch(() => { if (active) setIdentityError(true) })
    return () => { active = false }
  }, [])
  useEffect(() => {
    if (!siteApp || identity === undefined) return
    const secure = location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = 'anproto-app=' + (identity ? '1; Max-Age=31536000' : '; Max-Age=0') + '; Path=/; SameSite=Lax' + secure
    if (!identity && location.pathname === '/') location.reload()
  }, [identity, siteApp])
  const [ownProfile, setOwnProfile] = useState(null)
  const profile = { name, identity,
    publicProfile: ownProfile?.identity === identity ? ownProfile : null }
  useEffect(() => {
    void import('./peer-connections').then(({ startDefaultPeers }) => startDefaultPeers())
      .catch(error => console.warn('Default peer connections could not be loaded', error))
  }, [])
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches)
      document.documentElement.classList.toggle('dark', dark)
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  function openIdentityProfile(key) {
    setIdentity(key)
    setChoosingKey(false)
    location.hash = socialHref(key)
  }

  function finishInteractionSetup(key) {
    setIdentity(key)
    setChoosingKey(false)
    history.replaceState(history.state, '', location.pathname + location.hash)
  }

  function finishKeySetup(key) {
    if (joining) {
      finishInteractionSetup(key)
      return
    }
    setProfileSetup(key)
    openIdentityProfile(key)
  }

  return (
    <TooltipProvider>
      <SidebarProvider defaultOpen={false} className="flex-col">
        <header className="sticky top-0 z-20 flex h-12 items-center justify-between gap-1 border-b bg-sidebar px-2 sm:gap-2 sm:px-6">
          <div className="flex min-w-0 items-center gap-1 sm:gap-1.5">
            <Button asChild variant="ghost" size="icon" className="size-8 sm:size-10">
              <a href={siteApp ? "/" : "#"} aria-label="Home" title="Home"><Bird aria-hidden="true" /></a>
            </Button>
            {(socialTarget(hash) || peers) && (
              <Button asChild variant="ghost" size="icon" className="size-8 sm:size-10">
                <a href="#" aria-label="Back to feed" title="Back to feed"><ArrowLeft aria-hidden="true" /></a>
              </Button>
            )}
            <WorkspaceToggle />
          </div>
          <div className="flex min-w-0 items-center gap-1 sm:gap-2">
            <div className="hidden min-w-0 items-center gap-1 sm:flex sm:gap-2">
              <label className="relative flex min-w-8 items-center">
                <Search aria-hidden="true" className="pointer-events-none absolute left-2 size-4" />
                <Input ref={searchInput} type="search" aria-label="Search Wiredove" autoComplete="off" placeholder="Search"
                  className="w-40 pl-7"
                  onChange={event => {
                    const value = event.target.value
                    location.hash = value ? '?' + encodeURI(value) : ''
                  }}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
                  }} />
              </label>
              <Button asChild variant="ghost" size="icon" className="size-8 sm:size-10">
                <a href="#peers" aria-label="Peers" aria-current={peers ? 'page' : undefined} title="Peers"><Radio aria-hidden="true" /></a>
              </Button>
              {sourceHref && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button asChild variant="ghost" size="icon" className="size-8 shrink-0 sm:size-10">
                      <a href={sourceHref} aria-label="Wiredove source code" aria-current={hash === sourceHref.slice(1) ? 'page' : undefined}>
                        <FolderGit2 aria-hidden="true" />
                      </a>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Source code</TooltipContent>
                </Tooltip>
              )}
              <Settings theme={theme} setTheme={setTheme} />
            </div>
            <div className="sm:hidden">
              <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
                <SheetTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Menu">
                    <Menu aria-hidden="true" />
                  </Button>
                </SheetTrigger>
                <SheetContent side="right" className="gap-3 p-4">
                  <SheetHeader className="p-0">
                    <SheetTitle>Menu</SheetTitle>
                  </SheetHeader>
                  <label className="relative flex items-center">
                    <Search aria-hidden="true" className="pointer-events-none absolute left-2 size-4" />
                    <Input type="search" aria-label="Search Wiredove" autoComplete="off" placeholder="Search" defaultValue={searchQuery(hash) ?? ''}
                      className="w-full pl-7"
                      onChange={event => {
                        const value = event.target.value
                        location.hash = value ? '?' + encodeURI(value) : ''
                      }}
                      onKeyDown={event => {
                        if (event.key === 'Enter' || event.key === 'Escape') { event.currentTarget.blur(); setDrawerOpen(false) }
                      }} />
                  </label>
                  <div className="flex flex-col gap-1">
                    <Button asChild variant="ghost" className="justify-start" onClick={() => setDrawerOpen(false)}>
                      <a href="#peers"><Radio aria-hidden="true" /> Peers</a>
                    </Button>
                    {sourceHref && (
                      <Button asChild variant="ghost" className="justify-start" onClick={() => setDrawerOpen(false)}>
                        <a href={sourceHref}><FolderGit2 aria-hidden="true" /> Source code</a>
                      </Button>
                    )}
                    <Button variant="ghost" className="justify-start" onClick={() => { setDrawerOpen(false); setSettingsOpen(true) }}>
                      <SettingsIcon aria-hidden="true" /> Settings
                    </Button>
                  </div>
                </SheetContent>
              </Sheet>
            </div>
            <Settings theme={theme} setTheme={setTheme} open={settingsOpen} onOpenChange={setSettingsOpen} hideTrigger />
            {!identity && (identity !== undefined || identityError) &&
              <ChoosePublicKey open={choosingKey} setOpen={setChoosingKey} unavailable={identityError && identity === undefined}
                onReady={setIdentity} onChoose={finishKeySetup} onRestore={joining ? finishInteractionSetup : openIdentityProfile} />}
            <Profile {...profile} />
          </div>
        </header>
        <div className="flex min-h-[calc(100svh-3rem)] w-full">
          <WorkspaceSidebar repository={repository} profile={profile} />
          <SidebarInset className="min-w-0">
            <section aria-label="Social feed" hidden={repository || peers} className="mx-auto w-full min-w-0 max-w-2xl p-4 sm:p-6">
              <Feed key={String(readOnly)} siteApp={siteApp} readOnly={readOnly} waitingForIdentity={remotePreviewFeed && identity === undefined && !identityError}
                active={!repository && !peers} hash={hash} name={name} onNameChange={setName} identity={identity} onIdentityChange={setIdentity} onOwnProfileChange={setOwnProfile}
                draft={draft} setDraft={setDraft} composer={composer} profileSetup={profileSetup}
                composerOpen={composerOpen} setComposerOpen={setComposerOpen} composeTrigger={composeTrigger}
                onChooseKey={identity === undefined && !identityError ? undefined : () => setChoosingKey(true)} />
            </section>
            {peers && (
              <section className="mx-auto w-full min-w-0 max-w-2xl p-4 sm:p-6">
                <Suspense fallback={<p role="status">Loading peers…</p>}><Peers /></Suspense>
              </section>
            )}
            {repository && (
              <section aria-label="Repository" className="mx-auto w-full min-w-0 max-w-7xl space-y-4 p-4 sm:p-6">
                <Button asChild variant="outline" size="sm"><a href="#"><MessagesSquare /> Feed</a></Button>
                <Repository hash={hash} onDiscuss={readOnly ? undefined : discussCommit} />
              </section>
            )}
          </SidebarInset>
        </div>
        {!readOnly && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="icon" aria-label="New post" aria-haspopup="dialog"
                className="fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 size-12 rounded-full shadow-md sm:right-6 sm:bottom-6"
                onClick={event => openComposer(event.currentTarget)}><SquarePen aria-hidden="true" /></Button>
            </TooltipTrigger>
            <TooltipContent side="left">New post</TooltipContent>
          </Tooltip>
        )}
      </SidebarProvider>
      <Toaster theme={theme} position="bottom-center" visibleToasts={1} duration={4000} />
    </TooltipProvider>
  )
}
