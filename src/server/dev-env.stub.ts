import type { AppEnv } from './env'

/**
 * Production/Cloudflare/Test stub: runtime bindings are always supplied by the
 * Worker or the test harness. Bun dev resolves `#azkeep-dev-env` to
 * `dev-env.bun.ts` via Vite's alias instead of this file.
 */
export async function resolveDevEnv(env: AppEnv | undefined): Promise<AppEnv | undefined> {
  return env
}
