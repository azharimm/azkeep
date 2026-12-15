import { X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { usePreferences } from '@/client/lib/preferences'

/**
 * Small accessible modal: role="dialog", aria-modal, Escape to close,
 * backdrop click closes unless busy, Tab is trapped inside the dialog, and
 * focus returns to the trigger on close. Callers keep the destructive action
 * second and put initial focus on Cancel.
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
  const onCloseRef = useRef(onClose)
  const busyRef = useRef(busy)

  useEffect(() => {
    onCloseRef.current = onClose
    busyRef.current = busy
  })

  useEffect(() => {
    if (!open) return

    // Capture the trigger before we move focus into the dialog. Children never
    // use native autoFocus; they mark their preferred initial control with
    // data-modal-autofocus so focus restoration stays reliable.
    previousFocus.current = document.activeElement

    const focusableElements = (): HTMLElement[] => {
      const root = dialogRef.current
      if (!root) return []
      return Array.from(
        root.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getAttribute('aria-hidden') !== 'true')
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const root = dialogRef.current
      if (!root) return
      const focusable = focusableElements()
      if (focusable.length === 0) {
        event.preventDefault()
        root.focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return
      const active = document.activeElement
      const inside = root.contains(active)
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault()
          last.focus()
        }
      } else if (!inside || active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    const root = dialogRef.current
    if (root && !root.contains(document.activeElement)) {
      const preferred = root.querySelector<HTMLElement>('[data-modal-autofocus]')
      const first = focusableElements()[0]
      if (preferred && !preferred.hasAttribute('disabled')) preferred.focus()
      else if (first) first.focus()
      else root.focus()
    }

    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      const target = previousFocus.current
      if (target instanceof HTMLElement && document.contains(target)) target.focus()
    }
  }, [open])

  if (!open || typeof document === 'undefined') return null

  // Portal to <body>: a sidebar/sticky ancestor must never create a stacking
  // context that puts editor controls above the modal or blocks its buttons.
  return createPortal(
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
        tabIndex={-1}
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
    </div>,
    document.body,
  )
}
