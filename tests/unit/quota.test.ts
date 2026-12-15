import { describe, expect, test } from 'bun:test'
import { BETA_LIMITS } from '@/shared/constants'
import {
  canonicalizeNoteForQuota,
  computeAccountQuota,
  computeNoteByteSize,
  computeNotesTotalBytes,
  utf8ByteLength,
  type QuotaNote,
} from '@/shared/quota'

const LABEL_A = '65f4d1f2-892a-4a0f-a8af-0b7d97f2a0d2'
const LABEL_B = 'a0f1a2b3-c4d5-4e6f-8a9b-0c1d2e3f4a5b'

function textNote(overrides: Partial<QuotaNote> = {}): QuotaNote {
  return {
    type: 'text',
    title: 'Weekend groceries',
    body: 'Coffee beans 250g',
    color: 'sand',
    pinned: false,
    labelIds: [],
    ...overrides,
  }
}

function checklistNote(overrides: Partial<QuotaNote> = {}): QuotaNote {
  return {
    type: 'checklist',
    title: 'Packing',
    items: [
      { id: '11111111-1111-4111-8111-111111111111', text: 'Passport', checked: true, order: 0 },
      { id: '22222222-2222-4222-8222-222222222222', text: 'Charger', checked: false, order: 1 },
    ],
    color: 'default',
    pinned: true,
    labelIds: [],
    ...overrides,
  }
}

describe('utf8ByteLength', () => {
  test('counts UTF-8 bytes, not UTF-16 code units', () => {
    expect(utf8ByteLength('')).toBe(0)
    expect(utf8ByteLength('abc')).toBe(3)
    expect(utf8ByteLength('é')).toBe(2)
    expect(utf8ByteLength('中')).toBe(3)
    expect(utf8ByteLength('😀')).toBe(4)
    expect(utf8ByteLength('aé中😀')).toBe(1 + 2 + 3 + 4)
  })
})

describe('canonicalizeNoteForQuota / computeNoteByteSize', () => {
  test('canonical form is deterministic regardless of label order and checklist order', () => {
    const a = canonicalizeNoteForQuota(
      textNote({ title: ' T ', body: 'B', labelIds: [LABEL_B, LABEL_A, LABEL_B], archived_at: null }),
    )
    const b = canonicalizeNoteForQuota(
      textNote({ title: ' T ', body: 'B', labelIds: [LABEL_A, LABEL_B], deleted_at: null }),
    )
    expect(a).toEqual(b)
    expect(a).toEqual({
      type: 'text',
      title: ' T ',
      body: 'B',
      color: 'sand',
      pinned: false,
      labelIds: [LABEL_A, LABEL_B],
      archivedAt: null,
      deletedAt: null,
    })

    const first = checklistNote({
      items: [
        { id: '22222222-2222-4222-8222-222222222222', text: 'B', checked: false, order: 1 },
        { id: '11111111-1111-4111-8111-111111111111', text: 'A', checked: true, order: 0 },
      ],
    })
    const second = checklistNote({
      items: [
        ...(first.items ?? []),
      ].reverse(),
    })
    expect(canonicalizeNoteForQuota(first)).toEqual(canonicalizeNoteForQuota(second))
    expect(computeNoteByteSize(first)).toBe(computeNoteByteSize(second))
  })

  test('checked items and trashed/archived timestamps still count toward quota', () => {
    const unchecked = checklistNote({
      items: [
        { id: '11111111-1111-4111-8111-111111111111', text: 'Passport', checked: false, order: 0 },
      ],
    })
    const checked = checklistNote({
      items: [
        { id: '11111111-1111-4111-8111-111111111111', text: 'Passport', checked: true, order: 0 },
      ],
    })
    // Both states are serialised and counted; "true" is one byte shorter than "false".
    expect(computeNoteByteSize(checked)).toBe(computeNoteByteSize(unchecked) - 1)
    expect(canonicalizeNoteForQuota(checked).items?.[0]?.checked).toBe(true)
    expect(canonicalizeNoteForQuota(unchecked).items?.[0]?.checked).toBe(false)

    const plain = textNote()
    const trashed = textNote({ deleted_at: '2026-12-14T10:00:00.000Z' })
    expect(computeNoteByteSize(trashed)).toBeGreaterThan(computeNoteByteSize(plain))
  })

  test('is stable against property insertion order and mirrors real UTF-8 bytes', () => {
    const note = textNote({ title: 'Héllo 😀', body: '中文字' })
    const size = computeNoteByteSize(note)
    const expected = utf8ByteLength(
      JSON.stringify({
        type: 'text',
        title: 'Héllo 😀',
        body: '中文字',
        color: 'sand',
        pinned: false,
        labelIds: [],
        archivedAt: null,
        deletedAt: null,
      }),
    )
    expect(size).toBe(expected)
    expect(size).toBeGreaterThan('Héllo 😀'.length + '中文字'.length)
  })

  test('distinguishes text notes from checklist notes with the same title', () => {
    const text = textNote({ title: 'Same', body: 'x' })
    const list = checklistNote({ title: 'Same', items: [] })
    expect(computeNoteByteSize(text)).not.toBe(computeNoteByteSize(list))
  })
})

describe('computeAccountQuota', () => {
  test('empty account reports zero usage and full remaining quota', () => {
    expect(computeAccountQuota([])).toEqual({
      noteCount: 0,
      bytes: 0,
      maxNotes: BETA_LIMITS.maxNotesPerAccount,
      maxBytes: BETA_LIMITS.maxAccountBytes,
      notesRemaining: 2_000,
      bytesRemaining: BETA_LIMITS.maxAccountBytes,
      notesExceeded: false,
      bytesExceeded: false,
      exceeded: false,
    })
  })

  test('sums active, archived, and trashed notes and never returns negative remaining', () => {
    const notes = [
      textNote(),
      textNote({ archived_at: '2026-12-01T00:00:00.000Z' }),
      textNote({ deleted_at: '2026-12-10T00:00:00.000Z' }),
    ]
    const quota = computeAccountQuota(notes)
    expect(quota.noteCount).toBe(3)
    expect(quota.bytes).toBe(computeNotesTotalBytes(notes))
    expect(quota.notesRemaining).toBe(1_997)
    expect(quota.bytesRemaining).toBe(BETA_LIMITS.maxAccountBytes - quota.bytes)
    expect(quota.exceeded).toBe(false)
  })

  test('flags the note-count limit at 2,001 notes', () => {
    const notes = Array.from({ length: BETA_LIMITS.maxNotesPerAccount + 1 }, () =>
      textNote({ body: '' }),
    )
    const quota = computeAccountQuota(notes)
    expect(quota.noteCount).toBe(2_001)
    expect(quota.notesExceeded).toBe(true)
    expect(quota.notesRemaining).toBe(0)
    expect(quota.exceeded).toBe(true)
  })

  test('flags the byte limit only when total bytes exceed 20 MiB', () => {
    const under = computeAccountQuota([textNote({ body: 'x'.repeat(1_000) })])
    expect(under.bytesExceeded).toBe(false)

    const over = computeAccountQuota([
      textNote({ body: 'x'.repeat(BETA_LIMITS.maxAccountBytes) }),
    ])
    expect(over.bytes).toBeGreaterThan(BETA_LIMITS.maxAccountBytes)
    expect(over.bytesExceeded).toBe(true)
    expect(over.bytesRemaining).toBe(0)
    expect(over.exceeded).toBe(true)
  })
})
