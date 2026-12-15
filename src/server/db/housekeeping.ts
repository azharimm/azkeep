import { OPERATION_LEDGER_TTL_DAYS, TOMBSTONE_RETENTION_DAYS, TRASH_RETENTION_MS } from '@/shared/constants'
import { allocateSeq, type NoteRow, type TombstoneRow } from './data'

export interface HousekeepingSummary {
  expiredTrashPurged: number
  tombstonesPurged: number
  sessionsPurged: number
  ledgerPurged: number
  rateLimitsPurged: number
}

/**
 * Daily server-side housekeeping (Phase 1 subset):
 * - purge notes that have been in Trash for 30 days (server clock) and emit a tombstone;
 * - purge sync tombstones older than the 30-day retention window and advance the per-user
 *   `min_retained_seq` floor so stale cursors must perform a full resync;
 * - purge expired sessions, old operation-ledger rows, and expired auth rate-limit buckets.
 */
export async function runHousekeeping(db: D1Database, nowMs = Date.now()): Promise<HousekeepingSummary> {
  const nowIso = new Date(nowMs).toISOString()
  const trashCutoffIso = new Date(nowMs - TRASH_RETENTION_MS).toISOString()
  const tombstoneCutoffIso = new Date(nowMs - TOMBSTONE_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const ledgerCutoffIso = new Date(nowMs - OPERATION_LEDGER_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString()

  let expiredTrashPurged = 0
  const expiredNotes = await db
    .prepare(
      `SELECT * FROM notes
       WHERE deleted_at IS NOT NULL AND deleted_at <= ?
       ORDER BY deleted_at ASC, id ASC
       LIMIT 500`,
    )
    .bind(trashCutoffIso)
    .all<NoteRow>()

  for (const row of expiredNotes.results ?? []) {
    const seq = await allocateSeq(db, row.user_id)
    const deleted = await db
      .prepare('DELETE FROM notes WHERE user_id = ? AND id = ? AND deleted_at IS NOT NULL RETURNING id')
      .bind(row.user_id, row.id)
      .first<{ id: string }>()
    if (!deleted) continue
    await db.prepare('DELETE FROM note_labels WHERE user_id = ? AND note_id = ?').bind(row.user_id, row.id).run()
    await db
      .prepare(
        `INSERT INTO sync_tombstones (user_id, entity_type, entity_id, seq, deleted_at, note_type)
         VALUES (?, 'note', ?, ?, ?, ?)
         ON CONFLICT(user_id, entity_type, entity_id)
         DO UPDATE SET seq = excluded.seq, deleted_at = excluded.deleted_at, note_type = excluded.note_type`,
      )
      .bind(row.user_id, row.id, seq, nowIso, row.type)
      .run()
    expiredTrashPurged += 1
  }

  let tombstonesPurged = 0
  const expiredTombstones = await db
    .prepare('SELECT * FROM sync_tombstones WHERE deleted_at <= ? ORDER BY user_id ASC, seq ASC')
    .bind(tombstoneCutoffIso)
    .all<TombstoneRow>()

  const maxPurgedSeqByUser = new Map<string, number>()
  for (const tombstone of expiredTombstones.results ?? []) {
    const deleted = await db
      .prepare(
        'DELETE FROM sync_tombstones WHERE user_id = ? AND entity_type = ? AND entity_id = ? AND seq <= ? RETURNING entity_id',
      )
      .bind(tombstone.user_id, tombstone.entity_type, tombstone.entity_id, tombstone.seq)
      .first<{ entity_id: string }>()
    if (!deleted) continue
    tombstonesPurged += 1
    const currentMax = maxPurgedSeqByUser.get(tombstone.user_id) ?? 0
    if (tombstone.seq > currentMax) maxPurgedSeqByUser.set(tombstone.user_id, tombstone.seq)
  }

  for (const [userId, maxSeq] of maxPurgedSeqByUser) {
    await db
      .prepare(
        `UPDATE user_sync_counters
         SET min_retained_seq = CASE WHEN min_retained_seq < ? THEN ? ELSE min_retained_seq END
         WHERE user_id = ?`,
      )
      .bind(maxSeq, maxSeq, userId)
      .run()
  }

  const sessionsResult = await db
    .prepare('DELETE FROM sessions WHERE expires_at <= ?')
    .bind(nowIso)
    .run()
  const ledgerResult = await db
    .prepare('DELETE FROM operation_ledger WHERE created_at <= ?')
    .bind(ledgerCutoffIso)
    .run()
  const rateLimitResult = await db
    .prepare('DELETE FROM auth_rate_limits WHERE reset_at <= ?')
    .bind(nowIso)
    .run()

  return {
    expiredTrashPurged,
    tombstonesPurged,
    sessionsPurged: Number(sessionsResult.meta?.changes ?? 0),
    ledgerPurged: Number(ledgerResult.meta?.changes ?? 0),
    rateLimitsPurged: Number(rateLimitResult.meta?.changes ?? 0),
  }
}
