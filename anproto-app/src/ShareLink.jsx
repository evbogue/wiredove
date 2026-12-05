import { publicPathID, reservePublicShare } from '../../legacy-wiredove/client/share-link.js'
import { useEffect, useId, useState } from 'react'
import { Link2, QrCode } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ShareQr } from './ShareQr'

const shareOrigin = document.querySelector('meta[name="public-share-origin"]')?.content ||
  import.meta.env.WIREDOVE_PREVIEW_SHARE_ORIGIN

export function ShareLink({ id, kind = 'post', className, variant = 'ghost' }) {
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState(null)
  const [copyStatus, setCopyStatus] = useState('')
  const [showQr, setShowQr] = useState(false)
  const qrID = useId()
  const fieldID = useId()
  const profile = kind === 'profile'
  const title = profile ? 'Share profile' : 'Share message'
  // Start from a clean app route: never send another session's query or fragment.
  const appRoute = new URL(location.pathname, location.origin)
  appRoute.hash = (profile ? 'author/' : 'message/') + encodeURIComponent(id)
  const appLink = appRoute.href
  const fallback = shareOrigin ? new URL('/' + publicPathID(id), shareOrigin).href : appLink

  useEffect(() => {
    if (!open || !shareOrigin) return
    const controller = new AbortController()
    const fullLink = { id, url: fallback, notice: 'Using the full public link.' }
    const timeout = setTimeout(() => {
      controller.abort()
      setResult(fullLink)
    }, 10000)
    reservePublicShare(id, { signal: controller.signal }).then(url => {
      if (!controller.signal.aborted) setResult(url ? { id, url } : {
        id, url: appLink, app: true, notice: 'Not on the public share server. This link opens the app.',
      })
    }).catch(() => {
      if (!controller.signal.aborted) setResult(fullLink)
    }).finally(() => clearTimeout(timeout))
    return () => {
      clearTimeout(timeout)
      controller.abort()
    }
  }, [appLink, fallback, id, open])

  const resolved = result?.id === id ? result : null
  const selected = resolved || { url: fallback, app: !shareOrigin }
  const link = selected.url
  const status = copyStatus || selected.notice || (shareOrigin && !resolved ? 'Preparing short link…' : '')

  async function copy() {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link)
      setCopyStatus('Link copied.')
    } catch {
      setCopyStatus('Select the link to copy it manually.')
    }
  }

  return (
    <Dialog open={open} onOpenChange={value => { setOpen(value); setResult(null); setCopyStatus(''); setShowQr(false) }}>
      <DialogTrigger asChild>
        <Button variant={variant} size="sm" className={className} aria-label={profile ? title : undefined}>
          <Link2 aria-hidden="true" /> Share
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="max-h-[calc(100dvh-2rem)]">
        <DialogHeader className="pr-8">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <Field className="min-w-0">
          <FieldLabel htmlFor={fieldID}>{selected.app ? 'App link' : 'Share link'}</FieldLabel>
          <Input id={fieldID} readOnly value={link} onFocus={event => event.target.select()} />
          <div className="flex flex-wrap gap-2">
            <Button onClick={copy} disabled={!link}>Copy link</Button>
            <Button variant="outline" onClick={() => setShowQr(value => !value)} disabled={!link}
              aria-expanded={showQr} aria-controls={showQr ? qrID : undefined}>
              <QrCode aria-hidden="true" />{showQr ? 'Hide QR code' : 'Show QR code'}
            </Button>
          </div>
          <div role="status" aria-atomic="true" className={status ? 'text-xs text-muted-foreground' : 'sr-only'}>
            {status}
          </div>
          {showQr && link && <ShareQr key={link} id={qrID} link={link} />}
        </Field>
      </DialogContent>
    </Dialog>
  )
}
