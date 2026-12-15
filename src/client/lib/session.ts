/**
 * Client-side session lifecycle helpers:
 * - logout revokes the server session, deletes the signed-in user's IndexedDB
 *   (cache + drafts), and broadcasts the logout to every open tab;
 * - switching to a different Google account deletes the previous account's
 *   local database and never migrates drafts across accounts.
 */
import type { AccountDeleteResult } from '@/shared/schemas'
import type { ApiClient, ApiError, ApiResult } from './api'
import {
  broadcastAuthEvent,
  clearUserCache,
  deleteUserDatabase,
  openAuthChannel,
  type AuthChannelMessage,
} from './idb'

export type LogoutResult = { ok: true } | { ok: false; error: ApiError }

/**
 * Deletes the server account (after reauth) and, only on success, removes the
 * per-user IndexedDB cache and broadcasts logout to every open tab. A failed
 * delete leaves local caches and drafts untouched.
 */
export async function deleteAccountAndClearAccount(
  userId: string,
  api: ApiClient,
  now: () => Date = () => new Date(),
): Promise<ApiResult<AccountDeleteResult>> {
  const result = await api.deleteAccount('DELETE')
  if (!result.ok) return result
  try {
    await deleteUserDatabase(userId)
  } catch {
    await clearUserCache(userId)
  }
  broadcastAuthEvent({ type: 'logout', user_id: userId, at: now().toISOString() })
  return result
}

export async function logoutAndClearAccount(
  userId: string,
  api: ApiClient,
  now: () => Date = () => new Date(),
): Promise<LogoutResult> {
  const result = await api.logout()
  if (!result.ok) {
    return { ok: false, error: result.error }
  }
  try {
    await deleteUserDatabase(userId)
  } catch {
    // If deletion is temporarily blocked (e.g. an open tab transaction), wipe every store
    // so no personal data remains readable, then report the broadcast so other tabs lock.
    await clearUserCache(userId)
  }
  broadcastAuthEvent({ type: 'logout', user_id: userId, at: now().toISOString() })
  return { ok: true }
}

/**
 * Called after Google reauth/login resolves the active account.
 * Only an explicit different user ID triggers purge of the previous account's data.
 */
export async function reconcileAuthenticatedUser(
  previousUserId: string | null | undefined,
  currentUserId: string,
  now: () => Date = () => new Date(),
): Promise<{ switched: boolean }> {
  if (!previousUserId || previousUserId === currentUserId) {
    return { switched: false }
  }
  try {
    await deleteUserDatabase(previousUserId)
  } catch {
    await clearUserCache(previousUserId)
  }
  broadcastAuthEvent({
    type: 'session_switched',
    previous_user_id: previousUserId,
    user_id: currentUserId,
    at: now().toISOString(),
  })
  return { switched: true }
}

/**
 * Explicit local-only logout for the offline case: the UI must have already warned
 * that the session could not be revoked server-side and that pending changes are discarded.
 */
export async function discardLocalAccount(
  userId: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  try {
    await deleteUserDatabase(userId)
  } catch {
    await clearUserCache(userId)
  }
  broadcastAuthEvent({ type: 'logout', user_id: userId, at: now().toISOString() })
}

export interface AuthWatchHandlers {
  /** Fires when this tab's active user logged out or another account replaced them. */
  onSignedOut: (event: Extract<AuthChannelMessage, { type: 'logout' | 'session_switched' }>) => void
}

export function watchAuthEventsForUser(userId: string, handlers: AuthWatchHandlers): () => void {
  const channel = openAuthChannel((message) => {
    if (message.type === 'logout' && message.user_id === userId) {
      handlers.onSignedOut(message)
      return
    }
    if (
      message.type === 'session_switched' &&
      message.previous_user_id === userId &&
      message.user_id !== userId
    ) {
      handlers.onSignedOut(message)
    }
  })
  return () => channel.close()
}

/** A recovery draft may only be resent while the same user ID is active. */
export function draftBelongsToActiveUser(draft: { user_id: string }, activeUserId: string): boolean {
  return draft.user_id === activeUserId
}
