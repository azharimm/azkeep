import { describe, expect, test } from 'bun:test'
import { BETA_LIMITS, EXPORT_FORMAT, EXPORT_VERSION, SYNC_DEFAULT_LIMIT, SYNC_MAX_LIMIT } from '@/shared/constants'
import {
  accountPreferencesSchema,
  checklistItemsSchema,
  exportEnvelopeSchema,
  labelIdsSchema,
  labelNameSchema,
  noteCreateSchema,
  noteSchema,
  noteUpdateSchema,
  recoveryDraftSchema,
  syncQuerySchema,
  syncResponseSchema,
  userProfileSchema,
} from '@/shared/schemas'

function uuid(): string {
  return crypto.randomUUID()
}

function checklistItems(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: uuid(),
    text: `Item ${index}`,
    checked: index % 2 === 0,
    order: index,
  }))
}

function validLabel(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    name: 'Errands',
    created_at: '2026-12-14T10:00:00.000Z',
    updated_at: '2026-12-14T10:00:00.000Z',
    ...overrides,
  }
}

function validSavedNote(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    type: 'text',
    title: 'Note',
    body: 'Body',
    color: 'default',
    pinned: false,
    labelIds: [],
    revision: 1,
    archived_at: null,
    deleted_at: null,
    conflict_of_id: null,
    created_at: '2026-12-14T10:00:00.000Z',
    updated_at: '2026-12-14T10:00:00.000Z',
    ...overrides,
  }
}

function validExport(overrides: Record<string, unknown> = {}) {
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exported_at: '2026-12-14T10:00:00.000Z',
    includes_pending: false,
    labels: [],
    notes: [],
    ...overrides,
  }
}

describe('noteCreateSchema', () => {
  test('accepts a valid text note and applies defaults', () => {
    const parsed = noteCreateSchema.parse({
      type: 'text',
      operation_id: uuid(),
      title: 'Ide',
      body: 'Isi catatan',
    })
    expect(parsed).toMatchObject({
      type: 'text',
      color: 'default',
      pinned: false,
      labelIds: [],
    })
  })

  test('accepts a checklist note and an operation id', () => {
    const parsed = noteCreateSchema.parse({
      type: 'checklist',
      operation_id: uuid(),
      title: 'Packing',
      items: checklistItems(2),
    })
    expect(parsed.type).toBe('checklist')
  })

  test('requires a title, body, or non-blank checklist item', () => {
    expect(
      noteCreateSchema.safeParse({ type: 'text', operation_id: uuid(), title: '  ', body: '\n' })
        .success,
    ).toBe(false)
    expect(
      noteCreateSchema.safeParse({
        type: 'checklist',
        operation_id: uuid(),
        items: checklistItems(2).map((item) => ({ ...item, text: '   ' })),
      }).success,
    ).toBe(false)
    expect(
      noteCreateSchema.safeParse({ type: 'checklist', operation_id: uuid(), title: 'Only title' })
        .success,
    ).toBe(true)
  })

  test('rejects invalid operation ids, colours, and unknown fields', () => {
    expect(
      noteCreateSchema.safeParse({ type: 'text', operation_id: 'not-a-uuid', title: 'x' }).success,
    ).toBe(false)
    expect(
      noteCreateSchema.safeParse({ type: 'text', operation_id: uuid(), title: 'x', color: 'neon' })
        .success,
    ).toBe(false)
    expect(
      noteCreateSchema.safeParse({
        type: 'text',
        operation_id: uuid(),
        title: 'x',
        html: '<b>x</b>',
      }).success,
    ).toBe(false)
  })

  test('enforces title and body length limits exactly', () => {
    const base = { type: 'text', operation_id: uuid() } as const
    expect(
      noteCreateSchema.safeParse({ ...base, title: 'a'.repeat(BETA_LIMITS.maxTitleChars) }).success,
    ).toBe(true)
    expect(
      noteCreateSchema.safeParse({ ...base, title: 'a'.repeat(BETA_LIMITS.maxTitleChars + 1) })
        .success,
    ).toBe(false)
    expect(
      noteCreateSchema.safeParse({ ...base, body: 'a'.repeat(BETA_LIMITS.maxBodyChars) }).success,
    ).toBe(true)
    expect(
      noteCreateSchema.safeParse({ ...base, body: 'a'.repeat(BETA_LIMITS.maxBodyChars + 1) })
        .success,
    ).toBe(false)
  })

  test('rejects both body and items on one note (type change is impossible)', () => {
    expect(
      noteCreateSchema.safeParse({
        type: 'text',
        operation_id: uuid(),
        title: 'x',
        body: 'x',
        items: [],
      }).success,
    ).toBe(false)
  })
})

describe('checklistItemsSchema / labelIdsSchema', () => {
  test('accepts 200 items and rejects 201', () => {
    expect(checklistItemsSchema.safeParse(checklistItems(BETA_LIMITS.maxChecklistItems)).success).toBe(
      true,
    )
    expect(
      checklistItemsSchema.safeParse(checklistItems(BETA_LIMITS.maxChecklistItems + 1)).success,
    ).toBe(false)
  })

  test('enforces item text length boundaries', () => {
    const [item] = checklistItems(1)
    if (!item) throw new Error('expected item')
    expect(
      checklistItemsSchema.safeParse([{ ...item, text: 'a'.repeat(BETA_LIMITS.maxChecklistItemChars) }])
        .success,
    ).toBe(true)
    expect(
      checklistItemsSchema.safeParse([
        { ...item, text: 'a'.repeat(BETA_LIMITS.maxChecklistItemChars + 1) },
      ]).success,
    ).toBe(false)
  })

  test('rejects duplicate item ids, duplicate orders, and out-of-range order', () => {
    const [first, second] = checklistItems(2)
    if (!first || !second) throw new Error('expected items')
    expect(checklistItemsSchema.safeParse([first, { ...second, id: first.id }]).success).toBe(false)
    expect(checklistItemsSchema.safeParse([first, { ...second, order: first.order }]).success).toBe(
      false,
    )
    expect(checklistItemsSchema.safeParse([{ ...first, order: BETA_LIMITS.maxChecklistItems }]).success).toBe(
      false,
    )
  })

  test('label ids are unique UUIDs, up to 20 per note', () => {
    const twenty = Array.from({ length: BETA_LIMITS.maxLabelsPerNote }, () => uuid())
    expect(labelIdsSchema.safeParse(twenty).success).toBe(true)
    expect(labelIdsSchema.safeParse([...twenty, uuid()]).success).toBe(false)
    expect(labelIdsSchema.safeParse([twenty[0], twenty[0]]).success).toBe(false)
    expect(labelIdsSchema.safeParse(['nope']).success).toBe(false)
  })
})

describe('noteUpdateSchema', () => {
  test('accepts partial updates with at least one mutable field', () => {
    const parsed = noteUpdateSchema.parse({
      operation_id: uuid(),
      base_revision: 3,
      title: 'Judul baru',
    })
    expect(parsed).toEqual({
      operation_id: expect.any(String),
      base_revision: 3,
      title: 'Judul baru',
    })
  })

  test('rejects empty updates, bad base revisions, and body+items together', () => {
    expect(noteUpdateSchema.safeParse({ operation_id: uuid(), base_revision: 1 }).success).toBe(false)
    expect(
      noteUpdateSchema.safeParse({ operation_id: uuid(), base_revision: 0, title: 'x' }).success,
    ).toBe(false)
    expect(
      noteUpdateSchema.safeParse({
        operation_id: uuid(),
        base_revision: 1,
        body: 'text',
        items: [],
      }).success,
    ).toBe(false)
    expect(
      noteUpdateSchema.safeParse({ operation_id: uuid(), base_revision: 1, type: 'checklist' })
        .success,
    ).toBe(false)
  })
})

describe('saved note shape', () => {
  test('parses text and checklist notes strictly', () => {
    expect(noteSchema.safeParse(validSavedNote()).success).toBe(true)
    const checklist = validSavedNote({ type: 'checklist', items: checklistItems(1) })
    delete (checklist as Record<string, unknown>).body
    expect(noteSchema.safeParse(checklist).success).toBe(true)
  })

  test('rejects missing timestamps, wrong types, and unknown properties', () => {
    expect(noteSchema.safeParse(validSavedNote({ created_at: 'yesterday' })).success).toBe(false)
    expect(noteSchema.safeParse(validSavedNote({ revision: 0 })).success).toBe(false)
    expect(noteSchema.safeParse(validSavedNote({ extra: true })).success).toBe(false)
    expect(noteSchema.safeParse(validSavedNote({ type: 'unknown' })).success).toBe(false)
    expect(noteSchema.safeParse(validSavedNote({ conflict_of_id: 'nope' })).success).toBe(false)
  })
})

describe('labels, preferences, profile, recovery draft', () => {
  test('label names are trimmed and bounded', () => {
    expect(labelNameSchema.parse('  Errands  ')).toBe('Errands')
    expect(labelNameSchema.safeParse('   ').success).toBe(false)
    expect(labelNameSchema.safeParse('a'.repeat(BETA_LIMITS.maxLabelNameChars)).success).toBe(true)
    expect(labelNameSchema.safeParse('a'.repeat(BETA_LIMITS.maxLabelNameChars + 1)).success).toBe(
      false,
    )
  })

  test('preferences require at least one valid key', () => {
    expect(accountPreferencesSchema.safeParse({ lang: 'id' }).success).toBe(true)
    expect(accountPreferencesSchema.safeParse({ theme: 'dark' }).success).toBe(true)
    expect(accountPreferencesSchema.safeParse({}).success).toBe(false)
    expect(accountPreferencesSchema.safeParse({ theme: 'midnight' }).success).toBe(false)
    expect(accountPreferencesSchema.safeParse({ lang: 'id', extra: 1 }).success).toBe(false)
  })

  test('user profile validates email and avatar URL', () => {
    expect(
      userProfileSchema.safeParse({
        id: uuid(),
        email: 'user@example.com',
        name: 'User',
        avatar_url: 'https://example.com/a.png',
        lang: 'en',
        theme: 'system',
      }).success,
    ).toBe(true)
    expect(
      userProfileSchema.safeParse({
        id: uuid(),
        email: 'not-an-email',
        name: '',
        avatar_url: null,
        lang: 'en',
        theme: 'system',
      }).success,
    ).toBe(false)
  })

  test('recovery draft accepts empty checklist while editing and requires ISO timestamp', () => {
    expect(
      recoveryDraftSchema.safeParse({
        user_id: uuid(),
        note_id: null,
        base_revision: 0,
        operation_id: uuid(),
        payload: { type: 'checklist', title: 'Draft', items: [] },
        saved_at: '2026-12-14T10:00:00.000Z',
      }).success,
    ).toBe(true)
    expect(
      recoveryDraftSchema.safeParse({
        user_id: uuid(),
        note_id: null,
        base_revision: 0,
        operation_id: uuid(),
        payload: { type: 'checklist', title: 'Draft', items: [] },
        saved_at: 'now',
      }).success,
    ).toBe(false)
  })
})

describe('syncQuerySchema / syncResponseSchema', () => {
  test('applies defaults and coerces query strings', () => {
    expect(syncQuerySchema.parse({})).toEqual({ cursor: 0, limit: SYNC_DEFAULT_LIMIT })
    expect(syncQuerySchema.parse({ cursor: '12', limit: String(SYNC_MAX_LIMIT) })).toEqual({
      cursor: 12,
      limit: SYNC_MAX_LIMIT,
    })
  })

  test('rejects out-of-range cursor, limit, and unknown keys', () => {
    expect(syncQuerySchema.safeParse({ cursor: -1 }).success).toBe(false)
    expect(syncQuerySchema.safeParse({ limit: 0 }).success).toBe(false)
    expect(syncQuerySchema.safeParse({ limit: SYNC_MAX_LIMIT + 1 }).success).toBe(false)
    expect(syncQuerySchema.safeParse({ cursor: 1.5 }).success).toBe(false)
    expect(syncQuerySchema.safeParse({ user_id: uuid() }).success).toBe(false)
  })

  test('parses a sync delta response', () => {
    const parsed = syncResponseSchema.parse({
      cursor: 12,
      latest_seq: 14,
      require_full_resync: false,
      notes: [],
      labels: [],
      deleted_label_ids: [],
      tombstones: [
        {
          entity_type: 'note',
          entity_id: uuid(),
          seq: 13,
          deleted_at: '2026-12-14T10:00:00.000Z',
        },
      ],
    })
    expect(parsed.tombstones).toHaveLength(1)
    expect(() => syncResponseSchema.parse({ ...parsed, require_full_resync: 'yes' })).toThrow()
  })
})

describe('exportEnvelopeSchema (JSON export v1)', () => {
  test('accepts an empty v1 export and fills default includes_pending', () => {
    const parsed = exportEnvelopeSchema.parse({
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exported_at: '2026-12-14T10:00:00.000Z',
      labels: [],
      notes: [],
    })
    expect(parsed.includes_pending).toBe(false)
  })

  test('accepts notes referencing exported labels', () => {
    const label = validLabel()
    const note = validSavedNote({ labelIds: [label.id] })
    expect(exportEnvelopeSchema.safeParse(validExport({ labels: [label], notes: [note] })).success).toBe(
      true,
    )
  })

  test('rejects wrong format/version and unknown top-level fields', () => {
    expect(exportEnvelopeSchema.safeParse(validExport({ format: 'other' })).success).toBe(false)
    expect(exportEnvelopeSchema.safeParse(validExport({ version: 2 })).success).toBe(false)
    expect(exportEnvelopeSchema.safeParse(validExport({ extra: true })).success).toBe(false)
    expect(exportEnvelopeSchema.safeParse(validExport({ exported_at: 'yesterday' })).success).toBe(
      false,
    )
  })

  test('rejects duplicate ids, duplicate label names (case-insensitive), and unknown label refs', () => {
    const label = validLabel()
    const note = validSavedNote()
    expect(
      exportEnvelopeSchema.safeParse(validExport({ notes: [note, { ...note }] })).success,
    ).toBe(false)
    expect(
      exportEnvelopeSchema.safeParse(
        validExport({ labels: [label, { ...validLabel(), name: 'ERRANDS' }] }),
      ).success,
    ).toBe(false)
    expect(
      exportEnvelopeSchema.safeParse(
        validExport({ notes: [validSavedNote({ labelIds: [label.id] })] }),
      ).success,
    ).toBe(false)
    expect(
      exportEnvelopeSchema.safeParse(validExport({ labels: [label, { ...label }] })).success,
    ).toBe(false)
  })

  test('rejects exports beyond note count, label count, or account bytes', () => {
    const tooManyLabels = Array.from({ length: BETA_LIMITS.maxLabelsPerAccount + 1 }, (_, i) =>
      validLabel({ name: `Label ${i}` }),
    )
    expect(exportEnvelopeSchema.safeParse(validExport({ labels: tooManyLabels })).success).toBe(false)

    const tooManyNotes = Array.from({ length: BETA_LIMITS.maxNotesPerAccount + 1 }, () =>
      validSavedNote({ body: '' }),
    )
    expect(exportEnvelopeSchema.safeParse(validExport({ notes: tooManyNotes })).success).toBe(false)

    const huge = validSavedNote({ body: 'x'.repeat(BETA_LIMITS.maxAccountBytes) })
    expect(exportEnvelopeSchema.safeParse(validExport({ notes: [huge] })).success).toBe(false)
  })
})
