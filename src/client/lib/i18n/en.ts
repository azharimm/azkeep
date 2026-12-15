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
  'nav.phaseBadge': 'Phase 0 · Foundation',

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
    'The AzKeep foundation is on its feet: shared dates, shared limits, and a single visual language from phone to server. Sign-in and live notes arrive in Phase 1.',
  'hero.ctaFoundation': 'See what’s ready',
  'hero.ctaNext': 'Phase 1 scope',
  'hero.visualAria': 'Preview of AzKeep note cards in the foundation shell',
  'hero.noteTitle': 'Weekend groceries',
  'hero.item1': 'Coffee beans 250g',
  'hero.item2': 'Oat milk',
  'hero.offlineTitle': 'Offline · read only',
  'hero.syncedTitle': 'Synced to server',
  'hero.previewTag': 'Sample status · arrives in Phase 1',
  'hero.googleNote': 'No Google Keep access. Sign-in uses basic profile scope only (openid, email, profile).',
  'hero.offlineNote': 'First sign-in needs internet. Offline is read-only for accounts already cached on this device.',

  'features.heading': 'One solid base, before the features',
  'features.stackTitle': 'One project, one deploy',
  'features.stackText':
    'TanStack Start renders the shell, Hono handles /api on the same Cloudflare Worker, and D1 plus a daily Cron trigger are wired from day one.',
  'features.brandTitle': 'Design tokens, not guesswork',
  'features.brandText':
    'Warm amber brand, light and dark surfaces, six note colours, Plus Jakarta Sans, and JetBrains Mono come straight from the approved mockup.',
  'features.contractsTitle': 'Shared limits, fewer surprises',
  'features.contractsText':
    'Beta limits, Zod validation, UTF-8 quota counting, and safe-link checks live in one shared module used by browser and server alike.',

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
  'foundation.eyebrow': 'Phase 0 progress',
  'stats.colorsValue': '6',
  'stats.colorsLabel': 'Card colours',
  'stats.languagesValue': 'EN · ID',
  'stats.languagesLabel': 'Interface languages',
  'stats.notesValue': '2,000',
  'stats.notesLabel': 'Notes per account (beta)',
  'stats.bytesValue': '20 MiB',
  'stats.bytesLabel': 'Structured text per account',
  'foundation.heading': 'What is ready right now',
  'foundation.lead': 'A quick, honest check of the foundation before auth and sync are built on top.',
  'foundation.doneTitle': 'Foundation in place',
  'foundation.doneBadge': 'Ready',
  'foundation.nextBadge': 'Phase 1',
  'foundation.done1': 'MIT repo with Bun, TanStack Start, Hono, Tailwind, shadcn/ui, Lucide, and Zod.',
  'foundation.done2': 'Cloudflare Worker config with D1 binding, initial migration, and daily Cron trigger.',
  'foundation.done3': 'Mockup tokens, fonts, brand SVGs, and Lucide icon set ported locally.',
  'foundation.done4': 'Shared beta limits, note/checklist/label/export/sync schemas, and UTF-8 quota calculator.',
  'foundation.done5': 'Safe http/https link detection and plain-text normalisation.',
  'foundation.done6': 'Working / shell with Light, Dark, System, and EN/ID preferences.',
  'foundation.nextTitle': 'Next in Phase 1',
  'foundation.next1': 'Google OpenID Connect sign-in with strict state, nonce, PKCE, and owner isolation.',
  'foundation.next2': 'Online-only create, edit, and delete with revision checks and safe conflict copies.',
  'foundation.next3': 'Read-only offline cache per user ID and local recovery drafts when the connection drops.',
  'foundation.next4': 'Automated auth, sync, and conflict checks before the full workspace UI.',
  'footer.license': 'AzKeep · MIT open source',
  'footer.note': 'Phase 0 foundation shell. No fake login or simulated saving here: those arrive with the real Phase 1 implementation.',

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
  'notFound.body': 'Phase 0 only ships the foundation shell at /. Notes, sign-in, and settings arrive in the next phases.',
  'notFound.cta': 'Back to foundation',
  'common.retry': 'Try again',
  'common.downloadJson': 'Download JSON',
  'common.copy': 'Copy',
  'common.close': 'Close',
} as const

export type TranslationKey = keyof typeof en
