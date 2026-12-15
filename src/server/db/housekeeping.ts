import { OPERATION_LEDGER_TTL_DAYS, TOMBSTONE_RETENTION_DAYS, TRASH_RETENTION_MS } from '@/shared/constants'
import { allocateSeq, type NoteRow, type TombstoneRow, type UserRow } from './data'
import { identityHashFor } from './users'

export interface HousekeepingSummary {
  expiredTrashPurged: number
  tombstonesPurged: number
  accountsPurged: number
  sessionsPurged: number
  ledgerPurged: number
  rateLimitsPurged: number
}

interface PurgeAccountRow extends UserRow {
  purge_after: string | null
}

/**
 * Daily server-side housekeeping (Phase 3):
 * - purge notes that have been in Trash for 30 days (server clock) and emit a tombstone;
 * - purge sync tombstones older than the 30-day retention window and advance the per-user
 *   `min_retained_seq` floor so stale cursors must perform a full resync;
 * - purge active data (notes, labels, links, sync counters, ledger, sessions) for accounts
 *   marked deleted, while keeping the `deletion_ledger` identity tombstone forever; the daily
 *   cron run guarantees deletion data is cleaned within 24 hours of the delete;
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

  // Accounts marked deleted are purged on the next daily run (<= 24h). The deletion ledger
  // row has no foreign key and is intentionally preserved to block resurrection forever.
  let accountsPurged = 0
  const deletedAccounts = await db
    .prepare(
      `SELECT u.*, dl.purge_after AS purge_after
       FROM users u
       LEFT JOIN deletion_ledger dl ON dl.user_id = u.id
       WHERE u.deleted_at IS NOT NULL AND u.deleted_at <= ?
       ORDER BY u.deleted_at ASC, u.id ASC
       LIMIT 100`,
    )
    .bind(nowIso)
    .all<PurgeAccountRow>()

  for (const account of deletedAccounts.results ?? []) {
    // Ensure the ledger entry exists even for accounts soft-deleted outside the normal flow.
    if (!account.purge_after) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO deletion_ledger (user_id, deleted_at, purge_after, identity_hash)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(
          account.id,
          account.deleted_at,
          new Date(Date.parse(account.deleted_at as string) + 24 * 60 * 60 * 1000).toISOString(),
          await identityHashFor(account.oidc_issuer, account.oidc_sub),
        )
        .run()
    } else {
      const existingLedger = await db
        .prepare('SELECT identity_hash FROM deletion_ledger WHERE user_id = ?')
        .bind(account.id)
        .first<{ identity_hash: string | null }>()
      if (!existingLedger?.identity_hash) {
        await db
          .prepare('UPDATE deletion_ledger SET identity_hash = ? WHERE user_id = ?')
          .bind(await identityHashFor(account.oidc_issuer, account.oidc_sub), account.id)
          .run()
      }
    }

    await db.batch([
      db.prepare('DELETE FROM note_labels WHERE user_id = ?').bind(account.id),
      db.prepare('DELETE FROM notes WHERE user_id = ?').bind(account.id),
      db.prepare('DELETE FROM labels WHERE user_id = ?').bind(account.id),
      db.prepare('DELETE FROM sync_tombstones WHERE user_id = ?').bind(account.id),
      db.prepare('DELETE FROM operation_ledger WHERE user_id = ?').bind(account.id),
      db.prepare('DELETE FROM user_sync_counters WHERE user_id = ?').bind(account.id),
      db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(account.id),
      db.prepare('DELETE FROM users WHERE id = ? AND deleted_at IS NOT NULL').bind(account.id),
    ])
    accountsPurged += 1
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
    accountsPurged,
    sessionsPurged: Number(sessionsResult.meta?.changes ?? 0),
    ledgerPurged: Number(ledgerResult.meta?.changes ?? 0),
    rateLimitsPurged: Number(rateLimitResult.meta?.changes ?? 0),
  }
}
