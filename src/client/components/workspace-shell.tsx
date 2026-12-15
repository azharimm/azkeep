import { Link } from '@tanstack/react-router'
import {
  Archive,
  Download,
  FileText,
  LogOut,
  Settings,
  Tags,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Modal } from '@/client/components/modal'
import { LanguageSwitch, ThemeToggle } from '@/client/components/toggles'
import { draftsBackupText, downloadJsonText } from '@/client/lib/download'
import { usePreferences } from '@/client/lib/preferences'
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
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const drafts = workspace.drafts
  const offline = workspace.isOffline

  const close = () => {
    if (busy) return
    setOpen(false)
    setError(null)
  }

  const openDialog = () => {
    setAcknowledged(false)
    setError(null)
    setOpen(true)
  }

  const downloadDrafts = () => {
    downloadJsonText('azkeep-recovery-drafts.json', draftsBackupText(drafts))
  }

  const confirmSignOut = async () => {
    setBusy(true)
    setError(null)
    const result = await workspace.logoutAndClear()
    setBusy(false)
    if (!result.ok) {
      setError(t('ws.logoutFailed'))
      return
    }
    if (typeof window !== 'undefined') window.location.assign('/auth?signedout=1')
  }

  const pending = drafts.length > 0
  const titleId = 'signout-dialog-title'

  return (
    <>
      <button type="button" className={className ?? 'btn ghost'} onClick={openDialog}>
        <LogOut className="ic sm" aria-hidden="true" />
        {t('ws.signOut')}
      </button>

      <Modal open={open} onClose={close} titleId={titleId} busy={busy}>
        {offline ? (
          <>
            <h2 id={titleId}>{t('ws.logoutOfflineTitle')}</h2>
            <p>{t('ws.logoutOfflineBody')}</p>
            <div className="banner warn" role="status">
              <TriangleAlert className="ic" aria-hidden="true" />
              <div>
                <b>{t('status.offlineReadOnly')}</b>
                <span className="muted">{t('ws.sidebarNote')}</span>
              </div>
            </div>
            <div className="acts">
              {pending ? (
                <button type="button" className="btn" onClick={downloadDrafts}>
                  <Download className="ic sm" aria-hidden="true" />
                  {t('ws.logoutDownload')}
                </button>
              ) : null}
              <button type="button" className="btn primary" onClick={close}>
                {t('common.close')}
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
            <button type="button" className="btn" onClick={downloadDrafts}>
              <Download className="ic sm" aria-hidden="true" />
              {t('ws.logoutDownload')}
            </button>
            <label className="checkrow" htmlFor="signout-ack">
              <input
                id="signout-ack"
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                disabled={busy}
              />
              <span>{t('ws.logoutConfirmDiscard')}</span>
            </label>
            {error ? (
              <p className="modal-error" role="alert">
                {error}
              </p>
            ) : null}
            <div className="acts">
              <button type="button" className="btn" onClick={close} disabled={busy} autoFocus>
                {t('ws.logoutCancel')}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => void confirmSignOut()}
                disabled={!acknowledged || busy}
              >
                {busy ? t('ws.signingOut') : t('ws.logoutDiscard')}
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
              <button type="button" className="btn" onClick={close} disabled={busy} autoFocus>
                {t('ws.logoutCancel')}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => void confirmSignOut()}
                disabled={busy}
              >
                {busy ? t('ws.signingOut') : t('ws.logoutConfirm')}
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

          <span className="slink is-disabled" aria-disabled="true" title={t('ws.phase3Hint')}>
            <Tags className="ic" aria-hidden="true" />
            <span>{t('ws.labels')}</span>
          </span>
          <span className="slink is-disabled" aria-disabled="true" title={t('ws.phase3Hint')}>
            <Archive className="ic" aria-hidden="true" />
            <span>{t('ws.archive')}</span>
            <span className="phase-chip">{t('ws.phase3')}</span>
          </span>
          <span className="slink is-disabled" aria-disabled="true" title={t('ws.phase3Hint')}>
            <Trash2 className="ic" aria-hidden="true" />
            <span>{t('ws.trash')}</span>
            <span className="phase-chip">{t('ws.phase3')}</span>
          </span>
          <span className="slink is-disabled" aria-disabled="true" title={t('ws.phase3Hint')}>
            <Settings className="ic" aria-hidden="true" />
            <span>{t('ws.settings')}</span>
            <span className="phase-chip">{t('ws.phase3')}</span>
          </span>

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
