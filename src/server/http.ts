import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { z } from 'zod'
import { API_ERROR_CODES, type ApiErrorCode } from '@/shared/constants'

export const NO_STORE = { 'Cache-Control': 'no-store' } as const

export class ApiHttpError extends Error {
  readonly status: ContentfulStatusCode
  readonly code: ApiErrorCode | string
  readonly details?: unknown

  constructor(status: ContentfulStatusCode, code: ApiErrorCode | string, message: string, details?: unknown) {
    super(message)
    this.name = 'ApiHttpError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export function apiErrorBody(code: string, message: string, details?: unknown) {
  return {
    ok: false as const,
    error: details === undefined ? { code, message } : { code, message, details },
  }
}

export function okJson<T>(c: Context, data: T, status: ContentfulStatusCode = 200) {
  return c.json({ ok: true as const, data }, status, NO_STORE)
}

export function errorJson(c: Context, status: ContentfulStatusCode, code: string, message: string, details?: unknown) {
  return c.json(apiErrorBody(code, message, details), status, NO_STORE)
}

export function validationError(message: string, details?: unknown): ApiHttpError {
  return new ApiHttpError(422, API_ERROR_CODES.VALIDATION_ERROR, message, details)
}

export async function parseJsonBody<S extends z.ZodType>(
  c: Context,
  schema: S,
): Promise<z.infer<S>> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw validationError('Request body must be valid JSON.')
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    throw validationError('Request body failed validation.', parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })))
  }
  return parsed.data
}
