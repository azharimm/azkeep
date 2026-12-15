import { API_ERROR_CODES, BETA_LIMITS } from '@/shared/constants'
import type { Label } from '@/shared/schemas'
import { deterministicUuid } from '../auth/crypto'
import { ApiHttpError } from '../http'
import {
  allocateSeq,
  getLedgerRow,
  labelRowToLabel,
  listLabelsForUser,
  type LabelRow,
} from './data'

export interface LedgerResult<T> {
  data: T
  replayed: boolean
}

function parseLedgerData<T>(responseJson: string): T {
  return JSON.parse(responseJson) as T
}

async function readReplay<T>(db: D1Database, userId: string, operationId: string): Promise<LedgerResult<T> | null> {
  const ledger = await getLedgerRow(db, userId, operationId)
  if (!ledger) return null
  return { data: parseLedgerData<T>(ledger.response_json), replayed: true }
}

async function saveLabelLedger<T>(
  db: D1Database,
  params: { userId: string; operationId: string; entityId: string; response: T },
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO operation_ledger
        (user_id, operation_id, entity_type, entity_id, result_revision, response_json, created_at)
       VALUES (?, ?, 'label', ?, NULL, ?, ?)`,
    )
    .bind(
      params.userId,
      params.operationId,
      params.entityId,
      JSON.stringify(params.response),
      new Date().toISOString(),
    )
    .run()
}

async function getLabelRow(db: D1Database, userId: string, labelId: string): Promise<LabelRow | null> {
  return db
    .prepare('SELECT * FROM labels WHERE user_id = ? AND id = ?')
    .bind(userId, labelId)
    .first<LabelRow>()
}

async function assertLabelNameAvailable(
  db: D1Database,
  userId: string,
  name: string,
  exceptLabelId?: string,
): Promise<void> {
  const duplicate = await db
    .prepare('SELECT id FROM labels WHERE user_id = ? AND lower(name) = lower(?) AND id != ?')
    .bind(userId, name, exceptLabelId ?? '')
    .first<{ id: string }>()
  if (duplicate) {
    throw new ApiHttpError(409, API_ERROR_CODES.CONFLICT, 'A label with this name already exists.')
  }
}

export async function createLabel(
  db: D1Database,
  userId: string,
  input: { operation_id: string; name: string },
): Promise<LedgerResult<{ label: Label }>> {
  const replay = await readReplay<{ label: Label }>(db, userId, input.operation_id)
  if (replay) return replay

  await assertLabelNameAvailable(db, userId, input.name)

  const labelId = await deterministicUuid(`azkeep:create-label:${userId}:${input.operation_id}`)
  const existingByDeterministicId = await getLabelRow(db, userId, labelId)
  if (existingByDeterministicId) {
    const response = { label: labelRowToLabel(existingByDeterministicId) }
    await saveLabelLedger(db, { userId, operationId: input.operation_id, entityId: labelId, response })
    return { data: response, replayed: true }
  }

  const countRow = await db
    .prepare('SELECT COUNT(*) AS label_count FROM labels WHERE user_id = ?')
    .bind(userId)
    .first<{ label_count: number }>()
  if (Number(countRow?.label_count ?? 0) >= BETA_LIMITS.maxLabelsPerAccount) {
    throw new ApiHttpError(
      422,
      API_ERROR_CODES.QUOTA_EXCEEDED,
      `Beta limit reached: an account can have at most ${BETA_LIMITS.maxLabelsPerAccount} labels.`,
    )
  }

  const nowIso = new Date().toISOString()
  const row: LabelRow = {
    id: labelId,
    user_id: userId,
    name: input.name,
    created_at: nowIso,
    updated_at: nowIso,
  }

  const inserted = await db
    .prepare(
      `INSERT OR IGNORE INTO labels (id, user_id, name, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM labels WHERE user_id = ?) < ?
       RETURNING id`,
    )
    .bind(
      labelId,
      userId,
      input.name,
      nowIso,
      nowIso,
      userId,
      BETA_LIMITS.maxLabelsPerAccount,
    )
    .first<{ id: string }>()

  if (!inserted) {
    const raced = await readReplay<{ label: Label }>(db, userId, input.operation_id)
    if (raced) return raced
    const existing = await getLabelRow(db, userId, labelId)
    if (existing) {
      const response = { label: labelRowToLabel(existing) }
      await saveLabelLedger(db, { userId, operationId: input.operation_id, entityId: labelId, response })
      return { data: response, replayed: true }
    }
    throw new ApiHttpError(409, API_ERROR_CODES.CONFLICT, 'A label with this name already exists.')
  }

  const response = { label: labelRowToLabel(row) }
  await saveLabelLedger(db, { userId, operationId: input.operation_id, entityId: labelId, response })
  return { data: response, replayed: false }
}

export async function renameLabel(
  db: D1Database,
  userId: string,
  labelId: string,
  input: { operation_id: string; name: string },
): Promise<LedgerResult<{ label: Label }>> {
  const replay = await readReplay<{ label: Label }>(db, userId, input.operation_id)
  if (replay) return replay

  const row = await getLabelRow(db, userId, labelId)
  if (!row) throw new ApiHttpError(404, API_ERROR_CODES.NOT_FOUND, 'Label not found.')

  await assertLabelNameAvailable(db, userId, input.name, labelId)

  const nowIso = new Date().toISOString()
  try {
    await db
      .prepare('UPDATE labels SET name = ?, updated_at = ? WHERE user_id = ? AND id = ?')
      .bind(input.name, nowIso, userId, labelId)
      .run()
  } catch {
    throw new ApiHttpError(409, API_ERROR_CODES.CONFLICT, 'A label with this name already exists.')
  }

  const updated = await getLabelRow(db, userId, labelId)
  if (!updated) throw new ApiHttpError(404, API_ERROR_CODES.NOT_FOUND, 'Label not found.')
  const response = { label: labelRowToLabel(updated) }
  await saveLabelLedger(db, { userId, operationId: input.operation_id, entityId: labelId, response })
  return { data: response, replayed: false }
}

export async function deleteLabel(
  db: D1Database,
  userId: string,
  labelId: string,
  input: { operation_id: string },
): Promise<LedgerResult<{ deleted: true; id: string }>> {
  const replay = await readReplay<{ deleted: true; id: string }>(db, userId, input.operation_id)
  if (replay) return replay

  const row = await getLabelRow(db, userId, labelId)
  if (!row) {
    const tombstone = await db
      .prepare("SELECT entity_id FROM sync_tombstones WHERE user_id = ? AND entity_type = 'label' AND entity_id = ?")
      .bind(userId, labelId)
      .first<{ entity_id: string }>()
    if (!tombstone) throw new ApiHttpError(404, API_ERROR_CODES.NOT_FOUND, 'Label not found.')
  }

  const nowIso = new Date().toISOString()
  if (row) {
    const seq = await allocateSeq(db, userId)
    await db.prepare('DELETE FROM note_labels WHERE user_id = ? AND label_id = ?').bind(userId, labelId).run()
    await db.prepare('DELETE FROM labels WHERE user_id = ? AND id = ?').bind(userId, labelId).run()
    await db
      .prepare(
        `INSERT INTO sync_tombstones (user_id, entity_type, entity_id, seq, deleted_at, note_type)
         VALUES (?, 'label', ?, ?, ?, NULL)
         ON CONFLICT(user_id, entity_type, entity_id) DO UPDATE SET seq = excluded.seq, deleted_at = excluded.deleted_at`,
      )
      .bind(userId, labelId, seq, nowIso)
      .run()
  }

  const response = { deleted: true as const, id: labelId }
  await saveLabelLedger(db, { userId, operationId: input.operation_id, entityId: labelId, response })
  return { data: response, replayed: false }
}

export async function listUserLabels(db: D1Database, userId: string): Promise<Label[]> {
  return listLabelsForUser(db, userId)
}
