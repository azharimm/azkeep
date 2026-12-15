import 'fake-indexeddb/auto'
import { afterEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  countRecoveryDraftsAcrossUsers,
  deleteUserDatabase,
  hasPendingRecoveryDrafts,
  saveRecoveryDraft,
} from '@/client/lib/idb'
import {
  evaluateUpdateSafety,
  getPwaInstallSnapshot,
  getPwaWorkSnapshot,
  isEditorWorkUncommitted,
  onRecoveryDraftsMayHaveChanged,
  promptPwaInstall,
  resetPwaInstallForTests,
  resetPwaWorkForTests,
  setEditorDirty,
  setScannedRecoveryDraftCount,
  setWorkspaceRecoveryDraftHint,
  subscribePwaWork,
} from '@/client/lib/pwa'
import type { RecoveryDraft } from '@/shared/schemas'

const root = path.resolve(import.meta.dir, '..', '..')
const ORIGIN = 'https://azkeep.test'

function makeDraft(userId: string, overrides: Partial<RecoveryDraft> = {}): RecoveryDraft {
  return {
    user_id: userId,
    note_id: null,
    base_revision: 0,
    operation_id: crypto.randomUUID(),
    payload: { type: 'text', title: 'Draft', body: 'Saved locally' },
    saved_at: '2026-12-15T00:00:00.000Z',
    ...overrides,
  }
}

afterEach(async () => {
  resetPwaWorkForTests()
  resetPwaInstallForTests()
})

describe('F14 PWA update safety contract', () => {
  test('only allows an update when online with no editor edits and zero recovery drafts', () => {
    expect(evaluateUpdateSafety({ online: true, editorDirty: false, recoveryDraftCount: 0 })).toEqual({
      safe: true,
      reasons: [],
    })
    expect(evaluateUpdateSafety({ online: false, editorDirty: false, recoveryDraftCount: 0 })).toEqual({
      safe: false,
      reasons: ['offline'],
    })
    expect(evaluateUpdateSafety({ online: true, editorDirty: true, recoveryDraftCount: 0 })).toEqual({
      safe: false,
      reasons: ['editor_dirty'],
    })
    expect(evaluateUpdateSafety({ online: true, editorDirty: false, recoveryDraftCount: 1 })).toEqual({
      safe: false,
      reasons: ['recovery_draft'],
    })
    expect(evaluateUpdateSafety({ online: false, editorDirty: true, recoveryDraftCount: 2 })).toEqual({
      safe: false,
      reasons: ['offline', 'editor_dirty', 'recovery_draft'],
    })
  })

  test('identifies uncommitted autosave statuses', () => {
    expect(isEditorWorkUncommitted('saving')).toBe(true)
    expect(isEditorWorkUncommitted('save_failed')).toBe(true)
    expect(isEditorWorkUncommitted('save_failed_draft_saved')).toBe(true)
    expect(isEditorWorkUncommitted('synced')).toBe(false)
    expect(isEditorWorkUncommitted('offline_read_only')).toBe(false)
    expect(isEditorWorkUncommitted(undefined)).toBe(false)
  })

  test('work registry tracks editor dirty state and draft hints without losing the max', () => {
    const snapshots: Array<{ editorDirtyCount: number; recoveryDraftCount: number }> = []
    const unsubscribe = subscribePwaWork(() => snapshots.push(getPwaWorkSnapshot()))

    setEditorDirty('editor:a', true)
    setEditorDirty('editor:b', true)
    setEditorDirty('editor:a', true)
    expect(getPwaWorkSnapshot()).toEqual({ editorDirtyCount: 2, recoveryDraftCount: 0 })
    setEditorDirty('editor:a', false)
    expect(getPwaWorkSnapshot().editorDirtyCount).toBe(1)
    setEditorDirty('editor:b', false)
    expect(getPwaWorkSnapshot().editorDirtyCount).toBe(0)

    let rescans = 0
    const stop = onRecoveryDraftsMayHaveChanged(() => {
      rescans += 1
    })
    setWorkspaceRecoveryDraftHint(2)
    expect(getPwaWorkSnapshot().recoveryDraftCount).toBe(2)
    setScannedRecoveryDraftCount(3)
    expect(getPwaWorkSnapshot().recoveryDraftCount).toBe(3)
    setWorkspaceRecoveryDraftHint(1)
    // Scan found 3 drafts; a smaller hint must never lower the safety guard.
    expect(getPwaWorkSnapshot().recoveryDraftCount).toBe(3)
    setScannedRecoveryDraftCount(0)
    expect(getPwaWorkSnapshot().recoveryDraftCount).toBe(1)
    setWorkspaceRecoveryDraftHint(-5)
    expect(getPwaWorkSnapshot().recoveryDraftCount).toBe(0)
    expect(rescans).toBeGreaterThanOrEqual(2)
    expect(snapshots.length).toBeGreaterThan(0)
    stop()
    unsubscribe()
  })

  test('install state is honest when no beforeinstallprompt event has fired', async () => {
    resetPwaInstallForTests()
    expect(getPwaInstallSnapshot()).toEqual({ canInstall: false, installed: false })
    expect(await promptPwaInstall()).toBe('unavailable')
  })
})

describe('F14 recovery draft scan across per-user caches', () => {
  test('finds drafts in any account database and ignores empty caches', async () => {
    const userA = crypto.randomUUID()
    const userB = crypto.randomUUID()
    const empty = crypto.randomUUID()
    try {
      await saveRecoveryDraft(userA, makeDraft(userA))
      await saveRecoveryDraft(userB, makeDraft(userB))
      await saveRecoveryDraft(userB, makeDraft(userB, { note_id: crypto.randomUUID() }))
      const counts = await countRecoveryDraftsAcrossUsers([userA, userB, empty])
      expect(counts.users).toBe(2)
      expect(counts.drafts).toBe(3)
      expect(await hasPendingRecoveryDrafts([userA, userB, empty])).toBe(true)
      await deleteUserDatabase(userA)
      await deleteUserDatabase(userB)
      await deleteUserDatabase(empty)
      expect(await countRecoveryDraftsAcrossUsers([])).toEqual({ users: 0, drafts: 0 })
      expect(await hasPendingRecoveryDrafts([])).toBe(false)
    } finally {
      await deleteUserDatabase(userA).catch(() => undefined)
      await deleteUserDatabase(userB).catch(() => undefined)
      await deleteUserDatabase(empty).catch(() => undefined)
    }
  })
})

describe('F14 manifest, icons and offline fallback assets', () => {
  test('manifest is installable with 192/512/maskable icons that exist with matching dimensions', async () => {
    const manifest = JSON.parse(
      readFileSync(path.join(root, 'public', 'manifest.webmanifest'), 'utf8'),
    ) as {
      name: string
      short_name: string
      start_url: string
      scope: string
      display: string
      theme_color: string
      background_color: string
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>
    }
    expect(manifest.name).toContain('AzKeep')
    expect(manifest.short_name).toBe('AzKeep')
    expect(manifest.start_url).toBe('/')
    expect(manifest.scope).toBe('/')
    expect(manifest.display).toBe('standalone')
    expect(manifest.theme_color).toMatch(/^#[0-9A-F]{6}$/i)
    expect(manifest.background_color).toMatch(/^#[0-9A-F]{6}$/i)

    const sizes = new Set(manifest.icons.map((icon) => `${icon.sizes}:${icon.purpose ?? 'any'}`))
    expect(sizes.has('192x192:any')).toBe(true)
    expect(sizes.has('512x512:any')).toBe(true)
    expect(sizes.has('512x512:maskable')).toBe(true)

    for (const icon of manifest.icons) {
      const file = path.join(root, 'public', icon.src.replace(/^\//, ''))
      const bytes = Buffer.from(readFileSync(file))
      if (icon.type === 'image/png') {
        // PNG signature + IHDR width/height (big endian).
        expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
        const width = bytes.readUInt32BE(16)
        const height = bytes.readUInt32BE(20)
        expect(`${width}x${height}`).toBe(icon.sizes)
      }
    }
  })

  test('offline fallback explains itself and supports EN/ID plus reduced motion', () => {
    const html = readFileSync(path.join(root, 'public', 'offline.html'), 'utf8')
    expect(html).toContain('id="main"')
    expect(html).toContain('navigator.language')
    expect(html).toContain('prefers-reduced-motion')
    expect(html).toContain('prefers-color-scheme: dark')
    expect(html).toContain('id="retry-btn"')
    expect(html).toContain('id="home-link"')
  })

  test('root layout links the manifest, icons, apple touch icon and theme colors', () => {
    const rootRoute = readFileSync(path.join(root, 'src/client/routes/__root.tsx'), 'utf8')
    expect(rootRoute).toContain("rel: 'manifest', href: '/manifest.webmanifest'")
    expect(rootRoute).toContain("rel: 'apple-touch-icon'")
    expect(rootRoute).toContain("name: 'theme-color'")
    expect(rootRoute).toContain('<PwaProvider>')
  })
})

// ── Service worker sandbox ───────────────────────────────────────────────────

class FakeCache {
  private entries = new Map<string, { url: URL; response: Response }>()

  private keyOf(request: FakeRequest | Request | string): string {
    const raw = typeof request === 'string' ? request : 'url' in request ? request.url : ''
    return new URL(raw, ORIGIN).toString()
  }

  async put(request: FakeRequest | Request | string, response: Response): Promise<void> {
    const raw = typeof request === 'string' ? request : 'url' in request ? request.url : ''
    const url = new URL(raw, ORIGIN)
    this.entries.set(url.toString(), { url, response: response.clone() })
  }

  async match(
    request: FakeRequest | Request | string,
    options?: { ignoreSearch?: boolean },
  ): Promise<Response | undefined> {
    const raw = typeof request === 'string' ? request : 'url' in request ? request.url : ''
    const url = new URL(raw, ORIGIN)
    if (!options?.ignoreSearch) {
      const exact = this.entries.get(url.toString())
      if (exact) return exact.response.clone()
    }
    for (const entry of this.entries.values()) {
      if (entry.url.pathname === url.pathname) return entry.response.clone()
    }
    return undefined
  }

  async addAll(requests: Array<Request | FakeRequest>): Promise<void> {
    for (const request of requests) {
      const response = await fetchImpl(request)
      if (!response.ok) throw new Error('addAll failed')
      await this.put(request, response)
    }
  }

  paths(): string[] {
    return [...this.entries.values()].map((entry) => entry.url.pathname + entry.url.search).sort()
  }
}

interface FakeRequest {
  url: string
  method?: string
  mode?: string
}

class FakeCaches {
  readonly store = new Map<string, FakeCache>()

  async open(name: string): Promise<FakeCache> {
    let cache = this.store.get(name)
    if (!cache) {
      cache = new FakeCache()
      this.store.set(name, cache)
    }
    return cache
  }

  async keys(): Promise<string[]> {
    return [...this.store.keys()]
  }

  async delete(name: string): Promise<boolean> {
    return this.store.delete(name)
  }
}

let fetchImpl: (input: FakeRequest | Request | string | URL) => Promise<Response> = async () =>
  new Response('not configured', { status: 500 })

function createSwSandbox(swCode: string) {
  const listeners = new Map<string, Array<(event: any) => void>>()
  const fetchCalls: string[] = []
  let offline = false
  const customResponses = new Map<string, Response>()
  const caches = new FakeCaches()
  const skipWaitingCalls: number[] = []
  let claimCalls = 0
  const postedMessages: unknown[] = []

  fetchImpl = async (input) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(raw, ORIGIN)
    fetchCalls.push(url.pathname + url.search)
    if (offline) throw new TypeError('Failed to fetch')
    const custom = customResponses.get(url.pathname)
    if (custom) return custom.clone()
    return new Response(`<html><body>${url.pathname}</body></html>`, {
      status: 200,
      headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=3600' },
    })
  }

  const fakeSelf = {
    location: { origin: ORIGIN, href: `${ORIGIN}/sw.js` },
    addEventListener(type: string, handler: (event: any) => void) {
      const list = listeners.get(type) ?? []
      list.push(handler)
      listeners.set(type, list)
    },
    skipWaiting() {
      skipWaitingCalls.push(1)
      return Promise.resolve()
    },
    clients: {
      async claim() {
        claimCalls += 1
      },
    },
  }

  const run = new Function('self', 'caches', 'fetch', swCode)
  run(fakeSelf, caches, fetchImpl)

  const dispatch = (type: string, event: any) => {
    for (const handler of listeners.get(type) ?? []) handler(event)
  }

  const lifecycleEvent = () => {
    const waits: Array<Promise<unknown>> = []
    return {
      event: {
        waitUntil(promise: Promise<unknown>) {
          waits.push(promise)
        },
      },
      settle: async () => {
        await Promise.all(waits)
      },
    }
  }

  return {
    caches,
    fetchCalls,
    skipWaitingCalls,
    get claimCalls() {
      return claimCalls
    },
    postedMessages,
    setOffline(value: boolean) {
      offline = value
    },
    setResponse(pathname: string, response: Response) {
      customResponses.set(pathname, response)
    },
    async install() {
      const lifecycle = lifecycleEvent()
      dispatch('install', lifecycle.event)
      await lifecycle.settle()
    },
    async activate() {
      const lifecycle = lifecycleEvent()
      dispatch('activate', lifecycle.event)
      await lifecycle.settle()
    },
    async message(data: unknown, withSource = true) {
      dispatch('message', {
        data,
        source: withSource
          ? {
              postMessage(message: unknown) {
                postedMessages.push(message)
              },
            }
          : undefined,
      })
    },
    async fetch(input: { path: string; method?: string; mode?: string }) {
      let responded: Promise<Response> | null = null
      let waitPromise: Promise<unknown> | null = null
      dispatch('fetch', {
        request: {
          url: new URL(input.path, ORIGIN).toString(),
          method: input.method ?? 'GET',
          mode: input.mode,
        },
        respondWith(promise: Promise<Response>) {
          responded = promise
        },
        waitUntil(promise: Promise<unknown>) {
          waitPromise = promise
        },
      })
      return {
        responded,
        response: async () => {
          if (!responded) throw new Error('respondWith was not called')
          return responded
        },
        settled: waitPromise ? await waitPromise : undefined,
      }
    },
  }
}

describe('F14 service worker static-shell contract', () => {
  const swCode = readFileSync(path.join(root, 'public', 'sw.js'), 'utf8')

  test('never references IndexedDB or private app data stores', () => {
    expect(swCode).not.toMatch(/indexedDB/)
    expect(swCode).toContain('NEVER')
    expect(swCode).toContain("SKIP_WAITING")
  })

  test('install precaches static shell only and never calls skipWaiting', async () => {
    const sw = createSwSandbox(swCode)
    await sw.install()
    expect(sw.skipWaitingCalls).toHaveLength(0)
    const shell = sw.caches.store.get('azkeep-sw-v4-1-shell')
    expect(shell).toBeDefined()
    const paths = shell?.paths() ?? []
    expect(paths).toContain('/offline.html')
    expect(paths).toContain('/manifest.webmanifest')
    expect(paths).toContain('/icons/icon-192.png')
    expect(paths).toContain('/icons/icon-512.png')
    expect(paths).toContain('/fonts/plus-jakarta-sans-latin.woff2')
    expect(paths).toContain('/')
    expect(paths.some((p) => p.startsWith('/api'))).toBe(false)
  })

  test('bypasses every /api/* request (never intercepts, never caches)', async () => {
    const sw = createSwSandbox(swCode)
    const before = sw.fetchCalls.length
    for (const path of ['/api/notes?cursor=1', '/api/auth/me', '/api/export', '/api', '/api/']) {
      const result = await sw.fetch({ path })
      expect(result.responded).toBeNull()
    }
    expect(sw.fetchCalls.length).toBe(before)
  })

  test('caches hashed and static assets at runtime and serves them offline', async () => {
    const sw = createSwSandbox(swCode)
    await sw.install()
    const onlineAsset = await sw.fetch({ path: '/assets/app-123.js' })
    expect((await onlineAsset.response()).status).toBe(200)
    const countAfterOnline = sw.fetchCalls.length

    sw.setOffline(true)
    const offlineAsset = await sw.fetch({ path: '/assets/app-123.js' })
    expect((await offlineAsset.response()).status).toBe(200)
    expect(sw.fetchCalls.length).toBe(countAfterOnline)
    const offlineIcon = await sw.fetch({ path: '/icons/icon-192.png' })
    expect((await offlineIcon.response()).status).toBe(200)
  })

  test('reloads visited navigations offline and falls back to offline.html for unvisited routes', async () => {
    const sw = createSwSandbox(swCode)
    await sw.install()
    await sw.fetch({ path: '/notes?label=work', mode: 'navigate' })
    await sw.fetch({ path: '/settings', mode: 'navigate' })

    sw.setOffline(true)
    const cachedNotes = await sw.fetch({ path: '/notes?label=other', mode: 'navigate' })
    const notesBody = await (await cachedNotes.response()).text()
    expect(notesBody).toContain('/notes')

    const unvisited = await sw.fetch({ path: '/never-opened', mode: 'navigate' })
    const offlineBody = await (await unvisited.response()).text()
    expect(offlineBody).toContain('/offline.html')
  })

  test('does not cache no-store responses or non-GET requests', async () => {
    const sw = createSwSandbox(swCode)
    await sw.install()
    sw.setResponse(
      '/assets/private.js',
      new Response('sensitive', { status: 200, headers: { 'cache-control': 'no-store' } }),
    )
    const privateAsset = await sw.fetch({ path: '/assets/private.js' })
    expect((await privateAsset.response()).status).toBe(200)
    sw.setOffline(true)
    await expect((await sw.fetch({ path: '/assets/private.js' })).response()).rejects.toThrow()

    const postResult = await sw.fetch({ path: '/notes', method: 'POST' })
    expect(postResult.responded).toBeNull()
  })

  test('activate cleans old caches, claims clients, and message activates waiting worker', async () => {
    const sw = createSwSandbox(swCode)
    await sw.caches.open('azkeep-sw-v3-shell')
    await sw.caches.open('unrelated-cache')
    await sw.install()
    await sw.activate()
    expect(sw.skipWaitingCalls).toHaveLength(0)
    expect(sw.claimCalls).toBe(1)
    const keys = await sw.caches.keys()
    expect(keys).not.toContain('azkeep-sw-v3-shell')
    expect(keys).toContain('unrelated-cache')
    expect(keys).toContain('azkeep-sw-v4-1-shell')

    await sw.message({ type: 'SKIP_WAITING' })
    expect(sw.skipWaitingCalls).toHaveLength(1)
    await sw.message({ type: 'GET_VERSION' })
    expect(sw.postedMessages).toContainEqual({ type: 'AZKEEP_SW_VERSION', version: 'azkeep-sw-v4-1' })
    await sw.message({ type: 'GET_VERSION' }, false)
    expect(sw.postedMessages).toHaveLength(1)
  })
})
