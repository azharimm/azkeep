import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { CookieJar, createTestHarness, type TestHarness } from '../helpers/harness'

let h: TestHarness

beforeAll(async () => {
  h = await createTestHarness()
})
afterAll(async () => {
  await h.close()
})

async function loginAs(sub: string, jar = new CookieJar()) {
  const { user } = await h.login({ sub, email: `${sub}@example.test`, name: sub }, jar)
  return { jar, user }
}

describe('F02 cross-account isolation', () => {
  test('notes, labels, tombstones, quotas, and cursors never leak between accounts', async () => {
    const a = await loginAs('iso-a')
    const b = await loginAs('iso-b')

    const labelA = await h.api<any>(a.jar, 'POST', '/api/labels', {
      operation_id: crypto.randomUUID(),
      name: 'Rahasia A',
    })
    expect(labelA.status).toBe(201)
    const labelAId = labelA.body.data.label.id as string

    const noteA = await h.createNote(a.jar, { title: 'Catatan A', body: 'Hanya untuk A', labelIds: [labelAId] })
    const secondA = await h.createNote(a.jar, { title: 'Kedua A', body: 'A lagi' })
    // Trash + permanently delete the second note to create an A tombstone.
    await h.api<any>(a.jar, 'POST', `/api/notes/${secondA.id}/trash`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    await h.api<any>(a.jar, 'DELETE', `/api/notes/${secondA.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 2,
    })

    const noteB = await h.createNote(b.jar, { title: 'Catatan B', body: 'Hanya untuk B' })
    const labelB = await h.api<any>(b.jar, 'POST', '/api/labels', {
      operation_id: crypto.randomUUID(),
      name: 'Rahasia B',
    })
    const labelBId = labelB.body.data.label.id as string

    // Identity and quota are independent.
    const meA = await h.api<any>(a.jar, 'GET', '/api/auth/me')
    const meB = await h.api<any>(b.jar, 'GET', '/api/auth/me')
    expect(meA.body.data.user.id).not.toBe(meB.body.data.user.id)
    expect(meA.body.data.quota.noteCount).toBe(1)
    expect(meB.body.data.quota.noteCount).toBe(1)

    // B cannot read, edit, mutate, or delete A's note by ID.
    expect((await h.api<any>(b.jar, 'GET', `/api/notes/${noteA.id}`)).status).toBe(404)
    expect(
      (await h.api<any>(b.jar, 'PATCH', `/api/notes/${noteA.id}`, {
        operation_id: crypto.randomUUID(),
        base_revision: 1,
        title: 'Dibajak B',
      })).status,
    ).toBe(404)
    for (const action of ['archive', 'unarchive', 'trash', 'restore']) {
      const response = await h.api<any>(b.jar, 'POST', `/api/notes/${noteA.id}/${action}`, {
        operation_id: crypto.randomUUID(),
        base_revision: 1,
      })
      expect(response.status).toBe(404)
    }
    expect(
      (await h.api<any>(b.jar, 'DELETE', `/api/notes/${noteA.id}`, {
        operation_id: crypto.randomUUID(),
        base_revision: 1,
      })).status,
    ).toBe(404)
    // A's trashed-then-deleted note ID is unknown to B (no cross-account tombstone lookup).
    expect(
      (await h.api<any>(b.jar, 'PATCH', `/api/notes/${secondA.id}`, {
        operation_id: crypto.randomUUID(),
        base_revision: 2,
        title: 'Coba resurrect',
      })).status,
    ).toBe(404)
    // A's note and label relation are untouched.
    const stillA = await h.api<any>(a.jar, 'GET', `/api/notes/${noteA.id}`)
    expect(stillA.body.data.note).toMatchObject({ title: 'Catatan A', revision: 1, labelIds: [labelAId] })

    // B cannot rename or delete A's label, nor attach it to a B note.
    expect(
      (await h.api<any>(b.jar, 'PATCH', `/api/labels/${labelAId}`, {
        operation_id: crypto.randomUUID(),
        name: 'Dibajak',
      })).status,
    ).toBe(404)
    expect((await h.api<any>(b.jar, 'DELETE', `/api/labels/${labelAId}`, { operation_id: crypto.randomUUID() })).status).toBe(404)
    expect(
      (await h.api<any>(b.jar, 'POST', '/api/notes', {
        type: 'text',
        operation_id: crypto.randomUUID(),
        title: 'Pakai label A',
        body: 'x',
        labelIds: [labelAId],
      })).status,
    ).toBe(422)
    expect(
      (await h.api<any>(b.jar, 'PATCH', `/api/notes/${noteB.id}`, {
        operation_id: crypto.randomUUID(),
        base_revision: 1,
        labelIds: [labelAId],
      })).status,
    ).toBe(422)
    expect(
      (await h.api<any>(a.jar, 'PATCH', `/api/notes/${noteA.id}`, {
        operation_id: crypto.randomUUID(),
        base_revision: 1,
        labelIds: [labelBId],
      })).status,
    ).toBe(422)
    // A's conflict copy cannot capture B's labels either.
    expect(
      (await h.api<any>(a.jar, 'PATCH', `/api/notes/${noteA.id}`, {
        operation_id: crypto.randomUUID(),
        base_revision: 0,
        labelIds: [labelBId],
      })).status,
    ).toBe(422)

    // Sync snapshots are strictly scoped to the authenticated user.
    const syncA = await h.api<any>(a.jar, 'GET', '/api/notes/sync?cursor=0&limit=500')
    const syncB = await h.api<any>(b.jar, 'GET', '/api/notes/sync?cursor=0&limit=500')
    expect(syncA.body.data.notes.map((n: any) => n.id)).toEqual([noteA.id])
    expect(syncA.body.data.labels.map((l: any) => l.id)).toEqual([labelAId])
    expect(syncA.body.data.tombstones.map((t: any) => t.entity_id)).toEqual([secondA.id])
    expect(syncB.body.data.notes.map((n: any) => n.id)).toEqual([noteB.id])
    expect(syncB.body.data.labels.map((l: any) => l.id)).toEqual([labelBId])
    expect(syncB.body.data.tombstones).toEqual([])
    expect(JSON.stringify(syncB.body.data)).not.toContain('Catatan A')
    expect(JSON.stringify(syncB.body.data)).not.toContain('Rahasia A')
    expect(JSON.stringify(syncA.body.data)).not.toContain('Catatan B')

    // Using A's cursor sequence while authenticated as B never reveals A's rows or tombstones.
    const latestA = syncA.body.data.latest_seq as number
    const syncBWithA = await h.api<any>(b.jar, 'GET', `/api/notes/sync?cursor=${latestA}`)
    expect(syncBWithA.status).toBe(200)
    expect(JSON.stringify(syncBWithA.body.data)).not.toContain('Catatan A')
    expect(JSON.stringify(syncBWithA.body.data)).not.toContain('Rahasia A')
    expect(syncBWithA.body.data.notes.every((n: any) => n.id === noteB.id)).toBe(true)
    expect(syncBWithA.body.data.tombstones.every((t: any) => t.entity_id !== secondA.id)).toBe(true)

    // Operation IDs are namespaced per account: B creating with the same operation_id as A is independent.
    const sharedOp = crypto.randomUUID()
    const cA = await h.api<any>(a.jar, 'POST', '/api/notes', {
      type: 'text',
      operation_id: sharedOp,
      title: 'Op bersama A',
      body: 'A',
    })
    const cB = await h.api<any>(b.jar, 'POST', '/api/notes', {
      type: 'text',
      operation_id: sharedOp,
      title: 'Op bersama B',
      body: 'B',
    })
    expect(cA.status).toBe(201)
    expect(cB.status).toBe(201)
    expect(cA.body.data.note.id).not.toBe(cB.body.data.note.id)
    expect(cB.body.data.note.title).toBe('Op bersama B')
    // B replaying sharedOp returns B's note, never A's.
    const replayB = await h.api<any>(b.jar, 'POST', '/api/notes', { type: 'text', operation_id: sharedOp, title: 'abaikan', body: 'b' })
    expect(replayB.status).toBe(200)
    expect(replayB.body.data.note.id).toBe(cB.body.data.note.id)
  })

  test('session tokens are account-bound and revoked on rotation, logout, and expired sessions', async () => {
    const a = await loginAs('session-a')
    const tokenA = a.jar.get('azkeep_session') as string
    const cookieA = `azkeep_session=${tokenA}`

    // Anonymous and forged cookies are rejected.
    expect((await h.rawFetch('/api/auth/me', { headers: { cookie: 'azkeep_session=forged' } })).status).toBe(401)
    expect((await h.rawFetch('/api/notes/sync?cursor=0')).status).toBe(401)
    expect((await h.rawFetch('/api/notes', { method: 'POST' })).status).toBe(401)

    // Logging in as B in the same browser rotates the cookie and revokes A's server session.
    const previousCookie = a.jar.setCookieHistory.length
    const b = await loginAs('session-b', a.jar)
    expect(b.user.id).not.toBe(a.user.id)
    const tokenB = a.jar.get('azkeep_session') as string
    expect(tokenB).not.toBe(tokenA)
    expect(a.jar.setCookieHistory.slice(previousCookie).some((line) => line.startsWith('azkeep_session=') && line.includes('HttpOnly'))).toBe(true)
    // Replaying A's old cookie directly gets 401 and cannot read A's data.
    const replay = await h.rawFetch('/api/auth/me', { headers: { cookie: cookieA, origin: 'http://localhost:3000' } })
    expect(replay.status).toBe(401)
    const replaySync = await h.rawFetch('/api/notes/sync?cursor=0', { headers: { cookie: cookieA } })
    expect(replaySync.status).toBe(401)
    // Current cookie acts as B.
    const me = await h.api<any>(a.jar, 'GET', '/api/auth/me')
    expect(me.body.data.user.id).toBe(b.user.id)

    // After logout, the token cannot be reused.
    const currentToken = a.jar.get('azkeep_session') as string
    const logout = await h.api<any>(a.jar, 'POST', '/api/auth/logout', {})
    expect(logout.status).toBe(200)
    expect((await h.rawFetch('/api/auth/me', { headers: { cookie: `azkeep_session=${currentToken}` } })).status).toBe(401)

    // An expired session row is rejected even if its cookie is presented.
    const c = await loginAs('session-expired')
    const expiredToken = c.jar.get('azkeep_session') as string
    await h.db
      .prepare("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE user_id = ?")
      .bind(c.user.id)
      .run()
    expect((await h.rawFetch('/api/auth/me', { headers: { cookie: `azkeep_session=${expiredToken}` } })).status).toBe(401)
    expect((await h.rawFetch('/api/notes/sync?cursor=0', { headers: { cookie: `azkeep_session=${expiredToken}` } })).status).toBe(401)
  })

  test('error logs never include note titles, bodies, labels, emails, or tokens', async () => {
    const spies = [
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'info').mockImplementation(() => {}),
      spyOn(console, 'warn').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    ]
    try {
      const a = await loginAs('log-a')
      const secretTitle = 'Judul rahasia XYZ-991'
      const secretBody = 'Isi rahasia XYZ-992'
      const created = await h.api<any>(a.jar, 'POST', '/api/notes', {
        type: 'text',
        operation_id: crypto.randomUUID(),
        title: secretTitle,
        body: secretBody,
      })
      expect(created.status).toBe(201)
      // Trigger an error path with invalid input and conflict path.
      await h.api<any>(a.jar, 'POST', '/api/notes', {
        type: 'text',
        operation_id: 'bad-op',
        title: secretTitle,
        body: secretBody,
      })
      await h.api<any>(a.jar, 'PATCH', `/api/notes/${created.body.data.note.id}`, {
        operation_id: crypto.randomUUID(),
        base_revision: 0,
        title: secretTitle,
      })
      await h.api<any>(a.jar, 'POST', '/api/auth/google')
      const logged = spies.flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(' '))).join('\n')
      for (const secret of [secretTitle, secretBody, 'log-a@example.test', a.jar.get('azkeep_session') as string, a.jar.get('azkeep_csrf') as string]) {
        expect(logged).not.toContain(secret)
      }
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })
})
