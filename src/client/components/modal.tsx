import { X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { usePreferences } from '@/client/lib/preferences'

/**
 * Small accessible modal: role="dialog", aria-modal, Escape to close,
 * backdrop click closes unless busy, and focus returns to the trigger.
 * Callers keep the destructive action second and put initial focus on Cancel.
 */
export function Modal({
  open,
  onClose,
  titleId,
  children,
  busy = false,
}: {
  open: boolean
  onClose: () => void
  titleId: string
  children: ReactNode
  busy?: boolean
}) {
  const { t } = usePreferences()
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const previousFocus = useRef<Element | null>(null)

  useEffect(() => {
    if (!open) return
    previousFocus.current = document.activeElement
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    const timer = setTimeout(() => {
      const root = dialogRef.current
      if (!root) return
      if (root.contains(document.activeElement)) return
      const first = root.querySelector<HTMLElement>('input, select, textarea, button, a[href]')
      first?.focus()
    }, 0)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('keydown', handleKeyDown)
      const target = previousFocus.current
      if (target instanceof HTMLElement && document.contains(target)) target.focus()
    }
  }, [open, busy, onClose])

  if (!open) return null

  return (
    <div
      className="scrim"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-x-row">
          <span />
          <button
            type="button"
            className="btn ghost iconbtn"
            aria-label={t('common.close')}
            title={t('common.close')}
            onClick={onClose}
            disabled={busy}
          >
            <X className="ic sm" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}
