import { describe, expect, test } from 'bun:test'
import { BETA_LIMITS } from '@/shared/constants'
import type { Note } from '@/shared/schemas'
import {
  createNewEditorContent,
  extractSafeLinks,
  hasNoteContent,
  noteToEditorContent,
  parseQuickCaptureDraft,
  QUICK_CAPTURE_STORAGE_KEY,
  serializeQuickCaptureDraft,
  validateEditorContent,
} from '@/client/lib/editor-model'

describe('quick capture serialization', () => {
  test('round-trips text and checklist payloads with timestamp', () => {
    const at = new Date('2026-12-15T08:00:00.000Z')
    const raw = serializeQuickCaptureDraft('checklist', 'Beli kopi\nBeli gula', at)
    const parsed = parseQuickCaptureDraft(raw)
    expect(parsed).toEqual({
      type: 'checklist',
      text: 'Beli kopi\nBeli gula',
      at: '2026-12-15T08:00:00.000Z',
    })
    expect(QUICK_CAPTURE_STORAGE_KEY).toBe('azkeep:quick_capture')
    expect(parseQuickCaptureDraft(serializeQuickCaptureDraft('text', 'Catatan cepat', at))).toMatchObject({
      type: 'text',
      text: 'Catatan cepat',
    })
  })

  test('rejects malformed, unknown-type, and oversized drafts', () => {
    expect(parseQuickCaptureDraft(null)).toBeNull()
    expect(parseQuickCaptureDraft('')).toBeNull()
    expect(parseQuickCaptureDraft('{bad json')).toBeNull()
    expect(parseQuickCaptureDraft(JSON.stringify({ type: 'image', text: 'x' }))).toBeNull()
    expect(parseQuickCaptureDraft(JSON.stringify({ type: 'text', text: 42 }))).toBeNull()
    expect(parseQuickCaptureDraft(JSON.stringify('text'))).toBeNull()
    expect(
      parseQuickCaptureDraft(JSON.stringify({ type: 'text', text: 'a'.repeat(BETA_LIMITS.maxBodyChars + 1) })),
    ).toBeNull()
  })
})

describe('new editor content from quick capture', () => {
  test('text content is trimmed to body limit with optional title empty', () => {
    const content = createNewEditorContent('text', 'Halo dunia 🌏')
    expect(content).toEqual({ type: 'text', title: '', body: 'Halo dunia 🌏' })
    const limited = createNewEditorContent('text', 'a'.repeat(BETA_LIMITS.maxBodyChars + 50))
    expect(limited.type === 'text' && limited.body.length).toBe(BETA_LIMITS.maxBodyChars)
    expect(hasNoteContent(content)).toBe(true)
    expect(hasNoteContent({ type: 'text', title: '  ', body: ' \n ' })).toBe(false)
    expect(hasNoteContent({ type: 'text', title: 'Judul', body: '' })).toBe(true)
  })

  test('checklist splits lines, trims blanks, generates stable IDs, and caps items', () => {
    const idA = crypto.randomUUID()
    const idB = crypto.randomUUID()
    let counter = 0
    const content = createNewEditorContent('checklist', '  Pertama  \n\n  Kedua\n   \n', () => {
      counter += 1
      return counter === 1 ? idA : idB
    })
    expect(content).toEqual({
      type: 'checklist',
      title: '',
      items: [
        { id: idA, text: 'Pertama', checked: false, order: 0 },
        { id: idB, text: 'Kedua', checked: false, order: 1 },
      ],
    })
    expect(hasNoteContent(content)).toBe(true)
    expect(hasNoteContent({ type: 'checklist', title: ' ', items: [] })).toBe(false)

    const many = createNewEditorContent('checklist', Array.from({ length: 230 }, (_, i) => `Item ${i}`).join('\n'))
    expect(many.type === 'checklist' && many.items.length).toBe(BETA_LIMITS.maxChecklistItems)
    const longLine = createNewEditorContent('checklist', 'x'.repeat(BETA_LIMITS.maxChecklistItemChars + 10))
    expect(longLine.type === 'checklist' && longLine.items[0]?.text.length).toBe(
      BETA_LIMITS.maxChecklistItemChars,
    )
  })
})

describe('noteToEditorContent and validation', () => {
  const baseNote = {
    id: crypto.randomUUID(),
    title: 'Catatan',
    color: 'default' as const,
    pinned: false,
    labelIds: [],
    revision: 1,
    archived_at: null,
    deleted_at: null,
    conflict_of_id: null,
    created_at: '2026-12-15T10:00:00.000Z',
    updated_at: '2026-12-15T10:00:00.000Z',
  }

  test('clones checklist items so edits cannot mutate the cached note', () => {
    const itemId = crypto.randomUUID()
    const note = {
      ...baseNote,
      type: 'checklist',
      items: [{ id: itemId, text: 'A', checked: true, order: 0 }],
    } as Extract<Note, { type: 'checklist' }>
    const content = noteToEditorContent(note)
    expect(content).toEqual({ type: 'checklist', title: 'Catatan', items: note.items })
    if (content.type === 'checklist') content.items[0]!.text = 'Ubah'
    expect(note.items[0]?.text).toBe('A')

    const textNote = { ...baseNote, type: 'text', body: 'Isi' } as Note
    expect(noteToEditorContent(textNote)).toEqual({ type: 'text', title: 'Catatan', body: 'Isi' })
  })

  test('validateEditorContent detects every limit violation', () => {
    expect(validateEditorContent({ type: 'text', title: 'ok', body: 'ok' }).valid).toBe(true)
    const overTitle = validateEditorContent({
      type: 'text',
      title: 'a'.repeat(BETA_LIMITS.maxTitleChars + 1),
      body: 'ok',
    })
    expect(overTitle).toMatchObject({ valid: false, titleOver: true, bodyOver: false })
    const overBody = validateEditorContent({
      type: 'text',
      title: '',
      body: 'a'.repeat(BETA_LIMITS.maxBodyChars + 1),
    })
    expect(overBody).toMatchObject({ valid: false, bodyOver: true })
    const overItems = validateEditorContent({
      type: 'checklist',
      title: '',
      items: Array.from({ length: BETA_LIMITS.maxChecklistItems + 1 }, (_, i) => ({
        id: crypto.randomUUID(),
        text: 'x',
        checked: false,
        order: i,
      })),
    })
    expect(overItems).toMatchObject({ valid: false, itemsOver: true, itemTextOver: false })
    const overItemText = validateEditorContent({
      type: 'checklist',
      title: '',
      items: [
        {
          id: crypto.randomUUID(),
          text: 'a'.repeat(BETA_LIMITS.maxChecklistItemChars + 1),
          checked: false,
          order: 0,
        },
      ],
    })
    expect(overItemText).toMatchObject({ valid: false, itemTextOver: true, itemsOver: false })
  })
})

describe('safe link extraction from plain text', () => {
  test('only http(s) URLs become links, never script or pseudo schemes', () => {
    const text = [
      'Lihat https://example.com/docs dan http://contoh.id/a?b=1.',
      'Bukan link: javascript:alert(1) atau data:text/html,x atau ftp://example.com.',
      'Email halo@example.com tetap teks biasa.',
    ].join('\n')
    const links = extractSafeLinks(text, 10)
    expect(links.map((link) => link.href)).toEqual(['https://example.com/docs', 'http://contoh.id/a?b=1'])
    expect(links.every((link) => link.href.startsWith('http://') || link.href.startsWith('https://'))).toBe(true)

    const capped = extractSafeLinks(
      Array.from({ length: 10 }, (_, i) => `https://example.com/${i}`).join(' '),
      6,
    )
    expect(capped).toHaveLength(6)
    expect(extractSafeLinks('tanpa url')).toEqual([])
  })
})
