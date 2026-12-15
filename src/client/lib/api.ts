/**
 * Browser API client. All requests are same-origin credentialed fetches with
 * no-store caching; mutating calls attach the session-bound CSRF header.
 * Network and timeout failures are returned as structured results so the
 * autosave controller can secure recovery drafts without throwing.
 */
import {
  API_ERROR_CODES,
  CLIENT_ERROR_CODES,
  SYNC_DEFAULT_LIMIT,
} from '@/shared/constants'
import type { AccountQuota } from '@/shared/quota'
import type {
  AccountDeleteResult,
  ExportEnvelope,
  ImportCommitResult,
  ImportPreview,
  Label,
  LabelCreateInput,
  LabelRenameInput,
  Note,
  NoteCreateInput,
  NoteMutationMeta,
  NoteUpdateInput,
  NoteUpdateResponse,
  ReauthStatus,
  SyncResponse,
  UserProfile,
} from '@/shared/schemas'

export interface ApiError {
  code: string
  message: string
  details?: unknown
}

export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number | null; error: ApiError }

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface ApiClientOptions {
  fetchImpl?: FetchLike
  getCsrfToken?: () => string | undefined
  isOnline?: () => boolean
  timeoutMs?: number
}

interface RequestOptions {
  method?: string
  body?: unknown
  csrfToken?: string
  timeoutMs?: number
  /** Login/health probes still work before the browser reports online. */
  requireOnline?: boolean
}

const DEFAULT_TIMEOUT_MS = 15_000

function defaultCsrfToken(): string | undefined {
  if (typeof document === 'undefined') return undefined
  const match = document.cookie.match(/(?:^|;\s*)azkeep_csrf=([^;]+)/)
  return match?.[1] ? decodeURIComponent(match[1]) : undefined
}

function defaultIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true
  return navigator.onLine !== false
}

function networkError(code: string, message: string): ApiResult<never> {
  return { ok: false, status: null, error: { code, message } }
}

export class ApiClient {
  private readonly fetchImpl: FetchLike
  private readonly getCsrfToken: () => string | undefined
  private readonly onlineProvider: () => boolean
  private readonly defaultTimeoutMs: number

  constructor(options: ApiClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
    this.getCsrfToken = options.getCsrfToken ?? defaultCsrfToken
    this.onlineProvider = options.isOnline ?? defaultIsOnline
    this.defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  isOnline(): boolean {
    return this.onlineProvider()
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<ApiResult<T>> {
    const method = (options.method ?? 'GET').toUpperCase()
    if (options.requireOnline !== false && !this.isOnline()) {
      return networkError(
        CLIENT_ERROR_CODES.OFFLINE_READ_ONLY,
        'You are offline. AzKeep is read-only until the connection returns.',
      )
    }

    const headers: Record<string, string> = { Accept: 'application/json' }
    if (options.body !== undefined) headers['Content-Type'] = 'application/json'
    if (method !== 'GET' && method !== 'HEAD') {
      const csrf = options.csrfToken ?? this.getCsrfToken()
      if (csrf) headers['X-CSRF-Token'] = csrf
    }

    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs
    const controller = new AbortController()
    let timedOut = false
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            controller.abort()
          }, timeoutMs)
        : null

    let response: Response
    try {
      response = await this.fetchImpl(path, {
        method,
        headers,
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      })
    } catch {
      if (timedOut) {
        return networkError(CLIENT_ERROR_CODES.TIMEOUT, 'The server took too long to respond. Your draft is kept locally.')
      }
      return networkError(CLIENT_ERROR_CODES.NETWORK, 'The network request failed. Check your connection and try again.')
    } finally {
      if (timer !== null) clearTimeout(timer)
    }

    let raw: unknown = null
    const text = await response.text().catch(() => '')
    if (text) {
      try {
        raw = JSON.parse(text)
      } catch {
        return {
          ok: false,
          status: response.status,
          error: {
            code: API_ERROR_CODES.INTERNAL_ERROR,
            message: 'The server returned an unexpected response.',
          },
        }
      }
    }

    if (raw && typeof raw === 'object') {
      const envelope = raw as { ok?: unknown; data?: unknown; error?: unknown }
      if (response.ok && envelope.ok === true) {
        return { ok: true, status: response.status, data: envelope.data as T }
      }
      if (envelope.error && typeof envelope.error === 'object') {
        const error = envelope.error as Partial<ApiError>
        return {
          ok: false,
          status: response.status,
          error: {
            code: typeof error.code === 'string' ? error.code : API_ERROR_CODES.INTERNAL_ERROR,
            message: typeof error.message === 'string' ? error.message : 'Request failed.',
            ...(error.details !== undefined ? { details: error.details } : {}),
          },
        }
      }
    }

    return {
      ok: false,
      status: response.status,
      error: {
        code: response.status === 401 ? API_ERROR_CODES.UNAUTHORIZED : API_ERROR_CODES.INTERNAL_ERROR,
        message: response.ok ? 'The server returned an unexpected response.' : 'Request failed.',
      },
    }
  }

  getMe(): Promise<ApiResult<{ user: UserProfile; quota: AccountQuota }>> {
    return this.request('/api/auth/me')
  }

  logout(): Promise<ApiResult<{ logged_out: true }>> {
    return this.request('/api/auth/logout', { method: 'POST', body: {} })
  }

  updatePreferences(prefs: { lang?: UserProfile['lang']; theme?: UserProfile['theme'] }): Promise<ApiResult<{ user: UserProfile }>> {
    return this.request('/api/account/preferences', { method: 'PATCH', body: prefs })
  }

  sync(cursor = 0, limit = SYNC_DEFAULT_LIMIT): Promise<ApiResult<SyncResponse>> {
    return this.request(`/api/notes/sync?cursor=${encodeURIComponent(String(cursor))}&limit=${encodeURIComponent(String(limit))}`)
  }

  getNote(noteId: string): Promise<ApiResult<{ note: Note }>> {
    return this.request(`/api/notes/${encodeURIComponent(noteId)}`)
  }

  createNote(input: NoteCreateInput): Promise<ApiResult<{ note: Note }>> {
    return this.request('/api/notes', { method: 'POST', body: input })
  }

  updateNote(noteId: string, input: NoteUpdateInput): Promise<ApiResult<NoteUpdateResponse>> {
    return this.request(`/api/notes/${encodeURIComponent(noteId)}`, { method: 'PATCH', body: input })
  }

  mutateNoteLifecycle(
    noteId: string,
    action: 'archive' | 'unarchive' | 'trash' | 'restore',
    meta: NoteMutationMeta,
  ): Promise<ApiResult<{ note: Note }>> {
    return this.request(`/api/notes/${encodeURIComponent(noteId)}/${action}`, { method: 'POST', body: meta })
  }

  deleteNote(noteId: string, meta: NoteMutationMeta): Promise<ApiResult<{ deleted: true; id: string }>> {
    return this.request(`/api/notes/${encodeURIComponent(noteId)}`, { method: 'DELETE', body: meta })
  }

  listLabels(): Promise<ApiResult<{ labels: Label[] }>> {
    return this.request('/api/labels')
  }

  createLabel(input: LabelCreateInput): Promise<ApiResult<{ label: Label }>> {
    return this.request('/api/labels', { method: 'POST', body: input })
  }

  renameLabel(labelId: string, input: LabelRenameInput): Promise<ApiResult<{ label: Label }>> {
    return this.request(`/api/labels/${encodeURIComponent(labelId)}`, { method: 'PATCH', body: input })
  }

  deleteLabel(labelId: string, input: { operation_id: string }): Promise<ApiResult<{ deleted: true; id: string }>> {
    return this.request(`/api/labels/${encodeURIComponent(labelId)}`, { method: 'DELETE', body: input })
  }

  exportData(): Promise<ApiResult<{ export: ExportEnvelope }>> {
    return this.request('/api/export')
  }

  importPreview(payload: ExportEnvelope): Promise<ApiResult<ImportPreview>> {
    return this.request('/api/import/preview', { method: 'POST', body: { payload } })
  }

  importCommit(operationId: string, payload: ExportEnvelope): Promise<ApiResult<ImportCommitResult>> {
    return this.request('/api/import/commit', {
      method: 'POST',
      body: { operation_id: operationId, payload },
    })
  }

  getReauthStatus(): Promise<ApiResult<ReauthStatus>> {
    return this.request('/api/auth/reauth/status')
  }

  deleteAccount(confirmation: 'DELETE'): Promise<ApiResult<AccountDeleteResult>> {
    return this.request('/api/account/delete', { method: 'POST', body: { confirmation } })
  }
}

export function isUnauthorizedResult(result: ApiResult<unknown>): boolean {
  return (
    !result.ok &&
    (result.status === 401 ||
      result.error.code === API_ERROR_CODES.UNAUTHORIZED ||
      result.error.code === API_ERROR_CODES.REAUTH_REQUIRED)
  )
}
