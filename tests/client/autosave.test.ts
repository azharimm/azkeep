import 'fake-indexeddb/auto'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import type { Note, NoteUpdateInput, NoteUpdateResponse } from '@/shared/schemas'
import { CLIENT_ERROR_CODES } from '@/shared/constants'
import { ApiClient, type ApiResult } from '@/client/lib/api'
import { AutosaveController, type AutosaveViewState } from '@/client/lib/autosave'
import {
  getCachedNote,
  getCachedNotes,
  listRecoveryDrafts,
} from '@/client/lib/idb'
import { syncUserNotes } from '@/client/lib/sync'
import { reconcileAuthenticatedUser, watchAuthEventsForUser } from '@/client/lib/session'
import { CookieJar, TEST_ORIGIN, createTestHarness, type TestHarness } from '../helpers/harness'

let h: TestHarness
const createdUsers = new Set<string>()

beforeAll(async () => {
  h = await createTestHarness()
})
afterAll(async () => {
  await h.close()
})

afterEach(async () => {
  for (const id of createdUsers) {
    await import('@/client/lib/idb').then((mod) => mod.deleteUserDatabase(id).catch(() => undefined))
  }
  createdUsers.clear()
})

function wait(ms = 10): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timed out')
    await wait(2)
  }
}

function createBrowserApi(jar: CookieJar, onlineRef: { value: boolean }) {
  const state = {
    dropNextMutationResponse: false,
    calls: [] as Array<{ method: string; path: string }>,
  }
  const api = new ApiClient({
    getCsrfToken: () => jar.get('azkeep_csrf'),
    isOnline: () => onlineRef.value,
    timeoutMs: 5_000,
    fetchImpl: async (input, init) => {
      state.calls.push({ method: init?.method ?? 'GET', path: String(input) })
      if (!onlineRef.value) throw new TypeError('Failed to fetch')
      const path = typeof input === 'string' ? input : input instanceof URL ? `${input.pathname}${input.search}` : input.url
      const headers = new Headers(init?.headers)
      headers.set('origin', TEST_ORIGIN)
      const response = await h.rawFetch(path.startsWith('http') ? path : `${TEST_ORIGIN}${path}`, {
        method: init?.method,
        headers,
        body: init?.body as BodyInit | undefined,
        jar,
      })
      if (state.dropNextMutationResponse && init?.method && init.method !== 'GET') {
        state.dropNextMutationResponse = false
        throw new TypeError('socket closed before response was read')
      }
      return response
    },
  })
  return { api, state }
}

async function loginAs(sub: string) {
  const jar = new CookieJar()
  const { user } = await h.login({ sub, email: `${sub}@example.test`, name: sub }, jar)
  createdUsers.add(user.id)
  const online = { value: true }
  const browser = createBrowserApi(jar, online)
  return { jar, user, browser, online }
}

function textContent(title: string, body: string) {
  return { type: 'text' as const, title, body }
}

describe('F05 autosave status contract', () => {
  test('status moves saving -> synced only after server acknowledgement, then edits bump revision with idempotency', async () => {
    const { jar, user, browser } = await loginAs('autosave-create')
    const states: AutosaveViewState[] = []
    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      debounceMs: 15,
      onStateChange: (state) => states.push(state),
    })
    expect(controller.setContent(textContent('Catatan klien', 'Isi dari browser'))).toBe(true)
    expect(controller.getSnapshot()).toMatchObject({ status: 'saving', inFlight: false, inputLocked: false })
    // Nothing has been acknowledged or saved yet.
    const before = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')
    expect(before.body.data.notes).toEqual([])
    expect(states.at(-1)?.status).toBe('saving')

    await controller.flush()
    const acked = controller.getSnapshot()
    expect(acked.status).toBe('synced')
    expect(acked.noteId).toBeTruthy()
    expect(acked.baseRevision).toBe(1)
    expect(acked.draft).toBeNull()
    expect(acked.draftSaved).toBe(false)
    expect(acked.inputLocked).toBe(false)
    expect(acked.syncedAt).toBeTruthy()
    expect(states.some((s) => s.status === 'saving')).toBe(true)
    expect(states.at(-1)?.status).toBe('synced')

    const noteId = acked.noteId as string
    const serverNote = await h.api<any>(jar, 'GET', `/api/notes/${noteId}`)
    expect(serverNote.body.data.note).toMatchObject({ revision: 1, title: 'Catatan klien', body: 'Isi dari browser' })
    expect((await getCachedNote(user.id, noteId))?.revision).toBe(1)
    expect(await listRecoveryDrafts(user.id)).toEqual([])

    // Second edit uses base_revision 1 and a fresh operation_id.
    expect(controller.setContent(textContent('Catatan klien v2', 'Isi kedua'))).toBe(true)
    expect(controller.getSnapshot().status).toBe('saving')
    await controller.flush()
    const second = controller.getSnapshot()
    expect(second.status).toBe('synced')
    expect(second.baseRevision).toBe(2)
    expect((await getCachedNote(user.id, noteId))).toMatchObject({
      revision: 2,
      title: 'Catatan klien v2',
      body: 'Isi kedua',
    })
    expect((await h.api<any>(jar, 'GET', `/api/notes/${noteId}`)).body.data.note.revision).toBe(2)

    // Empty new note with no visible content is not sent as a blank server note.
    const empty = new AutosaveController({ userId: user.id, api: browser.api, debounceMs: 5 })
    expect(empty.setContent(textContent('   ', '  '))).toBe(true)
    await empty.flush()
    expect(empty.getSnapshot().status).toBe('saving')
    expect((await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')).body.data.notes.length).toBe(1)
  })

  test('metadata edits (pin/color/labels) are saved only after ack and can debounce multiple keystrokes', async () => {
    const { jar, user, browser } = await loginAs('autosave-meta')
    const label = await h.api<any>(jar, 'POST', '/api/labels', { operation_id: crypto.randomUUID(), name: 'Meta' })
    const labelId = label.body.data.label.id as string
    let opCount = 0
    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      debounceMs: 5,
      generateOperationId: () => {
        opCount += 1
        return crypto.randomUUID()
      },
    })
    controller.setContent(textContent('Debounce', 'a'))
    controller.setContent(textContent('Debounce', 'ab'))
    controller.setContent(textContent('Debounce', 'abc'))
    expect(controller.getSnapshot()).toMatchObject({ status: 'saving', inFlight: false, content: { type: 'text', title: 'Debounce', body: 'abc' } })
    expect(browser.state.calls.filter((c) => c.method === 'POST' && c.path === '/api/notes')).toHaveLength(0)
    await controller.flush()
    expect(controller.getSnapshot().status).toBe('synced')
    expect(opCount).toBe(1)
    const noteId = controller.getSnapshot().noteId as string
    expect((await getCachedNote(user.id, noteId))).toMatchObject({ title: 'Debounce', body: 'abc' })

    controller.setMetadata({ pinned: true, color: 'rose', labelIds: [labelId] })
    expect(controller.getSnapshot().status).toBe('saving')
    await controller.flush()
    expect(controller.getSnapshot()).toMatchObject({ status: 'synced', baseRevision: 2, metadata: { pinned: true, color: 'rose', labelIds: [labelId] } })
    expect(controller.getSnapshot().content).toEqual(textContent('Debounce', 'abc'))
    const server = await h.api<any>(jar, 'GET', `/api/notes/${noteId}`)
    expect(server.body.data.note).toMatchObject({ pinned: true, color: 'rose', labelIds: [labelId] })
  })
})

describe('F06 offline editing, recovery drafts, reconnect, stale responses', () => {
  test('offline start is read-only: cached notes remain readable, mutations and typing are locked', async () => {
    const { jar, user, browser, online } = await loginAs('autosave-offline-start')
    const cached = await h.createNote(jar, { title: 'Sudah tersinkron', body: 'Baca saat offline' })
    await syncUserNotes(user.id, browser.api)
    expect((await getCachedNotes(user.id)).map((n) => n.id)).toEqual([cached.id])

    online.value = false
    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      noteId: cached.id,
      baseRevision: 1,
      initialContent: textContent(cached.title, cached.body),
    })
    expect(controller.setContent(textContent('Tidak boleh', 'Offline'))).toBe(false)
    expect(controller.getSnapshot()).toMatchObject({ status: 'offline_read_only', inputLocked: true })
    expect(controller.getSnapshot().content).toEqual(textContent(cached.title, cached.body))
    expect(controller.setMetadata({ pinned: true })).toBe(false)
    expect(await getCachedNote(user.id, cached.id)).toMatchObject({ title: 'Sudah tersinkron' })

    // Cache survives offline (no fetch possible).
    const { loadOfflineCache } = await import('@/client/lib/sync')
    const view = await loadOfflineCache(user.id)
    expect(view.message).toBe('offline_ready')
    expect(view.snapshot.notes[0]).toMatchObject({ id: cached.id, body: 'Baca saat offline' })
    const failedUpdate = await browser.api.updateNote(cached.id, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      title: 'X',
    })
    expect(failedUpdate).toMatchObject({ ok: false, status: null, error: { code: 'OFFLINE_READ_ONLY' } })
  })

  test('disconnect mid-edit persists a per-user draft, locks input, exports JSON, and resends after revision check', async () => {
    const { jar, user, browser, online } = await loginAs('autosave-disconnect')
    const note = await h.createNote(jar, { title: 'Awal', body: 'Isi awal' })
    await syncUserNotes(user.id, browser.api)
    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      noteId: note.id,
      baseRevision: 1,
      initialContent: textContent(note.title, note.body),
      debounceMs: 5,
    })

    controller.setContent(textContent('Draf saat putus', 'Tulisan yang belum terkirim'))
    expect(controller.getSnapshot().status).toBe('saving')
    online.value = false
    await controller.handleOffline()

    const failed = controller.getSnapshot()
    expect(failed.status).toBe('save_failed_draft_saved')
    expect(failed).toMatchObject({ inputLocked: true, draftSaved: true, inFlight: false })
    expect(failed.draft).toMatchObject({
      user_id: user.id,
      note_id: note.id,
      base_revision: 1,
      payload: { type: 'text', title: 'Draf saat putus', body: 'Tulisan yang belum terkirim' },
    })
    const draftOp = failed.draft?.operation_id as string
    expect(draftOp).toBeTruthy()
    const stored = await listRecoveryDrafts(user.id)
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ user_id: user.id, operation_id: draftOp })

    // Further typing and metadata changes are blocked while unresolved.
    expect(controller.setContent(textContent('Lanjut mengetik', 'Harus ditolak'))).toBe(false)
    expect(controller.setMetadata({ pinned: true })).toBe(false)
    expect(controller.getSnapshot().content).toEqual(textContent('Draf saat putus', 'Tulisan yang belum terkirim'))

    // The draft can be exported as JSON for recovery.
    const exported = JSON.parse(controller.exportDraftJson())
    expect(exported).toMatchObject({
      user_id: user.id,
      note_id: note.id,
      base_revision: 1,
      payload: { type: 'text', title: 'Draf saat putus', body: 'Tulisan yang belum terkirim' },
    })
    // Server still has the old revision; nothing was silently overwritten.
    expect((await h.api<any>(jar, 'GET', `/api/notes/${note.id}`)).body.data.note).toMatchObject({ revision: 1, title: 'Awal' })

    // Reconnect does not auto-send or unlock; the caller checks the server revision first.
    online.value = true
    await controller.handleOnline()
    expect(controller.getSnapshot()).toMatchObject({ inputLocked: true, status: 'save_failed_draft_saved' })
    const check = await controller.checkPendingDraft()
    expect(check).toMatchObject({
      hasDraft: true,
      readyToResend: true,
      needsConflictCopy: false,
      serverNote: { id: note.id, revision: 1 },
    })
    expect(check.draft?.operation_id).toBe(draftOp)

    const resent = await controller.confirmResendDraft()
    expect(resent.ok).toBe(true)
    const synced = controller.getSnapshot()
    expect(synced).toMatchObject({
      status: 'synced',
      inputLocked: false,
      baseRevision: 2,
      draft: null,
      draftSaved: false,
    })
    expect(synced.content).toEqual(textContent('Draf saat putus', 'Tulisan yang belum terkirim'))
    expect(synced.syncedAt).toBeTruthy()
    const serverNote = await h.api<any>(jar, 'GET', `/api/notes/${note.id}`)
    expect(serverNote.body.data.note).toMatchObject({
      revision: 2,
      title: 'Draf saat putus',
      body: 'Tulisan yang belum terkirim',
    })
    expect(await listRecoveryDrafts(user.id)).toEqual([])
    expect(await getCachedNote(user.id, note.id)).toMatchObject({ revision: 2, title: 'Draf saat putus' })

    // Retrying with the preserved operation_id is idempotent (ledger replay, no revision bump or duplicate copy).
    const replay = await browser.api.updateNote(note.id, {
      operation_id: draftOp,
      base_revision: 1,
      title: 'Payload retry diabaikan',
      body: 'Payload retry diabaikan',
    })
    expect(replay.ok).toBe(true)
    if (replay.ok) {
      expect(replay.data.outcome).toBe('updated')
      if (replay.data.outcome === 'updated') {
        expect(replay.data.note.revision).toBe(2)
        expect(replay.data.note.title).toBe('Draf saat putus')
      }
    }
    expect((await h.api<any>(jar, 'GET', `/api/notes/${note.id}`)).body.data.note.revision).toBe(2)
    expect((await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')).body.data.notes).toHaveLength(1)
  })

  test('lost success response is resolved by revision check and reusing the same operation_id (no duplicate)', async () => {
    const { jar, user, browser } = await loginAs('autosave-lost-response')
    const note = await h.createNote(jar, { title: 'Awal', body: 'Isi' })
    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      noteId: note.id,
      baseRevision: 1,
      initialContent: textContent('Awal', 'Isi'),
      debounceMs: 5,
    })
    controller.setContent(textContent('Tersimpan tapi respons hilang', 'Isi baru'))
    browser.state.dropNextMutationResponse = true
    await controller.flush()

    // Server applied the edit, but the browser saw a network failure and persisted a recovery draft.
    const serverAfterDrop = await h.api<any>(jar, 'GET', `/api/notes/${note.id}`)
    expect(serverAfterDrop.body.data.note).toMatchObject({ revision: 2, title: 'Tersimpan tapi respons hilang' })
    const failed = controller.getSnapshot()
    expect(failed).toMatchObject({ status: 'save_failed_draft_saved', draftSaved: true, inputLocked: true, syncedAt: null })
    expect(failed.lastError?.code).toBe(CLIENT_ERROR_CODES.NETWORK)
    const draft = failed.draft
    expect(draft?.base_revision).toBe(1)
    const draftOp = draft?.operation_id as string

    // Reconnect check sees the server moved on and warns instead of overwriting.
    const check = await controller.checkPendingDraft()
    expect(check).toMatchObject({
      hasDraft: true,
      readyToResend: false,
      needsConflictCopy: true,
      reason: 'revision_changed',
      serverNote: { id: note.id, revision: 2, title: 'Tersimpan tapi respons hilang' },
    })
    const blocked = await controller.confirmResendDraft()
    expect(blocked).toMatchObject({ ok: false, reason: 'revision_changed' })
    expect(controller.getSnapshot().status).toBe('save_failed_draft_saved')
    expect(await listRecoveryDrafts(user.id)).toHaveLength(1)

    // Sending as a retry with the preserved operation_id replays the original ack: no new revision or copy.
    const resent = await controller.confirmResendDraft({ asConflictCopy: true })
    expect(resent.ok).toBe(true)
    expect(controller.getSnapshot()).toMatchObject({ status: 'synced', baseRevision: 2, draft: null, inputLocked: false })
    expect(await listRecoveryDrafts(user.id)).toEqual([])
    const after = await h.api<any>(jar, 'GET', `/api/notes/${note.id}`)
    expect(after.body.data.note).toMatchObject({ revision: 2, title: 'Tersimpan tapi respons hilang' })
    const all = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')
    expect(all.body.data.notes).toHaveLength(1)
    expect(all.body.data.notes[0].conflict_of_id).toBeNull()
    // The operation id from the draft was preserved on the wire.
    const ledger = await h.db
      .prepare('SELECT entity_id FROM operation_ledger WHERE user_id = ? AND operation_id = ?')
      .bind(user.id, draftOp)
      .first<{ entity_id: string }>()
    expect(ledger?.entity_id).toBe(note.id)
  })

  test('server-side edit from another device makes resend create exactly one conflict copy and keep both versions', async () => {
    const { jar, user, browser } = await loginAs('autosave-conflict')
    const note = await h.createNote(jar, { title: 'Versi awal', body: 'Isi awal' })
    await syncUserNotes(user.id, browser.api)
    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      noteId: note.id,
      baseRevision: 1,
      initialContent: textContent('Versi awal', 'Isi awal'),
      debounceMs: 5,
    })

    // Offline edit becomes a draft.
    controller.setContent(textContent('Edit perangkat B', 'Isi dari draf'))
    await controller.handleOffline()
    expect(controller.getSnapshot().status).toBe('save_failed_draft_saved')

    // Another device updates the same note in the meantime.
    const other = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      title: 'Edit perangkat A',
      body: 'Isi dari server',
      color: 'sky',
    })
    expect(other.status).toBe(200)
    expect(other.body.data.note.revision).toBe(2)

    await controller.handleOnline()
    const check = await controller.checkPendingDraft()
    expect(check).toMatchObject({ needsConflictCopy: true, reason: 'revision_changed' })
    expect(check.serverNote).toMatchObject({ revision: 2, title: 'Edit perangkat A' })

    const explicit = await controller.confirmResendDraft({ asConflictCopy: true })
    expect(explicit.ok).toBe(true)
    const state = controller.getSnapshot()
    expect(state).toMatchObject({ status: 'conflict_saved', inputLocked: true, draft: null, draftSaved: false })
    expect(state.conflict).toMatchObject({
      reason: 'revision_mismatch',
      serverNote: { revision: 2, title: 'Edit perangkat A', body: 'Isi dari server' },
      conflictNote: {
        revision: 1,
        title: 'Edit perangkat B',
        body: 'Isi dari draf',
        conflict_of_id: note.id,
      },
    })
    const conflictId = state.conflict?.conflictNote.id as string
    expect(conflictId).not.toBe(note.id)
    expect(state.baseRevision).toBe(2)

    // Both versions are cached and on the server; original untouched.
    const cached = await getCachedNotes(user.id)
    expect(cached.map((n) => n.id).sort()).toEqual([note.id, conflictId].sort())
    expect(await listRecoveryDrafts(user.id)).toEqual([])
    const sync = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')
    expect(sync.body.data.notes).toHaveLength(2)
    const original = await h.api<any>(jar, 'GET', `/api/notes/${note.id}`)
    expect(original.body.data.note).toMatchObject({ revision: 2, title: 'Edit perangkat A' })
  })

  test('late ack for an older edit never overwrites newer uncommitted text and uses a new op id for the next save', async () => {
    const userId = crypto.randomUUID()
    const noteId = crypto.randomUUID()
    const now = '2026-12-15T10:00:00.000Z'
    const pendingUpdates: Array<{
      input: NoteUpdateInput
      resolve: (result: ApiResult<NoteUpdateResponse>) => void
    }> = []

    function makeServerNote(title: string, body: string, revision: number): Note {
      return {
        id: noteId,
        type: 'text',
        title,
        body,
        color: 'default',
        pinned: false,
        labelIds: [],
        revision,
        archived_at: null,
        deleted_at: null,
        conflict_of_id: null,
        created_at: now,
        updated_at: now,
      }
    }

    const fakeApi = {
      isOnline: () => true,
      getMe: async () => ({
        ok: true as const,
        status: 200,
        data: { user: { id: userId, email: 'fake@example.test', name: 'Fake', avatar_url: null, lang: 'en', theme: 'system' }, quota: {} },
      }),
      createNote: async () => {
        throw new Error('not expected')
      },
      updateNote: (id: string, input: NoteUpdateInput) => {
        void id
        return new Promise<ApiResult<NoteUpdateResponse>>((resolve) => {
          pendingUpdates.push({ input, resolve })
        })
      },
      getNote: async () => ({ ok: false as const, status: 404, error: { code: 'NOT_FOUND', message: 'not found' } }),
    }

    const controller = new AutosaveController({
      userId,
      api: fakeApi as unknown as ApiClient,
      noteId,
      baseRevision: 1,
      initialContent: textContent('Awal', 'Isi awal'),
      debounceMs: 60_000, // manual flush only; auto follow-up scheduling can be overridden in timing
      broadcast: false,
    })
    controller.setContent(textContent('Edit pertama', 'Versi pertama'))
    const firstFlush = controller.flush()
    await waitUntil(() => pendingUpdates.length === 1)
    expect(pendingUpdates[0]?.input).toMatchObject({ base_revision: 1, title: 'Edit pertama', body: 'Versi pertama' })
    const firstOp = pendingUpdates[0]!.input.operation_id

    // Newer typing arrives while the first request is still in flight.
    expect(controller.setContent(textContent('Edit kedua', 'Versi kedua'))).toBe(true)
    expect(controller.getSnapshot()).toMatchObject({
      status: 'saving',
      inFlight: true,
      content: { type: 'text', title: 'Edit kedua', body: 'Versi kedua' },
    })

    // Late success for the first edit arrives: status must stay saving and content must remain the newer draft.
    pendingUpdates[0]!.resolve({ ok: true, status: 200, data: { outcome: 'updated', note: makeServerNote('Edit pertama', 'Versi pertama', 2) } })
    await firstFlush
    expect(controller.getSnapshot()).toMatchObject({
      status: 'saving',
      baseRevision: 2,
      content: { type: 'text', title: 'Edit kedua', body: 'Versi kedua' },
      draft: null,
    })
    // Wait for the follow-up save to be dispatched (debounceMs is long, but performSave schedules 0).
    await waitUntil(() => pendingUpdates.length === 2)
    const secondInput = pendingUpdates[1]!.input
    expect(secondInput).toMatchObject({ base_revision: 2, title: 'Edit kedua', body: 'Versi kedua' })
    expect(secondInput.operation_id).not.toBe(firstOp)

    pendingUpdates[1]!.resolve({ ok: true, status: 200, data: { outcome: 'updated', note: makeServerNote('Edit kedua', 'Versi kedua', 3) } })
    await waitUntil(() => controller.getSnapshot().status === 'synced')
    expect(controller.getSnapshot()).toMatchObject({
      status: 'synced',
      baseRevision: 3,
      content: { type: 'text', title: 'Edit kedua', body: 'Versi kedua' },
      inputLocked: false,
      draftSaved: false,
    })
  })

  test('IndexedDB failure during recovery reports save_failed (never draft_saved) and keeps exportable memory draft', async () => {
    const { user } = await loginAs('autosave-idb-failure')
    const fakeApi = {
      isOnline: () => true,
      getMe: async () => ({
        ok: true as const,
        status: 200,
        data: { user: { id: user.id }, quota: {} },
      }),
      createNote: async () => ({
        ok: false as const,
        status: null,
        error: { code: CLIENT_ERROR_CODES.NETWORK, message: 'network down' },
      }),
      updateNote: async () => ({ ok: false as const, status: null, error: { code: CLIENT_ERROR_CODES.NETWORK, message: 'network down' } }),
      getNote: async () => ({ ok: false as const, status: 404, error: { code: 'NOT_FOUND', message: 'missing' } }),
    }
    const controller = new AutosaveController({
      userId: user.id,
      api: fakeApi as unknown as ApiClient,
      debounceMs: 5,
      broadcast: false,
    })
    controller.setContent(textContent('Draf penting', 'Jangan hilang dari memori'))

    const originalTransaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function patchedTransaction(this: IDBDatabase, stores: string | string[], mode?: IDBTransactionMode) {
      const names = Array.isArray(stores) ? stores : [stores]
      if (names.includes('recovery_drafts')) {
        throw new DOMException('Simulated storage full', 'QuotaExceededError')
      }
      return originalTransaction.call(this, stores as any, mode as any)
    } as typeof IDBDatabase.prototype.transaction
    try {
      await controller.flush()
    } finally {
      IDBDatabase.prototype.transaction = originalTransaction
    }
    const state = controller.getSnapshot()
    expect(state.status).toBe('save_failed')
    expect(state.draftSaved).toBe(false)
    expect(state.draft).toBeNull()
    expect(state.inputLocked).toBe(true)
    expect(state.lastError?.code).toBe(CLIENT_ERROR_CODES.NETWORK)
    expect(await listRecoveryDrafts(user.id)).toEqual([])
    // Even with IndexedDB unavailable the user can still export the in-memory draft.
    const exported = JSON.parse(controller.exportDraftJson())
    expect(exported).toMatchObject({
      user_id: user.id,
      payload: { type: 'text', title: 'Draf penting', body: 'Jangan hilang dari memori' },
    })
  })
})

describe('F13 reauth with a different account never sends or exposes old drafts', () => {
  test('pending draft of account A is blocked when the session now authenticates account B', async () => {
    const a = await loginAs('autosave-reauth-a')
    const b = await loginAs('autosave-reauth-b')
    const statesA: AutosaveViewState[] = []
    const controllerA = new AutosaveController({
      userId: a.user.id,
      api: a.browser.api,
      debounceMs: 5,
      broadcast: false,
      onStateChange: (state) => statesA.push(state),
    })
    controllerA.setContent(textContent('Draf akun A', 'Rahasia milik A'))
    a.online.value = false
    await controllerA.handleOffline()
    expect(controllerA.getSnapshot()).toMatchObject({ status: 'save_failed_draft_saved', draftSaved: true })
    expect(await listRecoveryDrafts(a.user.id)).toHaveLength(1)

    // Reauth resolves as account B: purge A's IndexedDB and notify tabs.
    const signedOut: string[] = []
    const stop = watchAuthEventsForUser(a.user.id, { onSignedOut: (e) => signedOut.push(e.type) })
    try {
      expect(await reconcileAuthenticatedUser(a.user.id, b.user.id)).toEqual({ switched: true })
      await wait(40)
      expect(signedOut).toContain('session_switched')
    } finally {
      stop()
    }
    expect(await listRecoveryDrafts(a.user.id)).toEqual([])
    expect((await getCachedNotes(a.user.id)).length).toBe(0)

    // Simulate the browser's shared cookie jar now carrying B's session for the still-open A controller.
    a.jar.clear()
    for (const name of ['azkeep_session', 'azkeep_csrf']) {
      const value = b.jar.get(name)
      if (value) a.jar.set(name, value)
    }
    a.online.value = true

    // The old controller may still hold the draft in memory, but it must refuse to send under B's session.
    const checkA = await controllerA.checkPendingDraft()
    expect(checkA).toMatchObject({ hasDraft: true, readyToResend: false, reason: 'reauth_required' })
    expect(controllerA.getSnapshot()).toMatchObject({ status: 'reauth_required', inputLocked: true })
    const blocked = await controllerA.confirmResendDraft()
    expect(blocked.ok).toBe(false)
    expect(blocked.reason).toBe('reauth_required')
    expect(controllerA.setContent(textContent('Lanjut', 'Tidak boleh'))).toBe(false)
    // Nothing from A was written into B's server account.
    const bSync = await h.api<any>(b.jar, 'GET', '/api/notes/sync?cursor=0')
    expect(bSync.body.data.notes).toEqual([])
    expect(JSON.stringify(bSync.body.data)).not.toContain('Rahasia milik A')
    const bMe = await h.api<any>(b.jar, 'GET', '/api/auth/me')
    expect(bMe.body.data.quota.noteCount).toBe(0)

    // A fresh controller for B sees no draft and cannot inherit A's cache.
    const controllerB = new AutosaveController({ userId: b.user.id, api: b.browser.api, debounceMs: 5, broadcast: false })
    expect(await controllerB.checkPendingDraft()).toEqual({ hasDraft: false })
    expect(controllerB.exportDraftJson()).not.toContain('Rahasia milik A')
    // B's own new draft stays in B's database and never appears for A.
    controllerB.setContent(textContent('Draf akun B', 'Rahasia milik B'))
    a.online.value = true
    b.online.value = false
    await controllerB.handleOffline()
    expect(controllerB.getSnapshot().status).toBe('save_failed_draft_saved')
    expect((await listRecoveryDrafts(b.user.id)).map((d) => d.user_id)).toEqual([b.user.id])
    expect(await listRecoveryDrafts(a.user.id)).toEqual([])
  })

  test('401 during save is reported as reauth_required and still secures a draft owned by the same user', async () => {
    const { jar, user, browser, online } = await loginAs('autosave-reauth-401')
    const controller = new AutosaveController({
      userId: user.id,
      api: browser.api,
      debounceMs: 5,
      broadcast: false,
    })
    controller.setContent(textContent('Draf setelah sesi habis', 'Isi tetap lokal'))
    await h.api<any>(jar, 'POST', '/api/auth/logout', {})
    const result = await browser.api.getMe()
    expect(result.ok).toBe(false)
    // Make sure api uses online path and receives 401 from the server.
    online.value = true
    await controller.flush()
    const state = controller.getSnapshot()
    expect(state.status).toBe('reauth_required')
    expect(state.inputLocked).toBe(true)
    expect(state.draftSaved).toBe(true)
    expect(state.draft).toMatchObject({
      user_id: user.id,
      note_id: null,
      payload: { type: 'text', title: 'Draf setelah sesi habis', body: 'Isi tetap lokal' },
    })
    const stored = await listRecoveryDrafts(user.id)
    expect(stored).toHaveLength(1)
    expect(stored[0]?.user_id).toBe(user.id)
  })
})
