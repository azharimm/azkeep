import { useNavigate } from '@tanstack/react-router'
import { ArrowLeft, Check, GitCompare, ShieldCheck, TriangleAlert, WifiOff } from 'lucide-react'
import { useState } from 'react'
import { SyncPill } from '@/client/components/sync-pill'
import { broadcastUserEvent, putCachedNote } from '@/client/lib/idb'
import { usePreferences } from '@/client/lib/preferences'
import type { WorkspaceValue } from '@/client/lib/workspace'
import type { Note } from '@/shared/schemas'

function ReadOnlyNoteContent({ note }: { note: Note }) {
  const title = note.title.trim()
  return (
    <div className="stack-sm" style={{ display: 'grid', gap: '10px' }}>
      {title ? (
        <h3 style={{ fontSize: 'var(--fs-lg)', wordBreak: 'break-word' }}>{title}</h3>
      ) : null}
      {note.type === 'text' ? (
        <p className="conflict-body is-plain">{note.body.trim() ? note.body : '—'}</p>
      ) : note.items.length === 0 ? (
        <p className="conflict-body">—</p>
      ) : (
        <div className="cl">
          {[...note.items]
            .sort((a, b) => a.order - b.order)
            .map((item) => (
              <div className="cl-row" key={item.id}>
                <span className={`cl-box${item.checked ? ' done' : ''}`} aria-hidden="true">
                  {item.checked ? <Check className="ic sm" /> : null}
                </span>
                <span className={item.checked ? 'cl-done-txt' : undefined}>
                  {item.text || '—'}
                </span>
              </div>
            ))}
        </div>
      )}
    </div>
  )
}

/**
 * Side-by-side conflict resolution for edit-vs-edit and delete-vs-edit:
 * Server version (or its deletion/trash notice) next to the preserved local
 * conflict copy. Three explicit actions, no silent overwrite or auto-merge.
 */
export function ConflictReview({
  workspace,
  server,
  copy,
}: {
  workspace: WorkspaceValue
  server: Note | null
  copy: Note
}) {
  const { t } = usePreferences()
  const navigate = useNavigate()
  const [busy, setBusy] = useState<'archive' | 'trash' | null>(null)
  const [failed, setFailed] = useState(false)

  const serverTrashed = server !== null && server.deleted_at !== null
  const serverActive = server && !serverTrashed ? server : null
  const canMutate = workspace.canMutate
  const offlineOrBusy = !canMutate || busy !== null

  const cacheAndAnnounce = async (notesToCache: readonly Note[], noteIds: readonly string[]) => {
    const uid = workspace.profile?.id
    if (!uid) return
    for (const note of notesToCache) {
      await putCachedNote(uid, note).catch(() => undefined)
    }
    try {
      broadcastUserEvent({
        type: 'notes_changed',
        user_id: uid,
        note_ids: [...noteIds],
        at: new Date().toISOString(),
      })
    } catch {
      // Optional multi-tab refresh.
    }
    await workspace.refreshCache()
  }

  const keepBoth = () => {
    if (!canMutate) return
    workspace.markConflictResolved(copy.id)
    void navigate({ to: '/notes' })
  }

  const archiveServerKeepLocal = async () => {
    if (!canMutate || busy) return
    setFailed(false)
    setBusy('archive')
    if (serverActive && !serverActive.archived_at) {
      const result = await workspace.api.mutateNoteLifecycle(serverActive.id, 'archive', {
        operation_id: crypto.randomUUID(),
        base_revision: serverActive.revision,
      })
      if (!result.ok) {
        setBusy(null)
        setFailed(true)
        return
      }
      await cacheAndAnnounce([result.data.note], [serverActive.id, copy.id])
    }
    workspace.markConflictResolved(copy.id)
    setBusy(null)
    void navigate({ to: '/editor/$id', params: { id: copy.id }, search: {} })
  }

  const keepServerTrashCopy = async () => {
    if (!canMutate || busy) return
    setFailed(false)
    setBusy('trash')
    const result = await workspace.api.mutateNoteLifecycle(copy.id, 'trash', {
      operation_id: crypto.randomUUID(),
      base_revision: copy.revision,
    })
    if (!result.ok) {
      setBusy(null)
      setFailed(true)
      return
    }
    await cacheAndAnnounce([result.data.note], [copy.id, ...(serverActive ? [serverActive.id] : [])])
    workspace.markConflictResolved(copy.id)
    setBusy(null)
    if (serverActive) {
      void navigate({ to: '/editor/$id', params: { id: serverActive.id }, search: {} })
    } else {
      void navigate({ to: '/notes' })
    }
  }

  return (
    <>
      <div className="topbar">
        <button type="button" className="btn" onClick={() => void navigate({ to: '/notes' })}>
          <ArrowLeft className="ic sm" aria-hidden="true" />
          {t('editor.close')}
        </button>
        <SyncPill status="conflict_saved" />
        <span className="sp" />
      </div>

      <div className="banner-stack">
        <div className="banner warn" role="alert">
          <GitCompare className="ic" aria-hidden="true" />
          <div>
            <b>{t('editor.conflictTitle')}</b>
            <span className="muted">{t('editor.conflictBody')}</span>
          </div>
        </div>

        {failed ? (
          <div className="banner danger" role="alert">
            <TriangleAlert className="ic" aria-hidden="true" />
            <div>
              <b>{t('editor.actionFailedTitle')}</b>
              <span className="muted">{t('editor.resolveFailed')}</span>
            </div>
          </div>
        ) : null}

        {!canMutate ? (
          <div className="banner info" role="status">
            <WifiOff className="ic" aria-hidden="true" />
            <div>
              <b>{t('editor.resolveOffline')}</b>
              <span className="muted">{t('ws.sidebarNote')}</span>
            </div>
          </div>
        ) : null}
      </div>

      <div className="conflict-grid">
        <article
          className="conflict-col"
          data-color={server?.color ?? 'default'}
          aria-labelledby="conflict-server-heading"
        >
          <div className="conflict-head">
            <span className="badge">
              <ShieldCheck className="ic sm" aria-hidden="true" />
              {server && !serverTrashed
                ? t('editor.serverVersion', { revision: server.revision })
                : t('editor.serverDeletedLabel')}
            </span>
          </div>
          <h2 id="conflict-server-heading" style={{ fontSize: 'var(--fs-lg)' }}>
            {server && !serverTrashed
              ? t('editor.serverVersion', { revision: server.revision })
              : t('editor.serverDeletedLabel')}
          </h2>
          {serverActive ? (
            <ReadOnlyNoteContent note={serverActive} />
          ) : server && serverTrashed ? (
            <p className="conflict-body">{t('editor.serverTrashedBody')}</p>
          ) : (
            <p className="conflict-body">{t('editor.serverDeletedBody')}</p>
          )}
        </article>

        <article
          className="conflict-col"
          data-color={copy.color}
          aria-labelledby="conflict-copy-heading"
        >
          <div className="conflict-head">
            <span className="badge warn">
              <GitCompare className="ic sm" aria-hidden="true" />
              {t('ws.conflictCopy')}
            </span>
          </div>
          <h2 id="conflict-copy-heading" style={{ fontSize: 'var(--fs-lg)' }}>
            {t('editor.conflictCopyVersion')}
          </h2>
          <ReadOnlyNoteContent note={copy} />
        </article>
      </div>

      <section className="card pad" style={{ marginTop: 'var(--s4)' }} aria-label={t('editor.actions')}>
        <div className="banner info" style={{ marginBottom: 'var(--s4)' }}>
          <ShieldCheck className="ic" aria-hidden="true" />
          <div>
            <b>{t('editor.conflictDeleteSafetyTitle')}</b>
            <span className="muted">{t('editor.conflictDeleteSafetyBody')}</span>
          </div>
        </div>
        <div className="conflict-actions">
          <button
            type="button"
            className="btn primary"
            onClick={keepBoth}
            disabled={offlineOrBusy}
            title={!canMutate ? t('editor.resolveOffline') : t('editor.keepBothHint')}
          >
            {t('editor.keepBoth')}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void archiveServerKeepLocal()}
            disabled={offlineOrBusy}
            title={!canMutate ? t('editor.resolveOffline') : undefined}
          >
            {busy === 'archive' ? t('editor.resolveBusy') : t('editor.keepLocalArchiveServer')}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void keepServerTrashCopy()}
            disabled={offlineOrBusy}
            title={!canMutate ? t('editor.resolveOffline') : undefined}
          >
            {busy === 'trash' ? t('editor.resolveBusy') : t('editor.keepServerTrashCopy')}
          </button>
        </div>
        <p className="hint" style={{ marginTop: '10px' }}>
          {t('editor.keepBothHint')}
        </p>
      </section>
    </>
  )
}
