import type { Context, MiddlewareHandler } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import {
  API_ERROR_CODES,
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
  SESSION_COOKIE_NAME,
  SESSION_TTL_DAYS,
} from '@/shared/constants'
import type { UserProfile } from '@/shared/schemas'
import type { UserRow } from '../db/data'
import { userRowToProfile } from '../db/data'
import type { AppContext, AppEnv } from '../env'
import { errorJson } from '../http'
import { randomToken, sha256Hex, timingSafeEqual } from './crypto'

export const SESSION_TTL_SECONDS = SESSION_TTL_DAYS * 24 * 60 * 60

export interface SessionRecord {
  idHash: string
  userId: string
  expiresAt: string
  reauthAt: string | null
  csrfToken: string
}

export type SessionUser = UserProfile

export interface SessionLookup {
  session: SessionRecord
  userRow: UserRow
}

function baseCookieOptions() {
  return {
    secure: true,
    sameSite: 'Lax' as const,
    path: '/',
  }
}

export function setSessionCookies(c: Context, token: string, csrfToken: string): void {
  setCookie(c, SESSION_COOKIE_NAME, token, {
    ...baseCookieOptions(),
    httpOnly: true,
    maxAge: SESSION_TTL_SECONDS,
  })
  setCookie(c, CSRF_COOKIE_NAME, csrfToken, {
    ...baseCookieOptions(),
    httpOnly: false,
    maxAge: SESSION_TTL_SECONDS,
  })
}

export function clearSessionCookies(c: Context): void {
  setCookie(c, SESSION_COOKIE_NAME, '', { ...baseCookieOptions(), httpOnly: true, maxAge: 0 })
  setCookie(c, CSRF_COOKIE_NAME, '', { ...baseCookieOptions(), httpOnly: false, maxAge: 0 })
}

export async function createSession(
  db: D1Database,
  userId: string,
  now = new Date(),
): Promise<{ token: string; session: SessionRecord }> {
  const token = randomToken(32)
  const csrfToken = randomToken(32)
  const idHash = await sha256Hex(token)
  const nowIso = now.toISOString()
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString()

  await db
    .prepare(
      `INSERT INTO sessions (id_hash, user_id, expires_at, reauth_at, csrf_token, created_at, last_seen_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?)`,
    )
    .bind(idHash, userId, expiresAt, csrfToken, nowIso, nowIso)
    .run()

  return {
    token,
    session: { idHash, userId, expiresAt, reauthAt: null, csrfToken },
  }
}

export async function lookupSession(
  db: D1Database,
  token: string,
  now = new Date(),
): Promise<SessionLookup | null> {
  const idHash = await sha256Hex(token)
  const sessionRow = await db
    .prepare('SELECT * FROM sessions WHERE id_hash = ?')
    .bind(idHash)
    .first<{
      id_hash: string
      user_id: string
      expires_at: string
      reauth_at: string | null
      csrf_token: string
      created_at: string
      last_seen_at: string
    }>()
  if (!sessionRow) return null
  if (Date.parse(sessionRow.expires_at) <= now.getTime()) return null

  const userRow = await db.prepare('SELECT * FROM users WHERE id = ?').bind(sessionRow.user_id).first<UserRow>()
  if (!userRow || userRow.deleted_at) return null

  return {
    session: {
      idHash: sessionRow.id_hash,
      userId: sessionRow.user_id,
      expiresAt: sessionRow.expires_at,
      reauthAt: sessionRow.reauth_at,
      csrfToken: sessionRow.csrf_token,
    },
    userRow,
  }
}

export async function revokeSessionByToken(db: D1Database, token: string): Promise<void> {
  const idHash = await sha256Hex(token)
  await db.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(idHash).run()
}

export async function revokeSessionByHash(db: D1Database, idHash: string): Promise<void> {
  await db.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(idHash).run()
}

/** Sets reauth_at on the current session after a fresh Google verification. */
export async function markSessionReauthenticated(
  db: D1Database,
  idHash: string,
  now = new Date(),
): Promise<void> {
  await db
    .prepare('UPDATE sessions SET reauth_at = ?, last_seen_at = ? WHERE id_hash = ?')
    .bind(now.toISOString(), now.toISOString(), idHash)
    .run()
}

export function getRequestOrigin(c: Context): string {
  return new URL(c.req.url).origin
}

function normalizeOrigin(value: string | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  try {
    return new URL(trimmed).origin
  } catch {
    return null
  }
}

function configuredAppOrigin(env: AppEnv): string | null {
  return normalizeOrigin(env.APP_URL)
}

/** APP_URL plus explicitly allowed aliases (for example the workers.dev hostname). */
function configuredAppOrigins(env: AppEnv): Set<string> {
  const origins = new Set<string>()
  const configured = configuredAppOrigin(env)
  if (configured) origins.add(configured)
  for (const raw of (env.ALLOWED_ORIGINS ?? '').split(',')) {
    const origin = normalizeOrigin(raw)
    if (origin) origins.add(origin)
  }
  return origins
}

/**
 * Production uses the request origin when it is APP_URL or an explicit alias,
 * so OAuth starts and finishes on the custom domain (or alias) the visitor is
 * already using. Unknown hosts fall back to the canonical APP_URL. Local
 * dev/test always uses the incoming request origin.
 */
export function getAppOrigin(c: Context): string {
  const env = c.env
  const requestOrigin = getRequestOrigin(c)
  if (env.ENVIRONMENT === 'production') {
    const configured = configuredAppOrigin(env)
    if (!configured) return requestOrigin
    return configuredAppOrigins(env).has(requestOrigin) ? requestOrigin : configured
  }
  return requestOrigin
}

export function getOAuthRedirectUri(c: Context): string {
  return new URL('/api/auth/callback', getAppOrigin(c)).toString()
}

export const requireSession: MiddlewareHandler<AppContext> = async (c, next) => {
  const env = c.env
  if (!env?.DB) {
    return errorJson(c, 500, API_ERROR_CODES.INTERNAL_ERROR, 'Database binding is not available.')
  }
  const token = getCookie(c, SESSION_COOKIE_NAME)
  if (!token) {
    return errorJson(c, 401, API_ERROR_CODES.UNAUTHORIZED, 'Sign in is required.')
  }
  const lookup = await lookupSession(env.DB, token)
  if (!lookup) {
    clearSessionCookies(c)
    return errorJson(c, 401, API_ERROR_CODES.UNAUTHORIZED, 'Your session has expired. Please sign in again.')
  }
  c.set('user', userRowToProfile(lookup.userRow))
  c.set('session', lookup.session)
  await next()
}

/** Requires a session-bound CSRF header plus same-origin metadata for every mutating API call. */
export const csrfProtect: MiddlewareHandler<AppContext> = async (c, next) => {
  const method = c.req.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    await next()
    return
  }
  const session = c.get('session')
  const provided = c.req.header(CSRF_HEADER_NAME) ?? ''
  if (!session || !provided || !(await timingSafeEqual(provided, session.csrfToken))) {
    return errorJson(c, 403, API_ERROR_CODES.FORBIDDEN, 'CSRF token is missing or invalid.')
  }

  const origin = c.req.header('origin')
  if (origin) {
    let originValue: string | null
    try {
      originValue = new URL(origin).origin
    } catch {
      originValue = null
    }
    const allowed = new Set([getRequestOrigin(c), ...configuredAppOrigins(c.env)])
    if (!originValue || !allowed.has(originValue)) {
      return errorJson(c, 403, API_ERROR_CODES.FORBIDDEN, 'Request origin is not allowed.')
    }
  }

  if (c.req.header('sec-fetch-site') === 'cross-site') {
    return errorJson(c, 403, API_ERROR_CODES.FORBIDDEN, 'Cross-site mutations are not allowed.')
  }

  await next()
}
