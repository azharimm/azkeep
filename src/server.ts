import serverEntry from '@tanstack/react-start/server-entry'
import type { AppEnv } from '@/server/env'
import { app } from '@/server/index'
import { scheduled } from '@/server/scheduled'

/**
 * Cloudflare Worker entry.
 *
 * - `/api` and `/api/*` are handled by Hono.
 * - Everything else (SSR shell, static assets via the Vite plugin) is delegated
 *   to TanStack Start's server entry.
 * - `scheduled` is the daily Cron trigger stub.
 */
export default {
  async fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url)
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return app.fetch(request, env, ctx)
    }
    return serverEntry.fetch(request)
  },
  scheduled,
} satisfies ExportedHandler<AppEnv>
