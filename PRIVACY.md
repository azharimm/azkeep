# Privacy notice — AzKeep

**Effective date:** 15 December 2026

AzKeep is an open-source (MIT) personal notes and checklists app. This notice explains what the hosted beta stores, why, where it lives, and the choices you have. It is written for the reference deployment in this repository; a self-hosted deployment is controlled by whoever operates it.

## The short version

- AzKeep is **not end-to-end encrypted**. Note text and checklists are stored in readable form on the server (Cloudflare D1) so they can sync across your devices.
- AzKeep collects only what is needed to sign you in and store your notes. There are no ads, analytics, trackers, AI processing, email marketing, or sale of personal data.
- Your notes are isolated by owner ID and are never shared with other AzKeep users.
- A copy of your account data is cached on each device you use, in browser IndexedDB. **That device cache is not a backup** and is not protected by a separate passphrase.
- You can export your data as JSON and delete your account from Settings. Deleting your account revokes sessions immediately and purges active data within 24 hours; a keyed identity hash is kept permanently to prevent the deleted account from signing in again.

## Who is responsible

The reference AzKeep beta is maintained by the AzKeep project at https://github.com/azharimm/azkeep. For privacy questions or requests, open an issue in that repository **without including note contents, emails, or other personal data**. For security-sensitive reports, use the private advisory link in [SECURITY.md](./SECURITY.md). If you use a self-hosted copy, contact that deployment's operator instead.

## What data is processed

| Category | Examples | Why | Where |
| --- | --- | --- | --- |
| Google account identity | `issuer`, `subject` (immutable Google account ID), email address, display name, avatar URL if provided, email-verified outcome | Sign in with Google OIDC, display your profile, keep your notes tied to the right person, block re-login after account deletion | Worker/Google during sign-in; profile in D1 |
| Notes and checklists | Title, body text, checklist items and checked state, colour, pin, archive/trash flags, timestamps, revision, byte size | Provide the notes app and multi-device sync | D1 and the browser IndexedDB cache |
| Labels | Label names and note-label links | Organise and filter notes | D1 and the browser IndexedDB cache |
| Preferences | Interface language (`en`/`id`), theme (`light`/`dark`/`system`) | Remember your settings | D1 and browser storage |
| Sessions and CSRF | SHA-256 hash of the session token, session expiry, reauthentication time, CSRF token, timestamps | Keep you signed in safely and protect mutations | D1; session cookie in your browser |
| Sync and idempotency records | Sync sequence cursor, tombstones for deleted notes/labels, recent `operation_id` results | Sync deletions across devices and safely retry interrupted saves | D1; some sync/draft state in IndexedDB |
| Abuse prevention | Fixed-window counters and reset time keyed by SHA-256(`route|client-IP`) | Rate-limit sign-in endpoints | D1 |
| Deletion ledger | A SHA-256 identity hash derived from Google issuer + subject, deletion timestamps | Prevent a deleted account from being silently recreated by a stale login or backup | D1, retained permanently |

AzKeep does **not** ask for or receive your Google password. Sign-in requests only the OAuth scopes `openid`, `email`, and `profile`. It does not request access to Gmail, Google Drive, Contacts, Google Keep, or any other Google service.

### Technical logs

API errors log only a fixed event name and error class. Scheduled housekeeping logs only aggregate counts and environment/cron metadata. Logs do not intentionally include note titles, note bodies, labels, emails, tokens, query strings, or request bodies. Cloudflare may process standard connection metadata (such as IP address and user agent) as part of operating its network and security services under its own policies.

### Local device data

After you sign in, the browser stores your account profile, labels, synced notes, sync cursor, and recovery drafts in IndexedDB under a database named `azkeep:u:<user_id>`. The service worker caches only static app shell assets, never `/api/*` responses or note data. Recovery drafts are kept in the same per-user IndexedDB database and can include unsaved note text.

Local data is readable by anyone who can use your unlocked browser profile or device file system. Logging out clears that user's AzKeep IndexedDB database and local auth state on the device, but it cannot erase browser backups, downloaded JSON exports, or data on another device. Cancelling an offline local-only sign-out does not revoke the server session until you sign in online again.

## How data is used

- To authenticate you with Google and maintain your session.
- To create, edit, search (locally in your browser), sync, export, and import your notes and labels.
- To enforce beta quotas (2,000 notes and 20 MiB of structured note text per account) and authentication rate limits.
- To honour trash retention, account deletion, and security obligations.

AzKeep does not sell personal data, does not use it for advertising, does not use it to train AI models, and does not share it with third parties except the infrastructure providers needed to run the service (Cloudflare for hosting, storage, and scheduled jobs; Google for sign-in) or where required by law.

## Encryption and honest limits

Data is encrypted in transit between your browser and the hosted service over HTTPS in production, and Cloudflare provides encryption at rest at the infrastructure level. However, **note content is readable by the AzKeep Worker and stored in D1 as plaintext**. There is no end-to-end encryption, no client-side key management, and no zero-knowledge claim. Anyone with database access or the ability to run code in the Worker could read note contents. Exported JSON files are also unencrypted. Do not store passwords, recovery codes, financial secrets, or other highly sensitive data in AzKeep.

## Retention

| Data | Retention |
| --- | --- |
| Active notes, labels, and preferences | Until you delete them or delete your account |
| Notes in Trash | Purged after 30 days on the server clock (daily Cron housekeeping guarantees removal within 24 hours after the 30-day mark) |
| Sync tombstones | Purged after 30 days; older clients are then told to perform a full resync |
| Expired sessions | Purged by daily housekeeping after the 30-day session lifetime |
| Operation ledger (idempotency records) | Purged after 30 days |
| Auth rate-limit buckets | Purged after their 10-minute window expires |
| Deleted accounts | Sessions are revoked immediately; active data and the user row are purged within 24 hours by daily housekeeping |
| Deletion ledger identity hash | Retained permanently to block re-creation of the deleted account |

Daily housekeeping runs at 03:17 UTC by default (`17 3 * * *`). If the Cron trigger is delayed, retention should be understood as "within the next successful daily run".

## Your choices and rights

- **Export:** In Settings, download a JSON export (`azkeep-export` v1) containing your notes, checklists, labels, colours, pins, archive/trash state, and timestamps. Pending local drafts can be included in a combined export, which is visibly marked as containing unsynced data. Exports do not include session cookies, tokens, or Google identifiers.
- **Delete a note:** Move it to Trash for a 30-day window, or permanently delete it from Trash with confirmation.
- **Delete your account:** In Settings, re-authenticate with Google, confirm the action, and optionally export first. Deletion revokes all sessions immediately, clears this device's local cache and drafts, and purges active server data within 24 hours. A keyed identity hash remains in the deletion ledger so the same Google identity cannot sign in again.
- **Clear this device:** Log out while online to revoke the session and clear the local cache, or clear site data in your browser. Logging out offline clears local data only and the UI states that the server session was not revoked.
- **Access or correction:** You can view and edit your profile name and note data through the app and export; for other requests contact the maintainer as described above. Depending on where you live, you may have additional statutory rights (such as objection or complaint to a data-protection authority). Because the beta is operated by a volunteer maintainer, responses are best effort.

## International processing and children

The reference deployment uses Cloudflare's global network and Google sign-in, so data may be processed in countries other than yours. By using the hosted beta you understand that these providers process data under their own terms and safeguards. AzKeep is not directed at children under the age required for independent consent in your jurisdiction, and the beta is not intended for their use.

## Changes to this notice

Material changes will be reflected in this file with a new effective date and called out in the repository. Because this is pre-1.0 beta software, the schema and provider configuration may still change; check the repository history before relying on a deployment for sensitive data.

## Related documents

- [SECURITY.md](./SECURITY.md) — threat model, reporting, and security controls.
- [README.md](./README.md) — setup, deployment checklist, and performance baseline.
- [LICENSE](./LICENSE) — MIT licence.
