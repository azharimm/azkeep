import { RefreshCw, TriangleAlert } from 'lucide-react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { readStoredProfile } from '@/client/lib/active-user'
import { countRecoveryDraftsAcrossUsers } from '@/client/lib/idb'
import { usePreferences } from '@/client/lib/preferences'
import {
  SW_SCOPE,
  SW_URL,
  evaluateUpdateSafety,
  getPwaInstallSnapshot,
  getPwaWorkSnapshot,
  initPwaInstallCapture,
  isServiceWorkerSupported,
  onRecoveryDraftsMayHaveChanged,
  promptPwaInstall,
  setScannedRecoveryDraftCount,
  subscribePwaInstall,
  subscribePwaWork,
  type PwaInstallState,
  type UpdateBlockReason,
  type UpdateSafety,
} from '@/client/lib/pwa'

interface PwaContextValue {
  supported: boolean
  production: boolean
  registered: boolean
  controlled: boolean
  updateAvailable: boolean
  applying: boolean
  safety: UpdateSafety
  applyError: UpdateBlockReason | 'failed' | 'blocked' | null
  checkForUpdate: () => Promise<void>
  checking: boolean
  install: PwaInstallState
  installApp: () => Promise<'accepted' | 'dismissed' | 'unavailable'>
  dismissUpdate: () => void
}

const PwaContext = createContext<PwaContextValue | null>(null)

const PRODUCTION = Boolean(import.meta.env.PROD)

function browserOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false
}

/**
 * Registers the static-shell service worker in production builds, tracks a
 * waiting update, and only applies it after the user confirms and no editor
 * work or recovery draft is pending.
 */
export function PwaProvider({ children }: { children: ReactNode }) {
  const { t } = usePreferences()
  const supported = isServiceWorkerSupported()
  const work = useSyncExternalStore(subscribePwaWork, getPwaWorkSnapshot, getPwaWorkSnapshot)
  const install = useSyncExternalStore(
    subscribePwaInstall,
    getPwaInstallSnapshot,
    getPwaInstallSnapshot,
  )

  const [online, setOnline] = useState(true)
  const [registered, setRegistered] = useState(false)
  const [controlled, setControlled] = useState(false)
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [applying, setApplying] = useState(false)
  const [applyError, setApplyError] = useState<UpdateBlockReason | 'failed' | 'blocked' | null>(null)
  const [checking, setChecking] = useState(false)

  const waitingWorkerRef = useRef<ServiceWorker | null>(null)
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null)
  const expectReloadRef = useRef(false)

  const refreshDraftScan = useCallback(async () => {
    try {
      const profile = readStoredProfile()
      const result = await countRecoveryDraftsAcrossUsers(profile ? [profile.id] : [])
      setScannedRecoveryDraftCount(result.drafts)
    } catch {
      // If the scan fails, keep the last known count; the apply guard re-checks.
    }
  }, [])

  // Capture install prompt + keep standalone status in sync (all builds).
  useEffect(() => initPwaInstallCapture(), [])

  // Connectivity + draft scan triggers.
  useEffect(() => {
    setOnline(browserOnline())
    const handleOnline = () => {
      setOnline(true)
      void refreshDraftScan()
    }
    const handleOffline = () => setOnline(false)
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') void refreshDraftScan()
    }
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    window.addEventListener('focus', handleVisibility)
    document.addEventListener('visibilitychange', handleVisibility)
    const stopRescan = onRecoveryDraftsMayHaveChanged(() => {
      void refreshDraftScan()
    })
    void refreshDraftScan()
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('focus', handleVisibility)
      document.removeEventListener('visibilitychange', handleVisibility)
      stopRescan()
    }
  }, [refreshDraftScan])

  // Service worker registration + safe update detection (production only).
  useEffect(() => {
    if (!PRODUCTION || !supported) return

    const handleWaiting = (worker: ServiceWorker) => {
      waitingWorkerRef.current = worker
      setWaiting(worker)
      setDismissed(false)
      setApplyError(null)
      void refreshDraftScan()
    }

    const onControllerChange = () => {
      setControlled(true)
      if (expectReloadRef.current) {
        expectReloadRef.current = false
        window.location.reload()
      }
    }

    const register = async () => {
      try {
        const registration = await navigator.serviceWorker.register(SW_URL, {
          scope: SW_SCOPE,
          updateViaCache: 'none',
        })
        registrationRef.current = registration
        setRegistered(true)
        setControlled(Boolean(navigator.serviceWorker.controller))

        if (registration.waiting && navigator.serviceWorker.controller) {
          handleWaiting(registration.waiting)
        }

        registration.addEventListener('updatefound', () => {
          const worker = registration.installing
          if (!worker) return
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              handleWaiting(worker)
            }
          })
        })

        // Periodic + on-focus update checks; failures are harmless offline.
        const maybeUpdate = () => {
          if (!browserOnline()) return
          void registration.update().catch(() => undefined)
        }
        window.setInterval(maybeUpdate, 60 * 60 * 1000)
        let lastFocusCheck = Date.now()
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState !== 'visible') return
          const now = Date.now()
          if (now - lastFocusCheck > 15 * 60 * 1000) {
            lastFocusCheck = now
            maybeUpdate()
          }
        })
        window.addEventListener('online', maybeUpdate)
      } catch {
        // No service worker (unsupported browser, private mode, HTTP): app still works online.
      }
    }

    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)
    void navigator.serviceWorker.ready
      .then(() => {
        setRegistered(true)
        setControlled(Boolean(navigator.serviceWorker.controller))
      })
      .catch(() => undefined)
    void register()

    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
    }
  }, [refreshDraftScan, supported])

  const safety = useMemo<UpdateSafety>(
    () =>
      evaluateUpdateSafety({
        online,
        editorDirty: work.editorDirtyCount > 0,
        recoveryDraftCount: work.recoveryDraftCount,
      }),
    [online, work],
  )

  const applyUpdate = useCallback(async () => {
    const worker = waitingWorkerRef.current
    if (!worker) {
      setApplyError('failed')
      return
    }

    // Authoritative fresh scan right before activation; never rely on a hint alone.
    let draftCount = getPwaWorkSnapshot().recoveryDraftCount
    try {
      const profile = readStoredProfile()
      const result = await countRecoveryDraftsAcrossUsers(profile ? [profile.id] : [])
      setScannedRecoveryDraftCount(result.drafts)
      draftCount = Math.max(draftCount, result.drafts)
    } catch {
      // Fail closed: if we could not verify drafts, keep the current worker.
      setApplyError('blocked')
      return
    }

    const freshSafety = evaluateUpdateSafety({
      online: browserOnline(),
      editorDirty: getPwaWorkSnapshot().editorDirtyCount > 0,
      recoveryDraftCount: draftCount,
    })
    if (!freshSafety.safe) {
      setApplyError(freshSafety.reasons[0] ?? 'blocked')
      return
    }

    setApplying(true)
    setApplyError(null)
    expectReloadRef.current = true
    worker.postMessage({ type: 'SKIP_WAITING' })
    window.setTimeout(() => {
      if (!expectReloadRef.current) return
      expectReloadRef.current = false
      setApplying(false)
      setApplyError('failed')
    }, 5_000)
  }, [])

  const dismissUpdate = useCallback(() => {
    if (applying) return
    setDismissed(true)
  }, [applying])

  const checkForUpdate = useCallback(async () => {
    if (!supported || !PRODUCTION) return
    setChecking(true)
    try {
      const registration =
        registrationRef.current ?? (await navigator.serviceWorker.getRegistration())
      if (registration) {
        registrationRef.current = registration
        await registration.update()
        if (registration.waiting && navigator.serviceWorker.controller) {
          waitingWorkerRef.current = registration.waiting
          setWaiting(registration.waiting)
          setDismissed(false)
        }
      }
      await refreshDraftScan()
    } catch {
      // Offline or transient network error: existing worker stays active.
    } finally {
      setChecking(false)
    }
  }, [refreshDraftScan, supported])

  const installApp = useCallback(() => promptPwaInstall(), [])

  const value = useMemo<PwaContextValue>(
    () => ({
      supported,
      production: PRODUCTION,
      registered,
      controlled,
      updateAvailable: Boolean(waiting),
      applying,
      safety,
      applyError,
      checkForUpdate,
      checking,
      install,
      installApp,
      dismissUpdate,
    }),
    [
      supported,
      registered,
      controlled,
      waiting,
      applying,
      safety,
      applyError,
      checkForUpdate,
      checking,
      install,
      installApp,
      dismissUpdate,
    ],
  )

  const blockedText = !safety.safe
    ? safety.reasons.includes('editor_dirty') || safety.reasons.includes('recovery_draft')
      ? t('pwa.updateBlocked')
      : t('pwa.updateBlockedOffline')
    : applyError === 'failed'
      ? t('pwa.updateFailed')
      : applyError === 'blocked'
        ? t('pwa.updateBlocked')
        : null

  return (
    <PwaContext.Provider value={value}>
      {children}
      {waiting && !dismissed ? (
        <div
          className="pwa-update"
          role="region"
          aria-label={t('pwa.updateRegion')}
          id="pwa-update-region"
        >
          <div className="pwa-update-inner">
            <span className="pwa-update-icon" aria-hidden="true">
              {safety.safe && applyError !== 'failed' ? (
                <RefreshCw className={`ic${applying ? ' spin' : ''}`} />
              ) : (
                <TriangleAlert className="ic" />
              )}
            </span>
            <div className="pwa-update-copy" role="status" aria-live="polite" aria-atomic="true">
              <b>{t('pwa.updateTitle')}</b>
              <span>{blockedText ?? t('pwa.updateBody')}</span>
            </div>
            <div className="pwa-update-acts">
              <button
                type="button"
                className="btn ghost"
                onClick={dismissUpdate}
                disabled={applying}
              >
                {t('pwa.updateLater')}
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => void applyUpdate()}
                disabled={!safety.safe || applying}
                title={!safety.safe ? (blockedText ?? undefined) : undefined}
              >
                {applying ? t('pwa.updateApplying') : t('pwa.updateNow')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </PwaContext.Provider>
  )
}

export function usePwa(): PwaContextValue {
  const value = useContext(PwaContext)
  if (!value) throw new Error('usePwa must be used inside <PwaProvider>.')
  return value
}
