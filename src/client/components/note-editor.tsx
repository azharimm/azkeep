import { Link, useNavigate } from '@tanstack/react-router'
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Link2,
  Loader2,
  Pin,
  Plus,
  Tag,
  Trash2,
  TriangleAlert,
  WifiOff,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Modal } from '@/client/components/modal'
import { SyncPill } from '@/client/components/sync-pill'
import {
  addChecklistItem,
  canAddChecklistItem,
  canMoveChecklistItem,
  moveChecklistItem,
  removeChecklistItem,
  splitChecklistItems,
  toggleChecklistItem,
  updateChecklistItemText,
} from '@/client/lib/checklist'
import { draftJsonText, downloadJsonText } from '@/client/lib/download'
import {
  extractSafeLinks,
  validateEditorContent,
} from '@/client/lib/editor-model'
import { apiErrorKey } from '@/client/lib/errors'
import { useNoteAutosave, type AutosaveMetadata } from '@/client/lib/autosave'
import {
  broadcastUserEvent,
  deleteRecoveryDraft,
  putCachedNote,
} from '@/client/lib/idb'
import type { TranslationKey } from '@/client/lib/i18n'
import { formatNoteTimestamp } from '@/client/lib/notes-view'
import { usePreferences } from '@/client/lib/preferences'
import { isEditorWorkUncommitted, setEditorDirty } from '@/client/lib/pwa'
import type { UiSyncStatus } from '@/client/lib/status'
import type { WorkspaceValue } from '@/client/lib/workspace'
import {
  API_ERROR_CODES,
  BETA_LIMITS,
  NOTE_COLORS,
  type NoteColor,
  type NoteType,
} from '@/shared/constants'
import type {
  ChecklistItem,
  Note,
  NoteContent,
  RecoveryDraft,
} from '@/shared/schemas'

export interface EditorInitial {
  noteId: string | null
  baseRevision: number
  initialContent: NoteContent
  initialMetadata: AutosaveMetadata
  type: NoteType
  archivedAt: string | null
  missingWithDraft?: boolean
}

const COLOR_KEYS: Record<NoteColor, TranslationKey> = {
  default: 'palette.default',
  sand: 'palette.sand',
  sage: 'palette.sage',
  sky: 'palette.sky',
  lavender: 'palette.lavender',
  rose: 'palette.rose',
}

interface PendingDraftState {
  hasDraft: boolean
  draft?: RecoveryDraft
  readyToResend?: boolean
  needsConflictCopy?: boolean
  serverNote?: Note | null
  reason?: 'offline' | 'reauth_required' | 'not_found' | 'revision_changed' | 'error' | 'wrong_account'
}

function DraftContentPreview({ draft }: { draft: RecoveryDraft }) {
  const { t } = usePreferences()
  const payload = draft.payload
  const title = payload.title.trim()
  return (
    <div className="draft-preview" aria-label={t('editor.draftPreview')}>
      {title ? (
        <h3>{title}</h3>
      ) : (
        <h3 className="muted">{draft.note_id ? t('ws.untitled') : t('ws.draftUntitled')}</h3>
      )}
      {payload.type === 'text' ? (
        <span>{payload.body || '—'}</span>
      ) : (
        <div className="cl">
          {payload.items.length === 0 ? (
            <span>—</span>
          ) : (
            payload.items.map((item) => (
              <div className="cl-row" key={item.id}>
                <span className={`cl-box${item.checked ? ' done' : ''}`} aria-hidden="true">
                  {item.checked ? <Check className="ic sm" /> : null}
                </span>
                <span className={item.checked ? 'cl-done-txt' : undefined}>{item.text || '—'}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}

export function NoteEditor({
  workspace,
  initial,
  onCreated,
  onReloadNote,
}: {
  workspace: WorkspaceValue
  initial: EditorInitial
  onCreated: (noteId: string) => void
  onReloadNote: () => void
}) {
  const { t, locale } = usePreferences()
  const navigate = useNavigate()
  const userId = workspace.profile?.id ?? ''
  const controllerRef = useRef<ReturnType<typeof useNoteAutosave>['controller']>(null)
  const createdNotifiedRef = useRef(false)

  const autosave = useNoteAutosave({
    userId,
    noteId: initial.noteId,
    baseRevision: initial.baseRevision,
    initialContent: initial.initialContent,
    initialMetadata: initial.initialMetadata,
    api: workspace.api,
    onController: (controller) => {
      controllerRef.current = controller
    },
  })
  const state = autosave.state

  const [addItemText, setAddItemText] = useState('')
  const [newLabelName, setNewLabelName] = useState('')
  const [labelBusy, setLabelBusy] = useState(false)
  const [labelError, setLabelError] = useState<TranslationKey | null>(null)
  const [draftCheck, setDraftCheck] = useState<PendingDraftState | null>(null)
  const [draftBusy, setDraftBusy] = useState(false)
  const [draftError, setDraftError] = useState<string | null>(null)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [discardBusy, setDiscardBusy] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [trashBusy, setTrashBusy] = useState(false)
  const [actionBusy, setActionBusy] = useState<'archive' | null>(null)
  const [actionError, setActionError] = useState(false)
  const [closing, setClosing] = useState(false)
  const [archivedAt, setArchivedAt] = useState<string | null>(initial.archivedAt)

  const content: NoteContent = state?.content ?? initial.initialContent
  const metadata: AutosaveMetadata = state?.metadata ?? initial.initialMetadata
  const labelsById = new Map(workspace.labels.map((label) => [label.id, label]))
  const assignedLabels = metadata.labelIds
    .map((id) => labelsById.get(id))
    .filter((label): label is NonNullable<typeof label> => Boolean(label))

  const pendingDraft: RecoveryDraft | null =
    state?.draft ?? (draftCheck?.hasDraft ? draftCheck.draft ?? null : null)
  const hasDraft = Boolean(pendingDraft)

  const notReady = !state
  const conflictTransient = Boolean(state?.conflict)
  const locked =
    !workspace.canMutate ||
    notReady ||
    Boolean(state?.inputLocked) ||
    hasDraft ||
    conflictTransient ||
    actionBusy !== null ||
    trashBusy ||
    discardBusy ||
    closing

  const lockedReason = workspace.reauthRequired
    ? t('ws.reauthCta')
    : workspace.isOffline
      ? t('ws.offlineLockedReason')
      : hasDraft || state?.inputLocked
        ? t('editor.lockedBannerTitle')
        : notReady
          ? t('common.loading')
          : undefined

  const titleId = state?.noteId ?? initial.noteId

  // Refresh the pending-draft check when the controller's draft status or connectivity changes.
  const hasControllerDraft = Boolean(state?.draft)
  const controllerDraftOpId = state?.draft?.operation_id ?? null
  const draftCheckHasDraft = draftCheck?.hasDraft ?? false
  useEffect(() => {
    let cancelled = false
    const check = async () => {
      const controller = controllerRef.current
      if (!controller || controllerRef.current?.getSnapshot().conflict) return
      try {
        const result = await controller.checkPendingDraft()
        if (cancelled) return
        setDraftCheck(result.hasDraft ? result : { hasDraft: false })
      } catch {
        if (!cancelled) setDraftCheck({ hasDraft: false })
      }
    }
    void check()
    return () => {
      cancelled = true
    }
  }, [
    hasControllerDraft,
    controllerDraftOpId,
    draftCheckHasDraft,
    workspace.navigatorOnline,
    workspace.networkDown,
    workspace.reauthRequired,
  ])

  // Tell the PWA update guard whenever this editor has unsaved or unresolved work.
  const editorDirty = Boolean(
    state &&
      (state.inFlight || state.draftSaved || isEditorWorkUncommitted(state.status)),
  )
  useEffect(() => {
    const key = `editor:${titleId ?? 'new'}`
    setEditorDirty(key, editorDirty)
    return () => setEditorDirty(key, false)
  }, [editorDirty, titleId])

  // Promote a freshly created note to its own URL without remounting the editor.
  useEffect(() => {
    const newId = state?.noteId
    if (newId && initial.noteId === null && !createdNotifiedRef.current) {
      createdNotifiedRef.current = true
      onCreated(newId)
    }
  }, [state?.noteId, initial.noteId, onCreated])

  // Edit-vs-edit / delete-vs-edit conflicts open the side-by-side review screen.
  const conflictCopyId = state?.conflict?.conflictNote.id ?? null
  const conflictServerId = state?.conflict?.serverNote?.id ?? null
  useEffect(() => {
    if (!conflictCopyId) return
    const targetId = conflictServerId ?? conflictCopyId
    void navigate({
      to: '/editor/$id',
      params: { id: targetId },
      search: { conflict: conflictCopyId },
      replace: true,
    })
  }, [conflictCopyId, conflictServerId, navigate])

  // Flush pending debounce when the tab is hidden; warn before closing mid-save.
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void controllerRef.current?.flush()
      }
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      const snapshot = controllerRef.current?.getSnapshot()
      if (
        snapshot &&
        (snapshot.inFlight || snapshot.status === 'saving' || snapshot.status === 'syncing')
      ) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [])

  const setContent = useCallback(
    (next: NoteContent): boolean => {
      if (locked || !controllerRef.current) return false
      return controllerRef.current.setContent(next)
    },
    [locked],
  )

  const setMeta = useCallback(
    (partial: Partial<AutosaveMetadata>): boolean => {
      if (locked || !controllerRef.current) return false
      return controllerRef.current.setMetadata(partial)
    },
    [locked],
  )

  const updateTitle = (value: string) => {
    const next = value.slice(0, BETA_LIMITS.maxTitleChars)
    if (content.type === 'text') {
      setContent({ type: 'text', title: next, body: content.body })
    } else {
      setContent({ type: 'checklist', title: next, items: content.items })
    }
  }

  const updateBody = (value: string) => {
    if (content.type !== 'text') return
    setContent({ type: 'text', title: content.title, body: value.slice(0, BETA_LIMITS.maxBodyChars) })
  }

  const updateChecklist = (items: ChecklistItem[]) => {
    if (content.type !== 'checklist') return
    setContent({ type: 'checklist', title: content.title, items })
  }

  const handleAddItem = (event: FormEvent) => {
    event.preventDefault()
    if (content.type !== 'checklist' || locked) return
    const next = addChecklistItem(content.items, addItemText)
    if (!next) return
    if (setContent({ type: 'checklist', title: content.title, items: next })) {
      setAddItemText('')
    }
  }

  const handleToggleItem = (itemId: string) => {
    if (content.type !== 'checklist') return
    updateChecklist(toggleChecklistItem(content.items, itemId))
  }

  const handleItemText = (itemId: string, text: string) => {
    if (content.type !== 'checklist') return
    updateChecklist(updateChecklistItemText(content.items, itemId, text.slice(0, BETA_LIMITS.maxChecklistItemChars)))
  }

  const handleMoveItem = (itemId: string, direction: 'up' | 'down') => {
    if (content.type !== 'checklist') return
    updateChecklist(moveChecklistItem(content.items, itemId, direction))
  }

  const handleRemoveItem = (itemId: string) => {
    if (content.type !== 'checklist') return
    updateChecklist(removeChecklistItem(content.items, itemId))
  }

  const togglePin = () => {
    setMeta({ pinned: !metadata.pinned })
  }

  const selectColor = (color: NoteColor) => {
    if (metadata.color === color) return
    setMeta({ color })
  }

  const toggleLabel = (labelId: string) => {
    if (locked) return
    const current = state?.metadata.labelIds ?? metadata.labelIds
    if (current.includes(labelId)) {
      setMeta({ labelIds: current.filter((id) => id !== labelId) })
      return
    }
    if (current.length >= BETA_LIMITS.maxLabelsPerNote) return
    setMeta({ labelIds: [...current, labelId] })
  }

  const handleCreateLabel = async (event: FormEvent) => {
    event.preventDefault()
    const name = newLabelName.trim()
    if (!name || labelBusy || locked) return
    setLabelBusy(true)
    setLabelError(null)
    const result = await workspace.createLabel(name)
    setLabelBusy(false)
    if (!result.ok) {
      setLabelError(apiErrorKey(result.error.code))
      return
    }
    setNewLabelName('')
    const snapshot = controllerRef.current?.getSnapshot()
    if (
      snapshot &&
      !snapshot.inputLocked &&
      snapshot.metadata.labelIds.length < BETA_LIMITS.maxLabelsPerNote &&
      !snapshot.metadata.labelIds.includes(result.data.label.id)
    ) {
      controllerRef.current?.setMetadata({
        labelIds: [...snapshot.metadata.labelIds, result.data.label.id],
      })
    }
  }

  const handleClose = async () => {
    if (closing) return
    setClosing(true)
    await controllerRef.current?.flush()
    const snapshot = controllerRef.current?.getSnapshot()
    if (snapshot?.conflict) {
      const serverId = snapshot.conflict.serverNote?.id ?? snapshot.conflict.conflictNote.id
      void navigate({
        to: '/editor/$id',
        params: { id: serverId },
        search: { conflict: snapshot.conflict.conflictNote.id },
        replace: true,
      })
      return
    }
    setClosing(false)
    void navigate({ to: '/notes' })
  }

  const handleArchive = async () => {
    if (locked || actionBusy) return
    const before = controllerRef.current?.getSnapshot()
    if (!before?.noteId) return
    setActionError(false)
    setActionBusy('archive')
    await controllerRef.current?.flush()
    const fresh = controllerRef.current?.getSnapshot()
    if (!fresh || fresh.conflict) {
      setActionBusy(null)
      return
    }
    if (fresh.inputLocked || fresh.draftSaved || !fresh.noteId) {
      setActionError(true)
      setActionBusy(null)
      return
    }
    const action = archivedAt ? 'unarchive' : 'archive'
    const result = await workspace.api.mutateNoteLifecycle(fresh.noteId, action, {
      operation_id: crypto.randomUUID(),
      base_revision: fresh.baseRevision,
    })
    if (!result.ok) {
      setActionError(true)
      setActionBusy(null)
      return
    }
    const uid = userId
    await putCachedNote(uid, result.data.note).catch(() => undefined)
    try {
      broadcastUserEvent({
        type: 'notes_changed',
        user_id: uid,
        note_ids: [result.data.note.id],
        at: new Date().toISOString(),
      })
    } catch {
      // Multi-tab refresh is best-effort.
    }
    await workspace.refreshCache()
    setArchivedAt(result.data.note.archived_at)
    setActionBusy(null)
    onReloadNote()
  }

  const openTrashDialog = () => {
    if (locked) return
    setActionError(false)
    setTrashOpen(true)
  }

  const handleTrash = async () => {
    if (trashBusy || locked) return
    const before = controllerRef.current?.getSnapshot()
    if (!before?.noteId) return
    setActionError(false)
    setTrashBusy(true)
    await controllerRef.current?.flush()
    const fresh = controllerRef.current?.getSnapshot()
    if (!fresh || fresh.conflict) {
      setTrashBusy(false)
      return
    }
    if (fresh.inputLocked || fresh.draftSaved || !fresh.noteId) {
      setTrashBusy(false)
      setTrashOpen(false)
      setActionError(true)
      return
    }
    const result = await workspace.api.mutateNoteLifecycle(fresh.noteId, 'trash', {
      operation_id: crypto.randomUUID(),
      base_revision: fresh.baseRevision,
    })
    if (!result.ok) {
      setTrashBusy(false)
      setActionError(true)
      return
    }
    const uid = userId
    await putCachedNote(uid, result.data.note).catch(() => undefined)
    try {
      broadcastUserEvent({
        type: 'notes_changed',
        user_id: uid,
        note_ids: [result.data.note.id],
        at: new Date().toISOString(),
      })
    } catch {
      // Multi-thread refresh is best-effort.
    }
    await workspace.refreshCache()
    setTrashBusy(false)
    setTrashOpen(false)
    void navigate({ to: '/notes' })
  }

  const refreshDraftCheck = async () => {
    const controller = controllerRef.current
    if (!controller) return
    try {
      const result = await controller.checkPendingDraft()
      setDraftCheck(result.hasDraft ? result : { hasDraft: false })
    } catch {
      // Keep the current panel; the user can still download the draft JSON.
    }
  }

  const reasonText = (): string | null => {
    const reason = draftCheck?.reason
    if (!workspace.navigatorOnline || workspace.networkDown || reason === 'offline') {
      return t('editor.draftOffline')
    }
    if (workspace.reauthRequired || state?.status === 'reauth_required' || reason === 'reauth_required') {
      return t('editor.draftReauth')
    }
    if (reason === 'wrong_account') return t('editor.draftWrongAccount')
    if (reason === 'revision_changed') {
      return t('editor.draftChanged', {
        revision: draftCheck?.serverNote?.revision ?? pendingDraft?.base_revision ?? 0,
      })
    }
    if (reason === 'not_found') return t('editor.draftNotFound')
    return null
  }

  const needsConflictResend = Boolean(
    draftCheck?.needsConflictCopy || draftCheck?.reason === 'not_found',
  )
  const draftReason = reasonText()
  const resendDisabled =
    !workspace.canMutate ||
    draftBusy ||
    draftCheck?.reason === 'wrong_account' ||
    draftCheck?.reason === 'error'

  const handleResendDraft = async () => {
    const controller = controllerRef.current
    if (!controller || draftBusy || !workspace.canMutate) return
    setDraftBusy(true)
    setDraftError(null)
    const fresh = await controller.checkPendingDraft()
    setDraftCheck(fresh.hasDraft ? fresh : { hasDraft: false })
    if (!fresh.hasDraft) {
      setDraftBusy(false)
      return
    }
    const asConflictCopy = Boolean(fresh.needsConflictCopy || fresh.reason === 'not_found')
    const result = await controller.confirmResendDraft(
      asConflictCopy ? { asConflictCopy: true } : {},
    )
    setDraftBusy(false)
    if (!result.ok) {
      const messages: Record<string, string> = {
        offline: t('editor.draftOffline'),
        reauth_required: t('editor.draftReauth'),
        wrong_account: t('editor.draftWrongAccount'),
        revision_changed: t('editor.draftChanged', {
          revision: fresh.serverNote?.revision ?? pendingDraft?.base_revision ?? 0,
        }),
        not_found: t('editor.draftNotFound'),
      }
      setDraftError(messages[result.reason ?? 'error'] ?? t('editor.actionFailedBody'))
      await refreshDraftCheck()
      return
    }
    await workspace.refreshCache()
    const after = await controller.checkPendingDraft()
    setDraftCheck(after.hasDraft ? after : { hasDraft: false })
  }

  const handleDiscardDraft = async () => {
    if (!pendingDraft || discardBusy) return
    setDiscardBusy(true)
    try {
      await deleteRecoveryDraft(userId, {
        note_id: pendingDraft.note_id,
        operation_id: pendingDraft.operation_id,
      })
    } catch {
      // Even if storage refuses, reload from the server/cache keeps the note usable.
    }
    setDiscardOpen(false)
    setDiscardBusy(false)
    setDraftBusy(false)
    setDraftCheck({ hasDraft: false })
    await workspace.refreshCache()
    onReloadNote()
  }

  const validation = validateEditorContent(content)
  const links = content.type === 'text' ? extractSafeLinks(content.body) : []
  const atTitleLimit = content.title.length >= BETA_LIMITS.maxTitleChars
  const atBodyLimit = content.type === 'text' && content.body.length >= BETA_LIMITS.maxBodyChars
  const checklistItems = content.type === 'checklist' ? content.items : []
  const atItemLimit = checklistItems.length >= BETA_LIMITS.maxChecklistItems
  const atItemTextLimit =
    content.type === 'checklist' &&
    content.items.some((item) => item.text.length >= BETA_LIMITS.maxChecklistItemChars)
  const split = content.type === 'checklist' ? splitChecklistItems(checklistItems) : null
  const lastErrorCode = state?.lastError?.code
  const hasPersistedId = Boolean(titleId)

  let pillStatus: UiSyncStatus = state?.status ?? 'saving'
  if (workspace.reauthRequired || pillStatus === 'reauth_required') {
    pillStatus = 'reauth_required'
  } else if (
    pillStatus === 'synced' ||
    pillStatus === 'saving' ||
    pillStatus === 'syncing' ||
    pillStatus === 'offline_read_only'
  ) {
    if (!workspace.canMutate) {
      pillStatus = workspace.isOffline ? 'offline_read_only' : 'reauth_required'
    }
  }

  const downloadPendingDraft = () => {
    if (pendingDraft) {
      downloadJsonText('azkeep-recovery-draft.json', draftJsonText(pendingDraft))
      return
    }
    const json = controllerRef.current?.exportDraftJson()
    if (json) downloadJsonText('azkeep-recovery-draft.json', json)
  }

  const renderChecklistItem = (item: ChecklistItem) => {
    const index = checklistItems.findIndex((entry) => entry.id === item.id) + 1
    const labelText = item.text.trim() || `#${index}`
    const itemAria = t(item.checked ? 'editor.itemDoneLabel' : 'editor.itemLabel', { index })
    return (
      <div className={`chk-item${item.checked ? ' is-done' : ''}`} key={item.id}>
        <input
          type="checkbox"
          checked={item.checked}
          onChange={() => handleToggleItem(item.id)}
          disabled={locked}
          aria-label={itemAria}
          title={locked ? lockedReason : undefined}
        />
        <input
          type="text"
          value={item.text}
          maxLength={BETA_LIMITS.maxChecklistItemChars}
          placeholder={t('editor.itemPlaceholder')}
          aria-label={itemAria}
          onChange={(event) => handleItemText(item.id, event.target.value)}
          disabled={locked}
          title={locked ? lockedReason : undefined}
        />
        <div className="chk-actions">
          <button
            type="button"
            className="btn ghost iconbtn"
            aria-label={t('editor.moveUp', { text: labelText })}
            title={t('editor.moveUp', { text: labelText })}
            disabled={locked || !canMoveChecklistItem(checklistItems, item.id, 'up')}
            onClick={() => handleMoveItem(item.id, 'up')}
          >
            <ChevronUp className="ic sm" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn ghost iconbtn"
            aria-label={t('editor.moveDown', { text: labelText })}
            title={t('editor.moveDown', { text: labelText })}
            disabled={locked || !canMoveChecklistItem(checklistItems, item.id, 'down')}
            onClick={() => handleMoveItem(item.id, 'down')}
          >
            <ChevronDown className="ic sm" aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn ghost iconbtn"
            aria-label={t('editor.removeItem', { text: labelText })}
            title={t('editor.removeItem', { text: labelText })}
            disabled={locked}
            onClick={() => handleRemoveItem(item.id)}
          >
            <Trash2 className="ic sm" aria-hidden="true" />
          </button>
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="topbar">
        <button
          type="button"
          className="btn"
          onClick={() => void handleClose()}
          disabled={closing}
        >
          {closing ? (
            <Loader2 className="ic sm spin" aria-hidden="true" />
          ) : (
            <ArrowLeft className="ic sm" aria-hidden="true" />
          )}
          {t('editor.close')}
        </button>
        <SyncPill status={pillStatus} />
        <span className="sp" />
        <span className="muted mono hide-sm" style={{ fontSize: '12px' }}>
          {titleId && (state?.baseRevision ?? initial.baseRevision) > 0
            ? t('editor.rev', { rev: state?.baseRevision ?? initial.baseRevision })
            : t('editor.revNew')}
        </span>
      </div>

      <div className="banner-stack">
        {workspace.isOffline ? (
          <div className="banner warn" role="status">
            <WifiOff className="ic" aria-hidden="true" />
            <div>
              <b>{t('editor.offlineBannerTitle')}</b>
              <span className="muted">{t('editor.offlineBannerBody')}</span>
            </div>
          </div>
        ) : null}

        {workspace.reauthRequired || state?.status === 'reauth_required' ? (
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

        {initial.missingWithDraft ? (
          <div className="banner info" role="status">
            <AlertCircle className="ic" aria-hidden="true" />
            <div>
              <b>{t('editor.notFoundTitle')}</b>
              <span className="muted">{t('editor.draftNotFound')}</span>
            </div>
          </div>
        ) : null}

        {state?.inputLocked && !pendingDraft && !workspace.isOffline && !workspace.reauthRequired && !conflictTransient ? (
          <div className="banner warn" role="status">
            <Clock className="ic" aria-hidden="true" />
            <div>
              <b>{t('editor.lockedBannerTitle')}</b>
              <span className="muted">{t('editor.lockedBannerBody')}</span>
            </div>
          </div>
        ) : null}

        {actionError ? (
          <div className="banner danger" role="alert">
            <TriangleAlert className="ic" aria-hidden="true" />
            <div>
              <b>{t('editor.actionFailedTitle')}</b>
              <span className="muted">{t('editor.actionFailedBody')}</span>
            </div>
          </div>
        ) : null}

        {!validation.valid ? (
          <div className="banner danger" role="alert">
            <AlertCircle className="ic" aria-hidden="true" />
            <div>
              <b>{t('editor.validationTitle')}</b>
              <span className="muted">{t('editor.validationBody')}</span>
            </div>
          </div>
        ) : null}

        {lastErrorCode === API_ERROR_CODES.QUOTA_EXCEEDED || (workspace.quotaReached && state?.draftSaved) ? (
          <div className="banner danger" role="alert">
            <AlertCircle className="ic" aria-hidden="true" />
            <div>
              <b>{t('editor.quotaBannerTitle')}</b>
              <span className="muted">{t('editor.quotaBannerBody')}</span>
            </div>
            <div className="banner-actions">
              <button type="button" className="btn" onClick={downloadPendingDraft}>
                <Download className="ic sm" aria-hidden="true" />
                {t('editor.draftDownload')}
              </button>
            </div>
          </div>
        ) : lastErrorCode === API_ERROR_CODES.VALIDATION_ERROR ? (
          <div className="banner danger" role="alert">
            <AlertCircle className="ic" aria-hidden="true" />
            <div>
              <b>{t('editor.limitBannerTitle')}</b>
              <span className="muted">{t('editor.limitBannerBody')}</span>
            </div>
            <div className="banner-actions">
              <button type="button" className="btn" onClick={downloadPendingDraft}>
                <Download className="ic sm" aria-hidden="true" />
                {t('editor.draftDownload')}
              </button>
            </div>
          </div>
        ) : null}

        {archivedAt ? (
          <div className="banner info" role="status">
            <Archive className="ic" aria-hidden="true" />
            <div>
              <b>{t('editor.archivedBadge')}</b>
              <span className="muted">{t('editor.archivedHint')}</span>
            </div>
          </div>
        ) : null}
      </div>

      {pendingDraft ? (
        <section className="draft-panel" aria-labelledby="draft-panel-heading" style={{ marginBottom: 'var(--s4)' }}>
          <div className="draft-head">
            <Clock className="ic" aria-hidden="true" />
            <div>
              <h2 id="draft-panel-heading">{t('editor.draftPanelTitle')}</h2>
              <p className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
                {t('editor.draftPanelBody', {
                  time: formatNoteTimestamp(pendingDraft.saved_at, locale, t),
                })}
              </p>
            </div>
          </div>
          {draftReason ? (
            <p className="hint" role="status" style={{ fontSize: 'var(--fs-sm)' }}>
              {draftReason}
            </p>
          ) : null}
          <DraftContentPreview draft={pendingDraft} />
          {draftError ? (
            <p className="hint err" role="alert">
              {draftError}
            </p>
          ) : null}
          <div className="draft-actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => void handleResendDraft()}
              disabled={resendDisabled}
              title={
                !workspace.canMutate
                  ? t('editor.draftOffline')
                  : draftCheck?.reason === 'wrong_account'
                    ? t('editor.draftWrongAccount')
                    : undefined
              }
            >
              {draftBusy ? (
                <Loader2 className="ic sm spin" aria-hidden="true" />
              ) : (
                <ArchiveRestore className="ic sm" aria-hidden="true" />
              )}
              {draftBusy
                ? t('editor.draftResendBusy')
                : needsConflictResend
                  ? t('editor.draftResendConflict')
                  : t('editor.draftResend')}
            </button>
            <button type="button" className="btn" onClick={downloadPendingDraft}>
              <Download className="ic sm" aria-hidden="true" />
              {t('editor.draftDownload')}
            </button>
            <button
              type="button"
              className="btn trash-btn"
              style={{ color: 'var(--danger)' }}
              onClick={() => setDiscardOpen(true)}
              disabled={discardBusy}
            >
              {t('editor.draftDiscard')}
            </button>
          </div>
        </section>
      ) : null}

      <section
        className="editor-card"
        data-color={metadata.color}
        aria-label={content.type === 'checklist' ? t('editor.titleChecklist') : t('editor.titleText')}
      >
        <div className="ed-row">
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="badge">
              {content.type === 'checklist' ? (
                <CheckSquare className="ic sm" aria-hidden="true" />
              ) : (
                <FileText className="ic sm" aria-hidden="true" />
              )}
              {content.type === 'checklist' ? t('editor.titleChecklist') : t('editor.titleText')}
            </span>
            {archivedAt ? (
              <span className="badge accent">
                <Archive className="ic sm" aria-hidden="true" />
                {t('editor.archivedBadge')}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="chip"
            aria-pressed={metadata.pinned}
            aria-label={t('editor.pinAria')}
            onClick={togglePin}
            disabled={locked}
            title={locked ? lockedReason : t('editor.pinAria')}
          >
            <Pin className="ic sm" aria-hidden="true" />
            {metadata.pinned ? t('editor.pinOn') : t('editor.pinOff')}
          </button>
        </div>

        <div className="field">
          <label className="sr" htmlFor="ed-title">
            {content.type === 'checklist' ? t('editor.checklistTitleLabel') : t('editor.noteTitleLabel')}
          </label>
          <input
            id="ed-title"
            className="ed-title"
            type="text"
            value={content.title}
            maxLength={BETA_LIMITS.maxTitleChars}
            placeholder={
              content.type === 'checklist'
                ? t('editor.checklistTitlePlaceholder')
                : t('editor.titlePlaceholder')
            }
            aria-label={content.type === 'checklist' ? t('editor.checklistTitleLabel') : t('editor.noteTitleLabel')}
            onChange={(event) => updateTitle(event.target.value)}
            disabled={locked}
            title={locked ? lockedReason : undefined}
            autoComplete="off"
          />
          <div className="ed-row" style={{ gap: '8px' }}>
            {atTitleLimit ? (
              <span className="hint err">{t('editor.titleLimitHint')}</span>
            ) : (
              <span />
            )}
            <span className="count-text">
              {t('editor.charCount', {
                count: content.title.length,
                max: BETA_LIMITS.maxTitleChars,
              })}
            </span>
          </div>
        </div>

        {content.type === 'text' ? (
          <>
            <div className="field">
              <label className="sr" htmlFor="ed-body">
                {t('editor.bodyLabel')}
              </label>
              <textarea
                id="ed-body"
                className="ed-body"
                value={content.body}
                maxLength={BETA_LIMITS.maxBodyChars}
                placeholder={t('editor.bodyPlaceholder')}
                aria-label={t('editor.bodyLabel')}
                onChange={(event) => updateBody(event.target.value)}
                disabled={locked}
                title={locked ? lockedReason : undefined}
              />
              <div className="ed-row" style={{ gap: '8px' }}>
                {atBodyLimit ? (
                  <span className="hint err">{t('editor.bodyLimitHint')}</span>
                ) : (
                  <span />
                )}
                <span className="count-text">
                  {t('editor.charCount', {
                    count: content.body.length,
                    max: BETA_LIMITS.maxBodyChars,
                  })}
                </span>
              </div>
            </div>
            {links.length > 0 ? (
              <div className="ed-links" aria-label={t('editor.linksFound')}>
                <span className="eyebrow">
                  <Link2 className="ic sm" aria-hidden="true" />
                  {t('editor.linksFound')}
                </span>
                {links.map((link) => (
                  <a
                    key={link.href}
                    className="ed-link"
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalLink className="ic sm" aria-hidden="true" />
                    <span>{link.text}</span>
                  </a>
                ))}
                <p className="hint" style={{ width: '100%' }}>
                  {t('editor.linksHint')}
                </p>
              </div>
            ) : null}
          </>
        ) : (
          <div className="field">
            <div className="ed-row">
              <span className="chk-group-label" style={{ marginBottom: 0 }}>
                {t('editor.activeItems')}
              </span>
              <span className="count-text">
                {t('editor.checklistCount', {
                  count: checklistItems.length,
                  max: BETA_LIMITS.maxChecklistItems,
                })}
              </span>
            </div>

            {checklistItems.length === 0 ? (
              <p className="chk-empty">{t('editor.emptyChecklist')}</p>
            ) : null}

            <div style={{ display: 'grid', gap: '8px' }}>
              {split?.active.map(renderChecklistItem)}
            </div>

            {split && split.completed.length > 0 ? (
              <div
                className="chk-completed"
                role="group"
                aria-label={t('editor.completedItems')}
              >
                <span className="chk-group-label" style={{ marginBottom: 0 }}>
                  {t('editor.completedItems')}
                </span>
                {split.completed.map(renderChecklistItem)}
              </div>
            ) : null}

            <form className="chk-add" onSubmit={handleAddItem}>
              <label className="sr" htmlFor="ed-add-item">
                {t('editor.addItemLabel')}
              </label>
              <input
                id="ed-add-item"
                className="input"
                type="text"
                value={addItemText}
                maxLength={BETA_LIMITS.maxChecklistItemChars}
                placeholder={t('editor.addItemPlaceholder')}
                aria-label={t('editor.addItemLabel')}
                onChange={(event) => setAddItemText(event.target.value)}
                disabled={locked || !canAddChecklistItem(checklistItems)}
                title={
                  locked
                    ? lockedReason
                    : !canAddChecklistItem(checklistItems)
                      ? t('editor.itemLimitHint')
                      : undefined
                }
              />
              <button
                type="submit"
                className="btn"
                disabled={locked || !canAddChecklistItem(checklistItems) || !addItemText.trim()}
                title={!canAddChecklistItem(checklistItems) ? t('editor.itemLimitHint') : undefined}
              >
                <Plus className="ic sm" aria-hidden="true" />
                {t('editor.addItem')}
              </button>
            </form>

            <div style={{ display: 'grid', gap: '4px' }}>
              {atItemLimit ? <span className="hint err">{t('editor.itemLimitHint')}</span> : null}
              {atItemTextLimit ? (
                <span className="hint err">{t('editor.itemTextLimitHint')}</span>
              ) : null}
              <span className="hint">{t('editor.typeLocked')}</span>
            </div>
          </div>
        )}

        <div className="label-picker">
          <div className="ed-row">
            <span
              className="muted"
              style={{ fontSize: '12px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '6px' }}
            >
              <Tag className="ic sm" aria-hidden="true" />
              {t('editor.labels')}
            </span>
            {assignedLabels.length === 0 ? (
              <span className="hint">{t('editor.noLabelsYet')}</span>
            ) : (
              assignedLabels.map((label) => (
                <span className="tag-pill" key={label.id}>
                  {label.name}
                  <button
                    type="button"
                    aria-label={t('editor.removeLabel', { name: label.name })}
                    title={locked ? lockedReason : t('editor.removeLabel', { name: label.name })}
                    disabled={locked}
                    onClick={() => toggleLabel(label.id)}
                  >
                    <X className="ic sm" aria-hidden="true" />
                  </button>
                </span>
              ))
            )}
          </div>

          <div className="label-picker-panel">
            <div
              className="chips"
              role="group"
              aria-label={t('editor.labelPickerAria')}
            >
              {workspace.labels.length === 0 ? (
                <span className="hint">{t('editor.noLabelsYet')}</span>
              ) : (
                workspace.labels.map((label) => {
                  const assigned = metadata.labelIds.includes(label.id)
                  const full = metadata.labelIds.length >= BETA_LIMITS.maxLabelsPerNote
                  return (
                    <button
                      key={label.id}
                      type="button"
                      className="chip"
                      aria-pressed={assigned}
                      disabled={locked || (!assigned && full)}
                      title={locked ? lockedReason : !assigned && full ? t('editor.labelLimitNote') : undefined}
                      onClick={() => toggleLabel(label.id)}
                    >
                      {assigned ? <Check className="ic sm" aria-hidden="true" /> : null}
                      {label.name}
                    </button>
                  )
                })
              )}
            </div>
            {metadata.labelIds.length >= BETA_LIMITS.maxLabelsPerNote ? (
              <p className="hint warn">{t('editor.labelLimitNote')}</p>
            ) : null}
            <form className="label-create-row" onSubmit={(event) => void handleCreateLabel(event)}>
              <label className="sr" htmlFor="ed-new-label">
                {t('editor.addLabel')}
              </label>
              <input
                id="ed-new-label"
                className="input"
                type="text"
                value={newLabelName}
                maxLength={BETA_LIMITS.maxLabelNameChars}
                placeholder={t('editor.newLabelPlaceholder')}
                aria-label={t('editor.addLabel')}
                onChange={(event) => setNewLabelName(event.target.value)}
                disabled={locked || labelBusy}
                title={locked ? lockedReason : undefined}
              />
              <button
                type="submit"
                className="btn"
                disabled={locked || labelBusy || !newLabelName.trim()}
              >
                <Plus className="ic sm" aria-hidden="true" />
                {labelBusy ? t('common.loading') : t('editor.addLabelCta')}
              </button>
            </form>
            {labelError ? (
              <p className="hint err" role="alert">
                {t(labelError)}
              </p>
            ) : null}
          </div>
        </div>

        <div className="ed-bar">
          <div className="pal" role="group" aria-label={t('editor.colorsAria')}>
            {NOTE_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className="swatch"
                data-c={color}
                aria-label={t(COLOR_KEYS[color])}
                title={locked ? lockedReason : t(COLOR_KEYS[color])}
                aria-pressed={metadata.color === color}
                disabled={locked}
                onClick={() => selectColor(color)}
              />
            ))}
          </div>

          {hasPersistedId ? (
            <div className="ed-actions" aria-label={t('editor.actions')}>
              <button
                type="button"
                className="btn"
                disabled={locked || actionBusy !== null}
                title={locked ? lockedReason : undefined}
                onClick={() => void handleArchive()}
              >
                {actionBusy === 'archive' ? (
                  <Loader2 className="ic sm spin" aria-hidden="true" />
                ) : archivedAt ? (
                  <ArchiveRestore className="ic sm" aria-hidden="true" />
                ) : (
                  <Archive className="ic sm" aria-hidden="true" />
                )}
                {actionBusy === 'archive'
                  ? t('editor.archiving')
                  : archivedAt
                    ? t('editor.unarchive')
                    : t('editor.archive')}
              </button>
              <button
                type="button"
                className="btn trash-btn"
                disabled={locked || actionBusy !== null}
                title={locked ? lockedReason : undefined}
                onClick={openTrashDialog}
              >
                <Trash2 className="ic sm" aria-hidden="true" />
                {t('editor.trash')}
              </button>
            </div>
          ) : (
            <span className="hint hide-sm">{t('editor.typeLocked')}</span>
          )}
        </div>
      </section>

      <Modal
        open={trashOpen}
        onClose={() => {
          if (!trashBusy) setTrashOpen(false)
        }}
        titleId="trash-dialog-title"
        busy={trashBusy}
      >
        <h2 id="trash-dialog-title">{t('editor.trashTitle')}</h2>
        <p>{t('editor.trashBody')}</p>
        {actionError ? (
          <p className="modal-error" role="alert">
            {t('editor.actionFailedBody')}
          </p>
        ) : null}
        <div className="acts">
          <button
            type="button"
            className="btn"
            onClick={() => setTrashOpen(false)}
            disabled={trashBusy}
            data-modal-autofocus=""
          >
            {t('editor.trashCancel')}
          </button>
          <button
            type="button"
            className="btn danger"
            onClick={() => void handleTrash()}
            disabled={trashBusy}
          >
            {trashBusy ? t('editor.trashing') : t('editor.trashConfirm')}
          </button>
        </div>
      </Modal>

      <Modal
        open={discardOpen}
        onClose={() => {
          if (!discardBusy) setDiscardOpen(false)
        }}
        titleId="discard-dialog-title"
        busy={discardBusy}
      >
        <h2 id="discard-dialog-title">{t('editor.draftDiscardTitle')}</h2>
        <p>{t('editor.draftDiscardBody')}</p>
        <div className="acts">
          <button
            type="button"
            className="btn"
            onClick={() => setDiscardOpen(false)}
            disabled={discardBusy}
            data-modal-autofocus=""
          >
            {t('editor.draftDiscardCancel')}
          </button>
          <button
            type="button"
            className="btn danger"
            onClick={() => void handleDiscardDraft()}
            disabled={discardBusy}
          >
            {discardBusy ? t('common.loading') : t('editor.draftDiscardConfirm')}
          </button>
        </div>
      </Modal>
    </>
  )
}
