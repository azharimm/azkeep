import { CodeChallengeMethod, Google, OAuth2Client } from 'arctic'
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { OIDC_SCOPES } from '@/shared/constants'
import { normalizeSafeUrl } from '@/shared/sanitize'
import type { AppEnv } from '../env'
import { timingSafeEqual } from './crypto'

export interface OidcConfig {
  clientId: string
  clientSecret: string
  redirectUri: string
  mode: 'google' | 'custom'
  authEndpoint: string
  tokenEndpoint: string
  jwksUri: string
  issuer: string | string[]
}

export interface OidcIdentity {
  issuer: string
  subject: string
  email: string
  name: string
  avatarUrl: string | null
}

const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com']

export function resolveOidcConfig(env: AppEnv, redirectUri: string): OidcConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim()
  if (!clientId || !clientSecret) return null

  const customAuth = env.OIDC_AUTH_ENDPOINT?.trim()
  const customToken = env.OIDC_TOKEN_ENDPOINT?.trim()
  const customJwks = env.OIDC_JWKS_ENDPOINT?.trim()
  const customIssuer = env.OIDC_ISSUER?.trim()

  if (customAuth && customToken && customJwks && customIssuer) {
    return {
      clientId,
      clientSecret,
      redirectUri,
      mode: 'custom',
      authEndpoint: customAuth,
      tokenEndpoint: customToken,
      jwksUri: customJwks,
      issuer: customIssuer,
    }
  }

  return {
    clientId,
    clientSecret,
    redirectUri,
    mode: 'google',
    authEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
    jwksUri: 'https://www.googleapis.com/oauth2/v3/certs',
    issuer: GOOGLE_ISSUERS,
  }
}

/** Builds the authorization redirect with mandatory state, nonce, PKCE S256, and basic scopes only. */
export function createAuthorizationUrl(
  config: OidcConfig,
  state: string,
  codeVerifier: string,
  nonce: string,
  prompt?: 'login' | 'select_account',
): URL {
  const scopes = [...OIDC_SCOPES]
  const url =
    config.mode === 'google'
      ? new Google(config.clientId, config.clientSecret, config.redirectUri).createAuthorizationURL(
          state,
          codeVerifier,
          scopes,
        )
      : new OAuth2Client(config.clientId, config.clientSecret, config.redirectUri).createAuthorizationURLWithPKCE(
          config.authEndpoint,
          state,
          CodeChallengeMethod.S256,
          codeVerifier,
          scopes,
        )
  url.searchParams.set('nonce', nonce)
  if (prompt) url.searchParams.set('prompt', prompt)
  return url
}

export async function exchangeCodeForIdToken(
  config: OidcConfig,
  code: string,
  codeVerifier: string,
): Promise<string> {
  if (config.mode === 'google') {
    const google = new Google(config.clientId, config.clientSecret, config.redirectUri)
    const tokens = await google.validateAuthorizationCode(code, codeVerifier)
    return tokens.idToken()
  }
  const client = new OAuth2Client(config.clientId, config.clientSecret, config.redirectUri)
  const tokens = await client.validateAuthorizationCode(config.tokenEndpoint, code, codeVerifier)
  return tokens.idToken()
}

const jwksCache = new Map<string, JWTVerifyGetKey>()

function getJwks(jwksUri: string): JWTVerifyGetKey {
  const cached = jwksCache.get(jwksUri)
  if (cached) return cached
  const jwks = createRemoteJWKSet(new URL(jwksUri))
  jwksCache.set(jwksUri, jwks)
  return jwks
}

export async function verifyIdToken(
  config: OidcConfig,
  idToken: string,
  expectedNonce: string,
): Promise<OidcIdentity> {
  const { payload } = await jwtVerify(idToken, getJwks(config.jwksUri), {
    issuer: config.issuer,
    audience: config.clientId,
    algorithms: ['RS256'],
  })

  if (typeof payload.exp !== 'number') throw new Error('ID token is missing expiry.')
  if (typeof payload.nonce !== 'string' || !(await timingSafeEqual(payload.nonce, expectedNonce))) {
    throw new Error('ID token nonce mismatch.')
  }
  if (payload.email_verified !== true) throw new Error('Google account email is not verified.')

  const subject = typeof payload.sub === 'string' ? payload.sub : ''
  const email = typeof payload.email === 'string' ? payload.email : ''
  const issuer = typeof payload.iss === 'string' ? payload.iss : ''
  if (!subject || !email || !issuer) throw new Error('ID token is missing required identity claims.')

  const rawAvatar = typeof payload.picture === 'string' ? payload.picture : null
  const safeAvatar = rawAvatar ? normalizeSafeUrl(rawAvatar) : null
  const avatarUrl = safeAvatar && safeAvatar.length <= 2_048 ? safeAvatar : null
  const name = typeof payload.name === 'string' ? payload.name.slice(0, 200) : ''

  return { issuer, subject, email, name, avatarUrl }
}
