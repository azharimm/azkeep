/**
 * IndexedDB storage strictly partitioned per authenticated user.
 *
 * Every database name is `azkeep:u:<user_id>` and every write of a recovery draft
 * re-checks `user_id`. Logout deletes the database so another account on the same
 * browser can never inherit cached notes, labels, cursors, or drafts.
 * BroadcastChannel messages carry only event metadata and IDs, never note content.
 */
import { computeNoteByteSize, quotaFromTotals, type AccountQuota } from '@/shared/quota'
import {
  recoveryDraftSchema,
  type Label,
  type Note,
  type RecoveryDraft,
  type SyncResponse,
  type Tombstone,
} from '@/shared/schemas'

export const USER_DB_PREFIX = 'azkeep:u:'
export const USER_CHANNEL_PREFIX = 'azkeep:sync:'
export const AUTH_CHANNEL_NAME = 'azkeep:auth'

export const NOTES_STORE = 'notes_cache'
export const LABELS_STORE = 'labels_cache'
export const SYNC_STATE_STORE = 'sync_state'
export const DRAFT_STORE = 'recovery_drafts'

export interface SyncStateRecord {
  key: 'state'
  user_id: string
  last_seq: number
  latest_seq: number
  last_synced_at: string | null
  quota_usage: { count: number; bytes: number }
  is_complete: boolean
}

export interface UserCacheSnapshot {
  state: SyncStateRecord | null
  notes: Note[]
  labels: Label[]
  drafts: RecoveryDraft[]
}

export type CachedSyncApplyInput = Pick<
  SyncResponse,
  'cursor' | 'latest_seq' | 'require_full_resync' | 'has_more' | 'notes' | 'labels' | 'deleted_label_ids' | 'tombstones'
>

export type UserChannelMessage =
  | { type: 'notes_changed'; user_id: string; note_ids: string[]; at: string }
  | { type: 'labels_changed'; user_id: string; at: string }
  | { type: 'draft_saved'; user_id: string; note_id: string | null; at: string }
  | { type: 'draft_cleared'; user_id: string; note_id: string | null; at: string }
  | { type: 'sync_complete'; user_id: string; cursor: number; at: string }

export type AuthChannelMessage =
  | { type: 'logout'; user_id: string; at: string }
  | { type: 'session_switched'; previous_user_id: string; user_id: string; at: string }

export function assertUserId(userId: string): void {
  if (typeof userId !== 'string' || userId.trim().length === 0) {
    throw new Error('A valid user_id is required for isolated storage.')
  }
}

export function userDatabaseName(userId: string): string {
  assertUserId(userId)
  return `${USER_DB_PREFIX}${userId}`
}

export function recoveryDraftKey(draft: Pick<RecoveryDraft, 'note_id' | 'operation_id'>): string {
  return draft.note_id ?? `new:${draft.operation_id}`
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'))
  })
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'))
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'))
  })
}

function openUserDatabase(userId: string): Promise<IDBDatabase> {
  const name = userDatabaseName(userId)
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(NOTES_STORE)) {
        db.createObjectStore(NOTES_STORE, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(LABELS_STORE)) {
        db.createObjectStore(LABELS_STORE, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(SYNC_STATE_STORE)) {
        db.createObjectStore(SYNC_STATE_STORE, { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains(DRAFT_STORE)) {
        // Out-of-line key: existing note drafts are keyed by note_id, new note drafts by operation_id.
        db.createObjectStore(DRAFT_STORE)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Failed to open user database.'))
    request.onblocked = () => reject(new Error('User database is blocked by another connection.'))
  })
}

async function withTransaction<T>(
  userId: string,
  stores: string[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction, db: IDBDatabase) => Promise<T> | T,
): Promise<T> {
  const db = await openUserDatabase(userId)
  try {
    const tx = db.transaction(stores, mode)
    const done = transactionDone(tx)
    let result: T
    try {
      result = await work(tx, db)
    } catch (error) {
      try {
        tx.abort()
      } catch {
        // Transaction may already be aborted; surface the original error.
      }
      await done.catch(() => undefined)
      throw error
    }
    await done
    return result
  } finally {
    db.close()
  }
}

// ── Notes / labels cache ─────────────────────────────────────────────────────

export async function putCachedNote(userId: string, note: Note): Promise<void> {
  await putCachedNotes(userId, [note])
}

export async function putCachedNotes(userId: string, notes: readonly Note[]): Promise<void> {
  if (notes.length === 0) return
  await withTransaction(userId, [NOTES_STORE], 'readwrite', async (tx) => {
    const store = tx.objectStore(NOTES_STORE)
    for (const note of notes) store.put(note)
  })
}

export async function getCachedNote(userId: string, noteId: string): Promise<Note | null> {
  return withTransaction(userId, [NOTES_STORE], 'readonly', async (tx) => {
    const value = await requestToPromise<Note | undefined>(tx.objectStore(NOTES_STORE).get(noteId))
    return value ?? null
  })
}

export async function getCachedNotes(userId: string): Promise<Note[]> {
  const notes = await withTransaction(userId, [NOTES_STORE], 'readonly', async (tx) => {
    return requestToPromise<Note[]>(tx.objectStore(NOTES_STORE).getAll())
  })
  return sortNotesForDisplay(notes)
}

/** Pinned first, then newest updated_at; ties break by id for deterministic UI. */
export function sortNotesForDisplay(notes: readonly Note[]): Note[] {
  return [...notes].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    if (a.updated_at !== b.updated_at) return a.updated_at < b.updated_at ? 1 : -1
    return a.id.localeCompare(b.id)
  })
}

export async function deleteCachedNotes(userId: string, noteIds: readonly string[]): Promise<void> {
  if (noteIds.length === 0) return
  await withTransaction(userId, [NOTES_STORE], 'readwrite', async (tx) => {
    const store = tx.objectStore(NOTES_STORE)
    for (const id of noteIds) store.delete(id)
  })
}

export async function replaceNotesCache(userId: string, notes: readonly Note[]): Promise<void> {
  await withTransaction(userId, [NOTES_STORE], 'readwrite', async (tx) => {
    const store = tx.objectStore(NOTES_STORE)
    store.clear()
    for (const note of notes) store.put(note)
  })
}

export async function replaceLabelsCache(userId: string, labels: readonly Label[]): Promise<void> {
  await withTransaction(userId, [LABELS_STORE], 'readwrite', async (tx) => {
    const store = tx.objectStore(LABELS_STORE)
    store.clear()
    for (const label of labels) store.put(label)
  })
}

export async function getCachedLabels(userId: string): Promise<Label[]> {
  return withTransaction(userId, [LABELS_STORE], 'readonly', async (tx) => {
    const labels = await requestToPromise<Label[]>(tx.objectStore(LABELS_STORE).getAll())
    return [...labels].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id))
  })
}

export async function putCachedLabel(userId: string, label: Label): Promise<void> {
  await withTransaction(userId, [LABELS_STORE], 'readwrite', async (tx) => {
    tx.objectStore(LABELS_STORE).put(label)
  })
}

export async function deleteCachedLabel(userId: string, labelId: string): Promise<void> {
  await withTransaction(userId, [NOTES_STORE, LABELS_STORE], 'readwrite', async (tx) => {
    tx.objectStore(LABELS_STORE).delete(labelId)
    await stripLabelIdsFromNotes(tx, new Set([labelId]))
  })
}

async function stripLabelIdsFromNotes(tx: IDBTransaction, removedLabelIds: Set<string>): Promise<void> {
  if (removedLabelIds.size === 0) return
  const store = tx.objectStore(NOTES_STORE)
  const notes = await requestToPromise<Note[]>(store.getAll())
  for (const note of notes) {
    if (!note.labelIds.some((labelId) => removedLabelIds.has(labelId))) continue
    const filtered = note.labelIds.filter((labelId) => !removedLabelIds.has(labelId))
    store.put({ ...note, labelIds: filtered })
  }
}

// ── Recovery drafts ──────────────────────────────────────────────────────────

/**
 * Persists a recovery draft only after its IndexedDB transaction commits.
 * Rejects cross-account drafts and invalid payloads before touching storage.
 */
export async function saveRecoveryDraft(userId: string, draft: RecoveryDraft): Promise<RecoveryDraft> {
  assertUserId(userId)
  const parsed = recoveryDraftSchema.parse(draft)
  if (parsed.user_id !== userId) {
    throw new Error('CROSS_ACCOUNT_DRAFT: draft owner does not match the active user.')
  }
  await withTransaction(userId, [DRAFT_STORE], 'readwrite', async (tx) => {
    tx.objectStore(DRAFT_STORE).put(parsed, recoveryDraftKey(parsed))
  })
  return parsed
}

export async function getRecoveryDraft(
  userId: string,
  key: { note_id: string | null; operation_id: string },
): Promise<RecoveryDraft | null> {
  const draft = await withTransaction(userId, [DRAFT_STORE], 'readonly', async (tx) => {
    const value = await requestToPromise<RecoveryDraft | undefined>(
      tx.objectStore(DRAFT_STORE).get(recoveryDraftKey({ note_id: key.note_id, operation_id: key.operation_id })),
    )
    return value ?? null
  })
  if (!draft) return null
  const parsed = recoveryDraftSchema.safeParse(draft)
  if (!parsed.success || parsed.data.user_id !== userId) return null
  return parsed.data
}

export async function listRecoveryDrafts(userId: string): Promise<RecoveryDraft[]> {
  const values = await withTransaction(userId, [DRAFT_STORE], 'readonly', async (tx) => {
    return requestToPromise<unknown[]>(tx.objectStore(DRAFT_STORE).getAll())
  })
  const drafts: RecoveryDraft[] = []
  for (const value of values) {
    const parsed = recoveryDraftSchema.safeParse(value)
    // Defense in depth: even a corrupted foreign draft is never returned for this user.
    if (parsed.success && parsed.data.user_id === userId) drafts.push(parsed.data)
  }
  return drafts.sort((a, b) => (a.saved_at < b.saved_at ? 1 : a.saved_at > b.saved_at ? -1 : 0))
}

export async function deleteRecoveryDraft(
  userId: string,
  key: { note_id: string | null; operation_id: string },
): Promise<void> {
  await withTransaction(userId, [DRAFT_STORE], 'readwrite', async (tx) => {
    tx.objectStore(DRAFT_STORE).delete(recoveryDraftKey({ note_id: key.note_id, operation_id: key.operation_id }))
  })
}

export async function clearRecoveryDrafts(userId: string): Promise<void> {
  await withTransaction(userId, [DRAFT_STORE], 'readwrite', async (tx) => {
    tx.objectStore(DRAFT_STORE).clear()
  })
}

/**
 * Counts recovery drafts across every per-user cache on this device.
 * Used by the PWA update guard so a worker update never activates while any
 * account on the device still has an active recovery draft. Falls back to the
 * supplied user IDs when IndexedDB.databases() is unavailable.
 */
export async function countRecoveryDraftsAcrossUsers(
  extraUserIds: readonly string[] = [],
): Promise<{ users: number; drafts: number }> {
  const factory = indexedDB as IDBFactory & {
    databases?: () => Promise<Array<{ name?: string }>>
  }
  const userIds = new Set<string>()
  let listed = false
  if (typeof factory.databases === 'function') {
    try {
      const databases = await factory.databases()
      for (const database of databases) {
        if (database.name && database.name.startsWith(USER_DB_PREFIX)) {
          userIds.add(database.name.slice(USER_DB_PREFIX.length))
        }
      }
      listed = true
    } catch {
      listed = false
    }
  }
  if (!listed) {
    for (const userId of extraUserIds) {
      if (typeof userId === 'string' && userId.trim()) userIds.add(userId)
    }
  }

  let users = 0
  let drafts = 0
  for (const userId of userIds) {
    try {
      const found = await listRecoveryDrafts(userId)
      if (found.length > 0) {
        users += 1
        drafts += found.length
      }
    } catch {
      // Missing or blocked databases cannot hold a readable draft for this guard.
    }
  }
  return { users, drafts }
}

export async function hasPendingRecoveryDrafts(
  extraUserIds: readonly string[] = [],
): Promise<boolean> {
  const result = await countRecoveryDraftsAcrossUsers(extraUserIds)
  return result.drafts > 0
}

// ── Sync state & atomic sync application ─────────────────────────────────────

export async function getSyncState(userId: string): Promise<SyncStateRecord | null> {
  const value = await withTransaction(userId, [SYNC_STATE_STORE], 'readonly', async (tx) => {
    const state = await requestToPromise<SyncStateRecord | undefined>(tx.objectStore(SYNC_STATE_STORE).get('state'))
    return state ?? null
  })
  if (!value || value.user_id !== userId) return null
  return value
}

export async function saveSyncState(userId: string, state: Omit<SyncStateRecord, 'key' | 'user_id'>): Promise<SyncStateRecord> {
  const record: SyncStateRecord = { key: 'state', user_id: userId, ...state }
  await withTransaction(userId, [SYNC_STATE_STORE], 'readwrite', async (tx) => {
    tx.objectStore(SYNC_STATE_STORE).put(record)
  })
  return record
}

/**
 * Applies one sync page and advances the cursor inside a single transaction so a
 * crash can never advance `last_seq` without also storing the page's notes.
 */
export async function applySyncPageToCache(
  userId: string,
  response: CachedSyncApplyInput,
  syncedAt: string = new Date().toISOString(),
): Promise<SyncStateRecord> {
  return withTransaction(
    userId,
    [NOTES_STORE, LABELS_STORE, SYNC_STATE_STORE],
    'readwrite',
    async (tx) => {
      const notesStore = tx.objectStore(NOTES_STORE)
      const labelsStore = tx.objectStore(LABELS_STORE)
      const stateStore = tx.objectStore(SYNC_STATE_STORE)
      const previous = await requestToPromise<SyncStateRecord | undefined>(stateStore.get('state'))
      const previousOwned = previous && previous.user_id === userId ? previous : null

      if (response.require_full_resync) {
        notesStore.clear()
        labelsStore.clear()
      }

      for (const note of response.notes) notesStore.put(note)
      for (const label of response.labels) labelsStore.put(label)

      const removedLabelIds = new Set<string>(response.deleted_label_ids)
      for (const tombstone of response.tombstones as Tombstone[]) {
        if (tombstone.entity_type === 'note') {
          notesStore.delete(tombstone.entity_id)
        } else if (tombstone.entity_type === 'label') {
          removedLabelIds.add(tombstone.entity_id)
          labelsStore.delete(tombstone.entity_id)
        }
      }
      for (const labelId of removedLabelIds) labelsStore.delete(labelId)

      if (!response.require_full_resync) {
        await stripLabelIdsFromNotes(tx, removedLabelIds)
      }

      const noteDataChanged =
        response.require_full_resync ||
        response.notes.length > 0 ||
        response.tombstones.some((tombstone) => tombstone.entity_type === 'note') ||
        removedLabelIds.size > 0
      let quota: AccountQuota
      if (!noteDataChanged && previousOwned) {
        // Warm empty delta: reuse the stored totals instead of reading every
        // note (up to ~20 MiB) back out of IndexedDB on each sync.
        quota = quotaFromTotals(
          previousOwned.quota_usage.count,
          previousOwned.quota_usage.bytes,
        )
      } else {
        const allNotes = await requestToPromise<Note[]>(notesStore.getAll())
        quota = quotaFromTotals(
          allNotes.length,
          allNotes.reduce((total, note) => total + computeNoteByteSize(note), 0),
        )
      }
      const record: SyncStateRecord = {
        key: 'state',
        user_id: userId,
        last_seq: response.cursor,
        latest_seq: response.latest_seq,
        last_synced_at: syncedAt,
        quota_usage: { count: quota.noteCount, bytes: quota.bytes },
        is_complete: (previousOwned?.is_complete ?? false) || !response.has_more,
      }
      stateStore.put(record)
      return record
    },
  )
}

export async function readUserCache(userId: string): Promise<UserCacheSnapshot> {
  return withTransaction(userId, [NOTES_STORE, LABELS_STORE, SYNC_STATE_STORE, DRAFT_STORE], 'readonly', async (tx) => {
    const state = await requestToPromise<SyncStateRecord | undefined>(tx.objectStore(SYNC_STATE_STORE).get('state'))
    const notes = await requestToPromise<Note[]>(tx.objectStore(NOTES_STORE).getAll())
    const labels = await requestToPromise<Label[]>(tx.objectStore(LABELS_STORE).getAll())
    const rawDrafts = await requestToPromise<unknown[]>(tx.objectStore(DRAFT_STORE).getAll())
    const drafts: RecoveryDraft[] = []
    for (const raw of rawDrafts) {
      const parsed = recoveryDraftSchema.safeParse(raw)
      if (parsed.success && parsed.data.user_id === userId) drafts.push(parsed.data)
    }
    return {
      state: state && state.user_id === userId ? state : null,
      notes: sortNotesForDisplay(notes),
      labels: [...labels].sort(
        (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id),
      ),
      drafts,
    }
  })
}

// ── Database lifecycle ───────────────────────────────────────────────────────

export async function deleteUserDatabase(userId: string): Promise<void> {
  assertUserId(userId)
  const name = userDatabaseName(userId)
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('Failed to delete user database.'))
    request.onblocked = () => reject(new Error(`Deletion of ${name} is blocked by an open connection.`))
  })
}

export async function clearUserCache(userId: string): Promise<void> {
  await withTransaction(userId, [NOTES_STORE, LABELS_STORE, SYNC_STATE_STORE, DRAFT_STORE], 'readwrite', async (tx) => {
    tx.objectStore(NOTES_STORE).clear()
    tx.objectStore(LABELS_STORE).clear()
    tx.objectStore(SYNC_STATE_STORE).clear()
    tx.objectStore(DRAFT_STORE).clear()
  })
}

// ── BroadcastChannel helpers (metadata only; never note content) ─────────────

function makeChannel(name: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  try {
    return new BroadcastChannel(name)
  } catch {
    return null
  }
}

export function openUserChannel(
  userId: string,
  onMessage: (message: UserChannelMessage) => void,
): { post: (message: UserChannelMessage) => void; close: () => void } {
  assertUserId(userId)
  const channel = makeChannel(`${USER_CHANNEL_PREFIX}${userId}`)
  if (!channel) {
    return { post: () => undefined, close: () => undefined }
  }
  channel.onmessage = (event: MessageEvent<unknown>) => {
    const data = event.data as Partial<UserChannelMessage> | null
    if (!data || typeof data !== 'object') return
    if (data.user_id !== userId) return
    onMessage(data as UserChannelMessage)
  }
  return {
    post(message) {
      if (message.user_id !== userId) {
        throw new Error('CROSS_ACCOUNT_CHANNEL: refusing to post another user event.')
      }
      channel.postMessage(message)
    },
    close() {
      channel.close()
    },
  }
}

export function broadcastUserEvent(message: UserChannelMessage): void {
  const channel = makeChannel(`${USER_CHANNEL_PREFIX}${message.user_id}`)
  if (!channel) return
  channel.postMessage(message)
  // Closing immediately can drop the queued message; release shortly after delivery.
  setTimeout(() => {
    try {
      channel.close()
    } catch {
      // Channel already closed.
    }
  }, 250)
}

export function openAuthChannel(
  onMessage: (message: AuthChannelMessage) => void,
): { post: (message: AuthChannelMessage) => void; close: () => void } {
  const channel = makeChannel(AUTH_CHANNEL_NAME)
  if (!channel) {
    return { post: () => undefined, close: () => undefined }
  }
  channel.onmessage = (event: MessageEvent<unknown>) => {
    const data = event.data as Partial<AuthChannelMessage> | null
    if (!data || typeof data !== 'object') return
    if (data.type !== 'logout' && data.type !== 'session_switched') return
    onMessage(data as AuthChannelMessage)
  }
  return {
    post(message) {
      channel.postMessage(message)
    },
    close() {
      channel.close()
    },
  }
}

export function broadcastAuthEvent(message: AuthChannelMessage): void {
  const channel = makeChannel(AUTH_CHANNEL_NAME)
  if (!channel) return
  channel.postMessage(message)
  setTimeout(() => {
    try {
      channel.close()
    } catch {
      // Channel already closed.
    }
  }, 250)
}
