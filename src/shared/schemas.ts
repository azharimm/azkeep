import { z } from 'zod'
import {
  BETA_LIMITS,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  LOCALES,
  NOTE_COLORS,
  NOTE_TYPES,
  SYNC_DEFAULT_LIMIT,
  SYNC_MAX_LIMIT,
  THEMES,
} from './constants'
import { computeNotesTotalBytes } from './quota'

export const uuidSchema = z.uuid()
export const isoDateTimeSchema = z.iso.datetime({ offset: true })
export const localeSchema = z.enum(LOCALES)
export const themeSchema = z.enum(THEMES)
export const noteTypeSchema = z.enum(NOTE_TYPES)
export const noteColorSchema = z.enum(NOTE_COLORS)

export const nullableIsoDateTimeSchema = isoDateTimeSchema.nullable()

function addDuplicateIssues(values: readonly string[], ctx: z.RefinementCtx, path: string, label: string) {
  const seen = new Set<string>()
  values.forEach((value, index) => {
    if (seen.has(value)) {
      ctx.addIssue({
        code: 'custom',
        path: [path, index],
        message: `Duplicate ${label}: ${value}`,
      })
    }
    seen.add(value)
  })
}

export const checklistItemSchema = z.strictObject({
  id: uuidSchema,
  text: z.string().max(BETA_LIMITS.maxChecklistItemChars),
  checked: z.boolean(),
  order: z.number().int().min(0).max(BETA_LIMITS.maxChecklistItems - 1),
})

export type ChecklistItem = z.infer<typeof checklistItemSchema>

export const checklistItemsSchema = z
  .array(checklistItemSchema)
  .max(BETA_LIMITS.maxChecklistItems)
  .superRefine((items, ctx) => {
    addDuplicateIssues(
      items.map((item) => item.id),
      ctx,
      'id',
      'checklist item id',
    )
    addDuplicateIssues(
      items.map((item) => String(item.order)),
      ctx,
      'order',
      'checklist item order',
    )
  })

export const labelIdsSchema = z
  .array(uuidSchema)
  .max(BETA_LIMITS.maxLabelsPerNote)
  .superRefine((ids, ctx) => addDuplicateIssues(ids, ctx, 'id', 'label id'))

export const titleSchema = z.string().max(BETA_LIMITS.maxTitleChars)
export const bodySchema = z.string().max(BETA_LIMITS.maxBodyChars)

function hasVisibleContent(value: { title?: string; body?: string; items?: readonly { text: string }[] }): boolean {
  if (value.title?.trim()) return true
  if (value.body?.trim()) return true
  return value.items?.some((item) => item.text.trim().length > 0) ?? false
}

// ── Note content (draft-friendly, allows empty while editing) ────────────────

export const textNoteContentSchema = z.strictObject({
  type: z.literal('text'),
  title: z.string().max(BETA_LIMITS.maxTitleChars).default(''),
  body: z.string().max(BETA_LIMITS.maxBodyChars).default(''),
})

export const checklistNoteContentSchema = z.strictObject({
  type: z.literal('checklist'),
  title: z.string().max(BETA_LIMITS.maxTitleChars).default(''),
  items: checklistItemsSchema.default([]),
})

export const noteContentSchema = z.discriminatedUnion('type', [
  textNoteContentSchema,
  checklistNoteContentSchema,
])

export type TextNoteContent = z.infer<typeof textNoteContentSchema>
export type ChecklistNoteContent = z.infer<typeof checklistNoteContentSchema>
export type NoteContent = z.infer<typeof noteContentSchema>

export const noteMetadataSchema = z.strictObject({
  color: noteColorSchema.default('default'),
  pinned: z.boolean().default(false),
  labelIds: labelIdsSchema.default([]),
})

// ── Create / update / lifecycle mutations ────────────────────────────────────

const createBase = {
  operation_id: uuidSchema,
  title: z.string().max(BETA_LIMITS.maxTitleChars).default(''),
  color: noteColorSchema.default('default'),
  pinned: z.boolean().default(false),
  labelIds: labelIdsSchema.default([]),
}

export const createTextNoteSchema = z
  .strictObject({
    ...createBase,
    type: z.literal('text'),
    body: z.string().max(BETA_LIMITS.maxBodyChars).default(''),
  })
  .superRefine((note, ctx) => {
    if (!hasVisibleContent(note)) {
      ctx.addIssue({
        code: 'custom',
        path: ['title'],
        message: 'A note needs a title, body, or checklist item before it is saved.',
      })
    }
  })

export const createChecklistNoteSchema = z
  .strictObject({
    ...createBase,
    type: z.literal('checklist'),
    items: checklistItemsSchema.default([]),
  })
  .superRefine((note, ctx) => {
    if (!hasVisibleContent(note)) {
      ctx.addIssue({
        code: 'custom',
        path: ['title'],
        message: 'A note needs a title, body, or checklist item before it is saved.',
      })
    }
  })

export const noteCreateSchema = z.discriminatedUnion('type', [
  createTextNoteSchema,
  createChecklistNoteSchema,
])
export type NoteCreateInput = z.input<typeof noteCreateSchema>
export type ParsedNoteCreateInput = z.infer<typeof noteCreateSchema>

export const noteUpdateSchema = z
  .strictObject({
    operation_id: uuidSchema,
    base_revision: z.number().int().min(1),
    title: z.string().max(BETA_LIMITS.maxTitleChars).optional(),
    body: z.string().max(BETA_LIMITS.maxBodyChars).optional(),
    items: checklistItemsSchema.optional(),
    color: noteColorSchema.optional(),
    pinned: z.boolean().optional(),
    labelIds: labelIdsSchema.optional(),
  })
  .superRefine((update, ctx) => {
    const hasChange =
      update.title !== undefined ||
      update.body !== undefined ||
      update.items !== undefined ||
      update.color !== undefined ||
      update.pinned !== undefined ||
      update.labelIds !== undefined
    if (!hasChange) {
      ctx.addIssue({
        code: 'custom',
        message: 'At least one mutable note field is required.',
      })
    }
    if (update.body !== undefined && update.items !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['items'],
        message: 'A note cannot contain both body text and checklist items.',
      })
    }
  })

/** Archive, unarchive, trash, restore, and conflict-copy mutations all carry these two fields. */
export const noteMutationMetaSchema = z.strictObject({
  operation_id: uuidSchema,
  base_revision: z.number().int().min(1),
})
export type NoteMutationMeta = z.infer<typeof noteMutationMetaSchema>
export type NoteUpdateInput = z.infer<typeof noteUpdateSchema>

// ── Saved note / API shape ───────────────────────────────────────────────────

const noteBaseShape = {
  id: uuidSchema,
  title: z.string().max(BETA_LIMITS.maxTitleChars),
  color: noteColorSchema,
  pinned: z.boolean(),
  labelIds: labelIdsSchema,
  revision: z.number().int().min(1),
  archived_at: nullableIsoDateTimeSchema,
  deleted_at: nullableIsoDateTimeSchema,
  conflict_of_id: uuidSchema.nullable().default(null),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
}

export const savedTextNoteSchema = z.strictObject({
  ...noteBaseShape,
  type: z.literal('text'),
  body: z.string().max(BETA_LIMITS.maxBodyChars),
})

export const savedChecklistNoteSchema = z.strictObject({
  ...noteBaseShape,
  type: z.literal('checklist'),
  items: checklistItemsSchema,
})

export const noteSchema = z.discriminatedUnion('type', [
  savedTextNoteSchema,
  savedChecklistNoteSchema,
])
export type Note = z.infer<typeof noteSchema>

export type ConflictReason = 'revision_mismatch' | 'deleted_permanently' | 'in_trash'

export type NoteUpdateResponse =
  | { outcome: 'updated'; note: Note }
  | {
      outcome: 'conflict'
      reason: ConflictReason
      note: Note | null
      conflict_note: Note
    }

// ── Labels ───────────────────────────────────────────────────────────────────

export const labelNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(BETA_LIMITS.maxLabelNameChars)

export const labelSchema = z.strictObject({
  id: uuidSchema,
  name: labelNameSchema,
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
})
export type Label = z.infer<typeof labelSchema>

export const labelCreateSchema = z.strictObject({
  operation_id: uuidSchema,
  name: labelNameSchema,
})
export type LabelCreateInput = z.infer<typeof labelCreateSchema>
export type LabelRenameInput = z.infer<typeof labelRenameSchema>

export const labelRenameSchema = z.strictObject({
  operation_id: uuidSchema,
  name: labelNameSchema,
})

export const labelDeleteSchema = z.strictObject({
  operation_id: uuidSchema,
})

// ── Preferences & profile ────────────────────────────────────────────────────

export const accountPreferencesSchema = z
  .strictObject({
    lang: localeSchema.optional(),
    theme: themeSchema.optional(),
  })
  .refine((prefs) => prefs.lang !== undefined || prefs.theme !== undefined, {
    message: 'At least one preference is required.',
  })

export const userProfileSchema = z.strictObject({
  id: uuidSchema,
  email: z.email(),
  name: z.string().max(200),
  avatar_url: z.url().max(2_048).nullable(),
  lang: localeSchema,
  theme: themeSchema,
})
export type UserProfile = z.infer<typeof userProfileSchema>

// ── Offline recovery draft (client-side, per user_id) ────────────────────────

export const recoveryDraftSchema = z.strictObject({
  /** Owner of the draft. A draft is only ever resent under the same user ID. */
  user_id: uuidSchema,
  note_id: uuidSchema.nullable(),
  base_revision: z.number().int().min(0),
  /** Preserved so a retry of a timed-out request stays idempotent. */
  operation_id: uuidSchema,
  payload: noteContentSchema,
  saved_at: isoDateTimeSchema,
})
export type RecoveryDraft = z.infer<typeof recoveryDraftSchema>

// ── Sync ─────────────────────────────────────────────────────────────────────

export const syncQuerySchema = z.strictObject({
  cursor: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(SYNC_MAX_LIMIT).default(SYNC_DEFAULT_LIMIT),
})

export const tombstoneSchema = z.strictObject({
  entity_type: z.enum(['note', 'label']),
  entity_id: uuidSchema,
  seq: z.number().int().min(1),
  deleted_at: isoDateTimeSchema,
})

export const syncResponseSchema = z.strictObject({
  cursor: z.number().int().min(0),
  latest_seq: z.number().int().min(0),
  require_full_resync: z.boolean(),
  has_more: z.boolean().default(false),
  notes: z.array(noteSchema),
  labels: z.array(labelSchema),
  deleted_label_ids: z.array(uuidSchema),
  tombstones: z.array(tombstoneSchema),
})

export type SyncResponse = z.infer<typeof syncResponseSchema>
export type Tombstone = z.infer<typeof tombstoneSchema>

// ── Versioned export / import JSON v1 ────────────────────────────────────────

export const exportEnvelopeSchema = z
  .strictObject({
    format: z.literal(EXPORT_FORMAT),
    version: z.literal(EXPORT_VERSION),
    exported_at: isoDateTimeSchema,
    includes_pending: z.boolean().default(false),
    /** Optional plain-language reminder that the file contains private personal data. */
    notice: z.string().max(500).optional(),
    labels: z.array(labelSchema).max(BETA_LIMITS.maxLabelsPerAccount),
    notes: z.array(noteSchema).max(BETA_LIMITS.maxNotesPerAccount),
  })
  .superRefine((data, ctx) => {
    addDuplicateIssues(
      data.labels.map((label) => label.id),
      ctx,
      'labels',
      'label id',
    )
    addDuplicateIssues(
      data.notes.map((note) => note.id),
      ctx,
      'notes',
      'note id',
    )

    const labelNames = new Set<string>()
    data.labels.forEach((label, index) => {
      const normalized = label.name.toLowerCase()
      if (labelNames.has(normalized)) {
        ctx.addIssue({
          code: 'custom',
          path: ['labels', index, 'name'],
          message: `Duplicate label name: ${label.name}`,
        })
      }
      labelNames.add(normalized)
    })

    const knownLabelIds = new Set(data.labels.map((label) => label.id))
    data.notes.forEach((note, noteIndex) => {
      note.labelIds.forEach((labelId, labelIndex) => {
        if (!knownLabelIds.has(labelId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['notes', noteIndex, 'labelIds', labelIndex],
            message: `Unknown label id in export: ${labelId}`,
          })
        }
      })
    })

    const bytes = computeNotesTotalBytes(data.notes)
    if (bytes > BETA_LIMITS.maxAccountBytes) {
      ctx.addIssue({
        code: 'custom',
        path: ['notes'],
        message: `Export exceeds the ${BETA_LIMITS.maxAccountBytes}-byte beta account limit.`,
      })
    }
  })

export type ExportEnvelope = z.infer<typeof exportEnvelopeSchema>

export const exportResponseSchema = z.strictObject({
  export: exportEnvelopeSchema,
})

export const importPreviewRequestSchema = z.strictObject({
  payload: exportEnvelopeSchema,
})

export const importCommitSchema = z.strictObject({
  operation_id: uuidSchema,
  payload: exportEnvelopeSchema,
})

export const importPreviewSchema = z.strictObject({
  active_notes: z.number().int().min(0),
  archived_notes: z.number().int().min(0),
  trashed_notes: z.number().int().min(0),
  labels: z.number().int().min(0),
  bytes: z.number().int().min(0),
  within_quota: z.boolean(),
})

export type ImportPreview = z.infer<typeof importPreviewSchema>

export const importCommitResultSchema = z.strictObject({
  operation_id: uuidSchema,
  imported: z.strictObject({
    total_notes: z.number().int().min(0),
    active_notes: z.number().int().min(0),
    archived_notes: z.number().int().min(0),
    trashed_notes: z.number().int().min(0),
    labels: z.number().int().min(0),
    labels_created: z.number().int().min(0),
    labels_reused: z.number().int().min(0),
    bytes: z.number().int().min(0),
  }),
  preview: importPreviewSchema,
})

export type ImportCommitResult = z.infer<typeof importCommitResultSchema>

export const accountDeleteSchema = z.strictObject({
  confirmation: z.literal('DELETE'),
})
export type AccountDeleteInput = z.infer<typeof accountDeleteSchema>

export const accountDeleteResultSchema = z.strictObject({
  deleted: z.literal(true),
  purge_after: isoDateTimeSchema,
})
export type AccountDeleteResult = z.infer<typeof accountDeleteResultSchema>

export const reauthStatusSchema = z.strictObject({
  reauth_valid: z.boolean(),
  reauth_at: isoDateTimeSchema.nullable(),
  expires_at: isoDateTimeSchema.nullable(),
  window_ms: z.number().int().min(1),
})

export type ReauthStatus = z.infer<typeof reauthStatusSchema>
