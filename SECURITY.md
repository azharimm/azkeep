# Security policy — AzKeep

AzKeep is pre-1.0, single-maintainer beta software. Security reports are welcome, and the project does not run a bug bounty programme.

## Supported versions

| Version | Supported |
| --- | --- |
| `main` (latest commit) | Yes, best effort |
| Older commits, forks, and local modifications | No |

Security fixes land on `main`. Pre-1.0 releases do not receive backported patches.

## Reporting a vulnerability

**Do not open a public issue for a vulnerability that includes exploit details, credentials, or real user data.**

Use GitHub's private vulnerability reporting on this repository:

- https://github.com/azharimm/azkeep/security/advisories/new

Please include the affected route or file, the commit/version, reproduction steps, and the practical impact. Use synthetic test accounts only; never send real session cookies, Google credentials, `.dev.vars`, or note contents. This is a volunteer project, so acknowledgement and fixes are best effort rather than a contractual SLA. Please allow a reasonable disclosure window before publishing details.

## Security model and trust boundaries

AzKeep is a personal notes PWA. It has no collaboration, sharing, attachments, analytics, or AI processing. The security model has three trust boundaries:

1. **The browser and device.** Notes cached offline live in IndexedDB in plaintext, partitioned per authenticated user (`azkeep:u:<user_id>`). The service worker precaches static shell assets only and never caches `/api/*`. Anyone with access to an unlocked browser profile or the device file system can read the local cache.
2. **The AzKeep Worker and D1 database.** The server stores note titles, bodies, checklist items, labels, and account profile data in plaintext so the owner can sync across devices. Cloudflare (Workers, D1, Cron) and Google (OIDC sign-in) are trusted infrastructure providers.
3. **Google OAuth.** AzKeep uses Google OpenID Connect with the minimal scopes `openid`, `email`, and `profile`. It never receives the Google password and does not request Gmail, Drive, Contacts, or Google Keep access.

### No end-to-end encryption (non-E2EE)

**AzKeep does not claim end-to-end encryption.** Structured note text is readable by the Worker and stored in D1 in plaintext, and exported JSON files are unencrypted. Transport encryption (HTTPS) protects data in transit in production, and Cloudflare encrypts storage at rest at the platform level, but neither protects note contents from someone with database or account access. Do not store secrets, passwords, recovery codes, or highly sensitive information in AzKeep.

### Authentication and sessions

- Google OIDC uses Authorization Code + PKCE S256, a per-request `state` and `nonce`, a single-use code, and a short-lived HMAC-signed OAuth state cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, path `/api/auth`, 10-minute TTL).
- ID tokens are verified against Google's JWKS for signature, issuer, audience, expiry, nonce, and `email_verified`. Accounts are keyed by the immutable `(issuer, subject)` pair, never by email.
- Session tokens are opaque 256-bit random values. Only the SHA-256 hash is stored in D1. Cookies are `HttpOnly`, `Secure`, `SameSite=Lax`, and last 30 days, with session rotation on each login.
- Logout revokes the server session when online and clears local session cookies. An **offline local-only sign-out** clears the device cache but cannot revoke the server session until the user signs in online again; the UI states this explicitly.
- Account deletion requires a fresh Google re-authentication (issuer/subject must match the current user, 5-minute window), typed `DELETE` confirmation, and CSRF protection.

### Authorization, CSRF, and data integrity

- Every note, label, sync, export, import, preference, and account operation is scoped to the authenticated `user_id` in the Worker; ownership is enforced on direct note and label access and on note-label associations.
- All mutating API requests require the session-bound CSRF token in both the `azkeep_csrf` cookie and the `x-csrf-token` header, checked with a timing-safe comparison, plus a same-origin `Origin` check when that header is present and rejection of `Sec-Fetch-Site: cross-site`.
- Note and label mutations carry an `operation_id` (notes also carry a base revision). Retries replay the stored result instead of duplicating data, and stale revisions return a conflict or create one explicit conflict copy rather than silently overwriting the server copy.
- API responses are `Cache-Control: no-store` and use Hono `secureHeaders()`. Request bodies are validated with strict Zod schemas. Note content is rendered as plain text with safe URL handling for explicit `http(s)` links, never injected as raw HTML.
- Server error logs contain only a fixed event name and error class; they never include note content, titles, labels, emails, request bodies, query strings, or tokens. Cron logs contain aggregate counts only.

### Abuse and resource limits

- Authentication start, callback, and logout routes use fixed-window D1 rate limits per `SHA-256(route|client-IP)` (30, 60, and 30 requests per 10 minutes). Raw IP addresses are not stored in the rate-limit table; expired buckets are purged by daily housekeeping.
- Beta quotas are enforced atomically server-side: 2,000 notes per account, 20 MiB of structured note text, 100 labels, 200 checklist items per note, 20 labels per note, and bounded title/body/item lengths. Requests over quota return `413`/`422` without partial writes.
- Sessions, old operation-ledger rows, old sync tombstones, and expired trash are removed by the daily Cron housekeeping job.
- The public deployment is a single tenant-less beta app with no per-user storage bill. Self-hosters are responsible for adding Cloudflare/WAF limits appropriate to their deployment.

### Secrets and deployment

- Google OAuth client secrets and the optional `AUTH_COOKIE_SECRET` belong in `.dev.vars` locally (mode `600`, gitignored) or Wrangler secrets in production. They must never be committed, printed, pasted into issues, or placed in client bundles.
- Production requires an HTTPS `APP_URL`, a real D1 `database_id`, applied remote migrations, and OAuth redirect URIs that exactly match the deployment origin.
- The repository intentionally ships a placeholder D1 `database_id` and contains no production credentials. Deployment is a separate, explicit approval step; see the deployment checklist in [README.md](./README.md).

## Known limitations and beta scope

- No end-to-end encryption. Server or database compromise exposes note contents.
- No custom password, passkey, or second factor: account security depends on the user's Google account and the security of the email/device.
- No session manager or remote "sign out everywhere" button beyond account deletion; an offline local sign-out does not revoke the server session.
- Local IndexedDB cache, recovery drafts, and exported JSON files are unencrypted. Clearing site data or using a shared device can expose cached notes; logout clears that user's cache but cannot wipe browser backups or files already exported.
- Rate limiting covers authentication routes only and uses fixed windows; it is not a full DDoS mitigation.
- Error reporting is intentionally minimal; there is no third-party APM or analytics SDK.
- Self-hosted deployments run on infrastructure the self-hoster controls and must follow the same secret, HTTPS, migration, and backup practices.

## Security checklist for maintainers

- Keep dependencies updated with `bun install`, `bun run typecheck`, `bun run lint`, and `bun run test`.
- Never commit `.dev.vars`, `.wrangler/`, exported notes, or any real account data.
- Rotate Google OAuth credentials immediately if a secret is exposed, then revoke the old client in Google Cloud Console.
- Before a production deploy, confirm the real `database_id`, HTTPS `APP_URL`, Wrangler secrets, applied D1 migrations, and active Cron trigger.
- Dependabot, CodeQL, and a hosted bug bounty are not configured in this repository as of Phase 5.
