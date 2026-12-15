import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { BETA_LIMITS } from '@/shared/constants'
import { CookieJar, createTestHarness, type TestHarness } from '../helpers/harness'

let h: TestHarness

beforeAll(async () => {
  h = await createTestHarness()
})
afterAll(async () => {
  await h.close()
})

async function newJar(sub: string) {
  const jar = new CookieJar()
  const { user } = await h.login({ sub, email: `${sub}@example.test`, name: sub }, jar)
  return { jar, userId: user.id }
}

async function countNotes(userId: string) {
  const row = await h.db.prepare('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?').bind(userId).first<{ c: number }>()
  return Number(row?.c ?? 0)
}

describe('F07 conflict handling: edit-vs-edit, trash, permanent delete, checklists', () => {
  test('stale edit creates one conflict copy, leaves server note untouched, and retries never duplicate', async () => {
    const { jar, userId } = await newJar('conflict-edit')
    const note = await h.createNote(jar, { title: 'Asli', body: 'Isi awal' })
    expect(note.revision).toBe(1)

    const first = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      title: 'Versi perangkat A',
      body: 'Isi perangkat A',
    })
    expect(first.status).toBe(200)
    expect(first.body.data.outcome).toBe('updated')
    expect(first.body.data.note.revision).toBe(2)

    const staleOp = crypto.randomUUID()
    const staleBody = {
      operation_id: staleOp,
      base_revision: 1,
      title: 'Versi perangkat B',
      body: 'Isi perangkat B',
      color: 'sage',
      pinned: true,
    }
    const conflict = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, staleBody)
    expect(conflict.status).toBe(200)
    expect(conflict.body.data.outcome).toBe('conflict')
    expect(conflict.body.data.reason).toBe('revision_mismatch')
    expect(conflict.body.data.note).toMatchObject({
      id: note.id,
      revision: 2,
      title: 'Versi perangkat A',
      body: 'Isi perangkat A',
    })
    const copy = conflict.body.data.conflict_note
    expect(copy.id).not.toBe(note.id)
    expect(copy).toMatchObject({
      title: 'Versi perangkat B',
      body: 'Isi perangkat B',
      revision: 1,
      color: 'sage',
      pinned: true,
      conflict_of_id: note.id,
      archived_at: null,
      deleted_at: null,
    })
    expect(copy.type).toBe('text')

    // Original remains at revision 2; conflict copy is a new active note at revision 1.
    const originalAfter = await h.api<any>(jar, 'GET', `/api/notes/${note.id}`)
    expect(originalAfter.body.data.note.revision).toBe(2)
    expect(originalAfter.body.data.note.title).toBe('Versi perangkat A')
    expect((await h.api<any>(jar, 'GET', `/api/notes/${copy.id}`)).status).toBe(200)
    expect(await countNotes(userId)).toBe(2)

    // Retrying the same operation_id returns the exact same conflict copy, even with a different body.
    const retry = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      ...staleBody,
      title: 'Retry payload must be ignored',
    })
    expect(retry.status).toBe(200)
    expect(retry.body.data.outcome).toBe('conflict')
    expect(retry.body.data.conflict_note.id).toBe(copy.id)
    expect(retry.body.data.conflict_note.title).toBe('Versi perangkat B')
    expect(retry.body.data.note.revision).toBe(2)
    expect(await countNotes(userId)).toBe(2)

    // A fresh operation with the now-current revision edits the original normally.
    const next = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 2,
      title: 'Versi gabungan',
    })
    expect(next.status).toBe(200)
    expect(next.body.data.outcome).toBe('updated')
    expect(next.body.data.note.revision).toBe(3)
  })

  test('editing a trashed note returns in_trash conflict copy with current server note', async () => {
    const { jar, userId } = await newJar('conflict-trash')
    const note = await h.createNote(jar, { title: 'Segera sampah', body: 'Isi' })
    const trashed = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/trash`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(trashed.status).toBe(200)
    expect(trashed.body.data.note.revision).toBe(2)

    const editOp = crypto.randomUUID()
    const conflict = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: editOp,
      base_revision: 1,
      title: 'Diedit saat dibuang',
      body: 'Tetap ingin disimpan',
    })
    expect(conflict.status).toBe(200)
    expect(conflict.body.data).toMatchObject({ outcome: 'conflict', reason: 'in_trash' })
    expect(conflict.body.data.note).toMatchObject({ id: note.id, revision: 2 })
    expect(conflict.body.data.note.deleted_at).toBeTruthy()
    expect(conflict.body.data.conflict_note).toMatchObject({
      title: 'Diedit saat dibuang',
      body: 'Tetap ingin disimpan',
      conflict_of_id: note.id,
      revision: 1,
    })
    expect(conflict.body.data.conflict_note.deleted_at).toBeNull()

    const retry = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: editOp,
      base_revision: 1,
      title: 'Retry',
    })
    expect(retry.body.data.conflict_note.id).toBe(conflict.body.data.conflict_note.id)
    expect(await countNotes(userId)).toBe(2)
  })

  test('editing after permanent delete returns deleted_permanently and never resurrects the old id', async () => {
    const { jar, userId } = await newJar('conflict-delete')
    const note = await h.createNote(jar, { title: 'Akan hilang', body: 'Isi lama' })
    await h.api<any>(jar, 'POST', `/api/notes/${note.id}/trash`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    const deleted = await h.api<any>(jar, 'DELETE', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 2,
    })
    expect(deleted.status).toBe(200)

    const lateOp = crypto.randomUUID()
    const late = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: lateOp,
      base_revision: 2,
      title: 'Draf tertinggal',
      body: 'Jangan hilang',
    })
    expect(late.status).toBe(200)
    expect(late.body.data).toMatchObject({ outcome: 'conflict', reason: 'deleted_permanently', note: null })
    const copy = late.body.data.conflict_note
    expect(copy.id).not.toBe(note.id)
    expect(copy.conflict_of_id).toBe(note.id)
    expect(copy).toMatchObject({ title: 'Draf tertinggal', body: 'Jangan hilang', revision: 1 })
    expect(copy.deleted_at).toBeNull()

    // The old ID stays permanently gone and is never reissued.
    expect((await h.api<any>(jar, 'GET', `/api/notes/${note.id}`)).status).toBe(404)
    expect(await countNotes(userId)).toBe(1)

    const retry = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: lateOp,
      base_revision: 2,
      title: 'Ubah retry',
    })
    expect(retry.status).toBe(200)
    expect(retry.body.data).toMatchObject({ outcome: 'conflict', reason: 'deleted_permanently' })
    expect(retry.body.data.conflict_note.id).toBe(copy.id)
    expect(retry.body.data.conflict_note.title).toBe('Draf tertinggal')
    expect(await countNotes(userId)).toBe(1)

    // A different operation with a nonexistent UUID does not create anything (404, no tombstone).
    const unknown = await h.api<any>(jar, 'PATCH', `/api/notes/${crypto.randomUUID()}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      title: 'Hantu',
    })
    expect(unknown.status).toBe(404)
    expect(await countNotes(userId)).toBe(1)
  })

  test('checklist conflict copy preserves item IDs, checked state, and order', async () => {
    const { jar } = await newJar('conflict-checklist')
    const itemA = { id: crypto.randomUUID(), text: 'Pertama', checked: false, order: 0 }
    const itemB = { id: crypto.randomUUID(), text: 'Kedua', checked: false, order: 1 }
    const created = await h.api<any>(jar, 'POST', '/api/notes', {
      type: 'checklist',
      operation_id: crypto.randomUUID(),
      title: 'Daftar',
      items: [itemA, itemB],
    })
    expect(created.status).toBe(201)
    const note = created.body.data.note

    // Another device checks the first item and updates the title.
    const winner = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      title: 'Daftar dari A',
      items: [
        { ...itemA, checked: true, order: 0 },
        { ...itemB, text: 'Kedua diubah A', order: 1 },
      ],
      labelIds: [],
    })
    expect(winner.status).toBe(200)
    expect(winner.body.data.note.revision).toBe(2)

    // Stale offline device reorders its items and checks the second one.
    const conflict = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      items: [
        { ...itemB, checked: true, order: 0 },
        { ...itemA, text: 'Pertama dari B', checked: false, order: 1 },
      ],
    })
    expect(conflict.status).toBe(200)
    expect(conflict.body.data.outcome).toBe('conflict')
    expect(conflict.body.data.reason).toBe('revision_mismatch')
    const copy = conflict.body.data.conflict_note
    expect(copy.type).toBe('checklist')
    expect(copy.conflict_of_id).toBe(note.id)
    expect(copy.title).toBe('Daftar dari A')
    expect(copy.items).toEqual([
      { ...itemB, checked: true, order: 0 },
      { ...itemA, text: 'Pertama dari B', checked: false, order: 1 },
    ])
    expect(conflict.body.data.note.items).toEqual([
      { ...itemA, checked: true, order: 0 },
      { ...itemB, text: 'Kedua diubah A', order: 1 },
    ])
  })

  test('conflict copy respects the 2000-note quota and is not silently dropped', async () => {
    const { jar, userId } = await newJar('conflict-quota')
    const note = await h.createNote(jar, { title: 'Asli', body: 'Isi' })
    const winner = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      title: 'Pemenang',
    })
    expect(winner.status).toBe(200)

    // Fill the account to exactly 2000 notes using direct rows.
    const nowIso = new Date().toISOString()
    const insert = h.db.prepare(
      `INSERT INTO notes (id, user_id, type, title, body_text, items_json, color, pinned, revision, byte_size,
        archived_at, deleted_at, conflict_of_id, created_at, updated_at, seq)
       VALUES (?, ?, 'text', '', '', NULL, 'default', 0, 1, 1, NULL, NULL, NULL, ?, ?, ?)`,
    )
    const fillers: string[] = []
    const toInsert = BETA_LIMITS.maxNotesPerAccount - 1
    for (let i = 0; i < toInsert; i += 1) {
      const id = crypto.randomUUID()
      fillers.push(id)
      await insert.bind(id, userId, nowIso, nowIso, 100 + i).run()
    }
    await h.db
      .prepare('UPDATE user_sync_counters SET last_seq = ? WHERE user_id = ?')
      .bind(100 + toInsert, userId)
      .run()

    const conflictOp = crypto.randomUUID()
    const quotaConflict = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: conflictOp,
      base_revision: 1,
      title: 'Draf saat penuh',
    })
    expect(quotaConflict.status).toBe(413)
    expect(quotaConflict.body.error.code).toBe('QUOTA_EXCEEDED')
    expect(await countNotes(userId)).toBe(BETA_LIMITS.maxNotesPerAccount)
    // Original serialized response not saved: retry could still run once quota is available.
    const ledger = await h.db
      .prepare('SELECT operation_id FROM operation_ledger WHERE user_id = ? AND operation_id = ?')
      .bind(userId, conflictOp)
      .first()
    expect(ledger).toBeNull()

    // Free one slot; the exact same operation now produces one conflict copy.
    await h.db.prepare('DELETE FROM notes WHERE id = ?').bind(fillers[0]).run()
    const retried = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: conflictOp,
      base_revision: 1,
      title: 'Draf saat penuh',
    })
    expect(retried.status).toBe(200)
    expect(retried.body.data.outcome).toBe('conflict')
    expect(retried.body.data.conflict_note.title).toBe('Draf saat penuh')
    expect(await countNotes(userId)).toBe(BETA_LIMITS.maxNotesPerAccount)
    // Further retries replay the conflict and do not consume another slot.
    const replay = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: conflictOp,
      base_revision: 1,
      title: 'Abaikan',
    })
    expect(replay.body.data.conflict_note.id).toBe(retried.body.data.conflict_note.id)
    expect(await countNotes(userId)).toBe(BETA_LIMITS.maxNotesPerAccount)
  })
})

describe('F05 idempotency across retries and lifecycle conflict codes', () => {
  test('repeated create with same operation_id never duplicates after subsequent edits', async () => {
    const { jar, userId } = await newJar('idem-create')
    const createOp = crypto.randomUUID()
    const body = { type: 'text', operation_id: createOp, title: 'Sekali', body: 'Satu kali' }
    const created = await h.api<any>(jar, 'POST', '/api/notes', body)
    expect(created.status).toBe(201)
    const noteId = created.body.data.note.id
    const edited = await h.api<any>(jar, 'PATCH', `/api/notes/${noteId}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      title: 'Diedit',
    })
    expect(edited.status).toBe(200)

    for (let i = 0; i < 3; i += 1) {
      const retry = await h.api<any>(jar, 'POST', '/api/notes', body)
      expect(retry.status).toBe(200)
      expect(retry.body.data.note.id).toBe(noteId)
    }
    expect(await countNotes(userId)).toBe(1)
    const current = await h.api<any>(jar, 'GET', `/api/notes/${noteId}`)
    expect(current.body.data.note).toMatchObject({ revision: 2, title: 'Diedit' })

    // Reusing an operation_id for a label create is replayed from the same ledger, not re-executed.
    const labelOp = crypto.randomUUID()
    const label = await h.api<any>(jar, 'POST', '/api/labels', { operation_id: labelOp, name: 'Sekali Label' })
    expect(label.status).toBe(201)
    const labelRetry = await h.api<any>(jar, 'POST', '/api/labels', { operation_id: labelOp, name: 'Sekali Label' })
    expect(labelRetry.status).toBe(200)
    expect(labelRetry.body.data.label.id).toBe(label.body.data.label.id)
    const labelCount = await h.db.prepare('SELECT COUNT(*) AS c FROM labels WHERE user_id = ?').bind(userId).first<{ c: number }>()
    expect(Number(labelCount?.c)).toBe(1)
  })

  test('lifecycle stale base_revision and deleting active note return 409 CONFLICT details', async () => {
    const { jar } = await newJar('lifecycle-conflict')
    const note = await h.createNote(jar, { title: 'X', body: 'Y' })
    const archived = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/archive`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(archived.status).toBe(200)
    const stale = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/trash`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(stale.status).toBe(409)
    expect(stale.body.error.code).toBe('CONFLICT')
    expect(stale.body.error.details).toMatchObject({ outcome: 'revision_mismatch' })
    expect(stale.body.error.details.note.revision).toBe(2)

    const activeDelete = await h.api<any>(jar, 'DELETE', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 2,
    })
    expect(activeDelete.status).toBe(409)
    expect(activeDelete.body.error.details.note.deleted_at).toBeNull()
  })
})
