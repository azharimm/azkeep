/**
 * Remembers the last signed-in account profile on this device.
 * Used only to locate the per-user IndexedDB cache while offline or after a
 * session expiry. Notes and drafts stay in the user-scoped IndexedDB; logout
 * clears both this pointer and the account database.
 */
import { STORAGE_PREFIX } from '@/shared/constants'
import { userProfileSchema, type UserProfile } from '@/shared/schemas'

export const ACTIVE_PROFILE_STORAGE_KEY = `${STORAGE_PREFIX}:active_profile`

export function readStoredProfile(): UserProfile | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(ACTIVE_PROFILE_STORAGE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    const profile = userProfileSchema.safeParse(parsed)
    return profile.success ? profile.data : null
  } catch {
    return null
  }
}

export function writeStoredProfile(profile: UserProfile): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, JSON.stringify(profile))
  } catch {
    // Storage can be unavailable in private mode; the online session still works.
  }
}

export function clearStoredProfile(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(ACTIVE_PROFILE_STORAGE_KEY)
  } catch {
    // See writeStoredProfile.
  }
}
