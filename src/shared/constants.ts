/**
 * Shared product contracts used identically by the browser and the Worker.
 * Change a limit here once; client and server validation both pick it up.
 */

export const APP_NAME = 'AzKeep'
export const APP_TAGLINE = 'Write now, find it later.'
export const STORAGE_PREFIX = 'azkeep'
export const EXPORT_FORMAT = 'azkeep-export'
export const EXPORT_VERSION = 1

export const LOCALES = ['en', 'id'] as const
export type Locale = (typeof LOCALES)[number]
export const DEFAULT_LOCALE: Locale = 'en'

export const THEMES = ['light', 'dark', 'system'] as const
export type ThemePreference = (typeof THEMES)[number]
export const DEFAULT_THEME: ThemePreference = 'system'

export const NOTE_TYPES = ['text', 'checklist'] as const
export type NoteType = (typeof NOTE_TYPES)[number]

export const NOTE_COLORS = ['default', 'sand', 'sage', 'sky', 'lavender', 'rose'] as const
export type NoteColor = (typeof NOTE_COLORS)[number]

export const SYNC_STATUSES = [
  'saving',
  'synced',
  'offline_read_only',
  'reauth_required',
  'save_failed_draft_saved',
  'save_failed',
  'conflict_saved',
  'syncing',
] as const
export type SyncStatus = (typeof SYNC_STATUSES)[number]

export const OIDC_SCOPES = ['openid', 'email', 'profile'] as const

/** Approved beta limits (PRD revision 2026-12-14). Client and server must match. */
export const BETA_LIMITS = {
  maxNotesPerAccount: 2_000,
  maxAccountBytes: 20 * 1024 * 1024,
  maxTitleChars: 200,
  maxBodyChars: 50_000,
  maxChecklistItems: 200,
  maxChecklistItemChars: 1_000,
  maxLabelsPerNote: 20,
  maxLabelsPerAccount: 100,
  maxLabelNameChars: 60,
} as const

export const TRASH_RETENTION_DAYS = 30
export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000
export const TOMBSTONE_RETENTION_DAYS = 30
export const SESSION_TTL_DAYS = 30
export const REAUTH_WINDOW_MS = 5 * 60 * 1000
export const ACCOUNT_PURGE_WINDOW_MS = 24 * 60 * 60 * 1000
export const OPERATION_LEDGER_TTL_DAYS = 30
export const AUTH_STATE_TTL_MS = 10 * 60 * 1000

export const SESSION_COOKIE_NAME = 'azkeep_session'
export const CSRF_COOKIE_NAME = 'azkeep_csrf'
export const OAUTH_COOKIE_NAME = 'azkeep_oauth'
export const CSRF_HEADER_NAME = 'x-csrf-token'

export const SYNC_DEFAULT_LIMIT = 200
export const SYNC_MAX_LIMIT = 500

export const API_ERROR_CODES = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  REAUTH_REQUIRED: 'REAUTH_REQUIRED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  RATE_LIMITED: 'RATE_LIMITED',
  AUTH_NOT_CONFIGURED: 'AUTH_NOT_CONFIGURED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const

/** Client-only error codes (never returned by the server). */
export const CLIENT_ERROR_CODES = {
  OFFLINE_READ_ONLY: 'OFFLINE_READ_ONLY',
  NETWORK: 'NETWORK',
  TIMEOUT: 'TIMEOUT',
  LOCAL_STORAGE_FAILED: 'LOCAL_STORAGE_FAILED',
} as const
export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES]
