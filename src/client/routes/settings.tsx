import { createFileRoute, useNavigate } from '@tanstack/react-router'
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Download,
  FileJson,
  FileUp,
  Info,
  Laptop,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  TriangleAlert,
  Upload,
  WifiOff,
  X,
} from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Modal } from '@/client/components/modal'
import { usePwa } from '@/client/components/pwa'
import { SyncPill } from '@/client/components/sync-pill'
import { WorkspaceLoadingPanel, WorkspaceOfflineScreen } from '@/client/components/workspace-state'
import { SignOutButton, WorkspaceShell, userInitials } from '@/client/components/workspace-shell'
import { downloadJsonText } from '@/client/lib/download'
import {
  buildPartialCacheExport,
  exportEnvelopeText,
  mergeExportWithDrafts,
  parseImportFileText,
  type ImportParseIssue,
} from '@/client/lib/export-import'
import { en } from '@/client/lib/i18n'
import { formatMiB } from '@/client/lib/notes-view'
import { usePreferences } from '@/client/lib/preferences'
import { deriveWorkspaceSyncStatus } from '@/client/lib/status'
import { useWorkspace } from '@/client/lib/workspace'
import { BETA_LIMITS, type Locale, type ThemePreference } from '@/shared/constants'
import type {
  ExportEnvelope,
  ImportCommitResult,
  ImportPreview,
  ReauthStatus,
} from '@/shared/schemas'

interface SettingsSearch {
  reauth?: 'done' | 'mismatch'
}

const EXPORT_FILENAME = 'azkeep-export-v1.json'
const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024

export const Route = createFileRoute('/settings')({
  validateSearch: (search: Record<string, unknown>): SettingsSearch => ({
    reauth: search.reauth === 'done' || search.reauth === 'mismatch' ? search.reauth : undefined,
  }),
  head: () => ({
    meta: [{ title: `${en['set.title']} — ${en['app.name']}` }],
  }),
  component: SettingsPage,
})

type ImportFailure =
  | { kind: 'json' | 'schema' | 'too_large'; issues?: ImportParseIssue[] }
  | { kind: 'offline' }
  | { kind: 'quota'; preview: ImportPreview }
  | { kind: 'failed'; issues?: ImportParseIssue[] }

type PrefMessage = 'saved' | 'local' | 'failed' | null

function SettingsPage() {
  const { t, locale, theme, setTheme, setLocale } = usePreferences()
  const search = Route.useSearch()
  const navigate = useNavigate()
  const workspace = useWorkspace()
  const pwa = usePwa()

  // Preferences
  const [prefMessage, setPrefMessage] = useState<PrefMessage>(null)

  // Export
  const [includePending, setIncludePending] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [exportMessage, setExportMessage] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)

  // Import
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [importBusy, setImportBusy] = useState<'reading' | 'previewing' | 'committing' | null>(null)
  const [importFilename, setImportFilename] = useState<string | null>(null)
  const [importPayload, setImportPayload] = useState<ExportEnvelope | null>(null)
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [importOpId, setImportOpId] = useState<string | null>(null)
  const [importFailure, setImportFailure] = useState<ImportFailure | null>(null)
  const [importResult, setImportResult] = useState<ImportCommitResult | null>(null)

  // Account deletion / reauth
  const [reauthStatus, setReauthStatus] = useState<ReauthStatus | null>(null)
  const [reauthChecking, setReauthChecking] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteTyped, setDeleteTyped] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  useEffect(() => {
    if (workspace.phase === 'redirect_auth') {
      void navigate({ to: '/auth', replace: true })
    }
  }, [workspace.phase, navigate])

  const refreshReauth = async (): Promise<void> => {
    if (!workspace.canMutate) {
      setReauthStatus(null)
      return
    }
    setReauthChecking(true)
    const result = await workspace.api.getReauthStatus()
    setReauthChecking(false)
    if (result.ok) setReauthStatus(result.data)
    else setReauthStatus(null)
  }

  useEffect(() => {
    if (workspace.phase !== 'ready') return
    if (!workspace.canMutate) {
      setReauthStatus(null)
      return
    }
    let cancelled = false
    void workspace.api.getReauthStatus().then((result) => {
      if (cancelled) return
      setReauthStatus(result.ok ? result.data : null)
    })
    return () => {
      cancelled = true
    }
  }, [workspace.phase, workspace.canMutate, workspace.api, search.reauth])

  if (workspace.phase === 'redirect_auth') {
    return (
      <main id="main" className="wrap auth-wrap">
        <section className="card pad auth-card">
          <div className="state" role="status" aria-live="polite">
            <span className="big" aria-hidden="true">
              <ShieldCheck className="ic" />
            </span>
            <p className="muted">{t('common.loading')}</p>
          </div>
        </section>
      </main>
    )
  }
  if (workspace.phase === 'offline_no_cache') {
    return <WorkspaceOfflineScreen workspace={workspace} />
  }
  if (workspace.phase !== 'ready' || !workspace.profile) {
    return (
      <WorkspaceShell workspace={workspace}>
        <main className="main" id="main">
          <WorkspaceLoadingPanel />
        </main>
      </WorkspaceShell>
    )
  }

  const profile = workspace.profile
  const intlLocale = locale === 'id' ? 'id-ID' : 'en-US'
  const maxNotesFormatted = BETA_LIMITS.maxNotesPerAccount.toLocaleString(intlLocale)
  const maxBytesFormatted = formatMiB(BETA_LIMITS.maxAccountBytes)
  const quotaNotes = workspace.quota?.noteCount ?? workspace.notes.length
  const quotaBytes = workspace.quota?.bytes ?? 0
  const drafts = workspace.drafts
  const pendingCount = drafts.length
  const offline = workspace.isOffline || workspace.reauthRequired
  const status = deriveWorkspaceSyncStatus({
    reauthRequired: workspace.reauthRequired,
    isOffline: workspace.isOffline,
    syncing: workspace.syncing,
    syncError: Boolean(workspace.syncError),
    draftsCount: workspace.drafts.length,
    unresolvedConflicts: 0,
    quotaReached: workspace.quotaReached,
  })

  // ── Preferences ────────────────────────────────────────────────────────
  const savePreference = async (
    patch: { lang?: Locale; theme?: ThemePreference },
    applyLocal: () => void,
  ) => {
    applyLocal()
    if (!workspace.canMutate) {
      setPrefMessage('local')
      return
    }
    const result = await workspace.saveProfilePreferences(patch)
    setPrefMessage(result.ok ? 'saved' : 'failed')
  }

  // ── Export ─────────────────────────────────────────────────────────────
  const exportServerSnapshot = async (withPending: boolean): Promise<boolean> => {
    setExporting(true)
    setExportError(null)
    setExportMessage(null)
    const result = await workspace.api.exportData()
    if (!result.ok) {
      setExporting(false)
      setExportError(t('set.exportFailed'))
      return false
    }
    const snapshot = result.data.export
    if (withPending && pendingCount > 0) {
      const merged = mergeExportWithDrafts(snapshot, drafts, profile.id)
      downloadJsonText(EXPORT_FILENAME, exportEnvelopeText(merged.envelope))
      setExportMessage(
        t('set.exportDone', {
          file: EXPORT_FILENAME,
          scope:
            merged.merged.draftsIncluded > 0
              ? t('set.exportDoneCombined', { count: merged.merged.draftsIncluded })
              : t('set.exportDoneComplete'),
        }),
      )
    } else {
      downloadJsonText(EXPORT_FILENAME, exportEnvelopeText(snapshot))
      setExportMessage(
        t('set.exportDone', { file: EXPORT_FILENAME, scope: t('set.exportDoneComplete') }),
      )
    }
    setExporting(false)
    return true
  }

  const exportPartialCache = () => {
    setExportError(null)
    const withPending = includePending && pendingCount > 0
    const built = buildPartialCacheExport({
      notes: workspace.notes,
      labels: workspace.labels,
      drafts: withPending ? drafts : [],
      userId: profile.id,
      cacheIncomplete: workspace.cacheIncomplete,
    })
    downloadJsonText(EXPORT_FILENAME, exportEnvelopeText(built.envelope))
    const scope =
      built.merged.draftsIncluded > 0
        ? `${t('set.exportDonePartial')}, ${t('set.exportDoneCombined', {
            count: built.merged.draftsIncluded,
          })}`
        : t('set.exportDonePartial')
    setExportMessage(t('set.exportDone', { file: EXPORT_FILENAME, scope }))
  }

  // ── Import ─────────────────────────────────────────────────────────────
  const resetImport = () => {
    setImportFilename(null)
    setImportPayload(null)
    setImportPreview(null)
    setImportOpId(null)
    setImportFailure(null)
    setImportResult(null)
    setImportBusy(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    setImportFilename(file.name)
    setImportPayload(null)
    setImportPreview(null)
    setImportOpId(null)
    setImportFailure(null)
    setImportResult(null)
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setImportFailure({ kind: 'too_large' })
      return
    }
    setImportBusy('reading')
    let text: string
    try {
      text = await file.text()
    } catch {
      setImportBusy(null)
      setImportFailure({ kind: 'json' })
      return
    }
    const parsed = parseImportFileText(text)
    if (!parsed.ok) {
      setImportBusy(null)
      setImportFailure({
        kind: parsed.code === 'invalid_json' ? 'json' : 'schema',
        issues: parsed.issues,
      })
      return
    }
    setImportPayload(parsed.payload)
    if (!workspace.canMutate) {
      setImportBusy(null)
      setImportFailure({ kind: 'offline' })
      return
    }
    setImportBusy('previewing')
    const preview = await workspace.api.importPreview(parsed.payload)
    setImportBusy(null)
    if (!preview.ok) {
      const details = preview.error.details as { issues?: ImportParseIssue[] } | undefined
      setImportFailure({
        kind: 'failed',
        ...(Array.isArray(details?.issues) ? { issues: details.issues } : {}),
      })
      return
    }
    setImportPreview(preview.data)
    setImportOpId(crypto.randomUUID())
    if (!preview.data.within_quota) {
      setImportFailure({ kind: 'quota', preview: preview.data })
    }
  }

  const confirmImport = async () => {
    if (!importPayload || !importOpId || !importPreview || !workspace.canMutate) return
    if (!importPreview.within_quota) return
    setImportBusy('committing')
    setImportFailure(null)
    const result = await workspace.api.importCommit(importOpId, importPayload)
    if (!result.ok) {
      setImportBusy(null)
      if (result.error.code === 'QUOTA_EXCEEDED') {
        const details = result.error.details as { preview?: ImportPreview } | undefined
        const preview = details?.preview ?? importPreview
        setImportPreview(preview)
        setImportFailure({ kind: 'quota', preview })
      } else {
        setImportFailure({ kind: 'failed' })
      }
      return
    }
    setImportResult(result.data)
    setImportPreview(null)
    setImportPayload(null)
    setImportOpId(null)
    setImportBusy(null)
    await workspace.syncNow()
    await workspace.refreshCache()
  }

  // ── Account deletion ──────────────────────────────────────────────────
  const openDeleteModal = () => {
    setDeleteTyped('')
    setDeleteError(null)
    setDeleteOpen(true)
    void refreshReauth()
  }

  const confirmDeleteAccount = async () => {
    if (deleteTyped !== 'DELETE' || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    const result = await workspace.deleteAccountAndClear()
    setDeleteBusy(false)
    if (!result.ok) {
      setDeleteError(
        result.error.code === 'REAUTH_REQUIRED' ? t('set.deleteReauthExpired') : t('set.deleteFailed'),
      )
      return
    }
    if (typeof window !== 'undefined') window.location.assign('/auth?signedout=1')
  }

  const reauthValid = reauthStatus?.reauth_valid === true
  const importTotal = importPreview
    ? importPreview.active_notes + importPreview.archived_notes + importPreview.trashed_notes
    : 0
  const importNotesAfter = quotaNotes + importTotal
  const importBytesAfter = quotaBytes + (importPreview?.bytes ?? 0)

  return (
    <WorkspaceShell workspace={workspace}>
      <main className="main" id="main">
        <div className="topbar">
          <h1>{t('set.title')}</h1>
          <SyncPill status={status} />
          <span className="sp" />
          <button
            type="button"
            className="btn iconbtn"
            onClick={() => void workspace.syncNow()}
            aria-label={t('ws.syncNow')}
            title={t('ws.syncNow')}
            disabled={workspace.syncing || !workspace.navigatorOnline || workspace.reauthRequired}
          >
            <RefreshCw className={`ic sm${workspace.syncing ? ' spin' : ''}`} aria-hidden="true" />
          </button>
        </div>

        <div className="banner-stack">
          {search.reauth === 'done' ? (
            <div className="banner ok" role="status">
              <CheckCircle2 className="ic" aria-hidden="true" />
              <div>
                <b>{t('set.deleteReauthDone')}</b>
              </div>
              <div className="banner-actions">
                <button
                  type="button"
                  className="btn ghost iconbtn"
                  aria-label={t('common.close')}
                  onClick={() => void navigate({ to: '/settings', search: {}, replace: true })}
                >
                  <X className="ic sm" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}
          {search.reauth === 'mismatch' ? (
            <div className="banner danger" role="alert">
              <Ban className="ic" aria-hidden="true" />
              <div>
                <b>{t('set.deleteReauthMismatch')}</b>
              </div>
              <div className="banner-actions">
                <button
                  type="button"
                  className="btn ghost iconbtn"
                  aria-label={t('common.close')}
                  onClick={() => void navigate({ to: '/settings', search: {}, replace: true })}
                >
                  <X className="ic sm" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}
          {workspace.isOffline ? (
            <div className="banner warn" role="status">
              <WifiOff className="ic" aria-hidden="true" />
              <div>
                <b>{t('ws.offlineBannerTitle')}</b>
                <span className="muted">{t('set.prefLocalOnly')}</span>
              </div>
            </div>
          ) : null}
          {workspace.reauthRequired ? (
            <div className="banner warn" role="status">
              <TriangleAlert className="ic" aria-hidden="true" />
              <div>
                <b>{t('ws.reauthBannerTitle')}</b>
                <span className="muted">{t('ws.reauthBannerBody')}</span>
              </div>
            </div>
          ) : null}
        </div>

        <div className="settings-grid">
          {/* Account & profile */}
          <section className="card pad stack settings-card" aria-labelledby="set-account-heading">
            <div className="settings-card-head">
              <span className="avatar" aria-hidden="true">
                {userInitials(profile)}
              </span>
              <div style={{ minWidth: 0 }}>
                <h2 id="set-account-heading" className="settings-card-title">
                  {t('set.accountHeading')}
                </h2>
                <b>{profile.name || profile.email}</b>
                <small className="muted mono" style={{ display: 'block', wordBreak: 'break-all' }}>
                  {profile.email}
                </small>
              </div>
            </div>
            <p className="hint">{t('set.accountScope')}</p>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
              <SignOutButton workspace={workspace} className="btn" />
              {pendingCount > 0 ? (
                <span className="badge warn">
                  {t('set.exportPendingTitle', { count: pendingCount })}
                </span>
              ) : null}
            </div>
          </section>

          {/* Language & theme */}
          <section className="card pad stack settings-card" aria-labelledby="set-prefs-heading">
            <div>
              <h2 id="set-prefs-heading" className="settings-card-title">
                {t('set.prefsHeading')}
              </h2>
              <p className="muted" style={{ fontSize: 'var(--fs-sm)', marginTop: '4px' }}>
                {t('set.prefsLead')}
              </p>
            </div>
            <div className="field">
              <span id="set-lang-label" style={{ fontWeight: 700, fontSize: 'var(--fs-sm)' }}>
                {t('lang.label')}
              </span>
              <div className="segmented" role="group" aria-labelledby="set-lang-label">
                {(['en', 'id'] as const).map((code) => (
                  <button
                    key={code}
                    type="button"
                    aria-pressed={locale === code}
                    onClick={() =>
                      void savePreference({ lang: code }, () => setLocale(code))
                    }
                  >
                    {t(`lang.${code}`)}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <span id="set-theme-label" style={{ fontWeight: 700, fontSize: 'var(--fs-sm)' }}>
                {t('set.themeLabel')}
              </span>
              <div className="segmented" role="group" aria-labelledby="set-theme-label">
                {(
                  [
                    ['light', Sun],
                    ['dark', Moon],
                    ['system', Laptop],
                  ] as const
                ).map(([mode, Icon]) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={theme === mode}
                    onClick={() =>
                      void savePreference({ theme: mode }, () => setTheme(mode))
                    }
                  >
                    <Icon className="ic sm" aria-hidden="true" />
                    {t(`theme.${mode}`)}
                  </button>
                ))}
              </div>
            </div>
            {prefMessage ? (
              <p
                className={`hint${prefMessage === 'failed' ? ' err' : ''}`}
                role="status"
                aria-live="polite"
              >
                {prefMessage === 'saved'
                  ? t('set.prefSaved')
                  : prefMessage === 'local'
                    ? t('set.prefLocalOnly')
                    : t('set.prefFailed')}
              </p>
            ) : null}
          </section>

          {/* PWA, offline & storage */}
          <section className="card pad stack settings-card" aria-labelledby="set-pwa-heading">
            <h2 id="set-pwa-heading" className="settings-card-title">
              {t('set.pwaHeading')}
            </h2>
            <div className="banner">
              {pwa.install.installed ? (
                <CheckCircle2 className="ic" aria-hidden="true" />
              ) : (
                <Download className="ic" aria-hidden="true" />
              )}
              <div>
                <b>
                  {pwa.install.installed
                    ? t('set.pwaInstalled')
                    : pwa.install.canInstall
                      ? t('set.pwaInstallReady')
                      : t('set.pwaUnavailable')}
                </b>
                <span className="muted">{t('set.pwaBody')}</span>
              </div>
              {!pwa.install.installed && pwa.install.canInstall ? (
                <div className="acts">
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => void pwa.installApp()}
                  >
                    <Download className="ic sm" aria-hidden="true" />
                    {t('set.pwaInstallButton')}
                  </button>
                </div>
              ) : null}
            </div>
            {!pwa.install.installed && !pwa.install.canInstall ? (
              <p className="hint">{t('set.pwaInstallHint')}</p>
            ) : null}
            <div className="banner">
              <ShieldCheck className="ic" aria-hidden="true" />
              <div>
                <b>{t('set.pwaShellHeading')}</b>
                <span className="muted">
                  {!pwa.production
                    ? t('set.pwaShellDevOnly')
                    : !pwa.supported
                      ? t('set.pwaShellUnsupported')
                      : pwa.registered
                        ? t('set.pwaShellReady')
                        : t('set.pwaShellPending')}
                </span>
              </div>
            </div>
            {pwa.production && pwa.supported ? (
              <div className="pwa-settings-row">
                <p className="hint">
                  {pwa.updateAvailable ? t('set.pwaUpdateWaiting') : t('set.pwaUpdateNone')}
                </p>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void pwa.checkForUpdate()}
                  disabled={pwa.checking}
                >
                  <RefreshCw className={`ic sm${pwa.checking ? ' spin' : ''}`} aria-hidden="true" />
                  {pwa.checking ? t('set.pwaChecking') : t('set.pwaCheckUpdate')}
                </button>
              </div>
            ) : null}
            <div className="banner warn">
              <ShieldCheck className="ic" aria-hidden="true" />
              <div>
                <b>{t('set.cacheNotBackupTitle')}</b>
                <span className="muted">{t('set.cacheNotBackupBody')}</span>
              </div>
            </div>
            {workspace.cacheIncomplete ? (
              <div className="banner warn" role="status">
                <TriangleAlert className="ic" aria-hidden="true" />
                <div>
                  <b>{t('ws.offlineCacheIncompleteTitle')}</b>
                  <span className="muted">{t('set.exportIncomplete')}</span>
                </div>
              </div>
            ) : null}
          </section>

          {/* Privacy */}
          <section className="card pad stack settings-card" aria-labelledby="set-privacy-heading">
            <h2 id="set-privacy-heading" className="settings-card-title">
              {t('set.privacyHeading')}
            </h2>
            <ul className="settings-list">
              <li>{t('set.privacyOwner')}</li>
              <li>{t('set.privacyNoE2ee')}</li>
              <li>{t('set.privacyDevice')}</li>
              <li>{t('set.privacyLicense')}</li>
            </ul>
          </section>

          {/* Quota & account danger */}
          <section className="card pad stack settings-card" aria-labelledby="set-quota-heading">
            <h2 id="set-quota-heading" className="settings-card-title">
              {t('set.quotaHeading')}
            </h2>
            <div className="quota-stats">
              <span className="badge accent">
                {t('set.quotaNotes', { count: quotaNotes.toLocaleString(intlLocale), max: maxNotesFormatted })}
              </span>
              <span className="badge">
                {t('set.quotaBytes', {
                  bytes: formatMiB(quotaBytes),
                  maxBytes: maxBytesFormatted,
                })}
              </span>
            </div>
            <p className="hint">
              {t('set.quotaLead', {
                maxNotes: maxNotesFormatted,
                maxBytes: maxBytesFormatted,
              })}
            </p>
            {workspace.quotaReached ? (
              <div className="banner danger" role="alert">
                <AlertCircle className="ic" aria-hidden="true" />
                <div>
                  <b>{t('set.quotaExceeded')}</b>
                </div>
              </div>
            ) : null}
          </section>

          {/* Export */}
          <section className="card pad stack settings-card" aria-labelledby="set-export-heading">
            <div>
              <h2 id="set-export-heading" className="settings-card-title">
                {t('set.exportHeading')}
              </h2>
              <p className="muted" style={{ fontSize: 'var(--fs-sm)', marginTop: '4px' }}>
                {t('set.exportBody')}
              </p>
            </div>

            {pendingCount > 0 ? (
              <>
                <div className="banner warn" role="status">
                  <TriangleAlert className="ic" aria-hidden="true" />
                  <div>
                    <b>{t('set.exportPendingTitle', { count: pendingCount })}</b>
                    <span className="muted">{t('set.exportPendingBody')}</span>
                  </div>
                </div>
                <label className="checkrow" htmlFor="export-include-pending">
                  <input
                    id="export-include-pending"
                    type="checkbox"
                    checked={includePending}
                    onChange={(event) => setIncludePending(event.target.checked)}
                    disabled={exporting}
                  />
                  <span>{t('set.exportIncludePending', { count: pendingCount })}</span>
                </label>
              </>
            ) : null}

            {offline ? (
              <div className="banner warn" role="status">
                <WifiOff className="ic" aria-hidden="true" />
                <div>
                  <b>{t('set.exportOfflineTitle')}</b>
                  <span className="muted">{t('set.exportOfflineBody')}</span>
                </div>
              </div>
            ) : null}
            {workspace.cacheIncomplete && !offline ? (
              <p className="hint err">{t('set.exportIncomplete')}</p>
            ) : null}

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
              {offline ? (
                <button type="button" className="btn primary" onClick={exportPartialCache} disabled={exporting}>
                  <Download className="ic sm" aria-hidden="true" />
                  {t('set.exportPartialButton')}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => void exportServerSnapshot(includePending && pendingCount > 0)}
                  disabled={exporting || !workspace.canMutate}
                >
                  <Download className="ic sm" aria-hidden="true" />
                  {exporting
                    ? t('set.exportBusy')
                    : pendingCount > 0 && includePending
                      ? t('set.exportCombinedButton')
                      : t('set.exportButton')}
                </button>
              )}
              <span className="hint mono">{EXPORT_FILENAME}</span>
            </div>

            {exportMessage ? (
              <div className="banner ok" role="status" aria-live="polite">
                <CheckCircle2 className="ic" aria-hidden="true" />
                <div>
                  <b>{exportMessage}</b>
                </div>
              </div>
            ) : null}
            {exportError ? (
              <div className="banner danger" role="alert">
                <TriangleAlert className="ic" aria-hidden="true" />
                <div>
                  <b>{exportError}</b>
                </div>
              </div>
            ) : null}
          </section>

          {/* Import */}
          <section className="card pad stack settings-card" aria-labelledby="set-import-heading">
            <div>
              <h2 id="set-import-heading" className="settings-card-title">
                {t('set.importHeading')}
              </h2>
              <p className="muted" style={{ fontSize: 'var(--fs-sm)', marginTop: '4px' }}>
                {t('set.importBody')}
              </p>
            </div>

            {offline ? (
              <div className="banner warn" role="status">
                <WifiOff className="ic" aria-hidden="true" />
                <div>
                  <b>{t('set.importOfflineTitle')}</b>
                  <span className="muted">{t('set.importOfflineBody')}</span>
                </div>
              </div>
            ) : null}

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
              <label className="btn" htmlFor="import-file">
                <FileUp className="ic sm" aria-hidden="true" />
                {t('set.importChoose')}
              </label>
              <input
                ref={fileInputRef}
                id="import-file"
                className="sr"
                type="file"
                accept=".json,application/json"
                aria-label={t('set.importFileLabel')}
                onChange={(event) => void handleImportFile(event)}
                disabled={importBusy !== null}
              />
              {importFilename ? (
                <span className="hint mono" style={{ wordBreak: 'break-all' }}>
                  {importFilename}
                </span>
              ) : null}
              {importBusy === 'reading' || importBusy === 'previewing' ? (
                <span className="badge" role="status">
                  {t('set.importReading')}
                </span>
              ) : null}
            </div>

            {importResult ? (
              <div className="banner ok" role="status" aria-live="polite">
                <CheckCircle2 className="ic" aria-hidden="true" />
                <div>
                  <b>{t('set.importDoneTitle')}</b>
                  <span className="muted">
                    {t('set.importDoneBody', {
                      notes: importResult.imported.total_notes,
                      active: importResult.imported.active_notes,
                      archived: importResult.imported.archived_notes,
                      trash: importResult.imported.trashed_notes,
                      created: importResult.imported.labels_created,
                      reused: importResult.imported.labels_reused,
                    })}
                  </span>
                </div>
                <div className="banner-actions">
                  <button type="button" className="btn" onClick={resetImport}>
                    {t('set.importTryAnother')}
                  </button>
                </div>
              </div>
            ) : null}

            {importPreview && importFailure?.kind !== 'quota' && !importResult ? (
              <div className="import-preview card pad" aria-labelledby="import-preview-title">
                <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                  <FileJson className="ic" aria-hidden="true" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <h3 id="import-preview-title">
                      {t('set.importPreviewTitle', { name: importFilename ?? EXPORT_FILENAME })}
                    </h3>
                    <p className="muted" style={{ fontSize: 'var(--fs-sm)', marginTop: '4px' }}>
                      {t('set.importPreviewValid')}
                    </p>
                  </div>
                  <span className="badge ok">{t('set.importNotesReady', { count: importTotal })}</span>
                </div>
                <div className="import-preview-stats">
                  <div>
                    <small className="muted">{t('set.importPreviewCounts', {
                      active: importPreview.active_notes,
                      archived: importPreview.archived_notes,
                      trashed: importPreview.trashed_notes,
                      labels: importPreview.labels,
                    })}</small>
                  </div>
                  <div className="quota-stats">
                    <span className="badge">
                      {t('set.quotaNotes', {
                        count: importNotesAfter.toLocaleString(intlLocale),
                        max: maxNotesFormatted,
                      })}
                    </span>
                    <span className="badge">
                      {t('set.quotaBytes', {
                        bytes: formatMiB(importBytesAfter),
                        maxBytes: maxBytesFormatted,
                      })}
                    </span>
                  </div>
                </div>
                <div className="banner info">
                  <Info className="ic" aria-hidden="true" />
                  <div>
                    <b>{t('set.importPolicyTitle')}</b>
                    <span className="muted">
                      {t('set.importPolicyBody', {
                        trashed: importPreview.trashed_notes,
                        notes: importNotesAfter.toLocaleString(intlLocale),
                        maxNotes: maxNotesFormatted,
                      })}
                    </span>
                  </div>
                </div>
                {importFailure?.kind === 'failed' ? (
                  <div className="banner danger" role="alert">
                    <TriangleAlert className="ic" aria-hidden="true" />
                    <div>
                      <b>{t('set.importFailed')}</b>
                    </div>
                  </div>
                ) : null}
                <div className="acts" style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <button type="button" className="btn" onClick={resetImport} disabled={importBusy !== null}>
                    {t('set.importClose')}
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => void confirmImport()}
                    disabled={
                      !workspace.canMutate ||
                      importBusy !== null ||
                      !importPreview.within_quota
                    }
                  >
                    <Upload className="ic sm" aria-hidden="true" />
                    {importBusy === 'committing'
                      ? t('set.importBusy')
                      : t('set.importConfirm', { count: importTotal })}
                  </button>
                </div>
                {importBusy === 'committing' ? (
                  <p className="hint" role="status">
                    {t('set.importBusy')}
                  </p>
                ) : null}
              </div>
            ) : null}

            {importFailure?.kind === 'quota' ? (
              <div className="banner danger" role="alert">
                <AlertCircle className="ic" aria-hidden="true" />
                <div>
                  <b>{t('set.importLimitTitle')}</b>
                  <span className="muted">
                    {t('set.importQuotaBody', {
                      maxNotes: maxNotesFormatted,
                      maxBytes: maxBytesFormatted,
                    })}
                  </span>
                </div>
                <div className="banner-actions">
                  <button type="button" className="btn" onClick={resetImport}>
                    {t('set.importTryAnother')}
                  </button>
                </div>
              </div>
            ) : null}

            {importFailure &&
            (importFailure.kind === 'json' ||
              importFailure.kind === 'schema' ||
              importFailure.kind === 'too_large' ||
              importFailure.kind === 'offline' ||
              (importFailure.kind === 'failed' && !importPreview)) ? (
              <div className="banner danger" role="alert">
                <TriangleAlert className="ic" aria-hidden="true" />
                <div>
                  <b>
                    {importFailure.kind === 'json'
                      ? t('set.importInvalidJsonTitle')
                      : importFailure.kind === 'schema'
                        ? t('set.importInvalidSchemaTitle')
                        : importFailure.kind === 'too_large'
                          ? t('set.importTooLargeTitle')
                          : importFailure.kind === 'offline'
                            ? t('set.importOfflineTitle')
                            : t('set.importFailed')}
                  </b>
                  <span className="muted">
                    {importFailure.kind === 'json' || importFailure.kind === 'schema'
                      ? t('set.importInvalidBody')
                      : importFailure.kind === 'too_large'
                        ? t('set.importTooLargeBody')
                        : importFailure.kind === 'offline'
                          ? t('set.importOfflineBody')
                          : t('set.importFailed')}
                  </span>
                  {'issues' in importFailure &&
                  importFailure.kind !== 'json' &&
                  importFailure.issues &&
                  importFailure.issues.length > 0 ? (
                    <ul className="import-issues">
                      {importFailure.issues.slice(0, 5).map((issue, index) => (
                        <li key={`${issue.path}:${index}`}>
                          <span className="mono">{issue.path || t('set.importRoot')}</span>: {issue.message}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
                {importFailure.kind !== 'offline' || !workspace.isOffline ? (
                  <div className="banner-actions">
                    <button type="button" className="btn" onClick={resetImport}>
                      {t('set.importTryAnother')}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>

          {/* Delete account */}
          <section className="card pad stack settings-card settings-danger" aria-labelledby="set-delete-heading">
            <div>
              <h2 id="set-delete-heading" className="settings-card-title">
                {t('set.deleteHeading')}
              </h2>
              <p className="muted" style={{ fontSize: 'var(--fs-sm)', marginTop: '4px' }}>
                {t('set.deleteLead')}
              </p>
            </div>
            <div>
              <button type="button" className="btn danger" onClick={openDeleteModal}>
                {t('set.deleteButton')}
              </button>
            </div>
          </section>
        </div>

        <Modal
          open={deleteOpen}
          onClose={() => {
            if (!deleteBusy) setDeleteOpen(false)
          }}
          titleId="delete-account-title"
          busy={deleteBusy}
        >
          {offline || !workspace.canMutate ? (
            <>
              <h2 id="delete-account-title">{t('set.deleteOfflineTitle')}</h2>
              <p>{t('set.deleteOfflineBody')}</p>
              <div className="acts">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setDeleteOpen(false)}
                  data-modal-autofocus=""
                >
                  {t('common.cancel')}
                </button>
              </div>
            </>
          ) : (
            <>
              <h2 id="delete-account-title">{t('set.deleteTitle')}</h2>
              <p>{t('set.deleteBody')}</p>
              <div className="banner warn" role="status">
                <TriangleAlert className="ic" aria-hidden="true" />
                <div>
                  <b>{t('set.deleteLocalNote')}</b>
                </div>
              </div>
              <div className="banner">
                <Download className="ic" aria-hidden="true" />
                <div>
                  <b>{t('set.deleteExportNote')}</b>
                </div>
                <div className="banner-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void exportServerSnapshot(pendingCount > 0)}
                    disabled={exporting || deleteBusy}
                  >
                    <Download className="ic sm" aria-hidden="true" />
                    {exporting ? t('set.exportBusy') : t('set.deleteExportFirst')}
                  </button>
                </div>
              </div>
              {exportMessage ? (
                <p className="hint" role="status">
                  {exportMessage}
                </p>
              ) : null}
              {exportError ? (
                <p className="modal-error" role="alert">
                  {exportError}
                </p>
              ) : null}
              <div className="field">
                <span style={{ fontWeight: 700, fontSize: 'var(--fs-sm)' }}>
                  {t('set.deleteReauthLabel')}
                </span>
                {reauthChecking ? (
                  <p className="hint">{t('set.deleteReauthChecking')}</p>
                ) : reauthValid ? (
                  <p className="hint" role="status">
                    <CheckCircle2
                      className="ic sm"
                      aria-hidden="true"
                      style={{ verticalAlign: '-2px', marginRight: '6px' }}
                    />
                    {t('set.deleteReauthValid')}
                  </p>
                ) : (
                  <>
                    <p className="hint">{t('set.deleteReauthMissing')}</p>
                    <div>
                      <a className="btn" href="/api/auth/reauth">
                        <ShieldCheck className="ic sm" aria-hidden="true" />
                        {t('set.deleteReauthButton')}
                      </a>
                    </div>
                  </>
                )}
              </div>
              <div className="field">
                <label htmlFor="delete-confirm-input">{t('set.deleteTypeLabel')}</label>
                <input
                  id="delete-confirm-input"
                  className="input mono"
                  type="text"
                  value={deleteTyped}
                  onChange={(event) => setDeleteTyped(event.target.value)}
                  placeholder="DELETE"
                  autoComplete="off"
                  disabled={deleteBusy}
                  aria-describedby="delete-confirm-hint"
                />
                <span className="hint" id="delete-confirm-hint">
                  {t('set.deleteTypeHint')}
                </span>
              </div>
              {deleteError ? (
                <p className="modal-error" role="alert">
                  {deleteError}
                </p>
              ) : null}
              <div className="acts">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setDeleteOpen(false)}
                  disabled={deleteBusy}
                  data-modal-autofocus=""
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => void confirmDeleteAccount()}
                  disabled={deleteTyped !== 'DELETE' || !reauthValid || deleteBusy}
                >
                  {deleteBusy ? t('set.deleteBusy') : t('set.deleteConfirm')}
                </button>
              </div>
            </>
          )}
        </Modal>
      </main>
    </WorkspaceShell>
  )
}
