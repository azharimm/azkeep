/**
 * Worker bindings for AzKeep.
 *
 * `Env` comes from worker-configuration.d.ts, generated from wrangler.jsonc via
 * `bun run cf-typegen` (D1 `DB`, `APP_NAME`, `APP_URL`, `ENVIRONMENT`).
 * Secrets are optional here so Phase 0 can boot without OAuth credentials.
 */
export type AppEnv = Env & {
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
}

export type AppContext = {
  Bindings: AppEnv
}
