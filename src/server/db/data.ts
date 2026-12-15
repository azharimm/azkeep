import type { Locale, NoteColor, ThemePreference } from '@/shared/constants'
import { BETA_LIMITS } from '@/shared/constants'
import { quotaFromTotals, type AccountQuota } from '@/shared/quota'
import type { ChecklistItem, Label, Note, NoteContent, Tombstone, UserProfile } from '@/shared/schemas'

export interface UserRow {
  id: string
  oidc_issuer: string
  oidc_sub: string
  email: string
  name: string
  avatar_url: string | null
  lang: Locale
  theme: ThemePreference
  deleted_at: string | null
  created_at: string
  updated_at: string
}

export interface SessionRow {
  id_hash: string
  user_id: string
  expires_at: string
  reauth_at: string | null
  csrf_token: string
  created_at: string
  last_seen_at: string
}

export interface NoteRow {
  id: string
  user_id: string
  type: 'text' | 'checklist'
  title: string
  body_text: string | null
  items_json: string | null
  color: NoteColor
  pinned: number
  revision: number
  byte_size: number
  archived_at: string | null
  deleted_at: string | null
  conflict_of_id: string | null
  created_at: string
  updated_at: string
  seq: number
}

export interface LabelRow {
  id: string
  user_id: string
  name: string
  created_at: string
  updated_at: string
}

export interface LedgerRow {
  user_id: string
  operation_id: string
  entity_type: string
  entity_id: string
  result_revision: number | null
  response_json: string
  created_at: string
}

export interface TombstoneRow {
  user_id: string
  entity_type: 'note' | 'label'
  entity_id: string
  seq: number
  deleted_at: string
  note_type: 'text' | 'checklist' | null
}

export function userRowToProfile(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatar_url: row.avatar_url,
    lang: row.lang,
    theme: row.theme,
  }
}

export function labelRowToLabel(row: LabelRow): Label {
  return {
    id: row.id,
    name: row.name,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

export function parseChecklistItems(json: string | null): ChecklistItem[] {
  if (!json) return []
  try {
    const parsed = JSON.parse(json) as ChecklistItem[]
    if (!Array.isArray(parsed)) return []
    return [...parsed].sort((a, b) => a.order - b.order)
  } catch {
    return []
  }
}

export function noteRowToNote(row: NoteRow, labelIds: readonly string[]): Note {
  const base = {
    id: row.id,
    title: row.title,
    color: row.color,
    pinned: row.pinned === 1,
    labelIds: [...labelIds],
    revision: row.revision,
    archived_at: row.archived_at,
    deleted_at: row.deleted_at,
    conflict_of_id: row.conflict_of_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
  if (row.type === 'text') {
    return { ...base, type: 'text', body: row.body_text ?? '' }
  }
  return { ...base, type: 'checklist', items: parseChecklistItems(row.items_json) }
}

export function noteContentToColumns(content: NoteContent): {
  type: 'text' | 'checklist'
  title: string
  body_text: string | null
  items_json: string | null
} {
  if (content.type === 'text') {
    return { type: 'text', title: content.title, body_text: content.body, items_json: null }
  }
  const items = [...content.items].sort((a, b) => a.order - b.order)
  return { type: 'checklist', title: content.title, body_text: null, items_json: JSON.stringify(items) }
}

export function tombstoneRowToTombstone(row: TombstoneRow): Tombstone {
  return {
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    seq: row.seq,
    deleted_at: row.deleted_at,
  }
}

export async function getAccountTotals(db: D1Database, userId: string): Promise<{ noteCount: number; bytes: number }> {
  const row = await db
    .prepare('SELECT COUNT(*) AS note_count, COALESCE(SUM(byte_size), 0) AS bytes FROM notes WHERE user_id = ?')
    .bind(userId)
    .first<{ note_count: number; bytes: number }>()
  return { noteCount: Number(row?.note_count ?? 0), bytes: Number(row?.bytes ?? 0) }
}

export async function getAccountQuota(db: D1Database, userId: string): Promise<AccountQuota> {
  const totals = await getAccountTotals(db, userId)
  return quotaFromTotals(totals.noteCount, totals.bytes)
}

export async function getLabelIdsByNote(db: D1Database, userId: string): Promise<Map<string, string[]>> {
  const result = await db
    .prepare(
      `SELECT nl.note_id AS note_id, l.id AS label_id
       FROM note_labels nl
       JOIN labels l ON l.id = nl.label_id AND l.user_id = nl.user_id
       WHERE nl.user_id = ?
       ORDER BY lower(l.name) ASC, l.id ASC`,
    )
    .bind(userId)
    .all<{ note_id: string; label_id: string }>()
  const map = new Map<string, string[]>()
  for (const row of result.results ?? []) {
    const current = map.get(row.note_id)
    if (current) current.push(row.label_id)
    else map.set(row.note_id, [row.label_id])
  }
  return map
}

export async function getNoteRow(db: D1Database, userId: string, noteId: string): Promise<NoteRow | null> {
  return db
    .prepare('SELECT * FROM notes WHERE user_id = ? AND id = ?')
    .bind(userId, noteId)
    .first<NoteRow>()
}

export async function getNoteById(db: D1Database, userId: string, noteId: string): Promise<Note | null> {
  const row = await getNoteRow(db, userId, noteId)
  if (!row) return null
  const labelMap = await getLabelIdsByNote(db, userId)
  return noteRowToNote(row, labelMap.get(noteId) ?? [])
}

export async function listNotesForUser(db: D1Database, userId: string): Promise<Note[]> {
  const noteRows = await db
    .prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC, id ASC')
    .bind(userId)
    .all<NoteRow>()
  const labelMap = await getLabelIdsByNote(db, userId)
  return (noteRows.results ?? []).map((row) => noteRowToNote(row, labelMap.get(row.id) ?? []))
}

export async function listLabelsForUser(db: D1Database, userId: string): Promise<Label[]> {
  const rows = await db
    .prepare('SELECT * FROM labels WHERE user_id = ? ORDER BY lower(name) ASC, id ASC')
    .bind(userId)
    .all<LabelRow>()
  return (rows.results ?? []).map(labelRowToLabel)
}

export async function getAllLabelIds(db: D1Database, userId: string): Promise<Set<string>> {
  const rows = await db.prepare('SELECT id FROM labels WHERE user_id = ?').bind(userId).all<{ id: string }>()
  return new Set((rows.results ?? []).map((row) => row.id))
}

export async function getLedgerRow(
  db: D1Database,
  userId: string,
  operationId: string,
): Promise<LedgerRow | null> {
  return db
    .prepare('SELECT * FROM operation_ledger WHERE user_id = ? AND operation_id = ?')
    .bind(userId, operationId)
    .first<LedgerRow>()
}

export async function getTombstone(
  db: D1Database,
  userId: string,
  entityType: 'note' | 'label',
  entityId: string,
): Promise<TombstoneRow | null> {
  return db
    .prepare('SELECT * FROM sync_tombstones WHERE user_id = ? AND entity_type = ? AND entity_id = ?')
    .bind(userId, entityType, entityId)
    .first<TombstoneRow>()
}

/** Atomically reserves the next monotonic sync sequence for one user. */
export async function allocateSeq(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO user_sync_counters (user_id, last_seq, min_retained_seq)
       VALUES (?, 1, 0)
       ON CONFLICT(user_id) DO UPDATE SET last_seq = user_sync_counters.last_seq + 1
       RETURNING last_seq`,
    )
    .bind(userId)
    .first<{ last_seq: number }>()
  if (!row) throw new Error('Failed to allocate sync sequence.')
  return Number(row.last_seq)
}

/** Validates that every label ID belongs to the user. Returns false on any foreign/unknown ID. */
export async function labelsBelongToUser(
  db: D1Database,
  userId: string,
  labelIds: readonly string[],
): Promise<boolean> {
  if (labelIds.length === 0) return true
  const unique = [...new Set(labelIds)]
  const rows = await db
    .prepare('SELECT id FROM labels WHERE user_id = ?')
    .bind(userId)
    .all<{ id: string }>()
  const owned = new Set((rows.results ?? []).map((row) => row.id))
  return unique.every((id) => owned.has(id)) && unique.length === labelIds.length
}

export function quotaLimitMessage(quota: AccountQuota): string {
  if (quota.noteCount >= BETA_LIMITS.maxNotesPerAccount) {
    return `Beta limit reached: an account can keep at most ${BETA_LIMITS.maxNotesPerAccount} notes.`
  }
  return `Beta limit reached: an account can store at most ${BETA_LIMITS.maxAccountBytes} bytes of structured note text.`
}
