import { Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import { API_ERROR_CODES, APP_NAME } from '@/shared/constants'
import type { AppContext } from './env'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

function apiError(code: string, message: string) {
  return { ok: false as const, error: { code, message } }
}

/**
 * Hono API mounted at /api/* on the same Worker as the TanStack Start app.
 * Phase 0 only exposes a liveness endpoint; auth, notes, labels and sync routes
 * arrive in later phases behind the same entry point.
 */
export const app = new Hono<AppContext>().basePath('/api')

app.use('*', secureHeaders())

app.get('/health', (c) =>
  c.json(
    {
      ok: true,
      service: APP_NAME,
      phase: 0,
      time: new Date().toISOString(),
    },
    200,
    NO_STORE,
  ),
)

app.notFound((c) => c.json(apiError(API_ERROR_CODES.NOT_FOUND, 'API route not found.'), 404, NO_STORE))

app.onError((error, c) => {
  console.error('Unhandled API error:', error)
  return c.json(
    apiError(API_ERROR_CODES.INTERNAL_ERROR, 'Unexpected server error.'),
    500,
    NO_STORE,
  )
})

export default app
