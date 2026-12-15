import { describe, expect, test } from 'bun:test'
import { API_ERROR_CODES, CLIENT_ERROR_CODES } from '@/shared/constants'
import { apiErrorKey } from '@/client/lib/errors'
import { deriveWorkspaceSyncStatus, type WorkspaceStatusInput } from '@/client/lib/status'

const CLEAN: WorkspaceStatusInput = {
  reauthRequired: false,
  isOffline: false,
  syncing: false,
  draftsCount: 0,
  unresolvedConflicts: 0,
  quotaReached: false,
  syncError: false,
}

describe('workspace status pill priority', () => {
  test('returns synced when nothing needs attention', () => {
    expect(deriveWorkspaceSyncStatus(CLEAN)).toBe('synced')
  })

  test('reauth outranks offline, sync, drafts, conflicts, quota, and errors', () => {
    expect(
      deriveWorkspaceSyncStatus({
        ...CLEAN,
        reauthRequired: true,
        isOffline: true,
        syncing: true,
        syncError: true,
        draftsCount: 2,
        unresolvedConflicts: 3,
        quotaReached: true,
      }),
    ).toBe('reauth_required')
  })

  test('offline outranks syncing and conflict, but not reauth', () => {
    expect(
      deriveWorkspaceSyncStatus({
        ...CLEAN,
        isOffline: true,
        syncing: true,
        draftsCount: 1,
        unresolvedConflicts: 1,
        quotaReached: true,
        syncError: true,
      }),
    ).toBe('offline_read_only')
  })

  test('syncing outranks error and draft states while a request is in flight', () => {
    expect(
      deriveWorkspaceSyncStatus({
        ...CLEAN,
        syncing: true,
        syncError: true,
        draftsCount: 1,
        unresolvedConflicts: 1,
      }),
    ).toBe('syncing')
  })

  test('sync error outranks saved recovery drafts', () => {
    expect(
      deriveWorkspaceSyncStatus({
        ...CLEAN,
        syncError: true,
        draftsCount: 1,
        unresolvedConflicts: 1,
        quotaReached: true,
      }),
    ).toBe('sync_error')
  })

  test('saved draft outranks conflict and quota, conflict outranks quota', () => {
    expect(
      deriveWorkspaceSyncStatus({
        ...CLEAN,
        draftsCount: 1,
        unresolvedConflicts: 1,
        quotaReached: true,
      }),
    ).toBe('save_failed_draft_saved')
    expect(
      deriveWorkspaceSyncStatus({
        ...CLEAN,
        unresolvedConflicts: 1,
        quotaReached: true,
      }),
    ).toBe('conflict_saved')
    expect(deriveWorkspaceSyncStatus({ ...CLEAN, quotaReached: true })).toBe('quota_reached')
  })
})

describe('apiErrorKey mapping', () => {
  test('maps structured API and client codes to translation keys with generic fallback', () => {
    expect(apiErrorKey(API_ERROR_CODES.AUTH_NOT_CONFIGURED)).toBe('error.authNotConfigured')
    expect(apiErrorKey(API_ERROR_CODES.UNAUTHORIZED)).toBe('error.unauthorized')
    expect(apiErrorKey(API_ERROR_CODES.REAUTH_REQUIRED)).toBe('error.unauthorized')
    expect(apiErrorKey(API_ERROR_CODES.CONFLICT)).toBe('error.conflict')
    expect(apiErrorKey(API_ERROR_CODES.NOT_FOUND)).toBe('error.notFound')
    expect(apiErrorKey(API_ERROR_CODES.VALIDATION_ERROR)).toBe('error.validation')
    expect(apiErrorKey(API_ERROR_CODES.RATE_LIMITED)).toBe('error.rateLimited')
    expect(apiErrorKey(CLIENT_ERROR_CODES.OFFLINE_READ_ONLY)).toBe('error.offline')
    expect(apiErrorKey(CLIENT_ERROR_CODES.NETWORK)).toBe('error.network')
    expect(apiErrorKey(CLIENT_ERROR_CODES.TIMEOUT)).toBe('error.network')
    expect(apiErrorKey(CLIENT_ERROR_CODES.LOCAL_STORAGE_FAILED)).toBe('error.generic')
    expect(apiErrorKey(null)).toBe('error.generic')
    expect(apiErrorKey('SOMETHING_NEW')).toBe('error.generic')
  })
})
