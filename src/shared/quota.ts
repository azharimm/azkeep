import { BETA_LIMITS, type NoteColor, type NoteType } from './constants'

/**
 * Canonical note shape used for quota accounting.
 * The same function runs in the browser and on the Worker so a note never has
 * two different sizes depending on where it was measured.
 */
export interface QuotaChecklistItem {
  id: string
  text: string
  checked: boolean
  order: number
}

export interface QuotaNote {
  type: NoteType
  title?: string | null
  body?: string | null
  items?: readonly QuotaChecklistItem[] | null
  color: NoteColor
  pinned: boolean
  labelIds?: readonly string[] | null
  archived_at?: string | null
  deleted_at?: string | null
}

export interface AccountQuota {
  noteCount: number
  bytes: number
  maxNotes: number
  maxBytes: number
  notesRemaining: number
  bytesRemaining: number
  notesExceeded: boolean
  bytesExceeded: boolean
  exceeded: boolean
}

const utf8Encoder = new TextEncoder()

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength
}

/** Stable JSON encoding for quota bytes: sorted labels, items ordered by `order`, no whitespace. */
export function canonicalizeNoteForQuota(note: QuotaNote) {
  const base = {
    type: note.type,
    title: note.title ?? '',
  }
  const content =
    note.type === 'text'
      ? { body: note.body ?? '' }
      : {
          items: [...(note.items ?? [])]
            .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
            .map((item) => ({
              id: item.id,
              text: item.text,
              checked: item.checked,
              order: item.order,
            })),
        }

  return {
    ...base,
    ...content,
    color: note.color,
    pinned: note.pinned,
    labelIds: [...new Set(note.labelIds ?? [])].sort(),
    archivedAt: note.archived_at ?? null,
    deletedAt: note.deleted_at ?? null,
  }
}

/**
 * UTF-8 byte size of the note's structured text fields and core metadata.
 * Includes title, body or checklist item text, item ids/checked/order, label ids,
 * color, pin, and archive/trash timestamps. Checked items still count.
 */
export function computeNoteByteSize(note: QuotaNote): number {
  return utf8ByteLength(JSON.stringify(canonicalizeNoteForQuota(note)))
}

export function computeNotesTotalBytes(notes: readonly QuotaNote[]): number {
  let total = 0
  for (const note of notes) total += computeNoteByteSize(note)
  return total
}

/** Builds the quota summary from already-aggregated totals (used by server queries and cache state). */
export function quotaFromTotals(noteCount: number, bytes: number): AccountQuota {
  const { maxNotesPerAccount: maxNotes, maxAccountBytes: maxBytes } = BETA_LIMITS
  const notesExceeded = noteCount > maxNotes
  const bytesExceeded = bytes > maxBytes

  return {
    noteCount,
    bytes,
    maxNotes,
    maxBytes,
    notesRemaining: Math.max(0, maxNotes - noteCount),
    bytesRemaining: Math.max(0, maxBytes - bytes),
    notesExceeded,
    bytesExceeded,
    exceeded: notesExceeded || bytesExceeded,
  }
}

/** Counts every note regardless of archive/trash status, matching the approved beta quota. */
export function computeAccountQuota(notes: readonly QuotaNote[]): AccountQuota {
  return quotaFromTotals(notes.length, computeNotesTotalBytes(notes))
}
