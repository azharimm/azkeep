# AzKeep

**Write now, find it later.** Fast private notes and checklists — no collaboration, no AI, no attachments, and no Google Keep integration.

AzKeep is an MIT-licensed personal notes app built in phases on Cloudflare Workers. This repository is at the **Phase 2 core workspace** milestone: the landing page and sign-in states, notes workspace, text/checklist editor, side-by-side conflict resolution, recovery-draft panel, and the offline read-only guard are implemented on top of the Phase 1 Worker API and browser data libraries, with EN/ID and Light/Dark/System preferences.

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
  - Sidebar with Notes, label shortcuts, disabled Phase 3 placeholders (Labels, Archive, Trash, Settings) clearly marked "Phase 3", account block, theme/language toggles, and offline/read-only note.
  - Search across title, body, and checklist items (Unicode and diacritic-insensitive), including archived notes and excluding Trash, with a visible local-search marker when offline; label filter chips; Pinned / Others grouping; conflict "Needs review" section; desktop quick-capture (text or checklist lines carried into the editor via `sessionStorage`) and mobile FAB at `390px`; skeleton loading, empty states, and clear offline/no-cache screen.
  - Status pill always pairs icon + text in the active locale: Synced/Tersinkron, Saving…/Menyimpan…, Offline • read-only/Offline • hanya baca, Save failed • draft secured/Gagal menyimpan • draf diamankan, Conflict secured/Konflik diamankan, Sign in again/Perlu login ulang, and quota reached; banners for offline, incomplete cache, reauth, sync error, unresolved conflicts, recovery drafts, and quota.
  - Logout dialog is online-only and warns when local drafts exist, offering a local `azkeep-recovery-drafts.json` backup and an explicit discard confirmation. Offline logout is refused because the server session cannot be revoked; the per-user IndexedDB cache stays readable.
- **Editor `/editor/$id`** (`id=new` for a blank note, `?type=checklist` for a new checklist):
  - Text notes: optional title (200 chars), body (50,000 chars) with counters and limit validation, safe link previews (only explicit `http(s)` URLs; `tokenizePlainText` → `.ed-link`, never raw HTML).
  - Checklists: one level, stable UUID item IDs across edits/toggles/reordering, keyboard-friendly up/down controls within the same completion group, completed-items section, add-item form, 200-item / 1,000-char limits.
  - Six note colours, pin toggle, label assign/create (20 per note, 100 per account, 60-char name) with quota-aware errors, archive/unarchive, and **Close & back** kept separate from **Move to Trash** (accessible confirmation dialog with Cancel focused by default).
  - Recovery-draft panel when a save failed or was interrupted: reason text, preview, resend (plain or as a preserved conflict copy when the server revision changed / note is gone), download JSON (`azkeep-recovery-draft.json`), and discard with confirmation. Inputs stay locked until the draft is resolved; edits made while offline never silently disappear.
  - All mutating controls (FAB, quick capture, editor inputs, checklist toggles, pin/colour/label/archive/trash) lock automatically when offline or the session needs re-authentication, with an explicit reason shown in banners/tooltips.
- **Conflict resolution `/editor/$id?conflict=<copyId>`**: side-by-side read-only comparison of the server version and the preserved local conflict copy (or server deletion / trash explanation for delete-vs-edit and trash-vs-edit), with three explicit actions: **Keep both**, **Use local & archive server**, and **Use server & trash copy**. Stale lifecycle calls surface `409 CONFLICT` rather than overwriting; nothing is auto-merged or silently dropped. The screen reuses the same conflict-copy contract as the Phase 1 API/client tests.
- **Shared UI foundations**: `WorkspaceShell`, `NoteCard`, `SyncPill`, accessible `Modal` (`role="dialog"`, `aria-modal`, Escape/backdrop close, focus restore), focus-visible styles, ARIA labels, `prefers-reduced-motion` handling, and a single `deriveWorkspaceSyncStatus` priority function.
- **Automated tests**: unit coverage for notes search/grouping, checklist operations, editor model (quick capture, validation, safe links), status priority, active-profile pointer, conflict markers, and draft JSON backup helpers; client integration coverage for metadata/labels/archive, all three conflict-resolution actions, delete-vs-edit/trash-vs-edit, checklist autosave round-trip, offline read-only guards, draft rescue after permanent delete, new-note draft discard, and logout/account-switch cleanup.

### Not built yet (later phases)

Phase 3 and later are intentionally not claimed as done here: the `/collections` archive/trash/manage screens and `/settings` page (sidebar entries are disabled placeholders), full account export/import UI, account deletion, a full "logout while drafts are pending" workflow beyond the local JSON backup, scheduled-purge verification, PWA service worker, and the full EN/ID accessibility audit. Trash restore and settings screens are not exposed in the Phase 2 UI; archived notes are reachable through search, and trashed notes are excluded from lists/search. There is no fake login or simulated saving in the app.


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

Open `/` for the landing page, `/auth` for sign-in states, `/notes` for the workspace, and `/editor/$id` for the editor (`/editor/new`, `/editor/new?type=checklist`). API endpoints are under `/api/health`, `/api/auth/*`, `/api/notes*`, `/api/labels*`, and `/api/account/preferences`.

### Google OAuth setup

1. In Google Cloud Console create an OAuth **Web application** client.
2. Add an authorized redirect URI: `http://localhost:3000/api/auth/callback` for local dev; add `https://<your-app-origin>/api/auth/callback` for production (it must match `APP_URL` origin + `/api/auth/callback`).
3. Put `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.dev.vars` locally, or as Wrangler secrets in production (`bun x wrangler secret put GOOGLE_CLIENT_ID`, etc.). `AUTH_COOKIE_SECRET` is an optional dedicated HMAC key for the short-lived OAuth cookie; if omitted it falls back to `GOOGLE_CLIENT_SECRET`.
4. For production set the `APP_URL` var/secret to the public HTTPS origin and apply migrations (`bun run db:migrate:remote`).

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
| `bun run lint` | Run ESLint. |
| `bun run cf-typegen` | Regenerate `worker-configuration.d.ts` from `wrangler.jsonc`. |
| `bun run db:migrate:local` | Apply migrations to the local Wrangler D1 database. |
| `bun run db:migrate:remote` | Apply migrations to the remote D1 database. |

### Development runtime notes (Bun and Cloudflare)

`@cloudflare/vite-plugin`'s dev/preview transport sends requests through Miniflare's `undici` dispatcher, which Bun's `fetch()` ignores ([oven-sh/bun#39247](https://github.com/oven-sh/bun/issues/39247)). To keep `bun run dev` working under Bun, `vite.config.ts` skips the Cloudflare plugin in dev when running in Bun and Vite serves TanStack Start SSR directly. TanStack's dev runner calls the server entry with no Cloudflare bindings, so `src/server.ts` resolves `#azkeep-dev-env` to `src/server/dev-env.bun.ts` in Bun dev: it creates SQLite-backed D1, runs both migrations, and loads `.dev.vars` / env. Production builds resolve `#azkeep-dev-env` to the safe stub and always use real Cloudflare bindings.

`bun run preview` is a Bun-based preview for the built Worker bundle (`dist/server/index.js` + static `dist/client`). It injects the same local SQLite D1 adapter and `.dev.vars` credentials, so Phase 1 auth/sync endpoints can be exercised locally without Node.js. For a full Miniflare runtime, `wrangler dev --config dist/server/wrangler.json` can be used where Node.js LTS is available.

The project pins `@cloudflare/vite-plugin` to the 1.x line (1.72.2). The 2.x line no longer reads `wrangler.jsonc` and requires a separate `cloudflare.config.ts`.

## Cloudflare configuration

`wrangler.jsonc` is the source of truth for the Worker:

- **Name:** `azkeep`; **Entry:** `src/server.ts`; **Compatibility:** `nodejs_compat`, date `2026-11-10`
- **D1 binding:** `DB` → database `azkeep-db`, migrations in `migrations/` (`0001_initial_schema.sql`, `0002_phase1_auth_sync.sql`)
- **Cron Trigger:** `17 3 * * *` daily → `scheduled()` runs `runHousekeeping` (purge trash > 30 days, old tombstones and retain cursor, expired sessions, ledger, rate limits) and logs only aggregate counts
- **Vars:** `APP_NAME=AzKeep`, `APP_URL=http://localhost:3000`, `ENVIRONMENT=development`
- **Observability** and **source maps** enabled

The checked-in `database_id` is a placeholder (`00000000-0000-0000-0000-000000000000`). Local migrations work with it; before deploying:

```bash
bun x wrangler d1 create azkeep-db
# paste the returned database_id into wrangler.jsonc
bun run db:migrate:remote
bun run deploy
```

Secrets such as `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and optionally `AUTH_COOKIE_SECRET` are kept in `.dev.vars` locally (never commit it) or Wrangler secrets in production. `bun run cf-typegen` refreshes `worker-configuration.d.ts` after changing bindings or vars.

## API contract summary

All API responses use an envelope: success `{ "ok": true, "data": ... }`, error `{ "ok": false, "error": { "code", "message", "details?" } }`, with `Cache-Control: no-store`. Unknown `/api/*` returns `404 NOT_FOUND`. Query/body validation failures return `422 VALIDATION_ERROR`.

| Method & path | Auth / CSRF | Purpose |
| --- | --- | --- |
| `GET /api/health` | public | Liveness; `{ service, phase: 2, time }`. |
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
│  └─ 0002_phase1_auth_sync.sql      # session CSRF, tombstone note type, retain cursor, rate limits
├─ public/                           # brand, self-hosted fonts, Lucide icons, favicon
├─ scripts/
│  ├─ bun-d1.ts                      # Bun SQLite adapter for D1 + migration runner (dev/preview/tests)
│  └─ preview.ts                     # Bun preview for the built Worker with SQLite D1
├─ src/
│  ├─ client/
│  │  ├─ components/                 # Brand, toggles, workspace shell, note card, editor, conflict review, modal, sync pill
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
│  │  │  ├─ i18n/                    # EN / ID dictionaries + translator
│  │  │  ├─ preferences.tsx / theme.ts / utils.ts
│  │  ├─ routes/                     # TanStack Router file routes (/, /auth, /notes, /editor/$id)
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
│  ├─ unit/                          # shared contracts, i18n, theme, API smoke
│  ├─ worker/                        # auth, notes/labels/quota, conflicts, isolation, smoke
│  └─ client/                        # IndexedDB, API/sync integration, autosave/recovery/session
├─ wrangler.jsonc
├─ worker-configuration.d.ts         # generated by `bun run cf-typegen`
└─ vite.config.ts
```

## Design system and i18n

- Tokens and component styles are ported from `azkeep-mockup` into `src/client/styles/` using CSS cascade layers so Tailwind utilities can override them. Light and dark values are defined explicitly; dark mode is not an automatic colour inversion.
- Six note colours are fixed: `default`, `sand`, `sage`, `sky`, `lavender`, `rose`.
- Fonts are self-hosted variable woff2 files (Plus Jakarta Sans and JetBrains Mono) under the SIL Open Font License 1.1; licence texts are in `public/fonts/`.
- Icons come from Lucide (ISC); see `public/icons/LICENSE`. Brand SVGs and the mockup reference live in `public/brand/`.
- UI copy lives in `src/client/lib/i18n/en.ts` and `id.ts`. Both dictionaries are type-checked against the same key set, so adding an English string without its Indonesian counterpart fails typecheck.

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
- `tests/client/` — `fake-indexeddb` + real harness-backed `ApiClient`: per-user database isolation, sync page application/full resync, F05 autosave status contract, F06 offline editing/drafts/reconnect/stale responses, F07 conflict handling from the client, F13 logout/account-switch/multi-tab cleanup, and Phase 2 flows (metadata/labels/archive/search grouping, three conflict-resolution actions, delete-vs-edit/trash-vs-edit, checklist autosave, offline guard + draft rescue/discard).

Real interactive Google login still requires your own Google OAuth credentials in `.dev.vars`; the automated suite verifies the full OIDC protocol against the mock IdP. All migration and API tests run in-memory (fast) without touching the persistent dev database.

## Roadmap

- **Phase 0 — Foundation:** repo, design tokens, shared contracts, Cloudflare config, D1 migration, working shell. ✅
- **Phase 1 — Data/auth spike:** Google OIDC, sync endpoints with idempotency and revision conflict copies, IndexedDB cache, recovery drafts; tested API + client libraries. ✅
- **Phase 2 — Core workspace:** landing/auth states, notes workspace, text/checklist editor, search, labels, conflict-resolution UI, recovery draft review, offline read-only guards. ✅
- **Phase 3 — Collections & lifecycle:** `/collections` archive/trash UI, `/settings`, full export/import, logout-pending workflow, account deletion, purge verification.
- **Phase 4 — PWA & audit:** service worker, full EN/ID audit, accessibility, end-to-end F01–F17 coverage.
- **Phase 5 — Beta readiness:** performance benchmark at beta limits, `SECURITY.md`, `PRIVACY.md`, deployment checklist.

## License

MIT © 2026 Azhari Muhammad Marzan. See [LICENSE](./LICENSE).
