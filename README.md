# AzKeep

**Write now, find it later.** Fast private notes and checklists — no collaboration, no AI, no attachments, and no Google Keep integration.

AzKeep is an MIT-licensed personal notes app being built in phases on Cloudflare Workers. This repository is currently at the **Phase 0 foundation** milestone: the project boots, builds, renders the design-system shell at `/`, and has the shared contracts and initial D1 schema in place. Sign-in, live notes, sync, IndexedDB, and the PWA arrive in later phases.

## Status

### Done in Phase 0

- **Bun + TanStack Start/Router + Hono + Cloudflare Workers** project with Vite 8 and TypeScript.
- **Design system foundation** ported from `azkeep-mockup`: warm amber brand tokens, light and dark themes, six note colours, self-hosted Plus Jakarta Sans and JetBrains Mono, brand SVGs, and the Lucide icon set.
- **Foundation shell at `/`** with Light / Dark / System theme and EN / ID language preferences. Choices persist in `localStorage` and can be seeded with `?theme=light|dark|system&lang=en|id`; `?rm=1` forces reduced motion.
- **Shared module `src/shared/`**: beta limits, Zod schemas, deterministic UTF-8 quota calculator, plain-text normalisation, and `http`/`https`-only URL sanitizer.
- **Cloudflare configuration** in `wrangler.jsonc`: D1 binding `DB`, daily Cron Trigger, environment variables, observability, and source maps.
- **Initial D1 migration** (`migrations/0001_initial_schema.sql`) and a daily Cron handler stub (`src/server/scheduled.ts`).
- **Hono API skeleton** on the same Worker: `GET /api/health` and JSON 404 for unknown `/api/*` routes.
- **Unit tests**, typecheck, lint, production build, Wrangler dry-run, and local D1 migration all pass.

### Not built yet (later phases)

Google OpenID Connect sign-in, notes/labels CRUD, the sync engine, conflict resolution, IndexedDB offline read-only cache, recovery drafts, export/import, PWA service worker, and account lifecycle. The shell is intentionally honest about this: there is no fake login or simulated saving.

## Stack

| Area | Choice |
| --- | --- |
| Runtime / package manager | Bun (`>= 1.4.0`) |
| Framework | TanStack Start + TanStack Router |
| API | Hono on `/api/*`, mounted in the same Worker |
| Platform | Cloudflare Workers, D1, Cron Triggers |
| Build | Vite 8, `@cloudflare/vite-plugin` 1.x, Wrangler 4 |
| UI | React 19, Tailwind CSS v4, shadcn/ui-style primitives, Lucide icons, `tw-animate-css` |
| Validation | Zod 4 |
| Quality | TypeScript strict mode, ESLint, `bun test` |

## Product decisions and beta limits

These values are defined once in `src/shared/constants.ts` and validated in `src/shared/quota.ts`, `src/shared/schemas.ts`, and the D1 schema.

- **Release model:** online-first write with offline read-only for accounts already cached on the device. First sign-in requires internet.
- **Beta limits:** 2,000 notes per account; 20 MiB (`20,971,520` bytes) of structured note text per account; 100 labels per account; 200 checklist items per note; 1,000 characters per checklist item.
- **Field limits:** 200-character note title; 50,000-character text body; 20 labels per note; 60-character label name. Lists are single-level (no nested checklists or folders).
- **Auth scope (from Phase 1):** Google sign-in uses basic profile scopes only (`openid`, `email`, `profile`). No Gmail, Drive, or Google Keep access.
- **Out of MVP scope:** R2, Containers, RealtimeKit, Queues, Email Routing, AI, collaboration, attachments, OCR, reminders, complex rich text, nested checklists/folders, Google Keep integration, end-to-end encryption, and changing a note's type.
- **License:** MIT (see `LICENSE`).

## Getting started

```bash
bun install
bun run dev        # http://localhost:3000
```

Open `/` to see the Phase 0 shell. Try `/?theme=dark&lang=id`, or use the theme and language controls in the header.

### Scripts

| Script | What it does |
| --- | --- |
| `bun run dev` | Start the Vite dev server on port 3000. |
| `bun run build` | Build the client and the Cloudflare Worker bundle into `dist/`. |
| `bun run preview` | Build, then serve the built Worker locally on `http://127.0.0.1:4173` (override with `PORT`). |
| `bun run deploy` | Build and deploy with Wrangler using `dist/server/wrangler.json`. |
| `bun run typecheck` | Generate the route tree and run `tsc --noEmit`. |
| `bun run test` | Run unit tests with `bun test`. |
| `bun run lint` | Run ESLint. |
| `bun run cf-typegen` | Regenerate `worker-configuration.d.ts` from `wrangler.jsonc`. |
| `bun run db:migrate:local` | Apply migrations to the local D1 database. |
| `bun run db:migrate:remote` | Apply migrations to the remote D1 database. |

### Development runtime notes (Bun and Cloudflare)

`@cloudflare/vite-plugin`'s dev/preview transport sends requests through Miniflare's `undici` dispatcher, which Bun's `fetch()` ignores ([oven-sh/bun#39247](https://github.com/oven-sh/bun/issues/39247)). To keep `bun run dev` working under Bun, `vite.config.ts` skips the Cloudflare plugin in dev when running in Bun. Vite then serves TanStack Start SSR directly and still loads `src/server.ts` as the server entry, so the shell and `/api/health` work. **D1 bindings are not available in that Bun dev mode.**

Production builds always include the Cloudflare plugin and emit a deployable Worker bundle plus `dist/server/wrangler.json`. To exercise the Worker runtime with real local bindings, run `wrangler dev --config dist/server/wrangler.json` (this needs Node.js LTS, since Miniflare's transport relies on `undici`). `bun run preview` is a small Bun-based preview server for the built Worker; it forwards SSR and API requests to `dist/server/index.js` and serves static files from `dist/client` (Phase 0 routes only need env vars, so the D1 binding is not required there).

The project pins `@cloudflare/vite-plugin` to the 1.x line (1.72.2). The 2.x line no longer reads `wrangler.jsonc` and requires a separate `cloudflare.config.ts`.

## Cloudflare configuration

`wrangler.jsonc` is the source of truth for the Worker:

- **Name:** `azkeep`
- **Entry:** `src/server.ts`
- **Compatibility:** `nodejs_compat`, compatibility date `2026-11-10`
- **D1 binding:** `DB` → database `azkeep-db`, migrations in `migrations/`
- **Cron Trigger:** `17 3 * * *` (daily at 03:17 UTC) → `scheduled()` stub in `src/server/scheduled.ts`
- **Vars:** `APP_NAME=AzKeep`, `APP_URL=http://localhost:3000`, `ENVIRONMENT=development`
- **Observability** and **source maps** enabled

The checked-in `database_id` is a deliberate placeholder (`00000000-0000-0000-0000-000000000000`). Local migrations work with it; before deploying, create a real D1 database, replace the ID, set the production `APP_URL`/`ENVIRONMENT` values, then apply migrations:

```bash
bun x wrangler d1 create azkeep-db
# paste the returned database_id into wrangler.jsonc
bun run db:migrate:remote
bun run deploy
```

Secrets such as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are only needed from Phase 1 onward. Keep them in `.dev.vars` locally (see `.dev.vars.example`) or Wrangler secrets in production; never commit real values. `bun run cf-typegen` refreshes `worker-configuration.d.ts` after changing bindings or vars.

### Initial schema

`migrations/0001_initial_schema.sql` creates the Phase 1–3 foundation tables: `users`, `sessions`, `user_sync_counters`, `notes`, `labels`, `note_labels`, `operation_ledger`, `sync_tombstones`, and `deletion_ledger`, with ownership-scoped keys and indexes. Phase 0 does not read or write these tables from application routes.

## Project structure

```text
azkeep/
├─ migrations/
│  └─ 0001_initial_schema.sql    # initial D1 schema
├─ public/
│  ├─ brand/                     # AzKeep lockups, wordmarks, icon
│  ├─ fonts/                     # self-hosted woff2 files + OFL licences
│  ├─ icons/                     # Lucide SVG set + ISC licence
│  └─ favicon.svg
├─ scripts/
│  └─ preview.ts                 # Bun preview for the built Worker
├─ src/
│  ├─ client/
│  │  ├─ components/             # Brand, toggles, shadcn/ui-style primitives
│  │  ├─ lib/
│  │  │  ├─ i18n/                # EN / ID dictionaries + translator
│  │  │  ├─ preferences.tsx      # Theme + language provider
│  │  │  ├─ theme.ts             # Storage keys, pre-paint script, query prefs
│  │  │  └─ utils.ts
│  │  ├─ routes/                 # TanStack Router file routes (/, root shell)
│  │  ├─ styles/                 # Ported mockup tokens + shell styles
│  │  └─ routeTree.gen.ts        # generated by tsr
│  ├─ server/
│  │  ├─ env.ts                  # Worker env + Hono context types
│  │  ├─ index.ts                # Hono app mounted at /api
│  │  └─ scheduled.ts            # Cron trigger stub
│  ├─ shared/
│  │  ├─ constants.ts            # limits, colours, locales, error codes
│  │  ├─ quota.ts                # deterministic UTF-8 quota accounting
│  │  ├─ sanitize.ts             # plain text + safe URL helpers
│  │  ├─ schemas.ts              # Zod schemas for notes, labels, sync, export
│  │  └─ index.ts
│  ├─ router.tsx
│  └─ server.ts                  # Worker entry: Hono /api + TanStack SSR + Cron
├─ tests/unit/                   # shared, i18n, theme, API, cron tests
├─ wrangler.jsonc
├─ worker-configuration.d.ts     # generated by `bun run cf-typegen`
└─ vite.config.ts
```

## Design system and i18n

- Tokens and component styles are ported from `azkeep-mockup` into `src/client/styles/` using CSS cascade layers so Tailwind utilities can override them. Light and dark values are defined explicitly; dark mode is not an automatic colour inversion.
- Six note colours are fixed: `default`, `sand`, `sage`, `sky`, `lavender`, `rose`.
- Fonts are self-hosted variable woff2 files (Plus Jakarta Sans and JetBrains Mono) under the SIL Open Font License 1.1; licence texts are in `public/fonts/`.
- Icons come from Lucide (ISC); see `public/icons/LICENSE`. Brand SVGs and the mockup reference live in `public/brand/`.
- UI copy lives in `src/client/lib/i18n/en.ts` and `id.ts`. Both dictionaries are type-checked against the same key set, so adding an English string without its Indonesian counterpart fails typecheck.

## API and tests

- `GET /api/health` → `{"ok":true,"service":"AzKeep","phase":0,"time":"…"}` with `Cache-Control: no-store` and Hono secure headers.
- Unknown `/api/*` → `{"ok":false,"error":{"code":"NOT_FOUND","message":"API route not found."}}`.
- `scheduled()` logs the trigger payload, calls `waitUntil`, and intentionally performs no database work yet.

Run the checks:

```bash
bun run typecheck
bun run lint
bun run test
bun run build
```

`bun run test` covers the shared limits, quota calculator, sanitizers, schemas, EN/ID parity, theme helpers, Hono API, and the Cron stub. All four checks are expected to stay green.

## Roadmap

- **Phase 0 — Foundation (this milestone):** repo, design tokens, shared contracts, Cloudflare config, D1 migration, working shell.
- **Phase 1 — Data/auth spike:** Google OIDC, sync endpoints with idempotency and revision conflict copies, IndexedDB cache, recovery drafts.
- **Phase 2 — Core workspace:** notes/checklists editor, search, labels, conflict resolution UI, offline read-only guards.
- **Phase 3 — Collections & lifecycle:** labels/archive/trash, settings, export/import, logout drafts, account deletion, purge Cron.
- **Phase 4 — PWA & audit:** service worker, full EN/ID audit, accessibility, end-to-end F01–F17 coverage.
- **Phase 5 — Beta readiness:** performance benchmark at beta limits, `SECURITY.md`, `PRIVACY.md`, deployment checklist.

## License

MIT © 2026 Azhari Muhammad Marzan. See [LICENSE](./LICENSE).
