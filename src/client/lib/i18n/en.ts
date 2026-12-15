/** English UI copy. Every new user-facing string gets a matching key in `id.ts`. */
export const en = {
  // App & metadata
  'app.name': 'AzKeep',
  'app.tagline': 'Write now, find it later.',
  'meta.title': 'AzKeep — Write now, find it later.',
  'meta.description':
    'Fast private notes and checklists with clear save and sync status. Open source under the MIT licence.',
  'nav.skip': 'Skip to content',
  'nav.overview': 'Overview',
  'nav.palette': 'Colours',
  'nav.next': 'What’s next',
  'nav.phaseBadge': 'Phase 1 · Data & auth spike',

  // Preferences
  'theme.label': 'Theme',
  'theme.light': 'Light',
  'theme.dark': 'Dark',
  'theme.system': 'System',
  'lang.label': 'Interface language',
  'lang.en': 'EN',
  'lang.id': 'ID',

  // Foundation shell
  'hero.eyebrow': 'Private notes & checklists · PWA',
  'hero.title': 'Write now, find it later.',
  'hero.lead':
    'Phase 1 proves the data path end to end: Google OIDC, sync with idempotent retries, conflict copies, a per-user IndexedDB read cache, and recovery drafts. The full workspace UI arrives in Phase 2.',
  'hero.ctaFoundation': 'See what’s ready',
  'hero.ctaNext': 'Phase 1 verified',
  'hero.visualAria': 'Preview of AzKeep note cards in the foundation shell',
  'hero.noteTitle': 'Weekend groceries',
  'hero.item1': 'Coffee beans 250g',
  'hero.item2': 'Oat milk',
  'hero.offlineTitle': 'Offline · read only',
  'hero.syncedTitle': 'Synced to server',
  'hero.previewTag': 'Sample status · workspace UI in Phase 2',
  'hero.googleNote': 'No Google Keep access. Sign-in uses basic profile scope only (openid, email, profile).',
  'hero.offlineNote': 'First sign-in needs internet. Offline is read-only for accounts already cached on this device.',

  'features.heading': 'A tested data core, ready for the workspace',
  'features.stackTitle': 'One project, one deploy',
  'features.stackText':
    'TanStack Start renders the shell, Hono handles auth and sync on the same Worker, and D1 stores notes, sessions, the idempotency ledger, tombstones, and the daily housekeeping cron.',
  'features.brandTitle': 'Design tokens, not guesswork',
  'features.brandText':
    'Warm amber brand, light and dark surfaces, six note colours, Plus Jakarta Sans, and JetBrains Mono come straight from the approved mockup.',
  'features.contractsTitle': 'Shared limits, fewer surprises',
  'features.contractsText':
    'Beta limits, Zod validation, UTF-8 quota counting, and safe-link checks live in one shared module used by browser and server alike. Phase 1 tests exercise the API and the client recovery engine together.',

  // Palette
  'palette.eyebrow': 'Card colours',
  'palette.heading': 'Six colours that work in both themes',
  'palette.lead': 'Tap a swatch to preview the card surface. Every pair is defined for Light and Dark, never an automatic colour inversion.',
  'palette.default': 'Default',
  'palette.sand': 'Sand',
  'palette.sage': 'Sage',
  'palette.sky': 'Sky',
  'palette.lavender': 'Lavender',
  'palette.rose': 'Rose',
  'palette.previewTitle': 'Weekend groceries',
  'palette.previewBody': 'Coffee beans 250g · Oat milk · Fresh bread',
  'palette.previewLabel': 'Errands',
  'palette.selected': 'Selected colour: {color}',

  // Readiness
  'foundation.eyebrow': 'Phase 1 progress',
  'stats.colorsValue': '6',
  'stats.colorsLabel': 'Card colours',
  'stats.languagesValue': 'EN · ID',
  'stats.languagesLabel': 'Interface languages',
  'stats.notesValue': '2,000',
  'stats.notesLabel': 'Notes per account (beta)',
  'stats.bytesValue': '20 MiB',
  'stats.bytesLabel': 'Structured text per account',
  'foundation.heading': 'What is ready right now',
  'foundation.lead': 'A quick, honest check of the data and auth spike; the full workspace UI is the next phase.',
  'foundation.doneTitle': 'Phase 1 spike verified',
  'foundation.doneBadge': 'Tested',
  'foundation.nextBadge': 'Phase 2',
  'foundation.done1': 'Google OpenID Connect (authorization code + PKCE) with issuer/sub identity, strict token validation, session rotation, CSRF, and rate limits.',
  'foundation.done2': 'Notes, checklists, labels, and sync endpoints with operation_id idempotency, base_revision checks, conflict copies, and beta quota limits.',
  'foundation.done3': 'Tombstones and 30-day retention with housekeeping: expired trash, tombstones, sessions, and ledger rows are purged by the daily cron.',
  'foundation.done4': 'Per-user IndexedDB cache (notes_cache, labels_cache, sync_state, recovery_drafts) with BroadcastChannel and logout account cleanup.',
  'foundation.done5': 'Autosave controller: offline read-only lock, recovery drafts, reconnect revision check, stale-response guard, and conflict copy handling.',
  'foundation.done6': 'Automated API + client tests for F01, F02, F05, F06, F07, F08, and F13, including network retry idempotency and cross-account reauth isolation.',
  'foundation.nextTitle': 'Next in Phase 2',
  'foundation.next1': 'Sign-in screen and workspace UI wired to the Phase 1 session and note APIs.',
  'foundation.next2': 'Notes and checklist editor with debounced autosave, labels, search, and filters.',
  'foundation.next3': 'Conflict resolution and recovery draft review surfaces built on the tested client controllers.',
  'foundation.next4': 'Full EN/ID copy and accessibility pass over the interactive screens.',
  'footer.license': 'AzKeep · MIT open source',
  'footer.note': 'Phase 1 data and auth spike is complete at the API and client-library level. No fake login or simulated saving here: the real sign-in and workspace screens arrive in Phase 2.',

  // Sync status vocabulary (used from Phase 1 onward)
  'status.saving': 'Saving…',
  'status.synced': 'Synced',
  'status.syncing': 'Syncing…',
  'status.offlineReadOnly': 'Offline · read only',
  'status.reauthRequired': 'Sign in again',
  'status.saveFailedDraftSaved': 'Save failed · draft secured',
  'status.conflictSaved': 'Conflict copy preserved',

  // Auth skeleton (Phase 1)
  'auth.googleCta': 'Continue with Google',
  'auth.googleScope': 'Uses basic profile scope only: openid, email, profile. No Keep, Drive, or Gmail access.',
  'auth.firstLoginOnline': 'First sign-in needs an internet connection.',
  'auth.cancelledTitle': 'Sign-in cancelled',
  'auth.cancelledBody': 'No session was created. You can try again whenever you are ready.',
  'auth.reauthTitle': 'Sign in again',
  'auth.reauthBody': 'Your recovery draft stays on this device and is never sent to a different account.',

  // Errors & common actions
  'error.network': 'Could not reach the server. Your recovery draft is still on this device.',
  'error.generic': 'Something went wrong. Please try again.',
  'error.quotaTitle': 'Beta limit reached',
  'error.quotaBody': 'This change passes the beta limit. Download your draft before freeing up space.',
  'notFound.eyebrow': '404',
  'notFound.title': 'This page is not here yet',
  'notFound.body': 'Phase 1 ships the auth/sync API and client data libraries; the workspace screens arrive in Phase 2.',
  'notFound.cta': 'Back to overview',
  'common.retry': 'Try again',
  'common.downloadJson': 'Download JSON',
  'common.copy': 'Copy',
  'common.close': 'Close',
} as const

export type TranslationKey = keyof typeof en
