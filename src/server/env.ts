/**
 * Worker bindings for AzKeep.
 *
 * `Env` comes from worker-configuration.d.ts, generated from wrangler.jsonc via
 * `bun run cf-typegen` (D1 `DB`, `APP_NAME`, `APP_URL`, `ENVIRONMENT`).
 * OAuth credentials are secrets; optional OIDC endpoint overrides exist only
 * for local/test mock identity providers and are never needed in production.
 */
export type AppEnv = Env & {
  /** Comma-separated extra HTTPS origins that may complete OAuth on their own host (e.g. the workers.dev alias). */
  ALLOWED_ORIGINS?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  AUTH_COOKIE_SECRET?: string
  OIDC_ISSUER?: string
  OIDC_AUTH_ENDPOINT?: string
  OIDC_TOKEN_ENDPOINT?: string
  OIDC_JWKS_ENDPOINT?: string
}

export type AppContext = {
  Bindings: AppEnv
  Variables: {
    user: import('./auth/session').SessionUser
    session: import('./auth/session').SessionRecord
  }
}
