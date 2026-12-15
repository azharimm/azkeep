import serverEntry from '@tanstack/react-start/server-entry'
import { resolveDevEnv } from '#azkeep-dev-env'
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
      // TanStack Start's Bun dev runner calls fetch(request) without bindings;
      // production/preview/tests always pass an env with a D1 `DB` binding.
      const runtimeEnv = await resolveDevEnv(env)
      if (!runtimeEnv) throw new Error('Runtime bindings are unavailable.')
      const executionContext =
        ctx ?? ({ waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext)
      return app.fetch(request, runtimeEnv, executionContext)
    }
    return serverEntry.fetch(request)
  },
  scheduled,
} satisfies ExportedHandler<AppEnv>
