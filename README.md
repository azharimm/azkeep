# AzKeep

**Write now, find it later.** Fast private notes and checklists — no collaboration, no AI, no attachments, and no Google Keep integration.

AzKeep is an MIT-licensed personal notes app built in phases on Cloudflare Workers. This repository is at the **Phase 5 beta-readiness** milestone: on top of the Phase 1 Worker API, Phase 2 core workspace, Phase 3 collections & data lifecycle, and Phase 4 PWA/a11y/F01–F17 coverage, it records a reproducible benchmark baseline at the beta limits (2,000 notes / 20 MiB, mobile mid-range profile), applies targeted client optimizations found by that baseline, and adds honest [SECURITY.md](./SECURITY.md) and [PRIVACY.md](./PRIVACY.md) documentation plus a production deployment checklist. Production is deployed at `https://azkeep.azharimm.com` (Worker `azkeep`, D1 `azkeep-db`), with `https://azkeep.azhari-marzan.workers.dev` kept as an explicit working alias; OAuth stays on whichever allowed origin the visitor uses. The daily Cron trigger is still blocked by the account's 5-trigger Free limit.

## Status

### Done in Phase 0 (foundation)

- **Bun + TanStack Start/Router + Hono + Cloudflare Workers** with Vite 8 and TypeScript; design system ported from `azkeep-mockup`.
- **Shared contracts** in `src/shared/`: beta limits, Zod schemas, deterministic UTF-8 quota calculator, plain-text normalisation, safe URL sanitizer.
- **Cloudflare configuration** in `wrangler.jsonc`: D1 binding `DB`, daily Cron Trigger, vars, observability, source maps.
- **Initial D1 migration** (`migrations/0001_initial_schema.sql`) and the `/` shell with Light/Dark/System and EN/ID preferences.

### Done in Phase 1 (data/auth spike)

- **Google OIDC sign-in** (`arctic` + `jose`, no custom crypto for OIDC): `/api/auth/google` → `/api/auth/callback` → `/api/auth/me`, plus `/api/auth/logout`. Authorization Code + PKCE S256, `state`, `nonce`, single-use code, JWKS ID-token signature verification and `iss`/`aud`/`exp`/`nonce`/`email_verified` checks. Only scopes `openid email profile` are requested. Identity is `(issuer, sub)`, never email.
- **Sessions & CSRF**: opaque 256-bit session token (`azkeep_session` cookie `HttpOnly; Secure; SameSite=Lax; Path=/`, 30 days), only its SHA-256 hash is stored in D1. The `azkeep_csrf` cookie is paired with the session-bound `x-csrf-token` header on every mutation, with same-origin and `sec-fetch-site` checks. Session rotation on every login revokes the previous session. OAuth state cookie is HMAC-signed, `HttpOnly; Secure; SameSite=Lax; Path=/api/auth`, single-use, 10-minute TTL.
- **Rate limiting**: fixed-window D1 counters keyed by SHA-256(`route|ip`) — raw IPs are not stored — with `429 RATE_LIMITED` and `Retry-After`.
- **Notes API**: `POST /api/notes`, `GET /api/notes/:id`, `PATCH /api/notes/:id`, lifecycle `POST /api/notes/:id/{archive,unarchive,trash,restore}`, and permanent `DELETE /api/notes/:id` (trash only). Text and checklist notes, stable checklist item IDs, Unicode content, strict Zod validation.
- **Idempotency & conflicts**: every mutation carries `operation_id` and a revision check. The `operation_ledger` replays retries (stored result with HTTP 200) so a retried network request cannot duplicate notes, labels, or conflict copies. Stale edits create exactly one deterministic conflict copy (`conflict_of_id` pointing at the original) for `revision_mismatch`, `in_trash`, or `deleted_permanently`; the server note is never silently overwritten. Replaying the same `operation_id` returns the same copy.
- **Labels & preferences**: `GET/POST /api/labels`, `PATCH/DELETE /api/labels/:id` (case-insensitive unique names, max 100 per account), ownership enforced on note associations; deleting a label leaves notes intact. `PATCH /api/account/preferences` updates `lang`/`theme`.
- **Sync**: `GET /api/notes/sync?cursor=&limit=` returns a paginated, monotonic combined stream of notes and tombstones (`has_more`), labels, and `deleted_label_ids`. A cursor older than retained tombstones or ahead of the server (`< min_retained_seq` or `> last_seq`) returns `require_full_resync: true` with a full snapshot.
- **Beta quotas (atomic, server-side)**: 2,000 notes/account (including archived and trash), 20 MiB structured text/account, 200 checklist items/note, 200-char title, 50,000-char body, 1,000-char checklist item, 20 labels/note, 100 labels/account, 60-char label name. Exceeding limits returns `413`/`422 QUOTA_EXCEEDED` without partial writes.
- **Retention & housekeeping**: `migrations/0002_phase1_auth_sync.sql` adds session CSRF tokens, tombstone note types, `min_retained_seq`, and rate-limit buckets. Trash is purged after 30 days (server time); old tombstones advance `min_retained_seq`; expired sessions, ledger rows, and rate-limit buckets are cleaned by `scheduled()` with aggregate-only logs. Error logs never include note content, titles, labels, emails, tokens, or query strings.
- **Browser libraries** (`src/client/lib/`):
  - `idb.ts` — IndexedDB database per user (`azkeep:u:<user_id>`) with stores `notes_cache`, `labels_cache`, `sync_state`, `recovery_drafts`; atomic sync page application; drafts validated with `user_id` + `operation_id`; cross-account drafts rejected; user-scoped `BroadcastChannel` metadata events.
  - `api.ts` — same-origin credentialed JSON client with `X-CSRF-Token`, timeout/offline/network error mapping, no-store, structured `ApiResult`.
  - `sync.ts` — single-flight pull loop applying pages atomically and refreshing cached quota; `loadOfflineCache` distinguishes `offline_ready`, `offline_cache_incomplete`, and `offline_no_cache`.
  - `autosave.ts` — debounced autosave controller + `useNoteAutosave` React hook: `saving` only until the server acknowledges, offline read-only lock, recovery draft with preserved `operation_id` on disconnect/failure/401, no draft-saved claim if IndexedDB fails (`save_failed`), stale responses never overwrite newer uncommitted text, reconnect revision check before resend, conflict copies stored and cached. Every save verifies the active session still belongs to the draft owner.
  - `session.ts` — logout revokes server session, deletes that user's database, broadcasts logout; account switch purges the previous user; offline local discard is explicit; auth events notify other tabs.
- **Automated tests** cover the required spike scenarios **F01, F02, F05, F06, F07, F08, F13** at the Worker API level (`tests/worker/`) and the browser library level (`tests/client/`), including Google OIDC flow against a mock IdP, cookie/CSRF/rate-limit checks, cross-account isolation, quota limits, retry idempotency, offline drafts, reconnect conflicts, full resync, stale responses, logout cleanup, and different-account reauth.

### Done in Phase 2 (core workspace)

- **Landing page `/`**: real product landing with EN/ID + Light/Dark/System toggles (`?lang=en|id`, `?theme=light|dark|system`, `?rm=1` / `prefers-reduced-motion`), Google sign-in CTA plus a "Open notes" path for cached accounts, honest Google scope explanation (`openid email profile` only — no Gmail, Drive, or Google Keep access), and the offline read-only release note.
- **Auth states `/auth`**: handles `?error=cancelled|invalid|unavailable|account_unavailable`, `?reauth=1` (re-authenticate with account chooser while preserving the per-user cache/drafts), `?signedout=1` confirmation, offline notice, session check, and local recovery-draft list (resume or download JSON). No fake login: without Google credentials the server returns `503 AUTH_NOT_CONFIGURED` and the UI says so.
- **Notes workspace `/notes`**:
  - Sidebar with Notes, label shortcuts, account block, theme/language toggles, and offline/read-only note.
  - Search across title, body, and checklist items (Unicode and diacritic-insensitive), including archived notes and excluding Trash, with a visible local-search marker when offline; label filter chips; Pinned / Others grouping; conflict "Needs review" section; desktop quick-capture (text or checklist lines carried into the editor via `sessionStorage`) and mobile FAB at `390px`; skeleton loading, empty states, and clear offline/no-cache screen.
  - Status pill always pairs icon + text in the active locale: Synced/Tersinkron, Saving…/Menyimpan…, Offline • read-only/Offline • hanya baca, Save failed • draft secured/Gagal menyimpan • draf diamankan, Conflict secured/Konflik diamankan, Sign in again/Perlu login ulang, and quota reached; banners for offline, incomplete cache, reauth, sync error, unresolved conflicts, recovery drafts, and quota.
  - Logout dialog protects local drafts (Phase 3 adds sync-first, download, explicit discard, and honest offline local-only logout).
- **Editor `/editor/$id`** (`id=new` for a blank note, `?type=checklist` for a new checklist):
  - Text notes: optional title (200 chars), body (50,000 chars) with counters and limit validation, safe link previews (only explicit `http(s)` URLs; `tokenizePlainText` → `.ed-link`, never raw HTML).
  - Checklists: one level, stable UUID item IDs across edits/toggles/reordering, keyboard-friendly up/down controls within the same completion group, completed-items section, add-item form, 200-item / 1,000-char limits.
  - Six note colours, pin toggle, label assign/create (20 per note, 100 per account, 60-char name) with quota-aware errors, archive/unarchive, and **Close & back** kept separate from **Move to Trash** (accessible confirmation dialog with Cancel focused by default).
  - Recovery-draft panel when a save failed or was interrupted: reason text, preview, resend (plain or as a preserved conflict copy when the server revision changed / note is gone), download JSON (`azkeep-recovery-draft.json`), and discard with confirmation. Inputs stay locked until the draft is resolved; edits made while offline never silently disappear.
  - All mutating controls (FAB, quick capture, editor inputs, checklist toggles, pin/colour/label/archive/trash) lock automatically when offline or the session needs re-authentication, with an explicit reason shown in banners/tooltips.
- **Conflict resolution `/editor/$id?conflict=<copyId>`**: side-by-side read-only comparison of the server version and the preserved local conflict copy (or server deletion / trash explanation for delete-vs-edit and trash-vs-edit), with three explicit actions: **Keep both**, **Use local & archive server**, and **Use server & trash copy**. Stale lifecycle calls surface `409 CONFLICT` rather than overwriting; nothing is auto-merged or silently dropped. The screen reuses the same conflict-copy contract as the Phase 1 API/client tests.
- **Shared UI foundations**: `WorkspaceShell`, `NoteCard`, `SyncPill`, accessible `Modal` (`role="dialog"`, `aria-modal`, Escape/backdrop close, focus restore), focus-visible styles, ARIA labels, `prefers-reduced-motion` handling, and a single `deriveWorkspaceSyncStatus` priority function.
- **Automated tests**: unit coverage for notes search/grouping, checklist operations, editor model (quick capture, validation, safe links), status priority, active-profile pointer, conflict markers, and draft JSON backup helpers; client integration coverage for metadata/labels/archive, all three conflict-resolution actions, delete-vs-edit/trash-vs-edit, checklist autosave round-trip, offline read-only guards, draft rescue after permanent delete, new-note draft discard, and logout/account-switch cleanup.

### Done in Phase 3 (account & data lifecycle)

- **Collections `/collections`** (`?view=labels|archive|trash`):
  - **Labels**: create, rename inline, delete with confirmation; counts include active + archived notes. Deleting a label leaves every note intact. Shows `x / 100` beta usage and locks mutations offline/read-only.
  - **Archive**: lists archived notes with preview + badge, opens the note in the editor, and offers **Unarchive** back to the main list.
  - **Trash**: shows server-side retention (`30 days`, days left or expired), **Restore** with full content intact, and **Delete forever** behind a destructive modal (Cancel focused first). Permanent delete is rejected by the API unless the note is already in Trash. Trashed notes are excluded from regular search.
- **Settings `/settings`**:
  - Account profile with initials, name, email, honest Google OIDC scope (`openid email profile` only) and sign-out; language EN/ID and theme Light/Dark/System saved locally immediately and synced to the account when online (failure or offline is reported honestly; changing language never translates note content).
  - Honest **PWA/offline** section (updated in Phase 4): shows whether AzKeep is installed or ready to install in this browser, the static offline shell status, the pending app-update state with **Check for update**, and explains that `/api/*` responses are never cached and device cache is not a backup. Privacy section states owner-ID checks and explicitly makes **no E2EE claim**.
  - Beta quota: `2,000` notes / `20 MiB` (`20,971,520` bytes) per account; trashed notes count until purge; quota-reached banner explains paused cloud saves.
  - **Export JSON** (`azkeep-export` v1): server snapshot with notes, checklists, labels, colours, pins, archive, trash, and timestamps — no tokens, session cookies, or Google IDs; the envelope carries a personal-data notice. If local recovery drafts exist, a combined export (drafts merged, `includes_pending: true`, visible warning) is offered by default; a server snapshot without drafts can still be downloaded explicitly. Offline, the full server export is disabled and the UI only offers a clearly marked **partial device cache** export (never labelled as all data); network failure creates no file.
  - **Import JSON**: the file is validated locally against the `azkeep-export` v1 schema, then previewed on the server with counts for active/archived/trashed notes, labels, bytes, quota after import, and the time policy: imported Trash items get a fresh 30-day server retention timer from import time while archive state, labels, colour, pin, and note timestamps are preserved; same-name labels (case-insensitive) are reused. Commit generates fresh deterministic IDs (never overwrites existing notes), is idempotent via one `operation_id` across retries, and checks the beta quota atomically. Import preview/commit require an online connection.
  - **Delete account**: modal explains immediate session revocation, data purge within 24 hours, and a permanent deletion ledger that blocks re-login. Offers **Export JSON first**, requires fresh Google re-authentication via `/api/auth/reauth` (5-minute window, same Google identity verified by issuer/sub; mismatch/expiry handled honestly), and typed `DELETE` confirmation. On success the local account cache and drafts are cleared immediately; failures leave the cache intact.
- **Logout with pending drafts & offline local-only logout**:
  - Online with pending drafts: **Sync now**, **Download JSON copy** (`azkeep-recovery-drafts.json`), or discard with an explicit checkbox confirmation before signing out. Sync never claims cloud storage is complete while drafts remain; nothing is cleared until the user confirms.
  - Offline: explicitly states sync is impossible, the cloud copy cannot be confirmed, and the server session is **not revoked**; only the local cache on this device can be cleared after an explicit acknowledgement, with an honest `/auth?signedout=1&localonly=1` confirmation screen. The per-user IndexedDB cache and recovery drafts are deleted locally and other tabs are notified; the server session remains valid until revoked online later.
- **Backend Phase 3**:
  - `GET /api/export` returns one consistent snapshot via D1 batch (notes, labels, user-scoped, no secrets). `POST /api/import/preview` and `POST /api/import/commit` validate schema, preview counts/quota/labels, check beta quota, create fresh deterministic IDs (`azkeep:import:note:${userId}:${operationId}:${oldId}` for notes, deterministic label IDs for new names) and record `operation_ledger` entity type `import` for idempotent retries (201 fresh, 200 replay). Trashed imports get `deleted_at = server now` (fresh 30-day window); old notes are never overwritten.
  - `GET /api/auth/reauth` starts a Google OAuth flow (`purpose: reauth`, `expected_user_id`); callback verifies issuer/sub matches the current session then records `reauth_at`, redirecting to `/settings?reauth=done` or `/settings?reauth=mismatch`. `GET /api/auth/reauth/status` reports the 5-minute window.
  - `POST /api/account/delete` requires session, CSRF, `confirmation: "DELETE"`, and `reauth_at` within 5 minutes; revokes all sessions, clears cookies, sets `deleted_at`, writes a `deletion_ledger` row with `identity_hash = sha256("azkeep:oidc-identity:${issuer}\n${subject}")`, and blocks re-login by that identity even after the user row is purged.
  - `migrations/0003_phase3_lifecycle.sql` adds `users.deleted_at`, `sessions.reauth_at`, `deletion_ledger`, and import support. Scheduled housekeeping (`scheduled.ts`) purges trash after 30 days using server time and purges deleted accounts whose `deleted_at` is past (all active data + user row removed; `deletion_ledger` is retained forever), guaranteeing purge within 24 hours even on the daily Cron schedule. Logs stay aggregate-only.
- **Automated tests**: Worker coverage for export isolation/no secrets, import preview/validation/quota/commit/replay/round-trip, trash lifecycle + restore + permanent delete + Cron expiry, reauth window/mismatch/expiry, account deletion/session revocation/cookies/purge/ledger blocking; client coverage for export helpers (combined + partial-cache notices, schema parsing), logout policy, label/archive/trash actions, preferences persistence, export/import round-trip preserving content/labels/colour/pin/archive/trash with a fresh timer, delete-account local wipe + failure safety, and offline local-only logout honesty. All Phase 1–2 tests remain green.

### Done in Phase 4 (PWA offline shell, EN/ID audit & accessibility)

- **Installable PWA**:
  - `public/manifest.webmanifest` (`name`/`short_name` AzKeep, `display: standalone`, `start_url`/`scope` `/`, PNG icons `192x192`, `512x512`, and `512x512 maskable` plus brand SVG) served as `application/manifest+json` with matching `<link rel="manifest">`, theme-colour meta and Apple touch icon in the root document.
  - `public/sw.js` precaches only static shell assets (root shell, `offline.html`, manifest, favicon/brand icons, self-hosted fonts) and keeps runtime assets in a separate cache. Service workers **never** intercept or cache `/api/*`; note data stays in the per-user IndexedDB cache, never Cache Storage. Navigations use network-first with an offline fallback to `offline.html` (honest `not cached yet` copy when a screen was never opened).
  - **Safe updates**: a waiting service worker does not call `skipWaiting()` on its own. The in-app update banner checks the online state, pending editor edits, and every user's IndexedDB recovery drafts before allowing **Update now**; while edits or recovery drafts are pending it stays paused with honest copy and never reloads the page. Explicit update sends `SKIP_WAITING` and reloads once on `controllerchange`, with a 5-second failure path. Cached notes and recovery drafts survive the update.
  - Settings reports the browser's real install state (`installed` / `ready` / browser-menu hint), shell cache status, and update state; the old "PWA install not available yet (Phase 4)" copy is gone.
- **EN/ID completeness & accessibility**:
  - Every screen, dialog, error, empty state, sync pill, quota banner, PWA/offline status and landing/auth copy has matching English and Indonesian strings in the type-checked shared dictionaries; switching language translates only the chrome and never rewrites note titles or content. No raw translation keys are shown in either locale.
  - Audit for keyboard navigation (skip link first Tab stop, visible focus rings, logical focus order, modal focus trap with Escape/backdrop close and focus restore to the trigger), ARIA labels on icon/controls, landmarks/live regions, `prefers-reduced-motion` disabling animations/spinners, and Light/Dark/System theme persistence.
  - WCAG A/AA contrast fixes include the dark-mode danger button token (`--on-danger`) and the modal action styling. Automated axe audits (WCAG 2.0/2.1 A+AA, 2.2 AA) across EN/ID and Light/Dark report zero violations.
- **Backend & tests for Phase 4**:
  - `/api/health` and scheduled housekeeping report Phase 4; migration rollback test proves a failed migration is rolled back, not recorded in `_local_migrations`, and can be retried after fixing the file without losing existing data.
  - Unit coverage for PWA manifest/service-worker policy (no `/api/*` caching, static precache, offline fallback), i18n parity and static UI-copy audit, plus the migration recovery test.
  - End-to-end Playwright suite (`tests/e2e/phase4.e2e.test.ts`, run inside `bun test`) covers **F01–F17** with no skipped tests: OIDC mock login/errors/reauth, owner isolation, text/checklist/Unicode, autosave/recovery drafts, offline read-only, conflicts and delete-vs-edit, sync tombstones/full resync, pinned/colour/label filters, search, trash lifecycle, export/import, multi-tab logout with pending drafts and JSON backup, PWA installability (`Page.getInstallabilityErrors` on a persistent profile), offline shell, waiting-update guard and successful update without losing drafts, EN/ID axe/keyboard/focus/reduced-motion/themes, beta quota 2,000/2,001 rejection with draft download, and account deletion/re-login blocking.

### Done in Phase 5 (benchmark, beta readiness & MIT documentation)

- **Reproducible beta-limit benchmark** (`scripts/benchmark-beta.ts`, `bun run benchmark:beta`): seeds a deterministic account with **2,000 notes / 20,850,000 structured bytes (~19.88 MiB)**, 20 labels, 3,600 note-label links, 54 archived notes, 24 trashed notes, 105 pinned notes, 200 checklist notes and 1,922 visible browse cards into a throwaway SQLite preview database. It measures D1/SQLite query plans and timings, local Worker API sync/delta/single-note latency, and Chromium workspace open/search with a **mobile profile (390×844, 4× CPU slowdown)** plus a desktop reference. It starts/stops its own preview, mock OIDC provider, browser and temp DB; it never reads `.dev.vars` or touches dev data.
- **Baseline recorded honestly** in [docs/performance-baseline-before.json](./docs/performance-baseline-before.json) and the post-optimization run in [docs/performance-baseline.json](./docs/performance-baseline.json); summary table below. This is a local Bun SQLite D1 adapter measurement, **not** a remote Cloudflare D1 measurement, and it runs in a 2-vCPU environment.
- **Targeted optimizations from the baseline**:
  - Note cards cap their visible preview text (400 chars for text bodies, 160 chars per checklist preview item) while full content remains intact in state, search, editor and exports; `NoteCard` is wrapped in `React.memo`. This cuts DOM text from up to ~20 MiB to a small preview at the beta cap.
  - Warm empty-delta sync reuses the cached quota totals instead of reading every note back out of IndexedDB, and `useWorkspace` skips re-reading/re-rendering the full cache when the sync response has no note, tombstone, or label changes (`SyncRunResult.changed`).
  - **No new D1 migration was needed:** `EXPLAIN QUERY PLAN` shows the 200-note page query uses the existing `(user_id, seq)` unique index with no temp sort; the combined delta query merges the existing notes unique index and `idx_sync_tombstones_user_seq`, using a temp B-tree only for the final `entity_id` tie-breaker; owner/deleted lookups use `idx_notes_user_deleted`. SQL timings are sub-millisecond to low-millisecond locally. No remote D1 or schema changes were made.
- **Documentation**: [SECURITY.md](./SECURITY.md) (supported versions, private vulnerability reporting, threat model, auth/session/CSRF/rate-limit/owner-isolation controls, secret handling, honest non-E2EE and beta limits); [PRIVACY.md](./PRIVACY.md) (data categories, Google scopes `openid email profile`, non-E2EE, device IndexedDB cache limits, retention table, export/delete rights, permanent deletion-ledger hash); README updated with MIT licensing, benchmark baseline, scripts and deployment checklist. Settings and landing copy now reflect the MIT license and Phase 5 readiness, `/api/health` and Cron logs report `phase: 5`.

### Release status

Phase 0–5 are implemented and tested. **Production is deployed at `https://azkeep.azharimm.com`**, with `https://azkeep.azhari-marzan.workers.dev` enabled as an alias, plus its real D1 database, applied migrations, production vars, and Wrangler secrets. OAuth now starts and finishes on the allowed origin the visitor is using (the custom domain or the alias) instead of always sending the callback to `workers.dev`; Google accepts both production callback URIs and renders its sign-in page for each. One release check remains open: the `17 3 * * *` Cron trigger is not active because the Cloudflare Free account already uses its 5 Cron triggers, so trash and account-deletion housekeeping waits for a free trigger slot or plan upgrade. There is no fake login, simulated saving, E2EE claim, or Google Keep integration.

## Performance baseline (Phase 5)

Command: `bun run benchmark:beta -- --out=docs/performance-baseline.json` (add `--no-build` to reuse `dist/`). Dataset and environment details are in the JSON files. Values below are from the recorded runs on `linux-arm64`, 2 vCPUs, Bun 1.4.5, Chromium 158.0.8127.18; local timings vary between runs on a shared machine.

| Measurement | Before client optimizations | Final recorded run |
| --- | --- | --- |
| Mobile 390×844, 4× CPU — cold open (empty IndexedDB) to all 1,922 cards / synced | 17.41 s | 18.62 s |
| Mobile — warm open to cards / synced | 5.84 s / 42.70 s | 6.39 s / 13.78 s |
| Mobile — search `zephyr` (20 cards) / `kopi` (282) / clear to browse (1,922) | 0.98 s / 2.84 s / 3.56 s | 1.22 s / 2.41 s / 3.43 s |
| Desktop 1280×900, 1× CPU — cold open to all cards | 5.81 s | 5.52 s |
| Desktop — warm open to cards / synced | 1.52 s / 13.40 s | 2.90 s / 4.15 s |
| Desktop — search `zephyr` / `kopi` / clear to browse | 0.23 s / 0.32 s / 0.60 s | 0.22 s / 0.29 s / 0.66 s |
| Local SQLite — 200-note sync page median / full snapshot average / empty delta median | 2.22 ms / 50.04 ms / 0.05 ms | 5.42 ms / 55.61 ms / 0.07 ms |
| Local SQLite — single-note lookup median / reference `LIKE` scan median (not used by app search) | 0.03 ms / 17.49 ms | 0.04 ms / 26.98 ms |
| Local preview HTTP — full sync 10 pages, 21,205,357 bytes | 1,023 ms total (94.6 ms/page) | 2,149 ms total (198.2 ms/page) |
| Local preview HTTP — empty delta / single note (~10.5 KB) | 4.9–27.1 ms / 18.1–21.9 ms | 9.7–22.4 ms / 27.1–64.0 ms |

**Interpretation and caveats:** app search runs client-side over the cached notes, so no D1 full-text index is involved; the `LIKE` query is only a reference probe. The cold initial sync of ~20 MiB into IndexedDB remains the slowest path (dominated by 10 sequential sync pages, IDB writes/quota calculation and first render under 4× CPU throttling), while warm opens and empty-delta sync avoid re-reading/re-rendering the full cache after the optimization. These figures are a **local baseline**, not a performance guarantee for production: remote Cloudflare D1 round-trip latency, network transfer of the ~21.2 MB initial sync, real mid-range phones, and browser storage quota behavior still need measurement during a controlled beta. The benchmark script and JSON files are committed so those numbers can be reproduced or replaced with remote measurements later.

## Production deployment checklist

**Status: Worker deployed at `https://azkeep.azharimm.com` with `https://azkeep.azhari-marzan.workers.dev` as an alias; Cron activation remains open.** Work through the unchecked items during the release window:

- [x] **Approve the release:** custom domain `https://azkeep.azharimm.com` requested as primary; `workers.dev` stays available as an alias; Cloudflare account confirmed. Do not place real credentials in chat, issues, or commits.
- [x] **Google OAuth production client:** authorized redirect URIs `https://azkeep.azharimm.com/api/auth/callback`, `https://azkeep.azhari-marzan.workers.dev/api/auth/callback`, and `http://localhost:3000/api/auth/callback` are configured. Both production origins reach Google's sign-in page without `redirect_uri_mismatch`; only `openid email profile` is requested. Store client credentials in the vault, not the repo.
- [x] **Create/verify production D1:** created `azkeep-db` (APAC) and recorded its real `database_id` in `wrangler.jsonc`; binding `DB`, `database_name: azkeep-db`, and `migrations_dir: migrations`.
- [x] **Set production vars:** `APP_URL=https://azkeep.azharimm.com`, `ALLOWED_ORIGINS=https://azkeep.azhari-marzan.workers.dev`, `ENVIRONMENT=production`, `APP_NAME=AzKeep`; custom domain route declared and `workers_dev=true` keeps the alias enabled.
- [x] **Set Wrangler secrets:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `AUTH_COOKIE_SECRET` are set as encrypted Worker secrets; only names were checked.
- [x] **Apply D1 migrations:** all three migrations (`0001_initial_schema.sql`, `0002_phase1_auth_sync.sql`, `0003_phase3_lifecycle.sql`) applied to remote D1 and listed as up to date.
- [x] **Preflight build and bundle:** typecheck, lint, 248 tests, production build, and Wrangler deploy dry-run passed; no secret values were committed.
- [x] **Deploy:** Worker uploaded and live at `https://azkeep.azharimm.com` and `https://azkeep.azhari-marzan.workers.dev`; custom domain target reported connected. Wrangler reports the trigger update failed because the Free account already uses its 5 Cron triggers.
- [ ] **Verify Cron active:** enable `17 3 * * *` after freeing a Cron slot, upgrading the Workers plan, or choosing another scheduler; then run `bun x wrangler triggers deploy --config dist/server/wrangler.json` and confirm logs for `event: "cron.housekeeping"`, `phase: 5` with aggregate counts only. Until then, trash and deleted-account housekeeping does not run automatically.
- [ ] **Production smoke test:** verified `GET /api/health` returns `{ ok: true, service: "AzKeep", phase: 5 }` with `Cache-Control: no-store` on both origins, OAuth redirect URI matches each origin, Google accepts both callbacks and shows sign-in, HTML routes and PWA assets serve, and protected APIs return `401`. Still required after user sign-in: complete a real Google login with a controlled account, check cookie flags, exercise note/editor/export/import, PWA install/offline shell, logout cache purge, and account deletion/revocation/purge.
- [ ] **Monitor and rollback plan:** watch Worker errors/CPU/D1 metrics, first Cron run, and D1 storage growth during the beta ramp. Keep the previous Wrangler deployment version and D1 Time Travel bookmark ready; rotate OAuth/cookie secrets immediately if exposed. Never log note contents or credentials.


## Stack

| Area | Choice |
| --- | --- |
| Runtime / package manager | Bun (`>= 1.4.0`) |
| Framework | TanStack Start + TanStack Router |
| API | Hono on `/api/*`, mounted in the same Worker |
| Auth | `arctic` 3 (OAuth2/Google + PKCE), `jose` 6 (JWKS ID-token verification) |
| Platform | Cloudflare Workers, D1, Cron Triggers |
| Build | Vite 8, `@cloudflare/vite-plugin` 1.x, Wrangler 4 |
| UI | React 19, Tailwind CSS v4, shadcn/ui-style primitives, Lucide icons, `tw-animate-css` |
| Validation | Zod 4 |
| Quality | TypeScript strict mode, ESLint, `bun test`, `fake-indexeddb` for client storage tests |

## Product decisions and beta limits

- **Release model:** online-first write with offline read-only for accounts already cached on the device. First sign-in requires internet; offline new devices are told there is no cache rather than shown an empty account.
- **Beta limits:** 2,000 notes per account; 20 MiB (`20,971,520` bytes) of structured note text per account; 100 labels per account; 200 checklist items per note; 1,000 characters per checklist item; 200-character note title; 50,000-character text body; 20 labels per note; 60-character label name.
- **Auth scope:** Google sign-in uses `openid`, `email`, `profile` only. No Gmail, Drive, or Google Keep access. Client secret lives only on the server.
- **Trash retention:** 30 days on server time, then purged with a tombstone.
- **Out of MVP scope:** R2, Containers, RealtimeKit, Queues, Email Routing, AI, collaboration, attachments, OCR, reminders, complex rich text, nested checklists/folders, Google Keep integration, end-to-end encryption, and changing a note's type.
- **License:** MIT (see `LICENSE`).

## Getting started

```bash
bun install
cp .dev.vars.example .dev.vars   # fill Google OAuth credentials for real login
bun run dev                      # http://localhost:3000
```

Open `/` for the landing page, `/auth` for sign-in states, `/notes` for the workspace, `/editor/$id` for the editor (`/editor/new`, `/editor/new?type=checklist`), `/collections` for Labels/Archive/Trash (`?view=labels|archive|trash`), and `/settings` for profile, preferences, quota, export/import, logout, and account deletion. API endpoints include `/api/health`, `/api/auth/*` (including `/api/auth/reauth` and `/api/auth/reauth/status`), `/api/notes*`, `/api/labels*`, `/api/notes/sync`, `/api/account/preferences`, `/api/account/delete`, `/api/export`, `/api/import/preview`, and `/api/import/commit`.

### Google OAuth setup

1. In Google Cloud Console create an OAuth **Web application** client.
2. Add authorized redirect URIs for every allowed origin: `http://localhost:3000/api/auth/callback` for local dev, `https://azkeep.azharimm.com/api/auth/callback` for production, and `https://azkeep.azhari-marzan.workers.dev/api/auth/callback` for the `workers.dev` alias. In production `APP_URL` is the canonical origin; `ALLOWED_ORIGINS` lists extra origins that may complete OAuth on their own host.
3. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.dev.vars` locally, or as Wrangler secrets in production (`bun x wrangler secret put GOOGLE_CLIENT_ID`, etc.). `AUTH_COOKIE_SECRET` is an optional dedicated HMAC key for the short-lived OAuth cookie; if omitted it falls back to `GOOGLE_CLIENT_SECRET`.
4. Production is deployed at `https://azkeep.azharimm.com` with `https://azkeep.azhari-marzan.workers.dev` as an alias; follow the [deployment checklist](#production-deployment-checklist) for the remaining Cron activation and smoke-test checks.

Without credentials, `/api/auth/google` returns `503 AUTH_NOT_CONFIGURED` and issues no cookies. `arctic` requires HTTPS except for `localhost` OAuth redirect URIs, as usual for Google OAuth.

Optional test-only OIDC overrides (`OIDC_ISSUER`, `OIDC_AUTH_ENDPOINT`, `OIDC_TOKEN_ENDPOINT`, `OIDC_JWKS_ENDPOINT`) exist for the mock IdP in `tests/helpers/mock-oidc.ts`; they are never required in production.

### Scripts

| Script | What it does |
| --- | --- |
| `bun run dev` | Start Vite dev on port 3000. Under Bun, `/api/*` uses a local SQLite D1 adapter under `.wrangler/azkeep-dev.sqlite` (migrated automatically) and reads `.dev.vars`/env. |
| `bun run build` | Build the client and the Cloudflare Worker bundle into `dist/`. |
| `bun run preview` | Build, then serve the built Worker on `http://127.0.0.1:4173` (override `PORT`). Uses SQLite D1 at `.wrangler/azkeep-preview.sqlite` (or `AZKEEP_PREVIEW_DB`) and `.dev.vars`/env. |
| `bun run deploy` | Build and deploy with Wrangler using `dist/server/wrangler.json`. |
| `bun run typecheck` | Generate the route tree and run `tsc --noEmit`. |
| `bun run test` | Run all unit, Worker, and client tests with `bun test tests`. |
| `bun run benchmark:beta` | Build and run the Phase 5 beta-limit benchmark (2,000 notes / ~20 MiB, mobile 4× CPU + desktop, local preview/SQLite); supports `-- --no-build`, `-- --out=path.json`, `-- --profiles=mobile,desktop`. |
| `bun run lint` | Run ESLint. |
| `bun run cf-typegen` | Regenerate `worker-configuration.d.ts` from `wrangler.jsonc`. |
| `bun run db:migrate:local` | Apply migrations (including `0003_phase3_lifecycle.sql`) to the local Wrangler D1 database. |
| `bun run db:migrate:remote` | Apply migrations to the remote D1 database. |

### Development runtime notes (Bun and Cloudflare)

`@cloudflare/vite-plugin`'s dev/preview transport sends requests through Miniflare's `undici` dispatcher, which Bun's `fetch()` ignores ([oven-sh/bun#39247](https://github.com/oven-sh/bun/issues/39247)). To keep `bun run dev` working under Bun, `vite.config.ts` skips the Cloudflare plugin in dev when running in Bun and Vite serves TanStack Start SSR directly. TanStack's dev runner calls the server entry with no Cloudflare bindings, so `src/server.ts` resolves `#azkeep-dev-env` to `src/server/dev-env.bun.ts` in Bun dev: it creates SQLite-backed D1 and runs all migrations (including `0003_phase3_lifecycle.sql`) via `scripts/bun-d1.ts` (batch statements such as export snapshots run with `.all()`, writes with `.run()`), and loads `.dev.vars` / env. Production builds resolve `#azkeep-dev-env` to the safe stub and always use real Cloudflare bindings.

`bun run preview` is a Bun-based preview for the built Worker bundle (`dist/server/index.js` + static `dist/client`). It injects the same local SQLite D1 adapter and `.dev.vars` credentials, so auth/sync/PWA flows can be exercised locally without Node.js. For a full Miniflare runtime, `wrangler dev --config dist/server/wrangler.json` can be used where Node.js LTS is available.

The E2E suite builds with `NODE_ENV=production` on purpose: Vite must inline `import.meta.env.PROD=true` so the client bundle actually registers the service worker (Bun tests set `NODE_ENV=test` by default). The suite starts `scripts/preview.ts` on an ephemeral port with the mock OIDC provider and a temporary SQLite database, drives Chromium at `/data/.cache/ms-playwright/chromium-1254/chrome-linux-arm64/chrome` (with fallback to the Playwright cache), and cleans up its processes and temp files afterwards. It never touches `.dev.vars` or the running dev database.

The project pins `@cloudflare/vite-plugin` to the 1.x line (1.72.2). The 2.x line no longer reads `wrangler.jsonc` and requires a separate `cloudflare.config.ts`.

## Cloudflare configuration

`wrangler.jsonc` is the source of truth for the Worker:

- **Name:** `azkeep`; **Entry:** `src/server.ts`; **Compatibility:** `nodejs_compat`, date `2026-11-10`
- **D1 binding:** `DB` → database `azkeep-db`, migrations in `migrations/` (`0001_initial_schema.sql`, `0002_phase1_auth_sync.sql`, `0003_phase3_lifecycle.sql`)
- **Cron Trigger:** `17 3 * * *` daily → `scheduled()` runs `runHousekeeping` (purge trash > 30 days, old tombstones and retain cursor, expired sessions, ledger, rate limits) and logs only aggregate counts. Configured in `wrangler.jsonc`, but **not active on the current deployment** because the Cloudflare Free account already uses its 5 Cron triggers.
- **Vars:** `APP_NAME=AzKeep`, `APP_URL=https://azkeep.azharimm.com`, `ALLOWED_ORIGINS=https://azkeep.azhari-marzan.workers.dev`, `ENVIRONMENT=production`
- **Custom domain + alias:** `routes` declares `azkeep.azharimm.com` as a custom domain; `workers_dev=true` keeps `azkeep.azhari-marzan.workers.dev` enabled and `preview_urls=false` disables extra preview hosts.
- **Observability** and **source maps** enabled

The checked-in `database_id` is the real production D1 database `azkeep-db` (APAC). Local migrations also work against it. See the [production deployment checklist](#production-deployment-checklist) for the remaining Cron activation and smoke-test steps.

Secrets such as `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and optionally `AUTH_COOKIE_SECRET` are kept in `.dev.vars` locally (never commit it) or Wrangler secrets in production. `bun run cf-typegen` refreshes `worker-configuration.d.ts` after changing bindings or vars.

## API contract summary

All API responses use an envelope: success `{ "ok": true, "data": ... }`, error `{ "ok": false, "error": { "code", "message", "details?" } }`, with `Cache-Control: no-store`. Unknown `/api/*` returns `404 NOT_FOUND`. Query/body validation failures return `422 VALIDATION_ERROR`.

| Method & path | Auth / CSRF | Purpose |
| --- | --- | --- |
| `GET /api/health` | public | Liveness; `{ service, phase: 5, time }`. |
| `GET /api/auth/google` | public, rate-limited | Start OIDC; 302 to Google with `state`, `nonce`, PKCE S256; 503 if unconfigured. |
| `GET /api/auth/callback` | OAuth cookie, rate-limited | Validate state/code/ID token, upsert user by `(iss, sub)`, rotate session, redirect `/notes` or `/auth?error=cancelled\|invalid\|unavailable\|account_unavailable`. |
| `GET /api/auth/me` | session | `{ user, quota }`. |
| `POST /api/auth/logout` | session + CSRF | Revoke session, clear cookies; `{ logged_out: true }`. |
| `GET /api/notes/sync?cursor=&limit=` | session | Delta or full snapshot: `{ cursor, latest_seq, require_full_resync, has_more, notes, labels, deleted_label_ids, tombstones }`. |
| `POST /api/notes` | session + CSRF | Create text/checklist note with `operation_id`; 201 fresh / 200 ledger replay. |
| `GET /api/notes/:id` | session | Fetch one note with labels; 404 if not owned. |
| `PATCH /api/notes/:id` | session + CSRF | Update content/meta with `operation_id` + `base_revision`; 200 `{ outcome: 'updated' \| 'conflict', ... }`. |
| `POST /api/notes/:id/{archive,unarchive,trash,restore}` | session + CSRF | Lifecycle with `{ operation_id, base_revision }`; 409 `CONFLICT` details on stale revision. |
| `DELETE /api/notes/:id` | session + CSRF | Permanent delete only from trash; writes a tombstone; same ID is never reissued. |
| `GET/POST /api/labels`, `PATCH/DELETE /api/labels/:id` | session (+ CSRF on mutations) | Label CRUD with `operation_id` replay, owner scoping, quota, tombstones. |
| `PATCH /api/account/preferences` | session + CSRF | Update `lang` / `theme`. |

## Project structure

```text
azkeep/
├─ migrations/
│  ├─ 0001_initial_schema.sql        # initial D1 schema
│  ├─ 0002_phase1_auth_sync.sql      # session CSRF, tombstone note type, retain cursor, rate limits
│  └─ 0003_phase3_lifecycle.sql      # reauth, account deletion ledger, import support
├─ public/                           # manifest.webmanifest, sw.js, offline.html, icons, brand, fonts, favicon
├─ docs/                             # Phase 5 performance baseline JSON (before/after)
├─ scripts/
│  ├─ bun-d1.ts                      # Bun SQLite adapter for D1 + migration runner (dev/preview/tests)
│  ├─ benchmark-beta.ts              # Phase 5 beta-limit benchmark (SQLite/API + Chromium mobile/desktop)
│  └─ preview.ts                     # Bun preview for the built Worker with SQLite D1
├─ src/
│  ├─ client/
│  │  ├─ components/                 # Brand, toggles, workspace shell, note card, editor, conflict review, modal, sync pill, PWA provider/banner
│  │  ├─ lib/
│  │  │  ├─ api.ts                   # browser API client (CSRF, timeout, offline mapping)
│  │  │  ├─ autosave.ts              # debounced autosave controller + useNoteAutosave hook
│  │  │  ├─ workspace.ts             # workspace data hook: session, cache, sync, offline/re-auth guards, logout
│  │  │  ├─ notes-view.ts            # search/filter/grouping helpers (Unicode, archive, trash exclusion, conflicts)
│  │  │  ├─ checklist.ts / editor-model.ts  # stable-ID checklist ops, quick capture, validation, safe links
│  │  │  ├─ status.ts / errors.ts / download.ts  # sync pill priority, error-key mapping, JSON backups
│  │  │  ├─ active-user.ts / conflict-resolution.ts  # offline profile pointer, per-user resolved conflict IDs
│  │  │  ├─ idb.ts                   # per-user IndexedDB cache, drafts, BroadcastChannel
│  │  │  ├─ session.ts               # logout / account switch cleanup, tab notifications
│  │  │  ├─ sync.ts                  # incremental sync loop + offline cache view
│  │  │  ├─ pwa.ts                   # service-worker registration, update guard, draft scan
│  │  │  ├─ i18n/                    # EN / ID dictionaries + translator
│  │  │  ├─ preferences.tsx / theme.ts / utils.ts
│  │  ├─ routes/                     # TanStack Router file routes (/, /auth, /notes, /editor/$id, /collections, /settings)
│  │  ├─ styles/                     # Mockup tokens + shell + workspace/editor/auth/conflict styles
│  │  └─ routeTree.gen.ts            # generated by tsr
│  ├─ server/
│  │  ├─ auth/                       # crypto, oidc (arctic+jose), rate-limit, session/CSRF
│  │  ├─ db/                         # data, notes, labels, sync, users, ledger, housekeeping
│  │  ├─ routes/                     # auth, notes, labels, account
│  │  ├─ dev-env.bun.ts / dev-env.stub.ts  # Bun dev bindings vs safe stub
│  │  ├─ env.ts / http.ts / index.ts / scheduled.ts
│  ├─ shared/                        # constants, quota, sanitize, schemas, index
│  ├─ router.tsx
│  └─ server.ts                      # Worker entry: Hono /api + TanStack SSR + Cron
├─ tests/
│  ├─ helpers/                       # mock OIDC IdP, test harness + cookie jar
│  ├─ unit/                          # shared contracts, i18n, theme, API smoke, PWA/a11y audit, migration rollback
│  ├─ worker/                        # auth, notes/labels/quota, conflicts, isolation, smoke
│  ├─ client/                        # IndexedDB, API/sync integration, autosave/recovery/session
│  └─ e2e/                           # Playwright + axe E2E suite covering F01–F17 (preview + mock OIDC)
├─ SECURITY.md                       # threat model, reporting, controls, honest non-E2EE limits
├─ PRIVACY.md                        # data categories, retention, rights, device cache limits
├─ wrangler.jsonc
├─ worker-configuration.d.ts         # generated by `bun run cf-typegen`
└─ vite.config.ts
```

## Design system and i18n

- Tokens and component styles are ported from `azkeep-mockup` into `src/client/styles/` using CSS cascade layers so Tailwind utilities can override them. Light and dark values are defined explicitly; dark mode is not an automatic colour inversion.
- Six note colours are fixed: `default`, `sand`, `sage`, `sky`, `lavender`, `rose`.
- Fonts are self-hosted variable woff2 files (Plus Jakarta Sans and JetBrains Mono) under the SIL Open Font License 1.1; licence texts are in `public/fonts/`.
- Icons come from Lucide (ISC); see `public/icons/LICENSE`. Brand SVGs and the mockup reference live in `public/brand/`.
- UI copy lives in `src/client/lib/i18n/en.ts` and `id.ts`. Both dictionaries are type-checked against the same key set, so adding an English string without its Indonesian counterpart fails typecheck. Phase 4 audits confirm no raw keys or untranslated chrome copy remain, and language switching never mutates note content.

## Testing

```bash
bun run typecheck
bun run lint
bun run test
bun run build
```

`bun run test` runs:

- `tests/unit/` — shared limits/quota/schema/sanitize/theme/i18n helpers, Phase 2 pure helpers (notes search/grouping, checklist operations, editor model, status priority, active-profile pointer/conflict markers, draft JSON backups), plus the Hono API/Cron smoke tests.
- `tests/worker/` — full Worker flows against an in-memory SQLite D1 adapter and a real local mock OIDC provider (`Bun.serve`): F01 auth/token validation/CSRF/rate limits, F02 account isolation, notes/checklists/labels/preferences, quota limits, F05 idempotent retries, F07 conflict copies, F08 tombstones/sync/housekeeping.
- `tests/client/` — `fake-indexeddb` + real harness-backed `ApiClient`: per-user database isolation, sync page application/full resync, F05 autosave status contract, F06 offline editing/drafts/reconnect/stale responses, F07 conflict handling from the client, F13 logout/account-switch/multi-tab cleanup, and Phase 2–3 flows (metadata/labels/archive/search grouping, three conflict-resolution actions, delete-vs-edit/trash-vs-edit, checklist autosave, offline guard + draft rescue/discard, export/import, account deletion).
- `tests/e2e/` — Playwright + `@axe-core/playwright` against the built preview with the mock OIDC provider: all **F01–F17** flows including offline toggle, multi-tab logout, PWA installability/offline shell/safe update, axe WCAG A/AA scans in EN/ID and Light/Dark, keyboard/focus trap/reduced-motion, beta quota boundary, and account deletion/re-login blocking.

The Phase 5 benchmark is separate from the test suite: `bun run benchmark:beta` records local data in `docs/performance-baseline.json` and does not touch `.dev.vars` or dev databases. Security and privacy behavior is documented in [SECURITY.md](./SECURITY.md) and [PRIVACY.md](./PRIVACY.md).

Real interactive Google login still requires your own Google OAuth credentials in `.dev.vars` (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, optionally `AUTH_COOKIE_SECRET`; file mode `600`, gitignored, never committed or printed); the automated suite verifies the full OIDC protocol against the mock IdP. All migration and API tests run in-memory (fast) without touching the persistent dev database. Playwright Chromium is expected at the cached `chromium-1254` path (with automatic fallback to `~/.cache/ms-playwright` or `CHROMIUM_PATH` if set).

## Roadmap

- **Phase 0 — Foundation:** repo, design tokens, shared contracts, Cloudflare config, D1 migration, working shell. ✅
- **Phase 1 — Data/auth spike:** Google OIDC, sync endpoints with idempotency and revision conflict copies, IndexedDB cache, recovery drafts; tested API + client libraries. ✅
- **Phase 2 — Core workspace:** landing/auth states, notes workspace, text/checklist editor, search, labels, conflict-resolution UI, recovery draft review, offline read-only guards. ✅
- **Phase 3 — Collections & lifecycle:** `/collections` archive/trash UI, `/settings`, full export/import, logout-pending workflow, account deletion, purge verification. ✅
- **Phase 4 — PWA & audit:** manifest/service worker, offline shell, safe updates around drafts, full EN/ID audit, accessibility, end-to-end F01–F17 coverage. ✅
- **Phase 5 — Beta readiness:** performance benchmark at beta limits, targeted client optimizations, `SECURITY.md`, `PRIVACY.md`, MIT documentation, deployment checklist. ✅ (production deployed on the custom domain with the `workers.dev` alias; Cron activation remains pending)

## License

MIT © 2026 Azhari Muhammad Marzan. See [LICENSE](./LICENSE).
