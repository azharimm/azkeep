import { EXPORT_FORMAT, EXPORT_VERSION } from '@/shared/constants'
import type { ExportEnvelope } from '@/shared/schemas'
import { labelRowToLabel, noteRowToNote, type LabelRow, type NoteRow } from './data'

export const EXPORT_PRIVACY_NOTICE =
  'Personal data: this AzKeep export contains your private notes, checklists, and labels. Keep the file safe. It contains no Google tokens, session cookies, or Google account identifiers.'

interface LabelLinkRow {
  note_id: string
  label_id: string
}

/**
 * Builds a consistent, versioned snapshot for one authenticated owner.
 * The three reads run in one D1 batch transaction so notes, labels, and note-label
 * links come from the same database state. No user ID, email, token, or OIDC subject
 * is included in the envelope.
 */
export async function buildExportEnvelope(
  db: D1Database,
  userId: string,
  now = new Date(),
): Promise<ExportEnvelope> {
  const [, noteResult, labelResult, linkResult] = await db.batch([
    // Anchor statement keeps the same transactional snapshot path on D1 and the local adapter.
    db.prepare('SELECT 1 AS anchor'),
    db
      .prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC, id ASC')
      .bind(userId),
    db
      .prepare('SELECT * FROM labels WHERE user_id = ? ORDER BY lower(name) ASC, id ASC')
      .bind(userId),
    db
      .prepare(
        `SELECT nl.note_id AS note_id, l.id AS label_id
         FROM note_labels nl
         JOIN labels l ON l.id = nl.label_id AND l.user_id = nl.user_id
         WHERE nl.user_id = ?
         ORDER BY lower(l.name) ASC, l.id ASC`,
      )
      .bind(userId),
  ])

  const noteRows = ((noteResult as { results?: NoteRow[] } | undefined)?.results ?? []) as NoteRow[]
  const labelRows = ((labelResult as { results?: LabelRow[] } | undefined)?.results ?? []) as LabelRow[]
  const linkRows = ((linkResult as { results?: LabelLinkRow[] } | undefined)?.results ?? []) as LabelLinkRow[]

  const labelIdsByNote = new Map<string, string[]>()
  for (const link of linkRows) {
    const current = labelIdsByNote.get(link.note_id)
    if (current) current.push(link.label_id)
    else labelIdsByNote.set(link.note_id, [link.label_id])
  }

  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exported_at: now.toISOString(),
    includes_pending: false,
    notice: EXPORT_PRIVACY_NOTICE,
    labels: labelRows.map(labelRowToLabel),
    notes: noteRows.map((row) => noteRowToNote(row, labelIdsByNote.get(row.id) ?? [])),
  }
}
