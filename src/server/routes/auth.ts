import { generateCodeVerifier, generateState } from 'arctic'
import { Hono, type Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import {
  API_ERROR_CODES,
  AUTH_STATE_TTL_MS,
  OAUTH_COOKIE_NAME,
  REAUTH_WINDOW_MS,
  SESSION_COOKIE_NAME,
} from '@/shared/constants'
import { getAccountQuota } from '../db/data'
import { findOrCreateUserByIdentity } from '../db/users'
import {
  decodeSignedPayload,
  encodeSignedPayload,
  randomToken,
  timingSafeEqual,
} from '../auth/crypto'
import {
  createAuthorizationUrl,
  exchangeCodeForIdToken,
  resolveOidcConfig,
  verifyIdToken,
  type OidcConfig,
} from '../auth/oidc'
import { authRateLimit } from '../auth/rate-limit'
import {
  clearSessionCookies,
  createSession,
  csrfProtect,
  getOAuthRedirectUri,
  lookupSession,
  markSessionReauthenticated,
  requireSession,
  revokeSessionByToken,
  setSessionCookies,
} from '../auth/session'
import type { AppContext, AppEnv } from '../env'
import { ApiHttpError, apiErrorBody, errorJson, okJson } from '../http'

interface OAuthTransaction {
  state: string
  nonce: string
  code_verifier: string
  redirect_uri: string
  exp: number
  purpose?: 'login' | 'reauth'
  expected_user_id?: string
}

function cookieSecret(env: AppEnv): string {
  return env.AUTH_COOKIE_SECRET?.trim() || env.GOOGLE_CLIENT_SECRET?.trim() || ''
}

function oauthCookieOptions(maxAge: number) {
  return {
    path: '/api/auth',
    secure: true,
    httpOnly: true,
    sameSite: 'Lax' as const,
    maxAge,
  }
}

function clearOAuthCookie(c: Context): void {
  setCookie(c, OAUTH_COOKIE_NAME, '', oauthCookieOptions(0))
}

function noStoreRedirect(c: Context, location: string): Response {
  c.header('Cache-Control', 'no-store')
  return c.redirect(location, 302)
}

function authFailureRedirect(c: Context, reason: 'cancelled' | 'invalid' | 'unavailable' | 'account_unavailable'): Response {
  clearOAuthCookie(c)
  return noStoreRedirect(c, `/auth?error=${reason}`)
}

async function beginOAuth(
  c: Context,
  env: AppEnv,
  config: OidcConfig,
  options: {
    prompt?: 'select_account' | 'login'
    purpose?: 'reauth'
    expectedUserId?: string
  } = {},
): Promise<Response> {
  const state = generateState()
  const codeVerifier = generateCodeVerifier()
  const nonce = randomToken(32)
  const authorizationUrl = createAuthorizationUrl(config, state, codeVerifier, nonce, options.prompt)
  const transaction: OAuthTransaction = {
    state,
    nonce,
    code_verifier: codeVerifier,
    redirect_uri: config.redirectUri,
    exp: Date.now() + AUTH_STATE_TTL_MS,
    ...(options.purpose ? { purpose: options.purpose, expected_user_id: options.expectedUserId } : {}),
  }
  const signed = await encodeSignedPayload(cookieSecret(env), transaction)
  setCookie(c, OAUTH_COOKIE_NAME, signed, oauthCookieOptions(Math.floor(AUTH_STATE_TTL_MS / 1000)))
  return noStoreRedirect(c, authorizationUrl.toString())
}

export const authRoutes = new Hono<AppContext>()

authRoutes.get('/google', authRateLimit('start'), async (c) => {
  const env = c.env
  if (!env.DB) {
    return errorJson(c, 500, API_ERROR_CODES.INTERNAL_ERROR, 'Database binding is not available.')
  }
  const config = resolveOidcConfig(env, getOAuthRedirectUri(c))
  if (!config) {
    return errorJson(
      c,
      503,
      API_ERROR_CODES.AUTH_NOT_CONFIGURED,
      'Google sign-in is not configured on this server.',
    )
  }

  const promptParam = c.req.query('prompt')
  const prompt = promptParam === 'select_account' || promptParam === 'login' ? promptParam : undefined
  return beginOAuth(c, env, config, { prompt })
})

/**
 * Starts a fresh online Google verification for the currently signed-in account.
 * The callback only stamps reauth_at on this same session and never rotates it.
 */
authRoutes.get('/reauth', requireSession, authRateLimit('start'), async (c) => {
  const env = c.env
  const config = resolveOidcConfig(env, getOAuthRedirectUri(c))
  if (!config) {
    return errorJson(
      c,
      503,
      API_ERROR_CODES.AUTH_NOT_CONFIGURED,
      'Google sign-in is not configured on this server.',
    )
  }
  const user = c.get('user')
  return beginOAuth(c, env, config, {
    prompt: 'select_account',
    purpose: 'reauth',
    expectedUserId: user.id,
  })
})

authRoutes.get('/reauth/status', requireSession, (c) => {
  const session = c.get('session')
  const nowMs = Date.now()
  const reauthMs = session.reauthAt ? Date.parse(session.reauthAt) : Number.NaN
  const valid =
    Number.isFinite(reauthMs) && reauthMs <= nowMs && nowMs - reauthMs <= REAUTH_WINDOW_MS
  return okJson(c, {
    reauth_valid: valid,
    reauth_at: session.reauthAt,
    expires_at: valid ? new Date(reauthMs + REAUTH_WINDOW_MS).toISOString() : null,
    window_ms: REAUTH_WINDOW_MS,
  })
})

authRoutes.get('/callback', authRateLimit('callback'), async (c) => {
  const env = c.env
  if (!env.DB) {
    return errorJson(c, 500, API_ERROR_CODES.INTERNAL_ERROR, 'Database binding is not available.')
  }

  const cookieValue = getCookie(c, OAUTH_COOKIE_NAME)
  clearOAuthCookie(c)

  const errorParam = c.req.query('error')
  const code = c.req.query('code')
  const state = c.req.query('state')

  if (errorParam) {
    return authFailureRedirect(c, errorParam === 'access_denied' ? 'cancelled' : 'invalid')
  }
  if (!code || !state || !cookieValue) {
    return authFailureRedirect(c, 'invalid')
  }

  const transaction = await decodeSignedPayload<OAuthTransaction>(cookieSecret(env), cookieValue)
  if (
    !transaction ||
    typeof transaction.exp !== 'number' ||
    transaction.exp <= Date.now() ||
    typeof transaction.state !== 'string' ||
    typeof transaction.code_verifier !== 'string' ||
    typeof transaction.nonce !== 'string' ||
    !(await timingSafeEqual(state, transaction.state))
  ) {
    return authFailureRedirect(c, 'invalid')
  }

  const config = resolveOidcConfig(env, transaction.redirect_uri)
  if (!config) return authFailureRedirect(c, 'unavailable')

  let identity
  try {
    const idToken = await exchangeCodeForIdToken(config, code, transaction.code_verifier)
    identity = await verifyIdToken(config, idToken, transaction.nonce)
  } catch {
    // Never log callback codes, tokens, or provider error bodies: they can contain secrets.
    return authFailureRedirect(c, 'invalid')
  }

  if (transaction.purpose === 'reauth') {
    const currentToken = getCookie(c, SESSION_COOKIE_NAME)
    if (!currentToken) return authFailureRedirect(c, 'invalid')
    const current = await lookupSession(env.DB, currentToken)
    if (!current || current.userRow.id !== transaction.expected_user_id) {
      return authFailureRedirect(c, 'invalid')
    }
    if (current.userRow.oidc_issuer !== identity.issuer || current.userRow.oidc_sub !== identity.subject) {
      return noStoreRedirect(c, '/settings?reauth=mismatch')
    }
    await markSessionReauthenticated(env.DB, current.session.idHash)
    return noStoreRedirect(c, '/settings?reauth=done')
  }

  let userRow
  try {
    userRow = await findOrCreateUserByIdentity(env.DB, identity)
  } catch (error) {
    if (error instanceof Error && error.message === 'ACCOUNT_DELETED') {
      return authFailureRedirect(c, 'account_unavailable')
    }
    throw error
  }
  if (userRow.deleted_at) {
    return authFailureRedirect(c, 'account_unavailable')
  }

  // Session rotation: any previous browser session cookie is revoked before a fresh token is issued.
  const previousToken = getCookie(c, SESSION_COOKIE_NAME)
  if (previousToken) {
    await revokeSessionByToken(env.DB, previousToken)
  }

  const { token, session } = await createSession(env.DB, userRow.id)
  setSessionCookies(c, token, session.csrfToken)
  return noStoreRedirect(c, '/notes')
})

authRoutes.post('/logout', authRateLimit('logout'), requireSession, csrfProtect, async (c) => {
  const env = c.env
  const token = getCookie(c, SESSION_COOKIE_NAME)
  if (token) await revokeSessionByToken(env.DB, token)
  clearSessionCookies(c)
  clearOAuthCookie(c)
  return okJson(c, { logged_out: true as const })
})

authRoutes.get('/me', requireSession, async (c) => {
  const user = c.get('user')
  const quota = await getAccountQuota(c.env.DB, user.id)
  return okJson(c, { user, quota })
})

// Exposed for route-level error handling tests without leaking internals.
export function authErrorBody(code: string, message: string) {
  return apiErrorBody(code, message)
}

export type { ApiHttpError }
