/**
 * Bun-only dev bindings for `bun run dev` (Vite SSR without the Cloudflare dev
 * transport). Creates a local SQLite-backed D1 binding under `.wrangler/` and
 * reads Google OAuth credentials from `.dev.vars` / the process environment.
 * This module is never part of the Cloudflare build; `#azkeep-dev-env` maps to
 * the safe stub there.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { applyMigrations, createBunSqliteD1, type BunSqliteDatabase } from '../../scripts/bun-d1'
import type { AppEnv } from './env'

let cached: { db: BunSqliteDatabase; env: AppEnv } | null = null

function parseVarsFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {}
  const vars: Record<string, string> = {}
  for (const rawLine of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const index = line.indexOf('=')
    if (index <= 0) continue
    const key = line.slice(0, index).trim()
    let value = line.slice(index + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (key) vars[key] = value
  }
  return vars
}

function buildDevEnv(): { db: BunSqliteDatabase; env: AppEnv } {
  const root = process.cwd()
  const fileVars = parseVarsFile(path.join(root, '.dev.vars'))
  const pick = (key: string): string | undefined => {
    const processValue = process.env[key]
    if (processValue !== undefined && processValue !== '') return processValue
    const fileValue = fileVars[key]
    return fileValue === undefined || fileValue === '' ? undefined : fileValue
  }

  const dbPath = pick('AZKEEP_DEV_DB') ?? path.join(root, '.wrangler', 'azkeep-dev.sqlite')
  if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = createBunSqliteD1(dbPath)
  applyMigrations(db, path.join(root, 'migrations'))

  const env = {
    DB: db as unknown as D1Database,
    APP_NAME: pick('APP_NAME') ?? 'AzKeep',
    APP_URL: pick('APP_URL') ?? 'http://localhost:3000',
    ENVIRONMENT: pick('ENVIRONMENT') ?? 'development',
    ...(pick('GOOGLE_CLIENT_ID') ? { GOOGLE_CLIENT_ID: pick('GOOGLE_CLIENT_ID') } : {}),
    ...(pick('GOOGLE_CLIENT_SECRET') ? { GOOGLE_CLIENT_SECRET: pick('GOOGLE_CLIENT_SECRET') } : {}),
    ...(pick('AUTH_COOKIE_SECRET') ? { AUTH_COOKIE_SECRET: pick('AUTH_COOKIE_SECRET') } : {}),
    ...(pick('OIDC_ISSUER') ? { OIDC_ISSUER: pick('OIDC_ISSUER') } : {}),
    ...(pick('OIDC_AUTH_ENDPOINT') ? { OIDC_AUTH_ENDPOINT: pick('OIDC_AUTH_ENDPOINT') } : {}),
    ...(pick('OIDC_TOKEN_ENDPOINT') ? { OIDC_TOKEN_ENDPOINT: pick('OIDC_TOKEN_ENDPOINT') } : {}),
    ...(pick('OIDC_JWKS_ENDPOINT') ? { OIDC_JWKS_ENDPOINT: pick('OIDC_JWKS_ENDPOINT') } : {}),
  } as unknown as AppEnv
  return { db, env }
}

export async function resolveDevEnv(env: AppEnv | undefined): Promise<AppEnv | undefined> {
  if (env && (env as { DB?: unknown }).DB) return env
  if (!cached) cached = buildDevEnv()
  return cached.env
}
