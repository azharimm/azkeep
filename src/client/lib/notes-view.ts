/**
 * Pure view helpers for the notes workspace: Unicode-aware search, label
 * filtering, Pinned/Others grouping, draft lookup, conflict pairing, and date
 * formatting. Trash (`deleted_at`) is always excluded from regular lists and
 * search. Archived notes stay hidden in browse mode but are included in search.
 */
import { TRASH_RETENTION_DAYS, TRASH_RETENTION_MS } from '@/shared/constants'
import type { Note, RecoveryDraft } from '@/shared/schemas'
import type { TranslationKey, TranslationVars } from './i18n'
import { sortNotesForDisplay } from './idb'

function foldText(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
}

export function isTrashed(note: Note): boolean {
  return note.deleted_at !== null
}

export function isArchived(note: Note): boolean {
  return note.archived_at !== null && note.deleted_at === null
}

export function isConflictCopy(note: Note): boolean {
  return note.conflict_of_id !== null
}

/** Archived notes visible in the Archive collection (Trash wins when both are set). */
export function listArchivedNotes(notes: readonly Note[]): Note[] {
  return sortNotesForDisplay(notes.filter((note) => isArchived(note)))
}

/** Trashed notes ordered by most recently deleted first (all based on server `deleted_at`). */
export function listTrashedNotes(notes: readonly Note[]): Note[] {
  return [...notes]
    .filter(isTrashed)
    .sort((a, b) => {
      const aTime = a.deleted_at ? Date.parse(a.deleted_at) : 0
      const bTime = b.deleted_at ? Date.parse(b.deleted_at) : 0
      if (aTime !== bTime) return bTime - aTime
      return a.id.localeCompare(b.id)
    })
}

export interface TrashRetentionInfo {
  deletedAt: Date
  expiresAt: Date
  expiresAtIso: string
  daysRemaining: number
  expired: boolean
}

/**
 * Client-side explanation of the 30-day Trash window. The deletion timestamp is
 * always the server-provided `deleted_at`; this never extends or resets it.
 */
export function trashRetentionInfo(
  deletedAtIso: string,
  now: Date = new Date(),
): TrashRetentionInfo | null {
  const deletedAt = new Date(deletedAtIso)
  if (Number.isNaN(deletedAt.getTime())) return null
  const expiresAt = new Date(deletedAt.getTime() + TRASH_RETENTION_MS)
  const remainingMs = expiresAt.getTime() - now.getTime()
  const dayMs = 24 * 60 * 60 * 1000
  return {
    deletedAt,
    expiresAt,
    expiresAtIso: expiresAt.toISOString(),
    daysRemaining: Math.max(0, Math.ceil(remainingMs / dayMs)),
    expired: remainingMs <= 0,
  }
}

export { TRASH_RETENTION_DAYS }

export function noteSearchText(note: Note): string {
  const parts: string[] = [note.title]
  if (note.type === 'text') parts.push(note.body)
  else for (const item of note.items) parts.push(item.text)
  return parts.join('\n')
}

export function noteMatchesQuery(note: Note, rawQuery: string): boolean {
  const query = foldText(rawQuery.trim())
  if (!query) return true
  return foldText(noteSearchText(note)).includes(query)
}

export interface NotesFilter {
  query?: string
  labelId?: string | null
  resolvedConflictIds?: readonly string[]
}

/**
 * Unified search/filter: excludes Trash, includes Archive when a query is
 * present. An archived server note resolves its conflict pair without needing
 * a local marker.
 */
export function filterNotes(notes: readonly Note[], filter: NotesFilter = {}): Note[] {
  const query = (filter.query ?? '').trim()
  const searching = query.length > 0
  const labelId = filter.labelId ?? null
  const matched = notes.filter((note) => {
    if (isTrashed(note)) return false
    if (!searching && isArchived(note)) return false
    if (labelId && !note.labelIds.includes(labelId)) return false
    if (searching && !noteMatchesQuery(note, query)) return false
    return true
  })
  return sortNotesForDisplay(matched)
}

export interface ConflictPair {
  copy: Note
  /** Active/archived server note, or null when deleted or in Trash. */
  server: Note | null
  serverTrashed: boolean
}

export function findConflictPair(copy: Note, notesById: ReadonlyMap<string, Note>): ConflictPair {
  if (!copy.conflict_of_id) return { copy, server: null, serverTrashed: false }
  const raw = notesById.get(copy.conflict_of_id)
  if (!raw) return { copy, server: null, serverTrashed: false }
  if (isTrashed(raw)) return { copy, server: null, serverTrashed: true }
  return { copy, server: raw, serverTrashed: false }
}

/**
 * A conflict copy needs review unless the user dismissed it ("Keep both"), it
 * is archived/trashed itself, or its server original is archived.
 */
export function isUnresolvedConflict(
  note: Note,
  notesById: ReadonlyMap<string, Note>,
  resolvedConflictIds: ReadonlySet<string>,
): boolean {
  if (!isConflictCopy(note)) return false
  if (isTrashed(note) || isArchived(note)) return false
  if (resolvedConflictIds.has(note.id)) return false
  const server = note.conflict_of_id ? notesById.get(note.conflict_of_id) : undefined
  if (server && !isTrashed(server) && isArchived(server)) return false
  return true
}

export interface GroupedNotes {
  searchMode: boolean
  results: Note[]
  pinned: Note[]
  others: Note[]
  conflicts: Note[]
  totalActive: number
}

/**
 * In browse mode unresolved conflict copies are grouped under "Needs review"
 * so they are not duplicated in Pinned/Others. Search mode returns every
 * non-trashed match (including archived notes and conflict copies) in one list.
 */
export function groupNotes(notes: readonly Note[], filter: NotesFilter = {}): GroupedNotes {
  const query = (filter.query ?? '').trim()
  const totalActive = filterNotes(notes).length
  if (query.length > 0) {
    return {
      searchMode: true,
      results: filterNotes(notes, { query, labelId: filter.labelId ?? null }),
      pinned: [],
      others: [],
      conflicts: [],
      totalActive,
    }
  }
  const visible = filterNotes(notes, { labelId: filter.labelId ?? null })
  const byId = new Map(notes.map((note) => [note.id, note]))
  const resolved = new Set(filter.resolvedConflictIds ?? [])
  const conflicts = visible.filter((note) => isUnresolvedConflict(note, byId, resolved))
  const conflictIds = new Set(conflicts.map((note) => note.id))
  const regular = visible.filter((note) => !conflictIds.has(note.id))
  return {
    searchMode: false,
    results: [],
    pinned: regular.filter((note) => note.pinned),
    others: regular.filter((note) => !note.pinned),
    conflicts,
    totalActive,
  }
}

export function findDraftForNote(drafts: readonly RecoveryDraft[], noteId: string | null): RecoveryDraft | null {
  const matches = drafts
    .filter((draft) => draft.note_id === noteId)
    .sort((a, b) => (a.saved_at < b.saved_at ? 1 : a.saved_at > b.saved_at ? -1 : 0))
  return matches[0] ?? null
}

export function findPendingDrafts(drafts: readonly RecoveryDraft[]): RecoveryDraft[] {
  return [...drafts].sort((a, b) => (a.saved_at < b.saved_at ? 1 : a.saved_at > b.saved_at ? -1 : 0))
}

export function formatMiB(bytes: number): string {
  const mib = bytes / (1024 * 1024)
  if (mib >= 10) return `${mib.toFixed(1)} MiB`
  return `${mib.toFixed(2)} MiB`
}

export function countNoteItems(note: Note): number {
  return note.type === 'checklist' ? note.items.length : 0
}

export function checklistProgress(note: Note): { done: number; total: number } {
  if (note.type !== 'checklist') return { done: 0, total: 0 }
  let done = 0
  for (const item of note.items) if (item.checked) done += 1
  return { done, total: note.items.length }
}

/** Notes with `conflict_of_id` still pointing to an active server note. */
export function conflictServerSnapshot(note: Note, notesById: ReadonlyMap<string, Note>): Note | null {
  if (!note.conflict_of_id) return null
  const server = notesById.get(note.conflict_of_id)
  if (!server || isTrashed(server) || isArchived(server)) return null
  return server
}

function sameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

/** Friendly short timestamp: Today 09:15 / Yesterday / Dec 12 / Dec 12, 2025. */
export function formatNoteTimestamp(
  iso: string,
  locale: 'en' | 'id',
  t: (key: TranslationKey, vars?: TranslationVars) => string,
  now: Date = new Date(),
): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const intlLocale = locale === 'id' ? 'id-ID' : 'en-US'
  if (sameCalendarDay(date, now)) {
    const time = new Intl.DateTimeFormat(intlLocale, { hour: '2-digit', minute: '2-digit' }).format(date)
    return t('ws.today', { time })
  }
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameCalendarDay(date, yesterday)) return t('ws.yesterday')
  const sameYear = date.getFullYear() === now.getFullYear()
  return new Intl.DateTimeFormat(intlLocale, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date)
}
