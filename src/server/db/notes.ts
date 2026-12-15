import { API_ERROR_CODES } from '@/shared/constants'
import { computeNoteByteSize, quotaFromTotals, type QuotaNote } from '@/shared/quota'
import type { ChecklistItem, Note, NoteContent, Tombstone } from '@/shared/schemas'
import { deterministicUuid } from '../auth/crypto'
import { ApiHttpError, validationError } from '../http'
import {
  allocateSeq,
  getAccountQuota,
  getAccountTotals,
  getLedgerRow,
  getLabelIdsByNote,
  getNoteById,
  getNoteRow,
  getTombstone,
  labelsBelongToUser,
  noteContentToColumns,
  noteRowToNote,
  parseChecklistItems,
  quotaLimitMessage,
  type NoteRow,
  type TombstoneRow,
} from './data'

export interface LedgerResult<T> {
  data: T
  replayed: boolean
}

export type ConflictReason = 'revision_mismatch' | 'deleted_permanently' | 'in_trash'

export type NoteUpdateResult =
  | { outcome: 'updated'; note: Note }
  | {
      outcome: 'conflict'
      reason: ConflictReason
      note: Note | null
      conflict_note: Note
    }

export type NoteLifecycleAction = 'archive' | 'unarchive' | 'trash' | 'restore'

export interface NotePatchInput {
  operation_id: string
  base_revision: number
  title?: string
  body?: string
  items?: ChecklistItem[]
  color?: Note['color']
  pinned?: boolean
  labelIds?: string[]
}

function sortItems<T extends { order: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.order - b.order)
}

function parseLedger<T>(responseJson: string): T {
  return JSON.parse(responseJson) as T
}

async function readReplay<T>(db: D1Database, userId: string, operationId: string): Promise<LedgerResult<T> | null> {
  const ledger = await getLedgerRow(db, userId, operationId)
  if (!ledger) return null
  return { data: parseLedger<T>(ledger.response_json), replayed: true }
}

async function saveLedger<T>(
  db: D1Database,
  params: {
    userId: string
    operationId: string
    entityType: 'note' | 'label'
    entityId: string
    resultRevision: number | null
    response: T
    nowIso?: string
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO operation_ledger
        (user_id, operation_id, entity_type, entity_id, result_revision, response_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      params.userId,
      params.operationId,
      params.entityType,
      params.entityId,
      params.resultRevision,
      JSON.stringify(params.response),
      params.nowIso ?? new Date().toISOString(),
    )
    .run()
}

function quotaExceededError(quota: ReturnType<typeof quotaFromTotals>): ApiHttpError {
  return new ApiHttpError(413, API_ERROR_CODES.QUOTA_EXCEEDED, quotaLimitMessage(quota), { quota })
}

function quotaSubjectNote(
  type: 'text' | 'checklist',
  fields: { title: string; body?: string; items?: readonly { id: string; text: string; checked: boolean; order: number }[] },
  meta: { color: Note['color']; pinned: boolean; labelIds: readonly string[]; archived_at: string | null; deleted_at: string | null },
): QuotaNote {
  return {
    type,
    title: fields.title,
    ...(type === 'text' ? { body: fields.body ?? '' } : { items: fields.items ?? [] }),
    ...meta,
  }
}

async function insertNoteWithQuotaGuard(
  db: D1Database,
  params: {
    id: string
    userId: string
    type: 'text' | 'checklist'
    title: string
    body_text: string | null
    items_json: string | null
    color: Note['color']
    pinned: boolean
    byteSize: number
    conflictOfId: string | null
    nowIso: string
    seq: number
    quota: ReturnType<typeof quotaFromTotals>
  },
): Promise<boolean> {
  // `INSERT OR IGNORE ... SELECT ... WHERE` keeps the quota check and the write in one
  // atomic statement; a quota failure or an idempotent id collision returns no row.
  const row = await db
    .prepare(
      `INSERT OR IGNORE INTO notes
        (id, user_id, type, title, body_text, items_json, color, pinned, revision, byte_size,
         archived_at, deleted_at, conflict_of_id, created_at, updated_at, seq)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, NULL, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM notes WHERE user_id = ?) < ?
         AND (SELECT COALESCE(SUM(byte_size), 0) FROM notes WHERE user_id = ?) + ? <= ?
       RETURNING id`,
    )
    .bind(
      params.id,
      params.userId,
      params.type,
      params.title,
      params.body_text,
      params.items_json,
      params.color,
      params.pinned ? 1 : 0,
      params.byteSize,
      params.conflictOfId,
      params.nowIso,
      params.nowIso,
      params.seq,
      params.userId,
      params.quota.maxNotes,
      params.userId,
      params.byteSize,
      params.quota.maxBytes,
    )
    .first<{ id: string }>()
  return Boolean(row)
}

async function insertNoteLabels(
  db: D1Database,
  userId: string,
  noteId: string,
  labelIds: readonly string[],
): Promise<void> {
  for (const labelId of new Set(labelIds)) {
    await db
      .prepare(
        `INSERT OR IGNORE INTO note_labels (user_id, note_id, label_id)
         SELECT ?, ?, id FROM labels WHERE user_id = ? AND id = ?`,
      )
      .bind(userId, noteId, userId, labelId)
      .run()
  }
}

async function replaceNoteLabels(
  db: D1Database,
  userId: string,
  noteId: string,
  labelIds: readonly string[],
): Promise<void> {
  await db.prepare('DELETE FROM note_labels WHERE user_id = ? AND note_id = ?').bind(userId, noteId).run()
  await insertNoteLabels(db, userId, noteId, labelIds)
}

export async function createNote(
  db: D1Database,
  userId: string,
  input: NoteContent & {
    operation_id: string
    color: Note['color']
    pinned: boolean
    labelIds: string[]
  },
): Promise<LedgerResult<{ note: Note }>> {
  const replay = await readReplay<{ note: Note }>(db, userId, input.operation_id)
  if (replay) return replay

  if (!(await labelsBelongToUser(db, userId, input.labelIds))) {
    throw validationError('One or more labels do not belong to this account.')
  }

  const noteId = await deterministicUuid(`azkeep:create-note:${userId}:${input.operation_id}`)
  const existingById = await getNoteById(db, userId, noteId)
  if (existingById) {
    const response = { note: existingById }
    await saveLedger(db, {
      userId,
      operationId: input.operation_id,
      entityType: 'note',
      entityId: noteId,
      resultRevision: existingById.revision,
      response,
    })
    return { data: response, replayed: true }
  }

  const columns = noteContentToColumns(input)
  const quota = await getAccountQuota(db, userId)
  const byteSize = computeNoteByteSize(
    quotaSubjectNote(
      input.type,
      input.type === 'text' ? { title: input.title, body: input.body } : { title: input.title, items: input.items },
      { color: input.color, pinned: input.pinned, labelIds: input.labelIds, archived_at: null, deleted_at: null },
    ),
  )

  const totals = await getAccountTotals(db, userId)
  const prospective = quotaFromTotals(totals.noteCount + 1, totals.bytes + byteSize)
  if (prospective.exceeded) {
    throw quotaExceededError(prospective)
  }

  const nowIso = new Date().toISOString()
  const seq = await allocateSeq(db, userId)
  const inserted = await insertNoteWithQuotaGuard(db, {
    id: noteId,
    userId,
    type: columns.type,
    title: columns.title,
    body_text: columns.body_text,
    items_json: columns.items_json,
    color: input.color,
    pinned: input.pinned,
    byteSize,
    conflictOfId: null,
    nowIso,
    seq,
    quota,
  })

  if (!inserted) {
    const racedReplay = await readReplay<{ note: Note }>(db, userId, input.operation_id)
    if (racedReplay) return racedReplay
    const racedNote = await getNoteById(db, userId, noteId)
    if (racedNote) {
      const response = { note: racedNote }
      await saveLedger(db, {
        userId,
        operationId: input.operation_id,
        entityType: 'note',
        entityId: noteId,
        resultRevision: racedNote.revision,
        response,
      })
      return { data: response, replayed: true }
    }
    const freshQuota = await getAccountQuota(db, userId)
    throw quotaExceededError(freshQuota)
  }

  await insertNoteLabels(db, userId, noteId, input.labelIds)
  const note = await getNoteById(db, userId, noteId)
  if (!note) throw new Error('Failed to read created note.')
  const response = { note }
  await saveLedger(db, {
    userId,
    operationId: input.operation_id,
    entityType: 'note',
    entityId: noteId,
    resultRevision: note.revision,
    response,
    nowIso,
  })
  return { data: response, replayed: false }
}

async function createConflictCopy(
  db: D1Database,
  userId: string,
  operationId: string,
  originalNoteId: string,
  reason: ConflictReason,
  serverNote: Note | null,
  patch: Omit<NotePatchInput, 'operation_id' | 'base_revision'>,
  tombstoneNoteType: 'text' | 'checklist' | null,
): Promise<LedgerResult<NoteUpdateResult>> {
  const copyId = await deterministicUuid(`azkeep:conflict-copy:${userId}:${operationId}`)
  const existingCopy = await getNoteById(db, userId, copyId)
  const buildResult = (conflictNote: Note): NoteUpdateResult => ({
    outcome: 'conflict',
    reason,
    note: serverNote,
    conflict_note: conflictNote,
  })

  if (existingCopy) {
    const response = buildResult(existingCopy)
    await saveLedger(db, {
      userId,
      operationId,
      entityType: 'note',
      entityId: copyId,
      resultRevision: existingCopy.revision,
      response,
    })
    return { data: response, replayed: true }
  }

  const type = serverNote?.type ?? tombstoneNoteType ?? (patch.items !== undefined ? 'checklist' : 'text')
  const baseTitle = serverNote?.title ?? ''
  const title = patch.title ?? baseTitle
  let bodyText: string | null = null
  let itemsJson: string | null = null
  let itemsForQuota: ChecklistItem[] = []

  if (type === 'text') {
    const baseBody = serverNote?.type === 'text' ? serverNote.body : ''
    bodyText = patch.body ?? baseBody
  } else {
    const baseItems = serverNote?.type === 'checklist' ? serverNote.items : []
    const items = sortItems(patch.items ?? baseItems)
    itemsForQuota = items
    itemsJson = JSON.stringify(items)
  }

  const color = patch.color ?? serverNote?.color ?? 'default'
  const pinned = patch.pinned ?? serverNote?.pinned ?? false
  const labelIds = patch.labelIds ?? serverNote?.labelIds ?? []

  if (patch.labelIds !== undefined && !(await labelsBelongToUser(db, userId, patch.labelIds))) {
    throw validationError('One or more labels do not belong to this account.')
  }

  const byteSize = computeNoteByteSize(
    quotaSubjectNote(
      type,
      type === 'text' ? { title, body: bodyText ?? '' } : { title, items: itemsForQuota },
      { color, pinned, labelIds, archived_at: null, deleted_at: null },
    ),
  )
  const quota = await getAccountQuota(db, userId)
  const totals = await getAccountTotals(db, userId)
  const prospective = quotaFromTotals(totals.noteCount + 1, totals.bytes + byteSize)
  if (prospective.exceeded) throw quotaExceededError(prospective)

  const nowIso = new Date().toISOString()
  const seq = await allocateSeq(db, userId)
  const inserted = await insertNoteWithQuotaGuard(db, {
    id: copyId,
    userId,
    type,
    title,
    body_text: bodyText,
    items_json: itemsJson,
    color,
    pinned,
    byteSize,
    conflictOfId: originalNoteId,
    nowIso,
    seq,
    quota,
  })

  if (!inserted) {
    const racedCopy = await getNoteById(db, userId, copyId)
    if (racedCopy) {
      const response = buildResult(racedCopy)
      await saveLedger(db, {
        userId,
        operationId,
        entityType: 'note',
        entityId: copyId,
        resultRevision: racedCopy.revision,
        response,
      })
      return { data: response, replayed: true }
    }
    throw quotaExceededError(quota)
  }

  await insertNoteLabels(db, userId, copyId, labelIds)
  const conflictNote = await getNoteById(db, userId, copyId)
  if (!conflictNote) throw new Error('Failed to read conflict copy.')
  const response = buildResult(conflictNote)
  await saveLedger(db, {
    userId,
    operationId,
    entityType: 'note',
    entityId: copyId,
    resultRevision: conflictNote.revision,
    response,
    nowIso,
  })
  return { data: response, replayed: false }
}

async function resolveConflictCopy(
  db: D1Database,
  userId: string,
  originalNoteId: string,
  patch: NotePatchInput,
): Promise<LedgerResult<NoteUpdateResult>> {
  const row = await getNoteRow(db, userId, originalNoteId)
  const { operation_id, base_revision: _baseRevision, ...patchFields } = patch

  if (!row) {
    const tombstone: TombstoneRow | null = await getTombstone(db, userId, 'note', originalNoteId)
    if (!tombstone) {
      throw new ApiHttpError(404, API_ERROR_CODES.NOT_FOUND, 'Note not found.')
    }
    return createConflictCopy(
      db,
      userId,
      operation_id,
      originalNoteId,
      'deleted_permanently',
      null,
      patchFields,
      tombstone.note_type,
    )
  }

  const serverNote = await getNoteById(db, userId, originalNoteId)
  if (!serverNote) throw new ApiHttpError(404, API_ERROR_CODES.NOT_FOUND, 'Note not found.')
  const reason: ConflictReason = row.deleted_at ? 'in_trash' : 'revision_mismatch'
  return createConflictCopy(db, userId, operation_id, originalNoteId, reason, serverNote, patchFields, row.type)
}

export async function updateNote(
  db: D1Database,
  userId: string,
  noteId: string,
  patch: NotePatchInput,
): Promise<LedgerResult<NoteUpdateResult>> {
  const replay = await readReplay<NoteUpdateResult>(db, userId, patch.operation_id)
  if (replay) return replay

  if (patch.labelIds !== undefined && !(await labelsBelongToUser(db, userId, patch.labelIds))) {
    throw validationError('One or more labels do not belong to this account.')
  }

  const row = await getNoteRow(db, userId, noteId)
  if (!row || row.revision !== patch.base_revision || row.deleted_at) {
    return resolveConflictCopy(db, userId, noteId, patch)
  }

  if (row.type === 'text' && patch.items !== undefined) {
    throw validationError('Checklist items cannot be applied to a text note.')
  }
  if (row.type === 'checklist' && patch.body !== undefined) {
    throw validationError('Body text cannot be applied to a checklist note.')
  }

  const title = patch.title ?? row.title
  const bodyText = row.type === 'text' ? (patch.body ?? row.body_text ?? '') : null
  const items =
    row.type === 'checklist'
      ? sortItems(patch.items ?? parseChecklistItems(row.items_json))
      : undefined
  const itemsJson = row.type === 'checklist' ? JSON.stringify(items) : null
  const color = patch.color ?? row.color
  const pinned = patch.pinned ?? row.pinned === 1
  const labelIds = patch.labelIds ?? (await getLabelIdsByNote(db, userId)).get(noteId) ?? []
  const byteSize = computeNoteByteSize(
    quotaSubjectNote(
      row.type,
      row.type === 'text' ? { title, body: bodyText ?? '' } : { title, items: items ?? [] },
      { color, pinned, labelIds, archived_at: row.archived_at, deleted_at: row.deleted_at },
    ),
  )

  const nowIso = new Date().toISOString()
  const seq = await allocateSeq(db, userId)
  const updatedRow = await db
    .prepare(
      `UPDATE notes
       SET title = ?, body_text = ?, items_json = ?, color = ?, pinned = ?, byte_size = ?,
           revision = revision + 1, updated_at = ?, seq = ?
       WHERE user_id = ? AND id = ? AND revision = ? AND deleted_at IS NULL
       RETURNING id`,
    )
    .bind(
      title,
      bodyText,
      itemsJson,
      color,
      pinned ? 1 : 0,
      byteSize,
      nowIso,
      seq,
      userId,
      noteId,
      patch.base_revision,
    )
    .first<{ id: string }>()

  if (!updatedRow) {
    // A simultaneous delete/edit landed between read and write; keep both versions.
    return resolveConflictCopy(db, userId, noteId, patch)
  }

  if (patch.labelIds !== undefined) {
    await replaceNoteLabels(db, userId, noteId, patch.labelIds)
  }

  const note = await getNoteById(db, userId, noteId)
  if (!note) throw new Error('Failed to read updated note.')
  const response: NoteUpdateResult = { outcome: 'updated', note }
  await saveLedger(db, {
    userId,
    operationId: patch.operation_id,
    entityType: 'note',
    entityId: noteId,
    resultRevision: note.revision,
    response,
    nowIso,
  })
  return { data: response, replayed: false }
}

export async function mutateNoteLifecycle(
  db: D1Database,
  userId: string,
  noteId: string,
  action: NoteLifecycleAction,
  meta: { operation_id: string; base_revision: number },
): Promise<LedgerResult<{ note: Note }>> {
  const replay = await readReplay<{ note: Note }>(db, userId, meta.operation_id)
  if (replay) return replay

  const row = await getNoteRow(db, userId, noteId)
  if (!row) throw new ApiHttpError(404, API_ERROR_CODES.NOT_FOUND, 'Note not found.')
  if (row.revision !== meta.base_revision) {
    const current = await getNoteById(db, userId, noteId)
    throw new ApiHttpError(
      409,
      API_ERROR_CODES.CONFLICT,
      'The note changed on another device. Refresh before trying again.',
      { outcome: 'revision_mismatch', note: current },
    )
  }

  if ((action === 'archive' || action === 'unarchive') && row.deleted_at) {
    throw new ApiHttpError(409, API_ERROR_CODES.CONFLICT, 'Trashed notes cannot be archived or unarchived.')
  }

  const nowIso = new Date().toISOString()
  let archivedAt = row.archived_at
  let deletedAt = row.deleted_at
  if (action === 'archive') archivedAt = row.archived_at ?? nowIso
  if (action === 'unarchive') archivedAt = null
  if (action === 'trash') deletedAt = row.deleted_at ?? nowIso
  if (action === 'restore') {
    deletedAt = null
    archivedAt = null
  }

  const labelIds = (await getLabelIdsByNote(db, userId)).get(noteId) ?? []
  const items = row.type === 'checklist' ? parseChecklistItems(row.items_json) : undefined
  const byteSize = computeNoteByteSize(
    quotaSubjectNote(
      row.type,
      row.type === 'text' ? { title: row.title, body: row.body_text ?? '' } : { title: row.title, items: items ?? [] },
      { color: row.color, pinned: row.pinned === 1, labelIds, archived_at: archivedAt, deleted_at: deletedAt },
    ),
  )

  const seq = await allocateSeq(db, userId)
  const updatedRow = await db
    .prepare(
      `UPDATE notes
       SET archived_at = ?, deleted_at = ?, byte_size = ?, revision = revision + 1,
           updated_at = ?, seq = ?
       WHERE user_id = ? AND id = ? AND revision = ?
       RETURNING id`,
    )
    .bind(archivedAt, deletedAt, byteSize, nowIso, seq, userId, noteId, meta.base_revision)
    .first<{ id: string }>()

  if (!updatedRow) {
    const current = await getNoteById(db, userId, noteId)
    if (!current) throw new ApiHttpError(404, API_ERROR_CODES.NOT_FOUND, 'Note not found.')
    throw new ApiHttpError(
      409,
      API_ERROR_CODES.CONFLICT,
      'The note changed on another device. Refresh before trying again.',
      { outcome: 'revision_mismatch', note: current },
    )
  }

  const note = await getNoteById(db, userId, noteId)
  if (!note) throw new Error('Failed to read mutated note.')
  const response = { note }
  await saveLedger(db, {
    userId,
    operationId: meta.operation_id,
    entityType: 'note',
    entityId: noteId,
    resultRevision: note.revision,
    response,
    nowIso,
  })
  return { data: response, replayed: false }
}

export async function deleteNotePermanently(
  db: D1Database,
  userId: string,
  noteId: string,
  meta: { operation_id: string; base_revision: number },
): Promise<LedgerResult<{ deleted: true; id: string }>> {
  const replay = await readReplay<{ deleted: true; id: string }>(db, userId, meta.operation_id)
  if (replay) return replay

  const row = await getNoteRow(db, userId, noteId)
  if (!row) throw new ApiHttpError(404, API_ERROR_CODES.NOT_FOUND, 'Note not found.')
  if (row.revision !== meta.base_revision) {
    const current = await getNoteById(db, userId, noteId)
    throw new ApiHttpError(
      409,
      API_ERROR_CODES.CONFLICT,
      'The note changed on another device. Refresh before trying again.',
      { outcome: 'revision_mismatch', note: current },
    )
  }
  if (!row.deleted_at) {
    const current = await getNoteById(db, userId, noteId)
    throw new ApiHttpError(
      409,
      API_ERROR_CODES.CONFLICT,
      'Move the note to Trash before deleting it permanently.',
      { note: current },
    )
  }

  const nowIso = new Date().toISOString()
  const seq = await allocateSeq(db, userId)
  const deleted = await db
    .prepare(
      `DELETE FROM notes
       WHERE user_id = ? AND id = ? AND revision = ? AND deleted_at IS NOT NULL
       RETURNING id`,
    )
    .bind(userId, noteId, meta.base_revision)
    .first<{ id: string }>()

  if (!deleted) {
    const current = await getNoteById(db, userId, noteId)
    throw new ApiHttpError(
      409,
      API_ERROR_CODES.CONFLICT,
      'The note changed on another device. Refresh before trying again.',
      { outcome: 'revision_mismatch', note: current },
    )
  }

  await db.prepare('DELETE FROM note_labels WHERE user_id = ? AND note_id = ?').bind(userId, noteId).run()
  await db
    .prepare(
      `INSERT INTO sync_tombstones (user_id, entity_type, entity_id, seq, deleted_at, note_type)
       VALUES (?, 'note', ?, ?, ?, ?)
       ON CONFLICT(user_id, entity_type, entity_id)
       DO UPDATE SET seq = excluded.seq, deleted_at = excluded.deleted_at, note_type = excluded.note_type`,
    )
    .bind(userId, noteId, seq, nowIso, row.type)
    .run()

  const response = { deleted: true as const, id: noteId }
  await saveLedger(db, {
    userId,
    operationId: meta.operation_id,
    entityType: 'note',
    entityId: noteId,
    resultRevision: row.revision,
    response,
    nowIso,
  })
  return { data: response, replayed: false }
}

export function tombstonesToPublic(rows: readonly TombstoneRow[]): Tombstone[] {
  return rows.map((row) => ({
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    seq: row.seq,
    deleted_at: row.deleted_at,
  }))
}

// Kept for callers that need to serialize a row with its labels without extra queries.
export async function readNoteWithLabels(db: D1Database, userId: string, row: NoteRow): Promise<Note> {
  const labels = (await getLabelIdsByNote(db, userId)).get(row.id) ?? []
  return noteRowToNote(row, labels)
}
