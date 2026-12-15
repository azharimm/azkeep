import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { app } from '@/server/index'
import type { AppEnv } from '@/server/env'
import { findOrCreateUserByIdentity } from '@/server/db/users'
import { encodeSignedPayload } from '@/server/auth/crypto'
import { CookieJar, TEST_ORIGIN, createTestHarness, type TestHarness } from '../helpers/harness'
import type { MockTokenOverrides } from '../helpers/mock-oidc'

let h: TestHarness

beforeAll(async () => {
  h = await createTestHarness()
})
afterAll(async () => {
  await h.close()
})

async function attemptLogin(
  jar: CookieJar,
  identity: { sub: string; email: string; name: string },
  overrides: MockTokenOverrides = {},
) {
  const start = await h.rawFetch('/api/auth/google', { jar })
  expect(start.status).toBe(302)
  const authUrl = new URL(start.headers.get('location') as string)
  h.idp.nextIdentity = identity
  h.idp.nextTokenOverrides = overrides
  const authorize = await fetch(authUrl, { redirect: 'manual' })
  const callbackLocation = new URL(authorize.headers.get('location') as string)
  const callback = await h.rawFetch(`${callbackLocation.pathname}${callbackLocation.search}`, { jar })
  return { start, authUrl, callback, callbackLocation }
}

async function counts() {
  const users = await h.db.prepare('SELECT COUNT(*) AS c FROM users').first<{ c: number }>()
  const sessions = await h.db.prepare('SELECT COUNT(*) AS c FROM sessions').first<{ c: number }>()
  return { users: Number(users?.c ?? 0), sessions: Number(sessions?.c ?? 0) }
}

describe('F01 Google OIDC login', () => {
  test('first login creates one account, repeat login maps issuer+sub and updates email', async () => {
    const jar = new CookieJar()
    const first = await h.login({ sub: 'f01-user', email: 'first@example.test', name: 'First' }, jar)
    expect(first.callbackLocation).toBe('/notes')
    expect(first.user).toMatchObject({ email: 'first@example.test', name: 'First', lang: 'en', theme: 'system' })

    const before = await counts()
    const relogin = await h.login({ sub: 'f01-user', email: 'renamed@example.test', name: 'Renamed' }, new CookieJar())
    expect(relogin.user.id).toBe(first.user.id)
    expect(relogin.user.email).toBe('renamed@example.test')
    const after = await counts()
    expect(after.users).toBe(before.users)
    expect(after.sessions).toBe(before.sessions + 1)

    const other = await h.login({ sub: 'f01-other', email: 'other@example.test', name: 'Other' }, new CookieJar())
    expect(other.user.id).not.toBe(first.user.id)

    // Same sub under a different issuer is a distinct account (issuer is part of identity).
    const differentIssuer = await findOrCreateUserByIdentity(h.env.DB, {
      issuer: 'https://issuer-two.example.test',
      subject: 'f01-user',
      email: 'first@example.test',
      name: 'Issuer Two',
      avatarUrl: null,
    })
    expect(differentIssuer.id).not.toBe(first.user.id)
    expect(differentIssuer.oidc_issuer).toBe('https://issuer-two.example.test')
  })

  test('authorization request uses state, nonce, PKCE S256, and only basic scopes', async () => {
    const jar = new CookieJar()
    const first = await h.rawFetch('/api/auth/google', { jar })
    const second = await h.rawFetch('/api/auth/google', { jar })
    expect(first.status).toBe(302)
    const url = new URL(first.headers.get('location') as string)
    const url2 = new URL(second.headers.get('location') as string)
    expect(url.searchParams.get('scope')).toBe('openid email profile')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toBeTruthy()
    expect(url.searchParams.get('state')).toBeTruthy()
    expect(url.searchParams.get('nonce')).toBeTruthy()
    expect(url.searchParams.get('redirect_uri')).toBe(`${TEST_ORIGIN}/api/auth/callback`)
    expect(url.searchParams.get('state')).not.toBe(url2.searchParams.get('state'))
    expect(url.searchParams.get('nonce')).not.toBe(url2.searchParams.get('nonce'))
    for (const forbidden of ['access_type', 'include_granted_scopes', 'scope_extra']) {
      expect(url.searchParams.has(forbidden)).toBe(false)
    }
    // Provider prompt is only passed through for the two allowed values.
    const promptUrl = new URL(
      (await h.rawFetch('/api/auth/google?prompt=consent', { jar })).headers.get('location') as string,
    )
    expect(promptUrl.searchParams.has('prompt')).toBe(false)
    const selectUrl = new URL(
      (await h.rawFetch('/api/auth/google?prompt=select_account', { jar })).headers.get('location') as string,
    )
    expect(selectUrl.searchParams.get('prompt')).toBe('select_account')

    const oauthCookieHeader = jar.setCookieHistory.find((line) => line.startsWith('azkeep_oauth='))
    expect(oauthCookieHeader).toContain('HttpOnly')
    expect(oauthCookieHeader).toContain('Secure')
    expect(oauthCookieHeader).toContain('SameSite=Lax')
    expect(oauthCookieHeader).toContain('Path=/api/auth')
    expect(oauthCookieHeader).toContain('Max-Age=600')

    // PKCE verifier was actually accepted by the mock provider (login succeeds only on S256 match).
    const tokenRequestCountBefore = h.idp.tokenRequests.length
    await h.login({ sub: 'pkce-user', email: 'pkce@example.test', name: 'PKCE' }, new CookieJar())
    expect(h.idp.tokenRequests.length).toBe(tokenRequestCountBefore + 1)
    expect(h.idp.tokenRequests[h.idp.tokenRequests.length - 1]?.codeVerifier.length).toBeGreaterThan(20)
  })

  test('production OAuth and CSRF keep the custom domain and workers.dev alias on their own origin', async () => {
    const customOrigin = 'https://azkeep.azharimm.com'
    const aliasOrigin = 'https://azkeep.azhari-marzan.workers.dev'
    const prodEnv = {
      ...h.env,
      ENVIRONMENT: 'production',
      APP_URL: customOrigin,
      ALLOWED_ORIGINS: aliasOrigin,
    } as unknown as AppEnv
    const ctx = h.executionContext

    for (const [origin, sub, ip] of [
      [customOrigin, 'prod-custom-domain', '198.51.100.151'],
      [aliasOrigin, 'prod-workers-alias', '198.51.100.152'],
    ] as const) {
      const jar = new CookieJar()
      const start = await app.fetch(
        new Request(`${origin}/api/auth/google`, { headers: { 'cf-connecting-ip': ip } }),
        prodEnv,
        ctx,
      )
      expect(start.status).toBe(302)
      const authUrl = new URL(start.headers.get('location') as string)
      expect(authUrl.searchParams.get('redirect_uri')).toBe(`${origin}/api/auth/callback`)
      jar.applyResponse(start)

      h.idp.nextIdentity = { sub, email: `${sub}@example.test`, name: sub }
      const authorize = await fetch(authUrl, { redirect: 'manual' })
      const callbackUrl = new URL(authorize.headers.get('location') as string)
      expect(callbackUrl.origin).toBe(origin)
      expect(callbackUrl.pathname).toBe('/api/auth/callback')

      const callback = await app.fetch(
        new Request(callbackUrl, { headers: { cookie: jar.header(), 'cf-connecting-ip': ip } }),
        prodEnv,
        ctx,
      )
      jar.applyResponse(callback)
      expect(callback.status).toBe(302)
      expect(callback.headers.get('location')).toBe('/notes')

      const me = await app.fetch(
        new Request(`${origin}/api/auth/me`, { headers: { cookie: jar.header() } }),
        prodEnv,
        ctx,
      )
      expect(me.status).toBe(200)
      const meBody = (await me.json()) as any
      expect(meBody.data.user.email).toBe(`${sub}@example.test`)

      const created = await app.fetch(
        new Request(`${origin}/api/notes`, {
          method: 'POST',
          headers: {
            cookie: jar.header(),
            origin,
            'x-csrf-token': jar.get('azkeep_csrf') as string,
            'content-type': 'application/json',
            'cf-connecting-ip': ip,
          },
          body: JSON.stringify({
            type: 'text',
            operation_id: crypto.randomUUID(),
            title: 'Origin check',
            body: 'Created from the same origin',
          }),
        }),
        prodEnv,
        ctx,
      )
      expect(created.status).toBe(201)
    }

    // Unknown hosts are never reflected into redirect_uri; OAuth falls back to the canonical domain.
    const unknownStart = await app.fetch(
      new Request('https://evil.example/api/auth/google', {
        headers: { 'cf-connecting-ip': '198.51.100.153' },
      }),
      prodEnv,
      ctx,
    )
    expect(unknownStart.status).toBe(302)
    const unknownUrl = new URL(unknownStart.headers.get('location') as string)
    expect(unknownUrl.searchParams.get('redirect_uri')).toBe(`${customOrigin}/api/auth/callback`)
  })

  test('session and CSRF cookies have required flags', async () => {
    const jar = new CookieJar()
    const before = jar.setCookieHistory.length
    await h.login({ sub: 'cookie-user', email: 'cookie@example.test', name: 'Cookie' }, jar)
    const newHeaders = jar.setCookieHistory.slice(before)
    const sessionCookie = newHeaders.find((line) => line.startsWith('azkeep_session='))
    const csrfCookie = newHeaders.find((line) => line.startsWith('azkeep_csrf='))
    expect(sessionCookie).toContain('HttpOnly')
    expect(sessionCookie).toContain('Secure')
    expect(sessionCookie).toContain('SameSite=Lax')
    expect(sessionCookie).toContain('Path=/')
    expect(csrfCookie).toContain('Secure')
    expect(csrfCookie).toContain('SameSite=Lax')
    expect(csrfCookie).not.toContain('HttpOnly')
    // OAuth handshake cookie is cleared after callback.
    expect(newHeaders.some((line) => line.startsWith('azkeep_oauth=;') && /Max-Age=0/i.test(line))).toBe(true)
    // Session token is opaque and only its hash is stored.
    const token = jar.get('azkeep_session') as string
    expect(token.length).toBeGreaterThan(30)
    const rows = await h.db.prepare('SELECT id_hash FROM sessions').all<{ id_hash: string }>()
    expect(rows.results.some((row) => row.id_hash === token)).toBe(false)
    expect(rows.results.some((row) => row.id_hash.length === 64)).toBe(true)
  })

  test('invalid or cancelled callbacks never create a session or modify accounts', async () => {
    const before = await counts()

    const cancelledJar = new CookieJar()
    const start = await h.rawFetch('/api/auth/google', { jar: cancelledJar })
    const authUrl = new URL(start.headers.get('location') as string)
    const cancelled = await h.rawFetch(`/api/auth/callback?error=access_denied&state=${authUrl.searchParams.get('state')}`, {
      jar: cancelledJar,
    })
    expect(cancelled.status).toBe(302)
    expect(cancelled.headers.get('location')).toBe('/auth?error=cancelled')
    expect(cancelledJar.get('azkeep_session')).toBeUndefined()
    expect(cancelledJar.get('azkeep_oauth')).toBeUndefined()

    const invalidCases = [
      { path: '/api/auth/callback', jar: new CookieJar() },
      { path: '/api/auth/callback?code=x&state=y', jar: new CookieJar() },
    ]
    for (const item of invalidCases) {
      const response = await h.rawFetch(item.path, { jar: item.jar })
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe('/auth?error=invalid')
      expect(item.jar.get('azkeep_session')).toBeUndefined()
    }

    // Valid OAuth transaction cookie but mismatched state parameter.
    const mismatchJar = new CookieJar()
    const mismatchStart = await h.rawFetch('/api/auth/google', { jar: mismatchJar })
    expect(mismatchStart.status).toBe(302)
    const mismatch = await h.rawFetch('/api/auth/callback?code=abc&state=wrong-state', { jar: mismatchJar })
    expect(mismatch.headers.get('location')).toBe('/auth?error=invalid')
    expect(mismatchJar.get('azkeep_session')).toBeUndefined()

    // Expired signed OAuth transaction.
    const expiredJar = new CookieJar()
    const expiredToken = await encodeSignedPayload(h.env.AUTH_COOKIE_SECRET as string, {
      state: 'expired-state',
      nonce: 'n',
      code_verifier: 'v',
      redirect_uri: `${TEST_ORIGIN}/api/auth/callback`,
      exp: Date.now() - 1000,
    })
    expiredJar.set('azkeep_oauth', expiredToken)
    const expired = await h.rawFetch('/api/auth/callback?code=abc&state=expired-state', { jar: expiredJar })
    expect(expired.headers.get('location')).toBe('/auth?error=invalid')
    expect(expiredJar.get('azkeep_session')).toBeUndefined()

    // Tampered signature on the OAuth cookie.
    const tamperedJar = new CookieJar()
    const tamperedStart = await h.rawFetch('/api/auth/google', { jar: tamperedJar })
    expect(tamperedStart.status).toBe(302)
    const originalCookie = tamperedJar.get('azkeep_oauth') as string
    tamperedJar.set('azkeep_oauth', `${originalCookie.slice(0, -2)}AA`)
    const tampered = await h.rawFetch('/api/auth/callback?code=abc&state=whatever', { jar: tamperedJar })
    expect(tampered.headers.get('location')).toBe('/auth?error=invalid')

    const after = await counts()
    expect(after).toEqual(before)
  })

  test('ID token validation rejects wrong nonce/aud/iss/exp/signature/unverified email', async () => {
    const before = await counts()
    const cases: Array<[string, MockTokenOverrides]> = [
      ['nonce mismatch', { nonce: 'not-the-nonce' }],
      ['missing nonce', { omitNonce: true }],
      ['wrong audience', { aud: 'someone-else' }],
      ['wrong issuer', { iss: 'http://evil.example.test' }],
      ['expired token', { expOffsetSeconds: -120 }],
      ['missing exp', { omitExp: true }],
      ['bad signature', { tamperSignature: true }],
      ['unverified email', { email_verified: false }],
    ]

    for (const [label, overrides] of cases) {
      const jar = new CookieJar()
      const result = await attemptLogin(
        jar,
        { sub: `bad-${label}`, email: 'bad@example.test', name: 'Bad' },
        overrides,
      )
      expect(`${label}:${result.callback.status}`).toBe(`${label}:302`)
      expect(`${label}:${result.callback.headers.get('location')}`).toBe(`${label}:/auth?error=invalid`)
      expect(jar.get('azkeep_session')).toBeUndefined()
    }
    expect(await counts()).toEqual(before)
  })

  test('authorization code replay is rejected (single-use code)', async () => {
    const jar = new CookieJar()
    const start = await h.rawFetch('/api/auth/google', { jar })
    const authUrl = new URL(start.headers.get('location') as string)
    const oauthCookie = jar.get('azkeep_oauth') as string
    h.idp.nextIdentity = { sub: 'replay-user', email: 'replay@example.test', name: 'Replay' }
    h.idp.nextTokenOverrides = {}
    const authorize = await fetch(authUrl, { redirect: 'manual' })
    const callbackUrl = new URL(authorize.headers.get('location') as string)
    const first = await h.rawFetch(`${callbackUrl.pathname}${callbackUrl.search}`, { jar })
    expect(first.status).toBe(302)
    expect(first.headers.get('location')).toBe('/notes')
    expect(jar.get('azkeep_session')).toBeTruthy()

    const replayJar = new CookieJar()
    replayJar.set('azkeep_oauth', oauthCookie)
    const replay = await h.rawFetch(`${callbackUrl.pathname}${callbackUrl.search}`, { jar: replayJar })
    expect(replay.status).toBe(302)
    expect(replay.headers.get('location')).toBe('/auth?error=invalid')
    expect(replayJar.get('azkeep_session')).toBeUndefined()
  })

  test('session rotation revokes the previous browser session and reauth account switch works', async () => {
    const jar = new CookieJar()
    const userA = await h.login({ sub: 'rotate-a', email: 'rotate-a@example.test', name: 'A' }, jar)
    const oldToken = jar.get('azkeep_session') as string
    const oldSession = await h.db
      .prepare('SELECT id_hash FROM sessions WHERE user_id = ?')
      .bind(userA.user.id)
      .first<{ id_hash: string }>()
    expect(oldSession).not.toBeNull()

    const userB = await h.login({ sub: 'rotate-b', email: 'rotate-b@example.test', name: 'B' }, jar)
    expect(userB.user.id).not.toBe(userA.user.id)
    expect(jar.get('azkeep_session')).not.toBe(oldToken)
    const oldLookup = await h.db
      .prepare('SELECT id_hash FROM sessions WHERE id_hash = ?')
      .bind(oldSession?.id_hash)
      .first()
    expect(oldLookup).toBeNull()
    const me = await h.api<any>(jar, 'GET', '/api/auth/me')
    expect(me.status).toBe(200)
    expect(me.body.data.user.id).toBe(userB.user.id)
  })
})

describe('auth session, CSRF, preferences, and logout', () => {
  test('/me requires a valid session and returns profile plus quota', async () => {
    const anonymous = await h.api<any>(new CookieJar(), 'GET', '/api/auth/me')
    expect(anonymous.status).toBe(401)
    expect(anonymous.body.error.code).toBe('UNAUTHORIZED')

    const jar = new CookieJar()
    const login = await h.login({ sub: 'me-user', email: 'me@example.test', name: 'Me' }, jar)
    const me = await h.api<any>(jar, 'GET', '/api/auth/me')
    expect(me.status).toBe(200)
    expect(me.body.data.user).toEqual(login.user)
    expect(me.body.data.quota).toMatchObject({ noteCount: 0, bytes: 0, maxNotes: 2000, maxBytes: 20 * 1024 * 1024 })
  })

  test('mutations require the session-bound CSRF token, same origin, and reject cross-site', async () => {
    const jar = new CookieJar()
    await h.login({ sub: 'csrf-user', email: 'csrf@example.test', name: 'CSRF' }, jar)
    const csrf = jar.get('azkeep_csrf') as string

    const body = { operation_id: crypto.randomUUID(), title: 'T', body: 'B' }
    const missing = await h.api<any>(jar, 'POST', '/api/notes', { type: 'text', ...body }, { csrf: null })
    expect(missing.status).toBe(403)
    expect(missing.body.error.code).toBe('FORBIDDEN')

    const wrong = await h.api<any>(jar, 'POST', '/api/notes', { type: 'text', ...body }, { csrf: 'wrong-token' })
    expect(wrong.status).toBe(403)

    const badOrigin = await h.api<any>(jar, 'POST', '/api/notes', { type: 'text', ...body }, {
      headers: { origin: 'https://evil.example' },
    })
    expect(badOrigin.status).toBe(403)

    const crossSite = await h.api<any>(jar, 'POST', '/api/notes', { type: 'text', ...body }, {
      headers: { 'sec-fetch-site': 'cross-site' },
    })
    expect(crossSite.status).toBe(403)

    // CSRF token from another session must not work.
    const otherJar = new CookieJar()
    await h.login({ sub: 'csrf-other', email: 'other-csrf@example.test', name: 'Other' }, otherJar)
    const foreignToken = await h.api<any>(jar, 'POST', '/api/notes', { type: 'text', ...body }, {
      csrf: otherJar.get('azkeep_csrf') as string,
    })
    expect(foreignToken.status).toBe(403)

    const valid = await h.api<any>(jar, 'POST', '/api/notes', { type: 'text', ...body }, { csrf })
    expect(valid.status).toBe(201)

    const prefsNoCsrf = await h.api<any>(jar, 'PATCH', '/api/account/preferences', { lang: 'id' }, { csrf: null })
    expect(prefsNoCsrf.status).toBe(403)
    const prefs = await h.api<any>(jar, 'PATCH', '/api/account/preferences', { lang: 'id', theme: 'dark' })
    expect(prefs.status).toBe(200)
    expect(prefs.body.data.user).toMatchObject({ lang: 'id', theme: 'dark' })
    const emptyPrefs = await h.api<any>(jar, 'PATCH', '/api/account/preferences', {})
    expect(emptyPrefs.status).toBe(422)
    const me = await h.api<any>(jar, 'GET', '/api/auth/me')
    expect(me.body.data.user).toMatchObject({ lang: 'id', theme: 'dark' })
  })

  test('logout revokes the D1 session, clears cookies, and requires CSRF', async () => {
    const jar = new CookieJar()
    const login = await h.login({ sub: 'logout-user', email: 'logout@example.test', name: 'Logout' }, jar)

    const noCsrf = await h.api<any>(jar, 'POST', '/api/auth/logout', {}, { csrf: null })
    expect(noCsrf.status).toBe(403)
    expect((await h.api<any>(jar, 'GET', '/api/auth/me')).status).toBe(200)

    const logout = await h.api<any>(jar, 'POST', '/api/auth/logout', {})
    expect(logout.status).toBe(200)
    expect(logout.body).toEqual({ ok: true, data: { logged_out: true } })
    expect(jar.get('azkeep_session')).toBeUndefined()
    expect(jar.get('azkeep_csrf')).toBeUndefined()
    const clearHeaders = jar.setCookieHistory.slice(-4)
    expect(clearHeaders.some((line) => line.startsWith('azkeep_session=;') && /Max-Age=0/i.test(line))).toBe(true)

    const sessions = await h.db
      .prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?')
      .bind(login.user.id)
      .first<{ c: number }>()
    expect(Number(sessions?.c ?? 0)).toBe(0)
    expect((await h.api<any>(jar, 'GET', '/api/auth/me')).status).toBe(401)
    expect((await h.api<any>(jar, 'POST', '/api/auth/logout', {})).status).toBe(401)
  })

  test('auth endpoints are rate limited per IP and route with Retry-After', async () => {
    const ip = '203.0.113.77'
    let lastStatus = 0
    for (let i = 0; i < 30; i += 1) {
      const response = await h.rawFetch('/api/auth/google', {
        headers: { 'cf-connecting-ip': ip },
      })
      lastStatus = response.status
      expect(response.status).toBe(302)
    }
    expect(lastStatus).toBe(302)
    const limited = await h.rawFetch('/api/auth/google', {
      headers: { 'cf-connecting-ip': ip },
    })
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
    const body = (await limited.json()) as any
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('RATE_LIMITED')
    expect(limited.headers.get('cache-control')).toBe('no-store')

    // Another IP is unaffected; the rate limit table stores only a hash, never the raw IP.
    const other = await h.rawFetch('/api/auth/google', {
      headers: { 'cf-connecting-ip': '203.0.113.78' },
    })
    expect(other.status).toBe(302)
    const rows = await h.db.prepare('SELECT key FROM auth_rate_limits').all<{ key: string }>()
    expect(rows.results.every((row) => row.key.length === 64 && !row.key.includes(ip))).toBe(true)
  })

  test('missing Google credentials return AUTH_NOT_CONFIGURED without issuing cookies', async () => {
    const unconfiguredEnv = {
      DB: h.db as unknown as D1Database,
      APP_NAME: 'AzKeep',
      APP_URL: TEST_ORIGIN,
      ENVIRONMENT: 'test',
    } as unknown as AppEnv
    const response = await app.fetch(
      new Request(`${TEST_ORIGIN}/api/auth/google`, { headers: { 'cf-connecting-ip': '198.51.100.9' } }),
      unconfiguredEnv,
      h.executionContext,
    )
    expect(response.status).toBe(503)
    const body = (await response.json()) as any
    expect(body.error.code).toBe('AUTH_NOT_CONFIGURED')
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  test('auth callback failures never log tokens, codes, or raw emails', async () => {
    const spies = [
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'info').mockImplementation(() => {}),
      spyOn(console, 'warn').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    ]
    try {
      const jar = new CookieJar()
      const result = await attemptLogin(
        jar,
        { sub: 'log-secret-sub', email: 'secret-email@example.test', name: 'Secret' },
        { nonce: 'mismatch-secret-nonce' },
      )
      expect(result.callback.headers.get('location')).toBe('/auth?error=invalid')
      const logged = spies.flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(' '))).join('\n')
      expect(logged).not.toContain('secret-email@example.test')
      expect(logged).not.toContain('mismatch-secret-nonce')
      expect(logged).not.toContain('test-client-secret')
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })
})
