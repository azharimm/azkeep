import { describe, expect, test } from 'bun:test'
import type { ChecklistItem, Note, RecoveryDraft } from '@/shared/schemas'
import { translate } from '@/client/lib/i18n'
import { sortNotesForDisplay } from '@/client/lib/idb'
import {
  checklistProgress,
  conflictServerSnapshot,
  countNoteItems,
  filterNotes,
  findConflictPair,
  findDraftForNote,
  findPendingDrafts,
  formatMiB,
  formatNoteTimestamp,
  groupNotes,
  isArchived,
  isConflictCopy,
  isUnresolvedConflict,
  noteMatchesQuery,
  noteSearchText,
} from '@/client/lib/notes-view'

const NOW = '2026-12-15T10:00:00.000Z'
let seq = 0

function base(overrides: Partial<Record<string, unknown>> = {}) {
  seq += 1
  return {
    id: crypto.randomUUID(),
    title: `Catatan ${seq}`,
    color: 'default',
    pinned: false,
    labelIds: [] as string[],
    revision: 1,
    archived_at: null,
    deleted_at: null,
    conflict_of_id: null,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  }
}

function textNote(overrides: Partial<Record<string, unknown>> = {}): Note {
  return { ...base(overrides), type: 'text', body: (overrides.body as string | undefined) ?? 'Isi' } as Note
}

function checklistNote(overrides: Partial<Record<string, unknown>> = {}): Note {
  return {
    ...base(overrides),
    type: 'checklist',
    items: (overrides.items as ChecklistItem[] | undefined) ?? [],
  } as Note
}

function draft(overrides: Partial<RecoveryDraft> = {}): RecoveryDraft {
  return {
    user_id: crypto.randomUUID(),
    note_id: null,
    base_revision: 0,
    operation_id: crypto.randomUUID(),
    payload: { type: 'text', title: 'Draf', body: 'Isi draf' },
    saved_at: NOW,
    ...overrides,
  }
}

describe('notes-view search (F10 Unicode + archive, trash excluded)', () => {
  test('search folds case and diacritics across title, body, and checklist items', () => {
    const titleNote = textNote({ title: 'Café Résumé', body: 'Rencana akhir tahun' })
    const bodyNote = textNote({ title: 'Lain', body: 'Über Straße und naïve' })
    const listNote = checklistNote({
      title: 'Belanja',
      items: [
        { id: crypto.randomUUID(), text: 'Kopi arabika', checked: false, order: 0 },
        { id: crypto.randomUUID(), text: 'Gula aren', checked: true, order: 1 },
      ],
    })

    expect(noteMatchesQuery(titleNote, 'cafe')).toBe(true)
    expect(noteMatchesQuery(titleNote, 'RESUME')).toBe(true)
    expect(noteMatchesQuery(bodyNote, 'uber stra')).toBe(true)
    expect(noteMatchesQuery(bodyNote, 'STRASSE')).toBe(false)
    expect(noteMatchesQuery(bodyNote, 'naive')).toBe(true)
    expect(noteMatchesQuery(listNote, 'kopi')).toBe(true)
    expect(noteMatchesQuery(listNote, 'GULA')).toBe(true)
    expect(noteMatchesQuery(listNote, 'tidak ada')).toBe(false)
    expect(noteMatchesQuery(titleNote, '   ')).toBe(true)
    expect(noteSearchText(listNote)).toContain('Gula aren')
  })

  test('filter excludes trash in every mode and includes archived notes only when searching', () => {
    const active = textNote({ title: 'Aktif kopi' })
    const archived = textNote({ title: 'Arsip kopi', archived_at: NOW })
    const trashed = textNote({ title: 'Sampah kopi', deleted_at: NOW })
    const trashedArchived = textNote({ title: 'Sampah arsip kopi', archived_at: NOW, deleted_at: NOW })
    const notes = [active, archived, trashed, trashedArchived]

    const browse = filterNotes(notes)
    expect(browse.map((n) => n.id)).toEqual([active.id])
    expect(isArchived(archived)).toBe(true)
    expect(isArchived(trashedArchived)).toBe(false)

    const search = filterNotes(notes, { query: 'kopi' })
    expect(search.map((n) => n.id).sort()).toEqual([active.id, archived.id].sort())

    const label = crypto.randomUUID()
    const labeled = textNote({ title: 'Kopi berlabel', labelIds: [label] })
    expect(filterNotes([...notes, labeled], { query: 'kopi', labelId: label }).map((n) => n.id)).toEqual([labeled.id])
    expect(filterNotes([active, labeled], { labelId: label }).map((n) => n.id)).toEqual([labeled.id])
  })

  test('search ignores conflict copies only when they are trashed, and keeps archived matches', () => {
    const server = textNote({ title: 'Server kopi' })
    const copy = textNote({
      title: 'Salinan kopi',
      conflict_of_id: server.id,
      archived_at: NOW,
    })
    const results = filterNotes([server, copy], { query: 'salinan' })
    expect(results.map((n) => n.id)).toEqual([copy.id])
    expect(isConflictCopy(copy)).toBe(true)
    expect(isConflictCopy(server)).toBe(false)
  })
})

describe('notes-view grouping (Pinned / Others / Needs review)', () => {
  test('sorts pinned first then by updated_at descending, and excludes archive/trash in browse', () => {
    const olderPinned = textNote({ title: 'Pin lama', pinned: true, updated_at: '2026-12-10T10:00:00.000Z' })
    const newerPinned = textNote({ title: 'Pin baru', pinned: true, updated_at: '2026-12-14T10:00:00.000Z' })
    const newerOther = textNote({ title: 'Biasa baru', updated_at: '2026-12-15T09:00:00.000Z' })
    const olderOther = textNote({ title: 'Biasa lama', updated_at: '2026-12-12T09:00:00.000Z' })
    const archived = textNote({ title: 'Arsip', pinned: true, archived_at: NOW })
    const trashed = textNote({ title: 'Sampah', deleted_at: NOW })

    const grouped = groupNotes([olderPinned, newerPinned, newerOther, olderOther, archived, trashed])
    expect(grouped.searchMode).toBe(false)
    expect(grouped.pinned.map((n) => n.id)).toEqual([newerPinned.id, olderPinned.id])
    expect(grouped.others.map((n) => n.id)).toEqual([newerOther.id, olderOther.id])
    expect(grouped.conflicts).toEqual([])
    expect(grouped.totalActive).toBe(4)
    expect(sortNotesForDisplay([olderPinned, newerOther])[0]?.id).toBe(olderPinned.id)
  })

  test('unresolved conflict copies live in conflicts, resolved copies become regular notes', () => {
    const server = textNote({ title: 'Server', updated_at: '2026-12-14T10:00:00.000Z' })
    const copy = textNote({
      title: 'Salinan konflik',
      conflict_of_id: server.id,
      updated_at: '2026-12-15T08:00:00.000Z',
    })
    const byId = new Map([server, copy].map((n) => [n.id, n]))

    expect(isUnresolvedConflict(copy, byId, new Set())).toBe(true)
    expect(findConflictPair(copy, byId)).toEqual({ copy, server, serverTrashed: false })
    expect(conflictServerSnapshot(copy, byId)?.id).toBe(server.id)

    const grouped = groupNotes([server, copy], {})
    expect(grouped.conflicts.map((n) => n.id)).toEqual([copy.id])
    expect(grouped.others.map((n) => n.id)).toEqual([server.id])

    const resolved = groupNotes([server, copy], { resolvedConflictIds: [copy.id] })
    expect(resolved.conflicts).toEqual([])
    expect(resolved.others.map((n) => n.id).sort()).toEqual([server.id, copy.id].sort())

    // Archiving the server resolves the pair even without a local marker.
    const archivedServer = { ...server, archived_at: NOW } as Note
    expect(isUnresolvedConflict(copy, new Map([[archivedServer.id, archivedServer], [copy.id, copy]]), new Set())).toBe(false)

    // Trashing the server or missing original still marks the copy for review, with deletion context.
    const trashedServer = { ...server, deleted_at: NOW } as Note
    expect(findConflictPair(copy, new Map([[trashedServer.id, trashedServer]]))).toEqual({
      copy,
      server: null,
      serverTrashed: true,
    })
    expect(findConflictPair(copy, new Map())).toEqual({ copy, server: null, serverTrashed: false })
    expect(isUnresolvedConflict(copy, new Map([[trashedServer.id, trashedServer]]), new Set())).toBe(true)

    const archivedCopy = { ...copy, archived_at: NOW } as Note
    expect(isUnresolvedConflict(archivedCopy, byId, new Set())).toBe(false)
  })

  test('search mode returns every non-trashed match including archived and conflict copies', () => {
    const server = textNote({ title: 'Rapat server' })
    const copy = textNote({ title: 'Rapat salinan', conflict_of_id: server.id })
    const archived = textNote({ title: 'Rapat arsip', archived_at: NOW })
    const other = textNote({ title: 'Tidak cocok' })
    const grouped = groupNotes([server, copy, archived, other], { query: 'rapat' })
    expect(grouped.searchMode).toBe(true)
    expect(grouped.results.map((n) => n.id).sort()).toEqual([server.id, copy.id, archived.id].sort())
    expect(grouped.pinned).toEqual([])
    expect(grouped.others).toEqual([])
    expect(grouped.conflicts).toEqual([])
    expect(grouped.totalActive).toBe(3)
    expect(filterNotes([server, copy, archived, other], { query: 'rapat' })).toHaveLength(3)
  })
})

describe('notes-view draft lookup, progress, and formatting', () => {
  test('findDraftForNote returns latest draft for new or existing notes', () => {
    const noteId = crypto.randomUUID()
    const old = draft({ note_id: noteId, saved_at: '2026-12-14T10:00:00.000Z' })
    const newer = draft({ note_id: noteId, saved_at: '2026-12-15T09:00:00.000Z' })
    const newDraft = draft({ note_id: null, saved_at: '2026-12-15T11:00:00.000Z' })
    const drafts = [old, newer, newDraft]

    expect(findDraftForNote(drafts, noteId)?.operation_id).toBe(newer.operation_id)
    expect(findDraftForNote(drafts, null)?.operation_id).toBe(newDraft.operation_id)
    expect(findDraftForNote(drafts, crypto.randomUUID())).toBeNull()
    expect(findPendingDrafts(drafts).map((d) => d.operation_id)).toEqual([
      newDraft.operation_id,
      newer.operation_id,
      old.operation_id,
    ])
  })

  test('checklist progress and item counts work for both note types', () => {
    const list = checklistNote({
      items: [
        { id: crypto.randomUUID(), text: 'A', checked: true, order: 0 },
        { id: crypto.randomUUID(), text: 'B', checked: false, order: 1 },
        { id: crypto.randomUUID(), text: 'C', checked: true, order: 2 },
      ],
    })
    const text = textNote()
    expect(checklistProgress(list)).toEqual({ done: 2, total: 3 })
    expect(countNoteItems(list)).toBe(3)
    expect(checklistProgress(text)).toEqual({ done: 0, total: 0 })
    expect(countNoteItems(text)).toBe(0)
    expect(formatMiB(20 * 1024 * 1024)).toBe('20.0 MiB')
    expect(formatMiB(1024 * 1024)).toBe('1.00 MiB')
  })

  test('formatNoteTimestamp distinguishes today, yesterday, and older dates in EN and ID', () => {
    const now = new Date(2026, 11, 15, 10, 0, 0)
    const today = new Date(2026, 11, 15, 9, 15, 0).toISOString()
    const yesterday = new Date(2026, 11, 14, 20, 0, 0).toISOString()
    const older = new Date(2026, 11, 12, 12, 0, 0).toISOString()
    const lastYear = new Date(2025, 11, 12, 12, 0, 0).toISOString()

    const enToday = formatNoteTimestamp(today, 'en', (k, v) => translate('en', k, v), now)
    expect(enToday.startsWith('Today')).toBe(true)
    expect(formatNoteTimestamp(yesterday, 'en', (k, v) => translate('en', k, v), now)).toBe('Yesterday')
    expect(formatNoteTimestamp(older, 'en', (k, v) => translate('en', k, v), now)).toContain('Dec')
    expect(formatNoteTimestamp(lastYear, 'en', (k, v) => translate('en', k, v), now)).toContain('2025')
    expect(formatNoteTimestamp(older, 'id', (k, v) => translate('id', k, v), now)).toContain('Des')
    expect(formatNoteTimestamp('not-a-date', 'en', (k, v) => translate('en', k, v), now)).toBe('')
  })

  test('findConflictPair imported from both modules agrees on deletion shape', () => {
    const copy = textNote({ conflict_of_id: crypto.randomUUID() })
    expect(findConflictPair(copy, new Map())).toEqual({ copy, server: null, serverTrashed: false })
    const plain = textNote()
    expect(findConflictPair(plain, new Map())).toEqual({ copy: plain, server: null, serverTrashed: false })
  })
})
