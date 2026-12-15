/**
 * Pure checklist operations used by the editor. Every item keeps a stable UUID
 * `id` across text edits, toggles, reordering and removal; `order` is always
 * re-indexed 0..n-1 after any structural change. One level only (no nesting).
 */
import { BETA_LIMITS } from '@/shared/constants'
import type { ChecklistItem } from '@/shared/schemas'

export interface ChecklistGroup {
  active: ChecklistItem[]
  completed: ChecklistItem[]
}

export function reindexChecklist(items: readonly ChecklistItem[]): ChecklistItem[] {
  return items.map((item, index) => ({ ...item, order: index }))
}

export function splitChecklistItems(items: readonly ChecklistItem[]): ChecklistGroup {
  const active: ChecklistItem[] = []
  const completed: ChecklistItem[] = []
  for (const item of items) {
    if (item.checked) completed.push(item)
    else active.push(item)
  }
  return { active, completed }
}

export function canAddChecklistItem(items: readonly ChecklistItem[]): boolean {
  return items.length < BETA_LIMITS.maxChecklistItems
}

/** Appends a trimmed item if the text is non-empty, within limits, and capacity allows. */
export function addChecklistItem(
  items: readonly ChecklistItem[],
  rawText: string,
  id: string = crypto.randomUUID(),
): ChecklistItem[] | null {
  const text = rawText.trim()
  if (!text) return null
  if (text.length > BETA_LIMITS.maxChecklistItemChars) return null
  if (!canAddChecklistItem(items)) return null
  if (items.some((item) => item.id === id)) return null
  return reindexChecklist([...items, { id, text, checked: false, order: items.length }])
}

export function toggleChecklistItem(items: readonly ChecklistItem[], id: string): ChecklistItem[] {
  if (!items.some((item) => item.id === id)) return [...items]
  // Toggling keeps array order; the UI groups active vs completed visually.
  return items.map((item) => (item.id === id ? { ...item, checked: !item.checked } : item))
}

export function setChecklistItemChecked(
  items: readonly ChecklistItem[],
  id: string,
  checked: boolean,
): ChecklistItem[] {
  if (!items.some((item) => item.id === id)) return [...items]
  return items.map((item) => (item.id === id ? { ...item, checked } : item))
}

export function updateChecklistItemText(
  items: readonly ChecklistItem[],
  id: string,
  text: string,
): ChecklistItem[] {
  if (text.length > BETA_LIMITS.maxChecklistItemChars) return [...items]
  return items.map((item) => (item.id === id ? { ...item, text } : item))
}

export function removeChecklistItem(items: readonly ChecklistItem[], id: string): ChecklistItem[] {
  if (!items.some((item) => item.id === id)) return [...items]
  return reindexChecklist(items.filter((item) => item.id !== id))
}

/**
 * Moves an item up/down among items in the same completion group so the
 * visual "To do" and "Completed" lists reorder predictably. Keyboard users get
 * the same result as pointer users. Returns the original array if no move is possible.
 */
export function moveChecklistItem(
  items: readonly ChecklistItem[],
  id: string,
  direction: 'up' | 'down',
): ChecklistItem[] {
  const index = items.findIndex((item) => item.id === id)
  if (index < 0) return [...items]
  const target = items[index]
  if (!target) return [...items]
  const step = direction === 'up' ? -1 : 1
  let neighborIndex = -1
  for (let cursor = index + step; cursor >= 0 && cursor < items.length; cursor += step) {
    if (items[cursor]?.checked === target.checked) {
      neighborIndex = cursor
      break
    }
  }
  if (neighborIndex < 0) return [...items]
  const next = [...items]
  next[index] = items[neighborIndex] as ChecklistItem
  next[neighborIndex] = target
  return reindexChecklist(next)
}

export function canMoveChecklistItem(
  items: readonly ChecklistItem[],
  id: string,
  direction: 'up' | 'down',
): boolean {
  const index = items.findIndex((item) => item.id === id)
  if (index < 0) return false
  const target = items[index]
  if (!target) return false
  const step = direction === 'up' ? -1 : 1
  for (let cursor = index + step; cursor >= 0 && cursor < items.length; cursor += step) {
    if (items[cursor]?.checked === target.checked) return true
  }
  return false
}
