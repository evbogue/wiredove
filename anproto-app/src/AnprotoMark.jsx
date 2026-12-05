import { anprotoMark } from '../../legacy-wiredove/client/ui/anproto-mark.js'

export function AnprotoMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none"
      stroke="currentColor" strokeWidth={anprotoMark.strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      <path d={anprotoMark.path} />
      <circle {...anprotoMark.eye} fill="currentColor" stroke="none" />
    </svg>
  )
}
