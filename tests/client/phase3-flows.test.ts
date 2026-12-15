import 'fake-indexeddb/auto'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import {
  BETA_LIMITS,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  REAUTH_WINDOW_MS,
  TRASH_RETENTION_MS,
} from '@/shared/constants'
import type { ExportEnvelope, Note, RecoveryDraft } from '@/shared/schemas'
import { ApiClient } from '@/client/lib/api'
import {
  buildPartialCacheExport,
  exportEnvelopeText,
  mergeExportWithDrafts,
  parseImportFileText,
  PARTIAL_CACHE_NOTICE,
  PENDING_DRAFT_NOTICE,
  PERSONAL_DATA_NOTICE,
} from '@/client/lib/export-import'
import {
  deleteUserDatabase,
  getCachedLabels,
  getCachedNotes,
  listRecoveryDrafts,
  readUserCache,
  saveRecoveryDraft,
} from '@/client/lib/idb'
import { describeLogoutPolicy } from '@/client/lib/logout-options'
import { listArchivedNotes, listTrashedNotes, trashRetentionInfo } from '@/client/lib/notes-view'
import {
  deleteAccountAndClearAccount,
  discardLocalAccount,
} from '@/client/lib/session'
import { syncUserNotes } from '@/client/lib/sync'
import { runHousekeeping } from '@/server/db/housekeeping'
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
    await deleteUserDatabase(id).catch(() => undefined)
  }
  createdUsers.clear()
})

function createBrowserApi(jar: CookieJar, onlineRef: { value: boolean }) {
  const state = { calls: [] as Array<{ method: string; path: string }> }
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

async function loginAs(sub: string) {
  const jar = new CookieJar()
  const identity = { sub, email: `${sub}@example.test`, name: sub }
  const { user } = await h.login(identity, jar)
  createdUsers.add(user.id)
  const online = { value: true }
  const browser = createBrowserApi(jar, online)
  return { jar, user, identity, browser, online }
}

function makeDraft(overrides: Partial<RecoveryDraft> & Pick<RecoveryDraft, 'user_id' | 'payload'>): RecoveryDraft {
  return {
    note_id: null,
    base_revision: 1,
    operation_id: crypto.randomUUID(),
    saved_at: '2026-06-01T10:00:00.000Z',
    ...overrides,
  }
}

function countRows(sql: string, ...bind: unknown[]): Promise<number> {
  return h.db
    .prepare(sql)
    .bind(...bind)
    .first<{ c: number }>()
    .then((row) => Number(row?.c ?? 0))
}

describe('Phase 3 export helpers', () => {
  test('merges local recovery drafts into a server snapshot with explicit pending warnings', () => {
    const userId = crypto.randomUUID()
    const noteId = crypto.randomUUID()
    const newDraftOp = crypto.randomUUID()
    const snapshot: ExportEnvelope = {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exported_at: '2026-06-01T09:00:00.000Z',
      includes_pending: false,
      notice: PERSONAL_DATA_NOTICE,
      labels: [
        {
          id: crypto.randomUUID(),
          name: 'Kerja',
          created_at: '2026-05-01T00:00:00.000Z',
          updated_at: '2026-05-01T00:00:00.000Z',
        },
      ],
      notes: [
        {
          id: noteId,
          type: 'checklist',
          title: 'Judul server',
          items: [
            { id: crypto.randomUUID(), text: 'Satu', checked: false, order: 0 },
            { id: crypto.randomUUID(), text: 'Dua', checked: true, order: 1 },
          ],
          color: 'sage',
          pinned: true,
          labelIds: [],
          revision: 4,
          archived_at: '2026-05-02T00:00:00.000Z',
          deleted_at: null,
          conflict_of_id: null,
          created_at: '2026-05-01T00:00:00.000Z',
          updated_at: '2026-05-03T00:00:00.000Z',
        } as unknown as Note,
      ],
    }
    const snapshotLabel = snapshot.labels[0]!
    snapshot.notes[0]!.labelIds = [snapshotLabel.id]

    const drafts: RecoveryDraft[] = [
      makeDraft({
        user_id: userId,
        note_id: noteId,
        base_revision: 4,
        saved_at: '2026-06-01T10:00:00.000Z',
        payload: {
          type: 'checklist',
          title: 'Judul lokal',
          items: [
            { id: crypto.randomUUID(), text: 'Satu lokal', checked: true, order: 0 },
            { id: crypto.randomUUID(), text: 'Dua', checked: false, order: 1 },
          ],
        },
      }),
      makeDraft({
        user_id: userId,
        note_id: null,
        operation_id: newDraftOp,
        base_revision: 0,
        saved_at: '2026-06-01T11:00:00.000Z',
        payload: { type: 'text', title: 'Draf baru', body: 'Belum tersinkron' },
      }),
      makeDraft({
        user_id: crypto.randomUUID(),
        note_id: crypto.randomUUID(),
        payload: { type: 'text', title: 'Akun lain', body: 'Tidak boleh masuk' },
      }),
    ]

    const merged = mergeExportWithDrafts(snapshot, drafts, userId, '2026-06-01T12:00:00.000Z')
    expect(merged.merged).toEqual({ updatedNotes: 1, addedNotes: 1, draftsIncluded: 2 })
    expect(merged.envelope).toMatchObject({
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exported_at: '2026-06-01T12:00:00.000Z',
      includes_pending: true,
    })
    expect(merged.envelope.notice).toContain(PENDING_DRAFT_NOTICE)
    expect(merged.envelope.notice).toContain('Personal data')
    expect(merged.envelope.notes).toHaveLength(2)

    const updated = merged.envelope.notes.find((note) => note.id === noteId) as any
    expect(updated).toMatchObject({
      type: 'checklist',
      title: 'Judul lokal',
      color: 'sage',
      pinned: true,
      labelIds: [snapshotLabel.id],
      archived_at: '2026-05-02T00:00:00.000Z',
      deleted_at: null,
      revision: 4,
      created_at: '2026-05-01T00:00:00.000Z',
      updated_at: '2026-06-01T10:00:00.000Z',
    })
    expect(updated.items.map((item: any) => [item.text, item.checked])).toEqual([
      ['Satu lokal', true],
      ['Dua', false],
    ])

    const added = merged.envelope.notes.find((note) => note.id === newDraftOp) as any
    expect(added).toMatchObject({
      type: 'text',
      title: 'Draf baru',
      body: 'Belum tersinkron',
      pinned: false,
      color: 'default',
      archived_at: null,
      deleted_at: null,
    })
    expect(JSON.stringify(merged.envelope)).not.toContain('Akun lain')
    // The input snapshot is never mutated.
    expect(snapshot.notes[0]?.title).toBe('Judul server')
    expect(snapshot.notes).toHaveLength(1)
    // Parsed output stays schema-valid JSON text.
    const reparsed = parseImportFileText(exportEnvelopeText(merged.envelope))
    expect(reparsed.ok).toBe(true)
  })

  test('partial offline cache export is always labelled as not a complete copy of all data', () => {
    const userId = crypto.randomUUID()
    const note = {
      id: crypto.randomUUID(),
      type: 'text',
      title: 'Cache saja',
      body: 'Dari perangkat',
      color: 'default',
      pinned: false,
      labelIds: [],
      revision: 1,
      archived_at: null,
      deleted_at: null,
      conflict_of_id: null,
      created_at: '2026-05-01T00:00:00.000Z',
      updated_at: '2026-05-01T00:00:00.000Z',
    } as unknown as Note
    const partial = buildPartialCacheExport({
      notes: [note],
      labels: [],
      userId,
      cacheIncomplete: true,
      exportedAt: '2026-06-01T12:00:00.000Z',
    })
    expect(partial.envelope.includes_pending).toBe(false)
    expect(partial.envelope.notice).toContain(PARTIAL_CACHE_NOTICE)
    expect(partial.envelope.notice).toContain('not a complete copy of all data')
    expect(partial.envelope.notice).toContain('marked incomplete')
    expect(partial.envelope.notes.map((entry) => entry.id)).toEqual([note.id])

    const withDraft = buildPartialCacheExport({
      notes: [note],
      labels: [],
      drafts: [
        makeDraft({
          user_id: userId,
          note_id: note.id,
          payload: { type: 'text', title: 'Cache lokal', body: 'Draf' },
        }),
      ],
      userId,
    })
    expect(withDraft.envelope.includes_pending).toBe(true)
    expect(withDraft.envelope.notice).toContain(PARTIAL_CACHE_NOTICE)
    expect(withDraft.envelope.notice).toContain(PENDING_DRAFT_NOTICE)
    expect(withDraft.envelope.notes[0]).toMatchObject({ title: 'Cache lokal', body: 'Draf' })
  })

  test('parseImportFileText rejects broken JSON and invalid schema without touching anything', () => {
    expect(parseImportFileText('{not json')).toMatchObject({ ok: false, code: 'invalid_json' })
    const wrongFormat = parseImportFileText(
      JSON.stringify({
        format: 'other',
        version: 1,
        exported_at: '2026-06-01T00:00:00.000Z',
        labels: [],
        notes: [],
      }),
    )
    expect(wrongFormat).toMatchObject({ ok: false, code: 'invalid_schema' })
    const valid = parseImportFileText(
      JSON.stringify({
        format: EXPORT_FORMAT,
        version: EXPORT_VERSION,
        exported_at: '2026-06-01T00:00:00.000Z',
        includes_pending: false,
        labels: [],
        notes: [],
      }),
    )
    expect(valid.ok).toBe(true)
  })
})

describe('Phase 3 logout policy', () => {
  test('online offers sync, download, and explicit discard; offline is honest local-only', () => {
    expect(describeLogoutPolicy({ offline: false, pendingCount: 2 })).toEqual({
      canSync: true,
      canDownload: true,
      requiresDiscardAck: true,
      requiresOfflineAck: false,
      revokesSession: true,
      localOnly: false,
    })
    expect(describeLogoutPolicy({ offline: false, pendingCount: 0 })).toEqual({
      canSync: false,
      canDownload: false,
      requiresDiscardAck: false,
      requiresOfflineAck: false,
      revokesSession: true,
      localOnly: false,
    })
    expect(describeLogoutPolicy({ offline: true, pendingCount: 1 })).toEqual({
      canSync: false,
      canDownload: true,
      requiresDiscardAck: true,
      requiresOfflineAck: true,
      revokesSession: false,
      localOnly: true,
    })
    expect(describeLogoutPolicy({ offline: true, pendingCount: 0 })).toMatchObject({
      canSync: false,
      requiresOfflineAck: true,
      localOnly: true,
      revokesSession: false,
    })
  })
})

describe('Phase 3 collections: labels, archive, trash, permanent delete', () => {
  test('label rename/delete keeps notes; archive/unarchive, trash/restore, permanent delete only from Trash', async () => {
    const { jar, user, browser } = await loginAs('phase3-collections')
    const labelA = await browser.api.createLabel({ operation_id: crypto.randomUUID(), name: 'Kerja' })
    const labelB = await browser.api.createLabel({ operation_id: crypto.randomUUID(), name: 'Pribadi' })
    expect(labelA.ok && labelB.ok).toBe(true)
    if (!labelA.ok || !labelB.ok) return
    const labelAId = labelA.data.label.id
    const labelBId = labelB.data.label.id

    const note = await h.createNote(jar, {
      title: 'Catatan kerja',
      body: 'Isi utuh',
      color: 'sky',
      pinned: true,
      labelIds: [labelAId],
    })
    const keepNote = await h.createNote(jar, { title: 'Catatan pribadi', labelIds: [labelBId] })
    await syncUserNotes(user.id, browser.api)

    // Rename label: notes keep their label reference and content.
    const renamed = await browser.api.renameLabel(labelAId, {
      operation_id: crypto.randomUUID(),
      name: 'Pekerjaan',
    })
    expect(renamed.ok).toBe(true)
    if (renamed.ok) expect(renamed.data.label.name).toBe('Pekerjaan')
    await syncUserNotes(user.id, browser.api)
    expect((await getCachedLabels(user.id)).map((entry) => entry.name).sort()).toEqual([
      'Pekerjaan',
      'Pribadi',
    ])
    expect((await getCachedNotes(user.id)).find((entry) => entry.id === note.id)?.labelIds).toEqual([
      labelAId,
    ])

    // Archive hides from the main list only; unarchive restores it.
    const archived = await browser.api.mutateNoteLifecycle(note.id, 'archive', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(archived.ok).toBe(true)
    if (!archived.ok) return
    expect(archived.data.note.archived_at).toBeTruthy()
    await syncUserNotes(user.id, browser.api)
    let cached = await getCachedNotes(user.id)
    expect(listArchivedNotes(cached).map((entry) => entry.id)).toEqual([note.id])
    expect(listTrashedNotes(cached)).toEqual([])

    const unarchived = await browser.api.mutateNoteLifecycle(note.id, 'unarchive', {
      operation_id: crypto.randomUUID(),
      base_revision: 2,
    })
    expect(unarchived.ok).toBe(true)
    if (!unarchived.ok) return
    expect(unarchived.data.note.archived_at).toBeNull()
    await syncUserNotes(user.id, browser.api)
    expect(listArchivedNotes(await getCachedNotes(user.id))).toEqual([])

    // Trash, restore (content intact), trash again, permanent delete only from Trash.
    const trashed = await browser.api.mutateNoteLifecycle(note.id, 'trash', {
      operation_id: crypto.randomUUID(),
      base_revision: 3,
    })
    expect(trashed.ok).toBe(true)
    if (!trashed.ok) return
    const deletedAt = trashed.data.note.deleted_at
    expect(deletedAt).toBeTruthy()
    await syncUserNotes(user.id, browser.api)
    expect(listTrashedNotes(await getCachedNotes(user.id)).map((entry) => entry.id)).toEqual([note.id])
    const retention = trashRetentionInfo(deletedAt as string, new Date())
    expect(retention?.expired).toBe(false)
    expect(retention?.daysRemaining).toBe(30)
    expect(Date.parse(deletedAt as string) + TRASH_RETENTION_MS).toBeGreaterThan(Date.now())

    const restored = await browser.api.mutateNoteLifecycle(note.id, 'restore', {
      operation_id: crypto.randomUUID(),
      base_revision: 4,
    })
    expect(restored.ok).toBe(true)
    if (!restored.ok) return
    expect(restored.data.note).toMatchObject({
      title: 'Catatan kerja',
      body: 'Isi utuh',
      color: 'sky',
      pinned: true,
      labelIds: [labelAId],
      archived_at: null,
      deleted_at: null,
    })

    // Permanent delete is rejected while active, allowed only after trashing.
    const premature = await browser.api.deleteNote(note.id, {
      operation_id: crypto.randomUUID(),
      base_revision: 5,
    })
    expect(premature).toMatchObject({ ok: false, status: 409, error: { code: 'CONFLICT' } })

    const trashAgain = await browser.api.mutateNoteLifecycle(note.id, 'trash', {
      operation_id: crypto.randomUUID(),
      base_revision: 5,
    })
    expect(trashAgain.ok).toBe(true)
    const deleteOp = crypto.randomUUID()
    const deleted = await browser.api.deleteNote(note.id, {
      operation_id: deleteOp,
      base_revision: 6,
    })
    expect(deleted).toMatchObject({ ok: true, data: { deleted: true, id: note.id } })
    await syncUserNotes(user.id, browser.api)
    cached = await getCachedNotes(user.id)
    expect(cached.map((entry) => entry.id)).toEqual([keepNote.id])
    expect(listTrashedNotes(cached)).toEqual([])

    // Deleting a label strips it from notes but keeps the notes themselves.
    const deletedLabel = await browser.api.deleteLabel(labelAId, { operation_id: crypto.randomUUID() })
    expect(deletedLabel).toMatchObject({ ok: true, data: { deleted: true, id: labelAId } })
    await syncUserNotes(user.id, browser.api)
    expect((await getCachedLabels(user.id)).map((entry) => entry.id)).toEqual([labelBId])
    expect((await getCachedNotes(user.id)).map((entry) => entry.id)).toEqual([keepNote.id])
    const sync = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')
    expect(sync.body.data.notes).toHaveLength(1)
    expect(sync.body.data.labels.map((entry: any) => entry.id)).toEqual([labelBId])
  })
})

describe('Phase 3 settings: preferences, export/import round-trip, delete account, offline local logout', () => {
  test('preferences persist; export/import preserves content, labels, colour, pin, archive and trash with fresh timer', async () => {
    const source = await loginAs('phase3-export-source')
    const prefs = await source.browser.api.updatePreferences({ lang: 'id', theme: 'dark' })
    expect(prefs.ok).toBe(true)
    if (prefs.ok) expect(prefs.data.user).toMatchObject({ lang: 'id', theme: 'dark' })
    const me = await source.browser.api.getMe()
    expect(me.ok && me.data.user).toMatchObject({ lang: 'id', theme: 'dark' })

    const labelA = await source.browser.api.createLabel({ operation_id: crypto.randomUUID(), name: 'Kerja' })
    const labelB = await source.browser.api.createLabel({ operation_id: crypto.randomUUID(), name: 'Pribadi' })
    expect(labelA.ok && labelB.ok).toBe(true)
    if (!labelA.ok || !labelB.ok) return
    const labelAId = labelA.data.label.id
    const labelBId = labelB.data.label.id

    const activeNote = await h.createNote(source.jar, {
      title: 'Aktif',
      body: 'Isi aktif',
      color: 'rose',
      pinned: true,
      labelIds: [labelAId],
    })
    const checklistRes = await h.api<any>(source.jar, 'POST', '/api/notes', {
      type: 'checklist',
      operation_id: crypto.randomUUID(),
      title: 'Arsip checklist',
      items: [{ id: crypto.randomUUID(), text: 'Satu', checked: true, order: 0 }],
      color: 'lavender',
      labelIds: [labelAId, labelBId],
    })
    expect(checklistRes.status).toBe(201)
    const checklist = checklistRes.body.data.note
    const archived = await source.browser.api.mutateNoteLifecycle(checklist.id, 'archive', {
      operation_id: crypto.randomUUID(),
      base_revision: checklist.revision,
    })
    expect(archived.ok).toBe(true)
    if (!archived.ok) return
    const archivedAt = archived.data.note.archived_at
    const trashMe = await h.createNote(source.jar, {
      title: 'Sampah lama',
      body: 'Masih di sampah',
      labelIds: [labelBId],
    })
    const trashed = await source.browser.api.mutateNoteLifecycle(trashMe.id, 'trash', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(trashed.ok).toBe(true)
    if (!trashed.ok) return
    const sourceDeletedAt = trashed.data.note.deleted_at

    const exported = await source.browser.api.exportData()
    expect(exported.ok).toBe(true)
    if (!exported.ok) return
    const envelope = exported.data.export
    expect(envelope).toMatchObject({
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      includes_pending: false,
    })
    expect(envelope.notes).toHaveLength(3)
    expect(envelope.labels).toHaveLength(2)
    const rawExport = JSON.stringify(envelope)
    expect(rawExport).not.toContain(source.user.id)
    expect(rawExport).not.toContain(source.identity.email)
    expect(rawExport).not.toContain(source.identity.sub)
    expect(rawExport).not.toContain('azkeep_session')

    const target = await loginAs('phase3-import-target')
    const existing = await h.createNote(target.jar, { title: 'Catatan lama', body: 'Jangan tertimpa' })
    await syncUserNotes(target.user.id, target.browser.api)

    const preview = await target.browser.api.importPreview(envelope)
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.data).toMatchObject({
      active_notes: 1,
      archived_notes: 1,
      trashed_notes: 1,
      labels: 2,
      within_quota: true,
    })

    const opId = crypto.randomUUID()
    const beforeCommit = Date.now()
    const commit = await target.browser.api.importCommit(opId, envelope)
    expect(commit.ok).toBe(true)
    if (!commit.ok) return
    expect(commit.status).toBe(201)
    expect(commit.data.imported).toMatchObject({
      total_notes: 3,
      active_notes: 1,
      archived_notes: 1,
      trashed_notes: 1,
      labels: 2,
      labels_created: 2,
      labels_reused: 0,
    })
    const replay = await target.browser.api.importCommit(opId, envelope)
    expect(replay.ok).toBe(true)
    if (replay.ok) {
      expect(replay.status).toBe(200)
      expect(replay.data).toEqual(commit.data)
    }

    await syncUserNotes(target.user.id, target.browser.api)
    const cached = await getCachedNotes(target.user.id)
    expect(cached).toHaveLength(4)
    const oldCopy = cached.find((entry) => entry.id === existing.id)
    expect(oldCopy).toMatchObject({ title: 'Catatan lama', body: 'Jangan tertimpa', revision: 1 })
    const cachedLabels = await getCachedLabels(target.user.id)
    const byName = new Map(cachedLabels.map((label) => [label.name, label]))
    const importedIds = cached.map((entry) => entry.id).filter((id) => id !== existing.id)
    for (const id of [activeNote.id, checklist.id, trashMe.id, labelAId, labelBId]) {
      expect(importedIds).not.toContain(id)
    }

    const importedActive = cached.find((entry) => entry.title === 'Aktif')!
    expect(importedActive).toMatchObject({
      type: 'text',
      body: 'Isi aktif',
      color: 'rose',
      pinned: true,
      archived_at: null,
      deleted_at: null,
      labelIds: [byName.get('Kerja')!.id],
    })

    const importedArchived = cached.find((entry) => entry.title === 'Arsip checklist') as any
    expect(importedArchived).toMatchObject({
      type: 'checklist',
      color: 'lavender',
      archived_at: archivedAt,
      deleted_at: null,
    })
    expect(importedArchived.items.map((item: any) => [item.text, item.checked])).toEqual([['Satu', true]])
    expect([...importedArchived.labelIds].sort()).toEqual(
      [byName.get('Kerja')!.id, byName.get('Pribadi')!.id].sort(),
    )

    const importedTrash = cached.find((entry) => entry.title === 'Sampah lama')!
    expect(importedTrash).toMatchObject({ body: 'Masih di sampah', archived_at: null })
    expect(importedTrash.deleted_at).toBeTruthy()
    expect(importedTrash.deleted_at).not.toBe(sourceDeletedAt)
    const importedDeletedMs = Date.parse(importedTrash.deleted_at as string)
    expect(importedDeletedMs).toBeGreaterThanOrEqual(beforeCommit - 5_000)
    expect(importedDeletedMs).toBeLessThanOrEqual(Date.now() + 5_000)
    expect(importedDeletedMs + TRASH_RETENTION_MS).toBeGreaterThan(beforeCommit)

    expect(listArchivedNotes(cached).map((entry) => entry.id)).toEqual([importedArchived.id])
    expect(listTrashedNotes(cached).map((entry) => entry.id)).toEqual([importedTrash.id])
    expect(trashRetentionInfo(importedTrash.deleted_at as string, new Date())?.daysRemaining).toBe(30)
  })

  test('delete account requires fresh reauth, clears local cache, revokes sessions, purges, and keeps the ledger', async () => {
    const { jar, user, identity, browser } = await loginAs('phase3-delete-account')
    const note = await h.createNote(jar, { title: 'Akan dihapus', body: 'Rahasia' })
    await h.api<any>(jar, 'POST', '/api/labels', { operation_id: crypto.randomUUID(), name: 'Label' })
    await syncUserNotes(user.id, browser.api)
    const draft = makeDraft({
      user_id: user.id,
      note_id: note.id,
      payload: { type: 'text', title: 'Draf', body: 'Belum tersinkron' },
    })
    await saveRecoveryDraft(user.id, draft)
    expect((await readUserCache(user.id)).drafts).toHaveLength(1)

    const noReauth = await browser.api.deleteAccount('DELETE')
    expect(noReauth).toMatchObject({ ok: false, status: 403, error: { code: 'REAUTH_REQUIRED' } })
    // A failed delete must leave local data untouched.
    expect((await getCachedNotes(user.id)).map((entry) => entry.id)).toEqual([note.id])
    expect(await listRecoveryDrafts(user.id)).toHaveLength(1)

    // Fresh reauth via Google OIDC mock (same account).
    const start = await h.rawFetch('/api/auth/reauth', { jar })
    expect(start.status).toBe(302)
    const authUrl = new URL(start.headers.get('location') as string)
    h.idp.nextIdentity = identity
    const authorize = await fetch(authUrl, { redirect: 'manual' })
    const callbackLocation = new URL(authorize.headers.get('location') as string)
    const callback = await h.rawFetch(`${callbackLocation.pathname}${callbackLocation.search}`, { jar })
    expect(callback.status).toBe(302)
    expect(callback.headers.get('location')).toBe('/settings?reauth=done')

    const status = await browser.api.getReauthStatus()
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect(status.data.reauth_valid).toBe(true)
      expect(status.data.window_ms).toBe(REAUTH_WINDOW_MS)
    }

    const deleted = await deleteAccountAndClearAccount(user.id, browser.api)
    expect(deleted.ok).toBe(true)
    if (!deleted.ok) return
    expect(deleted.data.deleted).toBe(true)
    const purgeAfterMs = Date.parse(deleted.data.purge_after)
    expect(purgeAfterMs).toBeGreaterThan(Date.now())

    // Local cache + drafts are gone immediately; session cookies are unusable.
    expect(await getCachedNotes(user.id)).toEqual([])
    expect(await getCachedLabels(user.id)).toEqual([])
    expect(await listRecoveryDrafts(user.id)).toEqual([])
    expect(await browser.api.getMe()).toMatchObject({ ok: false, status: 401 })
    expect(await countRows('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM deletion_ledger WHERE user_id = ?', user.id)).toBe(1)

    const summary = await runHousekeeping(h.env.DB, purgeAfterMs + 1_000)
    expect(summary.accountsPurged).toBeGreaterThanOrEqual(1)
    expect(await countRows('SELECT COUNT(*) AS c FROM users WHERE id = ?', user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?', user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM deletion_ledger WHERE user_id = ?', user.id)).toBe(1)

    // Re-login with the same Google identity stays blocked after purge.
    const freshJar = new CookieJar()
    const startAgain = await h.rawFetch('/api/auth/google', { jar: freshJar })
    expect(startAgain.status).toBe(302)
    const authAgain = new URL(startAgain.headers.get('location') as string)
    h.idp.nextIdentity = identity
    const authorizeAgain = await fetch(authAgain, { redirect: 'manual' })
    const cbAgain = new URL(authorizeAgain.headers.get('location') as string)
    const callbackAgain = await h.rawFetch(`${cbAgain.pathname}${cbAgain.search}`, { jar: freshJar })
    expect(callbackAgain.status).toBe(302)
    expect(callbackAgain.headers.get('location')).toBe('/auth?error=account_unavailable')
  })

  test('offline delete is refused without clearing cache; explicit local-only logout clears data honestly without revoking session', async () => {
    const { user, browser, online } = await loginAs('phase3-offline-local-logout')
    const created = await browser.api.createNote({
      type: 'text',
      operation_id: crypto.randomUUID(),
      title: 'Offline lokal',
      body: 'Tetap di server',
    })
    expect(created.ok).toBe(true)
    await syncUserNotes(user.id, browser.api)
    await saveRecoveryDraft(
      user.id,
      makeDraft({
        user_id: user.id,
        note_id: null,
        base_revision: 0,
        payload: { type: 'text', title: 'Draf offline', body: 'Belum tersinkron' },
      }),
    )
    expect(await getCachedNotes(user.id)).toHaveLength(1)
    expect(await listRecoveryDrafts(user.id)).toHaveLength(1)

    online.value = false
    const refused = await deleteAccountAndClearAccount(user.id, browser.api)
    expect(refused).toMatchObject({
      ok: false,
      status: null,
      error: { code: 'OFFLINE_READ_ONLY' },
    })
    // Refused delete keeps cache and drafts intact.
    expect(await getCachedNotes(user.id)).toHaveLength(1)
    expect(await listRecoveryDrafts(user.id)).toHaveLength(1)

    await discardLocalAccount(user.id)
    expect(await getCachedNotes(user.id)).toEqual([])
    expect(await listRecoveryDrafts(user.id)).toEqual([])

    // Offline local logout cannot revoke the server session: it remains valid online.
    online.value = true
    expect(await browser.api.getMe()).toMatchObject({ ok: true })
    expect(BETA_LIMITS.maxNotesPerAccount).toBe(2000)
    expect(BETA_LIMITS.maxAccountBytes).toBe(20 * 1024 * 1024)
  })
})
