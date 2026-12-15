import { describe, expect, test } from 'bun:test'
import {
  API_ERROR_CODES,
  BETA_LIMITS,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  LOCALES,
  NOTE_COLORS,
  NOTE_TYPES,
  OIDC_SCOPES,
  STORAGE_PREFIX,
  SYNC_STATUSES,
  THEMES,
  TRASH_RETENTION_DAYS,
} from '@/shared/constants'

describe('approved product contracts', () => {
  test('beta limits match the approved PRD revision', () => {
    expect(BETA_LIMITS).toEqual({
      maxNotesPerAccount: 2_000,
      maxAccountBytes: 20 * 1024 * 1024,
      maxTitleChars: 200,
      maxBodyChars: 50_000,
      maxChecklistItems: 200,
      maxChecklistItemChars: 1_000,
      maxLabelsPerNote: 20,
      maxLabelsPerAccount: 100,
      maxLabelNameChars: 60,
    })
    expect(BETA_LIMITS.maxAccountBytes).toBe(20_971_520)
  })

  test('enumerations and constants stay explicit', () => {
    expect(LOCALES).toEqual(['en', 'id'])
    expect(THEMES).toEqual(['light', 'dark', 'system'])
    expect(NOTE_TYPES).toEqual(['text', 'checklist'])
    expect(NOTE_COLORS).toEqual(['default', 'sand', 'sage', 'sky', 'lavender', 'rose'])
    expect(OIDC_SCOPES).toEqual(['openid', 'email', 'profile'])
    expect(EXPORT_FORMAT).toBe('azkeep-export')
    expect(EXPORT_VERSION).toBe(1)
    expect(STORAGE_PREFIX).toBe('azkeep')
    expect(TRASH_RETENTION_DAYS).toBe(30)
    expect(SYNC_STATUSES).toContain('offline_read_only')
    expect(API_ERROR_CODES.NOT_FOUND).toBe('NOT_FOUND')
  })
})
