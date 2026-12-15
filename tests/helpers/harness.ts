import { app } from '@/server/index'
import type { AppEnv } from '@/server/env'
import { applyMigrations, createBunSqliteD1, type BunSqliteDatabase } from '../../scripts/bun-d1'
import { createMockOidcProvider, type MockIdentity, type MockOidcProvider, type MockTokenOverrides } from './mock-oidc'

export const TEST_ORIGIN = 'http://localhost:3000'

export class CookieJar {
  private readonly cookies = new Map<string, string>()
  readonly setCookieHistory: string[] = []

  applyResponse(response: Response): void {
    const headers =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie') as string] : [])
    for (const raw of headers) {
      this.setCookieHistory.push(raw)
      const first = raw.split(';')[0]
      if (!first) continue
      const index = first.indexOf('=')
      if (index <= 0) continue
      const name = first.slice(0, index).trim()
      const value = first.slice(index + 1).trim()
      const expired = /max-age=0/i.test(raw) || value === ''
      if (expired) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  set(name: string, value: string): void {
    this.cookies.set(name, value)
  }

  get(name: string): string | undefined {
    return this.cookies.get(name)
  }

  delete(name: string): void {
    this.cookies.delete(name)
  }

  header(): string {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  clear(): void {
    this.cookies.clear()
  }
}

export interface ApiResponse<T = unknown> {
  status: number
  body: T
  response: Response
}

export interface TestHarness {
  db: BunSqliteDatabase
  env: AppEnv
  idp: MockOidcProvider
  executionContext: ExecutionContext
  close(): Promise<void>
  rawFetch(path: string, init?: RequestInit & { jar?: CookieJar; csrf?: string }): Promise<Response>
  api<T = any>(
    jar: CookieJar,
    method: string,
    path: string,
    body?: unknown,
    options?: { csrf?: string | null; headers?: Record<string, string> },
  ): Promise<ApiResponse<T>>
  login(identity: MockIdentity, jar?: CookieJar, options?: { tokenOverrides?: MockTokenOverrides; prompt?: string }): Promise<{
    jar: CookieJar
    callbackLocation: string
    authUrl: URL
    user: { id: string; email: string; name: string; lang: string; theme: string }
  }>
  createNote(jar: CookieJar, overrides?: Record<string, unknown>): Promise<any>
}

export async function createTestHarness(): Promise<TestHarness> {
  const db = createBunSqliteD1()
  applyMigrations(db)
  const idp = await createMockOidcProvider()
  const env = {
    DB: db as unknown as D1Database,
    APP_NAME: 'AzKeep',
    APP_URL: TEST_ORIGIN,
    ENVIRONMENT: 'test',
    GOOGLE_CLIENT_ID: idp.clientId,
    GOOGLE_CLIENT_SECRET: idp.clientSecret,
    AUTH_COOKIE_SECRET: 'test-cookie-hmac-secret-not-production',
    OIDC_ISSUER: idp.issuer,
    OIDC_AUTH_ENDPOINT: `${idp.url}/authorize`,
    OIDC_TOKEN_ENDPOINT: `${idp.url}/token`,
    OIDC_JWKS_ENDPOINT: `${idp.url}/jwks`,
  } as unknown as AppEnv
  const executionContext = {
    waitUntil() {},
    passThroughOnException() {},
  } as unknown as ExecutionContext

  async function rawFetch(path: string, init: RequestInit & { jar?: CookieJar; csrf?: string } = {}) {
    const url = path.startsWith('http') ? path : `${TEST_ORIGIN}${path}`
    const headers = new Headers(init.headers)
    if (init.jar) {
      const cookie = init.jar.header()
      if (cookie) headers.set('cookie', cookie)
      const csrf = init.csrf ?? init.jar.get('azkeep_csrf')
      if (csrf) headers.set('x-csrf-token', csrf)
    }
    let body = init.body
    if (body !== undefined && typeof body !== 'string' && !(body instanceof Uint8Array)) {
      body = JSON.stringify(body)
      if (!headers.has('content-type')) headers.set('content-type', 'application/json')
    }
    const request = new Request(url, { ...init, headers, body: body as BodyInit | undefined })
    const response = await app.fetch(request, env, executionContext)
    if (init.jar) init.jar.applyResponse(response)
    return response
  }

  async function api<T = any>(
    jar: CookieJar,
    method: string,
    path: string,
    body?: unknown,
    options: { csrf?: string | null; headers?: Record<string, string> } = {},
  ): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = { origin: TEST_ORIGIN, ...(options.headers ?? {}) }
    const csrf = options.csrf === null ? undefined : options.csrf ?? jar.get('azkeep_csrf')
    if (csrf) headers['x-csrf-token'] = csrf
    const cookie = jar.header()
    if (cookie) headers.cookie = cookie
    const init: RequestInit = { method, headers }
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    const response = await app.fetch(new Request(`${TEST_ORIGIN}${path}`, init), env, executionContext)
    jar.applyResponse(response)
    let parsed: unknown = null
    const text = await response.text()
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = text
      }
    }
    return { status: response.status, body: parsed as T, response }
  }

  async function login(
    identity: MockIdentity,
    jar: CookieJar = new CookieJar(),
    options: { tokenOverrides?: MockTokenOverrides; prompt?: string } = {},
  ) {
    const startQuery = options.prompt ? `?prompt=${encodeURIComponent(options.prompt)}` : ''
    const startResponse = await rawFetch(`/api/auth/google${startQuery}`, { jar })
    if (startResponse.status !== 302) {
      throw new Error(`Expected /api/auth/google redirect, got ${startResponse.status}`)
    }
    const authUrl = new URL(startResponse.headers.get('location') as string)
    idp.nextIdentity = identity
    if (options.tokenOverrides) idp.nextTokenOverrides = options.tokenOverrides
    const authorizeResponse = await fetch(authUrl, { redirect: 'manual' })
    const callbackLocation = authorizeResponse.headers.get('location') as string
    const callbackUrl = new URL(callbackLocation)
    const callbackResponse = await rawFetch(`${callbackUrl.pathname}${callbackUrl.search}`, { jar })
    if (callbackResponse.status !== 302) {
      throw new Error(`Expected callback redirect, got ${callbackResponse.status}`)
    }
    const me = await api<any>(jar, 'GET', '/api/auth/me')
    if (me.status !== 200) {
      throw new Error(`Login did not create a session: ${me.status} ${JSON.stringify(me.body)}`)
    }
    return {
      jar,
      callbackLocation: callbackResponse.headers.get('location') as string,
      authUrl,
      user: me.body.data.user,
    }
  }

  async function createNote(jar: CookieJar, overrides: Record<string, unknown> = {}) {
    const body = {
      type: 'text',
      operation_id: crypto.randomUUID(),
      title: 'Catatan uji',
      body: 'Isi catatan uji',
      ...overrides,
    }
    const result = await api<any>(jar, 'POST', '/api/notes', body)
    if (result.status !== 201) {
      throw new Error(`createNote failed: ${result.status} ${JSON.stringify(result.body)}`)
    }
    return result.body.data.note
  }

  return {
    db,
    env,
    idp,
    executionContext,
    async close() {
      await idp.stop()
      db.close()
    },
    rawFetch,
    api,
    login,
    createNote,
  }
}
