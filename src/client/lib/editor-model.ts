/**
 * Pure editor model helpers shared by the editor route and unit tests.
 */
import { BETA_LIMITS, type NoteType } from '@/shared/constants'
import type { Note, NoteContent } from '@/shared/schemas'
import { tokenizePlainText } from '@/shared/sanitize'

export interface QuickCaptureDraft {
  type: NoteType
  text: string
  at: string
}

export const QUICK_CAPTURE_STORAGE_KEY = 'azkeep:quick_capture'

export function parseQuickCaptureDraft(raw: string | null): QuickCaptureDraft | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const record = parsed as Record<string, unknown>
    if (record.type !== 'text' && record.type !== 'checklist') return null
    if (typeof record.text !== 'string') return null
    if (record.text.length > BETA_LIMITS.maxBodyChars) return null
    return {
      type: record.type,
      text: record.text,
      at: typeof record.at === 'string' ? record.at : new Date(0).toISOString(),
    }
  } catch {
    return null
  }
}

export function serializeQuickCaptureDraft(type: NoteType, text: string, now: Date = new Date()): string {
  const draft: QuickCaptureDraft = { type, text, at: now.toISOString() }
  return JSON.stringify(draft)
}

/** Creates empty/quick-filled editor content. Checklist items get stable UUIDs at creation. */
export function createNewEditorContent(
  type: NoteType,
  quickText = '',
  generateId: () => string = () => crypto.randomUUID(),
): NoteContent {
  const limited = quickText.slice(0, BETA_LIMITS.maxBodyChars)
  if (type === 'checklist') {
    const lines = limited
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .slice(0, BETA_LIMITS.maxChecklistItems)
    const items = lines.map((line, index) => ({
      id: generateId(),
      text: line.slice(0, BETA_LIMITS.maxChecklistItemChars),
      checked: false,
      order: index,
    }))
    // A single quick-captured line works better as the checklist title? Keep it as the
    // first item so quick capture never loses text.
    return { type: 'checklist', title: '', items }
  }
  return { type: 'text', title: '', body: limited }
}

export function noteToEditorContent(note: Note): NoteContent {
  if (note.type === 'text') return { type: 'text', title: note.title, body: note.body }
  return {
    type: 'checklist',
    title: note.title,
    items: note.items.map((item) => ({ ...item })),
  }
}

export interface EditorContentValidation {
  titleOver: boolean
  bodyOver: boolean
  itemsOver: boolean
  itemTextOver: boolean
  valid: boolean
}

export function validateEditorContent(
  content: NoteContent,
  limits: typeof BETA_LIMITS = BETA_LIMITS,
): EditorContentValidation {
  const titleOver = content.title.length > limits.maxTitleChars
  if (content.type === 'text') {
    const bodyOver = content.body.length > limits.maxBodyChars
    return { titleOver, bodyOver, itemsOver: false, itemTextOver: false, valid: !(titleOver || bodyOver) }
  }
  const itemsOver = content.items.length > limits.maxChecklistItems
  const itemTextOver = content.items.some((item) => item.text.length > limits.maxChecklistItemChars)
  return { titleOver, bodyOver: false, itemsOver, itemTextOver, valid: !(titleOver || itemsOver || itemTextOver) }
}

export interface SafeLinkPreview {
  href: string
  text: string
}

/** Explicit http(s) links extracted from plain text; everything else stays plain text. */
export function extractSafeLinks(text: string, maxLinks = 6): SafeLinkPreview[] {
  const links: SafeLinkPreview[] = []
  for (const token of tokenizePlainText(text)) {
    if (token.type !== 'link') continue
    if (links.length >= maxLinks) break
    links.push({ href: token.href, text: token.text })
  }
  return links
}

/** True once a new note has something the server would accept (not blank). */
export function hasNoteContent(content: NoteContent): boolean {
  if (content.title.trim().length > 0) return true
  if (content.type === 'text') return content.body.trim().length > 0
  return content.items.some((item) => item.text.trim().length > 0)
}
