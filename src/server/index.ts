import { Hono } from 'hono'
import { secureHeaders } from 'hono/secure-headers'
import { API_ERROR_CODES, APP_NAME } from '@/shared/constants'
import type { AppContext } from './env'
import { ApiHttpError, errorJson } from './http'
import { accountRoutes } from './routes/account'
import { authRoutes } from './routes/auth'
import { dataRoutes } from './routes/data'
import { labelsRoutes } from './routes/labels'
import { notesRoutes } from './routes/notes'

/**
 * Hono API mounted at /api/* on the same Worker as the TanStack Start app.
 * Phase 3 exposes Google OIDC auth, session management, conditional notes CRUD,
 * labels, archive/trash lifecycle, incremental sync, versioned JSON export/import,
 * preferences, reauth-gated account deletion, and scheduled housekeeping.
 * Every response is no-store.
 */
export const app = new Hono<AppContext>().basePath('/api')

app.use('*', secureHeaders())
app.use('*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})

app.get('/health', (c) =>
  c.json(
    {
      ok: true,
      service: APP_NAME,
      phase: 4,
      time: new Date().toISOString(),
    },
    200,
    { 'Cache-Control': 'no-store' },
  ),
)

app.route('/auth', authRoutes)
app.route('/notes', notesRoutes)
app.route('/labels', labelsRoutes)
app.route('/account', accountRoutes)
app.route('/', dataRoutes)

app.notFound((c) => errorJson(c, 404, API_ERROR_CODES.NOT_FOUND, 'API route not found.'))

app.onError((error, c) => {
  if (error instanceof ApiHttpError) {
    return errorJson(c, error.status, error.code, error.message, error.details)
  }
  // Log only a fixed event and error class: request bodies, titles, queries, emails,
  // tokens, and raw SQL bound values must never reach logs.
  console.error(
    JSON.stringify({
      event: 'api.error.unhandled',
      name: error instanceof Error ? error.name : 'UnknownError',
    }),
  )
  return errorJson(c, 500, API_ERROR_CODES.INTERNAL_ERROR, 'Unexpected server error.')
})

export default app
