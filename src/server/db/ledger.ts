import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { okJson } from '../http'

/** Returns the stored idempotent result with 200 for retries, or the fresh result with its original status. */
export function respondLedgerResult<T>(
  c: Context,
  result: { data: T; replayed: boolean },
  freshStatus: ContentfulStatusCode = 200,
) {
  return okJson(c, result.data, result.replayed ? 200 : freshStatus)
}
