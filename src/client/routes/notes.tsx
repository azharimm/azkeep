import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import {
  AlertCircle,
  CheckSquare,
  Clock,
  Download,
  FileText,
  GitCompare,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Tag,
  TriangleAlert,
  WifiOff,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { NoteCard, type EditorTarget } from '@/client/components/note-card'
import { SyncPill } from '@/client/components/sync-pill'
import { LanguageSwitch, ThemeToggle } from '@/client/components/toggles'
import { WorkspaceShell } from '@/client/components/workspace-shell'
import { BrandLockup } from '@/client/components/brand'
import { draftsBackupText, downloadJsonText } from '@/client/lib/download'
import { en } from '@/client/lib/i18n'
import {
  findConflictPair,
  findDraftForNote,
  formatMiB,
  groupNotes,
  isUnresolvedConflict,
} from '@/client/lib/notes-view'
import { usePreferences } from '@/client/lib/preferences'
import { deriveWorkspaceSyncStatus } from '@/client/lib/status'
import { useWorkspace } from '@/client/lib/workspace'
import {
  QUICK_CAPTURE_STORAGE_KEY,
  serializeQuickCaptureDraft,
} from '@/client/lib/editor-model'
import { BETA_LIMITS, type NoteType } from '@/shared/constants'
import type { Label, Note, RecoveryDraft } from '@/shared/schemas'

interface NotesSearch {
  label?: string
  q?: string
}

export const Route = createFileRoute('/notes')({
  validateSearch: (search: Record<string, unknown>): NotesSearch => ({
    label: typeof search.label === 'string' && search.label ? search.label : undefined,
    q: typeof search.q === 'string' && search.q ? search.q : undefined,
  }),
  head: () => ({
    meta: [{ title: `${en['ws.notes']} — ${en['app.name']}` }],
  }),
  component: NotesPage,
})

function draftLabel(draft: RecoveryDraft, note: Note | undefined, t: ReturnType<typeof usePreferences>['t']): string {
  const payloadTitle = draft.payload.title.trim()
  if (payloadTitle) return payloadTitle
  if (note?.title.trim()) return note.title.trim()
  return draft.note_id ? t('ws.untitled') : t('ws.draftUntitled')
}

function NotesSkeleton() {
  const { t } = usePreferences()
  return (
    <>
      <div className="topbar">
        <h1>{t('ws.notes')}</h1>
        <SyncPill status="syncing" />
        <span className="sp" />
      </div>
      <p className="sr" role="status" aria-live="polite">
        {t('ws.loadingNotes')}
      </p>
      <div className="notes-grid" aria-busy="true">
        {Array.from({ length: 6 }).map((_, index) => (
          <div className="card pad" key={index} style={{ display: 'grid', gap: '10px', minHeight: '150px' }}>
            <span className="sk" style={{ width: '55%', height: '16px' }} />
            <span className="sk" style={{ width: '100%' }} />
            <span className="sk" style={{ width: '88%' }} />
            <span className="sk" style={{ width: '64%' }} />
            <span className="sk" style={{ width: '34%', marginTop: '8px' }} />
          </div>
        ))}
      </div>
    </>
  )
}

function NotesPage() {
  const { t } = usePreferences()
  const search = Route.useSearch()
  const navigate = useNavigate()
  const workspace = useWorkspace()
  const [query, setQuery] = useState(search.q ?? '')
  const [quickText, setQuickText] = useState('')

  const labelId = search.label ?? null
  const setLabelFilter = useCallback(
    (next: string | null) => {
      void navigate({ to: '/notes', search: next ? { label: next } : {}, replace: true })
    },
    [navigate],
  )

  useEffect(() => {
    if (workspace.phase === 'redirect_auth') {
      void navigate({ to: '/auth', replace: true })
    }
  }, [workspace.phase, navigate])

  const labelsById = useMemo(
    () => new Map<string, Label>(workspace.labels.map((label) => [label.id, label])),
    [workspace.labels],
  )
  const notesById = useMemo(
    () => new Map<string, Note>(workspace.notes.map((note) => [note.id, note])),
    [workspace.notes],
  )
  const resolvedSet = useMemo(() => new Set(workspace.resolvedConflictIds), [workspace.resolvedConflictIds])
  const grouped = useMemo(
    () =>
      groupNotes(workspace.notes, {
        query,
        labelId,
        resolvedConflictIds: workspace.resolvedConflictIds,
      }),
    [workspace.notes, query, labelId, workspace.resolvedConflictIds],
  )

  const unresolvedSet = useMemo(() => {
    const set = new Set<string>()
    for (const note of workspace.notes) {
      if (isUnresolvedConflict(note, notesById, resolvedSet)) set.add(note.id)
    }
    return set
  }, [workspace.notes, notesById, resolvedSet])

  const status = deriveWorkspaceSyncStatus({
    reauthRequired: workspace.reauthRequired,
    isOffline: workspace.isOffline,
    syncing: workspace.syncing,
    syncError: Boolean(workspace.syncError),
    draftsCount: workspace.drafts.length,
    unresolvedConflicts: unresolvedSet.size,
    quotaReached: workspace.quotaReached,
  })

  const startQuick = (type: NoteType) => {
    if (!workspace.canMutate) return
    try {
      const text = quickText.trim()
      if (text) {
        window.sessionStorage.setItem(
          QUICK_CAPTURE_STORAGE_KEY,
          serializeQuickCaptureDraft(type, quickText.slice(0, BETA_LIMITS.maxBodyChars)),
        )
      } else {
        window.sessionStorage.removeItem(QUICK_CAPTURE_STORAGE_KEY)
      }
    } catch {
      // Session storage may be blocked; navigation still opens an empty editor.
    }
    if (type === 'checklist') {
      void navigate({ to: '/editor/$id', params: { id: 'new' }, search: { type: 'checklist' } })
    } else {
      void navigate({ to: '/editor/$id', params: { id: 'new' }, search: {} })
    }
  }

  // ── Offline no-cache screen (no shell because there is no readable account) ──
  if (workspace.phase === 'offline_no_cache' || workspace.phase === 'redirect_auth') {
    if (workspace.phase === 'redirect_auth') {
      return (
        <main id="main" className="wrap auth-wrap">
          <section className="card pad auth-card">
            <div className="state" role="status" aria-live="polite">
              <span className="big" aria-hidden="true">
                <FileText className="ic" />
              </span>
              <p className="muted">{t('common.loading')}</p>
            </div>
          </section>
        </main>
      )
    }
    return (
      <>
        <a className="skip" href="#main">
          {t('nav.skip')}
        </a>
        <header className="nav solid">
          <div className="nav-in">
            <Link className="brand" to="/" aria-label={t('app.name')}>
              <BrandLockup />
            </Link>
            <nav className="nav-links" aria-label={t('nav.overview')}>
              <span className="nav-toggles">
                <ThemeToggle />
                <LanguageSwitch />
              </span>
            </nav>
          </div>
        </header>
        <main id="main" className="wrap auth-wrap offline-no-cache">
          <section className="card pad auth-card">
            <div className="state warn">
              <span className="big" aria-hidden="true">
                <WifiOff className="ic" />
              </span>
              <h1 style={{ fontSize: 'var(--fs-2xl)' }}>{t('ws.offlineNoCacheTitle')}</h1>
              <p className="muted">{t('ws.offlineNoCacheBody')}</p>
              <div className="google-row" style={{ marginTop: 'var(--s2)' }}>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => void workspace.reconnect()}
                  disabled={!workspace.navigatorOnline}
                  title={!workspace.navigatorOnline ? t('auth.offlineNote') : undefined}
                >
                  <RefreshCw className="ic sm" aria-hidden="true" />
                  {t('common.retry')}
                </button>
                <Link to="/auth" className="btn">
                  {t('nav.signIn')}
                </Link>
                <Link to="/" className="btn ghost">
                  {t('auth.backHome')}
                </Link>
              </div>
            </div>
          </section>
        </main>
      </>
    )
  }

  const loading = workspace.phase === 'loading' || !workspace.profile
  const quota = workspace.quota
  const unresolvedConflicts = grouped.conflicts
  const hasAnyVisible =
    grouped.searchMode
      ? grouped.results.length > 0
      : grouped.conflicts.length > 0 || grouped.pinned.length > 0 || grouped.others.length > 0

  const renderCards = (notes: readonly Note[], searchMode: boolean) =>
    notes.map((note) => (
      <NoteCard
        key={note.id}
        note={note}
        labelsById={labelsById}
        draft={findDraftForNote(workspace.drafts, note.id)}
        showArchived={searchMode}
        showConflict={searchMode && unresolvedSet.has(note.id)}
      />
    ))

  const newNoteLink = (type?: 'checklist', className?: string, label?: string) => {
    if (!workspace.canMutate) {
      return (
        <button
          type="button"
          className={className}
          disabled
          aria-disabled="true"
          title={t('status.offlineReadOnly')}
        >
          <Plus className="ic sm" aria-hidden="true" />
          <span>{label ?? t('ws.newNote')}</span>
        </button>
      )
    }
    return (
      <Link
        to="/editor/$id"
        params={{ id: 'new' }}
        search={type === 'checklist' ? { type: 'checklist' } : {}}
        className={className}
      >
        <Plus className="ic sm" aria-hidden="true" />
        <span>{label ?? t('ws.newNote')}</span>
      </Link>
    )
  }

  return (
    <WorkspaceShell workspace={workspace} activeLabelId={labelId}>
      <main className="main" id="main">
        {loading ? (
          <NotesSkeleton />
        ) : (
          <>
            <div className="topbar">
              <h1>{t('ws.notes')}</h1>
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
                <RefreshCw
                  className={`ic sm${workspace.syncing ? ' spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
              {newNoteLink(undefined, 'btn primary hide-sm', t('ws.newNote'))}
            </div>

            <div className="banner-stack">
              {workspace.isOffline ? (
                <div className="banner warn" role="status">
                  <WifiOff className="ic" aria-hidden="true" />
                  <div>
                    <b>{t('ws.offlineBannerTitle')}</b>
                    <span className="muted">{t('ws.offlineBannerBody')}</span>
                  </div>
                  {workspace.navigatorOnline ? (
                    <div className="banner-actions">
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => void workspace.reconnect()}
                      >
                        <RefreshCw className="ic sm" aria-hidden="true" />
                        {t('common.retry')}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {workspace.cacheIncomplete && !workspace.isOffline ? (
                <div className="banner warn" role="status">
                  <TriangleAlert className="ic" aria-hidden="true" />
                  <div>
                    <b>{t('ws.offlineCacheIncompleteTitle')}</b>
                    <span className="muted">{t('ws.offlineCacheIncompleteBody')}</span>
                  </div>
                </div>
              ) : null}

              {workspace.reauthRequired ? (
                <div className="banner danger" role="alert">
                  <TriangleAlert className="ic" aria-hidden="true" />
                  <div>
                    <b>{t('ws.reauthBannerTitle')}</b>
                    <span className="muted">{t('ws.reauthBannerBody')}</span>
                  </div>
                  <div className="banner-actions">
                    <Link to="/auth" search={{ reauth: true }} className="btn primary">
                      {t('ws.reauthCta')}
                    </Link>
                  </div>
                </div>
              ) : null}

              {workspace.syncError && !workspace.reauthRequired && !workspace.isOffline ? (
                <div className="banner danger" role="alert">
                  <TriangleAlert className="ic" aria-hidden="true" />
                  <div>
                    <b>{t('ws.syncErrorTitle')}</b>
                    <span className="muted">{t('ws.syncErrorBody')}</span>
                  </div>
                  <div className="banner-actions">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void workspace.syncNow()}
                      disabled={workspace.syncing}
                    >
                      <RefreshCw className="ic sm" aria-hidden="true" />
                      {t('ws.retrySync')}
                    </button>
                  </div>
                </div>
              ) : null}

              {unresolvedConflicts.map((copy) => {
                const pair = findConflictPair(copy, notesById)
                const target: EditorTarget = {
                  id: pair.server?.id ?? copy.id,
                  conflict: copy.id,
                }
                return (
                  <div className="banner warn" role="status" key={copy.id}>
                    <GitCompare className="ic" aria-hidden="true" />
                    <div>
                      <b>
                        {pair.server
                          ? t('ws.conflictBannerTitle', {
                              title: pair.server.title.trim() || t('ws.untitled'),
                            })
                          : t('ws.conflictBannerDeletedTitle')}
                      </b>
                      <span className="muted">
                        {pair.server ? t('ws.conflictBannerBody') : t('ws.conflictBannerDeletedBody')}
                      </span>
                    </div>
                    <div className="banner-actions">
                      <Link
                        to="/editor/$id"
                        params={{ id: target.id }}
                        search={{ conflict: target.conflict }}
                        className="btn primary"
                      >
                        {t('ws.conflictReview')}
                      </Link>
                    </div>
                  </div>
                )
              })}

              {workspace.drafts.length > 0 ? (
                <div className="banner warn" role="status">
                  <Clock className="ic" aria-hidden="true" />
                  <div>
                    <b>{t('ws.draftsBannerTitle')}</b>
                    <span className="muted">
                      {workspace.drafts.length === 1
                        ? t('ws.draftsBannerNoteBody', {
                            title: draftLabel(
                              workspace.drafts[0] as RecoveryDraft,
                              notesById.get(workspace.drafts[0]?.note_id ?? ''),
                              t,
                            ),
                          })
                        : t('ws.draftsBannerBody', { count: workspace.drafts.length })}
                    </span>
                  </div>
                  <div className="banner-actions">
                    {workspace.drafts.slice(0, 3).map((draft) => (
                      <Link
                        key={`${draft.note_id ?? 'new'}:${draft.operation_id}`}
                        to="/editor/$id"
                        params={{ id: draft.note_id ?? 'new' }}
                        className="btn primary"
                      >
                        {t('ws.resumeDraft')}
                        {workspace.drafts.length > 1
                          ? `: ${draftLabel(draft, notesById.get(draft.note_id ?? ''), t)}`
                          : ''}
                      </Link>
                    ))}
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        downloadJsonText('azkeep-recovery-drafts.json', draftsBackupText(workspace.drafts))
                      }
                    >
                      <Download className="ic sm" aria-hidden="true" />
                      {t('ws.draftsDownload')}
                    </button>
                  </div>
                </div>
              ) : null}

              {workspace.quotaReached && quota ? (
                <div className="banner danger" role="alert">
                  <AlertCircle className="ic" aria-hidden="true" />
                  <div>
                    <b>
                      {t('ws.quotaBannerTitle', {
                        notes: quota.noteCount,
                        maxNotes: quota.maxNotes,
                        bytes: formatMiB(quota.bytes),
                        maxBytes: formatMiB(quota.maxBytes),
                      })}
                    </b>
                    <span className="muted">{t('ws.quotaBannerBody')}</span>
                  </div>
                  {workspace.drafts.length > 0 ? (
                    <div className="banner-actions">
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          downloadJsonText('azkeep-recovery-drafts.json', draftsBackupText(workspace.drafts))
                        }
                      >
                        <Download className="ic sm" aria-hidden="true" />
                        {t('ws.draftsDownload')}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* Search + label chips (read-only allowed offline) */}
            <div
              className="search-row"
              style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}
            >
              <label className="searchbar">
                <Search className="ic sm" aria-hidden="true" />
                <span className="sr">{t('ws.searchLabel')}</span>
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('ws.searchPlaceholder')}
                  aria-label={t('ws.searchLabel')}
                />
                {query ? (
                  <button
                    type="button"
                    className="search-clear"
                    onClick={() => setQuery('')}
                    aria-label={t('ws.searchClear')}
                    title={t('ws.searchClear')}
                  >
                    <X className="ic sm" aria-hidden="true" />
                  </button>
                ) : null}
              </label>
              <div className="chips" role="group" aria-label={t('ws.filterByLabel')}>
                <button
                  type="button"
                  className="chip"
                  aria-pressed={!labelId}
                  onClick={() => setLabelFilter(null)}
                >
                  {t('ws.filterAll')}
                </button>
                {workspace.labels.map((label) => (
                  <button
                    key={label.id}
                    type="button"
                    className="chip"
                    aria-pressed={labelId === label.id}
                    onClick={() => setLabelFilter(labelId === label.id ? null : label.id)}
                  >
                    <Tag className="ic sm" aria-hidden="true" />
                    {label.name}
                  </button>
                ))}
              </div>
            </div>

            {grouped.searchMode ? (
              <div className="banner info" role="status" style={{ marginTop: 'var(--s3)' }}>
                <Search className="ic" aria-hidden="true" />
                <div>
                  <b>
                    {t('ws.searchResults', {
                      count: grouped.results.length,
                      query: query.trim(),
                    })}
                  </b>
                  {workspace.isOffline ? (
                    <span className="muted">{t('ws.searchLocalNote')}</span>
                  ) : null}
                </div>
                <div className="banner-actions">
                  <button type="button" className="chip" onClick={() => setQuery('')}>
                    <X className="ic sm" aria-hidden="true" />
                    {t('ws.searchClear')}
                  </button>
                </div>
              </div>
            ) : workspace.isOffline ? (
              <p className="hint" style={{ marginTop: '10px' }}>
                {t('ws.searchLocalNote')}
              </p>
            ) : null}

            {/* Quick capture (desktop) */}
            <form
              className="quick-bar"
              aria-label={t('ws.quickAria')}
              onSubmit={(event) => {
                event.preventDefault()
                startQuick('text')
              }}
              style={{ marginTop: 'var(--s4)' }}
            >
              <label className="sr" htmlFor="quick-capture-input">
                {t('ws.quickAria')}
              </label>
              <input
                id="quick-capture-input"
                className="quick-input"
                type="text"
                value={quickText}
                onChange={(event) => setQuickText(event.target.value)}
                placeholder={workspace.canMutate ? t('ws.quickPlaceholder') : t('ws.quickOffline')}
                disabled={!workspace.canMutate}
                title={!workspace.canMutate ? t('ws.quickOffline') : undefined}
                autoComplete="off"
                maxLength={BETA_LIMITS.maxBodyChars}
              />
              <div className="quick-actions">
                <button
                  type="submit"
                  className="btn ghost"
                  disabled={!workspace.canMutate}
                  title={!workspace.canMutate ? t('ws.quickOffline') : t('ws.quickAddText')}
                >
                  <FileText className="ic sm" aria-hidden="true" />
                  <span>{t('ws.quickText')}</span>
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={!workspace.canMutate}
                  title={!workspace.canMutate ? t('ws.quickOffline') : t('ws.quickAddChecklist')}
                  onClick={() => startQuick('checklist')}
                >
                  <CheckSquare className="ic sm" aria-hidden="true" />
                  <span>{t('ws.quickChecklist')}</span>
                </button>
              </div>
            </form>

            {!hasAnyVisible ? (
              <div className="state card" style={{ marginTop: 'var(--s4)', maxWidth: '560px' }}>
                <span className="big" aria-hidden="true">
                  {grouped.searchMode ? <Search className="ic" /> : <FileText className="ic" />}
                </span>
                {grouped.searchMode ? (
                  <>
                    <h2 style={{ fontSize: 'var(--fs-xl)' }}>{t('ws.emptyFilterTitle')}</h2>
                    <p className="muted">{t('ws.searchNoResults', { query: query.trim() })}</p>
                    <button type="button" className="btn primary" onClick={() => setQuery('')}>
                      <X className="ic sm" aria-hidden="true" />
                      {t('ws.searchClear')}
                    </button>
                  </>
                ) : grouped.totalActive === 0 ? (
                  <>
                    <h2 style={{ fontSize: 'var(--fs-xl)' }}>{t('ws.emptyTitle')}</h2>
                    <p className="muted">{t('ws.emptyBody')}</p>
                    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
                      {newNoteLink(undefined, 'btn primary', t('ws.createNote'))}
                      {newNoteLink('checklist', 'btn', t('ws.createChecklist'))}
                    </div>
                  </>
                ) : (
                  <>
                    <h2 style={{ fontSize: 'var(--fs-xl)' }}>{t('ws.emptyFilterTitle')}</h2>
                    <p className="muted">{t('ws.emptyFilterBody')}</p>
                    {labelId ? (
                      <button type="button" className="btn primary" onClick={() => setLabelFilter(null)}>
                        {t('ws.filterAll')}
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            ) : grouped.searchMode ? (
              <div className="notes-grid" style={{ marginTop: 'var(--s4)' }}>
                {renderCards(grouped.results, true)}
              </div>
            ) : (
              <>
                {grouped.conflicts.length > 0 ? (
                  <section aria-labelledby="conflict-heading">
                    <div className="sec-label" id="conflict-heading">
                      <GitCompare className="ic sm" aria-hidden="true" />
                      <span>{t('ws.needReview')}</span>
                    </div>
                    <div className="notes-grid two-col">
                      {unresolvedConflicts.flatMap((copy) => {
                        const pair = findConflictPair(copy, notesById)
                        const target: EditorTarget = {
                          id: pair.server?.id ?? copy.id,
                          conflict: copy.id,
                        }
                        const cards = [
                          <NoteCard
                            key={`${copy.id}:copy`}
                            note={copy}
                            labelsById={labelsById}
                            showConflict
                            target={target}
                            draft={findDraftForNote(workspace.drafts, copy.id)}
                            headBadge={<span className="badge warn">{t('ws.conflictCopy')}</span>}
                            extraBadge={<span className="badge warn">{t('ws.conflictReview')}</span>}
                          />,
                        ]
                        if (pair.server) {
                          cards.unshift(
                            <NoteCard
                              key={`${copy.id}:server`}
                              note={pair.server}
                              labelsById={labelsById}
                              target={target}
                              headBadge={
                                <span className="badge ok">
                                  {t('editor.conflictRevision', { revision: pair.server.revision })}
                                </span>
                              }
                              extraBadge={<span className="badge warn">{t('ws.conflictReview')}</span>}
                            />,
                          )
                        }
                        return cards
                      })}
                    </div>
                  </section>
                ) : null}

                {grouped.pinned.length > 0 ? (
                  <section aria-labelledby="pinned-heading">
                    <div className="sec-label" id="pinned-heading">
                      <Pin className="ic sm" aria-hidden="true" />
                      <span>{t('ws.pinned')}</span>
                    </div>
                    <div className="notes-grid">{renderCards(grouped.pinned, false)}</div>
                  </section>
                ) : null}

                {grouped.others.length > 0 ? (
                  <section aria-labelledby="others-heading">
                    <div className="sec-label" id="others-heading">
                      <span>{t('ws.others')}</span>
                    </div>
                    <div className="notes-grid">{renderCards(grouped.others, false)}</div>
                  </section>
                ) : null}
              </>
            )}

            {/* Mobile FAB */}
            {workspace.canMutate ? (
              <Link to="/editor/$id" params={{ id: 'new' }} search={{}} className="fab-m">
                <Plus className="ic" aria-hidden="true" />
                {t('ws.newNote')}
              </Link>
            ) : (
              <span
                className="fab-m is-disabled"
                aria-disabled="true"
                title={t('ws.offlineLockedReason')}
              >
                <Plus className="ic" aria-hidden="true" />
                {t('ws.newNote')}
              </span>
            )}
          </>
        )}
      </main>
    </WorkspaceShell>
  )
}
