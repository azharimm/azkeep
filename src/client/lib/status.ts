import type { SyncStatus } from '@/shared/constants'

export type UiSyncStatus = SyncStatus | 'sync_error' | 'quota_reached'

export interface WorkspaceStatusInput {
  reauthRequired: boolean
  isOffline: boolean
  syncing: boolean
  draftsCount: number
  unresolvedConflicts: number
  quotaReached: boolean
  syncError: boolean
}

/**
 * Single source of truth for the workspace status pill. Priority reflects what
 * the user must act on first: expired session, offline lock, in-flight sync,
 * secured recovery draft, preserved conflict, beta quota, then generic error.
 */
export function deriveWorkspaceSyncStatus(input: WorkspaceStatusInput): UiSyncStatus {
  if (input.reauthRequired) return 'reauth_required'
  if (input.isOffline) return 'offline_read_only'
  if (input.syncing) return 'syncing'
  if (input.syncError) return 'sync_error'
  if (input.draftsCount > 0) return 'save_failed_draft_saved'
  if (input.unresolvedConflicts > 0) return 'conflict_saved'
  if (input.quotaReached) return 'quota_reached'
  return 'synced'
}
