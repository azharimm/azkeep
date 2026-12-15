import { describe, expect, test } from 'bun:test'
import { BETA_LIMITS } from '@/shared/constants'
import type { ChecklistItem } from '@/shared/schemas'
import {
  addChecklistItem,
  canAddChecklistItem,
  canMoveChecklistItem,
  moveChecklistItem,
  reindexChecklist,
  removeChecklistItem,
  setChecklistItemChecked,
  splitChecklistItems,
  toggleChecklistItem,
  updateChecklistItemText,
} from '@/client/lib/checklist'

function item(text: string, index: number, checked = false, id = crypto.randomUUID()): ChecklistItem {
  return { id, text, checked, order: index }
}

describe('F04 checklist 1-level model with stable item IDs', () => {
  test('add appends trimmed text with a stable UUID and rejects blanks/duplicates', () => {
    const firstId = crypto.randomUUID()
    const one = addChecklistItem([], '  Beli kopi  ', firstId)
    expect(one).toEqual([{ id: firstId, text: 'Beli kopi', checked: false, order: 0 }])
    expect(addChecklistItem([], '   ')).toBeNull()
    expect(addChecklistItem(one ?? [], 'Duplikat ID', firstId)).toBeNull()

    const secondId = crypto.randomUUID()
    const two = addChecklistItem(one ?? [], 'Beli gula', secondId)
    expect(two?.map((entry) => entry.id)).toEqual([firstId, secondId])
    expect(two?.map((entry) => entry.order)).toEqual([0, 1])
  })

  test('enforces the 200 item cap and 1,000 char item text cap', () => {
    expect(canAddChecklistItem([])).toBe(true)
    const max = BETA_LIMITS.maxChecklistItems
    const items = Array.from({ length: max }, (_, index) => item(`Item ${index}`, index))
    expect(items).toHaveLength(200)
    expect(canAddChecklistItem(items)).toBe(false)
    expect(addChecklistItem(items, 'Satu lagi')).toBeNull()

    const long = 'a'.repeat(BETA_LIMITS.maxChecklistItemChars + 1)
    expect(addChecklistItem([], long)).toBeNull()
    expect(addChecklistItem([], 'a'.repeat(BETA_LIMITS.maxChecklistItemChars))).not.toBeNull()
  })

  test('toggle keeps IDs, order, and array position; split separates completed visually', () => {
    const a = item('A', 0, false, crypto.randomUUID())
    const b = item('B', 1, false, crypto.randomUUID())
    const c = item('C', 2, false, crypto.randomUUID())
    const start = [a, b, c]

    const toggled = toggleChecklistItem(start, b.id)
    expect(toggled.map((entry) => entry.id)).toEqual([a.id, b.id, c.id])
    expect(toggled.map((entry) => entry.checked)).toEqual([false, true, false])
    expect(toggled.map((entry) => entry.order)).toEqual([0, 1, 2])
    expect(start[1]?.checked).toBe(false)

    const twice = toggleChecklistItem(toggled, b.id)
    expect(twice[1]?.checked).toBe(false)

    const checked = setChecklistItemChecked(start, c.id, true)
    expect(checked[2]?.checked).toBe(true)
    expect(setChecklistItemChecked(start, 'missing', true)).toEqual(start)

    const split = splitChecklistItems(toggled)
    expect(split.active.map((entry) => entry.id)).toEqual([a.id, c.id])
    expect(split.completed.map((entry) => entry.id)).toEqual([b.id])
  })

  test('text update keeps ID and rejects over-limit strings', () => {
    const a = item('Awal', 0, false, crypto.randomUUID())
    const updated = updateChecklistItemText([a], a.id, 'Baru')
    expect(updated[0]).toMatchObject({ id: a.id, text: 'Baru', order: 0, checked: false })
    const tooLong = 'x'.repeat(BETA_LIMITS.maxChecklistItemChars + 1)
    expect(updateChecklistItemText(updated, a.id, tooLong)[0]?.text).toBe('Baru')
    expect(updateChecklistItemText([a], 'missing', 'X')[0]?.text).toBe('Awal')
  })

  test('reorder moves within the same completion group and reindexes order', () => {
    const a = item('A', 0, false, crypto.randomUUID())
    const b = item('B', 1, false, crypto.randomUUID())
    const c = item('C', 2, false, crypto.randomUUID())
    const done = item('Selesai', 3, true, crypto.randomUUID())
    const items = [a, b, c, done]

    expect(moveChecklistItem(items, a.id, 'up').map((e) => e.id)).toEqual([a.id, b.id, c.id, done.id])
    expect(moveChecklistItem(items, a.id, 'down').map((e) => e.id)).toEqual([b.id, a.id, c.id, done.id])
    expect(moveChecklistItem(items, c.id, 'up').map((e) => e.id)).toEqual([a.id, c.id, b.id, done.id])

    const reorderedDown = moveChecklistItem(items, a.id, 'down')
    expect(reorderedDown.map((e) => e.order)).toEqual([0, 1, 2, 3])
    const doneUp = moveChecklistItem(items, done.id, 'up')
    expect(doneUp.map((e) => e.id)).toEqual([a.id, b.id, c.id, done.id])
    expect(canMoveChecklistItem(items, done.id, 'up')).toBe(false)
    expect(canMoveChecklistItem(items, done.id, 'down')).toBe(false)

    const twoDone = [a, done, item('Selesai 2', 2, true, crypto.randomUUID())]
    expect(canMoveChecklistItem(twoDone, twoDone[1]!.id, 'down')).toBe(true)
    expect(moveChecklistItem(twoDone, twoDone[1]!.id, 'down').map((e) => e.id)).toEqual([
      a.id,
      twoDone[2]!.id,
      done.id,
    ])
    expect(canMoveChecklistItem(items, a.id, 'up')).toBe(false)
    expect(canMoveChecklistItem(items, 'missing', 'up')).toBe(false)
    expect(moveChecklistItem(items, 'missing', 'up').map((e) => e.id)).toEqual(items.map((e) => e.id))
  })

  test('remove keeps remaining IDs stable and reindexes contiguous order', () => {
    const a = item('A', 0, false, crypto.randomUUID())
    const b = item('B', 1, false, crypto.randomUUID())
    const c = item('C', 2, true, crypto.randomUUID())
    const removed = removeChecklistItem([a, b, c], b.id)
    expect(removed.map((e) => e.id)).toEqual([a.id, c.id])
    expect(removed.map((e) => e.order)).toEqual([0, 1])
    expect(removed[1]).toMatchObject({ id: c.id, checked: true, text: 'C' })
    expect(removeChecklistItem([a, b, c], 'missing').map((e) => e.id)).toEqual([a.id, b.id, c.id])
    expect(reindexChecklist([item('X', 42), item('Y', 7)]).map((e) => e.order)).toEqual([0, 1])
  })
})
