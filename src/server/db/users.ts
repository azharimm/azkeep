import { ACCOUNT_PURGE_WINDOW_MS, type Locale, type ThemePreference } from '@/shared/constants'
import { sha256Hex } from '../auth/crypto'
import type { OidcIdentity } from '../auth/oidc'
import type { UserRow } from './data'

/** One-way identity key retained in the deletion ledger after account purge. */
export async function identityHashFor(issuer: string, subject: string): Promise<string> {
  return sha256Hex(`azkeep:oidc-identity:${issuer}\n${subject}`)
}

export async function getUserById(db: D1Database, userId: string): Promise<UserRow | null> {
  return db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<UserRow>()
}

export async function findUserByIdentity(
  db: D1Database,
  issuer: string,
  subject: string,
): Promise<UserRow | null> {
  return db
    .prepare('SELECT * FROM users WHERE oidc_issuer = ? AND oidc_sub = ?')
    .bind(issuer, subject)
    .first<UserRow>()
}

export async function isIdentityInDeletionLedger(
  db: D1Database,
  issuer: string,
  subject: string,
): Promise<boolean> {
  const row = await db
    .prepare('SELECT user_id FROM deletion_ledger WHERE identity_hash = ? LIMIT 1')
    .bind(await identityHashFor(issuer, subject))
    .first<{ user_id: string }>()
  return Boolean(row)
}

/**
 * Maps a verified OIDC identity by (issuer, subject) — never by email.
 * Existing accounts keep their internal user ID, preferences, and data.
 * Deleted accounts stay blocked even after their users row is purged via the deletion ledger.
 */
export async function findOrCreateUserByIdentity(
  db: D1Database,
  identity: OidcIdentity,
  now = new Date(),
): Promise<UserRow> {
  const nowIso = now.toISOString()
  const existing = await findUserByIdentity(db, identity.issuer, identity.subject)

  if (existing) {
    if (existing.deleted_at) {
      throw new Error('ACCOUNT_DELETED')
    }
    await db
      .prepare('UPDATE users SET email = ?, name = ?, avatar_url = ?, updated_at = ? WHERE id = ?')
      .bind(identity.email, identity.name, identity.avatarUrl, nowIso, existing.id)
      .run()
    return {
      ...existing,
      email: identity.email,
      name: identity.name,
      avatar_url: identity.avatarUrl,
      updated_at: nowIso,
    }
  }

  if (await isIdentityInDeletionLedger(db, identity.issuer, identity.subject)) {
    throw new Error('ACCOUNT_DELETED')
  }

  const id = crypto.randomUUID()
  try {
    await db
      .prepare(
        `INSERT INTO users (id, oidc_issuer, oidc_sub, email, name, avatar_url, lang, theme, deleted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'en', 'system', NULL, ?, ?)`,
      )
      .bind(id, identity.issuer, identity.subject, identity.email, identity.name, identity.avatarUrl, nowIso, nowIso)
      .run()
  } catch (error) {
    // Concurrent first login: re-read the winner's row instead of failing.
    const raced = await findUserByIdentity(db, identity.issuer, identity.subject)
    if (raced) {
      if (raced.deleted_at) throw new Error('ACCOUNT_DELETED', { cause: error })
      return raced
    }
    throw error
  }

  const created = await getUserById(db, id)
  if (!created) throw new Error('Failed to create user.')
  return created
}

/**
 * Marks the account deleted, records a purge deadline, and revokes every active session
 * immediately. Content rows remain until the Cron housekeeping purge (<= 24 hours).
 */
export async function deleteUserAccount(
  db: D1Database,
  user: UserRow,
  now = new Date(),
): Promise<{ purge_after: string }> {
  const nowIso = now.toISOString()
  const purgeAfter = new Date(now.getTime() + ACCOUNT_PURGE_WINDOW_MS).toISOString()
  const identityHash = await identityHashFor(user.oidc_issuer, user.oidc_sub)

  await db.batch([
    db.prepare('UPDATE users SET deleted_at = ?, updated_at = ? WHERE id = ?').bind(nowIso, nowIso, user.id),
    db
      .prepare(
        `INSERT INTO deletion_ledger (user_id, deleted_at, purge_after, identity_hash)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           deleted_at = excluded.deleted_at,
           purge_after = excluded.purge_after,
           identity_hash = excluded.identity_hash`,
      )
      .bind(user.id, nowIso, purgeAfter, identityHash),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
  ])

  return { purge_after: purgeAfter }
}

export async function updateUserPreferences(
  db: D1Database,
  userId: string,
  prefs: { lang?: Locale; theme?: ThemePreference },
  now = new Date(),
): Promise<UserRow | null> {
  const current = await getUserById(db, userId)
  if (!current) return null
  const lang = prefs.lang ?? current.lang
  const theme = prefs.theme ?? current.theme
  const nowIso = now.toISOString()
  await db
    .prepare('UPDATE users SET lang = ?, theme = ?, updated_at = ? WHERE id = ?')
    .bind(lang, theme, nowIso, userId)
    .run()
  return { ...current, lang, theme, updated_at: nowIso }
}
