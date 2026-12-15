/**
 * Phase 4 E2E acceptance (F01–F17) against the built Worker preview.
 *
 * This suite builds the app, starts a mock OIDC provider + `scripts/preview.ts`
 * on a free localhost port with a throwaway SQLite database, then drives real
 * Chromium through Playwright for offline toggles, multi-tab logout, PWA
 * installability/update guards, EN/ID switching, keyboard/a11y checks and axe
 * scans in Light and Dark themes.
 */
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import AxeBuilder from '@axe-core/playwright'
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type BrowserContext, type Download, type Page } from 'playwright'
import { createMockOidcProvider, type MockIdentity, type MockOidcProvider } from '../helpers/mock-oidc'

const repo = path.resolve(import.meta.dir, '..', '..')
const SW_FILE = path.join(repo, 'dist', 'client', 'sw.js')
setDefaultTimeout(90_000)

let BASE = ''
let dbPath = ''
let tempDir = ''
let browser: Browser
let idp: MockOidcProvider
let preview: ReturnType<typeof Bun.spawn>
let originalSw = ''
const contexts = new Set<BrowserContext>()

function findChromium(): string {
  const candidates: string[] = []
  if (process.env.CHROMIUM_PATH) candidates.push(process.env.CHROMIUM_PATH)
  try {
    candidates.push(chromium.executablePath())
  } catch {
    // Default executable resolution may fail; fall through to cached browsers.
  }
  const roots = [
    '/data/.cache/ms-playwright',
    path.join(process.env.HOME ?? '', '.cache', 'ms-playwright'),
  ]
  for (const root of roots) {
    if (!root || !existsSync(root)) continue
    for (const entry of readdirSync(root).sort().reverse()) {
      if (!entry.startsWith('chromium-')) continue
      for (const arch of ['chrome-linux', 'chrome-linux64', 'chrome-linux-arm64']) {
        candidates.push(path.join(root, entry, arch, 'chrome'))
      }
      for (const arch of readdirSync(path.join(root, entry)).filter((name) => name.startsWith('chrome-linux'))) {
        candidates.push(path.join(root, entry, arch, 'chrome'))
      }
    }
  }
  const found = candidates.find((candidate) => existsSync(candidate))
  if (!found) throw new Error('No Chromium executable found for Playwright E2E tests.')
  return found
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function waitForPreview(): Promise<void> {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      const response = await fetch(`${BASE}/api/health`)
      if (response.ok) return
    } catch {
      // Keep polling until the preview server is ready.
    }
    await Bun.sleep(100)
  }
  throw new Error('Built preview did not become ready in time.')
}

beforeAll(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'azkeep-e2e-'))
  dbPath = path.join(tempDir, 'preview.sqlite')

  const build = Bun.spawnSync(['bun', 'run', 'build'], {
    cwd: repo,
    env: { ...process.env, NODE_ENV: 'production' },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (build.exitCode !== 0) {
    throw new Error(`bun run build failed:\n${new TextDecoder().decode(build.stderr)}`)
  }
  originalSw = readFileSync(SW_FILE, 'utf8')

  idp = await createMockOidcProvider()
  const port = await freePort()
  BASE = `http://localhost:${port}`
  preview = Bun.spawn(['bun', 'scripts/preview.ts'], {
    cwd: repo,
    env: {
      ...process.env,
      PORT: String(port),
      APP_URL: BASE,
      AZKEEP_PREVIEW_DB: dbPath,
      GOOGLE_CLIENT_ID: idp.clientId,
      GOOGLE_CLIENT_SECRET: idp.clientSecret,
      AUTH_COOKIE_SECRET: 'azkeep-e2e-cookie-secret-0123456789abcdef',
      OIDC_ISSUER: idp.issuer,
      OIDC_AUTH_ENDPOINT: `${idp.url}/authorize`,
      OIDC_TOKEN_ENDPOINT: `${idp.url}/token`,
      OIDC_JWKS_ENDPOINT: `${idp.url}/jwks`,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  await waitForPreview()

  browser = await chromium.launch({
    executablePath: findChromium(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
}, { timeout: 240_000 })

afterEach(async () => {
  if (existsSync(SW_FILE) && originalSw) writeFileSync(SW_FILE, originalSw)
  for (const context of contexts) {
    await context.close().catch(() => undefined)
  }
  contexts.clear()
})

afterAll(async () => {
  await browser?.close().catch(() => undefined)
  preview?.kill()
  await idp?.stop().catch(() => undefined)
  if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true })
})

async function openContext(
  options: Parameters<Browser['newContext']>[0] = {},
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    acceptDownloads: true,
    ...options,
  })
  contexts.add(context)
  return context
}

function uniqueIdentity(tag: string): MockIdentity {
  const suffix = crypto.randomUUID().slice(0, 8)
  return {
    sub: `${tag}-${suffix}`,
    email: `${tag}-${suffix}@example.test`,
    name: `E2E ${tag}`,
  }
}

async function waitNotesReady(page: Page): Promise<void> {
  await page.locator('input[aria-label="Search notes"]').waitFor({ state: 'visible', timeout: 25_000 })
}

async function login(page: Page, identity: MockIdentity): Promise<void> {
  idp.nextIdentity = identity
  await page.goto(`${BASE}/auth`, { waitUntil: 'domcontentloaded' })
  const button = page.locator('a.gsi-btn').first()
  await button.waitFor({ state: 'visible', timeout: 20_000 })
  await button.click()
  await page.waitForURL(/\/notes(?:\?|$)/, { timeout: 30_000 })
  await waitNotesReady(page)
}

interface ApiResponse {
  status: number
  data: any
}

async function apiFetch(
  page: Page,
  requestPath: string,
  method = 'GET',
  body?: unknown,
): Promise<ApiResponse> {
  return page.evaluate(
    async ({ requestPath: target, method: verb, body: payload }) => {
      const match = document.cookie.match(/(?:^|;\s*)azkeep_csrf=([^;]+)/)
      const csrf = match?.[1] ? decodeURIComponent(match[1]) : ''
      const headers: Record<string, string> = {}
      if (payload !== undefined) headers['Content-Type'] = 'application/json'
      if (verb !== 'GET' && verb !== 'HEAD' && csrf) headers['X-CSRF-Token'] = csrf
      const response = await fetch(target, {
        method: verb,
        headers,
        credentials: 'same-origin',
        body: payload === undefined ? undefined : JSON.stringify(payload),
      })
      let data: unknown = null
      try {
        data = await response.json()
      } catch {
        // Response had no JSON body.
      }
      return { status: response.status, data }
    },
    { requestPath, method, body },
  )
}

async function createNoteApi(
  page: Page,
  overrides: Record<string, unknown> = {},
): Promise<any> {
  const response = await apiFetch(page, '/api/notes', 'POST', {
    type: 'text',
    operation_id: crypto.randomUUID(),
    title: 'Catatan E2E',
    body: 'Isi catatan E2E',
    color: 'default',
    pinned: false,
    labelIds: [],
    ...overrides,
  })
  expect(response.status, JSON.stringify(response.data)).toBe(201)
  return response.data.data.note
}

async function waitPill(page: Page, text: string | RegExp, timeout = 25_000): Promise<void> {
  await page.waitForFunction(
    (wanted) => {
      const pills = [...document.querySelectorAll('.sync-pill')]
      return pills.some((pill) => {
        const label = pill.textContent ?? ''
        return typeof wanted === 'string' ? label.includes(wanted) : new RegExp(wanted.source, wanted.flags).test(label)
      })
    },
    text,
    { timeout },
  )
}

async function waitSynced(page: Page): Promise<void> {
  await waitPill(page, 'Synced')
}

async function waitForLocation(page: Page, pattern: RegExp, timeout = 25_000): Promise<void> {
  await page.waitForFunction(
    (source) => new RegExp(source).test(location.pathname + location.search),
    pattern.source,
    { timeout, polling: 100 },
  )
}

async function waitForServerNote(
  page: Page,
  noteId: string,
  predicate: (note: any) => boolean,
  timeout = 15_000,
): Promise<any> {
  const deadline = Date.now() + timeout
  let last: any = null
  while (Date.now() < deadline) {
    const response = await apiFetch(page, `/api/notes/${noteId}`)
    if (response.status === 200) {
      last = response.data.data.note
      if (predicate(last)) return last
    }
    await Bun.sleep(150)
  }
  throw new Error(`Server note ${noteId} did not reach expected state; last=${JSON.stringify(last)}`)
}

async function readDownload(download: Download): Promise<string> {
  const file = await download.path()
  expect(file).toBeTruthy()
  return readFileSync(file as string, 'utf8')
}

async function browserDbNames(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    if (!('databases' in indexedDB)) return []
    const list = await indexedDB.databases()
    return list.map((entry) => entry.name ?? '').filter(Boolean).sort()
  })
}

async function ensureServiceWorkerControlled(page: Page): Promise<void> {
  await page.waitForFunction(
    async () => {
      if (!('serviceWorker' in navigator)) return false
      const registration = await navigator.serviceWorker.ready
      return Boolean(registration.active)
    },
    null,
    { timeout: 25_000 },
  )
  const hasController = async () =>
    page.evaluate(() => Boolean(navigator.serviceWorker.controller)).catch(() => false)
  if (!(await hasController())) {
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, {
      timeout: 10_000,
    }).catch(async () => {
      await page.reload({ waitUntil: 'load' })
      await waitNotesReady(page).catch(() => undefined)
    })
  }
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, {
    timeout: 25_000,
  })
}

async function cacheSnapshot(page: Page): Promise<{
  names: string[]
  entries: Array<{ cache: string; url: string }>
}> {
  return page.evaluate(async () => {
    const names = (await caches.keys()).sort()
    const entries: Array<{ cache: string; url: string }> = []
    for (const name of names) {
      const cache = await caches.open(name)
      for (const request of await cache.keys()) {
        entries.push({ cache: name, url: request.url })
      }
    }
    return { names, entries }
  })
}

function mutateBuiltSwForUpdate(version: string): void {
  const updated = originalSw
    .replace(/const SW_VERSION = '[^']+'/, `const SW_VERSION = '${version}'`)
    .concat(`\n// e2e update marker ${version} ${crypto.randomUUID()}\n`)
  writeFileSync(SW_FILE, updated)
}

async function makePendingDraft(
  page: Page,
  context: BrowserContext,
  noteId: string,
  marker: string,
): Promise<string> {
  await page.goto(`${BASE}/editor/${noteId}`, { waitUntil: 'domcontentloaded' })
  const body = page.locator('textarea[aria-label="Note body"]')
  await body.waitFor({ state: 'visible', timeout: 20_000 })
  await page.waitForFunction(
    () => {
      const area = document.querySelector('textarea[aria-label="Note body"]') as HTMLTextAreaElement | null
      return Boolean(area && area.value.length > 0 && !area.disabled)
    },
    null,
    { timeout: 20_000 },
  )
  const original = await body.inputValue()
  const nextValue = `${original} ${marker}`
  await body.fill(nextValue)
  // Drop the connection before the ~1s debounce fires so the failed save is secured as a draft.
  await context.setOffline(true)
  await page.locator('section.draft-panel').waitFor({ state: 'visible', timeout: 25_000 })
  await context.setOffline(false)
  await page.waitForFunction(() => navigator.onLine === true, null, { timeout: 10_000 })
  return nextValue
}

// ── F01 ─────────────────────────────────────────────────────────────────────

describe('F01 Google OIDC login', () => {
  test('F01 login uses minimal scope + PKCE and cancelled/invalid callbacks create no session', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await page.goto(`${BASE}/auth`, { waitUntil: 'domcontentloaded' })
    const gsi = page.locator('a.gsi-btn').first()
    await gsi.waitFor({ state: 'visible', timeout: 20_000 })

    const identity = uniqueIdentity('f01')
    idp.nextIdentity = identity
    await gsi.click()
    await page.waitForURL(/\/notes(?:\?|$)/, { timeout: 30_000 })
    await waitNotesReady(page)

    const authorize = idp.authorizeRequests.at(-1)
    expect(authorize).toBeTruthy()
    expect(authorize?.searchParams.get('scope')).toBe('openid email profile')
    expect(authorize?.searchParams.get('response_type')).toBe('code')
    expect(authorize?.searchParams.get('code_challenge_method')).toBe('S256')
    expect((authorize?.searchParams.get('code_challenge') ?? '').length).toBeGreaterThan(20)
    expect(authorize?.searchParams.get('redirect_uri')).toBe(`${BASE}/api/auth/callback`)
    expect((authorize?.searchParams.get('state') ?? '').length).toBeGreaterThan(10)
    expect((authorize?.searchParams.get('nonce') ?? '').length).toBeGreaterThan(10)

    const token = idp.tokenRequests.at(-1)
    expect(token?.redirectUri).toBe(`${BASE}/api/auth/callback`)
    expect(token?.authorization ?? '').toMatch(/^Basic /)

    const me = await apiFetch(page, '/api/auth/me')
    expect(me.status).toBe(200)
    expect(me.data.data.user.email).toBe(identity.email)

    const cancelledContext = await openContext()
    const cancelledPage = await cancelledContext.newPage()
    await cancelledPage.goto(`${BASE}/api/auth/callback?error=access_denied`, {
      waitUntil: 'domcontentloaded',
    })
    await cancelledPage.waitForURL(/\/auth\?.*error=cancelled/, { timeout: 20_000 })
    await cancelledPage.getByText('Sign-in cancelled').first().waitFor({ timeout: 10_000 })
    expect((await apiFetch(cancelledPage, '/api/auth/me')).status).toBe(401)

    const invalidContext = await openContext()
    const invalidPage = await invalidContext.newPage()
    await invalidPage.goto(`${BASE}/api/auth/callback?code=bogus&state=invalid`, {
      waitUntil: 'domcontentloaded',
    })
    await invalidPage.waitForURL(/\/auth\?.*error=invalid/, { timeout: 20_000 })
    await invalidPage.getByText('Sign-in could not be completed').first().waitFor({ timeout: 10_000 })
    expect((await apiFetch(invalidPage, '/api/auth/me')).status).toBe(401)
  })
})

// ── F02 ─────────────────────────────────────────────────────────────────────

describe('F02 owner isolation', () => {
  test('F02 another account never sees the first account notes or IndexedDB cache', async () => {
    const context = await openContext()
    const page = await context.newPage()
    const userA = uniqueIdentity('f02-a')
    await login(page, userA)
    const meA = await apiFetch(page, '/api/auth/me')
    const userAId = meA.data.data.user.id as string
    const noteA = await createNoteApi(page, { title: 'Rahasia akun A', body: 'Hanya untuk A' })
    await page.reload({ waitUntil: 'load' })
    await waitNotesReady(page)
    await page.locator('.note-card', { hasText: 'Rahasia akun A' }).waitFor({ timeout: 15_000 })

    const dbBefore = await browserDbNames(page)
    expect(dbBefore).toContain(`azkeep:u:${userAId}`)

    // Sign out through the UI (no drafts) — server session revoked and cache removed.
    await page.locator('aside').getByRole('button', { name: /^Sign out$/ }).click()
    const dialog = page.locator('[role="dialog"]')
    await dialog.waitFor({ state: 'visible' })
    await dialog.getByRole('button', { name: 'Sign out', exact: true }).click()
    await waitForLocation(page, /\/auth\?.*signedout=(?:1|true)/)
    expect((await apiFetch(page, '/api/auth/me')).status).toBe(401)
    const dbAfterLogout = await browserDbNames(page)
    expect(dbAfterLogout).not.toContain(`azkeep:u:${userAId}`)

    const userB = uniqueIdentity('f02-b')
    await login(page, userB)
    const meB = await apiFetch(page, '/api/auth/me')
    const userBId = meB.data.data.user.id as string
    expect(userBId).not.toBe(userAId)
    expect(await page.locator('.note-card', { hasText: 'Rahasia akun A' }).count()).toBe(0)
    await page.getByText('Write now, find it later').first().waitFor({ timeout: 10_000 })
    const dbForB = await browserDbNames(page)
    expect(dbForB).toContain(`azkeep:u:${userBId}`)
    expect(dbForB).not.toContain(`azkeep:u:${userAId}`)

    const directGet = await apiFetch(page, `/api/notes/${noteA.id}`)
    expect(directGet.status).toBe(404)
    await page.goto(`${BASE}/editor/${noteA.id}`, { waitUntil: 'domcontentloaded' })
    await page.getByText('Note not found').first().waitFor({ timeout: 15_000 })
  })
})

// ── F03 ─────────────────────────────────────────────────────────────────────

describe('F03 text notes, Unicode, XSS and safe links', () => {
  test('F03 plain-text Unicode and markup stay literal; only safe http(s) links render', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f03'))

    await page.locator('a[href="/editor/new"]').first().click()
    await page.waitForURL(/\/editor\/new(?:\?|$)/)
    const titleInput = page.locator('#ed-title')
    await titleInput.waitFor({ state: 'visible' })
    const title = 'Catatan Café 😀 <b>judul</b>'
    const body =
      'Halo <script>window.__azkeepXss = 1</script> <img src=x onerror="window.__azkeepXss = 2"> https://example.com/path?q=1 javascript:alert(1)'
    await titleInput.fill(title)
    await page.locator('textarea[aria-label="Note body"]').fill(body)
    await page.waitForURL(/\/editor\/[0-9a-f-]{36}/, { timeout: 25_000 })
    await waitSynced(page)

    expect(await titleInput.inputValue()).toBe(title)
    expect(await page.locator('textarea[aria-label="Note body"]').inputValue()).toBe(body)
    expect(await page.evaluate(() => (window as any).__azkeepXss)).toBeUndefined()
    expect(await page.locator('img[src="x"]').count()).toBe(0)

    const links = page.locator('.ed-links a')
    expect(await links.count()).toBe(1)
    expect(await links.first().getAttribute('href')).toBe('https://example.com/path?q=1')
    expect(await links.first().getAttribute('target')).toBe('_blank')
    expect(await links.first().getAttribute('rel')).toContain('noopener')
    expect(await page.locator('a[href^="javascript:"]').count()).toBe(0)

    await page.locator('aside').getByRole('link', { name: 'Notes', exact: true }).click()
    await waitNotesReady(page)
    const card = page.locator('.note-card', { hasText: 'Catatan Café 😀' })
    await card.waitFor({ state: 'visible', timeout: 15_000 })
    expect(await card.locator('h3').textContent()).toBe(title)
    expect(await card.locator('h3 b').count()).toBe(0)
    expect(await page.locator('.note-body').first().textContent()).toContain('<script>window.__azkeepXss = 1</script>')
    expect(await page.evaluate(() => (window as any).__azkeepXss)).toBeUndefined()

    // Optional title: body-only note shows the untitled placeholder.
    await page.locator('a[href="/editor/new"]').first().click()
    await page.waitForURL(/\/editor\/new(?:\?|$)/)
    await page.locator('textarea[aria-label="Note body"]').waitFor({ state: 'visible' })
    await page.locator('textarea[aria-label="Note body"]').fill('Tanpa judul tetap tersimpan')
    await page.waitForURL(/\/editor\/[0-9a-f-]{36}/, { timeout: 25_000 })
    await waitSynced(page)
    await page.locator('aside').getByRole('link', { name: 'Notes', exact: true }).click()
    await waitNotesReady(page)
    const untitledCard = page.locator('.note-card', { hasText: 'Tanpa judul tetap tersimpan' })
    await untitledCard.waitFor({ timeout: 15_000 })
    expect(await untitledCard.locator('h3').count()).toBe(0)
    expect(await untitledCard.locator('.note-body.is-untitled').innerText()).toBe('Tanpa judul tetap tersimpan')
  })
})

// ── F04 ─────────────────────────────────────────────────────────────────────

describe('F04 checklist stable IDs, rapid toggle and reorder', () => {
  test('F04 checklist keeps stable item IDs across add, reorder and rapid toggle', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f04'))
    await page.goto(`${BASE}/editor/new?type=checklist`, { waitUntil: 'domcontentloaded' })
    await page.locator('input[aria-label="Checklist title"]').waitFor({ state: 'visible', timeout: 20_000 })
    await page.locator('input[aria-label="Checklist title"]').fill('Daftar tugas')
    const addInput = page.locator('input[aria-label="Add checklist item"]')
    for (const text of ['Item A', 'Item B', 'Item C']) {
      await addInput.fill(text)
      await addInput.press('Enter')
    }
    await page.waitForURL(/\/editor\/[0-9a-f-]{36}/, { timeout: 25_000 })
    await waitSynced(page)
    const url = new URL(page.url())
    const noteId = url.pathname.split('/').pop() as string
    const noteBefore = (await apiFetch(page, `/api/notes/${noteId}`)).data.data.note
    expect(noteBefore.items.map((item: any) => item.text)).toEqual(['Item A', 'Item B', 'Item C'])
    const idsBefore = noteBefore.items.map((item: any) => item.id).sort()

    // Move Item B above Item A, then rapid-toggle B three times. Completed items
    // move to the completed group visually, so target B by its stable index label.
    await page.getByRole('button', { name: 'Move “Item B” up' }).click()
    await page.getByRole('checkbox', { name: 'Checklist item 1' }).click()
    await page.getByRole('checkbox', { name: 'Completed checklist item 1' }).click()
    await page.getByRole('checkbox', { name: 'Checklist item 1' }).click()

    const noteAfter = await waitForServerNote(
      page,
      noteId,
      (note) =>
        note.items.map((item: any) => item.text).join('|') === 'Item B|Item A|Item C' &&
        note.items.find((item: any) => item.text === 'Item B')?.checked === true &&
        note.items.filter((item: any) => item.checked).length === 1,
    )
    expect(noteAfter.items.map((item: any) => item.id).sort()).toEqual(idsBefore)
    expect(new Set(noteAfter.items.map((item: any) => item.id)).size).toBe(3)

    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('input[type="checkbox"]').first().waitFor({ timeout: 20_000 })
    const visibleInputs = await page.locator('.chk-item input[type="text"]').evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLInputElement).value),
    )
    expect(visibleInputs.sort()).toEqual(['Item A', 'Item B', 'Item C'])
    const checkedBoxes = await page.locator('input[type="checkbox"]:checked').count()
    expect(checkedBoxes).toBe(1)
  })
})

// ── F05 ─────────────────────────────────────────────────────────────────────

describe('F05 autosave and recovery drafts', () => {
  test('F05 failed autosave secures a draft, reconnect does not auto-send, resend commits', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f05'))
    const note = await createNoteApi(page, { title: 'Autosave', body: 'Isi awal' })
    await page.goto(`${BASE}/editor/${note.id}`, { waitUntil: 'domcontentloaded' })
    const bodyArea = page.locator('textarea[aria-label="Note body"]')
    await bodyArea.waitFor({ state: 'visible', timeout: 20_000 })
    await page.waitForFunction(() => {
      const area = document.querySelector('textarea[aria-label="Note body"]') as HTMLTextAreaElement | null
      return Boolean(area && area.value === 'Isi awal' && !area.disabled)
    })

    await bodyArea.fill('Isi awal dengan editan offline')
    await context.setOffline(true)
    await page.locator('section.draft-panel').waitFor({ state: 'visible', timeout: 25_000 })
    await waitPill(page, 'draft secured')
    expect(await page.getByText('Recovery draft saved on this device').first().isVisible()).toBe(true)

    await context.setOffline(false)
    await page.waitForFunction(() => navigator.onLine === true, null, { timeout: 10_000 })
    // Reconnect must not silently resend; the draft stays visible and locked until user review.
    await Bun.sleep(1200)
    expect(await page.locator('section.draft-panel').isVisible()).toBe(true)
    const serverNote = (await apiFetch(page, `/api/notes/${note.id}`)).data.data.note
    expect(serverNote.body).toBe('Isi awal')

    await page.getByRole('button', { name: 'Resend draft' }).click()
    await page.locator('section.draft-panel').waitFor({ state: 'hidden', timeout: 25_000 })
    await waitSynced(page)
    const saved = (await apiFetch(page, `/api/notes/${note.id}`)).data.data.note
    expect(saved.body).toBe('Isi awal dengan editan offline')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('textarea[aria-label="Note body"]').waitFor({ state: 'visible', timeout: 20_000 })
    expect(await page.locator('textarea[aria-label="Note body"]').inputValue()).toBe('Isi awal dengan editan offline')
  })
})

// ── F06 ─────────────────────────────────────────────────────────────────────

describe('F06 offline read-only and recovery drafts', () => {
  test('F06 offline reload reads cache, blocks mutation, and unvisited routes show offline shell notice', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f06'))
    const note = await createNoteApi(page, { title: 'Catatan offline', body: 'Bisa dibaca offline' })
    await page.reload({ waitUntil: 'load' })
    await waitNotesReady(page)
    await ensureServiceWorkerControlled(page)
    await page.locator('.note-card', { hasText: 'Catatan offline' }).waitFor({ timeout: 15_000 })
    // Visit the editor once so its navigation shell is cached too.
    await page.goto(`${BASE}/editor/${note.id}`, { waitUntil: 'load' })
    await page.locator('textarea[aria-label="Note body"]').waitFor({ state: 'visible', timeout: 20_000 })
    await page.goto(`${BASE}/notes`, { waitUntil: 'load' })
    await waitNotesReady(page)
    await ensureServiceWorkerControlled(page)
    await page.locator('.note-card', { hasText: 'Catatan offline' }).waitFor({ timeout: 15_000 })

    await context.setOffline(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitNotesReady(page)
    await page.getByText('You are offline — notes are read-only').first().waitFor({ timeout: 20_000 })
    expect(await page.locator('.note-card', { hasText: 'Catatan offline' }).isVisible()).toBe(true)
    expect(await page.locator('#quick-capture-input').isDisabled()).toBe(true)
    expect(await page.locator('a[href="/editor/new"]').count()).toBe(0)

    // Cached note opens read-only offline.
    await page.locator('.note-card', { hasText: 'Catatan offline' }).click()
    await page.waitForURL(/\/editor\/[0-9a-f-]{36}/, { timeout: 20_000 })
    await page.locator('textarea[aria-label="Note body"]').waitFor({ state: 'visible', timeout: 20_000 })
    await page.getByText('Offline — this note is read-only').first().waitFor({ timeout: 20_000 })
    expect(await page.locator('textarea[aria-label="Note body"]').isDisabled()).toBe(true)
    expect(await page.locator('textarea[aria-label="Note body"]').inputValue()).toBe('Bisa dibaca offline')

    // Unvisited screen while offline falls back to the bilingual static offline page.
    await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' })
    await page.locator('#offline-title').waitFor({ state: 'visible', timeout: 20_000 })
    expect(await page.locator('#offline-title').textContent()).toContain('not cached yet')

    await context.setOffline(false)
    await page.goto(`${BASE}/settings`, { waitUntil: 'load' })
    await page.getByRole('heading', { name: 'Settings & Data' }).waitFor({ timeout: 20_000 })
  })
})

// ── F07 ─────────────────────────────────────────────────────────────────────

describe('F07 edit-vs-edit and delete-vs-edit conflicts', () => {
  test('F07 stale edit and delete-vs-edit preserve both versions without silent overwrite', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f07'))

    const note = await createNoteApi(page, { title: 'Konflik', body: 'Versi awal' })
    await page.goto(`${BASE}/editor/${note.id}`, { waitUntil: 'domcontentloaded' })
    const bodyArea = page.locator('textarea[aria-label="Note body"]')
    await bodyArea.waitFor({ state: 'visible', timeout: 20_000 })
    await page.waitForFunction(() => {
      const area = document.querySelector('textarea[aria-label="Note body"]') as HTMLTextAreaElement | null
      return Boolean(area && area.value === 'Versi awal' && !area.disabled)
    })
    const serverEdit = await apiFetch(page, `/api/notes/${note.id}`, 'PATCH', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
      body: 'Versi server dari perangkat lain',
    })
    expect(serverEdit.status).toBe(200)
    await bodyArea.fill('Versi lokal saya')
    await page.waitForURL(/\/editor\/[^?]+\?conflict=/, { timeout: 25_000 })
    await page.getByText('Revision conflict — both versions preserved').first().waitFor({ timeout: 15_000 })
    const conflictText = await page.locator('main').innerText()
    expect(conflictText).toContain('Versi server dari perangkat lain')
    expect(conflictText).toContain('Versi lokal saya')

    await page.getByRole('button', { name: 'Keep both as separate notes' }).click()
    await page.waitForURL(/\/notes(?:\?|$)/, { timeout: 20_000 })
    await waitNotesReady(page)
    await page.locator('.note-card', { hasText: 'Versi server dari perangkat lain' }).waitFor({ timeout: 15_000 })
    await page.locator('.note-card', { hasText: 'Versi lokal saya' }).waitFor({ timeout: 15_000 })
    expect(await page.locator('.note-card').count()).toBe(2)

    // Delete-vs-edit: server copy permanently deleted while this tab still edits it.
    const doomed = await createNoteApi(page, { title: 'Dihapus di tempat lain', body: 'Isi awal' })
    await page.goto(`${BASE}/editor/${doomed.id}`, { waitUntil: 'domcontentloaded' })
    await bodyArea.waitFor({ state: 'visible', timeout: 20_000 })
    await page.waitForFunction(() => {
      const area = document.querySelector('textarea[aria-label="Note body"]') as HTMLTextAreaElement | null
      return Boolean(area && area.value === 'Isi awal' && !area.disabled)
    })
    const trashRes = await apiFetch(page, `/api/notes/${doomed.id}/trash`, 'POST', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(trashRes.status).toBe(200)
    const deleted = await apiFetch(page, `/api/notes/${doomed.id}`, 'DELETE', {
      operation_id: crypto.randomUUID(),
      base_revision: trashRes.data.data.note.revision,
    })
    expect(deleted.status).toBe(200)
    await bodyArea.fill('Editan lokal yang harus diselamatkan')
    await page.waitForURL(/\/editor\/[^?]+\?conflict=/, { timeout: 25_000 })
    await page.getByText('Server copy deleted').first().waitFor({ timeout: 15_000 })
    expect(await page.locator('main').innerText()).toContain('Editan lokal yang harus diselamatkan')
    await page.getByRole('button', { name: 'Keep both as separate notes' }).click()
    await page.waitForURL(/\/notes(?:\?|$)/, { timeout: 20_000 })
    await waitNotesReady(page)
    await page.locator('.note-card', { hasText: 'Editan lokal yang harus diselamatkan' }).waitFor({ timeout: 15_000 })
  })
})

// ── F08 ─────────────────────────────────────────────────────────────────────

describe('F08 tombstones and expired cursor full resync', () => {
  test('F08 permanent delete writes a tombstone and expired cursors full-resync without resurrection', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f08'))
    const note = await createNoteApi(page, { title: 'Akan dihapus permanen', body: 'tombstone test' })
    const firstSync = await apiFetch(page, '/api/notes/sync?cursor=0&limit=50')
    expect(firstSync.status).toBe(200)
    expect(firstSync.data.data.require_full_resync).toBe(false)
    expect(firstSync.data.data.notes.some((entry: any) => entry.id === note.id)).toBe(true)
    const cursorAfterCreate = firstSync.data.data.cursor as number

    const trash = await apiFetch(page, `/api/notes/${note.id}/trash`, 'POST', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(trash.status).toBe(200)
    const trashedRevision = trash.data.data.note.revision as number
    const remove = await apiFetch(page, `/api/notes/${note.id}`, 'DELETE', {
      operation_id: crypto.randomUUID(),
      base_revision: trashedRevision,
    })
    expect(remove.status).toBe(200)

    const incremental = await apiFetch(page, `/api/notes/sync?cursor=${cursorAfterCreate}&limit=50`)
    expect(incremental.status).toBe(200)
    expect(incremental.data.data.require_full_resync).toBe(false)
    expect(incremental.data.data.tombstones.some((entry: any) => entry.entity_id === note.id)).toBe(true)
    expect(incremental.data.data.notes.some((entry: any) => entry.id === note.id)).toBe(false)

    // A cursor ahead of the server (expired/reset) forces a full resync including tombstones.
    const stale = await apiFetch(page, '/api/notes/sync?cursor=999999&limit=50')
    expect(stale.status).toBe(200)
    expect(stale.data.data.require_full_resync).toBe(true)
    expect(stale.data.data.notes.some((entry: any) => entry.id === note.id)).toBe(false)
    expect(stale.data.data.tombstones.some((entry: any) => entry.entity_id === note.id)).toBe(true)

    // UI sync never resurrects the deleted note.
    await page.reload({ waitUntil: 'load' })
    await waitNotesReady(page)
    await page.getByText('Write now, find it later').first().waitFor({ timeout: 15_000 })
    expect(await page.locator('.note-card', { hasText: 'Akan dihapus permanen' }).count()).toBe(0)
    expect((await apiFetch(page, `/api/notes/${note.id}`)).status).toBe(404)
  })
})

// ── F09 ─────────────────────────────────────────────────────────────────────

describe('F09 pin, colour, labels, filters and ordering', () => {
  test('F09 pinned notes sort first, colour/labels persist, label filter and delete keep notes intact', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f09'))

    await page.goto(`${BASE}/collections?view=labels`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: 'Labels, Archive & Trash' }).waitFor({ timeout: 20_000 })
    await page.locator('#label-new-name').fill('Kerja')
    await page.locator('.label-create-row button[type="submit"]').click()
    await page.locator('.collection-actions').first().waitFor({ timeout: 15_000 })
    await page.getByText('Kerja', { exact: true }).first().waitFor({ timeout: 15_000 })

    await page.locator('aside').getByRole('link', { name: 'Notes', exact: true }).click()
    await waitNotesReady(page)
    await page.locator('a[href="/editor/new"]').first().click()
    await page.waitForURL(/\/editor\/new(?:\?|$)/)
    await page.locator('#ed-title').fill('Catatan A')
    await page.locator('textarea[aria-label="Note body"]').fill('Isi A')
    await page.waitForURL(/\/editor\/[0-9a-f-]{36}/, { timeout: 25_000 })
    await waitSynced(page)
    const noteAId = new URL(page.url()).pathname.split('/').pop() as string

    await page.getByRole('group', { name: 'Note colour palette' }).getByRole('button', { name: 'Sage' }).click()
    await page.getByRole('button', { name: 'Pin note' }).click()
    await page
      .getByRole('group', { name: 'Choose labels for this note' })
      .getByRole('button', { name: 'Kerja' })
      .click()
    await waitForServerNote(
      page,
      noteAId,
      (note) => note.color === 'sage' && note.pinned === true && note.labelIds.length === 1,
    )
    expect(await page.locator('.editor-card').getAttribute('data-color')).toBe('sage')
    expect(await page.getByRole('button', { name: 'Pin note' }).getAttribute('aria-pressed')).toBe('true')
    await page.getByRole('button', { name: 'Remove label Kerja' }).waitFor({ timeout: 10_000 })

    await page.locator('aside').getByRole('link', { name: 'Notes', exact: true }).click()
    await waitNotesReady(page)
    await page.locator('a[href="/editor/new"]').first().click()
    await page.waitForURL(/\/editor\/new(?:\?|$)/)
    await page.locator('#ed-title').fill('Catatan B')
    await page.locator('textarea[aria-label="Note body"]').fill('Isi B')
    await page.waitForURL(/\/editor\/[0-9a-f-]{36}/, { timeout: 25_000 })
    await waitSynced(page)
    const noteBId = new URL(page.url()).pathname.split('/').pop() as string

    await page.locator('aside').getByRole('link', { name: 'Notes', exact: true }).click()
    await waitNotesReady(page)
    await page.locator('.note-card', { hasText: 'Catatan A' }).waitFor({ timeout: 15_000 })
    await page.locator(`.note-card[data-note-id="${noteBId}"]`).waitFor({ timeout: 15_000 })
    await page.locator('#pinned-heading').waitFor({ state: 'visible', timeout: 10_000 })
    expect((await page.locator('#pinned-heading').innerText()).toLowerCase()).toContain('pinned')
    const cardOrder = await page.locator('.note-card').evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-note-id')),
    )
    expect(cardOrder).toEqual([noteAId, noteBId])
    const cardA = page.locator(`.note-card[data-note-id="${noteAId}"]`)
    expect(await cardA.getAttribute('data-color')).toBe('sage')
    expect(await cardA.innerText()).toContain('Kerja')

    // Label filter narrows the notes grid.
    await page
      .getByRole('group', { name: 'Filter by label' })
      .getByRole('button', { name: 'Kerja' })
      .click()
    await page.waitForURL(/\/notes\?.*label=/, { timeout: 15_000 })
    await page.locator(`.note-card[data-note-id="${noteAId}"]`).waitFor({ timeout: 15_000 })
    expect(await page.locator('.note-card').count()).toBe(1)
    await page.getByRole('group', { name: 'Filter by label' }).getByRole('button', { name: 'All' }).click()

    // Deleting the label keeps every note intact and removes the tag.
    await page.goto(`${BASE}/collections?view=labels`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Delete label: Kerja' }).click()
    const dialog = page.locator('[role="dialog"]')
    await dialog.getByRole('heading', { name: 'Delete label “Kerja”?' }).waitFor({ timeout: 10_000 })
    await dialog.getByRole('button', { name: 'Delete label' }).click()
    await dialog.waitFor({ state: 'hidden', timeout: 15_000 })
    await page.getByText('No labels yet').first().waitFor({ timeout: 15_000 })

    await page.locator('aside').getByRole('link', { name: 'Notes', exact: true }).click()
    await waitNotesReady(page)
    const cardAAfter = page.locator(`.note-card[data-note-id="${noteAId}"]`)
    await cardAAfter.waitFor({ timeout: 15_000 })
    expect(await cardAAfter.innerText()).toContain('Catatan A')
    expect(await cardAAfter.innerText()).not.toContain('Kerja')
    expect(await page.locator(`.note-card[data-note-id="${noteBId}"]`).count()).toBe(1)
  })
})

// ── F10 ─────────────────────────────────────────────────────────────────────

describe('F10 Unicode search, archive inclusion, trash exclusion and offline label search', () => {
  test('F10 search covers title/body/checklist/archive, excludes Trash, works offline with label filter', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f10'))
    const labelResponse = await apiFetch(page, '/api/labels', 'POST', {
      operation_id: crypto.randomUUID(),
      name: 'Pekerjaan',
    })
    expect(labelResponse.status).toBe(201)
    const labelId = labelResponse.data.data.label.id as string

    const active = await createNoteApi(page, {
      title: 'Café juara',
      body: 'Résumé naïf 😀',
      labelIds: [labelId],
    })
    const archived = await createNoteApi(page, { title: 'Arsip Café', body: 'arsip unicode' })
    const archivedRes = await apiFetch(page, `/api/notes/${archived.id}/archive`, 'POST', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(archivedRes.status).toBe(200)
    await createNoteApi(page, {
      type: 'checklist',
      title: 'Daftar Café',
      body: undefined,
      items: [{ id: crypto.randomUUID(), text: 'Beli kopi ☕', checked: false, order: 0 }],
    })
    const trashed = await createNoteApi(page, { title: 'Café sampah', body: 'sampah unicode' })
    const trashedRes = await apiFetch(page, `/api/notes/${trashed.id}/trash`, 'POST', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    expect(trashedRes.status).toBe(200)

    await page.reload({ waitUntil: 'load' })
    await waitNotesReady(page)
    await ensureServiceWorkerControlled(page)
    await page.locator(`.note-card[data-note-id="${active.id}"]`).waitFor({ timeout: 20_000 })

    const search = page.locator('input[aria-label="Search notes"]')
    await search.fill('Café')
    await page.locator(`.note-card[data-note-id="${active.id}"]`).waitFor({ timeout: 10_000 })
    await page.locator('.note-card', { hasText: 'Arsip Café' }).waitFor({ timeout: 10_000 })
    await page.locator('.note-card', { hasText: 'Daftar Café' }).waitFor({ timeout: 10_000 })
    expect(await page.locator('.note-card', { hasText: 'Café sampah' }).count()).toBe(0)
    expect(await page.locator('.note-card', { hasText: 'Arsip Café' }).innerText()).toContain('Archived')
    expect(await page.getByText(/Showing \d+ matches/).first().isVisible()).toBe(true)

    await search.fill('kopi')
    await page.locator('.note-card', { hasText: 'Daftar Café' }).waitFor({ timeout: 10_000 })
    expect(await page.locator('.note-card').count()).toBe(1)

    await search.fill('Café sampah')
    await page.getByText(/No notes match/).first().waitFor({ timeout: 10_000 })
    expect(await page.locator('.note-card').count()).toBe(0)
    await page.getByRole('button', { name: 'Clear search' }).first().click()
    await page.locator(`.note-card[data-note-id="${active.id}"]`).waitFor({ timeout: 10_000 })

    await page
      .getByRole('group', { name: 'Filter by label' })
      .getByRole('button', { name: 'Pekerjaan' })
      .click()
    await page.waitForURL(/\/notes\?.*label=/, { timeout: 15_000 })
    expect(await page.locator('.note-card').count()).toBe(1)
    await page.locator(`.note-card[data-note-id="${active.id}"]`).waitFor({ timeout: 10_000 })

    // Offline reload reads cached notes/labels and runs local Unicode search + label filter.
    await ensureServiceWorkerControlled(page)
    await context.setOffline(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitNotesReady(page)
    await page.getByText('You are offline — notes are read-only').first().waitFor({ timeout: 20_000 })
    expect(await page.locator('.note-card').count()).toBe(1)
    expect(await page.locator('.note-card').innerText()).toContain('Café juara')
    await page
      .getByRole('group', { name: 'Filter by label' })
      .getByRole('button', { name: 'All' })
      .click()
    await page.locator('input[aria-label="Search notes"]').fill('Café')
    await page.locator('.note-card', { hasText: 'Café juara' }).waitFor({ timeout: 10_000 })
    await page.locator('.note-card', { hasText: 'Arsip Café' }).waitFor({ timeout: 10_000 })
    expect(await page.locator('.note-card', { hasText: 'Café sampah' }).count()).toBe(0)
    await page.getByText('Offline: search runs only on notes cached on this device.').first().waitFor({ timeout: 10_000 })
    await context.setOffline(false)
  })
})

// ── F11 ─────────────────────────────────────────────────────────────────────

describe('F11 archive, Trash restore and permanent delete', () => {
  test('F11 archive/unarchive, Trash retention, restore and confirmed permanent delete', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f11'))

    const archived = await createNoteApi(page, { title: 'Arsipkan aku', body: 'isi arsip' })
    await page.goto(`${BASE}/editor/${archived.id}`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Archive', exact: true }).waitFor({ state: 'visible', timeout: 20_000 })
    await page.getByRole('button', { name: 'Archive', exact: true }).click()
    await page.getByText('This note is archived.').first().waitFor({ timeout: 15_000 })
    await page.goto(`${BASE}/collections?view=archive`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: 'Labels, Archive & Trash' }).waitFor({ timeout: 20_000 })
    await page.locator('.collection-row', { hasText: 'Arsipkan aku' }).waitFor({ timeout: 15_000 })
    await page.locator('.collection-row', { hasText: 'Arsipkan aku' }).getByRole('button', { name: 'Unarchive' }).click()
    await page.getByText('Nothing archived').first().waitFor({ timeout: 15_000 })

    const doomed = await createNoteApi(page, { title: 'Buang aku', body: 'isi sampah' })
    await page.goto(`${BASE}/editor/${doomed.id}`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Move to Trash' }).waitFor({ state: 'visible', timeout: 20_000 })
    await page.getByRole('button', { name: 'Move to Trash' }).click()
    const dialog = page.locator('[role="dialog"]')
    await dialog.getByRole('heading', { name: 'Move this note to Trash?' }).waitFor({ timeout: 10_000 })
    await dialog.getByRole('button', { name: 'Move to Trash' }).click()
    await page.waitForURL(/\/notes(?:\?|$)/, { timeout: 20_000 })
    await waitNotesReady(page)

    await page.goto(`${BASE}/collections?view=trash`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: 'Labels, Archive & Trash' }).waitFor({ timeout: 20_000 })
    const row = page.locator('.collection-row', { hasText: 'Buang aku' })
    await row.waitFor({ timeout: 15_000 })
    expect(await row.innerText()).toMatch(/\d+ days? left|1 day left/)
    await row.getByRole('button', { name: 'Restore' }).click()
    await page.getByText('Trash is empty').first().waitFor({ timeout: 15_000 })
    await page.locator('aside').getByRole('link', { name: 'Notes', exact: true }).click()
    await waitNotesReady(page)
    await page.locator('.note-card', { hasText: 'Buang aku' }).waitFor({ timeout: 15_000 })

    // Trash again, then permanently delete with explicit confirmation.
    const fresh = (await apiFetch(page, `/api/notes/${doomed.id}`)).data.data.note
    const trashed = await apiFetch(page, `/api/notes/${doomed.id}/trash`, 'POST', {
      operation_id: crypto.randomUUID(),
      base_revision: fresh.revision,
    })
    expect(trashed.status).toBe(200)
    await page.goto(`${BASE}/collections?view=trash`, { waitUntil: 'load' })
    await page.getByRole('heading', { name: 'Labels, Archive & Trash' }).waitFor({ timeout: 20_000 })
    const row2 = page.locator('.collection-row', { hasText: 'Buang aku' })
    await row2.waitFor({ timeout: 15_000 })
    await row2.getByRole('button', { name: 'Delete forever' }).click()
    const foreverDialog = page.locator('[role="dialog"]')
    await foreverDialog
      .getByRole('heading', { name: 'Delete “Buang aku” permanently?' })
      .waitFor({ timeout: 10_000 })
    await foreverDialog.getByRole('button', { name: 'Delete permanently' }).click()
    await foreverDialog.waitFor({ state: 'hidden', timeout: 20_000 })
    await page.getByText('Trash is empty').first().waitFor({ timeout: 15_000 })
    expect((await apiFetch(page, `/api/notes/${doomed.id}`)).status).toBe(404)
  })
})

// ── F12 ─────────────────────────────────────────────────────────────────────

describe('F12 export and import', () => {
  test('F12 export round-trips, import validates, previews, gives fresh IDs and preserves originals', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f12'))
    const label = await apiFetch(page, '/api/labels', 'POST', {
      operation_id: crypto.randomUUID(),
      name: 'Ekspor',
    })
    const original = await createNoteApi(page, {
      title: 'Catatan ekspor',
      body: 'Isi ekspor lengkap',
      color: 'lavender',
      pinned: true,
      labelIds: [label.data.data.label.id],
    })
    const checklist = await createNoteApi(page, {
      type: 'checklist',
      title: 'Checklist ekspor',
      body: undefined,
      items: [{ id: crypto.randomUUID(), text: 'Satu', checked: true, order: 0 }],
    })
    const existingIds = [original.id, checklist.id]

    await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: 'Settings & Data' }).waitFor({ timeout: 20_000 })
    await page.getByRole('heading', { name: 'Export AzKeep JSON' }).waitFor({ timeout: 15_000 })
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15_000 }),
      page.getByRole('button', { name: 'Export JSON', exact: true }).click(),
    ])
    const exportedText = await readDownload(download)
    expect(download.suggestedFilename()).toMatch(/^azkeep-export-.*\.json$/)
    const exported = JSON.parse(exportedText)
    expect(exported.format).toBe('azkeep-export')
    expect(exported.version).toBe(1)
    expect(exported.notes).toHaveLength(2)
    expect(exported.labels).toHaveLength(1)
    expect(exported.notes.some((note: any) => note.title === 'Catatan ekspor')).toBe(true)
    expect(exportedText).not.toContain('@example.test')
    expect(exportedText).not.toContain('azkeep_session')
    expect(exportedText).not.toContain('azkeep_csrf')

    const fileInput = page.locator('#import-file')
    await fileInput.setInputFiles({
      name: 'rusak.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{not json'),
    })
    await page.getByText('This file is not valid JSON').first().waitFor({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Try another file' }).click()

    await fileInput.setInputFiles({
      name: 'salah-format.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'other', version: 1, labels: [], notes: [] })),
    })
    await page.getByText('This file is not a valid AzKeep export').first().waitFor({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Try another file' }).click()

    await fileInput.setInputFiles({
      name: 'azkeep-export.json',
      mimeType: 'application/json',
      buffer: Buffer.from(exportedText),
    })
    await page.getByRole('heading', { name: /Import preview/ }).waitFor({ timeout: 20_000 })
    await page.getByText('Schema valid (azkeep-export v1).').first().waitFor({ timeout: 10_000 })
    await page.getByRole('button', { name: /Confirm & import 2 notes/ }).click()
    await page.getByText('Import complete').first().waitFor({ timeout: 25_000 })

    const allNotes = (await apiFetch(page, '/api/notes/sync?cursor=0&limit=100')).data.data.notes as any[]
    expect(allNotes).toHaveLength(4)
    const imported = allNotes.filter((note) => !existingIds.includes(note.id))
    expect(imported).toHaveLength(2)
    expect(imported.some((note) => note.title === 'Catatan ekspor' && note.color === 'lavender' && note.pinned)).toBe(true)
    expect(imported.some((note) => note.title === 'Checklist ekspor' && note.items[0]?.text === 'Satu')).toBe(true)
    const originalAfter = allNotes.find((note) => note.id === original.id)
    expect(originalAfter?.body).toBe('Isi ekspor lengkap')
    expect(originalAfter?.labelIds).toHaveLength(1)
  })
})

// ── F13 ─────────────────────────────────────────────────────────────────────

describe('F13 logout with recovery draft and multi-tab', () => {
  test('F13 pending-draft logout offers backup, clears cache, and signs out the second tab', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f13'))
    const me = await apiFetch(page, '/api/auth/me')
    const userId = me.data.data.user.id as string
    const note = await createNoteApi(page, { title: 'Draf logout', body: 'Isi server' })
    const draftBody = await makePendingDraft(page, context, note.id, 'DRAFT-LOGOUT-UNIK')
    expect(await page.locator('section.draft-panel').isVisible()).toBe(true)

    const secondTab = await context.newPage()
    await secondTab.goto(`${BASE}/notes`, { waitUntil: 'domcontentloaded' })
    await waitNotesReady(secondTab)
    await secondTab.getByText('Recovery draft saved on this device').first().waitFor({ timeout: 20_000 })

    await page.locator('aside').getByRole('button', { name: /Sign out · 1 pending/ }).click()
    const dialog = page.locator('[role="dialog"]')
    await dialog.getByRole('heading', { name: 'You have unsynced recovery drafts' }).waitFor({ timeout: 10_000 })
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15_000 }),
      dialog.getByRole('button', { name: 'Download local JSON copy' }).click(),
    ])
    const backup = JSON.parse(await readDownload(download))
    expect(download.suggestedFilename()).toBe('azkeep-recovery-drafts.json')
    expect(backup.kind).toBe('azkeep-recovery-drafts')
    expect(backup.drafts).toHaveLength(1)
    expect(JSON.stringify(backup.drafts[0].payload)).toContain('DRAFT-LOGOUT-UNIK')
    expect(JSON.stringify(backup.drafts[0].payload)).toContain(draftBody.slice(-40))

    const discardButton = dialog.getByRole('button', { name: 'Sign out & discard pending drafts' })
    expect(await discardButton.isDisabled()).toBe(true)
    await dialog.locator('#signout-ack').check()
    expect(await discardButton.isDisabled()).toBe(false)
    await discardButton.click()
    await waitForLocation(page, /\/auth\?.*signedout=(?:1|true)/)
    await page.getByText('You signed out').first().waitFor({ timeout: 15_000 })

    expect((await apiFetch(page, '/api/auth/me')).status).toBe(401)
    expect(await browserDbNames(page)).not.toContain(`azkeep:u:${userId}`)
    await waitForLocation(secondTab, /\/auth\?.*signedout=(?:1|true)/)
    await secondTab.getByText('You signed out').first().waitFor({ timeout: 15_000 })
  })
})

// ── F14 ─────────────────────────────────────────────────────────────────────

describe('F14 PWA installability, offline shell and safe updates', () => {
  test('F14 manifest/icons/SW installability prerequisites hold and Settings copy is honest', async () => {
    // A persistent (non-incognito) profile is required for Chromium's installability
    // audit; ephemeral browser contexts always report the environment-only `in-incognito`.
    const persistentDir = path.join(tempDir, `persistent-${crypto.randomUUID()}`)
    const persistent = await chromium.launchPersistentContext(persistentDir, {
      executablePath: findChromium(),
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
      viewport: { width: 1280, height: 900 },
      acceptDownloads: true,
    })
    try {
      const page = persistent.pages()[0] ?? (await persistent.newPage())
      await login(page, uniqueIdentity('f14-install'))

      const manifestResponse = await persistent.request.get(`${BASE}/manifest.webmanifest`)
      expect(manifestResponse.status()).toBe(200)
      expect(manifestResponse.headers()['content-type'] ?? '').toContain('application/manifest+json')
      const manifest = await manifestResponse.json()
      expect(manifest.name).toContain('AzKeep')
      expect(manifest.short_name).toBe('AzKeep')
      expect(manifest.display).toBe('standalone')
      expect(manifest.start_url).toBe('/')
      expect(manifest.scope).toBe('/')
      expect(
        manifest.icons
          .filter((icon: any) => icon.type === 'image/png')
          .map((icon: any) => `${icon.sizes}:${icon.purpose ?? 'any'}`)
          .sort(),
      ).toEqual(['192x192:any', '512x512:any', '512x512:maskable'].sort())

      await page.goto(`${BASE}/notes`, { waitUntil: 'load' })
      await waitNotesReady(page)
      expect(await page.locator('link[rel="manifest"]').getAttribute('href')).toBe('/manifest.webmanifest')
      expect(await page.locator('link[rel="apple-touch-icon"]').count()).toBe(1)
      expect(await page.locator('meta[name="theme-color"]').count()).toBeGreaterThanOrEqual(1)
      expect(await page.evaluate(() => window.isSecureContext)).toBe(true)

      const iconSizes = await page.evaluate(async (icons) => {
        const results: Array<{ src: string; width: number; height: number }> = []
        for (const icon of icons) {
          const loaded = await new Promise<{ width: number; height: number }>((resolve, reject) => {
            const image = new Image()
            image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
            image.onerror = () => reject(new Error(`icon failed: ${icon.src}`))
            image.src = icon.src
          })
          results.push({ src: icon.src, ...loaded })
        }
        return results
      }, manifest.icons.filter((icon: any) => icon.type === 'image/png'))
      for (const icon of iconSizes) {
        const expected = manifest.icons.find((entry: any) => entry.src === icon.src)?.sizes
        expect(`${icon.width}x${icon.height}`).toBe(expected)
      }

      await ensureServiceWorkerControlled(page)
      const cdp = await persistent.newCDPSession(page)
      await cdp.send('Page.enable')
      const installability = (await cdp.send('Page.getInstallabilityErrors')) as {
        installabilityErrors: Array<{ errorId: string; errorArguments?: unknown[] }>
      }
      expect(installability.installabilityErrors).toEqual([])

      await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' })
      await page.getByRole('heading', { name: 'Settings & Data' }).waitFor({ timeout: 20_000 })
      await page.getByText('Ready. Screens you have opened reload offline').first().waitFor({ timeout: 20_000 })
      const settingsText = await page.locator('main').innerText()
      expect(settingsText).toContain('PWA, offline & storage')
      expect(settingsText).toContain('/api/*')
      if (settingsText.includes('Ready to install on this device')) {
        expect(settingsText).toContain('Install AzKeep')
      } else {
        expect(settingsText).toContain('PWA install: use your browser menu')
      }
      expect(settingsText).toContain('Offline app shell')
      expect(settingsText).toContain('No app update is waiting.')
      expect(settingsText).not.toContain('not available yet (Phase 4)')
      expect(settingsText).not.toContain('belum tersedia')

      const snapshot = await cacheSnapshot(page)
      expect(snapshot.names).toContain('azkeep-sw-v4-1-shell')
      expect(snapshot.entries.length).toBeGreaterThan(5)
      expect(snapshot.entries.some((entry) => entry.url.includes('/api/'))).toBe(false)
      expect(snapshot.entries.some((entry) => entry.url.endsWith('/offline.html'))).toBe(true)
    } finally {
      await persistent.close().catch(() => undefined)
    }
  })

  test('F14 offline shell serves cached editor and offline fallback, with no /api/* in Cache Storage', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f14-offline'))
    const note = await createNoteApi(page, { title: 'Shell cache', body: 'Konten shell' })
    await page.goto(`${BASE}/editor/${note.id}`, { waitUntil: 'load' })
    await page.locator('textarea[aria-label="Note body"]').waitFor({ state: 'visible', timeout: 20_000 })
    await ensureServiceWorkerControlled(page)
    await page.goto(`${BASE}/notes`, { waitUntil: 'load' })
    await waitNotesReady(page)
    await page.reload({ waitUntil: 'load' })
    await waitNotesReady(page)
    await ensureServiceWorkerControlled(page)
    await page.locator('.note-card', { hasText: 'Shell cache' }).waitFor({ timeout: 15_000 })

    try {
      await context.setOffline(true)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitNotesReady(page)
      await page.getByText('You are offline — notes are read-only').first().waitFor({ timeout: 20_000 })
      await page.locator('.note-card', { hasText: 'Shell cache' }).click()
      await page.waitForURL(/\/editor\/[0-9a-f-]{36}/, { timeout: 20_000 })
      await page.locator('textarea[aria-label="Note body"]').waitFor({ state: 'visible', timeout: 20_000 })
      expect(await page.locator('textarea[aria-label="Note body"]').inputValue()).toBe('Konten shell')
      await page.getByText('Offline — this note is read-only').first().waitFor({ timeout: 20_000 })

      await page.goto(`${BASE}/collections?view=trash`, { waitUntil: 'domcontentloaded' })
      await page.locator('#offline-title').waitFor({ state: 'visible', timeout: 20_000 })
      await page.locator('#offline-title').getByText(/not cached yet/).waitFor({ timeout: 10_000 }).catch(async () => {
        expect(await page.locator('#offline-title').textContent()).toContain('not cached yet')
      })
    } finally {
      await context.setOffline(false)
    }

    await page.goto(`${BASE}/notes`, { waitUntil: 'load' })
    await waitNotesReady(page)
    const snapshot = await cacheSnapshot(page)
    expect(snapshot.entries.some((entry) => entry.url.includes('/api/'))).toBe(false)
    expect(snapshot.names.some((name) => name.includes('shell'))).toBe(true)
  })

  test('F14 waiting update never reloads while a recovery draft is pending and keeps the draft', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f14-blocked'))
    const note = await createNoteApi(page, { title: 'Draf penting', body: 'Jangan hilang' })
    const draftText = await makePendingDraft(page, context, note.id, 'DRAFT-PENDING-MARKER')
    await ensureServiceWorkerControlled(page)
    await page.locator('section.draft-panel').waitFor({ state: 'visible', timeout: 15_000 })

    await page.locator('aside').getByRole('link', { name: 'Settings', exact: true }).click()
    await page.getByRole('heading', { name: 'Settings & Data' }).waitFor({ timeout: 20_000 })
    await page.evaluate(() => {
      ;(window as any).__e2eNoReloadMarker = 'alive'
    })
    mutateBuiltSwForUpdate('azkeep-sw-v4-2')
    await page.getByRole('button', { name: 'Check for update' }).click()
    const banner = page.locator('#pwa-update-region')
    await banner.waitFor({ state: 'visible', timeout: 20_000 })
    await banner.getByText('Update paused: save or resolve pending edits and recovery drafts first.').waitFor({ timeout: 10_000 })
    const updateButton = banner.getByRole('button', { name: 'Update & reload' })
    expect(await updateButton.isDisabled()).toBe(true)
    expect(await updateButton.getAttribute('title')).toContain('Update paused')

    await Bun.sleep(1200)
    expect(await page.evaluate(() => (window as any).__e2eNoReloadMarker)).toBe('alive')
    expect(await banner.isVisible()).toBe(true)

    await page.locator('aside').getByRole('link', { name: 'Notes', exact: true }).click()
    await waitNotesReady(page)
    await page.getByText('Recovery draft saved on this device').first().waitFor({ timeout: 15_000 })
    await page.getByRole('link', { name: 'Review draft' }).click()
    await page.waitForURL(/\/editor\//, { timeout: 15_000 })
    await page.locator('section.draft-panel').waitFor({ state: 'visible', timeout: 15_000 })
    await page.getByText('DRAFT-PENDING-MARKER').first().waitFor({ timeout: 10_000 })
    expect(await page.locator('section.draft-panel').innerText()).toContain(draftText)
    // The stored note stays untouched and locked until the user explicitly resends the draft.
    expect(await page.locator('textarea[aria-label="Note body"]').inputValue()).toBe('Jangan hilang')
    expect(await page.locator('textarea[aria-label="Note body"]').isDisabled()).toBe(true)
    expect(await page.evaluate(() => (window as any).__e2eNoReloadMarker)).toBe('alive')
    expect(await browserDbNames(page)).toContain(`azkeep:u:${(await apiFetch(page, '/api/auth/me')).data.data.user.id}`)
  })

  test('F14 safe update activates only after confirmation, cleans old caches and keeps notes', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f14-update'))
    const me = await apiFetch(page, '/api/auth/me')
    const userId = me.data.data.user.id as string
    await createNoteApi(page, { title: 'Tetap aman setelah update', body: 'Isi penting' })
    await page.goto(`${BASE}/notes`, { waitUntil: 'load' })
    await waitNotesReady(page)
    await ensureServiceWorkerControlled(page)
    await page.locator('.note-card', { hasText: 'Tetap aman setelah update' }).waitFor({ timeout: 15_000 })

    await page.locator('aside').getByRole('link', { name: 'Settings', exact: true }).click()
    await page.getByRole('heading', { name: 'Settings & Data' }).waitFor({ timeout: 20_000 })
    await page.evaluate(() => {
      ;(window as any).__e2eBeforeUpdate = 'keep'
    })
    mutateBuiltSwForUpdate('azkeep-sw-v4-2')
    await page.getByRole('button', { name: 'Check for update' }).click()
    const banner = page.locator('#pwa-update-region')
    await banner.waitFor({ state: 'visible', timeout: 20_000 })
    await banner.getByText('A new version of AzKeep is ready').waitFor({ timeout: 10_000 })
    await banner.getByText('Reload to use it. Your cached notes and drafts stay on this device.').waitFor({ timeout: 10_000 })
    const updateButton = banner.getByRole('button', { name: 'Update & reload' })
    expect(await updateButton.isDisabled()).toBe(false)
    await Bun.sleep(700)
    expect(await page.evaluate(() => (window as any).__e2eBeforeUpdate)).toBe('keep')

    await updateButton.click()
    await page.waitForFunction(() => (window as any).__e2eBeforeUpdate === undefined, null, {
      timeout: 25_000,
    })
    await page.getByRole('heading', { name: 'Settings & Data' }).waitFor({ timeout: 25_000 })
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, {
      timeout: 20_000,
    })
    const snapshot = await cacheSnapshot(page)
    expect(snapshot.names).toContain('azkeep-sw-v4-2-shell')
    expect(snapshot.names).not.toContain('azkeep-sw-v4-1-shell')
    expect(snapshot.entries.some((entry) => entry.url.includes('/api/'))).toBe(false)
    expect(await browserDbNames(page)).toContain(`azkeep:u:${userId}`)

    await page.locator('aside').getByRole('link', { name: 'Notes', exact: true }).click()
    await waitNotesReady(page)
    await page.locator('.note-card', { hasText: 'Tetap aman setelah update' }).waitFor({ timeout: 15_000 })
    const cachedCount = await page.evaluate(
      async (uid) =>
        new Promise<number>((resolve, reject) => {
          const request = indexedDB.open(`azkeep:u:${uid}`)
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            const db = request.result
            const tx = db.transaction('notes_cache', 'readonly')
            const count = tx.objectStore('notes_cache').count()
            count.onsuccess = () => resolve(count.result)
            count.onerror = () => reject(count.error)
            tx.oncomplete = () => db.close()
          }
        }),
      userId,
    )
    expect(cachedCount).toBeGreaterThanOrEqual(1)
  })
})

// ── F15 ─────────────────────────────────────────────────────────────────────

describe('F15 EN/ID completeness, accessibility, themes and reduced motion', () => {
  test('F15 switching EN/ID translates chrome without changing note content and leaves no raw keys', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f15-lang'))
    const title = 'Judul rahasia tetap sama'
    const body = 'Isi catatan tidak boleh ikut diterjemahkan.'
    const note = await createNoteApi(page, { title, body })
    await page.goto(`${BASE}/editor/${note.id}`, { waitUntil: 'load' })
    const titleInput = page.locator('#ed-title')
    await titleInput.waitFor({ state: 'visible', timeout: 20_000 })
    await page.waitForFunction(
      (wanted) => (document.querySelector('#ed-title') as HTMLInputElement | null)?.value === wanted,
      title,
    )

    await page.locator('[data-l="id"]').click()
    await page.waitForFunction(() => document.documentElement.lang === 'id', null, { timeout: 10_000 })
    expect(await titleInput.inputValue()).toBe(title)
    expect(await page.locator('textarea[aria-label="Isi catatan"]').inputValue()).toBe(body)
    await page.locator('aside').getByText('Catatan', { exact: true }).waitFor({ timeout: 10_000 })

    await page.locator('aside').getByRole('link', { name: 'Catatan', exact: true }).click()
    await page.locator('input[aria-label="Cari catatan"]').waitFor({ state: 'visible', timeout: 25_000 })
    await page.locator('.note-card', { hasText: title }).waitFor({ timeout: 15_000 })
    expect(await page.locator('.note-card').innerText()).toContain(body)
    const notesText = await page.locator('body').innerText()
    expect(notesText).toContain('Catatan')
    expect(notesText).not.toMatch(/(?:^|\s)(?:pwa|set|ws|editor|coll|auth|nav|hero|landing)\.[a-zA-Z]/)

    await page.locator('aside').getByRole('link', { name: 'Pengaturan', exact: true }).click()
    await page.getByRole('heading', { name: 'Pengaturan & Data' }).waitFor({ timeout: 20_000 })
    const settingsText = await page.locator('body').innerText()
    expect(settingsText).toContain('PWA, offline & penyimpanan')
    expect(settingsText).toMatch(/Pasang PWA: lewat menu browser|Siap dipasang di perangkat ini/)
    expect(settingsText).toContain('Cek pembaruan')
    expect(settingsText).toContain('Tidak ada pembaruan aplikasi yang menunggu.')
    expect(settingsText).not.toMatch(/(?:^|\s)(?:pwa|set|ws|editor|coll|auth|nav)\.update/)

    await page.locator('aside').getByRole('link', { name: 'Label', exact: true }).click()
    await page.getByRole('heading', { name: 'Label, Arsip & Sampah' }).waitFor({ timeout: 20_000 })
    const collectionsText = await page.locator('body').innerText()
    expect(collectionsText).not.toMatch(/(?:^|\s)(?:pwa|set|ws|editor|coll|auth|nav)\.[a-zA-Z]/)

    await page.goto(`${BASE}/?lang=id`, { waitUntil: 'load' })
    await page.getByRole('heading', { name: 'Tulis sekarang, temukan lagi nanti.' }).waitFor({ timeout: 15_000 })
    const landingText = await page.locator('body').innerText()
    expect(landingText).not.toMatch(/(?:^|\s)(?:pwa|set|ws|editor|coll|auth|nav|hero|landing)\.[a-zA-Z]/)

    // Back to English via the landing switch: the note content is still untouched.
    await page.locator('[data-l="en"]').click()
    await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 10_000 })
    await page.goto(`${BASE}/editor/${note.id}`, { waitUntil: 'load' })
    await page.locator('#ed-title').waitFor({ state: 'visible', timeout: 20_000 })
    await page.waitForFunction(
      (wanted) => (document.querySelector('#ed-title') as HTMLInputElement | null)?.value === wanted,
      title,
    )
    expect(await page.locator('#ed-title').inputValue()).toBe(title)
    expect(await page.locator('textarea[aria-label="Note body"]').inputValue()).toBe(body)
  })

  test('F15 keyboard navigation, focus order/trap, landmarks, labels, reduced motion and Light/Dark persist', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f15-a11y'))
    const note = await createNoteApi(page, { title: 'Aksesibilitas', body: 'Konten uji keyboard' })
    await page.goto(`${BASE}/notes`, { waitUntil: 'load' })
    await waitNotesReady(page)

    // Skip link is the first Tab stop, becomes visible, and moves to #main.
    await page.keyboard.press('Tab')
    const firstFocus = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null
      return {
        className: active?.className ?? '',
        text: active?.textContent?.trim() ?? '',
        top: active?.getBoundingClientRect().top ?? -1,
      }
    })
    expect(firstFocus.className).toContain('skip')
    expect(firstFocus.text).toBe('Skip to content')
    expect(firstFocus.top).toBeGreaterThanOrEqual(0)
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => location.hash === '#main', null, { timeout: 10_000 })

    // Every interactive control exposes an accessible name on core screens.
    const unnamedControls = async (selector = 'main') => {
      return page.evaluate((scopeSelector) => {
        const scope = document.querySelector(scopeSelector) ?? document.body
        const offenders: string[] = []
        const controls = scope.querySelectorAll<HTMLElement>(
          'button, a[href], input:not([type="hidden"]), textarea, select',
        )
        for (const element of controls) {
          if (element.getAttribute('aria-hidden') === 'true' || element.closest('[aria-hidden="true"]')) continue
          if (element instanceof HTMLButtonElement || element instanceof HTMLAnchorElement) {
            const name =
              element.getAttribute('aria-label') ??
              element.textContent?.trim() ??
              element.getAttribute('title') ??
              ''
            if (!name) offenders.push(`${element.tagName.toLowerCase()}:${element.outerHTML.slice(0, 80)}`)
          } else {
            const input = element as HTMLInputElement
            const labels = input.labels ? [...input.labels].map((label) => label.textContent?.trim() ?? '') : []
            const name =
              input.getAttribute('aria-label') ??
              labels.join(' ') ??
              input.getAttribute('placeholder') ??
              input.getAttribute('title') ??
              ''
            if (!name.trim()) offenders.push(`${element.tagName.toLowerCase()}:${element.outerHTML.slice(0, 80)}`)
          }
        }
        return offenders
      }, selector)
    }
    expect(await unnamedControls()).toEqual([])
    expect(await page.locator('main#main').count()).toBe(1)
    expect(await page.locator('aside[aria-label="Workspace navigation"]').count()).toBe(1)
    expect(await page.locator('a.skip[href="#main"]').count()).toBe(1)
    expect(await page.locator('[role="status"], [role="alert"], [aria-live]').count()).toBeGreaterThan(0)
    expect(await page.locator('a[aria-current="page"]').count()).toBeGreaterThanOrEqual(1)

    await page.goto(`${BASE}/editor/${note.id}`, { waitUntil: 'load' })
    await page.locator('textarea[aria-label="Note body"]').waitFor({ state: 'visible', timeout: 20_000 })
    expect(await unnamedControls()).toEqual([])
    expect(await page.locator('[aria-label="Note colour palette"] [aria-pressed]').count()).toBe(6)

    // Modal focus trap: focus starts inside, Tab/Shift+Tab stay inside, Escape restores focus.
    await page.locator('aside').getByRole('link', { name: 'Settings', exact: true }).click()
    await page.getByRole('heading', { name: 'Settings & Data' }).waitFor({ timeout: 20_000 })
    expect(await unnamedControls()).toEqual([])
    const trigger = page.locator('aside').getByRole('button', { name: /^Sign out$/ })
    await trigger.focus()
    await trigger.click()
    const dialog = page.locator('[role="dialog"]')
    await dialog.waitFor({ state: 'visible', timeout: 10_000 })
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('[role="dialog"]')), null, {
      timeout: 10_000,
    })
    for (let index = 0; index < 10; index += 1) {
      await page.keyboard.press(index % 3 === 2 ? 'Shift+Tab' : 'Tab')
      const inside = await page.evaluate(() =>
        Boolean((document.activeElement as HTMLElement | null)?.closest('[role="dialog"]')),
      )
      expect(inside).toBe(true)
    }
    const outline = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement
      const style = getComputedStyle(active)
      return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth }
    })
    expect(outline.outlineStyle).not.toBe('none')
    expect(parseFloat(outline.outlineWidth)).toBeGreaterThanOrEqual(2)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 })
    expect(
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent?.trim() ?? ''),
    ).toBe('Sign out')

    // Light → Dark toggle persists across reload and changes the resolved theme.
    const themeBtn = page.locator('button[data-theme-btn]')
    for (let step = 0; step < 3 && (await themeBtn.getAttribute('data-mode')) !== 'dark'; step += 1) {
      await themeBtn.click()
    }
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'), null, {
      timeout: 10_000,
    })
    expect(await page.evaluate(() => localStorage.getItem('azkeep:theme'))).toBe('dark')
    expect(await page.locator('button[data-theme-btn]').getAttribute('aria-label')).toContain('Dark')
    await page.reload({ waitUntil: 'load' })
    await page.getByRole('heading', { name: 'Settings & Data' }).waitFor({ timeout: 20_000 })
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true)
    await themeBtn.click()
    await page.waitForFunction(
      () => document.querySelector('button[data-theme-btn]')?.getAttribute('data-mode') === 'system',
      null,
      { timeout: 10_000 },
    )

    // prefers-reduced-motion + explicit ?rm=1 remove decorative animation/transition time.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
    const motion = await page.evaluate(() => {
      const button = document.querySelector('.btn') as HTMLElement | null
      const style = button ? getComputedStyle(button) : null
      return {
        transitionSeconds: style ? Math.max(...style.transitionDuration.split(',').map((v) => parseFloat(v) || 0)) : 99,
        animationSeconds: style ? Math.max(...style.animationDuration.split(',').map((v) => parseFloat(v) || 0)) : 99,
        scrollBehavior: getComputedStyle(document.documentElement).scrollBehavior,
      }
    })
    expect(motion.transitionSeconds).toBeLessThanOrEqual(0.01)
    expect(motion.animationSeconds).toBeLessThanOrEqual(0.01)
    expect(motion.scrollBehavior).toBe('auto')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto(`${BASE}/?rm=1`, { waitUntil: 'load' })
    expect(await page.evaluate(() => document.documentElement.classList.contains('rm'))).toBe(true)
    const rmMotion = await page.evaluate(() => {
      const button = document.querySelector('.btn') as HTMLElement | null
      return button ? Math.max(...getComputedStyle(button).transitionDuration.split(',').map((v) => parseFloat(v) || 0)) : 99
    })
    expect(rmMotion).toBeLessThanOrEqual(0.01)
  })

  test('F15 axe WCAG A/AA scans report zero violations across EN/ID and Light/Dark', async () => {
    const axe = async (page: Page, label: string) => {
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
      const summary = results.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.slice(0, 3).map((node) => ({
          target: node.target,
          summary: node.failureSummary?.split('\n').slice(0, 3).join(' | '),
        })),
      }))
      expect(summary, `${label}: ${JSON.stringify(summary)}`).toEqual([])
    }

    const anonContext = await openContext()
    const anonPage = await anonContext.newPage()
    await anonPage.goto(`${BASE}/`, { waitUntil: 'load' })
    await anonPage.getByRole('heading', { name: 'Write now, find it later.' }).waitFor({ timeout: 15_000 })
    await axe(anonPage, 'landing EN light')
    await anonPage.evaluate(() => localStorage.setItem('azkeep:theme', 'dark'))
    await anonPage.reload({ waitUntil: 'load' })
    await anonPage.getByRole('heading', { name: 'Write now, find it later.' }).waitFor({ timeout: 15_000 })
    await axe(anonPage, 'landing EN dark')
    await anonPage.evaluate(() => {
      localStorage.setItem('azkeep:theme', 'light')
      localStorage.setItem('azkeep:lang', 'id')
    })
    await anonPage.goto(`${BASE}/auth`, { waitUntil: 'load' })
    await anonPage.locator('a.gsi-btn').first().waitFor({ state: 'visible', timeout: 15_000 })
    await axe(anonPage, 'auth ID light')

    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f15-axe'))
    const labelResponse = await apiFetch(page, '/api/labels', 'POST', {
      operation_id: crypto.randomUUID(),
      name: 'Audit',
    })
    const active = await createNoteApi(page, {
      title: 'Catatan audit 🚀',
      body: 'Isi Unicode dan <script>alert(1)</script> teks biasa.',
      labelIds: [labelResponse.data.data.label.id],
    })
    const archived = await createNoteApi(page, { title: 'Arsip audit', body: 'isi arsip' })
    await apiFetch(page, `/api/notes/${archived.id}/archive`, 'POST', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })
    const trashed = await createNoteApi(page, { title: 'Sampah audit', body: 'isi sampah' })
    await apiFetch(page, `/api/notes/${trashed.id}/trash`, 'POST', {
      operation_id: crypto.randomUUID(),
      base_revision: 1,
    })

    const setTheme = async (theme: 'light' | 'dark' | 'system') => {
      await page.evaluate((value) => localStorage.setItem('azkeep:theme', value), theme)
    }
    const setLang = async (lang: 'en' | 'id') => {
      await page.evaluate((value) => localStorage.setItem('azkeep:lang', value), lang)
    }

    await setLang('en')
    await setTheme('light')
    await page.goto(`${BASE}/notes`, { waitUntil: 'load' })
    await waitNotesReady(page)
    await page.locator('.note-card', { hasText: 'Catatan audit' }).waitFor({ timeout: 20_000 })
    await axe(page, 'notes EN light')
    await setTheme('dark')
    await page.reload({ waitUntil: 'load' })
    await waitNotesReady(page)
    await page.locator('.note-card', { hasText: 'Catatan audit' }).waitFor({ timeout: 20_000 })
    await axe(page, 'notes EN dark')

    await setLang('id')
    await page.reload({ waitUntil: 'load' })
    await page.locator('input[aria-label="Cari catatan"]').waitFor({ state: 'visible', timeout: 20_000 })
    await page.locator('.note-card').first().waitFor({ timeout: 20_000 })
    await axe(page, 'notes ID dark')

    await setLang('en')
    await setTheme('light')
    await page.goto(`${BASE}/collections?view=labels`, { waitUntil: 'load' })
    await page.getByRole('heading', { name: 'Labels, Archive & Trash' }).waitFor({ timeout: 20_000 })
    await axe(page, 'collections labels light')
    await page.goto(`${BASE}/collections?view=archive`, { waitUntil: 'load' })
    await page.locator('.collection-row', { hasText: 'Arsip audit' }).waitFor({ timeout: 15_000 })
    await axe(page, 'collections archive light')
    await page.goto(`${BASE}/collections?view=trash`, { waitUntil: 'load' })
    await page.locator('.collection-row', { hasText: 'Sampah audit' }).waitFor({ timeout: 15_000 })
    await axe(page, 'collections trash light')

    await page.goto(`${BASE}/settings`, { waitUntil: 'load' })
    await page.getByRole('heading', { name: 'Settings & Data' }).waitFor({ timeout: 20_000 })
    await axe(page, 'settings EN light')
    await setTheme('dark')
    await page.reload({ waitUntil: 'load' })
    await page.getByRole('heading', { name: 'Settings & Data' }).waitFor({ timeout: 20_000 })
    await axe(page, 'settings EN dark')

    const trigger = page.locator('aside').getByRole('button', { name: /^Sign out$/ })
    await trigger.click()
    await page.locator('[role="dialog"]').waitFor({ state: 'visible', timeout: 10_000 })
    // Let the modal's fade-in finish so axe samples the resting colours, not a translucent mid-animation frame.
    await page.waitForFunction(
      () => {
        const dialog = document.querySelector('[role="dialog"]')
        return Boolean(dialog && getComputedStyle(dialog.parentElement as HTMLElement).opacity === '1')
      },
      null,
      { timeout: 10_000 },
    )
    await axe(page, 'sign-out modal dark')
    await page.keyboard.press('Escape')

    await setTheme('light')
    await page.goto(`${BASE}/editor/${active.id}`, { waitUntil: 'load' })
    await page.locator('textarea[aria-label="Note body"]').waitFor({ state: 'visible', timeout: 20_000 })
    await axe(page, 'editor EN light')
  })
})

// ── F16 ─────────────────────────────────────────────────────────────────────

describe('F16 beta quota and draft download', () => {
  test('F16 server rejects the 2001st note, secures a recovery draft and lets the user download it', async () => {
    const context = await openContext()
    const page = await context.newPage()
    await login(page, uniqueIdentity('f16'))
    const me = await apiFetch(page, '/api/auth/me')
    const userId = me.data.data.user.id as string

    // Fill the account to the 2,000-note beta limit directly in the preview SQLite DB.
    const db = new Database(dbPath)
    try {
      db.exec('PRAGMA foreign_keys = ON;')
      const insert = db.prepare(
        `INSERT INTO notes (id, user_id, type, title, body_text, items_json, color, pinned, revision, byte_size, archived_at, deleted_at, conflict_of_id, created_at, updated_at, seq)
         VALUES (?, ?, 'text', ?, ?, NULL, 'default', 0, 1, ?, NULL, NULL, NULL, ?, ?, ?)`,
      )
      const now = new Date().toISOString()
      db.transaction(() => {
        for (let index = 1; index <= 2000; index += 1) {
          insert.run(crypto.randomUUID(), userId, `Seed ${index}`, 'Seed body', 160, now, now, index)
        }
        db.prepare(
          `INSERT INTO user_sync_counters (user_id, last_seq, min_retained_seq) VALUES (?, 2000, 0)
           ON CONFLICT(user_id) DO UPDATE SET last_seq = excluded.last_seq, min_retained_seq = excluded.min_retained_seq`,
        ).run(userId)
      })()
    } finally {
      db.close()
    }

    const rejected = await apiFetch(page, '/api/notes', 'POST', {
      type: 'text',
      operation_id: crypto.randomUUID(),
      title: 'Catatan ke-2001',
      body: 'Harus ditolak',
    })
    expect(rejected.status).toBe(413)
    expect(rejected.data.error.code).toBe('QUOTA_EXCEEDED')

    await page.locator('a[href="/editor/new"]').first().click()
    await page.waitForURL(/\/editor\/new(?:\?|$)/, { timeout: 20_000 })
    await page.locator('#ed-title').fill('Catatan ke-2001 dari UI')
    await page.locator('textarea[aria-label="Note body"]').fill('Isi draf kuota yang harus bisa diunduh')
    await page.getByText('Beta account limit reached').first().waitFor({ timeout: 25_000 })
    await page.locator('section.draft-panel').waitFor({ state: 'visible', timeout: 25_000 })
    await page.getByText('This note cannot sync to the cloud because the account reached the beta limit.').first().waitFor({
      timeout: 10_000,
    })
    await waitPill(page, 'draft secured')

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15_000 }),
      page.getByRole('button', { name: 'Download draft JSON' }).first().click(),
    ])
    const draftJson = JSON.parse(await readDownload(download))
    expect(download.suggestedFilename()).toBe('azkeep-recovery-draft.json')
    expect(draftJson.kind).toBe('azkeep-recovery-draft')
    expect(JSON.stringify(draftJson.payload)).toContain('Catatan ke-2001 dari UI')
    expect(JSON.stringify(draftJson.payload)).toContain('Isi draf kuota yang harus bisa diunduh')
    expect(await browserDbNames(page)).toContain(`azkeep:u:${userId}`)
  })
})

// ── F17 ─────────────────────────────────────────────────────────────────────

describe('F17 account deletion with reauth, optional export and reconnect block', () => {
  test('F17 mismatched reauth is rejected, confirmed DELETE clears data and blocks re-login', async () => {
    const context = await openContext()
    const page = await context.newPage()
    const identity = uniqueIdentity('f17')
    await login(page, identity)
    const me = await apiFetch(page, '/api/auth/me')
    const userId = me.data.data.user.id as string
    await createNoteApi(page, { title: 'Hapus akun', body: 'Data sebelum dihapus' })

    await page.goto(`${BASE}/settings`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('heading', { name: 'Settings & Data' }).waitFor({ timeout: 20_000 })
    const openDelete = async () => {
      await page.getByRole('button', { name: 'Delete account…' }).click()
      const dialog = page.locator('[role="dialog"]')
      await dialog.getByRole('heading', { name: 'Delete AzKeep account?' }).waitFor({ timeout: 10_000 })
      return dialog
    }

    // Optional export is offered inside the deletion modal.
    const dialog = await openDelete()
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15_000 }),
      dialog.getByRole('button', { name: 'Export JSON first' }).click(),
    ])
    const exported = JSON.parse(await readDownload(download))
    expect(exported.format).toBe('azkeep-export')
    expect(exported.notes.some((note: any) => note.title === 'Hapus akun')).toBe(true)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 })

    // Reauth with a different Google account must not enable deletion.
    const dialog2 = await openDelete()
    idp.nextIdentity = uniqueIdentity('f17-other')
    await dialog2.getByRole('link', { name: 'Re-authenticate with Google' }).click()
    await waitForLocation(page, /\/settings\?.*reauth=mismatch/)
    await page.getByText('That Google account did not match this AzKeep session. Nothing was deleted.').first().waitFor({
      timeout: 20_000,
    })
    expect((await apiFetch(page, '/api/auth/me')).data.data.user.id).toBe(userId)

    // Same-account reauth succeeds and unlocks typed confirmation.
    const dialog3 = await openDelete()
    idp.nextIdentity = identity
    await dialog3.getByRole('link', { name: 'Re-authenticate with Google' }).click()
    await waitForLocation(page, /\/settings\?.*reauth=done/)
    await page.getByText('Google re-authentication confirmed. You can delete your account within 5 minutes.').first().waitFor({
      timeout: 20_000,
    })

    const finalDialog = await openDelete()
    await finalDialog.getByText('Recent Google re-authentication confirmed (5-minute window).').waitFor({
      timeout: 20_000,
    })
    const confirmInput = finalDialog.locator('#delete-confirm-input')
    const confirmButton = finalDialog.getByRole('button', { name: 'Delete account permanently' })
    await confirmInput.fill('delete')
    expect(await confirmButton.isDisabled()).toBe(true)
    await confirmInput.fill('DELETE')
    expect(await confirmButton.isDisabled()).toBe(false)
    await confirmButton.click()
    await waitForLocation(page, /\/auth\?.*signedout=(?:1|true)/)
    await page.getByText('You signed out').first().waitFor({ timeout: 15_000 })
    expect((await apiFetch(page, '/api/auth/me')).status).toBe(401)
    expect(await browserDbNames(page)).not.toContain(`azkeep:u:${userId}`)

    const db = new Database(dbPath)
    try {
      const ledger = db.prepare('SELECT user_id, purge_after FROM deletion_ledger WHERE user_id = ?').get(userId) as
        | { user_id: string; purge_after: string }
        | null
      expect(ledger?.user_id).toBe(userId)
      expect(ledger?.purge_after).toBeTruthy()
      const userRow = db.prepare('SELECT deleted_at FROM users WHERE id = ?').get(userId) as
        | { deleted_at: string | null }
        | null
      expect(userRow?.deleted_at).toBeTruthy()
      const sessions = db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?').get(userId) as { c: number }
      expect(Number(sessions.c)).toBe(0)
    } finally {
      db.close()
    }

    // Reconnecting with the same Google identity is blocked by the deletion ledger.
    const retryContext = await openContext()
    const retryPage = await retryContext.newPage()
    idp.nextIdentity = identity
    await retryPage.goto(`${BASE}/auth`, { waitUntil: 'domcontentloaded' })
    await retryPage.locator('a.gsi-btn').first().click()
    await waitForLocation(retryPage, /\/auth\?.*error=account_unavailable/)
    await retryPage.getByText('Account unavailable').first().waitFor({ timeout: 15_000 })
    expect((await apiFetch(retryPage, '/api/auth/me')).status).toBe(401)
  })
})
