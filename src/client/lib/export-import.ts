/**
 * Versioned `azkeep-export` helpers shared by Settings, logout, and tests.
 *
 * Rules:
 * - the server snapshot is the complete source of truth while online;
 * - local recovery drafts are merged only when the user explicitly chooses the
 *   combined export, and the file then carries `includes_pending: true`;
 * - an offline cache export is always labelled a partial cache snapshot, never
 *   "all data", because this device may be missing notes from the server;
 * - every export carries a plain-language personal-data notice.
 */
import { EXPORT_FORMAT, EXPORT_VERSION } from '@/shared/constants'
import {
  exportEnvelopeSchema,
  type ExportEnvelope,
  type Label,
  type Note,
  type RecoveryDraft,
} from '@/shared/schemas'

export const PERSONAL_DATA_NOTICE =
  'Personal data: this AzKeep export contains your private notes, checklists, and labels. Keep the file safe. It does not contain Google tokens, session cookies, or Google account identifiers.'

export const PENDING_DRAFT_NOTICE =
  'Includes unsynced local recovery drafts from this device (includes_pending: true). Those edits had not reached the server when exported.'

export const PARTIAL_CACHE_NOTICE =
  'Partial offline cache snapshot from this device — it is not a complete copy of all data. Some server notes or labels may be missing.'

export const INCOMPLETE_CACHE_NOTICE =
  'This device cache is marked incomplete because an earlier sync did not finish.'

function clampNotice(parts: readonly (string | undefined)[]): string {
  const joined = parts.filter((part): part is string => Boolean(part && part.trim())).join(' ')
  return joined.length <= 500 ? joined : `${joined.slice(0, 497)}…`
}

function cloneLabels(labels: readonly Label[]): Label[] {
  return labels.map((label) => ({ ...label }))
}

function cloneNote(note: Note): Note {
  return note.type === 'text'
    ? { ...note, labelIds: [...note.labelIds] }
    : {
        ...note,
        labelIds: [...note.labelIds],
        items: note.items.map((item) => ({ ...item })),
      }
}

function laterIso(a: string, b: string): string {
  const aMs = Date.parse(a)
  const bMs = Date.parse(b)
  if (!Number.isFinite(aMs)) return b
  if (!Number.isFinite(bMs)) return a
  return bMs > aMs ? b : a
}

function applyDraftPayload(note: Note, draft: RecoveryDraft): Note | null {
  if (draft.payload.type !== note.type) return null
  if (note.type === 'text' && draft.payload.type === 'text') {
    return {
      ...note,
      title: draft.payload.title,
      body: draft.payload.body,
      updated_at: laterIso(note.updated_at, draft.saved_at),
    }
  }
  if (note.type === 'checklist' && draft.payload.type === 'checklist') {
    return {
      ...note,
      title: draft.payload.title,
      items: draft.payload.items.map((item) => ({ ...item })),
      updated_at: laterIso(note.updated_at, draft.saved_at),
    }
  }
  return null
}

function noteFromDraft(draft: RecoveryDraft, id: string): Note {
  const base = {
    id,
    title: draft.payload.title,
    color: 'default' as const,
    pinned: false,
    labelIds: [],
    revision: 1,
    archived_at: null,
    deleted_at: null,
    conflict_of_id: null,
    created_at: draft.saved_at,
    updated_at: draft.saved_at,
  }
  if (draft.payload.type === 'text') {
    return { ...base, type: 'text', body: draft.payload.body }
  }
  return {
    ...base,
    type: 'checklist',
    items: draft.payload.items.map((item) => ({ ...item })),
  }
}

export interface DraftMergeSummary {
  updatedNotes: number
  addedNotes: number
  draftsIncluded: number
}

export interface MergeExportResult {
  envelope: ExportEnvelope
  merged: DraftMergeSummary
}

/**
 * Merges the latest local recovery drafts for this owner into a server export.
 * Existing note metadata (colour, pin, labels, archive/trash state, timestamps)
 * is preserved; only the draft's title/content is overlaid. New-note drafts are
 * appended with a stable UUID derived from their operation ID.
 */
export function mergeExportWithDrafts(
  snapshot: ExportEnvelope,
  drafts: readonly RecoveryDraft[],
  userId: string,
  exportedAt: string = new Date().toISOString(),
): MergeExportResult {
  const notes = snapshot.notes.map(cloneNote)
  const byId = new Map(notes.map((note) => [note.id, note]))
  const ownedDrafts = drafts.filter((draft) => draft.user_id === userId)
  let updatedNotes = 0
  let addedNotes = 0
  let draftsIncluded = 0

  for (const draft of ownedDrafts) {
    const targetId = draft.note_id ?? draft.operation_id
    const existing = byId.get(targetId)
    if (existing) {
      const updated = applyDraftPayload(existing, draft)
      if (!updated) continue
      const index = notes.findIndex((note) => note.id === existing.id)
      notes[index] = updated
      byId.set(updated.id, updated)
      updatedNotes += 1
      draftsIncluded += 1
    } else {
      const added = noteFromDraft(draft, targetId)
      notes.push(added)
      byId.set(added.id, added)
      addedNotes += 1
      draftsIncluded += 1
    }
  }

  const baseNotice = snapshot.notice ?? PERSONAL_DATA_NOTICE
  return {
    envelope: {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exported_at: exportedAt,
      includes_pending: draftsIncluded > 0 ? true : snapshot.includes_pending,
      notice: clampNotice([
        baseNotice,
        draftsIncluded > 0 ? PENDING_DRAFT_NOTICE : undefined,
      ]),
      labels: cloneLabels(snapshot.labels),
      notes,
    },
    merged: {
      updatedNotes,
      addedNotes,
      draftsIncluded,
    },
  }
}

export interface PartialCacheExportInput {
  notes: readonly Note[]
  labels: readonly Label[]
  drafts?: readonly RecoveryDraft[]
  userId: string
  cacheIncomplete?: boolean
  exportedAt?: string
}

/**
 * Builds an explicitly partial offline export from this device's cached notes.
 * This must never be presented as a full account export.
 */
export function buildPartialCacheExport(input: PartialCacheExportInput): MergeExportResult {
  const exportedAt = input.exportedAt ?? new Date().toISOString()
  const snapshot: ExportEnvelope = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exported_at: exportedAt,
    includes_pending: false,
    notice: clampNotice([
      PARTIAL_CACHE_NOTICE,
      input.cacheIncomplete ? INCOMPLETE_CACHE_NOTICE : undefined,
    ]),
    labels: cloneLabels(input.labels),
    notes: input.notes.map(cloneNote),
  }
  if (!input.drafts || input.drafts.length === 0) {
    return {
      envelope: snapshot,
      merged: { updatedNotes: 0, addedNotes: 0, draftsIncluded: 0 },
    }
  }
  return mergeExportWithDrafts(snapshot, input.drafts, input.userId, exportedAt)
}

export interface ImportParseIssue {
  path: string
  message: string
}

export type ImportParseResult =
  | { ok: true; payload: ExportEnvelope }
  | { ok: false; code: 'invalid_json' | 'invalid_schema'; issues: ImportParseIssue[] }

/** Client-side preflight for a selected import file; the server re-validates the schema. */
export function parseImportFileText(text: string): ImportParseResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return {
      ok: false,
      code: 'invalid_json',
      issues: [{ path: '', message: 'The selected file is not valid JSON.' }],
    }
  }
  const parsed = exportEnvelopeSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      ok: false,
      code: 'invalid_schema',
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    }
  }
  return { ok: true, payload: parsed.data }
}

export function exportEnvelopeText(envelope: ExportEnvelope): string {
  return JSON.stringify(envelope, null, 2)
}
