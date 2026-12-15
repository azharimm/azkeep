import { API_ERROR_CODES, CLIENT_ERROR_CODES } from '@/shared/constants'
import type { TranslationKey } from './i18n'

const ERROR_KEY_BY_CODE: Record<string, TranslationKey> = {
  [API_ERROR_CODES.AUTH_NOT_CONFIGURED]: 'error.authNotConfigured',
  [API_ERROR_CODES.UNAUTHORIZED]: 'error.unauthorized',
  [API_ERROR_CODES.REAUTH_REQUIRED]: 'error.unauthorized',
  [API_ERROR_CODES.CONFLICT]: 'error.conflict',
  [API_ERROR_CODES.NOT_FOUND]: 'error.notFound',
  [API_ERROR_CODES.VALIDATION_ERROR]: 'error.validation',
  [API_ERROR_CODES.RATE_LIMITED]: 'error.rateLimited',
  [CLIENT_ERROR_CODES.OFFLINE_READ_ONLY]: 'error.offline',
  [CLIENT_ERROR_CODES.NETWORK]: 'error.network',
  [CLIENT_ERROR_CODES.TIMEOUT]: 'error.network',
  [CLIENT_ERROR_CODES.LOCAL_STORAGE_FAILED]: 'error.generic',
}

/** Maps a structured API/client error code to a translated, user-facing message key. */
export function apiErrorKey(code: string | null | undefined): TranslationKey {
  if (!code) return 'error.generic'
  return ERROR_KEY_BY_CODE[code] ?? 'error.generic'
}
