/**
 * Client sync loop: pulls incremental pages from the API and applies each page
 * atomically to the per-user IndexedDB cache. Offline or expired sessions never
 * advance the cursor; cached data stays readable for offline read-only use.
 */
import { SYNC_DEFAULT_LIMIT } from '@/shared/constants'
import { computeNoteByteSize, quotaFromTotals } from '@/shared/quota'
import type { Note } from '@/shared/schemas'
import type { ApiClient, ApiError } from './api'
import {
  applySyncPageToCache,
  broadcastUserEvent,
  getCachedNotes,
  getSyncState,
  putCachedNotes,
  readUserCache,
  saveSyncState,
  type SyncStateRecord,
  type UserCacheSnapshot,
} from './idb'

export type SyncRunStatus = 'synced' | 'reauth_required' | 'offline_read_only' | 'error'

export interface SyncRunResult {
  status: SyncRunStatus
  state?: SyncStateRecord
  error?: ApiError
  pages?: number
}

export interface SyncOptions {
  limit?: number
  maxPages?: number
  now?: () => Date
  onPageApplied?: (state: SyncStateRecord) => void
}

const inFlightSyncs = new Map<string, Promise<SyncRunResult>>()

/**
 * Single-flight per user: concurrent callers (timer + focus + manual refresh)
 * share one in-progress sync instead of issuing duplicate page requests.
 */
export function syncUserNotes(
  userId: string,
  api: ApiClient,
  options: SyncOptions = {},
): Promise<SyncRunResult> {
  const existing = inFlightSyncs.get(userId)
  if (existing) return existing
  const run = runSyncPages(userId, api, options).finally(() => {
    if (inFlightSyncs.get(userId) === run) inFlightSyncs.delete(userId)
  })
  inFlightSyncs.set(userId, run)
  return run
}

async function runSyncPages(
  userId: string,
  api: ApiClient,
  options: SyncOptions = {},
): Promise<SyncRunResult> {
  const limit = options.limit ?? SYNC_DEFAULT_LIMIT
  const maxPages = options.maxPages ?? 200
  const now = options.now ?? (() => new Date())
  const existing = await getSyncState(userId)
  let cursor = existing?.last_seq ?? 0
  let lastState: SyncStateRecord | undefined = existing ?? undefined
  let pages = 0

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const result = await api.sync(cursor, limit)
    if (!result.ok) {
      if (result.status === 401) {
        return { status: 'reauth_required', error: result.error, state: lastState, pages }
      }
      if (result.error.code === 'OFFLINE_READ_ONLY' || result.status === null) {
        return { status: 'offline_read_only', error: result.error, state: lastState, pages }
      }
      return { status: 'error', error: result.error, state: lastState, pages }
    }

    const syncedAt = now().toISOString()
    const state = await applySyncPageToCache(userId, result.data, syncedAt)
    lastState = state
    cursor = result.data.cursor
    pages += 1
    options.onPageApplied?.(state)
    if (!result.data.has_more) {
      broadcastUserEvent({ type: 'sync_complete', user_id: userId, cursor: state.last_seq, at: syncedAt })
      return { status: 'synced', state, pages }
    }
  }

  return {
    status: 'error',
    error: { code: 'SYNC_PAGE_LIMIT', message: 'Sync did not finish within the page limit. Try again.' },
    state: lastState,
    pages,
  }
}

/** Refreshes quota usage in sync_state after an acknowledged note mutation. */
export async function refreshCachedQuota(userId: string): Promise<SyncStateRecord | null> {
  const state = await getSyncState(userId)
  if (!state) return null
  const notes = await getCachedNotes(userId)
  const quota = quotaFromTotals(
    notes.length,
    notes.reduce((total, note) => total + computeNoteByteSize(note), 0),
  )
  return saveSyncState(userId, {
    last_seq: state.last_seq,
    latest_seq: state.latest_seq,
    last_synced_at: state.last_synced_at,
    quota_usage: { count: quota.noteCount, bytes: quota.bytes },
    is_complete: state.is_complete,
  })
}

export async function cacheAcknowledgedNotes(userId: string, notes: readonly Note[]): Promise<void> {
  if (notes.length > 0) await putCachedNotes(userId, notes)
  await refreshCachedQuota(userId)
}

export interface OfflineCacheView {
  snapshot: UserCacheSnapshot
  /** True only after a full snapshot or final incremental page was applied. */
  isComplete: boolean
  /** Offline new devices must explain that no cache exists rather than showing an empty account. */
  hasAnyCache: boolean
  message: 'offline_ready' | 'offline_cache_incomplete' | 'offline_no_cache'
}

export async function loadOfflineCache(userId: string): Promise<OfflineCacheView> {
  const snapshot = await readUserCache(userId)
  const hasAnyCache = snapshot.state !== null
  const isComplete = snapshot.state?.is_complete === true
  const message = !hasAnyCache ? 'offline_no_cache' : isComplete ? 'offline_ready' : 'offline_cache_incomplete'
  return { snapshot, isComplete, hasAnyCache, message }
}
