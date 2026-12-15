import { exportJWK, generateKeyPair, SignJWT } from 'jose'

export interface MockIdentity {
  sub: string
  email: string
  name: string
  picture?: string
  email_verified?: boolean
}

export interface MockTokenOverrides {
  nonce?: string
  aud?: string | string[]
  iss?: string
  expOffsetSeconds?: number
  email_verified?: boolean | undefined
  sub?: string
  omitExp?: boolean
  omitNonce?: boolean
  tamperSignature?: boolean
}

interface PendingCode {
  nonce: string
  codeChallenge: string
  redirectUri: string
  identity: MockIdentity
}

export interface MockOidcProvider {
  url: string
  issuer: string
  clientId: string
  clientSecret: string
  nextIdentity: MockIdentity
  nextTokenOverrides: MockTokenOverrides
  omitNextNonce?: boolean
  authorizeRequests: Array<URL>
  tokenRequests: Array<{ codeVerifier: string; redirectUri: string; authorization: string | null }>
  signIdToken(identity: MockIdentity, nonce: string | undefined, overrides?: MockTokenOverrides): Promise<string>
  stop(): Promise<void>
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64Url(new Uint8Array(digest))
}

export async function createMockOidcProvider(
  options: { clientId?: string; clientSecret?: string } = {},
): Promise<MockOidcProvider> {
  const clientId = options.clientId ?? 'test-client-id'
  const clientSecret = options.clientSecret ?? 'test-client-secret'
  const { publicKey, privateKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key-1', alg: 'RS256', use: 'sig' }
  const pendingCodes = new Map<string, PendingCode>()

  const provider: MockOidcProvider = {
    url: '',
    issuer: '',
    clientId,
    clientSecret,
    nextIdentity: { sub: 'sub-default', email: 'default@example.test', name: 'Default User' },
    nextTokenOverrides: {},
    authorizeRequests: [],
    tokenRequests: [],
    async signIdToken(identity, nonce, overrides = {}) {
      const nowSeconds = Math.floor(Date.now() / 1000)
      const claims: Record<string, unknown> = {
        email: identity.email,
        email_verified: identity.email_verified ?? true,
        name: identity.name,
        ...(identity.picture ? { picture: identity.picture } : {}),
      }
      if (overrides.email_verified !== undefined) claims.email_verified = overrides.email_verified
      if (overrides.omitNonce) {
        delete claims.nonce
      } else {
        claims.nonce = overrides.nonce ?? nonce ?? ''
      }
      const jwt = new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1', typ: 'JWT' })
        .setIssuer(overrides.iss ?? provider.issuer)
        .setAudience(overrides.aud ?? clientId)
        .setSubject(overrides.sub ?? identity.sub)
        .setIssuedAt(nowSeconds)
      if (!overrides.omitExp) {
        jwt.setExpirationTime(nowSeconds + (overrides.expOffsetSeconds ?? 3600))
      }
      return jwt.sign(privateKey)
    },
    async stop() {
      server.stop(true)
      await Promise.resolve()
    },
  }

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/jwks') {
        return Response.json({ keys: [jwk] })
      }
      if (url.pathname === '/authorize') {
        provider.authorizeRequests.push(url)
        if (!provider.nextIdentity) return new Response('no identity', { status: 500 })
        const state = url.searchParams.get('state') ?? ''
        const nonce = url.searchParams.get('nonce') ?? ''
        const codeChallenge = url.searchParams.get('code_challenge') ?? ''
        const redirectUri = url.searchParams.get('redirect_uri') ?? ''
        const code = crypto.randomUUID()
        const identity = provider.nextIdentity
        pendingCodes.set(code, { nonce, codeChallenge, redirectUri, identity })
        const redirect = new URL(redirectUri)
        redirect.searchParams.set('code', code)
        redirect.searchParams.set('state', state)
        return new Response(null, { status: 302, headers: { Location: redirect.toString() } })
      }
      if (url.pathname === '/token' && request.method === 'POST') {
        const contentType = request.headers.get('content-type') ?? ''
        let code: string
        let codeVerifier: string
        let redirectUri: string
        if (contentType.includes('application/json')) {
          const body = (await request.json()) as Record<string, string>
          code = body.code ?? ''
          codeVerifier = body.code_verifier ?? ''
          redirectUri = body.redirect_uri ?? ''
        } else {
          const body = new URLSearchParams(await request.text())
          code = body.get('code') ?? ''
          codeVerifier = body.get('code_verifier') ?? ''
          redirectUri = body.get('redirect_uri') ?? ''
        }
        const authorization = request.headers.get('authorization')
        provider.tokenRequests.push({ codeVerifier, redirectUri, authorization })
        const pending = pendingCodes.get(code)
        pendingCodes.delete(code)
        if (!pending) {
          return Response.json({ error: 'invalid_grant' }, { status: 400 })
        }
        const expectedBasic = `Basic ${btoa(`${clientId}:${clientSecret}`)}`
        if (authorization !== expectedBasic) {
          return Response.json({ error: 'invalid_client' }, { status: 401 })
        }
        if (redirectUri !== pending.redirectUri) {
          return Response.json({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' }, { status: 400 })
        }
        if (!codeVerifier || (await s256(codeVerifier)) !== pending.codeChallenge) {
          return Response.json({ error: 'invalid_grant', error_description: 'pkce mismatch' }, { status: 400 })
        }
        const overrides = provider.nextTokenOverrides
        let idToken = await provider.signIdToken(pending.identity, pending.nonce, overrides)
        if (overrides.tamperSignature) {
          idToken = `${idToken.slice(0, -2)}${idToken.endsWith('A') ? 'B' : 'A'}${idToken.endsWith('AA') ? 'B' : 'A'}`
        }
        provider.nextTokenOverrides = {}
        return Response.json({
          access_token: `mock-access-${code}`,
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: idToken,
        })
      }
      return new Response('not found', { status: 404 })
    },
  })

  provider.url = `http://127.0.0.1:${server.port}`
  provider.issuer = `${provider.url}/issuer`
  return provider
}
