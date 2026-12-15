import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { BETA_LIMITS } from '@/shared/constants'
import { computeNoteByteSize } from '@/shared/quota'
import { runHousekeeping } from '@/server/db/housekeeping'
import { scheduled } from '@/server/scheduled'
import { CookieJar, createTestHarness, type TestHarness } from '../helpers/harness'

let h: TestHarness

beforeAll(async () => {
  h = await createTestHarness()
})
afterAll(async () => {
  await h.close()
})

function textNote(overrides: Record<string, unknown> = {}) {
  return {
    type: 'text',
    operation_id: crypto.randomUUID(),
    title: 'Judul',
    body: 'Isi',
    ...overrides,
  }
}

function checklistNote(overrides: Record<string, unknown> = {}) {
  return {
    type: 'checklist',
    operation_id: crypto.randomUUID(),
    title: 'Daftar',
    items: [
      { id: crypto.randomUUID(), text: 'Satu', checked: false, order: 0 },
      { id: crypto.randomUUID(), text: 'Dua', checked: true, order: 1 },
    ],
    ...overrides,
  }
}

async function newJar(sub: string) {
  const jar = new CookieJar()
  const { user } = await h.login({ sub, email: `${sub}@example.test`, name: sub }, jar)
  return { jar, userId: user.id }
}

describe('notes CRUD, text/checklist validation (F03/F04 basics)', () => {
  test('text notes keep Unicode content, optional title, revisions, and idempotent create/retry', async () => {
    const { jar, userId } = await newJar('notes-text')
    const operationId = crypto.randomUUID()
    const createBody = textNote({ operation_id: operationId, title: '  رحلة 🌏 日本  ', body: 'Baris satu\nBaris dua — émoji 🚀\n<script>alert("x")</script>' })
    const first = await h.api<any>(jar, 'POST', '/api/notes', createBody)
    expect(first.status).toBe(201)
    const note = first.body.data.note
    expect(note).toMatchObject({
      type: 'text',
      title: '  رحلة 🌏 日本  ',
      body: 'Baris satu\nBaris dua — émoji 🚀\n<script>alert("x")</script>',
      revision: 1,
      pinned: false,
      color: 'default',
      archived_at: null,
      deleted_at: null,
      conflict_of_id: null,
    })

    const retry = await h.api<any>(jar, 'POST', '/api/notes', createBody)
    expect(retry.status).toBe(200)
    expect(retry.body.data.note.id).toBe(note.id)
    const count = await h.db.prepare('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?').bind(userId).first<{ c: number }>()
    expect(Number(count?.c ?? 1)).toBe(1)

    const fetched = await h.api<any>(jar, 'GET', `/api/notes/${note.id}`)
    expect(fetched.status).toBe(200)
    expect(fetched.body.data.note.body).toBe(note.body)

    // Note without a title is valid when body exists.
    const untitled = await h.api<any>(jar, 'POST', '/api/notes', textNote({ title: '', body: 'Tanpa judul' }))
    expect(untitled.status).toBe(201)
    expect(untitled.body.data.note.title).toBe('')

    // Partial update increments revision; stale/omitted type fields are handled safely.
    const patchOp = crypto.randomUUID()
    const patch = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: patchOp,
      base_revision: 1,
      title: 'Judul baru',
      pinned: true,
      color: 'sage',
    })
    expect(patch.status).toBe(200)
    expect(patch.body.data).toMatchObject({ outcome: 'updated' })
    expect(patch.body.data.note).toMatchObject({ title: 'Judul baru', body: note.body, revision: 2, pinned: true, color: 'sage' })
    // Replay of the same operation_id returns the stored result without bumping revision.
    const patchRetry = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: patchOp,
      base_revision: 1,
      title: 'Should be ignored',
    })
    expect(patchRetry.status).toBe(200)
    expect(patchRetry.body.data.note.revision).toBe(2)
    expect(patchRetry.body.data.note.title).toBe('Judul baru')

    // Validation failures: empty new note, too long fields, empty update, unknown keys.
    expect((await h.api<any>(jar, 'POST', '/api/notes', textNote({ title: '  ', body: '\n' }))).status).toBe(422)
    expect((await h.api<any>(jar, 'POST', '/api/notes', textNote({ title: 'x'.repeat(BETA_LIMITS.maxTitleChars + 1) }))).status).toBe(422)
    expect((await h.api<any>(jar, 'POST', '/api/notes', textNote({ body: 'x'.repeat(BETA_LIMITS.maxBodyChars + 1) }))).status).toBe(422)
    expect((await h.api<any>(jar, 'POST', '/api/notes', textNote({ color: 'neon' }))).status).toBe(422)
    expect((await h.api<any>(jar, 'POST', '/api/notes', textNote({ operation_id: 'not-uuid' }))).status).toBe(422)
    expect((await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, { operation_id: crypto.randomUUID(), base_revision: 2 })).status).toBe(422)
    expect((await h.api<any>(jar, 'POST', '/api/notes', { ...textNote(), unexpected: true })).status).toBe(422)
    expect((await h.api<any>(jar, 'POST', '/api/notes', { type: 'text', operation_id: crypto.randomUUID(), title: 't', body: 'b', items: [] })).status).toBe(422)
  })

  test('checklist notes keep stable item IDs, checked state, and order across updates and retries', async () => {
    const { jar } = await newJar('notes-checklist')
    const items = [
      { id: '11111111-1111-4111-8111-111111111111', text: 'Pertama', checked: false, order: 0 },
      { id: '22222222-2222-4222-8222-222222222222', text: 'Kedua ✅', checked: true, order: 1 },
      { id: '33333333-3333-4333-8333-333333333333', text: 'Ketiga', checked: false, order: 2 },
    ]
    const createOp = crypto.randomUUID()
    const created = await h.api<any>(jar, 'POST', '/api/notes', checklistNote({ title: 'Tugas', items, operation_id: createOp }))
    expect(created.status).toBe(201)
    const note = created.body.data.note
    expect(note.type).toBe('checklist')
    expect(note.items.map((item: any) => item.id)).toEqual(items.map((item) => item.id))

    // Toggle item 0 and reorder item 2 to the top; stable IDs preserved.
    const updatedItems = [
      { ...items[0], checked: true, order: 1 },
      { ...items[1], order: 2 },
      { ...items[2], text: 'Ketiga di atas', order: 0 },
    ]
    const patchOp = crypto.randomUUID()
    const patchBody = { operation_id: patchOp, base_revision: 1, items: updatedItems }
    const patched = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, patchBody)
    expect(patched.status).toBe(200)
    expect(patched.body.data.note.revision).toBe(2)
    expect(patched.body.data.note.items).toEqual([
      { ...items[2], text: 'Ketiga di atas', order: 0 },
      { ...items[0], checked: true, order: 1 },
      { ...items[1], order: 2 },
    ])

    const retry = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, patchBody)
    expect(retry.status).toBe(200)
    expect(retry.body.data.note.revision).toBe(2)
    expect(retry.body.data.note.items).toHaveLength(3)

    // Type is stable after creation.
    expect((await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 2,
      body: 'Tidak boleh untuk checklist',
    })).status).toBe(422)

    // Checklist validation: duplicate ids/orders, item limit, item text limit.
    const tooMany = Array.from({ length: BETA_LIMITS.maxChecklistItems + 1 }, (_, index) => ({
      id: crypto.randomUUID(),
      text: `Item ${index}`,
      checked: false,
      order: Math.min(index, BETA_LIMITS.maxChecklistItems - 1),
    }))
    expect((await h.api<any>(jar, 'POST', '/api/notes', checklistNote({ items: tooMany }))).status).toBe(422)
    expect((await h.api<any>(jar, 'POST', '/api/notes', checklistNote({
      items: [
        { id: items[0]!.id, text: 'a', checked: false, order: 0 },
        { id: items[0]!.id, text: 'b', checked: false, order: 1 },
      ],
    }))).status).toBe(422)
    expect((await h.api<any>(jar, 'POST', '/api/notes', checklistNote({
      items: [
        { id: items[0]!.id, text: 'a', checked: false, order: 0 },
        { id: items[1]!.id, text: 'b', checked: false, order: 0 },
      ],
    }))).status).toBe(422)
    expect((await h.api<any>(jar, 'POST', '/api/notes', checklistNote({
      items: [{ id: items[0]!.id, text: 'x'.repeat(BETA_LIMITS.maxChecklistItemChars + 1), checked: false, order: 0 }],
    }))).status).toBe(422)
    expect((await h.api<any>(jar, 'POST', '/api/notes', checklistNote({ items: [] , title: '' }))).status).toBe(422)
  })
})

describe('labels (F09 server behaviour)', () => {
  test('label CRUD, case-insensitive uniqueness, note association, and safe delete', async () => {
    const { jar, userId } = await newJar('labels-user')
    const createOp = crypto.randomUUID()
    const created = await h.api<any>(jar, 'POST', '/api/labels', { operation_id: createOp, name: '  Pekerjaan  ' })
    expect(created.status).toBe(201)
    expect(created.body.data.label.name).toBe('Pekerjaan')
    const label = created.body.data.label

    const retry = await h.api<any>(jar, 'POST', '/api/labels', { operation_id: createOp, name: 'Pekerjaan' })
    expect(retry.status).toBe(200)
    expect(retry.body.data.label.id).toBe(label.id)

    const duplicate = await h.api<any>(jar, 'POST', '/api/labels', { operation_id: crypto.randomUUID(), name: 'pekerjaan' })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.error.code).toBe('CONFLICT')

    const second = await h.api<any>(jar, 'POST', '/api/labels', { operation_id: crypto.randomUUID(), name: 'Pribadi' })
    expect(second.status).toBe(201)
    const secondLabel = second.body.data.label

    const renamed = await h.api<any>(jar, 'PATCH', `/api/labels/${secondLabel.id}`, {
      operation_id: crypto.randomUUID(),
      name: 'Keluarga',
    })
    expect(renamed.status).toBe(200)
    expect(renamed.body.data.label.name).toBe('Keluarga')
    expect((await h.api<any>(jar, 'PATCH', `/api/labels/${secondLabel.id}`, {
      operation_id: crypto.randomUUID(),
      name: 'pekerjaan',
    })).status).toBe(409)
    expect((await h.api<any>(jar, 'PATCH', '/api/labels/not-a-uuid', {
      operation_id: crypto.randomUUID(),
      name: 'X',
    })).status).toBe(404)

    const note = await h.createNote(jar, { title: 'Dengan label', labelIds: [label.id, secondLabel.id] })
    expect(note.labelIds.sort()).toEqual([label.id, secondLabel.id].sort())

    const unknownLabel = await h.api<any>(jar, 'POST', '/api/notes', textNote({
      labelIds: [crypto.randomUUID()],
    }))
    expect(unknownLabel.status).toBe(422)

    const list = await h.api<any>(jar, 'GET', '/api/labels')
    expect(list.status).toBe(200)
    expect(list.body.data.labels.map((item: any) => item.name)).toEqual(['Keluarga', 'Pekerjaan'])

    const deleteOp = crypto.randomUUID()
    const deleted = await h.api<any>(jar, 'DELETE', `/api/labels/${label.id}`, { operation_id: deleteOp })
    expect(deleted.status).toBe(200)
    expect(deleted.body.data).toEqual({ deleted: true, id: label.id })
    const replayDelete = await h.api<any>(jar, 'DELETE', `/api/labels/${label.id}`, { operation_id: deleteOp })
    expect(replayDelete.status).toBe(200)
    expect(replayDelete.body.data).toEqual({ deleted: true, id: label.id })

    // Note remains intact with its content; only the label relation is gone.
    const fetched = await h.api<any>(jar, 'GET', `/api/notes/${note.id}`)
    expect(fetched.status).toBe(200)
    expect(fetched.body.data.note.title).toBe('Dengan label')
    expect(fetched.body.data.note.body).toBe('Isi catatan uji')
    expect(fetched.body.data.note.labelIds).toEqual([secondLabel.id])

    const sync = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')
    expect(sync.body.data.labels.map((item: any) => item.id)).toEqual([secondLabel.id])
    expect(sync.body.data.deleted_label_ids).toContain(label.id)
    expect(sync.body.data.tombstones.some((item: any) => item.entity_type === 'label' && item.entity_id === label.id)).toBe(true)

    const labelsCount = await h.db.prepare('SELECT COUNT(*) AS c FROM labels WHERE user_id = ?').bind(userId).first<{ c: number }>()
    expect(Number(labelsCount?.c ?? 0)).toBe(1)
  })

  test('label quota is 100 per account', async () => {
    const { jar } = await newJar('labels-quota')
    for (let i = 0; i < BETA_LIMITS.maxLabelsPerAccount; i += 1) {
      const result = await h.api<any>(jar, 'POST', '/api/labels', {
        operation_id: crypto.randomUUID(),
        name: `Label ${i}`,
      })
      expect(result.status).toBe(201)
    }
    const over = await h.api<any>(jar, 'POST', '/api/labels', {
      operation_id: crypto.randomUUID(),
      name: 'Label over',
    })
    expect(over.status).toBe(422)
    expect(over.body.error.code).toBe('QUOTA_EXCEEDED')
  })
})

describe('beta quota (server-side, atomic)', () => {
  test('rejects the 2001st note with 413 QUOTA_EXCEEDED and keeps existing notes intact', async () => {
    const { jar, userId } = await newJar('quota-count')
    const nowIso = new Date().toISOString()
    const insert = h.db.prepare(
      `INSERT INTO notes (id, user_id, type, title, body_text, items_json, color, pinned, revision, byte_size,
        archived_at, deleted_at, conflict_of_id, created_at, updated_at, seq)
       VALUES (?, ?, 'text', '', '', NULL, 'default', 0, 1, 1, NULL, NULL, NULL, ?, ?, ?)`,
    )
    for (let i = 0; i < BETA_LIMITS.maxNotesPerAccount - 1; i += 1) {
      await insert.bind(crypto.randomUUID(), userId, nowIso, nowIso, i + 1).run()
    }
    await h.db.prepare(
      'INSERT INTO user_sync_counters (user_id, last_seq, min_retained_seq) VALUES (?, ?, 0) ON CONFLICT(user_id) DO UPDATE SET last_seq = excluded.last_seq',
    ).bind(userId, BETA_LIMITS.maxNotesPerAccount - 1).run()

    const note2000 = await h.api<any>(jar, 'POST', '/api/notes', textNote({ title: 'Terakhir' }))
    expect(note2000.status).toBe(201)
    const note2001 = await h.api<any>(jar, 'POST', '/api/notes', textNote({ title: 'Tidak boleh' }))
    expect(note2001.status).toBe(413)
    expect(note2001.body.error.code).toBe('QUOTA_EXCEEDED')
    expect(note2001.body.error.details.quota.noteCount).toBe(BETA_LIMITS.maxNotesPerAccount + 1)

    const count = await h.db.prepare('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?').bind(userId).first<{ c: number }>()
    expect(Number(count?.c ?? 0)).toBe(BETA_LIMITS.maxNotesPerAccount)
  })

  test('rejects notes exceeding the 20 MiB account byte limit with 413', async () => {
    const { jar, userId } = await newJar('quota-bytes')
    const nowIso = new Date().toISOString()
    await h.db.prepare(
      `INSERT INTO notes (id, user_id, type, title, body_text, items_json, color, pinned, revision, byte_size,
        archived_at, deleted_at, conflict_of_id, created_at, updated_at, seq)
       VALUES (?, ?, 'text', '', '', NULL, 'default', 0, 1, ?, NULL, NULL, NULL, ?, ?, 1)`,
    ).bind(crypto.randomUUID(), userId, BETA_LIMITS.maxAccountBytes - 10, nowIso, nowIso).run()
    await h.db.prepare('INSERT INTO user_sync_counters (user_id, last_seq, min_retained_seq) VALUES (?, 1, 0)').bind(userId).run()

    const result = await h.api<any>(jar, 'POST', '/api/notes', textNote({ title: 'Besar', body: 'x'.repeat(500) }))
    expect(result.status).toBe(413)
    expect(result.body.error.code).toBe('QUOTA_EXCEEDED')
    expect(result.body.error.message).toContain(String(BETA_LIMITS.maxAccountBytes))
  })

  test('byte_size matches the shared quota calculator for text and checklist notes', async () => {
    const { jar } = await newJar('quota-size')
    const note = await h.createNote(jar, { title: 'Ukuran', body: 'Isi 🌏', color: 'sand', pinned: true })
    const row = await h.db.prepare('SELECT byte_size FROM notes WHERE id = ?').bind(note.id).first<{ byte_size: number }>()
    expect(Number(row?.byte_size)).toBe(computeNoteByteSize({
      type: 'text',
      title: 'Ukuran',
      body: 'Isi 🌏',
      color: 'sand',
      pinned: true,
      labelIds: [],
      archived_at: null,
      deleted_at: null,
    }))
  })
})

describe('lifecycle: archive, trash, restore, permanent delete, tombstones', () => {
  test('archive/unarchive/trash/restore/delete enforce base_revision and are idempotent by operation_id', async () => {
    const { jar } = await newJar('lifecycle')
    const note = await h.createNote(jar, { title: 'Siklus', body: 'Isi siklus' })
    const meta = () => ({ operation_id: crypto.randomUUID(), base_revision: note.revision + 0 })

    // Active note cannot be permanently deleted before trashing.
    const earlyDelete = await h.api<any>(jar, 'DELETE', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(earlyDelete.status).toBe(409)

    const archiveOp = crypto.randomUUID()
    const archived = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/archive`, { operation_id: archiveOp, base_revision: 1 })
    expect(archived.status).toBe(200)
    expect(archived.body.data.note.revision).toBe(2)
    expect(archived.body.data.note.archived_at).toBeTruthy()
    const archiveRetry = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/archive`, { operation_id: archiveOp, base_revision: 1 })
    expect(archiveRetry.status).toBe(200)
    expect(archiveRetry.body.data.note.revision).toBe(2)

    const stale = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/unarchive`, { operation_id: crypto.randomUUID(), base_revision: 1 })
    expect(stale.status).toBe(409)
    expect(stale.body.error.code).toBe('CONFLICT')
    expect(stale.body.error.details.note.revision).toBe(2)

    const unarchived = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/unarchive`, { operation_id: crypto.randomUUID(), base_revision: 2 })
    expect(unarchived.status).toBe(200)
    expect(unarchived.body.data.note.revision).toBe(3)
    expect(unarchived.body.data.note.archived_at).toBeNull()

    const trashed = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/trash`, { operation_id: crypto.randomUUID(), base_revision: 3 })
    expect(trashed.status).toBe(200)
    const trashRev = trashed.body.data.note.revision as number
    expect(trashRev).toBe(4)
    expect(trashed.body.data.note.deleted_at).toBeTruthy()
    const trashTime = Date.parse(trashed.body.data.note.deleted_at)
    expect(Math.abs(Date.now() - trashTime)).toBeLessThan(60_000)

    // Archive is rejected for trashed notes (even with the right revision).
    const archiveTrashed = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/archive`, { operation_id: crypto.randomUUID(), base_revision: trashRev })
    expect(archiveTrashed.status).toBe(409)

    // Editing a trashed note becomes a conflict copy, not a silent edit.
    const editTrashed = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: trashRev,
      title: 'Edit saat sampah',
    })
    expect(editTrashed.status).toBe(200)
    expect(editTrashed.body.data.outcome).toBe('conflict')
    expect(editTrashed.body.data.reason).toBe('in_trash')

    const restored = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/restore`, { operation_id: crypto.randomUUID(), base_revision: trashRev })
    expect(restored.status).toBe(200)
    expect(restored.body.data.note.deleted_at).toBeNull()
    expect(restored.body.data.note.archived_at).toBeNull()
    const restoredRev = restored.body.data.note.revision as number
    expect(restoredRev).toBe(trashRev + 1)

    // Trash again, then permanently delete.
    const trashedAgain = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/trash`, { operation_id: crypto.randomUUID(), base_revision: restoredRev })
    expect(trashedAgain.status).toBe(200)
    const finalRev = trashedAgain.body.data.note.revision as number
    const deleteOp = crypto.randomUUID()
    const deleted = await h.api<any>(jar, 'DELETE', `/api/notes/${note.id}`, { operation_id: deleteOp, base_revision: finalRev })
    expect(deleted.status).toBe(200)
    expect(deleted.body.data).toEqual({ deleted: true, id: note.id })
    const deleteRetry = await h.api<any>(jar, 'DELETE', `/api/notes/${note.id}`, { operation_id: deleteOp, base_revision: finalRev })
    expect(deleteRetry.status).toBe(200)
    expect(deleteRetry.body.data).toEqual({ deleted: true, id: note.id })
    expect((await h.api<any>(jar, 'GET', `/api/notes/${note.id}`)).status).toBe(404)

    const tombstone = await h.db.prepare(
      "SELECT * FROM sync_tombstones WHERE user_id = (SELECT user_id FROM users WHERE email = 'lifecycle@example.test') AND entity_type = 'note' AND entity_id = ?",
    ).bind(note.id).first<any>()
    expect(tombstone).toMatchObject({ entity_type: 'note', entity_id: note.id, note_type: 'text' })
    expect(tombstone.deleted_at).toBeTruthy()
    void meta
  })

  test('incremental sync paginates notes and tombstones with one monotonic cursor', async () => {
    const { jar } = await newJar('sync-pagination')
    const ids: string[] = []
    for (let i = 0; i < 5; i += 1) {
      const note = await h.createNote(jar, { title: `Catatan ${i}`, body: `Isi ${i}` })
      ids.push(note.id)
    }
    // Trash and permanently delete two notes so the stream mixes notes and tombstones.
    for (const id of ids.slice(0, 2)) {
      const trashed = await h.api<any>(jar, 'POST', `/api/notes/${id}/trash`, {
        operation_id: crypto.randomUUID(),
        base_revision: 1,
      })
      expect(trashed.status).toBe(200)
      const deleted = await h.api<any>(jar, 'DELETE', `/api/notes/${id}`, {
        operation_id: crypto.randomUUID(),
        base_revision: 2,
      })
      expect(deleted.status).toBe(200)
    }

    let cursor = 0
    const seenNotes = new Map<string, number>()
    const seenTombstones = new Map<string, number>()
    let pages = 0
    for (let i = 0; i < 20; i += 1) {
      const response = await h.api<any>(jar, 'GET', `/api/notes/sync?cursor=${cursor}&limit=2`)
      expect(response.status).toBe(200)
      expect(response.body.data.require_full_resync).toBe(false)
      for (const note of response.body.data.notes) {
        expect(seenNotes.has(note.id)).toBe(false)
        seenNotes.set(note.id, note.revision)
      }
      for (const tombstone of response.body.data.tombstones) {
        const key = `${tombstone.entity_type}:${tombstone.entity_id}`
        expect(seenTombstones.has(key)).toBe(false)
        seenTombstones.set(key, tombstone.seq)
      }
      pages += 1
      const next = response.body.data.cursor as number
      expect(next).toBeGreaterThanOrEqual(cursor)
      cursor = next
      if (!response.body.data.has_more) {
        expect(cursor).toBe(response.body.data.latest_seq)
        break
      }
      expect(response.body.data.has_more).toBe(true)
    }
    expect(pages).toBeGreaterThan(1)
    expect([...seenNotes.keys()].sort()).toEqual(ids.slice(2).sort())
    expect(seenTombstones.size).toBe(2)

    // No-op poll returns empty delta at latest_seq.
    const idle = await h.api<any>(jar, 'GET', `/api/notes/sync?cursor=${cursor}`)
    expect(idle.body.data).toMatchObject({
      cursor,
      latest_seq: cursor,
      require_full_resync: false,
      has_more: false,
      notes: [],
      tombstones: [],
      deleted_label_ids: [],
    })
  })

  test('cursor beyond latest_seq triggers full resync snapshot; invalid sync query is 422', async () => {
    const { jar } = await newJar('sync-future-cursor')
    const note = await h.createNote(jar, { title: 'Ada', body: 'Ada' })
    const future = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=99999')
    expect(future.status).toBe(200)
    expect(future.body.data.require_full_resync).toBe(true)
    expect(future.body.data.has_more).toBe(false)
    expect(future.body.data.notes.map((item: any) => item.id)).toEqual([note.id])
    expect(future.body.data.cursor).toBe(future.body.data.latest_seq)

    expect((await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=-1')).status).toBe(422)
    expect((await h.api<any>(jar, 'GET', '/api/notes/sync?limit=0')).status).toBe(422)
    expect((await h.api<any>(jar, 'GET', '/api/notes/sync?limit=501')).status).toBe(422)
    expect((await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=1.5')).status).toBe(422)
    expect((await h.api<any>(jar, 'GET', '/api/notes/sync?user_id=evil')).status).toBe(422)
  })
})

describe('housekeeping & retention', () => {
  test('purges trash after 30 days, emits tombstones, purges old tombstones/ledger/sessions/rate limits', async () => {
    const { jar, userId } = await newJar('housekeeping')
    const note = await h.createNote(jar, { title: 'Rahasia housekeeping', body: 'Isi lama' })
    const trashed = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/trash`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(trashed.status).toBe(200)
    const nowMs = Date.now()
    const oldIso = new Date(nowMs - 31 * 24 * 60 * 60 * 1000).toISOString()
    const recentIso = new Date(nowMs - 2 * 24 * 60 * 60 * 1000).toISOString()
    await h.db.prepare('UPDATE notes SET deleted_at = ? WHERE id = ?').bind(oldIso, note.id).run()

    // Second note trashed 2 days ago must remain.
    const recentNote = await h.createNote(jar, { title: 'Baru', body: 'Baru' })
    await h.api<any>(jar, 'POST', `/api/notes/${recentNote.id}/trash`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    await h.db.prepare('UPDATE notes SET deleted_at = ? WHERE id = ?').bind(recentIso, recentNote.id).run()

    // Old note tombstone that should be purged and advance min_retained_seq.
    const oldNote = await h.createNote(jar, { title: 'Lama dihapus', body: 'Lama' })
    await h.api<any>(jar, 'POST', `/api/notes/${oldNote.id}/trash`, { operation_id: crypto.randomUUID(), base_revision: 1 })
    await h.api<any>(jar, 'DELETE', `/api/notes/${oldNote.id}`, { operation_id: crypto.randomUUID(), base_revision: 2 })
    const oldTombstone = await h.db
      .prepare("SELECT seq FROM sync_tombstones WHERE user_id = ? AND entity_id = ?")
      .bind(userId, oldNote.id)
      .first<{ seq: number }>()
    expect(oldTombstone).not.toBeNull()
    await h.db.prepare('UPDATE sync_tombstones SET deleted_at = ? WHERE user_id = ? AND entity_id = ?').bind(oldIso, userId, oldNote.id).run()

    // Expired session, old operation ledger row, expired rate limit bucket.
    const oldSessionHash = 'a'.repeat(64)
    await h.db.prepare(
      `INSERT INTO sessions (id_hash, user_id, expires_at, reauth_at, csrf_token, created_at, last_seen_at)
       VALUES (?, ?, ?, NULL, 'x', ?, ?)`,
    ).bind(oldSessionHash, userId, oldIso, oldIso, oldIso).run()
    await h.db.prepare('UPDATE operation_ledger SET created_at = ? WHERE user_id = ?').bind(oldIso, userId).run()
    await h.db.prepare("INSERT INTO auth_rate_limits (key, count, reset_at) VALUES ('expired-key', 1, ?)").bind(oldIso).run()

    const summary = await runHousekeeping(h.env.DB, nowMs)
    expect(summary.expiredTrashPurged).toBeGreaterThanOrEqual(1)
    expect(summary.tombstonesPurged).toBeGreaterThanOrEqual(1)
    expect(summary.sessionsPurged).toBeGreaterThanOrEqual(1)
    expect(summary.ledgerPurged).toBeGreaterThanOrEqual(1)
    expect(summary.rateLimitsPurged).toBeGreaterThanOrEqual(1)

    const remainingNoteIds = (await h.db.prepare('SELECT id FROM notes WHERE user_id = ?').bind(userId).all<{ id: string }>()).results.map((r) => r.id)
    expect(remainingNoteIds).not.toContain(note.id)
    expect(remainingNoteIds).toContain(recentNote.id)
    expect(remainingNoteIds).not.toContain(oldNote.id)

    const oldNoteTombstone = await h.db
      .prepare('SELECT * FROM sync_tombstones WHERE user_id = ? AND entity_id = ?')
      .bind(userId, oldNote.id)
      .first()
    expect(oldNoteTombstone).toBeNull()
    // The expired trash purge emits a fresh tombstone with server time (recent deletion for clients).
    const freshTombstone = await h.db
      .prepare('SELECT * FROM sync_tombstones WHERE user_id = ? AND entity_id = ?')
      .bind(userId, note.id)
      .first<any>()
    expect(freshTombstone).toMatchObject({ entity_type: 'note', note_type: 'text' })
    expect(Date.parse(freshTombstone.deleted_at)).toBeGreaterThanOrEqual(nowMs - 1000)

    const counter = await h.db.prepare('SELECT min_retained_seq FROM user_sync_counters WHERE user_id = ?').bind(userId).first<{ min_retained_seq: number }>()
    expect(Number(counter?.min_retained_seq)).toBe(oldTombstone?.seq as number)

    // A client that synced up to the seq before the purged tombstone must full-resync.
    const staleCursor = (oldTombstone?.seq as number) - 1
    const resync = await h.api<any>(jar, 'GET', `/api/notes/sync?cursor=${staleCursor}&limit=1`)
    expect(resync.status).toBe(200)
    expect(resync.body.data.require_full_resync).toBe(true)
    expect(resync.body.data.has_more).toBe(false)
    expect(resync.body.data.notes.map((item: any) => item.id)).toEqual([recentNote.id])
    expect(resync.body.data.tombstones.some((item: any) => item.entity_id === note.id)).toBe(true)

    // Expired session is gone and the rate limit row was purged.
    expect(await h.db.prepare('SELECT id_hash FROM sessions WHERE id_hash = ?').bind(oldSessionHash).first()).toBeNull()
    expect(await h.db.prepare("SELECT key FROM auth_rate_limits WHERE key = 'expired-key'").first()).toBeNull()
  })

  test('scheduled cron calls housekeeping via waitUntil and logs only aggregate counts', async () => {
    const { jar } = await newJar('scheduled-log')
    await h.createNote(jar, { title: 'Isi rahasia cron', body: 'Jangan dicatat' })
    const info = spyOn(console, 'info').mockImplementation(() => {})
    const pending: Promise<unknown>[] = []
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        pending.push(promise)
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext
    try {
      await scheduled(
        { cron: '17 3 * * *', scheduledTime: Date.now() } as unknown as ScheduledController,
        h.env,
        ctx,
      )
      expect(pending).toHaveLength(1)
      expect(info).toHaveBeenCalledTimes(1)
      const payload = JSON.parse(String(info.mock.calls[0]?.[0]))
      expect(payload).toMatchObject({ event: 'cron.housekeeping', cron: '17 3 * * *', phase: 3 })
      expect(typeof payload.expiredTrashPurged).toBe('number')
      const rawLog = String(info.mock.calls[0]?.[0])
      expect(rawLog).not.toContain('Isi rahasia cron')
      expect(rawLog).not.toContain('scheduled-log@example.test')
    } finally {
      info.mockRestore()
    }
  })
})
