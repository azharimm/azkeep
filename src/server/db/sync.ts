import type { Note, SyncResponse, Tombstone } from '@/shared/schemas'
import {
  getLabelIdsByNote,
  listLabelsForUser,
  noteRowToNote,
  tombstoneRowToTombstone,
  type NoteRow,
  type TombstoneRow,
} from './data'

interface SyncCounterRow {
  last_seq: number
  min_retained_seq: number
}

interface ChangeRow {
  kind: 'note' | 'tombstone'
  entity_id: string
  seq: number
}

export async function buildSyncResponse(
  db: D1Database,
  userId: string,
  cursor: number,
  limit: number,
): Promise<SyncResponse> {
  const counter = await db
    .prepare('SELECT last_seq, min_retained_seq FROM user_sync_counters WHERE user_id = ?')
    .bind(userId)
    .first<SyncCounterRow>()
  const latestSeq = Number(counter?.last_seq ?? 0)
  const minRetainedSeq = Number(counter?.min_retained_seq ?? 0)

  const countersStale = cursor < minRetainedSeq || cursor > latestSeq
  const labels = await listLabelsForUser(db, userId)

  if (countersStale) {
    const noteRows = await db
      .prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY seq ASC, id ASC')
      .bind(userId)
      .all<NoteRow>()
    const tombstoneRows = await db
      .prepare('SELECT * FROM sync_tombstones WHERE user_id = ? ORDER BY seq ASC, entity_id ASC')
      .bind(userId)
      .all<TombstoneRow>()
    const labelMap = await getLabelIdsByNote(db, userId)
    const notes = (noteRows.results ?? []).map((row) => noteRowToNote(row, labelMap.get(row.id) ?? []))
    const tombstones: Tombstone[] = (tombstoneRows.results ?? []).map(tombstoneRowToTombstone)
    const deletedLabelIds = tombstones
      .filter((tombstone) => tombstone.entity_type === 'label')
      .map((tombstone) => tombstone.entity_id)

    return {
      cursor: latestSeq,
      latest_seq: latestSeq,
      require_full_resync: true,
      has_more: false,
      notes,
      labels,
      deleted_label_ids: deletedLabelIds,
      tombstones,
    }
  }

  const changeRows = await db
    .prepare(
      `SELECT kind, entity_id, seq FROM (
         SELECT 'note' AS kind, id AS entity_id, seq
         FROM notes WHERE user_id = ? AND seq > ?
         UNION ALL
         SELECT 'tombstone' AS kind, entity_id AS entity_id, seq
         FROM sync_tombstones WHERE user_id = ? AND seq > ?
       )
       ORDER BY seq ASC, entity_id ASC
       LIMIT ?`,
    )
    .bind(userId, cursor, userId, cursor, limit + 1)
    .all<ChangeRow>()

  const allChanges = changeRows.results ?? []
  const hasMore = allChanges.length > limit
  const page = hasMore ? allChanges.slice(0, limit) : allChanges

  const noteChanges = page.filter((change) => change.kind === 'note')
  const tombstoneChanges = page.filter((change) => change.kind === 'tombstone')

  const notes: Note[] = []
  if (noteChanges.length > 0) {
    const seqPlaceholders = noteChanges.map(() => '?').join(', ')
    const noteRows = await db
      .prepare(`SELECT * FROM notes WHERE user_id = ? AND seq IN (${seqPlaceholders}) ORDER BY seq ASC, id ASC`)
      .bind(userId, ...noteChanges.map((change) => change.seq))
      .all<NoteRow>()
    const labelMap = await getLabelIdsByNote(db, userId)
    for (const row of noteRows.results ?? []) {
      // Respect the exact seq order of the merged change stream.
      notes.push(noteRowToNote(row, labelMap.get(row.id) ?? []))
    }
  }

  const tombstones: Tombstone[] = []
  if (tombstoneChanges.length > 0) {
    const tombstoneSeqPlaceholders = tombstoneChanges.map(() => '?').join(', ')
    const rows = await db
      .prepare(
        `SELECT * FROM sync_tombstones WHERE user_id = ? AND seq IN (${tombstoneSeqPlaceholders})
         ORDER BY seq ASC, entity_id ASC`,
      )
      .bind(userId, ...tombstoneChanges.map((change) => change.seq))
      .all<TombstoneRow>()
    const allowedIds = new Set(tombstoneChanges.map((change) => `${change.entity_id}:${change.seq}`))
    for (const row of rows.results ?? []) {
      if (allowedIds.has(`${row.entity_id}:${row.seq}`)) tombstones.push(tombstoneRowToTombstone(row))
    }
  }

  const deletedLabelIds = tombstones
    .filter((tombstone) => tombstone.entity_type === 'label')
    .map((tombstone) => tombstone.entity_id)

  const lastSeq = page.at(-1)?.seq
  const nextCursor = hasMore && lastSeq !== undefined ? lastSeq : latestSeq

  return {
    cursor: nextCursor,
    latest_seq: latestSeq,
    require_full_resync: false,
    has_more: hasMore,
    notes,
    labels,
    deleted_label_ids: deletedLabelIds,
    tombstones,
  }
}
