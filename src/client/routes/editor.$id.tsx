import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { ArrowLeft, FileQuestion, RefreshCw, WifiOff } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ConflictReview } from '@/client/components/conflict-review'
import { NoteEditor, type EditorInitial } from '@/client/components/note-editor'
import { SyncPill } from '@/client/components/sync-pill'
import { WorkspaceShell } from '@/client/components/workspace-shell'
import {
  createNewEditorContent,
  noteToEditorContent,
  parseQuickCaptureDraft,
  QUICK_CAPTURE_STORAGE_KEY,
} from '@/client/lib/editor-model'
import { en } from '@/client/lib/i18n'
import { getCachedNote, listRecoveryDrafts, putCachedNote } from '@/client/lib/idb'
import { usePreferences } from '@/client/lib/preferences'
import { useWorkspace } from '@/client/lib/workspace'
import type { Note, RecoveryDraft } from '@/shared/schemas'

interface EditorSearch {
  type?: 'checklist'
  conflict?: string
}

type LoadedState =
  | { kind: 'edit'; key: string; initial: EditorInitial }
  | { kind: 'conflict'; key: string; server: Note | null; copy: Note }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const Route = createFileRoute('/editor/$id')({
  validateSearch: (search: Record<string, unknown>): EditorSearch => ({
    type: search.type === 'checklist' ? 'checklist' : undefined,
    conflict:
      typeof search.conflict === 'string' && UUID_RE.test(search.conflict)
        ? search.conflict
        : undefined,
  }),
  head: () => ({
    meta: [{ title: `${en['ws.notes']} — ${en['app.name']}` }],
  }),
  component: EditorRoute,
})

function latestDraftFor(drafts: readonly RecoveryDraft[], noteId: string | null): RecoveryDraft | null {
  const matches = drafts
    .filter((draft) => draft.note_id === noteId)
    .sort((a, b) => (a.saved_at < b.saved_at ? 1 : a.saved_at > b.saved_at ? -1 : 0))
  return matches[0] ?? null
}

function EditorSkeleton() {
  const { t } = usePreferences()
  return (
    <>
      <div className="topbar">
        <span className="sk" style={{ width: '156px', height: '40px', borderRadius: '12px' }} />
        <span className="sk" style={{ width: '116px', height: '32px', borderRadius: '99px' }} />
        <span className="sp" />
      </div>
      <p className="sr" role="status" aria-live="polite">
        {t('common.loading')}
      </p>
      <div className="editor-card" aria-busy="true">
        <div className="ed-row">
          <span className="sk" style={{ width: '180px', height: '24px', borderRadius: '99px' }} />
          <span className="sk" style={{ width: '84px', height: '32px', borderRadius: '99px' }} />
        </div>
        <span className="sk" style={{ width: '62%', height: '34px' }} />
        <span className="sk" style={{ width: '100%', height: '18px' }} />
        <span className="sk" style={{ width: '94%', height: '18px' }} />
        <span className="sk" style={{ width: '78%', height: '18px' }} />
        <span className="sk" style={{ width: '40%', height: '18px' }} />
      </div>
    </>
  )
}

function EditorRoute() {
  const { id } = Route.useParams()
  const search = Route.useSearch()
  const navigate = useNavigate()
  const { t } = usePreferences()
  const workspace = useWorkspace()
  const [loaded, setLoaded] = useState<LoadedState | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const currentRef = useRef<{ key: string; reloadToken: number; loaded: LoadedState | null } | null>(
    null,
  )

  const uid = workspace.profile?.id ?? null

  useEffect(() => {
    if (workspace.phase === 'redirect_auth') {
      void navigate({ to: '/auth', replace: true })
    }
  }, [workspace.phase, navigate])

  useEffect(() => {
    if (workspace.phase !== 'ready' || !uid) return
    const userId = uid
    const targetKey = `${userId}|${id}|${search.type ?? ''}|${search.conflict ?? ''}|${reloadToken}`
    const current = currentRef.current
    const retryBlockedNew = id === 'new' && current?.loaded === null && workspace.canMutate
    if (current?.key === targetKey && !retryBlockedNew) return
    if (
      current &&
      current.reloadToken === reloadToken &&
      id !== 'new' &&
      !search.conflict &&
      !search.type &&
      current.loaded?.kind === 'edit' &&
      current.loaded.initial.noteId === id
    ) {
      // A newly created note was promoted to its own URL; keep the live editor mounted.
      currentRef.current = { ...current, key: targetKey }
      return
    }

    let cancelled = false
    setLoading(true)
    setNotFound(false)

    const fetchNote = async (noteId: string): Promise<Note | null> => {
      const canUseNetwork =
        workspace.api.isOnline() && !workspace.isOffline && !workspace.reauthRequired
      if (canUseNetwork) {
        const result = await workspace.api.getNote(noteId)
        if (result.ok) {
          await putCachedNote(userId, result.data.note).catch(() => undefined)
          return result.data.note
        }
        if (result.status === 404) return null
      }
      return getCachedNote(userId, noteId).catch(() => null)
    }

    const readDrafts = async (): Promise<RecoveryDraft[]> => {
      try {
        return await listRecoveryDrafts(userId)
      } catch {
        return []
      }
    }

    const finish = (next: LoadedState | null, missing = false) => {
      if (cancelled) return
      currentRef.current = { key: targetKey, reloadToken, loaded: next }
      setLoaded(next)
      setNotFound(missing)
      setLoading(false)
    }

    const run = async () => {
      const online = workspace.api.isOnline()
      const mutationPossible = workspace.canMutate && online

      // ── Conflict review mode ─────────────────────────────────────────
      if (search.conflict) {
        const copyId = search.conflict
        const copy = await fetchNote(copyId)
        if (cancelled) return
        if (!copy || copy.deleted_at !== null) {
          finish(null, true)
          return
        }
        let server: Note | null = null
        if (id !== copyId) {
          server = await fetchNote(id)
        } else if (copy.conflict_of_id) {
          server = await fetchNote(copy.conflict_of_id)
        }
        if (cancelled) return
        finish({ kind: 'conflict', key: targetKey, server, copy })
        return
      }

      // ── New note ─────────────────────────────────────────────────────
      if (id === 'new') {
        const drafts = await readDrafts()
        if (cancelled) return
        const draft = latestDraftFor(drafts, null)
        if (draft) {
          finish({
            kind: 'edit',
            key: targetKey,
            initial: {
              noteId: null,
              baseRevision: 0,
              initialContent: draft.payload,
              initialMetadata: { color: 'default', pinned: false, labelIds: [] },
              type: draft.payload.type,
              archivedAt: null,
            },
          })
          return
        }
        if (!mutationPossible) {
          // Offline / expired-session new-note guard; no editor is mounted.
          finish(null)
          return
        }
        let quickText = ''
        let quickType: 'text' | 'checklist' | null = null
        try {
          const raw = window.sessionStorage.getItem(QUICK_CAPTURE_STORAGE_KEY)
          window.sessionStorage.removeItem(QUICK_CAPTURE_STORAGE_KEY)
          const quick = parseQuickCaptureDraft(raw)
          if (quick) {
            quickText = quick.text
            quickType = quick.type
          }
        } catch {
          // Storage can be blocked; open a blank editor.
        }
        const noteType =
          search.type === 'checklist' ? 'checklist' : quickType === 'checklist' ? 'checklist' : 'text'
        finish({
          kind: 'edit',
          key: targetKey,
          initial: {
            noteId: null,
            baseRevision: 0,
            initialContent: createNewEditorContent(noteType, quickText),
            initialMetadata: { color: 'default', pinned: false, labelIds: [] },
            type: noteType,
            archivedAt: null,
          },
        })
        return
      }

      // ── Existing note ────────────────────────────────────────────────
      if (!UUID_RE.test(id)) {
        finish(null, true)
        return
      }
      const note = await fetchNote(id)
      if (cancelled) return
      if (!note || note.deleted_at !== null) {
        const drafts = await readDrafts()
        if (cancelled) return
        const draft = latestDraftFor(drafts, id)
        if (draft) {
          finish({
            kind: 'edit',
            key: targetKey,
            initial: {
              noteId: id,
              baseRevision: draft.base_revision,
              initialContent: draft.payload,
              initialMetadata: { color: 'default', pinned: false, labelIds: [] },
              type: draft.payload.type,
              archivedAt: null,
              missingWithDraft: true,
            },
          })
          return
        }
        finish(null, true)
        return
      }
      finish({
        kind: 'edit',
        key: targetKey,
        initial: {
          noteId: note.id,
          baseRevision: note.revision,
          initialContent: noteToEditorContent(note),
          initialMetadata: {
            color: note.color,
            pinned: note.pinned,
            labelIds: [...note.labelIds],
          },
          type: note.type,
          archivedAt: note.archived_at,
        },
      })
    }

    void run()
    return () => {
      cancelled = true
    }
  }, [
    workspace.phase,
    uid,
    id,
    search.type,
    search.conflict,
    reloadToken,
    workspace.api,
    workspace.isOffline,
    workspace.reauthRequired,
    workspace.canMutate,
  ])

  const handleCreated = useCallback(
    (noteId: string) => {
      if (!uid) return
      const nextKey = `${uid}|${noteId}|||${reloadToken}`
      if (currentRef.current) {
        currentRef.current = { ...currentRef.current, key: nextKey }
      }
      void navigate({ to: '/editor/$id', params: { id: noteId }, search: {}, replace: true })
    },
    [navigate, reloadToken, uid],
  )

  const handleReloadNote = useCallback(() => {
    setReloadToken((value) => value + 1)
  }, [])

  let body: ReactNode

  if (workspace.phase === 'offline_no_cache') {
    body = (
      <section className="card pad auth-card" style={{ maxWidth: '560px', margin: '0 auto' }}>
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
    )
  } else if (workspace.phase === 'loading' || workspace.phase === 'redirect_auth' || loading) {
    body = <EditorSkeleton />
  } else if (loaded?.kind === 'edit') {
    body = (
      <NoteEditor
        key={loaded.key}
        workspace={workspace}
        initial={loaded.initial}
        onCreated={handleCreated}
        onReloadNote={handleReloadNote}
      />
    )
  } else if (loaded?.kind === 'conflict') {
    body = <ConflictReview key={loaded.key} workspace={workspace} server={loaded.server} copy={loaded.copy} />
  } else if (notFound) {
    body = (
      <>
        <div className="topbar">
          <Link to="/notes" className="btn">
            <ArrowLeft className="ic sm" aria-hidden="true" />
            {t('editor.close')}
          </Link>
          <span className="sp" />
        </div>
        <div className="state card" style={{ marginTop: 'var(--s4)' }}>
          <span className="big warn" aria-hidden="true">
            <FileQuestion className="ic" />
          </span>
          <h1 style={{ fontSize: 'var(--fs-2xl)' }}>{t('editor.notFoundTitle')}</h1>
          <p className="muted">{t('editor.notFoundBody')}</p>
          <Link to="/notes" className="btn primary">
            {t('common.backToNotes')}
          </Link>
        </div>
      </>
    )
  } else {
    // New note blocked while offline or while the session needs re-authentication.
    body = (
      <>
        <div className="topbar">
          <Link to="/notes" className="btn">
            <ArrowLeft className="ic sm" aria-hidden="true" />
            {t('editor.close')}
          </Link>
          <SyncPill status={workspace.reauthRequired ? 'reauth_required' : 'offline_read_only'} />
          <span className="sp" />
        </div>
        <div className="state card" style={{ marginTop: 'var(--s4)' }}>
          <span className="big warn" aria-hidden="true">
            <WifiOff className="ic" />
          </span>
          <h1 style={{ fontSize: 'var(--fs-2xl)' }}>
            {workspace.reauthRequired ? t('ws.reauthBannerTitle') : t('editor.offlineNewTitle')}
          </h1>
          <p className="muted">
            {workspace.reauthRequired ? t('ws.reauthBannerBody') : t('editor.offlineNewBody')}
          </p>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
            {workspace.reauthRequired ? (
              <Link to="/auth" search={{ reauth: true }} className="btn primary">
                {t('ws.reauthCta')}
              </Link>
            ) : workspace.navigatorOnline ? (
              <button
                type="button"
                className="btn primary"
                onClick={() => void workspace.reconnect()}
              >
                <RefreshCw className="ic sm" aria-hidden="true" />
                {t('common.retry')}
              </button>
            ) : null}
            <Link to="/notes" className="btn">
              {t('common.backToNotes')}
            </Link>
          </div>
        </div>
      </>
    )
  }

  return (
    <WorkspaceShell workspace={workspace} notesActive>
      <main className="main" id="main" style={{ maxWidth: '960px' }}>
        {body}
      </main>
    </WorkspaceShell>
  )
}
