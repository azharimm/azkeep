import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import {
  ACCOUNT_PURGE_WINDOW_MS,
  BETA_LIMITS,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  REAUTH_WINDOW_MS,
  TRASH_RETENTION_MS,
} from '@/shared/constants'
import { computeNotesTotalBytes } from '@/shared/quota'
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

interface Identity {
  sub: string
  email: string
  name: string
}

async function loginAs(identity: Identity) {
  const jar = new CookieJar()
  const login = await h.login(identity, jar)
  return { jar, user: login.user }
}

async function attemptGoogle(jar: CookieJar, identity: Identity): Promise<{ callback: Response; location: string }> {
  const start = await h.rawFetch('/api/auth/google', { jar })
  expect(start.status).toBe(302)
  const authUrl = new URL(start.headers.get('location') as string)
  h.idp.nextIdentity = identity
  const authorize = await fetch(authUrl, { redirect: 'manual' })
  const callbackLocation = new URL(authorize.headers.get('location') as string)
  const callback = await h.rawFetch(`${callbackLocation.pathname}${callbackLocation.search}`, { jar })
  return { callback, location: callback.headers.get('location') as string }
}

async function attemptReauth(jar: CookieJar, identity: Identity): Promise<{ callback: Response; location: string; authUrl: URL }> {
  const start = await h.rawFetch('/api/auth/reauth', { jar })
  expect(start.status).toBe(302)
  const authUrl = new URL(start.headers.get('location') as string)
  h.idp.nextIdentity = identity
  const authorize = await fetch(authUrl, { redirect: 'manual' })
  const callbackLocation = new URL(authorize.headers.get('location') as string)
  const callback = await h.rawFetch(`${callbackLocation.pathname}${callbackLocation.search}`, { jar })
  return { callback, location: callback.headers.get('location') as string, authUrl }
}

async function createLabel(jar: CookieJar, name: string) {
  const response = await h.api<any>(jar, 'POST', '/api/labels', {
    operation_id: crypto.randomUUID(),
    name,
  })
  expect(response.status).toBe(201)
  return response.body.data.label
}

function countRows(sql: string, ...bind: unknown[]): Promise<number> {
  return h.db
    .prepare(sql)
    .bind(...bind)
    .first<{ c: number }>()
    .then((row) => Number(row?.c ?? 0))
}

describe('F12 export snapshot', () => {
  test('exports a consistent owner-only versioned snapshot with archive/trash/labels and no identity secrets', async () => {
    const owner = await loginAs({ sub: 'export-owner', email: 'export-owner@example.test', name: 'Export Owner' })
    const other = await loginAs({ sub: 'export-other', email: 'export-other@example.test', name: 'Export Other' })

    const work = await createLabel(owner.jar, 'Pekerjaan')
    const home = await createLabel(owner.jar, 'Rumah')
    const textNote = await h.createNote(owner.jar, {
      title: 'Rencana ékspor',
      body: 'Isi rahasia pemilik',
      color: 'sky',
      pinned: true,
      labelIds: [work.id],
    })
    const checklistRes = await h.api<any>(owner.jar, 'POST', '/api/notes', {
      type: 'checklist',
      operation_id: crypto.randomUUID(),
      title: 'Checklist kemas',
      items: [
        { id: crypto.randomUUID(), text: 'Buku', checked: true, order: 0 },
        { id: crypto.randomUUID(), text: 'Pulpen', checked: false, order: 1 },
      ],
      color: 'sage',
      labelIds: [work.id, home.id],
    })
    expect(checklistRes.status).toBe(201)
    const checklist = checklistRes.body.data.note
    const archived = await h.api<any>(
      owner.jar,
      'POST',
      `/api/notes/${textNote.id}/archive`,
      { operation_id: crypto.randomUUID(), base_revision: 1 },
    )
    expect(archived.status).toBe(200)
    const trashed = await h.api<any>(
      owner.jar,
      'POST',
      `/api/notes/${checklist.id}/trash`,
      { operation_id: crypto.randomUUID(), base_revision: 1 },
    )
    expect(trashed.status).toBe(200)
    await h.createNote(other.jar, { title: 'Rahasia akun lain', body: 'Jangan bocor' })
    await createLabel(other.jar, 'LabelLain')

    const anonymous = await h.api<any>(new CookieJar(), 'GET', '/api/export')
    expect(anonymous.status).toBe(401)
    expect(anonymous.body.error.code).toBe('UNAUTHORIZED')

    const res = await h.api<any>(owner.jar, 'GET', '/api/export')
    expect(res.status).toBe(200)
    const envelope = res.body.data.export
    expect(envelope).toMatchObject({
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      includes_pending: false,
    })
    expect(typeof envelope.exported_at).toBe('string')
    expect(envelope.notice).toContain('Personal data')
    expect(envelope.labels.map((label: { name: string }) => label.name).sort()).toEqual(['Pekerjaan', 'Rumah'])
    expect(envelope.notes).toHaveLength(2)

    const exportedText = envelope.notes.find((note: { id: string }) => note.id === textNote.id)
    expect(exportedText).toMatchObject({
      type: 'text',
      title: 'Rencana ékspor',
      body: 'Isi rahasia pemilik',
      color: 'sky',
      pinned: true,
      labelIds: [work.id],
    })
    expect(exportedText.archived_at).toBe(archived.body.data.note.archived_at)
    expect(exportedText.deleted_at).toBeNull()

    const exportedChecklist = envelope.notes.find((note: { id: string }) => note.id === checklist.id)
    expect(exportedChecklist).toMatchObject({
      type: 'checklist',
      title: 'Checklist kemas',
      color: 'sage',
      pinned: false,
      deleted_at: trashed.body.data.note.deleted_at,
    })
    expect(exportedChecklist.items.map((item: { text: string; checked: boolean }) => [item.text, item.checked])).toEqual([
      ['Buku', true],
      ['Pulpen', false],
    ])
    expect([...exportedChecklist.labelIds].sort()).toEqual([home.id, work.id].sort())

    const raw = JSON.stringify(envelope)
    for (const secret of [
      owner.user.id,
      owner.user.email,
      'export-owner',
      'export-owner@example.test',
      other.user.id,
      'Rahasia akun lain',
      'LabelLain',
      'access_token',
      'id_token',
      'azkeep_session',
      'azkeep_csrf',
    ]) {
      expect(raw).not.toContain(secret)
    }
  })
})

describe('F12 import preview, commit, retry, and quota', () => {
  async function makeSourceExport() {
    const suffix = crypto.randomUUID()
    const source = await loginAs({
      sub: `import-source-${suffix}`,
      email: `import-source-${suffix}@example.test`,
      name: 'Import Source',
    })
    const labelA = await createLabel(source.jar, 'Kerja')
    const labelB = await createLabel(source.jar, 'Pribadi')
    const active = await h.createNote(source.jar, {
      title: 'Aktif',
      body: 'Isi aktif',
      color: 'rose',
      pinned: true,
      labelIds: [labelA.id],
    })
    const checklistRes = await h.api<any>(source.jar, 'POST', '/api/notes', {
      type: 'checklist',
      operation_id: crypto.randomUUID(),
      title: 'Arsip checklist',
      items: [{ id: crypto.randomUUID(), text: 'Satu', checked: false, order: 0 }],
      color: 'lavender',
      labelIds: [labelA.id, labelB.id],
    })
    expect(checklistRes.status).toBe(201)
    const checklist = checklistRes.body.data.note
    const archived = await h.api<any>(
      source.jar,
      'POST',
      `/api/notes/${checklist.id}/archive`,
      { operation_id: crypto.randomUUID(), base_revision: 1 },
    )
    expect(archived.status).toBe(200)
    const trashMe = await h.createNote(source.jar, {
      title: 'Sampah lama',
      body: 'Masih di sampah',
      labelIds: [labelB.id],
    })
    const trashed = await h.api<any>(
      source.jar,
      'POST',
      `/api/notes/${trashMe.id}/trash`,
      { operation_id: crypto.randomUUID(), base_revision: 1 },
    )
    expect(trashed.status).toBe(200)
    const exportRes = await h.api<any>(source.jar, 'GET', '/api/export')
    return {
      payload: exportRes.body.data.export,
      sourceIds: { labelA: labelA.id, labelB: labelB.id, active: active.id, checklist: checklist.id, trash: trashMe.id },
    }
  }

  test('validates, previews, commits with fresh IDs, preserves state, and replays idempotently', async () => {
    const { payload, sourceIds } = await makeSourceExport()
    const importer = await loginAs({ sub: 'import-target', email: 'import-target@example.test', name: 'Import Target' })
    const existing = await h.createNote(importer.jar, { title: 'Catatan lama', body: 'Tidak boleh tertimpa' })

    // Invalid schema: wrong format, missing field, unknown label reference.
    const wrongFormat = await h.api<any>(importer.jar, 'POST', '/api/import/preview', {
      payload: { ...payload, format: 'other-format' },
    })
    expect(wrongFormat.status).toBe(422)
    expect(wrongFormat.body.error.code).toBe('VALIDATION_ERROR')

    const brokenNote = await h.api<any>(importer.jar, 'POST', '/api/import/preview', {
      payload: { ...payload, notes: [{ ...payload.notes[0], type: 'text', items: [] }] },
    })
    expect(brokenNote.status).toBe(422)

    const unknownLabel = await h.api<any>(importer.jar, 'POST', '/api/import/preview', {
      payload: {
        ...payload,
        notes: payload.notes.map((note: any, index: number) =>
          index === 0 ? { ...note, labelIds: [crypto.randomUUID()] } : note,
        ),
      },
    })
    expect(unknownLabel.status).toBe(422)

    const anonymous = await h.api<any>(new CookieJar(), 'POST', '/api/import/preview', { payload })
    expect(anonymous.status).toBe(401)

    const preview = await h.api<any>(importer.jar, 'POST', '/api/import/preview', { payload })
    expect(preview.status).toBe(200)
    expect(preview.body.data).toEqual({
      active_notes: 1,
      archived_notes: 1,
      trashed_notes: 1,
      labels: 2,
      bytes: computeNotesTotalBytes(payload.notes),
      within_quota: true,
    })

    const operationId = crypto.randomUUID()
    const beforeCommit = Date.now()
    const commit = await h.api<any>(importer.jar, 'POST', '/api/import/commit', {
      operation_id: operationId,
      payload,
    })
    expect(commit.status).toBe(201)
    expect(commit.body.data).toMatchObject({
      operation_id: operationId,
      preview: preview.body.data,
      imported: {
        total_notes: 3,
        active_notes: 1,
        archived_notes: 1,
        trashed_notes: 1,
        labels: 2,
        labels_created: 2,
        labels_reused: 0,
        bytes: computeNotesTotalBytes(payload.notes),
      },
    })

    // Existing note untouched; imported notes are new deterministic IDs.
    const sync = await h.api<any>(importer.jar, 'GET', '/api/notes/sync?cursor=0')
    const notes = sync.body.data.notes
    expect(notes).toHaveLength(4)
    const oldNote = notes.find((note: any) => note.id === existing.id)
    expect(oldNote).toMatchObject({ title: 'Catatan lama', body: 'Tidak boleh tertimpa', revision: 1 })

    const importedNoteIds = notes.map((note: any) => note.id).filter((id: string) => id !== existing.id)
    for (const sourceId of Object.values(sourceIds)) {
      expect(importedNoteIds).not.toContain(sourceId)
    }
    expect(new Set(importedNoteIds).size).toBe(3)

    const importedLabels = sync.body.data.labels
    expect(importedLabels).toHaveLength(2)
    const importedByName = new Map<string, any>(importedLabels.map((label: any) => [label.name, label]))
    expect(importedByName.get('Kerja')?.id).not.toBe(sourceIds.labelA)
    expect(importedByName.get('Pribadi')?.id).not.toBe(sourceIds.labelB)

    const sourceActive = payload.notes.find((note: any) => note.id === sourceIds.active)
    const sourceChecklist = payload.notes.find((note: any) => note.id === sourceIds.checklist)
    const sourceTrashed = payload.notes.find((note: any) => note.id === sourceIds.trash)

    const importedActive = notes.find(
      (note: any) => note.title === sourceActive.title && note.deleted_at === null && note.archived_at === null,
    )
    expect(importedActive).toMatchObject({
      type: 'text',
      body: sourceActive.body,
      color: 'rose',
      pinned: true,
      labelIds: [importedByName.get('Kerja')?.id],
      created_at: sourceActive.created_at,
      updated_at: sourceActive.updated_at,
      revision: 1,
    })

    const importedArchived = notes.find(
      (note: any) => note.title === sourceChecklist.title && note.archived_at !== null && note.deleted_at === null,
    )
    expect(importedArchived).toMatchObject({
      type: 'checklist',
      color: 'lavender',
      archived_at: sourceChecklist.archived_at,
      created_at: sourceChecklist.created_at,
      updated_at: sourceChecklist.updated_at,
    })
    expect(importedArchived.items).toEqual(sourceChecklist.items)
    expect([...importedArchived.labelIds].sort()).toEqual(
      [importedByName.get('Kerja')?.id, importedByName.get('Pribadi')?.id].sort(),
    )

    const importedTrash = notes.find((note: any) => note.title === sourceTrashed.title)
    expect(importedTrash).toMatchObject({ body: sourceTrashed.body, archived_at: null })
    expect(importedTrash.deleted_at).not.toBeNull()
    expect(importedTrash.deleted_at).not.toBe(sourceTrashed.deleted_at)
    // Fresh server-side 30-day retention window starts at import time.
    const freshDeletedAt = Date.parse(importedTrash.deleted_at)
    expect(freshDeletedAt).toBeGreaterThanOrEqual(beforeCommit - 5_000)
    expect(freshDeletedAt).toBeLessThanOrEqual(Date.now() + 5_000)
    expect(Date.parse(importedTrash.deleted_at) + TRASH_RETENTION_MS).toBeGreaterThan(beforeCommit)

    // Retrying the same operation_id returns 200 with the stored result and adds nothing.
    const replay = await h.api<any>(importer.jar, 'POST', '/api/import/commit', {
      operation_id: operationId,
      payload,
    })
    expect(replay.status).toBe(200)
    expect(replay.body.data).toEqual(commit.body.data)
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?', importer.user.id)).toBe(4)
    expect(await countRows('SELECT COUNT(*) AS c FROM labels WHERE user_id = ?', importer.user.id)).toBe(2)

    // A new operation reuses labels by case-insensitive name and creates another set of notes.
    const second = await h.api<any>(importer.jar, 'POST', '/api/import/commit', {
      operation_id: crypto.randomUUID(),
      payload,
    })
    expect(second.status).toBe(201)
    expect(second.body.data.imported).toMatchObject({ labels_created: 0, labels_reused: 2 })
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?', importer.user.id)).toBe(7)
    expect(await countRows('SELECT COUNT(*) AS c FROM labels WHERE user_id = ?', importer.user.id)).toBe(2)
  })

  test('rejects an import that exceeds note quota, byte quota, or label quota before committing', async () => {
    const { payload } = await makeSourceExport()

    const noteQuotaUser = await loginAs({ sub: 'import-quota-notes', email: 'iqn@example.test', name: 'IQN' })
    for (let index = 0; index < BETA_LIMITS.maxNotesPerAccount - 1; index += 1) {
      await h.db
        .prepare(
          `INSERT INTO notes (id, user_id, type, title, body_text, items_json, color, pinned, revision, byte_size,
            archived_at, deleted_at, conflict_of_id, created_at, updated_at, seq)
           VALUES (?, ?, 'text', 'n', '', NULL, 'default', 0, 1, 1, NULL, NULL, NULL,
             '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?)`,
        )
        .bind(crypto.randomUUID(), noteQuotaUser.user.id, index + 1)
        .run()
    }
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?', noteQuotaUser.user.id)).toBe(1999)
    const notePreview = await h.api<any>(noteQuotaUser.jar, 'POST', '/api/import/preview', { payload })
    expect(notePreview.body.data.within_quota).toBe(false)
    const noteCommit = await h.api<any>(noteQuotaUser.jar, 'POST', '/api/import/commit', {
      operation_id: crypto.randomUUID(),
      payload,
    })
    expect(noteCommit.status).toBe(413)
    expect(noteCommit.body.error.code).toBe('QUOTA_EXCEEDED')
    expect(noteCommit.body.error.details.preview.within_quota).toBe(false)
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?', noteQuotaUser.user.id)).toBe(1999)
    expect(await countRows('SELECT COUNT(*) AS c FROM labels WHERE user_id = ?', noteQuotaUser.user.id)).toBe(0)

    const byteQuotaUser = await loginAs({ sub: 'import-quota-bytes', email: 'iqb@example.test', name: 'IQB' })
    const seed = await h.createNote(byteQuotaUser.jar, { title: 'Seed', body: 'x' })
    await h.db
      .prepare('UPDATE notes SET byte_size = ? WHERE id = ?')
      .bind(BETA_LIMITS.maxAccountBytes - 1, seed.id)
      .run()
    const bytePreview = await h.api<any>(byteQuotaUser.jar, 'POST', '/api/import/preview', { payload })
    expect(bytePreview.body.data.within_quota).toBe(false)
    const byteCommit = await h.api<any>(byteQuotaUser.jar, 'POST', '/api/import/commit', {
      operation_id: crypto.randomUUID(),
      payload,
    })
    expect(byteCommit.status).toBe(413)
    expect(byteCommit.body.error.code).toBe('QUOTA_EXCEEDED')
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?', byteQuotaUser.user.id)).toBe(1)

    const labelQuotaUser = await loginAs({ sub: 'import-quota-labels', email: 'iql@example.test', name: 'IQL' })
    for (let index = 0; index < BETA_LIMITS.maxLabelsPerAccount; index += 1) {
      await h.db
        .prepare(
          `INSERT INTO labels (id, user_id, name, created_at, updated_at)
           VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
        )
        .bind(crypto.randomUUID(), labelQuotaUser.user.id, `Label ${index}`)
        .run()
    }
    const labelPreview = await h.api<any>(labelQuotaUser.jar, 'POST', '/api/import/preview', { payload })
    expect(labelPreview.body.data.within_quota).toBe(false)
    const labelCommit = await h.api<any>(labelQuotaUser.jar, 'POST', '/api/import/commit', {
      operation_id: crypto.randomUUID(),
      payload,
    })
    expect(labelCommit.status).toBe(413)
    expect(labelCommit.body.error.code).toBe('QUOTA_EXCEEDED')
    expect(await countRows('SELECT COUNT(*) AS c FROM labels WHERE user_id = ?', labelQuotaUser.user.id)).toBe(100)
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?', labelQuotaUser.user.id)).toBe(0)
  })
})

describe('F11 trash lifecycle, permanent delete, and server-clock expiry', () => {
  test('restore keeps content, permanent delete requires Trash, and cron purges after 30 days', async () => {
    const { jar, user } = await loginAs({ sub: 'trash-life', email: 'trash@example.test', name: 'Trash' })
    const note = await h.createNote(jar, { title: 'Akan dibuang', body: 'Isi tetap utuh' })
    const label = await createLabel(jar, 'Tempo')
    const updated = await h.api<any>(jar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      labelIds: [label.id],
      color: 'sand',
    })
    expect(updated.status).toBe(200)

    // Permanent delete is rejected for an active note.
    const premature = await h.api<any>(jar, 'DELETE', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 2,
    })
    expect(premature.status).toBe(409)
    expect(premature.body.error.code).toBe('CONFLICT')

    const trash = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/trash`, {
      operation_id: crypto.randomUUID(),
      base_revision: 2,
    })
    expect(trash.status).toBe(200)
    expect(trash.body.data.note.deleted_at).toBeTruthy()

    const restore = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/restore`, {
      operation_id: crypto.randomUUID(),
      base_revision: 3,
    })
    expect(restore.status).toBe(200)
    expect(restore.body.data.note).toMatchObject({
      deleted_at: null,
      archived_at: null,
      title: 'Akan dibuang',
      body: 'Isi tetap utuh',
      color: 'sand',
      labelIds: [label.id],
    })

    // Trash again, then permanently delete with stale revision → 409; correct revision → tombstone.
    const trashAgain = await h.api<any>(jar, 'POST', `/api/notes/${note.id}/trash`, {
      operation_id: crypto.randomUUID(),
      base_revision: 4,
    })
    expect(trashAgain.status).toBe(200)
    const staleDelete = await h.api<any>(jar, 'DELETE', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 4,
    })
    expect(staleDelete.status).toBe(409)
    const deleteOp = crypto.randomUUID()
    const deleteBody = { operation_id: deleteOp, base_revision: 5 }
    const deleted = await h.api<any>(jar, 'DELETE', `/api/notes/${note.id}`, deleteBody)
    expect(deleted.status).toBe(200)
    expect(deleted.body.data).toEqual({ deleted: true, id: note.id })
    const deleteReplay = await h.api<any>(jar, 'DELETE', `/api/notes/${note.id}`, deleteBody)
    expect(deleteReplay.status).toBe(200)
    expect(deleteReplay.body.data).toEqual({ deleted: true, id: note.id })
    const sync = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')
    expect(sync.body.data.notes.find((entry: any) => entry.id === note.id)).toBeUndefined()
    expect(sync.body.data.tombstones.some((t: any) => t.entity_id === note.id)).toBe(true)

    // A second note stays in Trash; only the one older than 30 days is purged by housekeeping.
    const fresh = await h.createNote(jar, { title: 'Sampah baru', body: 'Belum waktunya' })
    const old = await h.createNote(jar, { title: 'Sampah lama', body: 'Lewat 30 hari' })
    for (const target of [fresh, old]) {
      const res = await h.api<any>(jar, 'POST', `/api/notes/${target.id}/trash`, {
        operation_id: crypto.randomUUID(),
        base_revision: 1,
      })
      expect(res.status).toBe(200)
    }
    const now = Date.now()
    await h.db
      .prepare('UPDATE notes SET deleted_at = ? WHERE id = ?')
      .bind(new Date(now - TRASH_RETENTION_MS - 60_000).toISOString(), old.id)
      .run()
    await h.db
      .prepare('UPDATE notes SET deleted_at = ? WHERE id = ?')
      .bind(new Date(now - TRASH_RETENTION_MS + 60_000).toISOString(), fresh.id)
      .run()

    const summary = await runHousekeeping(h.env.DB, now)
    expect(summary.expiredTrashPurged).toBeGreaterThanOrEqual(1)
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ? AND id = ?', user.id, old.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ? AND id = ?', user.id, fresh.id)).toBe(1)
    const expirySync = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')
    expect(expirySync.body.data.tombstones.some((t: any) => t.entity_id === old.id)).toBe(true)
    expect(expirySync.body.data.notes.some((n: any) => n.id === fresh.id && n.deleted_at !== null)).toBe(true)

    // At 31 days the remaining trashed note is also gone.
    const later = await runHousekeeping(h.env.DB, now + 2 * 24 * 60 * 60 * 1000)
    expect(later.expiredTrashPurged).toBeGreaterThanOrEqual(1)
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ? AND id = ?', user.id, fresh.id)).toBe(0)
  })
})

describe('F17 account deletion with fresh Google reauth, ledger tombstone, and purge', () => {
  test('requires reauth within 5 minutes, revokes every session, blocks re-login, and purge keeps the ledger', async () => {
    const identity: Identity = {
      sub: 'delete-account-user',
      email: 'delete@example.test',
      name: 'Delete Account',
    }
    const primaryJar = new CookieJar()
    const primary = await h.login(identity, primaryJar)
    const secondJar = new CookieJar()
    const second = await h.login(identity, secondJar)
    expect(second.user.id).toBe(primary.user.id)

    const note = await h.createNote(primaryJar, { title: 'Data dihapus', body: 'Rahasia pribadi' })
    const label = await createLabel(primaryJar, 'Akan hilang')
    await h.api<any>(primaryJar, 'PATCH', `/api/notes/${note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      labelIds: [label.id],
    })

    // Confirmation must be exactly DELETE; CSRF is required.
    const wrongConfirm = await h.api<any>(primaryJar, 'POST', '/api/account/delete', { confirmation: 'delete' })
    expect(wrongConfirm.status).toBe(422)
    const noCsrf = await h.api<any>(
      primaryJar,
      'POST',
      '/api/account/delete',
      { confirmation: 'DELETE' },
      { csrf: null },
    )
    expect(noCsrf.status).toBe(403)

    const noReauth = await h.api<any>(primaryJar, 'POST', '/api/account/delete', { confirmation: 'DELETE' })
    expect(noReauth.status).toBe(403)
    expect(noReauth.body.error.code).toBe('REAUTH_REQUIRED')
    expect(noReauth.body.error.details).toEqual({ window_ms: REAUTH_WINDOW_MS })

    const statusBefore = await h.api<any>(primaryJar, 'GET', '/api/auth/reauth/status')
    expect(statusBefore.status).toBe(200)
    expect(statusBefore.body.data).toMatchObject({ reauth_valid: false, reauth_at: null, expires_at: null, window_ms: REAUTH_WINDOW_MS })

    // Mismatched Google account does not stamp reauth.
    const mismatch = await attemptReauth(primaryJar, {
      sub: 'someone-else',
      email: 'other@example.test',
      name: 'Other',
    })
    expect(mismatch.location).toBe('/settings?reauth=mismatch')
    expect((await h.api<any>(primaryJar, 'GET', '/api/auth/reauth/status')).body.data.reauth_valid).toBe(false)

    // Correct online reauth redirects to settings and marks the existing session (no rotation).
    const sessionTokenBefore = primaryJar.get('azkeep_session')
    const okReauth = await attemptReauth(primaryJar, identity)
    expect(okReauth.authUrl.searchParams.get('prompt')).toBe('select_account')
    expect(okReauth.location).toBe('/settings?reauth=done')
    expect(primaryJar.get('azkeep_session')).toBe(sessionTokenBefore)
    const statusAfter = await h.api<any>(primaryJar, 'GET', '/api/auth/reauth/status')
    expect(statusAfter.body.data.reauth_valid).toBe(true)
    expect(statusAfter.body.data.reauth_at).toBeTruthy()
    expect(Date.parse(statusAfter.body.data.expires_at) - Date.parse(statusAfter.body.data.reauth_at)).toBe(
      REAUTH_WINDOW_MS,
    )

    // Expiring the reauth window (> 5 minutes) blocks delete again.
    const sessionRow = await h.db
      .prepare('SELECT id_hash FROM sessions WHERE user_id = ? LIMIT 1')
      .bind(primary.user.id)
      .first<{ id_hash: string }>()
    expect(sessionRow).toBeTruthy()
    await h.db
      .prepare('UPDATE sessions SET reauth_at = ? WHERE user_id = ?')
      .bind(new Date(Date.now() - REAUTH_WINDOW_MS - 60_000).toISOString(), primary.user.id)
      .run()
    expect((await h.api<any>(primaryJar, 'GET', '/api/auth/reauth/status')).body.data.reauth_valid).toBe(false)
    const expired = await h.api<any>(primaryJar, 'POST', '/api/account/delete', { confirmation: 'DELETE' })
    expect(expired.status).toBe(403)
    expect(expired.body.error.code).toBe('REAUTH_REQUIRED')

    // Fresh reauth then delete.
    const freshReauth = await attemptReauth(primaryJar, identity)
    expect(freshReauth.location).toBe('/settings?reauth=done')
    const deleteBefore = Date.now()
    const deleted = await h.api<any>(primaryJar, 'POST', '/api/account/delete', { confirmation: 'DELETE' })
    expect(deleted.status).toBe(200)
    expect(deleted.body.data.deleted).toBe(true)
    const purgeAfterMs = Date.parse(deleted.body.data.purge_after)
    expect(purgeAfterMs).toBeGreaterThanOrEqual(deleteBefore + ACCOUNT_PURGE_WINDOW_MS - 5_000)
    expect(purgeAfterMs).toBeLessThanOrEqual(Date.now() + ACCOUNT_PURGE_WINDOW_MS + 5_000)
    expect(primaryJar.get('azkeep_session')).toBeUndefined()
    expect(primaryJar.get('azkeep_csrf')).toBeUndefined()
    expect(primaryJar.setCookieHistory.some((line) => /azkeep_session=;.*Max-Age=0/i.test(line))).toBe(true)

    // Every session (including the second browser) is revoked; old cookies cannot access /me.
    expect((await h.api<any>(primaryJar, 'GET', '/api/auth/me')).status).toBe(401)
    expect((await h.api<any>(secondJar, 'GET', '/api/auth/me')).status).toBe(401)
    expect(await countRows('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', primary.user.id)).toBe(0)
    const userRow = await h.db
      .prepare('SELECT deleted_at FROM users WHERE id = ?')
      .bind(primary.user.id)
      .first<{ deleted_at: string | null }>()
    expect(userRow?.deleted_at).toBeTruthy()
    const ledger = await h.db
      .prepare('SELECT * FROM deletion_ledger WHERE user_id = ?')
      .bind(primary.user.id)
      .first<{ purge_after: string; identity_hash: string | null }>()
    expect(ledger).toMatchObject({ purge_after: deleted.body.data.purge_after })
    expect(ledger?.identity_hash).toBeTruthy()
    // Active data remains until the <=24h purge window runs.
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?', primary.user.id)).toBe(1)

    // Re-login immediately and again after purge are both blocked.
    const blockedBefore = await attemptGoogle(new CookieJar(), identity)
    expect(blockedBefore.location).toBe('/auth?error=account_unavailable')
    expect(await countRows('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', primary.user.id)).toBe(0)

    const purgeNow = purgeAfterMs + 1_000
    const summary = await runHousekeeping(h.env.DB, purgeNow)
    expect(summary.accountsPurged).toBeGreaterThanOrEqual(1)
    expect(await countRows('SELECT COUNT(*) AS c FROM users WHERE id = ?', primary.user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM notes WHERE user_id = ?', primary.user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM labels WHERE user_id = ?', primary.user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM note_labels WHERE user_id = ?', primary.user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM operation_ledger WHERE user_id = ?', primary.user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM sync_tombstones WHERE user_id = ?', primary.user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM user_sync_counters WHERE user_id = ?', primary.user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', primary.user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM deletion_ledger WHERE user_id = ?', primary.user.id)).toBe(1)
    // No content leaked into logs during purge is covered by the aggregate-only cron test.
    const blockedAfter = await attemptGoogle(new CookieJar(), identity)
    expect(blockedAfter.location).toBe('/auth?error=account_unavailable')
    expect(await countRows('SELECT COUNT(*) AS c FROM users WHERE oidc_sub = ?', identity.sub)).toBe(0)

    // Ledger row stays even after another daily run long past purge_after.
    await runHousekeeping(h.env.DB, purgeNow + 10 * 24 * 60 * 60 * 1000)
    expect(await countRows('SELECT COUNT(*) AS c FROM deletion_ledger WHERE user_id = ?', primary.user.id)).toBe(1)
  })

  test('scheduled cron purges deleted accounts and logs aggregate counts only', async () => {
    const identity: Identity = { sub: 'cron-delete', email: 'cron-delete@example.test', name: 'Cron Delete' }
    const { jar, user } = await loginAs(identity)
    await h.createNote(jar, { title: 'Rahasia cron hapus', body: 'Jangan pernah di-log' })
    const reauth = await attemptReauth(jar, identity)
    expect(reauth.location).toBe('/settings?reauth=done')
    const deleted = await h.api<any>(jar, 'POST', '/api/account/delete', { confirmation: 'DELETE' })
    expect(deleted.status).toBe(200)
    const purgeAt = Date.parse(deleted.body.data.purge_after) + 1_000

    const info = spyOn(console, 'info').mockImplementation(() => undefined)
    const pending: Promise<unknown>[] = []
    try {
      await scheduled(
        { cron: '17 3 * * *', scheduledTime: purgeAt } as unknown as ScheduledController,
        h.env,
        { waitUntil: (promise: Promise<unknown>) => pending.push(promise), passThroughOnException() {} } as unknown as ExecutionContext,
      )
      expect(pending).toHaveLength(1)
      const payload = JSON.parse(String(info.mock.calls[0]?.[0]))
      expect(payload).toMatchObject({ event: 'cron.housekeeping', cron: '17 3 * * *', phase: 5 })
      expect(payload.accountsPurged).toBeGreaterThanOrEqual(1)
      const rawLog = String(info.mock.calls[0]?.[0])
      expect(rawLog).not.toContain('Rahasia cron hapus')
      expect(rawLog).not.toContain(identity.email)
      expect(rawLog).not.toContain(user.id)
    } finally {
      info.mockRestore()
    }
    expect(await countRows('SELECT COUNT(*) AS c FROM users WHERE id = ?', user.id)).toBe(0)
    expect(await countRows('SELECT COUNT(*) AS c FROM deletion_ledger WHERE user_id = ?', user.id)).toBe(1)
  })
})
