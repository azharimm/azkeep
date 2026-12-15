import { Link } from '@tanstack/react-router'
import {
  Archive,
  Download,
  FileText,
  Info,
  LogOut,
  RefreshCw,
  Settings,
  Tags,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Modal } from '@/client/components/modal'
import { LanguageSwitch, ThemeToggle } from '@/client/components/toggles'
import { draftsBackupText, downloadJsonText } from '@/client/lib/download'
import { describeLogoutPolicy } from '@/client/lib/logout-options'
import { usePreferences } from '@/client/lib/preferences'
import { setWorkspaceRecoveryDraftHint } from '@/client/lib/pwa'
import type { WorkspaceValue } from '@/client/lib/workspace'
import type { UserProfile } from '@/shared/schemas'

export function userInitials(profile: Pick<UserProfile, 'name' | 'email'>): string {
  const source = profile.name.trim() || profile.email.trim()
  if (!source) return 'AZ'
  const parts = source.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase()
  }
  return source.slice(0, 2).toUpperCase()
}

/** Sign-out button + accessible dialog; offline and pending-draft guards live here. */
export function SignOutButton({
  workspace,
  className,
}: {
  workspace: WorkspaceValue
  className?: string
}) {
  const { t } = usePreferences()
  const [open, setOpen] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [busy, setBusy] = useState<'logout' | 'sync' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)

  const drafts = workspace.drafts
  const pending = drafts.length > 0
  const offline = workspace.isOffline
  const policy = describeLogoutPolicy({ offline, pendingCount: drafts.length })

  const close = () => {
    if (busy) return
    setOpen(false)
    setError(null)
    setInfo(null)
  }

  const openDialog = () => {
    setAcknowledged(false)
    setError(null)
    setInfo(null)
    setOpen(true)
  }

  const downloadDrafts = () => {
    downloadJsonText('azkeep-recovery-drafts.json', draftsBackupText(drafts))
  }

  const finishRedirect = (localOnly: boolean) => {
    if (typeof window === 'undefined') return
    window.location.assign(localOnly ? '/auth?signedout=1&localonly=1' : '/auth?signedout=1')
  }

  const syncFirst = async () => {
    if (!policy.canSync) return
    setBusy('sync')
    setError(null)
    setInfo(null)
    await workspace.syncNow()
    setBusy(null)
    if (!workspace.navigatorOnline) {
      setError(t('ws.logoutSyncOffline'))
      return
    }
    if (workspace.syncError) {
      setError(t('ws.logoutSyncFailed'))
      return
    }
    setInfo(t('ws.logoutSyncDone', { count: drafts.length }))
  }

  const confirmSignOut = async () => {
    if (policy.requiresDiscardAck && !acknowledged) return
    setBusy('logout')
    setError(null)
    const result = await workspace.logoutAndClear()
    setBusy(null)
    if (!result.ok) {
      setError(t('ws.logoutFailed'))
      return
    }
    finishRedirect(false)
  }

  const confirmLocalSignOut = async () => {
    if (!acknowledged) return
    setBusy('logout')
    setError(null)
    const result = await workspace.logoutLocalAndClear()
    setBusy(null)
    if (!result.ok) {
      setError(t('ws.logoutFailed'))
      return
    }
    finishRedirect(true)
  }

  const titleId = 'signout-dialog-title'
  const buttonLabel = pending ? t('ws.signOutPending', { count: drafts.length }) : t('ws.signOut')

  return (
    <>
      <button type="button" className={className ?? 'btn ghost'} onClick={openDialog}>
        <LogOut className="ic sm" aria-hidden="true" />
        {buttonLabel}
      </button>

      <Modal open={open} onClose={close} titleId={titleId} busy={busy !== null}>
        {offline ? (
          <>
            <h2 id={titleId}>{t('ws.logoutOfflineTitle')}</h2>
            <p>{t('ws.logoutOfflineBody')}</p>
            <div className="banner warn" role="status">
              <TriangleAlert className="ic" aria-hidden="true" />
              <div>
                <b>{t('ws.logoutSyncOffline')}</b>
                <span className="muted">
                  {pending ? t('ws.draftsBannerBody', { count: drafts.length }) : t('ws.sidebarNote')}
                </span>
              </div>
            </div>
            <div className="acts" style={{ justifyContent: 'flex-start' }}>
              <button type="button" className="btn" onClick={syncFirst} disabled title={t('ws.logoutSyncOffline')}>
                <RefreshCw className="ic sm" aria-hidden="true" />
                {t('ws.logoutSyncFirst')}
              </button>
              {pending ? (
                <button type="button" className="btn" onClick={downloadDrafts} disabled={busy !== null}>
                  <Download className="ic sm" aria-hidden="true" />
                  {t('ws.logoutDownload')}
                </button>
              ) : null}
            </div>
            <label className="checkrow" htmlFor="signout-local-ack">
              <input
                id="signout-local-ack"
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                disabled={busy !== null}
              />
              <span>{pending ? t('ws.logoutOfflineAckPending') : t('ws.logoutOfflineAck')}</span>
            </label>
            {error ? (
              <p className="modal-error" role="alert">
                {error}
              </p>
            ) : null}
            <div className="acts">
              <button type="button" className="btn" onClick={close} disabled={busy !== null} data-modal-autofocus="">
                {t('ws.logoutCancel')}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => void confirmLocalSignOut()}
                disabled={!acknowledged || busy !== null}
              >
                {busy === 'logout'
                  ? t('ws.signingOut')
                  : pending
                    ? t('ws.logoutLocalOnlyDiscard')
                    : t('ws.logoutLocalOnly')}
              </button>
            </div>
          </>
        ) : pending ? (
          <>
            <h2 id={titleId}>{t('ws.logoutPendingTitle')}</h2>
            <p>{t('ws.logoutPendingBody')}</p>
            <div className="banner warn" role="status">
              <TriangleAlert className="ic" aria-hidden="true" />
              <div>
                <b>{t('ws.draftsBannerBody', { count: drafts.length })}</b>
              </div>
            </div>
            <div className="acts" style={{ justifyContent: 'flex-start' }}>
              <button
                type="button"
                className="btn primary"
                onClick={() => void syncFirst()}
                disabled={!policy.canSync || busy !== null}
              >
                <RefreshCw className={`ic sm${busy === 'sync' ? ' spin' : ''}`} aria-hidden="true" />
                {busy === 'sync' ? t('ws.logoutSyncing') : t('ws.logoutSyncFirst')}
              </button>
              <button type="button" className="btn" onClick={downloadDrafts} disabled={busy !== null}>
                <Download className="ic sm" aria-hidden="true" />
                {t('ws.logoutDownload')}
              </button>
            </div>
            {info ? (
              <div className="banner info" role="status">
                <Info className="ic" aria-hidden="true" />
                <div>
                  <b>{info}</b>
                </div>
              </div>
            ) : null}
            <label className="checkrow" htmlFor="signout-ack">
              <input
                id="signout-ack"
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                disabled={busy !== null}
              />
              <span>{t('ws.logoutConfirmDiscard')}</span>
            </label>
            {error ? (
              <p className="modal-error" role="alert">
                {error}
              </p>
            ) : null}
            <div className="acts">
              <button type="button" className="btn" onClick={close} disabled={busy !== null} data-modal-autofocus="">
                {t('ws.logoutCancel')}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => void confirmSignOut()}
                disabled={!acknowledged || busy !== null}
              >
                {busy === 'logout' ? t('ws.signingOut') : t('ws.logoutDiscard')}
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 id={titleId}>{t('ws.logoutTitle')}</h2>
            <p>{t('ws.logoutConfirmBody')}</p>
            {error ? (
              <p className="modal-error" role="alert">
                {error}
              </p>
            ) : null}
            <div className="acts">
              <button type="button" className="btn" onClick={close} disabled={busy !== null} data-modal-autofocus="">
                {t('ws.logoutCancel')}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => void confirmSignOut()}
                disabled={busy !== null}
              >
                {busy === 'logout' ? t('ws.signingOut') : t('ws.logoutConfirm')}
              </button>
            </div>
          </>
        )}
      </Modal>
    </>
  )
}

/** Shared workspace sidebar + shell wrapper (Notes and Editor pages). */
export function WorkspaceShell({
  workspace,
  activeLabelId = null,
  notesActive = false,
  children,
}: {
  workspace: WorkspaceValue
  activeLabelId?: string | null
  notesActive?: boolean
  children: ReactNode
}) {
  const { t } = usePreferences()
  const profile = workspace.profile

  // Surface pending recovery drafts to the PWA update guard on every workspace screen.
  const pendingDrafts = workspace.drafts.length
  useEffect(() => {
    setWorkspaceRecoveryDraftHint(pendingDrafts)
    return () => setWorkspaceRecoveryDraftHint(0)
  }, [pendingDrafts])

  return (
    <>
      <a className="skip" href="#main">
        {t('nav.skip')}
      </a>
      <div className="shell">
        <aside className="side" aria-label={t('ws.navAria')}>
          <Link to="/notes" className="brand side-brand" aria-label={t('ws.brandHome')}>
            <img className="logo-mark" src="/brand/icon.svg" alt="" width={30} height={30} />
            <span className="wm">
              Az<b>Keep</b>
            </span>
          </Link>

          <Link
            to="/notes"
            className="slink"
            activeOptions={{ exact: true }}
            activeProps={{ 'aria-current': 'page' }}
            aria-current={notesActive ? 'page' : undefined}
          >
            <FileText className="ic" aria-hidden="true" />
            <span>{t('ws.notes')}</span>
          </Link>

          <Link
            to="/collections"
            search={{ view: 'labels' }}
            className="slink"
            activeOptions={{ includeSearch: true }}
            activeProps={{ 'aria-current': 'page' }}
          >
            <Tags className="ic" aria-hidden="true" />
            <span>{t('coll.viewLabels')}</span>
          </Link>
          <Link
            to="/collections"
            search={{ view: 'archive' }}
            className="slink"
            activeOptions={{ includeSearch: true }}
            activeProps={{ 'aria-current': 'page' }}
          >
            <Archive className="ic" aria-hidden="true" />
            <span>{t('ws.archive')}</span>
          </Link>
          <Link
            to="/collections"
            search={{ view: 'trash' }}
            className="slink"
            activeOptions={{ includeSearch: true }}
            activeProps={{ 'aria-current': 'page' }}
          >
            <Trash2 className="ic" aria-hidden="true" />
            <span>{t('ws.trash')}</span>
          </Link>
          <Link
            to="/settings"
            className="slink"
            activeOptions={{ exact: true }}
            activeProps={{ 'aria-current': 'page' }}
          >
            <Settings className="ic" aria-hidden="true" />
            <span>{t('ws.settings')}</span>
          </Link>

          <nav className="side-labels hide-m" aria-label={t('ws.sidebarLabelsAria')}>
            <div className="sec-label">
              <Tags className="ic sm" aria-hidden="true" />
              <span>{t('ws.labels')}</span>
            </div>
            <Link
              to="/notes"
              className="slink sub"
              activeOptions={{ exact: true }}
              activeProps={{ 'aria-current': 'page' }}
            >
              <span>{t('ws.allNotes')}</span>
            </Link>
            {workspace.labels.length === 0 ? (
              <span className="muted" style={{ fontSize: '12px', padding: '4px 10px' }}>
                {t('ws.noLabels')}
              </span>
            ) : (
              workspace.labels.map((label) => (
                <Link
                  key={label.id}
                  to="/notes"
                  search={{ label: label.id }}
                  className="slink sub"
                  aria-current={activeLabelId === label.id ? 'page' : undefined}
                >
                  <span className="label-dot" aria-hidden="true" />
                  <span>{label.name}</span>
                </Link>
              ))
            )}
          </nav>

          <span className="grow" />

          {profile ? (
            <div className="side-acct hide-m">
              <div className="side-user">
                <span className="avatar" aria-hidden="true">
                  {userInitials(profile)}
                </span>
                <div style={{ minWidth: 0 }}>
                  <b
                    style={{
                      display: 'block',
                      fontSize: '13px',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {profile.name || profile.email}
                  </b>
                  <small
                    className="muted mono"
                    style={{
                      display: 'block',
                      fontSize: '11px',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {profile.email}
                  </small>
                </div>
              </div>
              <div className="side-actions">
                <SignOutButton workspace={workspace} className="btn ghost" />
              </div>
              <div className="side-sim muted">{t('ws.sidebarNote')}</div>
            </div>
          ) : null}

          <div className="side-foot-toggles">
            <ThemeToggle />
            <LanguageSwitch />
          </div>
        </aside>

        {children}
      </div>
    </>
  )
}
