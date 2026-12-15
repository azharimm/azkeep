/**
 * Local record of conflict copies the user has explicitly dismissed from the
 * "Needs review" group ("Keep both"): the copy stays a normal note on this
 * device. Archiving the server copy or trashing the conflict copy is also
 * recorded so a synced server state stays consistent across tabs/devices.
 * This list contains only note UUIDs, never note content, and is scoped per user.
 */
import { STORAGE_PREFIX } from '@/shared/constants'

export const RESOLVED_CONFLICTS_PREFIX = `${STORAGE_PREFIX}:resolved_conflicts:`

export function resolvedConflictsKey(userId: string): string {
  return `${RESOLVED_CONFLICTS_PREFIX}${userId}`
}

export function readResolvedConflictIds(userId: string): string[] {
  if (typeof window === 'undefined' || !userId) return []
  try {
    const raw = window.localStorage.getItem(resolvedConflictsKey(userId))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((value): value is string => typeof value === 'string')
  } catch {
    return []
  }
}

export function markConflictResolved(userId: string, copyId: string): string[] {
  const current = readResolvedConflictIds(userId)
  if (current.includes(copyId)) return current
  const next = [...current, copyId]
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(resolvedConflictsKey(userId), JSON.stringify(next))
    } catch {
      // Storage may be unavailable; the caller still keeps both notes.
    }
  }
  return next
}

export function clearResolvedConflictIds(userId: string): void {
  if (typeof window === 'undefined' || !userId) return
  try {
    window.localStorage.removeItem(resolvedConflictsKey(userId))
  } catch {
    // Ignore storage restrictions.
  }
}
