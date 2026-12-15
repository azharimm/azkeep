/**
 * Phase 5 beta-limit benchmark (local baseline).
 *
 * Seeds a deterministic 2,000-note / ~20 MiB account into a throwaway SQLite
 * preview database, then measures:
 *  - HTTP sync pages, empty delta and single-note open against the built preview
 *  - D1/SQLite query timings (including a reference LIKE search; app search is client-side)
 *  - cold/warm workspace open and in-browser search with Chromium
 *    (mobile mid-range profile: 390x844, 4x CPU slowdown; plus desktop reference)
 *
 * Usage: bun run benchmark:beta [-- --no-build] [-- --out=path.json] [-- --profiles=mobile,desktop]
 * The script starts and stops its own preview server, mock OIDC provider, browser
 * and temporary database. It never reads .dev.vars and never touches dev data.
 */
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { BETA_LIMITS, SYNC_DEFAULT_LIMIT } from '@/shared/constants'
import { computeNoteByteSize, type QuotaNote } from '@/shared/quota'
import type { NoteColor } from '@/shared/constants'
import { createMockOidcProvider, type MockIdentity, type MockOidcProvider } from '../tests/helpers/mock-oidc'

const repo = path.resolve(import.meta.dir, '..')
const args = new Set(process.argv.slice(2))
const flagValue = (name: string): string | undefined => {
  const prefix = `--${name}=`
  return process.argv.slice(2).find((arg) => arg.startsWith(prefix))?.slice(prefix.length)
}
const shouldBuild = !args.has('--no-build')
const outPath = flagValue('out')
const requestedProfiles = (flagValue('profiles') ?? 'mobile,desktop')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)

interface SeedResult {
  userId: string
  noteCount: number
  totalBytes: number
  checklistCount: number
  archivedCount: number
  trashedCount: number
  pinnedCount: number
  visibleActiveCount: number
  labelCount: number
  noteLabelCount: number
  searchCounts: { zephyr: number; kopi: number; none: number }
  sampleNoteId: string
}

interface ProfileResult {
  name: string
  viewport: { width: number; height: number }
  cpuThrottle: number
  coldOpenMs: { shell: number | null; firstCard: number | null; allCards: number | null; synced: number | null }
  warmOpenMs: { shell: number | null; firstCard: number | null; allCards: number | null; synced: number | null }
  searchMs: Record<string, { ms: number; cards: number }>
}

function findChromium(): string {
  const candidates: string[] = []
  if (process.env.CHROMIUM_PATH) candidates.push(process.env.CHROMIUM_PATH)
  try {
    candidates.push(chromium.executablePath())
  } catch {
    // Default executable resolution may fail; fall through to cached browsers.
  }
  const roots = ['/data/.cache/ms-playwright', path.join(process.env.HOME ?? '', '.cache', 'ms-playwright')]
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
  if (!found) throw new Error('No Chromium executable found for benchmark.')
  return found
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') })
    const port = server.port
    server.stop(true)
    if (!port) reject(new Error('Could not allocate a benchmark port.'))
    else resolve(port)
  })
}

function deterministicUuid(prefix: number, index: number): string {
  return `${prefix.toString(16).padStart(8, '0')}-0000-4000-8000-${(index % 0x1000000000000).toString(16).padStart(12, '0')}`
}

function isoMinutesBefore(baseMs: number, minutes: number): string {
  return new Date(baseMs - minutes * 60_000).toISOString()
}

function buildTextBody(prefix: string, targetChars: number): string {
  const filler = ' lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.'
  let body = prefix
  while (body.length < targetChars) body += filler
  return body.slice(0, targetChars)
}

function seedBetaAccount(dbPath: string, userId: string): SeedResult {
  const db = new Database(dbPath)
  const baseMs = Date.UTC(2026, 11, 1, 12, 0, 0)
  const maxBytes = BETA_LIMITS.maxAccountBytes
  const targetTotal = maxBytes - 120_000 // keep comfortably inside the 20 MiB ceiling

  const labelIds = Array.from({ length: 20 }, (_, index) => deterministicUuid(0x1b000000, index + 1))
  const labels = labelIds.map((id, index) => ({
    id,
    name: `Beta label ${String(index + 1).padStart(2, '0')}`,
    created_at: isoMinutesBefore(baseMs, 100_000 + index),
    updated_at: isoMinutesBefore(baseMs, 100_000 + index),
  }))

  interface SeededNote {
    id: string
    type: 'text' | 'checklist'
    title: string
    body: string | null
    items: Array<{ id: string; text: string; checked: boolean; order: number }> | null
    color: NoteColor
    pinned: boolean
    byteSize: number
    archived_at: string | null
    deleted_at: string | null
    labelIds: string[]
    updated_at: string
    created_at: string
    seq: number
  }

  const colors: NoteColor[] = ['default', 'sand', 'sage', 'sky', 'lavender', 'rose']
  const notes: SeededNote[] = []
  let totalBytes = 0
  let checklistCount = 0
  let archivedCount = 0
  let trashedCount = 0
  let pinnedCount = 0
  let visibleActiveCount = 0
  let noteLabelCount = 0

  for (let index = 1; index <= BETA_LIMITS.maxNotesPerAccount; index += 1) {
    const type: 'text' | 'checklist' = index % 10 === 0 ? 'checklist' : 'text'
    const topic = ['Project', 'Journal', 'Recipe', 'Idea', 'Meeting', 'Travel'][index % 6] ?? 'Note'
    const title = `Beta note ${String(index).padStart(4, '0')} · ${topic}`
    const pinned = index % 19 === 0
    const archived_at = index % 37 === 0 ? isoMinutesBefore(baseMs, index) : null
    const deleted_at = index % 83 === 0 ? isoMinutesBefore(baseMs, index) : null
    const color = colors[index % colors.length] ?? 'default'
    const firstLabel = labelIds[(index - 1) % labelIds.length] ?? labelIds[0]!
    let secondLabel = labelIds[(index * 7) % labelIds.length] ?? labelIds[1]!
    if (secondLabel === firstLabel) secondLabel = labelIds[(index + 1) % labelIds.length] ?? labelIds[1]!
    const noteLabelIds = index % 5 === 0 ? [firstLabel] : [...new Set([firstLabel, secondLabel])].sort()
    const targetBytes = Math.floor(targetTotal / BETA_LIMITS.maxNotesPerAccount) + ((index % 5) - 2) * 150
    const created_at = isoMinutesBefore(baseMs, index * 2)
    const updated_at = isoMinutesBefore(baseMs, index)

    const markerWords: string[] = ['azkeep']
    if (index % 7 === 0) markerWords.push('kopi')
    if (index % 97 === 0) markerWords.push('zephyr')
    const prefix = `AzKeep beta note ${index}. ${markerWords.join(' ')}.`

    let note: SeededNote
    if (type === 'text') {
      const fixed = computeNoteByteSize({
        type: 'text',
        title,
        body: '',
        color,
        pinned,
        labelIds: noteLabelIds,
        archived_at,
        deleted_at,
      })
      const body = buildTextBody(prefix, Math.max(prefix.length, targetBytes - fixed))
      const quotaNote: QuotaNote = {
        type: 'text',
        title,
        body,
        color,
        pinned,
        labelIds: noteLabelIds,
        archived_at,
        deleted_at,
      }
      const byteSize = computeNoteByteSize(quotaNote)
      note = {
        id: deterministicUuid(0x1c000000, index),
        type,
        title,
        body,
        items: null,
        color,
        pinned,
        byteSize,
        archived_at,
        deleted_at,
        labelIds: noteLabelIds,
        updated_at,
        created_at,
        seq: index,
      }
    } else {
      checklistCount += 1
      const itemCount = 16
      for (let itemIndex = 0; itemIndex < itemCount; itemIndex += 1) {
        // Filled below after sizing the items.
        void itemIndex
      }
      const items = Array.from({ length: itemCount }, (_, itemIndex) => ({
        id: deterministicUuid(0x1d000000 + index, itemIndex + 1),
        text: '',
        checked: itemIndex % 2 === 0,
        order: itemIndex,
      }))
      const emptySize = computeNoteByteSize({
        type: 'checklist',
        title,
        items,
        color,
        pinned,
        labelIds: noteLabelIds,
        archived_at,
        deleted_at,
      })
      const perItem = Math.max(40, Math.floor((targetBytes - emptySize) / itemCount) - 4)
      for (const item of items) {
        const itemPrefix = `${prefix} item ${item.order + 1}`
        item.text = buildTextBody(itemPrefix, Math.min(BETA_LIMITS.maxChecklistItemChars, Math.max(itemPrefix.length, perItem)))
      }
      let byteSize = computeNoteByteSize({
        type: 'checklist',
        title,
        items,
        color,
        pinned,
        labelIds: noteLabelIds,
        archived_at,
        deleted_at,
      })
      let guard = 0
      while (byteSize < targetBytes && guard < 20) {
        const last = items[items.length - 1]
        if (!last) break
        const delta = targetBytes - byteSize
        const grow = Math.min(delta, BETA_LIMITS.maxChecklistItemChars - 1 - last.text.length)
        if (grow <= 0) break
        last.text += 'x'.repeat(grow)
        byteSize = computeNoteByteSize({
          type: 'checklist',
          title,
          items,
          color,
          pinned,
          labelIds: noteLabelIds,
          archived_at,
          deleted_at,
        })
        guard += 1
      }
      note = {
        id: deterministicUuid(0x1c000000, index),
        type,
        title,
        body: null,
        items,
        color,
        pinned,
        byteSize,
        archived_at,
        deleted_at,
        labelIds: noteLabelIds,
        updated_at,
        created_at,
        seq: index,
      }
    }

    if (archived_at) archivedCount += 1
    if (deleted_at) trashedCount += 1
    if (archived_at || deleted_at) {
      // Counted in quota; excluded from either the browse list or search results.
    }
    if (!archived_at && !deleted_at) visibleActiveCount += 1
    if (pinned) pinnedCount += 1
    totalBytes += note.byteSize
    noteLabelCount += note.labelIds.length
    notes.push(note)
  }

  if (totalBytes > BETA_LIMITS.maxAccountBytes) {
    throw new Error(`Seed generation exceeded beta byte quota: ${totalBytes}`)
  }

  const searchCounts = { zephyr: 0, kopi: 0, none: 0 }
  for (const note of notes) {
    if (note.deleted_at) continue
    const haystack = `${note.title}\n${note.body ?? note.items?.map((item) => item.text).join('\n') ?? ''}`.toLowerCase()
    if (haystack.includes('zephyr')) searchCounts.zephyr += 1
    if (haystack.includes('kopi')) searchCounts.kopi += 1
    if (haystack.includes('tidak-ada-sama-sekali')) searchCounts.none += 1
  }

  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  const insertLabel = db.prepare(
    'INSERT INTO labels (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  )
  const insertNote = db.prepare(
    `INSERT INTO notes
      (id, user_id, type, title, body_text, items_json, color, pinned, revision, byte_size,
       archived_at, deleted_at, conflict_of_id, created_at, updated_at, seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, NULL, ?, ?, ?)`,
  )
  const insertNoteLabel = db.prepare(
    'INSERT INTO note_labels (user_id, note_id, label_id) VALUES (?, ?, ?)',
  )
  db.transaction(() => {
    for (const label of labels) {
      insertLabel.run(label.id, userId, label.name, label.created_at, label.updated_at)
    }
    for (const note of notes) {
      insertNote.run(
        note.id,
        userId,
        note.type,
        note.title,
        note.body,
        note.items ? JSON.stringify(note.items) : null,
        note.color,
        note.pinned ? 1 : 0,
        note.byteSize,
        note.archived_at,
        note.deleted_at,
        note.created_at,
        note.updated_at,
        note.seq,
      )
      for (const labelId of note.labelIds) insertNoteLabel.run(userId, note.id, labelId)
    }
    db.prepare(
      `INSERT INTO user_sync_counters (user_id, last_seq, min_retained_seq) VALUES (?, ?, 0)
       ON CONFLICT(user_id) DO UPDATE SET last_seq = excluded.last_seq, min_retained_seq = 0`,
    ).run(userId, notes.length)
  })()
  db.close()

  const sample = notes.find((note) => note.type === 'text' && !note.archived_at && !note.deleted_at)
  if (!sample) throw new Error('Seed did not create a sample text note.')
  return {
    userId,
    noteCount: notes.length,
    totalBytes,
    checklistCount,
    archivedCount,
    trashedCount,
    pinnedCount,
    visibleActiveCount,
    labelCount: labels.length,
    noteLabelCount,
    searchCounts,
    sampleNoteId: sample.id,
  }
}

function average(values: number[]): number {
  if (values.length === 0) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

function round(value: number, digits = 1): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function benchmarkSql(dbPath: string, userId: string, sampleNoteId: string): Record<string, unknown> {
  const db = new Database(dbPath, { readonly: true })
  try {
    const pageStmt = db.prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY seq ASC, id ASC LIMIT ?')
    const fullStmt = db.prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY seq ASC, id ASC')
    const deltaStmt = db.prepare(
      `SELECT kind, entity_id, seq FROM (
         SELECT 'note' AS kind, id AS entity_id, seq FROM notes WHERE user_id = ? AND seq > ?
         UNION ALL
         SELECT 'tombstone' AS kind, entity_id, seq FROM sync_tombstones WHERE user_id = ? AND seq > ?
       ) ORDER BY seq ASC, entity_id ASC LIMIT ?`,
    )
    const likeStmt = db.prepare(
      `SELECT id, title, updated_at FROM notes
       WHERE user_id = ? AND deleted_at IS NULL AND (title LIKE ? OR body_text LIKE ? OR items_json LIKE ?)
       ORDER BY updated_at DESC LIMIT 50`,
    )
    const singleStmt = db.prepare('SELECT * FROM notes WHERE user_id = ? AND id = ?')

    const measure = (runs: number, fn: () => unknown): number[] => {
      for (let warm = 0; warm < 2; warm += 1) fn()
      const samples: number[] = []
      for (let run = 0; run < runs; run += 1) {
        const started = performance.now()
        fn()
        samples.push(performance.now() - started)
      }
      return samples
    }

    const pageSamples = measure(10, () => pageStmt.all(userId, SYNC_DEFAULT_LIMIT))
    const fullSamples = measure(4, () => fullStmt.all(userId))
    const deltaSamples = measure(10, () => deltaStmt.all(userId, 2000, userId, 2000, SYNC_DEFAULT_LIMIT + 1))
    const likeSamples = measure(8, () => likeStmt.all(userId, '%zephyr%', '%zephyr%', '%zephyr%'))
    const singleSamples = measure(10, () => singleStmt.get(userId, sampleNoteId))

    const plan = (sql: string): string[] =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail?: string }>).map(
        (row) => row.detail ?? '',
      )

    return {
      note: 'Local Bun SQLite D1-compatible adapter (not remote Cloudflare D1). App search runs client-side.',
      page200AverageMs: round(average(pageSamples), 3),
      page200MedianMs: round(median(pageSamples), 3),
      fullSnapshotAverageMs: round(average(fullSamples), 3),
      deltaEmptyMedianMs: round(median(deltaSamples), 3),
      likeSearchZephyrMedianMs: round(median(likeSamples), 3),
      singleNoteMedianMs: round(median(singleSamples), 3),
      queryPlans: {
        page200: plan('SELECT * FROM notes WHERE user_id = ? ORDER BY seq ASC, id ASC LIMIT 200'),
        delta: plan(
          `SELECT kind, entity_id, seq FROM (
             SELECT 'note' AS kind, id AS entity_id, seq FROM notes WHERE user_id = ? AND seq > ?
             UNION ALL
             SELECT 'tombstone' AS kind, entity_id, seq FROM sync_tombstones WHERE user_id = ? AND seq > ?
           ) ORDER BY seq ASC, entity_id ASC LIMIT 201`,
        ),
        likeSearch: plan(
          `SELECT id, title, updated_at FROM notes
           WHERE user_id = ? AND deleted_at IS NULL AND (title LIKE ? OR body_text LIKE ? OR items_json LIKE ?)
           ORDER BY updated_at DESC LIMIT 50`,
        ),
      },
    }
  } finally {
    db.close()
  }
}

function waitForPreviewReady(base: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 20_000
    const poll = async () => {
      try {
        const response = await fetch(`${base}/api/health`)
        if (response.ok) {
          resolve()
          return
        }
      } catch {
        // Preview still starting.
      }
      if (Date.now() > deadline) {
        reject(new Error('Preview did not become ready.'))
        return
      }
      setTimeout(() => void poll(), 100)
    }
    void poll()
  })
}

const OPEN_OBSERVER_SCRIPT = `
(() => {
  const expected = window.__benchExpectedCards;
  const bench = { shell: null, firstCard: null, allCards: null, synced: null, done: false };
  window.__bench = bench;
  const now = () => performance.now();
  const start = now();
  const tick = () => {
    const shell = document.querySelector('input[type="search"]');
    if (!bench.shell && shell) bench.shell = now();
    const cards = document.querySelectorAll('.note-card');
    if (!bench.firstCard && cards.length > 0) bench.firstCard = now();
    if (!bench.allCards && cards.length === expected) bench.allCards = now();
    const pill = document.querySelector('.sync-pill');
    const pillText = pill?.textContent ?? '';
    if (!bench.synced && /Synced|Beta limit reached/i.test(pillText)) bench.synced = now();
    if (bench.shell && bench.allCards && bench.synced) {
      bench.done = true;
      return;
    }
    if (now() - start > 90000) {
      bench.done = true;
      bench.timedOut = true;
      return;
    }
    requestAnimationFrame(tick);
  };
  tick();
})();
`

async function login(page: Page, base: string, idp: MockOidcProvider, identity: MockIdentity): Promise<void> {
  idp.nextIdentity = identity
  await page.goto(`${base}/auth`, { waitUntil: 'domcontentloaded' })
  const button = page.locator('a.gsi-btn').first()
  await button.waitFor({ state: 'visible', timeout: 20_000 })
  await button.click()
  await page.waitForURL(/\/notes(?:\?|$)/, { timeout: 40_000 })
  await page.locator('input[type="search"]').waitFor({ state: 'visible', timeout: 30_000 })
}

async function getUserId(page: Page): Promise<{ id: string; email: string }> {
  return page.evaluate(async () => {
    const response = await fetch('/api/auth/me', { credentials: 'same-origin' })
    const json = (await response.json()) as { data?: { user?: { id: string; email: string } } }
    if (!response.ok || !json.data?.user) throw new Error('Could not read current user.')
    return { id: json.data.user.id, email: json.data.user.email }
  })
}

async function measureReload(page: Page, expectedCards: number): Promise<ProfileResult['coldOpenMs']> {
  await page.evaluate((expected) => {
    ;(window as unknown as { __benchExpectedCards: number }).__benchExpectedCards = expected
  }, expectedCards).catch(() => undefined)
  await page.addInitScript((expected) => {
    ;(window as unknown as { __benchExpectedCards: number }).__benchExpectedCards = expected
  }, expectedCards)
  await page.addInitScript(OPEN_OBSERVER_SCRIPT)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(
    () => Boolean((window as unknown as { __bench?: { done?: boolean } }).__bench?.done),
    null,
    { timeout: 100_000, polling: 100 },
  )
  return page.evaluate(() => {
    const bench = (window as unknown as { __bench: Record<string, unknown> }).__bench
    return {
      shell: typeof bench.shell === 'number' ? Math.round(bench.shell * 10) / 10 : null,
      firstCard: typeof bench.firstCard === 'number' ? Math.round(bench.firstCard * 10) / 10 : null,
      allCards: typeof bench.allCards === 'number' ? Math.round(bench.allCards * 10) / 10 : null,
      synced: typeof bench.synced === 'number' ? Math.round(bench.synced * 10) / 10 : null,
    }
  })
}

async function measureSearch(
  page: Page,
  query: string,
  expectedCards: number,
  searchMode: boolean,
): Promise<{ ms: number; cards: number }> {
  return page.evaluate(
    ({ query: nextQuery, expected, isSearch }) =>
      new Promise<{ ms: number; cards: number }>((resolve, reject) => {
        const input = document.querySelector('input[type="search"]') as HTMLInputElement | null
        if (!input) {
          reject(new Error('Search input not found.'))
          return
        }
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        if (!setter) {
          reject(new Error('Input value setter not found.'))
          return
        }
        const started = performance.now()
        const check = (): boolean => {
          const cards = document.querySelectorAll('.note-card').length
          if (cards !== expected) return false
          const infoBanner = document.querySelector('.banner.info')
          if (isSearch) return Boolean(infoBanner)
          return !infoBanner && !document.querySelector('.search-clear')
        }
        let finished = false
        const finish = () => {
          if (finished) return
          finished = true
          observer.disconnect()
          clearTimeout(timer)
          resolve({
            ms: Math.round((performance.now() - started) * 10) / 10,
            cards: document.querySelectorAll('.note-card').length,
          })
        }
        const observer = new MutationObserver(() => {
          if (check()) finish()
        })
        observer.observe(document.body, { subtree: true, childList: true, characterData: true })
        const timer = setTimeout(() => {
          if (finished) return
          finished = true
          observer.disconnect()
          reject(new Error(`Search "${nextQuery}" did not settle in time.`))
        }, 60_000)
        setter.call(input, nextQuery)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        if (check()) finish()
      }),
    { query, expected: expectedCards, isSearch: searchMode },
  )
}

async function main(): Promise<void> {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'azkeep-bench-'))
  const dbPath = path.join(tempDir, 'bench.sqlite')
  let preview: ReturnType<typeof Bun.spawn> | undefined
  let idp: MockOidcProvider | undefined
  let browser: Browser | undefined
  try {
    if (shouldBuild) {
      const build = Bun.spawnSync(['bun', 'run', 'build'], {
        cwd: repo,
        env: { ...process.env, NODE_ENV: 'production' },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      if (build.exitCode !== 0) {
        throw new Error(`bun run build failed:\n${new TextDecoder().decode(build.stderr)}`)
      }
    }

    idp = await createMockOidcProvider()
    const port = await freePort()
    const base = `http://localhost:${port}`
    preview = Bun.spawn(['bun', 'scripts/preview.ts'], {
      cwd: repo,
      env: {
        ...process.env,
        PORT: String(port),
        APP_URL: base,
        AZKEEP_PREVIEW_DB: dbPath,
        GOOGLE_CLIENT_ID: idp.clientId,
        GOOGLE_CLIENT_SECRET: idp.clientSecret,
        AUTH_COOKIE_SECRET: 'azkeep-benchmark-cookie-secret-0123456789abcdef',
        OIDC_ISSUER: idp.issuer,
        OIDC_AUTH_ENDPOINT: `${idp.url}/authorize`,
        OIDC_TOKEN_ENDPOINT: `${idp.url}/token`,
        OIDC_JWKS_ENDPOINT: `${idp.url}/jwks`,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    await waitForPreviewReady(base)
    browser = await chromium.launch({
      executablePath: findChromium(),
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })

    // One login+seed creates the deterministic account used by every profile.
    const setupContext = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    const setupPage = await setupContext.newPage()
    const setupIdentity: MockIdentity = {
      sub: `bench-seed-${crypto.randomUUID().slice(0, 8)}`,
      email: `bench-seed-${crypto.randomUUID().slice(0, 8)}@example.test`,
      name: 'Benchmark Seed',
    }
    await login(setupPage, base, idp, setupIdentity)
    const me = await getUserId(setupPage)
    const seed = seedBetaAccount(dbPath, me.id)
    const sqlStats = benchmarkSql(dbPath, me.id, seed.sampleNoteId)

    const profiles = requestedProfiles.filter((name): name is 'mobile' | 'desktop' => name === 'mobile' || name === 'desktop')
    const profileResults: ProfileResult[] = []
    let apiStats: Record<string, unknown> | undefined

    for (const [index, profileName] of profiles.entries()) {
      // Each profile logs in the same seeded account with a fresh browser context (clean IndexedDB).
      const context: BrowserContext = await browser.newContext({
        viewport: profileName === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 900 },
        isMobile: profileName === 'mobile',
        hasTouch: profileName === 'mobile',
        deviceScaleFactor: profileName === 'mobile' ? 2 : 1,
      })
      try {
        const page = await context.newPage()
        idp.nextIdentity = setupIdentity
        await page.goto(`${base}/auth`, { waitUntil: 'domcontentloaded' })
        const button = page.locator('a.gsi-btn').first()
        await button.waitFor({ state: 'visible', timeout: 20_000 })
        await button.click()
        await page.waitForURL(/\/notes(?:\?|$)/, { timeout: 40_000 })
        await page.locator('input[type="search"]').waitFor({ state: 'visible', timeout: 30_000 })

        const cdp = await context.newCDPSession(page)
        const cpuThrottle = profileName === 'mobile' ? 4 : 1
        let localApi: Record<string, unknown> | undefined
        if (index === 0) {
          localApi = await page.evaluate(
            async ({ sampleNoteId }) => {
              const apiSync = async () => {
                let cursor = 0
                const pages: Array<{ ms: number; bytes: number; notes: number }> = []
                let notes = 0
                const totalStart = performance.now()
                for (let guard = 0; guard < 100; guard += 1) {
                  const started = performance.now()
                  const response = await fetch(`/api/notes/sync?cursor=${cursor}&limit=200`, {
                    credentials: 'same-origin',
                  })
                  const buffer = await response.arrayBuffer()
                  const elapsed = performance.now() - started
                  const json = JSON.parse(new TextDecoder().decode(buffer)) as {
                    data?: {
                      cursor: number
                      has_more: boolean
                      notes: Array<{ id: string }>
                    }
                  }
                  if (!response.ok || !json.data) throw new Error('Sync benchmark request failed.')
                  const data = json.data
                  notes += data.notes.length
                  pages.push({ ms: Math.round(elapsed * 10) / 10, bytes: buffer.byteLength, notes: data.notes.length })
                  cursor = data.cursor
                  if (!data.has_more) break
                }
                return {
                  pages: pages.length,
                  totalMs: Math.round((performance.now() - totalStart) * 10) / 10,
                  averagePageMs: Math.round((pages.reduce((sum, p) => sum + p.ms, 0) / pages.length) * 10) / 10,
                  maxPageMs: Math.round(Math.max(...pages.map((p) => p.ms)) * 10) / 10,
                  payloadBytes: pages.reduce((sum, p) => sum + p.bytes, 0),
                  notes,
                  perPageMs: pages.map((p) => p.ms),
                }
              }
              const timedFetch = async (url: string) => {
                const started = performance.now()
                const response = await fetch(url, { credentials: 'same-origin' })
                const buffer = await response.arrayBuffer()
                return {
                  ms: Math.round((performance.now() - started) * 10) / 10,
                  status: response.status,
                  bytes: buffer.byteLength,
                }
              }
              const syncFull = await apiSync()
              const deltaSamples: number[] = []
              for (let run = 0; run < 5; run += 1) {
                const result = await timedFetch('/api/notes/sync?cursor=2000&limit=200')
                if (result.status !== 200) throw new Error('Delta benchmark failed.')
                deltaSamples.push(result.ms)
              }
              const singleSamples: number[] = []
              let singleBytes = 0
              for (let run = 0; run < 5; run += 1) {
                const result = await timedFetch(`/api/notes/${sampleNoteId}`)
                if (result.status !== 200) throw new Error('Single note benchmark failed.')
                singleSamples.push(result.ms)
                singleBytes = result.bytes
              }
              return {
                syncFull,
                syncDeltaEmptyMs: deltaSamples,
                singleNoteMs: singleSamples,
                singleNoteBytes: singleBytes,
              }
            },
            { sampleNoteId: seed.sampleNoteId },
          )
        }

        // The initial login already synced the seeded account. Wait until every
        // browsable card is rendered; at the beta cap the status pill reports
        // "Beta limit reached" instead of "Synced".
        await page.waitForFunction(
          (expected) => {
            const pill = document.querySelector('.sync-pill')?.textContent ?? ''
            return (
              document.querySelectorAll('.note-card').length === expected &&
              /Synced|Beta limit reached/i.test(pill)
            )
          },
          seed.visibleActiveCount,
          { timeout: 90_000 },
        )
        const deleteCache = async () => {
          await page.evaluate(async (uid) => {
            await new Promise<void>((resolve) => {
              const request = indexedDB.deleteDatabase(`azkeep:u:${uid}`)
              request.onsuccess = () => resolve()
              request.onerror = () => resolve()
              request.onblocked = () => resolve()
            })
          }, seed.userId)
        }
        if (profileName === 'mobile' && cpuThrottle > 1) {
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottle })
        }

        await deleteCache()
        const coldOpenMs = await measureReload(page, seed.visibleActiveCount)

        const cacheState = await page.evaluate(async (uid) => {
          return new Promise<{ count: number; bytes: number; lastSeq: number; isComplete: boolean }>((resolve, reject) => {
            const request = indexedDB.open(`azkeep:u:${uid}`)
            request.onerror = () => reject(request.error)
            request.onsuccess = () => {
              const db = request.result
              const tx = db.transaction(['notes_cache', 'sync_state'], 'readonly')
              const countReq = tx.objectStore('notes_cache').count()
              const stateReq = tx.objectStore('sync_state').get('state')
              tx.oncomplete = () => {
                const state = stateReq.result as
                  | { last_seq?: number; is_complete?: boolean; quota_usage?: { bytes?: number } }
                  | undefined
                resolve({
                  count: countReq.result,
                  bytes: state?.quota_usage?.bytes ?? 0,
                  lastSeq: state?.last_seq ?? 0,
                  isComplete: state?.is_complete === true,
                })
                db.close()
              }
              tx.onerror = () => reject(tx.error)
            }
          })
        }, seed.userId)
        if (
          cacheState.count !== seed.noteCount ||
          cacheState.bytes !== seed.totalBytes ||
          cacheState.lastSeq !== seed.noteCount ||
          !cacheState.isComplete
        ) {
          throw new Error(`Cache verification failed: ${JSON.stringify(cacheState)}`)
        }

        const warmOpenMs = await measureReload(page, seed.visibleActiveCount)
        const searchMs: ProfileResult['searchMs'] = {}
        for (const [name, query] of [
          ['zephyr', 'zephyr'],
          ['kopi', 'kopi'],
          ['none', 'tidak-ada-sama-sekali'],
        ] as const) {
          const expected =
            name === 'zephyr' ? seed.searchCounts.zephyr : name === 'kopi' ? seed.searchCounts.kopi : seed.searchCounts.none
          const found = await measureSearch(page, query, expected, true)
          searchMs[`${name}_query`] = found
          const cleared = await measureSearch(page, '', seed.visibleActiveCount, false)
          if (name === 'zephyr') searchMs.clear_to_browse = cleared
        }
        await cdp.detach().catch(() => undefined)
        if (localApi) apiStats = localApi
        profileResults.push({
          name: profileName,
          viewport: profileName === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 900 },
          cpuThrottle,
          coldOpenMs,
          warmOpenMs,
          searchMs,
        })
      } finally {
        await context.close().catch(() => undefined)
      }
    }
    await setupContext.close().catch(() => undefined)

    const results = {
      generatedAt: new Date().toISOString(),
      environment: {
        platform: `${process.platform}-${process.arch}`,
        cpu: cpus()[0]?.model ?? 'unknown',
        cpuCount: cpus().length,
        bun: Bun.version,
        chromium: browser?.version() ?? 'unknown',
        note: 'Local built preview with Bun SQLite D1 adapter; mobile profile uses 4x CPU slowdown and 390x844 viewport. Not a remote Cloudflare D1/network measurement.',
      },
      dataset: {
        notes: seed.noteCount,
        checklistNotes: seed.checklistCount,
        totalStructuredBytes: seed.totalBytes,
        totalMiB: round(seed.totalBytes / (1024 * 1024), 2),
        betaLimitBytes: BETA_LIMITS.maxAccountBytes,
        labels: seed.labelCount,
        noteLabelLinks: seed.noteLabelCount,
        archived: seed.archivedCount,
        trashed: seed.trashedCount,
        pinned: seed.pinnedCount,
        visibleActive: seed.visibleActiveCount,
        searchCounts: seed.searchCounts,
      },
      sql: sqlStats,
      api: apiStats,
      profiles: profileResults,
    }

    if (outPath) writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`)
    console.log(JSON.stringify(results, null, 2))
  } finally {
    await browser?.close().catch(() => undefined)
    preview?.kill()
    await idp?.stop().catch(() => undefined)
    if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true })
  }
}

await main()
