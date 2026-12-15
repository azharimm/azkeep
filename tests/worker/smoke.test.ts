import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { CookieJar, createTestHarness, type TestHarness } from '../helpers/harness'

let h: TestHarness

beforeAll(async () => {
  h = await createTestHarness()
})
afterAll(async () => {
  await h.close()
})

describe('phase 1 smoke', () => {
  test('login -> me -> create -> sync -> logout', async () => {
    const jar = new CookieJar()
    const { user, authUrl, callbackLocation } = await h.login(
      { sub: 'smoke-sub', email: 'smoke@example.test', name: 'Smoke' },
      jar,
    )
    expect(user.email).toBe('smoke@example.test')
    expect(callbackLocation).toBe('/notes')
    expect(authUrl.searchParams.get('scope')).toBe('openid email profile')
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authUrl.searchParams.get('code_challenge')).toBeTruthy()
    expect(authUrl.searchParams.get('nonce')).toBeTruthy()
    expect(authUrl.searchParams.get('state')).toBeTruthy()

    const created = await h.api<any>(jar, 'POST', '/api/notes', {
      type: 'text',
      operation_id: crypto.randomUUID(),
      title: 'Halo',
      body: 'Dunia 🌏',
    })
    expect(created.status).toBe(201)
    expect(created.body.data.note.title).toBe('Halo')

    const sync = await h.api<any>(jar, 'GET', '/api/notes/sync?cursor=0')
    expect(sync.status).toBe(200)
    expect(sync.body.data.notes).toHaveLength(1)
    expect(sync.body.data.require_full_resync).toBe(false)

    const patched = await h.api<any>(jar, 'PATCH', `/api/notes/${created.body.data.note.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      body: 'Dunia baru',
    })
    expect(patched.status).toBe(200)
    expect(patched.body.data.outcome).toBe('updated')
    expect(patched.body.data.note.revision).toBe(2)

    const logout = await h.api<any>(jar, 'POST', '/api/auth/logout')
    expect(logout.status).toBe(200)
    expect(jar.get('azkeep_session')).toBeUndefined()
    const meAfter = await h.api<any>(jar, 'GET', '/api/auth/me')
    expect(meAfter.status).toBe(401)
  })
})
