import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import {
  Archive,
  Check,
  Pencil,
  Plus,
  Search,
  Tag,
  Trash2,
  TriangleAlert,
  Undo2,
  WifiOff,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Modal } from '@/client/components/modal'
import { SyncPill } from '@/client/components/sync-pill'
import { WorkspaceOfflineScreen, WorkspaceLoadingPanel } from '@/client/components/workspace-state'
import { WorkspaceShell } from '@/client/components/workspace-shell'
import { en } from '@/client/lib/i18n'
import {
  formatNoteTimestamp,
  listArchivedNotes,
  listTrashedNotes,
  trashRetentionInfo,
} from '@/client/lib/notes-view'
import { usePreferences } from '@/client/lib/preferences'
import { deriveWorkspaceSyncStatus } from '@/client/lib/status'
import { useWorkspace } from '@/client/lib/workspace'
import { BETA_LIMITS } from '@/shared/constants'
import type { Label, Note } from '@/shared/schemas'

type CollectionView = 'labels' | 'archive' | 'trash'

interface CollectionsSearch {
  view: CollectionView
}

const VIEWS: readonly CollectionView[] = ['labels', 'archive', 'trash']

export const Route = createFileRoute('/collections')({
  validateSearch: (search: Record<string, unknown>): CollectionsSearch => {
    const raw = typeof search.view === 'string' ? search.view : 'labels'
    return { view: VIEWS.includes(raw as CollectionView) ? (raw as CollectionView) : 'labels' }
  },
  head: () => ({
    meta: [{ title: `${en['coll.title']} — ${en['app.name']}` }],
  }),
  component: CollectionsPage,
})

function notePreview(note: Note): string {
  if (note.type === 'text') {
    return note.body.trim().slice(0, 140)
  }
  const items = note.items
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((item) => `${item.checked ? '✓' : '☐'} ${item.text}`)
    .join(' · ')
  return items.slice(0, 140)
}

function LabelsPanel({
  workspace,
  onError,
}: {
  workspace: ReturnType<typeof useWorkspace>
  onError: (message: string | null) => void
}) {
  const { t } = usePreferences()
  const navigate = useNavigate()
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<Label | null>(null)
  const [modalError, setModalError] = useState<string | null>(null)

  const atLimit = workspace.labels.length >= BETA_LIMITS.maxLabelsPerAccount
  const canEdit = workspace.canMutate && !atLimit

  const counts = useMemo(() => {
    const map = new Map<string, { total: number; archived: number }>()
    for (const label of workspace.labels) map.set(label.id, { total: 0, archived: 0 })
    for (const note of workspace.notes) {
      if (note.deleted_at !== null) continue
      for (const labelId of note.labelIds) {
        const entry = map.get(labelId)
        if (!entry) continue
        entry.total += 1
        if (note.archived_at !== null) entry.archived += 1
      }
    }
    return map
  }, [workspace.labels, workspace.notes])

  const submitNew = async (event: FormEvent) => {
    event.preventDefault()
    const name = newName.trim()
    if (!name || !canEdit || busy) return
    setBusy(true)
    onError(null)
    const result = await workspace.createLabel(name)
    setBusy(false)
    if (!result.ok) {
      onError(t('coll.actionFailed'))
      return
    }
    setNewName('')
  }

  const startRename = (label: Label) => {
    setRenamingId(label.id)
    setRenameValue(label.name)
    onError(null)
  }

  const submitRename = async (label: Label) => {
    const name = renameValue.trim()
    if (!name || busy) return
    if (name === label.name) {
      setRenamingId(null)
      return
    }
    setBusy(true)
    onError(null)
    const result = await workspace.renameLabel(label.id, name)
    setBusy(false)
    if (!result.ok) {
      onError(t('coll.actionFailed'))
      return
    }
    setRenamingId(null)
  }

  const confirmDelete = async () => {
    if (!deleteTarget || busy) return
    setBusy(true)
    setModalError(null)
    const result = await workspace.deleteLabel(deleteTarget.id)
    setBusy(false)
    if (!result.ok) {
      setModalError(t('coll.actionFailed'))
      return
    }
    setDeleteTarget(null)
  }

  return (
    <>
      <section className="stack" aria-labelledby="labels-lead">
        <p className="muted" id="labels-lead">
          {t('coll.labelsLead')}
        </p>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="badge accent">
            {t('coll.labelCount', {
              count: workspace.labels.length,
              max: BETA_LIMITS.maxLabelsPerAccount,
            })}
          </span>
        </div>

        <form className="label-create-row" onSubmit={(event) => void submitNew(event)}>
          <label className="sr" htmlFor="label-new-name">
            {t('coll.newLabel')}
          </label>
          <input
            id="label-new-name"
            className="input"
            type="text"
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            placeholder={canEdit ? t('coll.newLabelPlaceholder') : t('coll.labelsOffline')}
            maxLength={60}
            disabled={!workspace.canMutate}
            autoComplete="off"
          />
          <button
            type="submit"
            className="btn primary"
            disabled={!canEdit || !newName.trim() || busy}
            title={atLimit ? t('coll.labelLimit') : undefined}
          >
            <Plus className="ic sm" aria-hidden="true" />
            {t('coll.addLabel')}
          </button>
        </form>

        {atLimit ? (
          <div className="banner warn" role="status">
            <TriangleAlert className="ic" aria-hidden="true" />
            <div>
              <b>{t('coll.labelLimit')}</b>
            </div>
          </div>
        ) : null}
        {!workspace.canMutate ? (
          <div className="banner warn" role="status">
            <WifiOff className="ic" aria-hidden="true" />
            <div>
              <b>{t('coll.labelsOffline')}</b>
            </div>
          </div>
        ) : null}

        {workspace.labels.length === 0 ? (
          <div className="card state">
            <span className="big" aria-hidden="true">
              <Tag className="ic" />
            </span>
            <h2 style={{ fontSize: 'var(--fs-xl)' }}>{t('coll.labelsEmptyTitle')}</h2>
            <p className="muted">{t('coll.labelsEmptyBody')}</p>
          </div>
        ) : (
          <div className="rows">
            {workspace.labels.map((label) => {
              const count = counts.get(label.id) ?? { total: 0, archived: 0 }
              const countLabel =
                count.total === 0
                  ? t('coll.labelNoteCount', { count: 0 })
                  : count.total === 1
                    ? t('coll.labelNoteCountOne')
                    : count.archived > 0
                      ? t('coll.labelNoteCountArchived', {
                          count: count.total,
                          archived: count.archived,
                        })
                      : t('coll.labelNoteCount', { count: count.total })
              const isRenaming = renamingId === label.id
              return (
                <div className="row collection-row" key={label.id}>
                  <span className="thumb" aria-hidden="true">
                    <Tag className="ic" />
                  </span>
                  <div style={{ minWidth: 0 }}>
                    {isRenaming ? (
                      <form
                        className="rename-row"
                        onSubmit={(event) => {
                          event.preventDefault()
                          void submitRename(label)
                        }}
                      >
                        <label className="sr" htmlFor={`rename-${label.id}`}>
                          {t('coll.newLabel')}
                        </label>
                        <input
                          id={`rename-${label.id}`}
                          className="input"
                          type="text"
                          value={renameValue}
                          onChange={(event) => setRenameValue(event.target.value)}
                          maxLength={60}
                          disabled={busy}
                          autoFocus
                        />
                        <button
                          type="submit"
                          className="btn primary iconbtn"
                          aria-label={t('coll.saveRename')}
                          title={t('coll.saveRename')}
                          disabled={!renameValue.trim() || busy}
                        >
                          <Check className="ic sm" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="btn ghost iconbtn"
                          aria-label={t('coll.cancelRename')}
                          title={t('coll.cancelRename')}
                          onClick={() => setRenamingId(null)}
                          disabled={busy}
                        >
                          <X className="ic sm" aria-hidden="true" />
                        </button>
                      </form>
                    ) : (
                      <>
                        <b>{label.name}</b>
                        <small className="muted" style={{ display: 'block' }}>
                          {countLabel}
                        </small>
                      </>
                    )}
                  </div>
                  {!isRenaming ? (
                    <div className="collection-actions">
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() =>
                          void navigate({
                            to: '/notes',
                            search: { label: label.id },
                          })
                        }
                        title={t('coll.filterNotes')}
                      >
                        <Search className="ic sm" aria-hidden="true" />
                        <span className="hide-sm">{t('coll.filterNotes')}</span>
                      </button>
                      <button
                        type="button"
                        className="btn ghost iconbtn"
                        aria-label={`${t('coll.rename')}: ${label.name}`}
                        title={t('coll.rename')}
                        onClick={() => startRename(label)}
                        disabled={!workspace.canMutate || busy}
                      >
                        <Pencil className="ic sm" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="btn ghost iconbtn collection-delete"
                        aria-label={`${t('coll.deleteLabel')}: ${label.name}`}
                        title={t('coll.deleteLabel')}
                        onClick={() => {
                          setModalError(null)
                          setDeleteTarget(label)
                        }}
                        disabled={!workspace.canMutate || busy}
                      >
                        <Trash2 className="ic sm" aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </section>

      <Modal
        open={deleteTarget !== null}
        onClose={() => {
          if (!busy) setDeleteTarget(null)
        }}
        titleId="delete-label-title"
        busy={busy}
      >
        <h2 id="delete-label-title">
          {t('coll.deleteLabelTitle', { name: deleteTarget?.name ?? '' })}
        </h2>
        <p>{t('coll.deleteLabelBody')}</p>
        {modalError ? (
          <p className="modal-error" role="alert">
            {modalError}
          </p>
        ) : null}
        <div className="acts">
          <button
            type="button"
            className="btn"
            onClick={() => setDeleteTarget(null)}
            disabled={busy}
            data-modal-autofocus=""
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn danger"
            onClick={() => void confirmDelete()}
            disabled={busy}
          >
            {t('coll.deleteLabelConfirm')}
          </button>
        </div>
      </Modal>
    </>
  )
}

function ArchivePanel({
  workspace,
  onError,
}: {
  workspace: ReturnType<typeof useWorkspace>
  onError: (message: string | null) => void
}) {
  const { t } = usePreferences()
  const [busyId, setBusyId] = useState<string | null>(null)
  const archived = useMemo(() => listArchivedNotes(workspace.notes), [workspace.notes])

  const unarchive = async (note: Note) => {
    if (!workspace.canMutate || busyId) return
    setBusyId(note.id)
    onError(null)
    const result = await workspace.mutateNoteLifecycle(note, 'unarchive')
    setBusyId(null)
    if (!result.ok) onError(t('coll.actionFailed'))
  }

  if (archived.length === 0) {
    return (
      <section className="stack" aria-labelledby="archive-lead">
        <p className="muted" id="archive-lead">
          {t('coll.archiveLead')}
        </p>
        <div className="card state">
          <span className="big" aria-hidden="true">
            <Archive className="ic" />
          </span>
          <h2 style={{ fontSize: 'var(--fs-xl)' }}>{t('coll.archiveEmptyTitle')}</h2>
          <p className="muted">{t('coll.archiveEmptyBody')}</p>
          <Link to="/notes" className="btn primary">
            {t('common.backToNotes')}
          </Link>
        </div>
      </section>
    )
  }

  return (
    <section className="stack" aria-labelledby="archive-lead">
      <p className="muted" id="archive-lead">
        {t('coll.archiveLead')}
      </p>
      <div className="rows">
        {archived.map((note) => {
          const title = note.title.trim() || t('ws.untitled')
          return (
            <div className="row collection-row" key={note.id}>
              <span className="thumb" aria-hidden="true">
                <Archive className="ic" />
              </span>
              <div style={{ minWidth: 0 }}>
                <div className="collection-title-row">
                  <b>{title}</b>
                  <span className="badge">{t('coll.archivedBadge')}</span>
                </div>
                <small className="muted collection-preview">{notePreview(note)}</small>
              </div>
              <div className="collection-actions">
                <Link to="/editor/$id" params={{ id: note.id }} className="btn ghost">
                  {t('coll.openNote')}
                </Link>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void unarchive(note)}
                  disabled={!workspace.canMutate || busyId === note.id}
                >
                  <Undo2 className="ic sm" aria-hidden="true" />
                  {busyId === note.id ? t('coll.unarchiving') : t('coll.unarchive')}
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function TrashPanel({
  workspace,
  onError,
}: {
  workspace: ReturnType<typeof useWorkspace>
  onError: (message: string | null) => void
}) {
  const { t, locale } = usePreferences()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Note | null>(null)
  const [modalBusy, setModalBusy] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)
  const trashed = useMemo(() => listTrashedNotes(workspace.notes), [workspace.notes])

  const restore = async (note: Note) => {
    if (!workspace.canMutate || busyId) return
    setBusyId(note.id)
    onError(null)
    const result = await workspace.mutateNoteLifecycle(note, 'restore')
    setBusyId(null)
    if (!result.ok) onError(t('coll.actionFailed'))
  }

  const confirmDelete = async () => {
    if (!deleteTarget || modalBusy) return
    setModalBusy(true)
    setModalError(null)
    const result = await workspace.deleteNotePermanently(deleteTarget)
    setModalBusy(false)
    if (!result.ok) {
      setModalError(t('coll.actionFailed'))
      return
    }
    setDeleteTarget(null)
  }

  return (
    <>
      <section className="stack" aria-labelledby="trash-lead">
        <div className="banner info" id="trash-lead">
          <Trash2 className="ic" aria-hidden="true" />
          <div>
            <b>{t('coll.trashLead')}</b>
          </div>
        </div>

        {trashed.length === 0 ? (
          <div className="card state">
            <span className="big" aria-hidden="true">
              <Trash2 className="ic" />
            </span>
            <h2 style={{ fontSize: 'var(--fs-xl)' }}>{t('coll.trashEmptyTitle')}</h2>
            <p className="muted">{t('coll.trashEmptyBody')}</p>
            <Link to="/notes" className="btn primary">
              {t('common.backToNotes')}
            </Link>
          </div>
        ) : (
          <div className="rows">
            {trashed.map((note) => {
              const title = note.title.trim() || t('ws.untitled')
              const retention = note.deleted_at ? trashRetentionInfo(note.deleted_at) : null
              const retentionLabel =
                retention === null
                  ? ''
                  : retention.expired
                    ? t('coll.trashExpired')
                    : retention.daysRemaining === 1
                      ? t('coll.trashDaysLeftOne')
                      : t('coll.trashDaysLeft', { days: retention.daysRemaining })
              return (
                <div className="row collection-row" key={note.id}>
                  <span className="thumb" aria-hidden="true">
                    <Trash2 className="ic" />
                  </span>
                  <div style={{ minWidth: 0 }}>
                    <div className="collection-title-row">
                      <b>{title}</b>
                      {retention ? (
                        <span className={`badge${retention.expired ? ' danger' : ' warn'}`}>
                          {retentionLabel}
                        </span>
                      ) : null}
                    </div>
                    <small className="muted collection-preview">{notePreview(note)}</small>
                    {note.deleted_at ? (
                      <small className="muted collection-meta">
                        {t('coll.trashDeletedAt', {
                          time: formatNoteTimestamp(note.deleted_at, locale, t),
                        })}
                      </small>
                    ) : null}
                  </div>
                  <div className="collection-actions">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void restore(note)}
                      disabled={!workspace.canMutate || busyId === note.id}
                    >
                      <Undo2 className="ic sm" aria-hidden="true" />
                      {busyId === note.id ? t('coll.restoring') : t('coll.restore')}
                    </button>
                    <button
                      type="button"
                      className="btn ghost collection-delete"
                      onClick={() => {
                        setModalError(null)
                        setDeleteTarget(note)
                      }}
                      disabled={!workspace.canMutate || busyId === note.id}
                    >
                      <Trash2 className="ic sm" aria-hidden="true" />
                      {t('coll.deleteForever')}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      <Modal
        open={deleteTarget !== null}
        onClose={() => {
          if (!modalBusy) setDeleteTarget(null)
        }}
        titleId="delete-forever-title"
        busy={modalBusy}
      >
        <h2 id="delete-forever-title">
          {t('coll.deleteForeverTitle', {
            title: deleteTarget?.title.trim() || t('ws.untitled'),
          })}
        </h2>
        <p>{t('coll.deleteForeverBody')}</p>
        {modalError ? (
          <p className="modal-error" role="alert">
            {modalError}
          </p>
        ) : null}
        <div className="acts">
          <button
            type="button"
            className="btn"
            onClick={() => setDeleteTarget(null)}
            disabled={modalBusy}
            data-modal-autofocus=""
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn danger"
            onClick={() => void confirmDelete()}
            disabled={modalBusy}
          >
            {modalBusy ? t('coll.deleteForeverBusy') : t('coll.deleteForeverConfirm')}
          </button>
        </div>
      </Modal>
    </>
  )
}

function CollectionsPage() {
  const { t } = usePreferences()
  const search = Route.useSearch()
  const navigate = useNavigate()
  const workspace = useWorkspace()
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    if (workspace.phase === 'redirect_auth') {
      void navigate({ to: '/auth', replace: true })
    }
  }, [workspace.phase, navigate])

  if (workspace.phase === 'redirect_auth') {
    return (
      <main id="main" className="wrap auth-wrap">
        <section className="card pad auth-card">
          <div className="state" role="status" aria-live="polite">
            <span className="big" aria-hidden="true">
              <Tag className="ic" />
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

  const view = search.view
  const archivedCount = workspace.notes.filter(
    (note) => note.deleted_at === null && note.archived_at !== null,
  ).length
  const trashedCount = workspace.notes.filter((note) => note.deleted_at !== null).length
  const status = deriveWorkspaceSyncStatus({
    reauthRequired: workspace.reauthRequired,
    isOffline: workspace.isOffline,
    syncing: workspace.syncing,
    syncError: Boolean(workspace.syncError),
    draftsCount: workspace.drafts.length,
    unresolvedConflicts: 0,
    quotaReached: workspace.quotaReached,
  })

  const setView = (next: CollectionView) => {
    setActionError(null)
    void navigate({ to: '/collections', search: { view: next }, replace: true })
  }

  const loading = workspace.phase === 'loading' || !workspace.profile

  return (
    <WorkspaceShell workspace={workspace}>
      <main className="main" id="main">
        {loading ? (
          <WorkspaceLoadingPanel />
        ) : (
          <>
            <div className="topbar">
              <h1>{t('coll.title')}</h1>
              <SyncPill status={status} />
              <span className="sp" />
              <span className="muted mono" style={{ fontSize: 'var(--fs-xs)' }}>
                {t('coll.summary', {
                  labels: workspace.labels.length,
                  archived: archivedCount,
                  trash: trashedCount,
                })}
              </span>
            </div>

            <div className="chips" role="group" aria-label={t('coll.viewAria')} style={{ marginBottom: 'var(--s4)' }}>
              {VIEWS.map((item) => (
                <button
                  key={item}
                  type="button"
                  className="chip"
                  aria-pressed={view === item}
                  onClick={() => setView(item)}
                >
                  {item === 'labels' ? (
                    <Tag className="ic sm" aria-hidden="true" />
                  ) : item === 'archive' ? (
                    <Archive className="ic sm" aria-hidden="true" />
                  ) : (
                    <Trash2 className="ic sm" aria-hidden="true" />
                  )}
                  {item === 'labels'
                    ? t('coll.viewLabels')
                    : item === 'archive'
                      ? t('coll.viewArchive')
                      : t('coll.viewTrash')}
                </button>
              ))}
            </div>

            {workspace.isOffline || workspace.reauthRequired ? (
              <div className="banner warn" role="status" style={{ marginBottom: 'var(--s3)' }}>
                <WifiOff className="ic" aria-hidden="true" />
                <div>
                  <b>{t('coll.offlineReadOnly')}</b>
                </div>
              </div>
            ) : null}
            {actionError ? (
              <div className="banner danger" role="alert" style={{ marginBottom: 'var(--s3)' }}>
                <TriangleAlert className="ic" aria-hidden="true" />
                <div>
                  <b>{actionError}</b>
                </div>
                <div className="banner-actions">
                  <button
                    type="button"
                    className="btn ghost iconbtn"
                    aria-label={t('common.close')}
                    onClick={() => setActionError(null)}
                  >
                    <X className="ic sm" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : null}

            {view === 'labels' ? <LabelsPanel workspace={workspace} onError={setActionError} /> : null}
            {view === 'archive' ? <ArchivePanel workspace={workspace} onError={setActionError} /> : null}
            {view === 'trash' ? <TrashPanel workspace={workspace} onError={setActionError} /> : null}
          </>
        )}
      </main>
    </WorkspaceShell>
  )
}
