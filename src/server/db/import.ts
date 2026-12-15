import { API_ERROR_CODES, BETA_LIMITS } from '@/shared/constants'
import {
  computeNoteByteSize,
  computeNotesTotalBytes,
  quotaFromTotals,
  type QuotaNote,
} from '@/shared/quota'
import type { ExportEnvelope, ImportCommitResult, ImportPreview } from '@/shared/schemas'
import { deterministicUuid } from '../auth/crypto'
import { ApiHttpError } from '../http'
import {
  allocateSeq,
  getAccountTotals,
  getLedgerRow,
  listLabelsForUser,
  noteContentToColumns,
  type LabelRow,
} from './data'

export interface LedgerResult<T> {
  data: T
  replayed: boolean
}

function previewForPayload(
  payload: ExportEnvelope,
  current: { noteCount: number; bytes: number },
  existingLabels: readonly { name: string }[],
): ImportPreview {
  let active_notes = 0
  let archived_notes = 0
  let trashed_notes = 0
  for (const note of payload.notes) {
    if (note.deleted_at) trashed_notes += 1
    else if (note.archived_at) archived_notes += 1
    else active_notes += 1
  }
  const bytes = computeNotesTotalBytes(payload.notes)
  const noteQuota = quotaFromTotals(current.noteCount + payload.notes.length, current.bytes + bytes)

  const existingNames = new Set(existingLabels.map((label) => label.name.toLowerCase()))
  let labelsToCreate = 0
  for (const label of payload.labels) {
    if (!existingNames.has(label.name.toLowerCase())) {
      existingNames.add(label.name.toLowerCase())
      labelsToCreate += 1
    }
  }
  const labelsWithinQuota = existingLabels.length + labelsToCreate <= BETA_LIMITS.maxLabelsPerAccount

  return {
    active_notes,
    archived_notes,
    trashed_notes,
    labels: payload.labels.length,
    bytes,
    within_quota: !noteQuota.exceeded && labelsWithinQuota,
  }
}

export async function previewImport(
  db: D1Database,
  userId: string,
  payload: ExportEnvelope,
): Promise<ImportPreview> {
  const [totals, labels] = await Promise.all([
    getAccountTotals(db, userId),
    listLabelsForUser(db, userId),
  ])
  return previewForPayload(payload, totals, labels)
}

function importQuotaError(preview: ImportPreview): ApiHttpError {
  return new ApiHttpError(
    413,
    API_ERROR_CODES.QUOTA_EXCEEDED,
    `Beta limit reached: importing this file would exceed the account limit (${BETA_LIMITS.maxNotesPerAccount} notes / ${BETA_LIMITS.maxAccountBytes} bytes / ${BETA_LIMITS.maxLabelsPerAccount} labels).`,
    { preview },
  )
}

function quotaSubject(note: ExportEnvelope['notes'][number], labelIds: readonly string[], deletedAt: string | null): QuotaNote {
  return {
    type: note.type,
    title: note.title,
    ...(note.type === 'text' ? { body: note.body } : { items: note.items }),
    color: note.color,
    pinned: note.pinned,
    labelIds,
    archived_at: note.archived_at,
    deleted_at: deletedAt,
  }
}

async function saveImportLedger(
  db: D1Database,
  userId: string,
  operationId: string,
  response: ImportCommitResult,
  nowIso: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO operation_ledger
        (user_id, operation_id, entity_type, entity_id, result_revision, response_json, created_at)
       VALUES (?, ?, 'import', ?, NULL, ?, ?)`,
    )
    .bind(userId, operationId, operationId, JSON.stringify(response), nowIso)
    .run()
}

/**
 * Imports an export as new entities without touching existing notes:
 * - every incoming note gets a fresh deterministic UUID tied to user + operation_id + old id;
 * - labels with an existing case-insensitive name are reused, new names get new IDs;
 * - archived status/timestamps, colour, pin, checklist items, and label links are preserved;
 * - trashed notes stay in Trash and receive a fresh 30-day server retention clock;
 * - the operation ledger replays retries byte-for-byte without duplicating rows.
 */
export async function commitImport(
  db: D1Database,
  userId: string,
  input: { operation_id: string; payload: ExportEnvelope },
  now = new Date(),
): Promise<LedgerResult<ImportCommitResult>> {
  const ledger = await getLedgerRow(db, userId, input.operation_id)
  if (ledger) {
    return { data: JSON.parse(ledger.response_json) as ImportCommitResult, replayed: true }
  }

  const nowIso = now.toISOString()
  const [totals, existingLabels] = await Promise.all([
    getAccountTotals(db, userId),
    listLabelsForUser(db, userId),
  ])
  const preview = previewForPayload(input.payload, totals, existingLabels)
  if (!preview.within_quota) throw importQuotaError(preview)

  const labelIdByOldId = new Map<string, string>()
  const labelsByLowerName = new Map(existingLabels.map((label) => [label.name.toLowerCase(), label]))
  let labelsCreated = 0
  let labelsReused = 0

  for (const label of input.payload.labels) {
    const existingByName = labelsByLowerName.get(label.name.toLowerCase())
    if (existingByName) {
      labelIdByOldId.set(label.id, existingByName.id)
      labelsReused += 1
      continue
    }

    const newLabelId = await deterministicUuid(
      `azkeep:import:label:${userId}:${input.operation_id}:${label.id}`,
    )
    const existingById = await db
      .prepare('SELECT * FROM labels WHERE user_id = ? AND id = ?')
      .bind(userId, newLabelId)
      .first<LabelRow>()
    if (existingById) {
      labelIdByOldId.set(label.id, existingById.id)
      labelsByLowerName.set(existingById.name.toLowerCase(), existingById)
      labelsReused += 1
      continue
    }

    const inserted = await db
      .prepare(
        `INSERT OR IGNORE INTO labels (id, user_id, name, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM labels WHERE user_id = ?) < ?
         RETURNING id`,
      )
      .bind(
        newLabelId,
        userId,
        label.name,
        label.created_at,
        label.updated_at,
        userId,
        BETA_LIMITS.maxLabelsPerAccount,
      )
      .first<{ id: string }>()

    if (inserted) {
      const row: LabelRow = {
        id: newLabelId,
        user_id: userId,
        name: label.name,
        created_at: label.created_at,
        updated_at: label.updated_at,
      }
      labelIdByOldId.set(label.id, newLabelId)
      labelsByLowerName.set(label.name.toLowerCase(), row)
      labelsCreated += 1
      continue
    }

    // A concurrent request may have created the same label name; reuse it rather than fail.
    const raced = await db
      .prepare('SELECT * FROM labels WHERE user_id = ? AND lower(name) = lower(?)')
      .bind(userId, label.name)
      .first<LabelRow>()
    if (raced) {
      labelIdByOldId.set(label.id, raced.id)
      labelsByLowerName.set(raced.name.toLowerCase(), raced)
      labelsReused += 1
      continue
    }
    throw importQuotaError({ ...preview, within_quota: false })
  }

  const newNoteIdByOldId = new Map<string, string>()
  for (const note of input.payload.notes) {
    newNoteIdByOldId.set(
      note.id,
      await deterministicUuid(`azkeep:import:note:${userId}:${input.operation_id}:${note.id}`),
    )
  }

  let importedBytes = 0
  for (const note of input.payload.notes) {
    const newId = newNoteIdByOldId.get(note.id) as string
    const mappedLabelIds = note.labelIds
      .map((oldId) => labelIdByOldId.get(oldId))
      .filter((value): value is string => Boolean(value))
    // Keep one association per label even if two incoming labels resolved to the same existing label.
    const uniqueLabelIds = [...new Set(mappedLabelIds)]
    // Trash stays Trash, but imported trashed notes start a fresh server-side 30-day window.
    const deletedAt = note.deleted_at ? nowIso : null
    const archivedAt = note.archived_at
    const conflictOfId = note.conflict_of_id
      ? (newNoteIdByOldId.get(note.conflict_of_id) ?? null)
      : null
    const columns = noteContentToColumns(
      note.type === 'text'
        ? { type: 'text', title: note.title, body: note.body }
        : { type: 'checklist', title: note.title, items: note.items },
    )
    const byteSize = computeNoteByteSize(quotaSubject(note, uniqueLabelIds, deletedAt))
    importedBytes += byteSize

    const existing = await db
      .prepare('SELECT id FROM notes WHERE user_id = ? AND id = ?')
      .bind(userId, newId)
      .first<{ id: string }>()
    if (!existing) {
      const seq = await allocateSeq(db, userId)
      const inserted = await db
        .prepare(
          `INSERT OR IGNORE INTO notes
            (id, user_id, type, title, body_text, items_json, color, pinned, revision, byte_size,
             archived_at, deleted_at, conflict_of_id, created_at, updated_at, seq)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?
           WHERE (SELECT COUNT(*) FROM notes WHERE user_id = ?) < ?
             AND (SELECT COALESCE(SUM(byte_size), 0) FROM notes WHERE user_id = ?) + ? <= ?
           RETURNING id`,
        )
        .bind(
          newId,
          userId,
          columns.type,
          columns.title,
          columns.body_text,
          columns.items_json,
          note.color,
          note.pinned ? 1 : 0,
          byteSize,
          archivedAt,
          deletedAt,
          conflictOfId,
          note.created_at,
          note.updated_at,
          seq,
          userId,
          BETA_LIMITS.maxNotesPerAccount,
          userId,
          byteSize,
          BETA_LIMITS.maxAccountBytes,
        )
        .first<{ id: string }>()
      if (!inserted) {
        const racedNote = await db
          .prepare('SELECT id FROM notes WHERE user_id = ? AND id = ?')
          .bind(userId, newId)
          .first<{ id: string }>()
        if (!racedNote) throw importQuotaError(preview)
      }
    }

    for (const labelId of uniqueLabelIds) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO note_labels (user_id, note_id, label_id)
           SELECT ?, ?, id FROM labels WHERE user_id = ? AND id = ?`,
        )
        .bind(userId, newId, userId, labelId)
        .run()
    }
  }

  const result: ImportCommitResult = {
    operation_id: input.operation_id,
    imported: {
      total_notes: input.payload.notes.length,
      active_notes: preview.active_notes,
      archived_notes: preview.archived_notes,
      trashed_notes: preview.trashed_notes,
      labels: input.payload.labels.length,
      labels_created: labelsCreated,
      labels_reused: labelsReused,
      bytes: importedBytes,
    },
    preview,
  }
  await saveImportLedger(db, userId, input.operation_id, result, nowIso)
  return { data: result, replayed: false }
}
