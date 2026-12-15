/**
 * Autosave controller (framework-agnostic core + React hook wrapper).
 *
 * Online-first contract:
 * - debounce typing (~1s), send a PATCH/POST with operation_id + base_revision;
 * - "synced" only after the server acknowledges that exact or newer edit version;
 * - on network failure/timeout/401/quota, persist a per-user recovery draft and
 *   only then report "draft saved"; lock further typing while unresolved;
 * - stale responses never overwrite newer uncommitted text;
 * - retries reuse the same operation_id so the server cannot duplicate notes
 *   or conflict copies; resending after reconnect checks the server revision
 *   first and never sends a draft owned by a different user ID.
 */
import { useEffect, useState } from 'react'
import {
  API_ERROR_CODES,
  CLIENT_ERROR_CODES,
  type NoteColor,
  type SyncStatus,
} from '@/shared/constants'
import type {
  ConflictReason,
  Note,
  NoteContent,
  RecoveryDraft,
} from '@/shared/schemas'
import { ApiClient, isUnauthorizedResult, type ApiError, type ApiResult } from './api'
import {
  broadcastUserEvent,
  deleteRecoveryDraft,
  listRecoveryDrafts,
  recoveryDraftKey,
  saveRecoveryDraft,
} from './idb'
import { cacheAcknowledgedNotes } from './sync'

export interface AutosaveMetadata {
  color: NoteColor
  pinned: boolean
  labelIds: string[]
}

export interface AutosaveConflict {
  reason: ConflictReason
  serverNote: Note | null
  conflictNote: Note
}

export interface AutosaveViewState {
  status: SyncStatus
  noteId: string | null
  baseRevision: number
  content: NoteContent
  metadata: AutosaveMetadata
  inputLocked: boolean
  inFlight: boolean
  draftSaved: boolean
  draft: RecoveryDraft | null
  lastError: ApiError | null
  conflict: AutosaveConflict | null
  syncedAt: string | null
}

export interface AutosaveControllerOptions {
  userId: string
  noteId?: string | null
  baseRevision?: number
  initialContent?: NoteContent
  initialMetadata?: Partial<AutosaveMetadata>
  api: ApiClient
  debounceMs?: number
  now?: () => Date
  generateOperationId?: () => string
  onStateChange?: (state: AutosaveViewState) => void
  broadcast?: boolean
}

export interface PendingDraftCheck {
  hasDraft: boolean
  draft?: RecoveryDraft
  readyToResend?: boolean
  needsConflictCopy?: boolean
  serverNote?: Note | null
  reason?: 'offline' | 'reauth_required' | 'not_found' | 'revision_changed' | 'error' | 'wrong_account'
  error?: ApiError
}

export interface ResendDraftResult {
  ok: boolean
  reason?: 'no_draft' | 'wrong_account' | 'offline' | 'reauth_required' | 'not_found' | 'revision_changed' | 'error'
  state?: AutosaveViewState
  serverNote?: Note | null
}

function cloneContent(content: NoteContent): NoteContent {
  if (content.type === 'text') return { type: 'text', title: content.title, body: content.body }
  return {
    type: 'checklist',
    title: content.title,
    items: content.items.map((item) => ({ ...item })),
  }
}

function hasVisibleContent(content: NoteContent): boolean {
  if (content.title.trim().length > 0) return true
  if (content.type === 'text') return content.body.trim().length > 0
  return content.items.some((item) => item.text.trim().length > 0)
}

function toCreateInput(content: NoteContent, metadata: AutosaveMetadata, operationId: string) {
  if (content.type === 'text') {
    return {
      type: 'text' as const,
      operation_id: operationId,
      title: content.title,
      body: content.body,
      color: metadata.color,
      pinned: metadata.pinned,
      labelIds: metadata.labelIds,
    }
  }
  return {
    type: 'checklist' as const,
    operation_id: operationId,
    title: content.title,
    items: content.items,
    color: metadata.color,
    pinned: metadata.pinned,
    labelIds: metadata.labelIds,
  }
}

function toUpdateInput(
  content: NoteContent,
  metadata: AutosaveMetadata,
  operationId: string,
  baseRevision: number,
) {
  const contentFields =
    content.type === 'text'
      ? { title: content.title, body: content.body }
      : { title: content.title, items: content.items }
  return {
    operation_id: operationId,
    base_revision: baseRevision,
    ...contentFields,
    color: metadata.color,
    pinned: metadata.pinned,
    labelIds: metadata.labelIds,
  }
}

export class AutosaveController {
  readonly userId: string
  private noteId: string | null
  private baseRevision: number
  private content: NoteContent
  private metadata: AutosaveMetadata
  private status: SyncStatus
  private inputLocked = false
  private inFlight = false
  private lastError: ApiError | null = null
  private conflict: AutosaveConflict | null = null
  private draft: RecoveryDraft | null = null
  private pendingDraftInMemory: RecoveryDraft | null = null
  private draftSaved = false
  private syncedAt: string | null = null
  private operationId: string | null = null

  private editVersion = 0
  private ackedVersion = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlightPromise: Promise<void> | null = null
  private disposed = false
  private readonly api: ApiClient
  private readonly debounceMs: number
  private readonly now: () => Date
  private readonly generateOperationId: () => string
  private readonly onStateChange?: (state: AutosaveViewState) => void
  private readonly shouldBroadcast: boolean

  constructor(options: AutosaveControllerOptions) {
    this.userId = options.userId
    this.noteId = options.noteId ?? null
    this.baseRevision = options.baseRevision ?? 0
    this.content = options.initialContent ? cloneContent(options.initialContent) : { type: 'text', title: '', body: '' }
    this.metadata = {
      color: options.initialMetadata?.color ?? 'default',
      pinned: options.initialMetadata?.pinned ?? false,
      labelIds: [...(options.initialMetadata?.labelIds ?? [])],
    }
    this.api = options.api
    this.debounceMs = options.debounceMs ?? 1000
    this.now = options.now ?? (() => new Date())
    this.generateOperationId = options.generateOperationId ?? (() => crypto.randomUUID())
    this.onStateChange = options.onStateChange
    this.shouldBroadcast = options.broadcast ?? true
    this.status = this.noteId ? 'synced' : 'saving'
  }

  getSnapshot(): AutosaveViewState {
    return {
      status: this.status,
      noteId: this.noteId,
      baseRevision: this.baseRevision,
      content: cloneContent(this.content),
      metadata: { ...this.metadata, labelIds: [...this.metadata.labelIds] },
      inputLocked: this.inputLocked,
      inFlight: this.inFlight,
      draftSaved: this.draftSaved,
      draft: this.draft ? { ...this.draft, payload: cloneContent(this.draft.payload) } : null,
      lastError: this.lastError ? { ...this.lastError } : null,
      conflict: this.conflict
        ? {
            reason: this.conflict.reason,
            serverNote: this.conflict.serverNote,
            conflictNote: this.conflict.conflictNote,
          }
        : null,
      syncedAt: this.syncedAt,
    }
  }

  private notify(): void {
    this.onStateChange?.(this.getSnapshot())
  }

  private broadcast(message: Parameters<typeof broadcastUserEvent>[0]): void {
    if (!this.shouldBroadcast) return
    if (message.user_id !== this.userId) return
    try {
      broadcastUserEvent(message)
    } catch {
      // BroadcastChannel is an optional multi-tab optimization; never fail a save because of it.
    }
  }

  setContent(content: NoteContent): boolean {
    if (this.disposed) return false
    if (this.inputLocked) return false
    if (!this.api.isOnline()) {
      this.status = 'offline_read_only'
      this.inputLocked = true
      this.notify()
      return false
    }
    this.content = cloneContent(content)
    this.editVersion += 1
    this.lastError = null
    this.status = 'saving'
    this.notify()
    this.schedule()
    return true
  }

  setMetadata(metadata: Partial<AutosaveMetadata>): boolean {
    if (this.disposed) return false
    if (this.inputLocked) return false
    if (!this.api.isOnline()) {
      this.status = 'offline_read_only'
      this.inputLocked = true
      this.notify()
      return false
    }
    this.metadata = {
      color: metadata.color ?? this.metadata.color,
      pinned: metadata.pinned ?? this.metadata.pinned,
      labelIds: metadata.labelIds ? [...metadata.labelIds] : this.metadata.labelIds,
    }
    this.editVersion += 1
    this.lastError = null
    this.status = 'saving'
    this.notify()
    this.schedule()
    return true
  }

  private schedule(delay = this.debounceMs): void {
    if (this.disposed) return
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, delay)
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private buildDraft(operationId: string, content: NoteContent = this.content): RecoveryDraft {
    const noteId = this.noteId
    return {
      user_id: this.userId,
      note_id: noteId,
      base_revision: noteId ? this.baseRevision : 0,
      operation_id: operationId,
      payload: cloneContent(content),
      saved_at: this.now().toISOString(),
    }
  }

  private async persistFailureDraft(
    versionAtAttempt: number,
    snapshotContent: NoteContent,
    snapshotOperationId: string,
  ): Promise<{ saved: boolean; operationId: string }> {
    const hasNewerEdits = this.editVersion > versionAtAttempt
    const draftOperationId = hasNewerEdits ? this.generateOperationId() : snapshotOperationId
    const draftContent = hasNewerEdits ? this.content : snapshotContent
    const baseRevisionForDraft = this.noteId ? this.baseRevision : 0
    const candidate: RecoveryDraft = {
      user_id: this.userId,
      note_id: this.noteId,
      base_revision: baseRevisionForDraft,
      operation_id: draftOperationId,
      payload: cloneContent(draftContent),
      saved_at: this.now().toISOString(),
    }
    try {
      const saved = await saveRecoveryDraft(this.userId, candidate)
      this.draft = saved
      this.pendingDraftInMemory = null
      this.draftSaved = true
      this.operationId = saved.operation_id
      this.broadcast({
        type: 'draft_saved',
        user_id: this.userId,
        note_id: saved.note_id,
        at: saved.saved_at,
      })
      return { saved: true, operationId: saved.operation_id }
    } catch {
      this.draftSaved = false
      this.pendingDraftInMemory = candidate
      this.operationId = draftOperationId
      return { saved: false, operationId: draftOperationId }
    }
  }

  private async clearDraftFor(noteId: string | null, operationId: string): Promise<void> {
    try {
      await deleteRecoveryDraft(this.userId, { note_id: noteId, operation_id: operationId })
    } catch {
      // If localStorage refuses the delete, a future success still clears via same key best-effort.
    }
    if (this.draft && this.draft.user_id === this.userId) {
      const key = recoveryDraftKey(this.draft)
      if (key === recoveryDraftKey({ note_id: noteId, operation_id: operationId })) {
        this.draft = null
        this.draftSaved = false
        this.pendingDraftInMemory = null
        this.broadcast({
          type: 'draft_cleared',
          user_id: this.userId,
          note_id: noteId,
          at: this.now().toISOString(),
        })
      }
    }
  }

  private async cacheNotes(notes: readonly Note[]): Promise<void> {
    try {
      await cacheAcknowledgedNotes(this.userId, notes)
    } catch {
      this.lastError = {
        code: CLIENT_ERROR_CODES.LOCAL_STORAGE_FAILED,
        message: 'The note was saved to the server, but the local read cache could not be updated.',
      }
    }
  }

  private handleAcknowledgedUpdate(
    versionAtAttempt: number,
    note: Note,
    operationId: string,
    previousNoteId: string | null,
  ): Promise<void> | void {
    if (this.noteId === null) {
      this.noteId = note.id
    }
    this.baseRevision = note.revision
    this.ackedVersion = versionAtAttempt
    this.inputLocked = false
    this.operationId = null
    this.lastError = null
    this.conflict = null
    this.draftSaved = false
    this.syncedAt = this.now().toISOString()
    const hasNewerEdits = this.editVersion > versionAtAttempt
    this.status = hasNewerEdits ? 'saving' : 'synced'
    this.broadcast({
      type: 'notes_changed',
      user_id: this.userId,
      note_ids: [note.id],
      at: this.syncedAt,
    })
    const draftNoteId = previousNoteId
    return (async () => {
      await this.cacheNotes([note])
      if (!hasNewerEdits) {
        await this.clearDraftFor(draftNoteId, operationId)
      } else if (this.draft) {
        // The ack covers the snapshot sent; older draft for that same snapshot is stale now.
        const draftKey = recoveryDraftKey(this.draft)
        if (draftKey === recoveryDraftKey({ note_id: draftNoteId, operation_id: operationId })) {
          await this.clearDraftFor(draftNoteId, operationId)
        }
      }
      this.notify()
      if (hasNewerEdits && !this.inputLocked && this.api.isOnline()) {
        this.schedule()
      }
    })()
  }

  private async handleConflict(
    versionAtAttempt: number,
    conflict: { reason: ConflictReason; note: Note | null; conflict_note: Note },
    operationId: string,
  ): Promise<void> {
    const notesToCache: Note[] = [conflict.conflict_note]
    if (conflict.note) notesToCache.push(conflict.note)
    this.conflict = {
      reason: conflict.reason,
      serverNote: conflict.note,
      conflictNote: conflict.conflict_note,
    }
    if (conflict.note) this.baseRevision = conflict.note.revision
    this.ackedVersion = versionAtAttempt
    this.status = 'conflict_saved'
    this.inputLocked = true
    this.lastError = null
    this.syncedAt = this.now().toISOString()
    const draftToClear = this.draft ?? this.pendingDraftInMemory
    const draftKey = draftToClear ? draftToClear.operation_id : operationId
    this.operationId = null
    await this.cacheNotes(notesToCache)
    await this.clearDraftFor(this.noteId, draftKey)
    await this.clearDraftFor(this.noteId, operationId)
    this.draft = null
    this.pendingDraftInMemory = null
    this.draftSaved = false
    this.broadcast({
      type: 'notes_changed',
      user_id: this.userId,
      note_ids: notesToCache.map((note) => note.id),
      at: this.syncedAt,
    })
    this.notify()
  }

  private async verifyActiveAccount(): Promise<
    | { ok: true }
    | { ok: false; result: Extract<ApiResult<unknown>, { ok: false }> }
  > {
    // Never write a draft or edit into whichever account happens to hold the current session.
    const me = await this.api.getMe()
    if (!me.ok) {
      if (isUnauthorizedResult(me)) {
        return {
          ok: false,
          result: {
            ok: false,
            status: me.status,
            error: {
              code: API_ERROR_CODES.REAUTH_REQUIRED,
              message: 'Your session has expired. Sign in again as the owner of this draft.',
            },
          },
        }
      }
      return { ok: false, result: me }
    }
    if (me.data.user.id !== this.userId) {
      return {
        ok: false,
        result: {
          ok: false,
          status: 401,
          error: {
            code: API_ERROR_CODES.REAUTH_REQUIRED,
            message: 'The active session belongs to a different account. Sign in again as the draft owner.',
          },
        },
      }
    }
    return { ok: true }
  }

  private async performSave(
    versionAtAttempt: number,
    snapshotContent: NoteContent,
    snapshotMetadata: AutosaveMetadata,
    operationId: string,
  ): Promise<void> {
    this.inFlight = true
    this.operationId = operationId
    this.notify()
    const wasNewNote = this.noteId === null
    const previousNoteId = this.noteId
    const baseRevisionAtAttempt = this.baseRevision
    try {
      const guard = await this.verifyActiveAccount()
      if (!guard.ok) {
        await this.handleFailure(guard.result, versionAtAttempt, snapshotContent, operationId)
        return
      }
      if (wasNewNote) {
        const result = await this.api.createNote(toCreateInput(snapshotContent, snapshotMetadata, operationId))
        await this.handleCreateResult(result, versionAtAttempt, operationId)
      } else {
        const result = await this.api.updateNote(
          previousNoteId as string,
          toUpdateInput(snapshotContent, snapshotMetadata, operationId, baseRevisionAtAttempt),
        )
        await this.handleUpdateResult(result, versionAtAttempt, operationId, previousNoteId)
      }
    } finally {
      this.inFlight = false
      // If a newer edit arrived while in flight and was successful, schedule it with a fresh op id.
      if (this.editVersion > this.ackedVersion && !this.inputLocked && this.status === 'saving' && !this.disposed) {
        this.schedule(0)
      }
      this.notify()
    }
  }

  private async handleFailure(
    result: Extract<ApiResult<unknown>, { ok: false }>,
    versionAtAttempt: number,
    snapshotContent: NoteContent,
    snapshotOperationId: string,
  ): Promise<void> {
    this.lastError = result.error
    const authFailure = isUnauthorizedResult(result)
    const { saved, operationId } = await this.persistFailureDraft(
      versionAtAttempt,
      snapshotContent,
      snapshotOperationId,
    )
    this.operationId = operationId
    this.inputLocked = true
    if (authFailure) {
      this.status = 'reauth_required'
    } else if (saved) {
      this.status = 'save_failed_draft_saved'
    } else {
      this.status = 'save_failed'
    }
    if (authFailure && !saved) {
      // Keep the recovery action visible without falsely claiming the draft is stored.
      this.status = 'reauth_required'
    }
    this.notify()
  }

  private async handleCreateResult(
    result: ApiResult<{ note: Note }>,
    versionAtAttempt: number,
    operationId: string,
  ): Promise<void> {
    if (!result.ok) {
      const snapshotContent = this.content
      await this.handleFailure(result, versionAtAttempt, snapshotContent, operationId)
      return
    }
    await this.handleAcknowledgedUpdate(versionAtAttempt, result.data.note, operationId, null)
  }

  private async handleUpdateResult(
    result: ApiResult<{
      outcome: 'updated' | 'conflict'
      note?: Note | null
      reason?: ConflictReason
      conflict_note?: Note
    }>,
    versionAtAttempt: number,
    operationId: string,
    previousNoteId: string | null,
  ): Promise<void> {
    if (!result.ok) {
      await this.handleFailure(result, versionAtAttempt, this.content, operationId)
      return
    }
    const data = result.data
    if (data.outcome === 'conflict' && data.conflict_note) {
      await this.handleConflict(
        versionAtAttempt,
        {
          reason: data.reason ?? 'revision_mismatch',
          note: data.note ?? null,
          conflict_note: data.conflict_note,
        },
        operationId,
      )
      return
    }
    if (data.outcome === 'updated' && data.note) {
      await this.handleAcknowledgedUpdate(versionAtAttempt, data.note, operationId, previousNoteId)
      return
    }
    // Defensive: an unexpected success shape must not be reported as synced.
    await this.handleFailure(
      {
        ok: false,
        status: 500,
        error: { code: 'INVALID_RESPONSE', message: 'The server response did not contain a saved note.' },
      },
      versionAtAttempt,
      this.content,
      operationId,
    )
  }

  async flush(): Promise<void> {
    this.cancelTimer()
    if (this.disposed) return
    if (this.inFlightPromise) {
      await this.inFlightPromise
      if (
        !this.disposed &&
        this.editVersion > this.ackedVersion &&
        !this.inputLocked &&
        this.api.isOnline()
      ) {
        return this.flush()
      }
      return
    }
    if (this.inputLocked) return
    if (!this.api.isOnline()) {
      await this.handleOffline()
      return
    }
    if (this.editVersion <= this.ackedVersion) return
    if (this.noteId === null && !hasVisibleContent(this.content)) {
      // Empty unsynced drafts may be discarded; never send an empty note.
      return
    }

    const versionAtAttempt = this.editVersion
    const snapshotContent = cloneContent(this.content)
    const snapshotMetadata: AutosaveMetadata = {
      ...this.metadata,
      labelIds: [...this.metadata.labelIds],
    }
    if (!this.operationId || this.draft || this.pendingDraftInMemory) {
      // Reusing a pending draft's op id keeps retries idempotent.
      this.operationId = this.draft?.operation_id ?? this.pendingDraftInMemory?.operation_id ?? this.operationId
    }
    const operationId = this.operationId ?? this.generateOperationId()
    this.operationId = operationId

    this.inFlightPromise = this.performSave(versionAtAttempt, snapshotContent, snapshotMetadata, operationId)
    await this.inFlightPromise
    this.inFlightPromise = null
  }

  async handleOffline(): Promise<void> {
    if (this.disposed) return
    this.cancelTimer()
    const hasUnsaved = this.editVersion > this.ackedVersion
    if (this.status === 'reauth_required' || this.status === 'conflict_saved') {
      this.notify()
      return
    }
    if (hasUnsaved || this.draft || this.pendingDraftInMemory) {
      const operationId = this.operationId ?? this.draft?.operation_id ?? this.pendingDraftInMemory?.operation_id ?? this.generateOperationId()
      // Preserve the pending operation_id so a resend after reconnect stays idempotent.
      const { saved } = await this.persistFailureDraft(this.editVersion, cloneContent(this.content), operationId)
      this.inputLocked = true
      this.draftSaved = saved
      // Status follows what was actually stored: never claim the draft is safe if IndexedDB failed.
      this.status = saved ? 'save_failed_draft_saved' : 'save_failed'
      this.notify()
      return
    }
    this.inputLocked = true
    this.status = 'offline_read_only'
    this.notify()
  }

  async handleOnline(): Promise<void> {
    if (this.disposed) return
    if (this.draft || this.pendingDraftInMemory || this.status === 'reauth_required' || this.status === 'conflict_saved') {
      // Never auto-send after reconnect/reauth; the caller must check revision and confirm.
      // A failed resend attempt while offline reports offline_read_only; restore the
      // accurate "draft secured" status once connectivity returns (still locked).
      if (this.api.isOnline() && this.status === 'offline_read_only') {
        this.status = this.draftSaved ? 'save_failed_draft_saved' : 'save_failed'
        this.inputLocked = true
      }
      this.notify()
      return
    }
    if (this.status === 'offline_read_only') {
      this.inputLocked = false
      this.status = this.noteId ? 'synced' : 'saving'
      this.notify()
    }
  }

  private async resolveDraft(): Promise<RecoveryDraft | null> {
    if (this.draft && this.draft.user_id === this.userId) return this.draft
    if (this.pendingDraftInMemory && this.pendingDraftInMemory.user_id === this.userId) return this.pendingDraftInMemory
    const drafts = await listRecoveryDrafts(this.userId)
    const matching = drafts.find((draft) =>
      this.noteId ? draft.note_id === this.noteId : draft.note_id === null,
    )
    if (!matching || matching.user_id !== this.userId) return null
    this.draft = matching
    this.draftSaved = true
    this.operationId = matching.operation_id
    return matching
  }

  async checkPendingDraft(): Promise<PendingDraftCheck> {
    const draft = await this.resolveDraft()
    if (!draft) return { hasDraft: false }
    if (draft.user_id !== this.userId) {
      return { hasDraft: false, reason: 'wrong_account' }
    }
    if (!this.api.isOnline()) {
      return { hasDraft: true, draft, readyToResend: false, reason: 'offline' }
    }
    const active = await this.verifyActiveAccount()
    if (!active.ok) {
      const unauthorized = isUnauthorizedResult(active.result)
      if (unauthorized) {
        this.status = 'reauth_required'
        this.inputLocked = true
        this.notify()
      }
      return {
        hasDraft: true,
        draft,
        readyToResend: false,
        reason: unauthorized ? 'reauth_required' : active.result.status === null ? 'offline' : 'error',
        error: active.result.error,
      }
    }
    if (draft.note_id === null) {
      return { hasDraft: true, draft, readyToResend: true, needsConflictCopy: false }
    }
    const result = await this.api.getNote(draft.note_id)
    if (!result.ok) {
      if (isUnauthorizedResult(result)) {
        this.status = 'reauth_required'
        this.inputLocked = true
        this.notify()
        return { hasDraft: true, draft, readyToResend: false, reason: 'reauth_required', error: result.error }
      }
      if (result.status === 404) {
        return { hasDraft: true, draft, readyToResend: false, reason: 'not_found', error: result.error }
      }
      if (result.status === null) {
        return { hasDraft: true, draft, readyToResend: false, reason: 'offline', error: result.error }
      }
      return { hasDraft: true, draft, readyToResend: false, reason: 'error', error: result.error }
    }
    const ready = result.data.note.revision === draft.base_revision
    return {
      hasDraft: true,
      draft,
      readyToResend: ready,
      needsConflictCopy: !ready,
      serverNote: result.data.note,
      ...(ready ? {} : { reason: 'revision_changed' as const }),
    }
  }

  async confirmResendDraft(options: { asConflictCopy?: boolean } = {}): Promise<ResendDraftResult> {
    if (this.disposed) return { ok: false, reason: 'error' }
    const draft = await this.resolveDraft()
    if (!draft) return { ok: false, reason: 'no_draft' }
    if (draft.user_id !== this.userId) return { ok: false, reason: 'wrong_account' }
    if (!this.api.isOnline()) {
      this.status = 'offline_read_only'
      this.notify()
      return { ok: false, reason: 'offline', state: this.getSnapshot() }
    }
    const active = await this.verifyActiveAccount()
    if (!active.ok) {
      const unauthorized = isUnauthorizedResult(active.result)
      if (unauthorized) {
        this.status = 'reauth_required'
        this.inputLocked = true
        this.notify()
        return { ok: false, reason: 'reauth_required', state: this.getSnapshot() }
      }
      return {
        ok: false,
        reason: active.result.status === null ? 'offline' : 'error',
        state: this.getSnapshot(),
      }
    }
    if (draft.note_id !== null && !options.asConflictCopy) {
      const check = await this.checkPendingDraft()
      if (!check.readyToResend) {
        return {
          ok: false,
          reason: check.reason ?? 'error',
          state: this.getSnapshot(),
          serverNote: check.serverNote ?? null,
        }
      }
    }
    if (this.inFlightPromise) await this.inFlightPromise
    this.cancelTimer()
    this.draft = draft
    this.operationId = draft.operation_id
    if (draft.note_id !== null) {
      this.noteId = draft.note_id
      this.baseRevision = draft.base_revision
    }
    this.content = cloneContent(draft.payload)
    this.editVersion += 1
    const versionAtAttempt = this.editVersion
    this.ackedVersion = Math.max(0, versionAtAttempt - 1)
    this.inputLocked = false
    this.status = 'saving'
    this.lastError = null
    this.notify()
    const snapshotContent = cloneContent(draft.payload)
    const snapshotMetadata: AutosaveMetadata = { ...this.metadata, labelIds: [...this.metadata.labelIds] }
    this.inFlightPromise = this.performSave(versionAtAttempt, snapshotContent, snapshotMetadata, draft.operation_id)
    await this.inFlightPromise
    this.inFlightPromise = null
    return { ok: true, state: this.getSnapshot() }
  }

  /** Returns a downloadable JSON recovery file; works even when IndexedDB is unavailable. */
  exportDraftJson(): string {
    const draft =
      this.draft ??
      this.pendingDraftInMemory ??
      this.buildDraft(this.operationId ?? this.generateOperationId())
    return JSON.stringify(
      {
        exported_at: this.now().toISOString(),
        note_id: draft.note_id,
        base_revision: draft.base_revision,
        user_id: this.userId,
        payload: draft.payload,
        saved_at: draft.saved_at,
      },
      null,
      2,
    )
  }

  dispose(): void {
    this.disposed = true
    this.cancelTimer()
  }
}

export interface UseNoteAutosaveOptions extends AutosaveControllerOptions {
  /** Optional external controller factory (not needed by app code). */
  onController?: (controller: AutosaveController | null) => void
}

/** React hook wrapper that manages lifecycle and browser online/offline events. */
export function useNoteAutosave(options: UseNoteAutosaveOptions) {
  const [state, setState] = useState<AutosaveViewState | null>(null)
  const [controller, setController] = useState<AutosaveController | null>(null)
  const { userId, noteId = null, baseRevision = 0, api, debounceMs, initialContent, initialMetadata, now, generateOperationId, broadcast, onController } = options

  useEffect(() => {
    const next = new AutosaveController({
      userId,
      noteId,
      baseRevision,
      initialContent,
      initialMetadata,
      api,
      debounceMs,
      now,
      generateOperationId,
      broadcast,
      onStateChange: setState,
    })
    setController(next)
    setState(next.getSnapshot())
    onController?.(next)
    const handleOnlineEvent = () => {
      void next.handleOnline()
    }
    const handleOfflineEvent = () => {
      void next.handleOffline()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnlineEvent)
      window.addEventListener('offline', handleOfflineEvent)
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnlineEvent)
        window.removeEventListener('offline', handleOfflineEvent)
      }
      onController?.(null)
      next.dispose()
      setController(null)
    }
    // Recreate only when the identity of the edited note changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, noteId, baseRevision, api])

  return {
    state,
    controller,
    setContent: (content: NoteContent) => controller?.setContent(content) ?? false,
    setMetadata: (metadata: Partial<AutosaveMetadata>) => controller?.setMetadata(metadata) ?? false,
    flush: () => controller?.flush() ?? Promise.resolve(),
    handleOnline: () => controller?.handleOnline() ?? Promise.resolve(),
    handleOffline: () => controller?.handleOffline() ?? Promise.resolve(),
    checkPendingDraft: () => controller?.checkPendingDraft() ?? Promise.resolve({ hasDraft: false }),
    confirmResendDraft: (opts?: { asConflictCopy?: boolean }) =>
      controller?.confirmResendDraft(opts) ?? Promise.resolve({ ok: false, reason: 'error' as const }),
    exportDraftJson: () => controller?.exportDraftJson() ?? null,
  }
}
