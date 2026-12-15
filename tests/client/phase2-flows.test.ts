import 'fake-indexeddb/auto'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { CLIENT_ERROR_CODES } from '@/shared/constants'
import type { Note, NoteContent, RecoveryDraft } from '@/shared/schemas'
import { ApiClient } from '@/client/lib/api'
import { AutosaveController } from '@/client/lib/autosave'
import {
  addChecklistItem,
  moveChecklistItem,
  toggleChecklistItem,
  updateChecklistItemText,
} from '@/client/lib/checklist'
import {
  clearResolvedConflictIds,
  markConflictResolved,
  readResolvedConflictIds,
} from '@/client/lib/conflict-resolution'
import { draftJsonText } from '@/client/lib/download'
import {
  deleteRecoveryDraft,
  deleteUserDatabase,
  getCachedLabels,
  getCachedNote,
  getCachedNotes,
  listRecoveryDrafts,
  putCachedNote,
  readUserCache,
  saveRecoveryDraft,
} from '@/client/lib/idb'
import {
  filterNotes,
  findConflictPair,
  findDraftForNote,
  findPendingDrafts,
  groupNotes,
} from '@/client/lib/notes-view'
import {
  draftBelongsToActiveUser,
  logoutAndClearAccount,
  reconcileAuthenticatedUser,
} from '@/client/lib/session'
import { loadOfflineCache, syncUserNotes } from '@/client/lib/sync'
import { CookieJar, TEST_ORIGIN, createTestHarness, type TestHarness } from '../helpers/harness'

let h: TestHarness
const createdUsers = new Set<string>()
const linkedUsers = new Set<string>()
const originalWindow = (globalThis as { window?: unknown }).window
const localStore = new Map<string, string>()

beforeAll(async () => {
  h = await createTestHarness()
  ;(globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => localStore.get(key) ?? null,
      setItem: (key: string, value: string) => {
        localStore.set(key, String(value))
      },
      removeItem: (key: string) => {
        localStore.delete(key)
      },
      clear: () => localStore.clear(),
    },
  }
})
afterAll(async () => {
  ;(globalThis as { window?: unknown }).window = originalWindow
  await h.close()
})

afterEach(async () => {
  for (const id of createdUsers) {
    await deleteUserDatabase(id).catch(() => undefined)
  }
  for (const id of linkedUsers) {
    clearResolvedConflictIds(id)
  }
  createdUsers.clear()
  linkedUsers.clear()
  localStore.clear()
})

function createBrowserApi(jar: CookieJar, onlineRef: { value: boolean }) {
  const state = {
    calls: [] as Array<{ method: string; path: string }>,
  }
  const api = new ApiClient({
    getCsrfToken: () => jar.get('azkeep_csrf'),
    isOnline: () => onlineRef.value,
    timeoutMs: 5_000,
    fetchImpl: async (input, init) => {
      state.calls.push({ method: init?.method ?? 'GET', path: String(input) })
      if (!onlineRef.value) throw new TypeError('Failed to fetch')
      const path =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? `${input.pathname}${input.search}`
            : input.url
      const headers = new Headers(init?.headers)
      headers.set('origin', TEST_ORIGIN)
      return h.rawFetch(path.startsWith('http') ? path : `${TEST_ORIGIN}${path}`, {
        method: init?.method,
        headers,
        body: init?.body as BodyInit | undefined,
        jar,
      })
    },
  })
  return { api, state }
}

async function loginAs(sub: string, track = true) {
  const jar = new CookieJar()
  const { user } = await h.login({ sub, email: `${sub}@example.test`, name: sub }, jar)
  if (track) {
    createdUsers.add(user.id)
    linkedUsers.add(user.id)
  }
  const online = { value: true }
  const browser = createBrowserApi(jar, online)
  return { jar, user, browser, online }
}

function textContent(title: string, body: string): NoteContent {
  return { type: 'text' as const, title, body }
}

describe('F09 workspace metadata: pin, color, label assign/create/delete, archive/unarchive', () => {
  test('pin/color/labels persist through API and cache; archived notes hide in browse but appear in search', async () => {
    const { jar, user, browser } = await loginAs('phase2-metadata')
    const note = await h.createNote(jar, { title: 'Rencana kopi', body: 'Isi rencana' })
    await syncUserNotes(user.id, browser.api)

    const labelResult = await browser.api.createLabel({
      operation_id: crypto.randomUUID(),
      name: 'Penting',
    })
    expect(labelResult.ok).toBe(true)
    if (!labelResult.ok) return
    const label = labelResult.data.label
    expect(label.name).toBe('Penting')

    const updated = await browser.api.updateNote(note.id, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      color: 'sage',
      pinned: true,
      labelIds: [label.id],
    })
    expect(updated.ok).toBe(true)
    if (updated.ok) {
      expect(updated.data.outcome).toBe('updated')
      if (updated.data.outcome === 'updated') {
        expect(updated.data.note).toMatchObject({
          color: 'sage',
          pinned: true,
          labelIds: [label.id],
          revision: 2,
        })
      }
    }
    await syncUserNotes(user.id, browser.api)
    const cachedLabels = await getCachedLabels(user.id)
    expect(cachedLabels.map((entry) => entry.id)).toEqual([label.id])
    const cachedNotes = await getCachedNotes(user.id)
    expect(cachedNotes[0]).toMatchObject({ id: note.id, pinned: true, color: 'sage', labelIds: [label.id] })

    // Label chip filters; pinned goes to the Pinned group.
    const byLabel = groupNotes(cachedNotes, { labelId: label.id })
    expect(byLabel.pinned.map((n) => n.id)).toEqual([note.id])
    expect(byLabel.others).toEqual([])
    expect(groupNotes(cachedNotes, { labelId: crypto.randomUUID() }).pinned).toEqual([])

    // Archive hides the note in browse, but search still finds it.
    const archived = await browser.api.mutateNoteLifecycle(note.id, 'archive', {
      operation_id: crypto.randomUUID(),
      base_revision: 2,
    })
    expect(archived.ok).toBe(true)
    if (!archived.ok) return
    expect(archived.data.note.archived_at).toBeTruthy()
    expect(archived.data.note.revision).toBe(3)
    await syncUserNotes(user.id, browser.api)
    const afterArchive = await getCachedNotes(user.id)
    expect(filterNotes(afterArchive)).toEqual([])
    const searchResults = filterNotes(afterArchive, { query: 'kopi' })
    expect(searchResults.map((n) => n.id)).toEqual([note.id])
    expect(searchResults[0]?.archived_at).toBeTruthy()

    // Unarchive brings it back to browse.
    const unarchived = await browser.api.mutateNoteLifecycle(note.id, 'unarchive', {
      operation_id: crypto.randomUUID(),
      base_revision: 3,
    })
    expect(unarchived.ok).toBe(true)
    if (unarchived.ok) {
      expect(unarchived.data.note.archived_at).toBeNull()
      expect(unarchived.data.note.revision).toBe(4)
    }
    await syncUserNotes(user.id, browser.api)
    expect(filterNotes(await getCachedNotes(user.id)).map((n) => n.id)).toEqual([note.id])

    // Deleting a label detaches it from cached notes without deleting the note.
    const deletedLabel = await browser.api.deleteLabel(label.id, { operation_id: crypto.randomUUID() })
    expect(deletedLabel.ok).toBe(true)
    await syncUserNotes(user.id, browser.api)
    expect(await getCachedLabels(user.id)).toEqual([])
    const afterLabelDelete = await getCachedNotes(user.id)
    expect(afterLabelDelete).toHaveLength(1)
    expect(afterLabelDelete[0]).toMatchObject({ id: note.id, labelIds: [], title: 'Rencana kopi' })
  })
})

describe('F07 conflict review actions: keep both, use local & archive server, use server & trash copy', () => {
  test('edit-vs-edit creates one cached conflict pair, and all three explicit resolutions behave correctly', async () => {
    const { jar, user, browser } = await loginAs('phase2-conflict-actions')
    const note = await h.createNote(jar, { title: 'Versi awal', body: 'Isi awal' })
    await syncUserNotes(user.id, browser.api)

    // Another device wins the edit first.
    const winner = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      title: 'Versi server A',
      body: 'Isi server A',
    })
    expect(winner.status).toBe(200)
    expect(winner.body.data.note.revision).toBe(2)

    // This device saves against revision 1: conflict copy, original untouched.
    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      noteId: note.id,
      baseRevision: 1,
      initialContent: textContent('Versi awal', 'Isi awal'),
      debounceMs: 5,
    })
    controller.setContent(textContent('Versi lokal B', 'Isi lokal B'))
    await controller.flush()
    const state = controller.getSnapshot()
    expect(state).toMatchObject({
      status: 'conflict_saved',
      inputLocked: true,
      draft: null,
      conflict: {
        reason: 'revision_mismatch',
        serverNote: { id: note.id, revision: 2, title: 'Versi server A', body: 'Isi server A' },
        conflictNote: {
          revision: 1,
          title: 'Versi lokal B',
          body: 'Isi lokal B',
          conflict_of_id: note.id,
        },
      },
    })
    const copy = state.conflict?.conflictNote as Note
    expect(copy.id).not.toBe(note.id)
    await syncUserNotes(user.id, browser.api)

    const snapshot = await readUserCache(user.id)
    const byId = new Map(snapshot.notes.map((n) => [n.id, n]))
    expect(snapshot.notes).toHaveLength(2)
    expect(await getCachedNote(user.id, copy.id)).toMatchObject({ id: copy.id, title: 'Versi lokal B' })
    expect(findConflictPair(copy, byId)).toMatchObject({
      copy: { id: copy.id },
      server: { id: note.id, revision: 2, title: 'Versi server A' },
      serverTrashed: false,
    })
    const grouped = groupNotes(snapshot.notes)
    expect(grouped.conflicts.map((n) => n.id)).toEqual([copy.id])
    expect(grouped.others.map((n) => n.id)).toEqual([note.id])

    // Action 1 — Keep both: local dismissal only, both notes stay active.
    markConflictResolved(user.id, copy.id)
    expect(readResolvedConflictIds(user.id)).toEqual([copy.id])
    const afterKeepBoth = groupNotes(snapshot.notes, { resolvedConflictIds: readResolvedConflictIds(user.id) })
    expect(afterKeepBoth.conflicts).toEqual([])
    expect(afterKeepBoth.others.map((n) => n.id).sort()).toEqual([note.id, copy.id].sort())
    const serverAfterKeepBoth = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')
    expect(serverAfterKeepBoth.body.data.notes).toHaveLength(2)
    clearResolvedConflictIds(user.id)

    // Action 2 — Use local & archive server: server active note gets archived, copy stays editable.
    const cachedServer = snapshot.notes.find((n) => n.id === note.id) as Note
    const archiveResult = await browser.api.mutateNoteLifecycle(note.id, 'archive', {
      operation_id: crypto.randomUUID(),
      base_revision: cachedServer.revision,
    })
    expect(archiveResult.ok).toBe(true)
    if (!archiveResult.ok) return
    expect(archiveResult.data.note.archived_at).toBeTruthy()
    await putCachedNote(user.id, archiveResult.data.note)
    workspaceMarkResolved(user.id, copy.id)
    const resolvedSnapshot = await readUserCache(user.id)
    const groupedAfterArchive = groupNotes(resolvedSnapshot.notes, {
      resolvedConflictIds: readResolvedConflictIds(user.id),
    })
    expect(groupedAfterArchive.conflicts).toEqual([])
    expect(groupedAfterArchive.others.map((n) => n.id)).toEqual([copy.id])
    // Unarchiving the server later does not resurrect the already-handled pair.
    const unarchived = await browser.api.mutateNoteLifecycle(note.id, 'unarchive', {
      operation_id: crypto.randomUUID(),
      base_revision: archiveResult.data.note.revision,
    })
    expect(unarchived.ok).toBe(true)
    if (unarchived.ok) await putCachedNote(user.id, unarchived.data.note)
    const afterUnarchive = await readUserCache(user.id)
    expect(
      groupNotes(afterUnarchive.notes, { resolvedConflictIds: readResolvedConflictIds(user.id) }).conflicts,
    ).toEqual([])
    expect((await browser.api.getNote(copy.id)).ok).toBe(true)

    // Action 3 — Use server & trash copy: the conflict copy goes to Trash, server note stays.
    const second = await h.createNote(jar, { title: 'Kedua awal', body: 'Isi kedua' })
    await h.api<any>(jar, 'PATCH', `/api/notes/${second.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      title: 'Kedua server',
    })
    const staleOther = await browser.api.updateNote(second.id, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      title: 'Kedua lokal',
      body: 'Sisa lokal',
    })
    expect(staleOther.ok).toBe(true)
    if (!staleOther.ok) return
    expect(staleOther.data.outcome).toBe('conflict')
    if (staleOther.data.outcome !== 'conflict') return
    const copyTwo = staleOther.data.conflict_note
    await syncUserNotes(user.id, browser.api)

    const trashedCopy = await browser.api.mutateNoteLifecycle(copyTwo.id, 'trash', {
      operation_id: crypto.randomUUID(),
      base_revision: copyTwo.revision,
    })
    expect(trashedCopy.ok).toBe(true)
    if (trashedCopy.ok) {
      expect(trashedCopy.data.note.deleted_at).toBeTruthy()
      await putCachedNote(user.id, trashedCopy.data.note)
    }
    const afterTrash = await readUserCache(user.id)
    expect(filterNotes(afterTrash.notes).some((n) => n.id === copyTwo.id)).toBe(false)
    expect(filterNotes(afterTrash.notes, { query: 'Kedua' }).map((n) => n.id)).toEqual([second.id])
    expect(
      groupNotes(afterTrash.notes, { resolvedConflictIds: readResolvedConflictIds(user.id) }).conflicts,
    ).toEqual([])

    // Stale lifecycle revision is rejected with 409 CONFLICT instead of silent overwrite.
    const staleArchive = await browser.api.mutateNoteLifecycle(second.id, 'archive', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(staleArchive).toMatchObject({ ok: false, status: 409, error: { code: 'CONFLICT' } })
  })
})

function workspaceMarkResolved(userId: string, copyId: string) {
  markConflictResolved(userId, copyId)
}

describe('F07 delete-vs-edit scenarios', () => {
  test('editing while the note was trashed keeps both via in_trash conflict copy', async () => {
    const { jar, user, browser } = await loginAs('phase2-delete-vs-edit-trash')
    const note = await h.createNote(jar, { title: 'Akan dibuang', body: 'Isi lama' })
    await syncUserNotes(user.id, browser.api)
    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      noteId: note.id,
      baseRevision: 1,
      initialContent: textContent('Akan dibuang', 'Isi lama'),
      debounceMs: 5,
    })

    controller.setContent(textContent('Diedit dari perangkat ini', 'Jangan hilang'))
    // Another device moves the note to Trash while this edit is in flight.
    const trashed = await browser.api.mutateNoteLifecycle(note.id, 'trash', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(trashed.ok).toBe(true)
    await controller.flush()
    const state = controller.getSnapshot()
    expect(state.status).toBe('conflict_saved')
    expect(state.conflict).toMatchObject({
      reason: 'in_trash',
      serverNote: { id: note.id, revision: 2, title: 'Akan dibuang' },
      conflictNote: {
        revision: 1,
        title: 'Diedit dari perangkat ini',
        body: 'Jangan hilang',
        conflict_of_id: note.id,
        deleted_at: null,
      },
    })
    const copy = state.conflict?.conflictNote as Note
    expect(state.conflict?.serverNote?.deleted_at).toBeTruthy()

    await syncUserNotes(user.id, browser.api)
    const snapshot = await readUserCache(user.id)
    const byId = new Map(snapshot.notes.map((n) => [n.id, n]))
    expect(byId.get(note.id)?.deleted_at).toBeTruthy()
    expect(byId.get(copy.id)?.deleted_at).toBeNull()
    // Trash is excluded from regular lists; the copy appears under Needs review with trash context.
    expect(filterNotes(snapshot.notes).map((n) => n.id)).toEqual([copy.id])
    expect(findConflictPair(copy, byId)).toMatchObject({
      copy: { id: copy.id },
      server: null,
      serverTrashed: true,
    })
    expect(groupNotes(snapshot.notes).conflicts.map((n) => n.id)).toEqual([copy.id])

    // The user can keep the local copy as a normal editable note.
    const saved = await browser.api.updateNote(copy.id, {
      operation_id: crypto.randomUUID(),
      base_revision: copy.revision,
      title: 'Diselamatkan dari sampah',
      body: 'Jangan hilang',
    })
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(saved.data.outcome).toBe('updated')
      if (saved.data.outcome === 'updated') {
        expect(saved.data.note).toMatchObject({ revision: 2, title: 'Diselamatkan dari sampah' })
      }
    }
  })

  test('editing after permanent delete creates a standalone conflict copy and never resurrects the old id', async () => {
    const { jar, user, browser } = await loginAs('phase2-delete-vs-edit-permanent')
    const note = await h.createNote(jar, { title: 'Akan hilang', body: 'Isi lama' })
    const trashed = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/trash`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(trashed.status).toBe(200)
    const deleted = await h.api<any>(jar, 'DELETE', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: trashed.body.data.note.revision,
    })
    expect(deleted.status).toBe(200)

    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      noteId: note.id,
      baseRevision: 1,
      initialContent: textContent('Akan hilang', 'Isi lama'),
      debounceMs: 5,
    })
    controller.setContent(textContent('Edit terlambat', 'Tulisan tetap aman'))
    await controller.flush()
    const state = controller.getSnapshot()
    expect(state.status).toBe('conflict_saved')
    expect(state.conflict).toMatchObject({
      reason: 'deleted_permanently',
      serverNote: null,
      conflictNote: {
        revision: 1,
        title: 'Edit terlambat',
        body: 'Tulisan tetap aman',
        conflict_of_id: note.id,
        deleted_at: null,
      },
    })
    const copy = state.conflict?.conflictNote as Note
    expect(copy.id).not.toBe(note.id)
    const oldLookup = await browser.api.getNote(note.id)
    expect(oldLookup).toMatchObject({ ok: false, status: 404 })

    // The preserved copy is standalone and editable; old id stays dead.
    const sync = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')
    expect(sync.body.data.notes.map((n: Note) => n.id)).toEqual([copy.id])
    const saved = await browser.api.updateNote(copy.id, {
      operation_id: crypto.randomUUID(),
      base_revision: copy.revision,
      title: 'Dipulihkan dari konflik',
    })
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(saved.data.outcome).toBe('updated')
      if (saved.data.outcome === 'updated') {
        expect(saved.data.note.revision).toBe(2)
        expect(saved.data.note.conflict_of_id).toBe(note.id)
      }
    }
    expect(findConflictPair(copy, new Map())).toEqual({ copy, server: null, serverTrashed: false })
    expect(groupNotes([copy]).conflicts.map((n) => n.id)).toEqual([copy.id])
    expect(draftBelongsToActiveUser({ user_id: user.id }, user.id)).toBe(true)
    expect(draftBelongsToActiveUser({ user_id: user.id }, crypto.randomUUID())).toBe(false)
  })
})

describe('F04 checklist autosave keeps stable IDs across rapid toggle, reorder, add, edit', () => {
  test('one debounced save round-trips items, checked state, and order', async () => {
    const { user, browser } = await loginAs('phase2-checklist')
    const itemA = { id: crypto.randomUUID(), text: 'Pertama', checked: false, order: 0 }
    const itemB = { id: crypto.randomUUID(), text: 'Kedua', checked: false, order: 1 }
    const created = await browser.api.createNote({
      type: 'checklist',
      operation_id: crypto.randomUUID(),
      title: 'Daftar belanja',
      items: [itemA, itemB],
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const note = created.data.note
    if (note.type !== 'checklist') return
    await syncUserNotes(user.id, browser.api)

    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      noteId: note.id,
      baseRevision: note.revision,
      initialContent: { type: 'checklist', title: note.title, items: note.items },
      debounceMs: 5,
    })
    let items = toggleChecklistItem(note.items, itemA.id)
    // Moving B up cannot cross the completed item A; moving C up swaps within the active group.
    expect(moveChecklistItem(items, itemB.id, 'up').map((item) => item.id)).toEqual([itemA.id, itemB.id])
    items = moveChecklistItem(items, itemB.id, 'down')
    const itemCId = crypto.randomUUID()
    items = addChecklistItem(items, 'Ketiga', itemCId) ?? items
    items = moveChecklistItem(items, itemCId, 'up')
    expect(items.map((item) => item.id)).toEqual([itemA.id, itemCId, itemB.id])
    items = updateChecklistItemText(items, itemA.id, 'Pertama (diperbarui)')
    expect(controller.setContent({ type: 'checklist', title: 'Daftar belanja', items })).toBe(true)
    expect(controller.setMetadata({ pinned: true, color: 'sky' })).toBe(true)
    await controller.flush()

    const state = controller.getSnapshot()
    expect(state).toMatchObject({ status: 'synced', baseRevision: 2, inputLocked: false, draft: null })
    const server = await browser.api.getNote(note.id)
    expect(server.ok).toBe(true)
    if (server.ok && server.data.note.type === 'checklist') {
      const saved = server.data.note
      expect(saved).toMatchObject({ pinned: true, color: 'sky', revision: 2 })
      expect(saved.items.map((item) => item.id)).toEqual([itemA.id, itemCId, itemB.id])
      expect(saved.items.map((item) => item.order)).toEqual([0, 1, 2])
      expect(saved.items.find((item) => item.id === itemA.id)).toMatchObject({
        text: 'Pertama (diperbarui)',
        checked: true,
      })
      expect(saved.items.find((item) => item.id === itemCId)).toMatchObject({ text: 'Ketiga', checked: false })
    }
    expect(await getCachedNote(user.id, note.id)).toMatchObject({
      type: 'checklist',
      revision: 2,
      pinned: true,
      color: 'sky',
    })
    expect(await listRecoveryDrafts(user.id)).toEqual([])
  })
})

describe('F06 offline read-only, recovery drafts, delete-vs-edit draft rescue, logout/account switch', () => {
  test('offline cache is readable, every mutation is blocked, and logout is refused until online', async () => {
    const { jar, user, browser, online } = await loginAs('phase2-offline-guard')
    const note = await h.createNote(jar, { title: 'Catatan offline', body: 'Bisa dibaca' })
    const label = await h.api<any>(jar, 'POST', '/api/labels', {
      operation_id: crypto.randomUUID(),
      name: 'Kuliah',
    })
    expect(label.status).toBe(201)
    await syncUserNotes(user.id, browser.api)

    online.value = false
    const offlineView = await loadOfflineCache(user.id)
    expect(offlineView).toMatchObject({ message: 'offline_ready', hasAnyCache: true, isComplete: true })
    expect(offlineView.snapshot.notes.map((n) => n.id)).toEqual([note.id])
    expect(offlineView.snapshot.labels.map((l) => l.name)).toEqual(['Kuliah'])

    // Sync stays read-only and never wipes the cache.
    const syncResult = await syncUserNotes(user.id, browser.api)
    expect(syncResult.status).toBe('offline_read_only')
    expect((await getCachedNotes(user.id)).map((n) => n.id)).toEqual([note.id])

    // All mutation entry points fail offline with OFFLINE_READ_ONLY.
    const create = await browser.api.createNote({
      type: 'text',
      operation_id: crypto.randomUUID(),
      title: 'Tidak boleh',
      body: 'Offline',
    })
    expect(create).toMatchObject({
      ok: false,
      status: null,
      error: { code: CLIENT_ERROR_CODES.OFFLINE_READ_ONLY },
    })
    const update = await browser.api.updateNote(note.id, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      title: 'Tidak boleh',
    })
    expect(update).toMatchObject({ ok: false, error: { code: CLIENT_ERROR_CODES.OFFLINE_READ_ONLY } })
    const labelCreate = await browser.api.createLabel({
      operation_id: crypto.randomUUID(),
      name: 'Offline',
    })
    expect(labelCreate).toMatchObject({ ok: false, error: { code: CLIENT_ERROR_CODES.OFFLINE_READ_ONLY } })
    const lifecycle = await browser.api.mutateNoteLifecycle(note.id, 'archive', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(lifecycle).toMatchObject({ ok: false, error: { code: CLIENT_ERROR_CODES.OFFLINE_READ_ONLY } })

    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      noteId: note.id,
      baseRevision: 1,
      initialContent: textContent(note.title, note.body),
    })
    expect(controller.setContent(textContent('Ubah offline', 'Ditolak'))).toBe(false)
    expect(controller.setMetadata({ pinned: true, color: 'rose' })).toBe(false)
    expect(controller.getSnapshot()).toMatchObject({
      status: 'offline_read_only',
      inputLocked: true,
      content: textContent('Catatan offline', 'Bisa dibaca'),
    })

    // Offline logout cannot revoke the server session and must leave the cache intact.
    const offlineLogout = await logoutAndClearAccount(user.id, browser.api)
    expect(offlineLogout).toMatchObject({
      ok: false,
      error: { code: CLIENT_ERROR_CODES.OFFLINE_READ_ONLY },
    })
    expect((await getCachedNotes(user.id)).map((n) => n.id)).toEqual([note.id])

    // Online logout revokes the session and removes the per-user database.
    online.value = true
    const logout = await logoutAndClearAccount(user.id, browser.api)
    expect(logout).toEqual({ ok: true })
    expect(await getCachedNotes(user.id)).toEqual([])
    expect(await getCachedLabels(user.id)).toEqual([])
    expect(await listRecoveryDrafts(user.id)).toEqual([])
    expect((await loadOfflineCache(user.id)).message).toBe('offline_no_cache')
    const me = await browser.api.getMe()
    expect(me).toMatchObject({ ok: false, status: 401 })
  })

  test('recovery draft survives disconnect, exports JSON, refuses risky resend, and rescues after permanent delete', async () => {
    const { jar, user, browser, online } = await loginAs('phase2-draft-rescue')
    const note = await h.createNote(jar, { title: 'Catatan awal', body: 'Isi awal' })
    await syncUserNotes(user.id, browser.api)
    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      noteId: note.id,
      baseRevision: 1,
      initialContent: textContent('Catatan awal', 'Isi awal'),
      debounceMs: 5,
    })

    controller.setContent(textContent('Draf sebelum putus', 'Tulisan lokal'))
    online.value = false
    await controller.handleOffline()
    const failed = controller.getSnapshot()
    expect(failed).toMatchObject({
      status: 'save_failed_draft_saved',
      inputLocked: true,
      draftSaved: true,
    })
    const draft = failed.draft as RecoveryDraft
    expect(draft).toMatchObject({
      user_id: user.id,
      note_id: note.id,
      base_revision: 1,
      payload: { type: 'text', title: 'Draf sebelum putus', body: 'Tulisan lokal' },
    })
    const stored = await listRecoveryDrafts(user.id)
    expect(findDraftForNote(stored, note.id)?.operation_id).toBe(draft.operation_id)
    expect(findPendingDrafts(stored)[0]?.operation_id).toBe(draft.operation_id)

    // Export works while offline; the JSON backup includes the preserved operation id.
    const exported = JSON.parse(draftJsonText(draft, '2026-12-15T10:00:00.000Z'))
    expect(exported).toMatchObject({
      kind: 'azkeep-recovery-draft',
      operation_id: draft.operation_id,
      payload: { title: 'Draf sebelum putus', body: 'Tulisan lokal' },
    })

    // Draft check offline reports offline and resend stays blocked with the draft kept.
    const offlineCheck = await controller.checkPendingDraft()
    expect(offlineCheck).toMatchObject({ hasDraft: true, readyToResend: false, reason: 'offline' })
    const offlineResend = await controller.confirmResendDraft()
    expect(offlineResend).toMatchObject({ ok: false, reason: 'offline' })
    expect(await listRecoveryDrafts(user.id)).toHaveLength(1)

    // The note is trashed then permanently deleted on another device.
    const trashed = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/trash`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(trashed.status).toBe(200)
    const removed = await h.api<any>(jar, 'DELETE', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: trashed.body.data.note.revision,
    })
    expect(removed.status).toBe(200)
    expect((await h.api(jar, 'GET', `/api/notes/${note.id}`)).status).toBe(404)

    online.value = true
    expect((await browser.api.getNote(note.id)).status).toBe(404)
    await controller.handleOnline()
    // Reconnect never auto-sends or unlocks.
    expect(controller.getSnapshot()).toMatchObject({ inputLocked: true, status: 'save_failed_draft_saved' })
    const check = await controller.checkPendingDraft()
    expect(check).toMatchObject({ hasDraft: true, readyToResend: false, reason: 'not_found' })
    // A plain resend is refused because the server note no longer exists.
    const blocked = await controller.confirmResendDraft()
    expect(blocked).toMatchObject({ ok: false, reason: 'not_found' })
    expect(await listRecoveryDrafts(user.id)).toHaveLength(1)

    // Explicit rescue as conflict copy creates a preserved copy and clears the draft.
    const rescued = await controller.confirmResendDraft({ asConflictCopy: true })
    expect(rescued.ok).toBe(true)
    const rescuedState = controller.getSnapshot()
    expect(rescuedState).toMatchObject({
      status: 'conflict_saved',
      inputLocked: true,
      draft: null,
      draftSaved: false,
      conflict: {
        reason: 'deleted_permanently',
        serverNote: null,
        conflictNote: {
          title: 'Draf sebelum putus',
          body: 'Tulisan lokal',
          conflict_of_id: note.id,
          deleted_at: null,
        },
      },
    })
    const copy = rescuedState.conflict?.conflictNote as Note
    expect(await listRecoveryDrafts(user.id)).toEqual([])
    expect(await getCachedNote(user.id, copy.id)).toMatchObject({ id: copy.id, title: 'Draf sebelum putus' })
    const all = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')
    expect(all.body.data.notes.map((n: Note) => n.id)).toEqual([copy.id])
    const rereadOld = await browser.api.getNote(note.id)
    expect(rereadOld).toMatchObject({ ok: false, status: 404 })
  })

  test('new-note draft can be discarded explicitly and per-user drafts never leak across accounts', async () => {
    const { user, browser, online } = await loginAs('phase2-draft-user-a')
    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      debounceMs: 5,
    })
    controller.setContent(textContent('Catatan baru', 'Belum tersimpan'))
    online.value = false
    await controller.handleOffline()
    const draft = controller.getSnapshot().draft as RecoveryDraft
    expect(draft).toMatchObject({
      user_id: user.id,
      note_id: null,
      base_revision: 0,
      payload: { type: 'text', title: 'Catatan baru', body: 'Belum tersimpan' },
    })
    const drafts = await listRecoveryDrafts(user.id)
    expect(findDraftForNote(drafts, null)?.operation_id).toBe(draft.operation_id)

    // Discard removes only that draft.
    await deleteRecoveryDraft(user.id, { note_id: null, operation_id: draft.operation_id })
    expect(await listRecoveryDrafts(user.id)).toEqual([])

    // Another draft saved locally is purged when a different Google account signs in.
    const savedDraft: RecoveryDraft = {
      ...draft,
      operation_id: crypto.randomUUID(),
      saved_at: new Date().toISOString(),
    }
    await saveRecoveryDraft(user.id, savedDraft)
    expect(await listRecoveryDrafts(user.id)).toHaveLength(1)

    const other = await loginAs('phase2-draft-user-b')
    expect(other.user.id).not.toBe(user.id)
    const switched = await reconcileAuthenticatedUser(user.id, other.user.id)
    expect(switched.switched).toBe(true)
    expect(await listRecoveryDrafts(user.id)).toEqual([])
    expect((await loadOfflineCache(user.id)).message).toBe('offline_no_cache')
    expect(await getCachedNotes(user.id)).toEqual([])
    expect(draftBelongsToActiveUser(savedDraft, other.user.id)).toBe(false)
    expect(await listRecoveryDrafts(other.user.id)).toEqual([])
  })
})
