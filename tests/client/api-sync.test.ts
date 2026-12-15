import 'fake-indexeddb/auto'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { CLIENT_ERROR_CODES } from '@/shared/constants'
import { ApiClient } from '@/client/lib/api'
import {
  applySyncPageToCache,
  deleteUserDatabase,
  getCachedNote,
  getCachedNotes,
  getCachedLabels,
  getSyncState,
  listRecoveryDrafts,
  putCachedNote,
  saveRecoveryDraft,
  saveSyncState,
} from '@/client/lib/idb'
import { cacheAcknowledgedNotes, loadOfflineCache, syncUserNotes } from '@/client/lib/sync'
import {
  discardLocalAccount,
  logoutAndClearAccount,
  reconcileAuthenticatedUser,
  watchAuthEventsForUser,
} from '@/client/lib/session'
import { CookieJar, TEST_ORIGIN, createTestHarness, type TestHarness } from '../helpers/harness'

let h: TestHarness
const createdUsers = new Set<string>()

beforeAll(async () => {
  h = await createTestHarness()
})
afterAll(async () => {
  await h.close()
})

afterEach(async () => {
  for (const id of createdUsers) {
    await deleteUserDatabase(id).catch(() => undefined)
  }
  createdUsers.clear()
})

interface BrowserApiOptions {
  online?: () => boolean
  dropNextResponse?: boolean
  timeoutMs?: number
}

function createBrowserApi(jar: CookieJar, options: BrowserApiOptions = {}) {
  const state = {
    online: options.online ?? (() => true),
    dropNextResponse: options.dropNextResponse ?? false,
    calls: 0,
  }
  const api = new ApiClient({
    getCsrfToken: () => jar.get('azkeep_csrf'),
    isOnline: () => state.online(),
    timeoutMs: options.timeoutMs ?? 5_000,
    fetchImpl: async (input, init) => {
      state.calls += 1
      if (!state.online()) throw new TypeError('Failed to fetch')
      const path = typeof input === 'string' ? input : input instanceof URL ? `${input.pathname}${input.search}` : input.url
      const headers = new Headers(init?.headers)
      headers.set('origin', TEST_ORIGIN)
      const response = await h.rawFetch(path.startsWith('http') ? path : `${TEST_ORIGIN}${path}`, {
        method: init?.method,
        headers,
        body: init?.body as BodyInit | undefined,
        jar,
      })
      if (state.dropNextResponse) {
        state.dropNextResponse = false
        throw new TypeError('connection dropped before response was read')
      }
      return response
    },
  })
  return { api, state, jar }
}

async function loginBrowser(sub: string) {
  const jar = new CookieJar()
  const { user } = await h.login({ sub, email: `${sub}@example.test`, name: sub }, jar)
  createdUsers.add(user.id)
  return { jar, user, browser: createBrowserApi(jar) }
}

describe('ApiClient contract', () => {
  test('state-changing calls attach JSON and CSRF header, parse envelopes, and never use cache', async () => {
    const jar = new CookieJar()
    const { user } = await h.login({ sub: 'client-api', email: 'client-api@example.test', name: 'API' }, jar)
    createdUsers.add(user.id)
    let seen: RequestInit | undefined
    let seenUrl = ''
    const api = new ApiClient({
      getCsrfToken: () => jar.get('azkeep_csrf'),
      fetchImpl: async (input, init) => {
        seen = init
        seenUrl = String(input)
        return h.rawFetch(seenUrl, {
          method: init?.method,
          headers: { ...(init?.headers as Record<string, string>), origin: TEST_ORIGIN },
          body: init?.body as BodyInit | undefined,
          jar,
        })
      },
    })
    const me = await api.getMe()
    expect(me.ok).toBe(true)
    if (!me.ok) throw new Error('expected ok')
    expect(me.data.user).toMatchObject({ id: user.id, email: 'client-api@example.test' })
    expect(seen?.cache).toBe('no-store')
    expect(seen?.credentials).toBe('include')

    const created = await api.createNote({
      type: 'text',
      operation_id: crypto.randomUUID(),
      title: 'Dari klien',
      body: 'Isi klien',
    })
    expect(created.ok).toBe(true)
    if (!created.ok) throw new Error('expected ok')
    expect(created.status).toBe(201)
    expect(created.data.note.title).toBe('Dari klien')
    const headers = new Headers(seen?.headers)
    expect(headers.get('x-csrf-token')).toBe(jar.get('azkeep_csrf') as string)
    expect(headers.get('content-type')).toBe('application/json')
    expect(seenUrl).toBe('/api/notes')

    const stale = await api.updateNote(created.data.note.id, {
      operation_id: crypto.randomUUID(),
      base_revision: 2,
      title: 'Konflik',
    })
    expect(stale.ok).toBe(true)
    if (!stale.ok) throw new Error('expected ok')
    expect(stale.data.outcome).toBe('conflict')

    const invalid = await api.createNote({ type: 'text', operation_id: 'not-a-uuid', title: '', body: '' } as any)
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) {
      expect(invalid.status).toBe(422)
      expect(invalid.error.code).toBe('VALIDATION_ERROR')
      expect(invalid.error.details).toBeDefined()
    }
  })

  test('offline, network failure, timeout, and 401 produce structured client errors', async () => {
    await loginBrowser('client-errors')
    const offline = new ApiClient({
      getCsrfToken: () => undefined,
      isOnline: () => false,
      fetchImpl: async () => {
        throw new Error('must not fetch while offline')
      },
    })
    const blocked = await offline.createNote({
      type: 'text',
      operation_id: crypto.randomUUID(),
      title: 'Offline',
      body: 'Tidak boleh',
    })
    expect(blocked).toMatchObject({
      ok: false,
      status: null,
      error: { code: CLIENT_ERROR_CODES.OFFLINE_READ_ONLY },
    })

    const net = new ApiClient({
      getCsrfToken: () => undefined,
      isOnline: () => true,
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch')
      },
    })
    const netResult = await net.sync()
    expect(netResult).toMatchObject({ ok: false, status: null, error: { code: CLIENT_ERROR_CODES.NETWORK } })

    const slow = new ApiClient({
      getCsrfToken: () => undefined,
      isOnline: () => true,
      timeoutMs: 20,
      fetchImpl: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        }),
    })
    const timeout = await slow.sync()
    expect(timeout).toMatchObject({ ok: false, status: null, error: { code: CLIENT_ERROR_CODES.TIMEOUT } })
  })

  test('requests after session revocation report 401 UNAUTHORIZED', async () => {
    const { jar, browser } = await loginBrowser('client-401')
    const logout = await h.api<any>(jar, 'POST', '/api/auth/logout', {})
    expect(logout.status).toBe(200)
    const me = await browser.api.getMe()
    expect(me.ok).toBe(false)
    if (!me.ok) {
      expect(me.status).toBe(401)
      expect(me.error.code).toBe('UNAUTHORIZED')
    }
  })
})

describe('client sync engine', () => {
  test('paginates incremental sync into isolated IDB cache, strips deleted labels, and updates quota', async () => {
    const { jar, user, browser } = await loginBrowser('client-sync')
    const label = await h.api<any>(jar, 'POST', '/api/labels', { operation_id: crypto.randomUUID(), name: 'Kerja' })
    const labelId = label.body.data.label.id as string
    const notes: any[] = []
    for (let i = 0; i < 5; i += 1) {
      notes.push(await h.createNote(jar, { title: `Catatan ${i}`, body: `Isi ${i}`, labelIds: i === 0 ? [labelId] : [] }))
    }
    await h.api<any>(jar, 'POST', `/api/notes/${notes[1]!.id}/trash`, {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    await h.api<any>(jar, 'DELETE', `/api/notes/${notes[1]!.id}`, {
      operation_id: crypto.randomUUID(),
      base_revision: 2,
    })
    await h.api<any>(jar, 'DELETE', `/api/labels/${labelId}`, { operation_id: crypto.randomUUID() })

    // Before any sync, offline view reports no cache rather than pretending the account is empty.
    expect((await loadOfflineCache(user.id)).message).toBe('offline_no_cache')

    const result = await syncUserNotes(user.id, browser.api, { limit: 2 })
    expect(result.status).toBe('synced')
    expect(result.changed).toBe(true)
    expect(result.pages).toBeGreaterThan(1)
    const state = await getSyncState(user.id)
    expect(state?.is_complete).toBe(true)
    expect(state?.last_seq).toBe(state?.latest_seq)
    expect(state?.last_seq).toBeGreaterThan(0)

    const cached = await getCachedNotes(user.id)
    expect(cached.map((n) => n.id).sort()).toEqual(notes.filter((_, index) => index !== 1).map((n) => n.id).sort())
    expect(cached.some((n) => n.id === notes[1]!.id)).toBe(false)
    expect(await getCachedLabels(user.id)).toEqual([])
    // Deleted label is stripped from cached notes.
    const first = await getCachedNote(user.id, notes[0]!.id)
    expect(first).not.toBeNull()
    if (first) expect(first.labelIds).toEqual([])
    expect(state?.quota_usage.count).toBe(4)
    expect(state?.quota_usage.bytes).toBeGreaterThan(0)

    const offline = await loadOfflineCache(user.id)
    expect(offline.message).toBe('offline_ready')
    expect(offline.isComplete).toBe(true)
    expect(offline.snapshot.notes).toHaveLength(4)

    // Offline sync attempt leaves the cursor untouched and reports offline_read_only.
    browser.state.online = () => false
    const offlineRun = await syncUserNotes(user.id, browser.api)
    expect(offlineRun.status).toBe('offline_read_only')
    expect(await getSyncState(user.id)).toMatchObject({ last_seq: state?.last_seq, is_complete: true })
  })

  test('concurrent sync calls for one user share a single in-flight run (single-flight)', async () => {
    const { jar, user, browser } = await loginBrowser('client-singleflight')
    const note = await h.createNote(jar, { title: 'Satu', body: 'Satu' })
    const callsBefore = browser.state.calls
    const [first, second] = await Promise.all([
      syncUserNotes(user.id, browser.api),
      syncUserNotes(user.id, browser.api),
    ])
    expect(first).toEqual(second)
    expect(browser.state.calls - callsBefore).toBe(1)
    expect((await getCachedNotes(user.id)).map((n) => n.id)).toEqual([note.id])
    // After completion a new call runs again (the in-flight lock is released).
    const callsBeforeThird = browser.state.calls
    const third = await syncUserNotes(user.id, browser.api)
    expect(third.status).toBe('synced')
    expect(third.changed).toBe(false)
    expect(browser.state.calls - callsBeforeThird).toBe(1)
  })

  test('incomplete multi-page cache is marked offline_cache_incomplete until finished', async () => {
    const { user } = await loginBrowser('client-incomplete')
    await applySyncPageToCache(user.id, {
      cursor: 1,
      latest_seq: 3,
      require_full_resync: false,
      has_more: true,
      notes: [],
      labels: [],
      deleted_label_ids: [],
      tombstones: [],
    })
    const view = await loadOfflineCache(user.id)
    expect(view.message).toBe('offline_cache_incomplete')
    expect(view.isComplete).toBe(false)
    expect(view.hasAnyCache).toBe(true)
  })

  test('expired cursor triggers full resync snapshot that clears stale cache (F08 client)', async () => {
    const { jar, user, browser } = await loginBrowser('client-resync')
    const real = await h.createNote(jar, { title: 'Nyata', body: 'Ada di server' })
    const staleId = crypto.randomUUID()
    await putCachedNote(user.id, {
      id: staleId,
      type: 'text',
      title: 'Hantu cache',
      body: 'Harus hilang',
      color: 'default',
      pinned: false,
      labelIds: [],
      revision: 1,
      archived_at: null,
      deleted_at: null,
      conflict_of_id: null,
      created_at: '2026-12-15T10:00:00.000Z',
      updated_at: '2026-12-15T10:00:00.000Z',
    })
    // A cursor ahead of the server forces require_full_resync from the API.
    await saveSyncState(user.id, {
      last_seq: 1_000_000,
      latest_seq: 1_000_000,
      last_synced_at: '2026-12-15T10:00:00.000Z',
      quota_usage: { count: 1, bytes: 10 },
      is_complete: true,
    })
    const result = await syncUserNotes(user.id, browser.api)
    expect(result.status).toBe('synced')
    expect(result.pages).toBe(1)
    const state = await getSyncState(user.id)
    expect(state?.is_complete).toBe(true)
    expect(state?.last_seq).toBeLessThan(1_000_000)
    expect((await getCachedNotes(user.id)).map((n) => n.id)).toEqual([real.id])
    expect(await getCachedNote(user.id, staleId)).toBeNull()
  })

  test('401 during sync reports reauth_required without advancing cursor', async () => {
    const { jar, user, browser } = await loginBrowser('client-sync-401')
    await h.api<any>(jar, 'POST', '/api/auth/logout', {})
    const result = await syncUserNotes(user.id, browser.api)
    expect(result.status).toBe('reauth_required')
    expect(await getSyncState(user.id)).toBeNull()
  })

  test('cached quota refresh after acknowledged mutation updates count and bytes', async () => {
    const { jar, user, browser } = await loginBrowser('client-quota-refresh')
    await syncUserNotes(user.id, browser.api)
    expect((await getSyncState(user.id))?.quota_usage).toEqual({ count: 0, bytes: 0 })
    const note = await h.createNote(jar, { title: 'Baru', body: 'Isi baru' })
    await cacheAcknowledgedNotes(user.id, [note])
    const state = await getSyncState(user.id)
    expect(state?.quota_usage.count).toBe(1)
    expect(state?.quota_usage.bytes).toBeGreaterThan(0)
    expect((await getCachedNotes(user.id)).map((n) => n.id)).toEqual([note.id])
  })
})

describe('F13 session lifecycle: logout, account switch, multi-tab, drafts', () => {
  test('logout revokes server session, deletes only that user database, and notifies other tabs', async () => {
    const a = await loginBrowser('client-logout-a')
    const b = await loginBrowser('client-logout-b')
    await putCachedNote(a.user.id, await h.createNote(a.jar, { title: 'A', body: 'A' }))
    await saveRecoveryDraft(a.user.id, {
      user_id: a.user.id,
      note_id: null,
      base_revision: 0,
      operation_id: crypto.randomUUID(),
      payload: { type: 'text', title: 'Draf A', body: 'Rahasia A' },
      saved_at: '2026-12-15T10:00:00.000Z',
    })
    await putCachedNote(b.user.id, await h.createNote(b.jar, { title: 'B', body: 'B' }))

    const seen: string[] = []
    const stop = watchAuthEventsForUser(a.user.id, {
      onSignedOut: (event) => seen.push(`${event.type}:${event.user_id}`),
    })
    try {
      const result = await logoutAndClearAccount(a.user.id, a.browser.api)
      expect(result).toEqual({ ok: true })
      expect((await a.browser.api.getMe()).ok).toBe(false)
      expect(await getCachedNotes(a.user.id)).toEqual([])
      expect(await listRecoveryDrafts(a.user.id)).toEqual([])
      expect(await getSyncState(a.user.id)).toBeNull()
      // B is unaffected.
      expect((await getCachedNotes(b.user.id)).length).toBe(1)
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(seen).toContain(`logout:${a.user.id}`)
    } finally {
      stop()
    }
  })

  test('account switch purges the previous account cache/drafts and new account cannot see or send old drafts', async () => {
    const a = await loginBrowser('client-switch-a')
    const b = await loginBrowser('client-switch-b')
    const draftOp = crypto.randomUUID()
    await putCachedNote(a.user.id, await h.createNote(a.jar, { title: 'Rahasia A', body: 'Isi A' }))
    await saveRecoveryDraft(a.user.id, {
      user_id: a.user.id,
      note_id: null,
      base_revision: 0,
      operation_id: draftOp,
      payload: { type: 'text', title: 'Draf A tertunda', body: 'Jangan dikirim ke B' },
      saved_at: '2026-12-15T10:00:00.000Z',
    })

    const signedOut: string[] = []
    const stop = watchAuthEventsForUser(a.user.id, { onSignedOut: (event) => signedOut.push(event.type) })
    try {
      const switched = await reconcileAuthenticatedUser(a.user.id, b.user.id)
      expect(switched).toEqual({ switched: true })
      // Same user reconciliation is a no-op and never deletes data.
      await putCachedNote(b.user.id, await h.createNote(b.jar, { title: 'B', body: 'B' }))
      expect(await reconcileAuthenticatedUser(b.user.id, b.user.id)).toEqual({ switched: false })
      expect((await getCachedNotes(b.user.id)).length).toBe(1)

      // Old DB is gone; B's cache has no A data.
      expect(await getCachedNotes(a.user.id)).toEqual([])
      expect(await listRecoveryDrafts(a.user.id)).toEqual([])
      expect(await listRecoveryDrafts(b.user.id)).toEqual([])
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(signedOut).toContain('session_switched')
    } finally {
      stop()
    }

    // Creating notes as B only counts B's account; A's note count stays 1.
    const bNote = await b.browser.api.createNote({
      type: 'text',
      operation_id: draftOp,
      title: 'Draf B',
      body: 'Milik B',
    })
    expect(bNote.ok).toBe(true)
    if (bNote.ok) expect(bNote.data.note.title).toBe('Draf B')
    const meA = await h.api<any>(a.jar, 'GET', '/api/auth/me')
    const meB = await h.api<any>(b.jar, 'GET', '/api/auth/me')
    expect(meA.body.data.quota.noteCount).toBe(1)
    expect(meB.body.data.quota.noteCount).toBe(2)
  })

  test('discardLocalAccount works offline but clears local data and notifies tabs', async () => {
    const a = await loginBrowser('client-offline-logout')
    const note = await h.createNote(a.jar, { title: 'Cache', body: 'Cache' })
    await putCachedNote(a.user.id, note)
    const seen: string[] = []
    const stop = watchAuthEventsForUser(a.user.id, { onSignedOut: (e) => seen.push(e.type) })
    try {
      await discardLocalAccount(a.user.id)
      expect(await getCachedNotes(a.user.id)).toEqual([])
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(seen).toContain('logout')
    } finally {
      stop()
    }
  })
})
