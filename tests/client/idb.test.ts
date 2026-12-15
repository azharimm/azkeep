import 'fake-indexeddb/auto'
import { afterEach, describe, expect, test } from 'bun:test'
import type { Label, Note, RecoveryDraft } from '@/shared/schemas'
import {
  DRAFT_STORE,
  LABELS_STORE,
  NOTES_STORE,
  SYNC_STATE_STORE,
  applySyncPageToCache,
  clearRecoveryDrafts,
  clearUserCache,
  deleteRecoveryDraft,
  deleteUserDatabase,
  getCachedLabels,
  getCachedNote,
  getCachedNotes,
  getRecoveryDraft,
  getSyncState,
  listRecoveryDrafts,
  putCachedLabel,
  putCachedNote,
  readUserCache,
  saveRecoveryDraft,
  saveSyncState,
  userDatabaseName,
  type UserChannelMessage,
  openUserChannel,
  broadcastUserEvent,
} from '@/client/lib/idb'

const createdUsers = new Set<string>()

function newUser(): string {
  const id = crypto.randomUUID()
  createdUsers.add(id)
  return id
}

afterEach(async () => {
  for (const id of createdUsers) {
    await deleteUserDatabase(id)
  }
  createdUsers.clear()
})

function makeTextNote(overrides: Partial<Extract<Note, { type: 'text' }>> & { id?: string } = {}): Note {
  const now = '2026-12-15T10:00:00.000Z'
  return {
    id: overrides.id ?? crypto.randomUUID(),
    type: 'text',
    title: 'Catatan',
    body: 'Isi',
    color: 'default',
    pinned: false,
    labelIds: [],
    revision: 1,
    archived_at: null,
    deleted_at: null,
    conflict_of_id: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

function makeLabel(overrides: Partial<Label> = {}): Label {
  const now = '2026-12-15T10:00:00.000Z'
  return {
    id: overrides.id ?? crypto.randomUUID(),
    name: 'Label',
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

function makeDraft(userId: string, overrides: Partial<RecoveryDraft> = {}): RecoveryDraft {
  return {
    user_id: userId,
    note_id: null,
    base_revision: 0,
    operation_id: crypto.randomUUID(),
    payload: { type: 'text', title: 'Draf', body: 'Belum terkirim' },
    saved_at: '2026-12-15T10:00:00.000Z',
    ...overrides,
  }
}

function keyRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

describe('IndexedDB per-user isolation', () => {
  test('each user gets a separate database named by user_id and deletions never touch other users', async () => {
    const userA = newUser()
    const userB = newUser()
    expect(userDatabaseName(userA)).toBe(`azkeep:u:${userA}`)
    expect(userDatabaseName(userA)).not.toBe(userDatabaseName(userB))
    expect(() => userDatabaseName('')).toThrow()

    const noteA = makeTextNote({ title: 'Milik A', body: 'Rahasia A' })
    const noteB = makeTextNote({ title: 'Milik B', body: 'Rahasia B' })
    await putCachedNote(userA, noteA)
    await putCachedNote(userB, noteB)
    await saveRecoveryDraft(userA, makeDraft(userA, { note_id: noteA.id }))
    await saveRecoveryDraft(userB, makeDraft(userB, { note_id: noteB.id }))

    expect((await getCachedNotes(userA)).map((n) => n.id)).toEqual([noteA.id])
    expect((await getCachedNotes(userB)).map((n) => n.id)).toEqual([noteB.id])
    expect(await getCachedNote(userA, noteB.id)).toBeNull()

    // Drafts stored under user A cannot be fetched or listed as user B.
    expect(await listRecoveryDrafts(userA)).toHaveLength(1)
    expect(await listRecoveryDrafts(userB)).toHaveLength(1)
    expect((await listRecoveryDrafts(userB))[0]?.user_id).toBe(userB)

    // Delete only A's database (logout) and re-open B: B is intact.
    await deleteUserDatabase(userA)
    expect(await getCachedNotes(userA)).toEqual([])
    expect(await listRecoveryDrafts(userA)).toEqual([])
    expect((await getCachedNotes(userB)).map((n) => n.title)).toEqual(['Milik B'])
    expect((await listRecoveryDrafts(userB))[0]?.user_id).toBe(userB)
  })

  test('draft API rejects cross-account owner mismatches and ignores corrupted foreign records', async () => {
    const userA = newUser()
    const userB = newUser()
    const forged = makeDraft(userB)
    await expect(saveRecoveryDraft(userA, forged)).rejects.toThrow('CROSS_ACCOUNT_DRAFT')

    const valid = await saveRecoveryDraft(userA, makeDraft(userA, { operation_id: forged.operation_id }))
    expect(valid.user_id).toBe(userA)
    expect((await getRecoveryDraft(userA, { note_id: null, operation_id: forged.operation_id }))?.operation_id).toBe(forged.operation_id)

    // Simulate a corrupted/migrated record owned by B physically stored inside A's database.
    const raw = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(userDatabaseName(userA), 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const tx = raw.transaction([DRAFT_STORE], 'readwrite')
      const store = tx.objectStore(DRAFT_STORE)
      store.put(makeDraft(userB, { note_id: crypto.randomUUID(), operation_id: crypto.randomUUID() }), 'foreign-key')
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
    } finally {
      raw.close()
    }
    const listed = await listRecoveryDrafts(userA)
    expect(listed).toHaveLength(1)
    expect(listed[0]?.user_id).toBe(userA)
    // Requesting the key of the foreign draft returns null rather than exposing it.
    const snapshot = await readUserCache(userA)
    expect(snapshot.drafts.every((draft) => draft.user_id === userA)).toBe(true)
    // Invalid schema rejects before touching storage.
    await expect(
      saveRecoveryDraft(userA, { ...makeDraft(userA), saved_at: 'yesterday' } as unknown as RecoveryDraft),
    ).rejects.toThrow()
  })

  test('drafts can be retrieved, deleted by key, and cleared atomically', async () => {
    const user = newUser()
    const draftA = makeDraft(user, { note_id: crypto.randomUUID(), operation_id: crypto.randomUUID() })
    const draftB = makeDraft(user, { note_id: null, operation_id: crypto.randomUUID() })
    await saveRecoveryDraft(user, draftA)
    await saveRecoveryDraft(user, draftB)
    expect(await listRecoveryDrafts(user)).toHaveLength(2)
    await deleteRecoveryDraft(user, { note_id: draftA.note_id, operation_id: draftA.operation_id })
    expect(await getRecoveryDraft(user, { note_id: draftA.note_id, operation_id: draftA.operation_id })).toBeNull()
    expect(await getRecoveryDraft(user, { note_id: null, operation_id: draftB.operation_id })).not.toBeNull()
    await clearRecoveryDrafts(user)
    expect(await listRecoveryDrafts(user)).toEqual([])
    expect((await readUserCache(user)).drafts).toEqual([])
  })

  test('clearUserCache wipes notes, labels, state, and drafts for that user only', async () => {
    const userA = newUser()
    const userB = newUser()
    const noteA = makeTextNote()
    const noteB = makeTextNote()
    await putCachedNote(userA, noteA)
    await putCachedNote(userB, noteB)
    await saveRecoveryDraft(userA, makeDraft(userA, { note_id: noteA.id }))
    await saveSyncState(userA, {
      last_seq: 3,
      latest_seq: 3,
      last_synced_at: '2026-12-15T10:00:00.000Z',
      quota_usage: { count: 1, bytes: 10 },
      is_complete: true,
    })
    await clearUserCache(userA)
    expect(await getCachedNotes(userA)).toEqual([])
    expect(await listRecoveryDrafts(userA)).toEqual([])
    expect(await getSyncState(userA)).toBeNull()
    expect((await getCachedNotes(userB)).map((n) => n.id)).toEqual([noteB.id])
  })
})

describe('IDB stores and sync application', () => {
  test('stores exist with the required names and keys live under azkeep:u:<user_id>', async () => {
    const user = newUser()
    const note = makeTextNote()
    await putCachedNote(user, note)
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(userDatabaseName(user), 1)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      expect([...db.objectStoreNames].sort()).toEqual([LABELS_STORE, DRAFT_STORE, NOTES_STORE, SYNC_STATE_STORE].sort())
      const tx = db.transaction([NOTES_STORE, SYNC_STATE_STORE], 'readonly')
      expect((await keyRequest(tx.objectStore(NOTES_STORE).get(note.id))) as Note).toMatchObject({ id: note.id, title: 'Catatan' })
    } finally {
      db.close()
    }
    const saved = await saveSyncState(user, {
      last_seq: 4,
      latest_seq: 4,
      last_synced_at: '2026-12-15T10:00:00.000Z',
      quota_usage: { count: 1, bytes: 25 },
      is_complete: true,
    })
    expect(saved.key).toBe('state')
    expect(await getSyncState(user)).toMatchObject({ key: 'state', user_id: user, last_seq: 4 })
  })

  test('incremental apply upserts notes/labels, removes tombstones, strips deleted labels, and advances cursor', async () => {
    const user = newUser()
    const labelA = makeLabel({ name: 'A' })
    const labelB = makeLabel({ name: 'B' })
    const keep = makeTextNote({ labelIds: [labelA.id, labelB.id] })
    const remove = makeTextNote({ title: 'Dihapus', labelIds: [labelA.id] })

    const firstState = await applySyncPageToCache(
      user,
      {
        cursor: 2,
        latest_seq: 5,
        require_full_resync: false,
        has_more: true,
        notes: [keep, remove],
        labels: [labelA, labelB],
        deleted_label_ids: [],
        tombstones: [],
      },
      '2026-12-15T10:00:00.000Z',
    )
    expect(firstState).toMatchObject({ last_seq: 2, latest_seq: 5, is_complete: false })
    expect((await getCachedNotes(user)).map((n) => n.id).sort()).toEqual([keep.id, remove.id].sort())
    expect((await getCachedLabels(user)).map((l) => l.id).sort()).toEqual([labelA.id, labelB.id].sort())

    const updatedKeep = { ...keep, title: 'Diperbarui', revision: 2, labelIds: [labelA.id] } as Note
    const secondState = await applySyncPageToCache(
      user,
      {
        cursor: 5,
        latest_seq: 5,
        require_full_resync: false,
        has_more: false,
        notes: [updatedKeep],
        labels: [labelA],
        deleted_label_ids: [labelB.id],
        tombstones: [
          { entity_type: 'note', entity_id: remove.id, seq: 4, deleted_at: '2026-12-15T09:00:00.000Z' },
          { entity_type: 'label', entity_id: labelB.id, seq: 4, deleted_at: '2026-12-15T09:00:00.000Z' },
        ],
      },
      '2026-12-15T10:05:00.000Z',
    )
    expect(secondState.last_seq).toBe(5)
    expect(secondState.is_complete).toBe(true)
    expect(secondState.last_synced_at).toBe('2026-12-15T10:05:00.000Z')
    expect((await getCachedNotes(user)).map((n) => n.id)).toEqual([keep.id])
    const cachedKeep = (await getCachedNote(user, keep.id)) as Extract<Note, { type: 'text' }>
    expect(cachedKeep).toMatchObject({ title: 'Diperbarui', revision: 2, labelIds: [labelA.id] })
    expect((await getCachedLabels(user)).map((l) => l.id)).toEqual([labelA.id])
    expect(secondState.quota_usage.count).toBe(1)
    expect(secondState.quota_usage.bytes).toBeGreaterThan(0)
  })

  test('full resync replaces stale cache, drops absent notes, and marks cache complete', async () => {
    const user = newUser()
    const stale = makeTextNote({ title: 'Hilang di server' })
    const oldLabel = makeLabel({ name: 'Lama' })
    const fresh = makeTextNote({ title: 'Ada di server' })
    const freshLabel = makeLabel({ name: 'Baru' })
    await applySyncPageToCache(user, {
      cursor: 1,
      latest_seq: 1,
      require_full_resync: false,
      has_more: true,
      notes: [stale],
      labels: [oldLabel],
      deleted_label_ids: [],
      tombstones: [],
    })
    await saveSyncState(user, {
      last_seq: 1,
      latest_seq: 1,
      last_synced_at: '2026-12-15T10:00:00.000Z',
      quota_usage: { count: 1, bytes: 10 },
      is_complete: false,
    })
    const state = await applySyncPageToCache(user, {
      cursor: 9,
      latest_seq: 9,
      require_full_resync: true,
      has_more: false,
      notes: [fresh],
      labels: [freshLabel],
      deleted_label_ids: [],
      tombstones: [],
    })
    expect(state).toMatchObject({ last_seq: 9, latest_seq: 9, is_complete: true })
    expect((await getCachedNotes(user)).map((n) => n.id)).toEqual([fresh.id])
    expect((await getCachedLabels(user)).map((l) => l.id)).toEqual([freshLabel.id])
    expect(await getCachedNote(user, stale.id)).toBeNull()
  })

  test('a previously complete cache stays complete across page boundaries and state is user-bound', async () => {
    const user = newUser()
    const other = newUser()
    await applySyncPageToCache(user, {
      cursor: 1,
      latest_seq: 1,
      require_full_resync: false,
      has_more: false,
      notes: [],
      labels: [],
      deleted_label_ids: [],
      tombstones: [],
    })
    // A second call that says has_more true after a completed sync should not downgrade completion.
    const state = await applySyncPageToCache(user, {
      cursor: 2,
      latest_seq: 3,
      require_full_resync: false,
      has_more: true,
      notes: [],
      labels: [],
      deleted_label_ids: [],
      tombstones: [],
    })
    expect(state.is_complete).toBe(true)
    expect(await getSyncState(other)).toBeNull()
    // putCachedLabel / getCachedLabels ordering is case-insensitive by name.
    await putCachedLabel(user, makeLabel({ name: 'zeta' }))
    await putCachedLabel(user, makeLabel({ name: 'Alpha' }))
    expect((await getCachedLabels(user)).map((l) => l.name)).toEqual(['Alpha', 'zeta'])
  })
})

describe('BroadcastChannel events carry metadata only and are user-scoped', () => {
  test('same-user events are delivered and foreign-user events are ignored', async () => {
    const userA = newUser()
    const userB = newUser()
    const receivedA: UserChannelMessage[] = []
    const receivedB: UserChannelMessage[] = []
    const channelA = openUserChannel(userA, (message) => receivedA.push(message))
    const channelB = openUserChannel(userB, (message) => receivedB.push(message))
    try {
      broadcastUserEvent({ type: 'notes_changed', user_id: userA, note_ids: [crypto.randomUUID()], at: '2026-12-15T10:00:00.000Z' })
      channelA.post({ type: 'draft_saved', user_id: userA, note_id: null, at: '2026-12-15T10:00:01.000Z' })
      await new Promise((resolve) => setTimeout(resolve, 30))
      // Channel objects do not deliver to themselves in the standard API; broadcastUserEvent uses a separate sender.
      expect(receivedA.some((message) => message.type === 'notes_changed' && message.user_id === userA)).toBe(true)
      expect(receivedB).toEqual([])
      expect(() => channelA.post({ type: 'draft_saved', user_id: userB, note_id: null, at: '2026-12-15T10:00:02.000Z' })).toThrow('CROSS_ACCOUNT_CHANNEL')
    } finally {
      channelA.close()
      channelB.close()
    }
  })
})
