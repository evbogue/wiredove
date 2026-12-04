import { useEffect, useState } from 'react'

export function ShareQr({ id, link }) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    let active = true
    async function encode() {
      try {
        const { default: qrcode } = await import('qrcode-generator')
        const code = qrcode(0, 'M')
        code.addData(link, 'Byte')
        code.make()
        const count = code.getModuleCount()
        // A four-module white quiet zone is necessary on both app themes.
        let path = ''
        for (let row = 0; row < count; row++) {
          for (let col = 0; col < count; col++) {
            if (code.isDark(row, col)) path += `M${col + 4} ${row + 4}h1v1h-1z`
          }
        }
        if (active) setResult({ link, size: count + 8, path })
      } catch {
        if (active) setResult({ link, error: true })
      }
    }
    void encode()
    return () => { active = false }
  }, [link])

  const code = result?.link === link ? result : null
  return (
    <div id={id} className="flex min-w-0 flex-col items-center gap-2 rounded-lg border p-3 text-center">
      {code?.path
        ? <>
            <svg role="img" aria-label="QR code for the share link" viewBox={`0 0 ${code.size} ${code.size}`}
              className="aspect-square w-full max-w-56" shapeRendering="crispEdges">
              <rect width={code.size} height={code.size} fill="#fff" />
              <path d={code.path} fill="#000" />
            </svg>
            <p className="text-xs text-muted-foreground">Scan with the camera on another phone.</p>
          </>
        : <p role="status" className="text-xs text-muted-foreground">
            {code?.error ? 'Couldn’t create a QR code. You can still copy the link.' : 'Preparing QR code…'}
          </p>}
    </div>
  )
}
