import type { Locale, ThemePreference } from '@/shared/constants'
import type { OidcIdentity } from '../auth/oidc'
import type { UserRow } from './data'

export async function getUserById(db: D1Database, userId: string): Promise<UserRow | null> {
  return db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<UserRow>()
}

/**
 * Maps a verified OIDC identity by (issuer, subject) — never by email.
 * Existing accounts keep their internal user ID, preferences, and data.
 */
export async function findOrCreateUserByIdentity(
  db: D1Database,
  identity: OidcIdentity,
  now = new Date(),
): Promise<UserRow> {
  const nowIso = now.toISOString()
  const existing = await db
    .prepare('SELECT * FROM users WHERE oidc_issuer = ? AND oidc_sub = ?')
    .bind(identity.issuer, identity.subject)
    .first<UserRow>()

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
    const raced = await db
      .prepare('SELECT * FROM users WHERE oidc_issuer = ? AND oidc_sub = ?')
      .bind(identity.issuer, identity.subject)
      .first<UserRow>()
    if (raced) return raced
    throw error
  }

  const created = await getUserById(db, id)
  if (!created) throw new Error('Failed to create user.')
  return created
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
