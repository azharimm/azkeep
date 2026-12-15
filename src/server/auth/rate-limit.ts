import type { Context, MiddlewareHandler } from 'hono'
import { API_ERROR_CODES } from '@/shared/constants'
import type { AppContext } from '../env'
import { errorJson } from '../http'
import { sha256Hex } from './crypto'

export const AUTH_RATE_WINDOW_MS = 10 * 60 * 1000
export const AUTH_RATE_LIMITS = {
  start: 30,
  callback: 60,
  logout: 30,
} as const

export function getClientIp(request: Request): string {
  const direct = request.headers.get('cf-connecting-ip')
  if (direct?.trim()) return direct.trim()
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  return 'local'
}

export async function consumeRateLimit(
  db: D1Database,
  route: string,
  ip: string,
  limit: number,
  nowMs = Date.now(),
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const key = await sha256Hex(`${route}|${ip}`)
  const nowIso = new Date(nowMs).toISOString()
  const nextResetIso = new Date(nowMs + AUTH_RATE_WINDOW_MS).toISOString()
  const row = await db
    .prepare(
      `INSERT INTO auth_rate_limits (key, count, reset_at)
       VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN auth_rate_limits.reset_at <= ? THEN 1 ELSE auth_rate_limits.count + 1 END,
         reset_at = CASE WHEN auth_rate_limits.reset_at <= ? THEN ? ELSE auth_rate_limits.reset_at END
       RETURNING count, reset_at`,
    )
    .bind(key, nextResetIso, nowIso, nowIso, nextResetIso)
    .first<{ count: number; reset_at: string }>()

  const count = Number(row?.count ?? limit + 1)
  const resetAt = row?.reset_at ? Date.parse(row.reset_at) : nowMs + AUTH_RATE_WINDOW_MS
  if (count <= limit) return { allowed: true, retryAfterSeconds: 0 }
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((resetAt - nowMs) / 1000)) }
}

/** Hono middleware for fixed-window auth throttling. No raw IPs or emails are stored. */
export function authRateLimit(route: keyof typeof AUTH_RATE_LIMITS): MiddlewareHandler<AppContext> {
  return async (c: Context<AppContext>, next) => {
    const env = c.env
    if (!env.DB) {
      return errorJson(c, 500, API_ERROR_CODES.INTERNAL_ERROR, 'Database binding is not available.')
    }
    const ip = getClientIp(c.req.raw)
    const result = await consumeRateLimit(env.DB, route, ip, AUTH_RATE_LIMITS[route])
    if (!result.allowed) {
      c.header('Retry-After', String(result.retryAfterSeconds))
      return errorJson(
        c,
        429,
        API_ERROR_CODES.RATE_LIMITED,
        'Too many authentication attempts. Please wait a moment and try again.',
      )
    }
    await next()
  }
}
