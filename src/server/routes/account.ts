import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import {
  API_ERROR_CODES,
  OAUTH_COOKIE_NAME,
  REAUTH_WINDOW_MS,
} from '@/shared/constants'
import {
  accountDeleteSchema,
  accountPreferencesSchema,
  type AccountDeleteResult,
} from '@/shared/schemas'
import { userRowToProfile } from '../db/data'
import { deleteUserAccount, getUserById, updateUserPreferences } from '../db/users'
import { clearSessionCookies, csrfProtect, requireSession } from '../auth/session'
import type { AppContext } from '../env'
import { ApiHttpError, errorJson, okJson, parseJsonBody } from '../http'

export const accountRoutes = new Hono<AppContext>()

accountRoutes.patch('/preferences', requireSession, csrfProtect, async (c) => {
  const user = c.get('user')
  const prefs = await parseJsonBody(c, accountPreferencesSchema)
  const updated = await updateUserPreferences(c.env.DB, user.id, prefs)
  if (!updated) return errorJson(c, 404, API_ERROR_CODES.NOT_FOUND, 'Account not found.')
  return okJson(c, { user: userRowToProfile(updated) })
})

accountRoutes.post('/delete', requireSession, csrfProtect, async (c) => {
  await parseJsonBody(c, accountDeleteSchema)

  const session = c.get('session')
  const now = new Date()
  const reauthMs = session.reauthAt ? Date.parse(session.reauthAt) : Number.NaN
  const reauthFresh =
    Number.isFinite(reauthMs) && reauthMs <= now.getTime() && now.getTime() - reauthMs <= REAUTH_WINDOW_MS
  if (!reauthFresh) {
    throw new ApiHttpError(
      403,
      API_ERROR_CODES.REAUTH_REQUIRED,
      'Re-authenticate with Google within 5 minutes before deleting your account.',
      { window_ms: REAUTH_WINDOW_MS },
    )
  }

  const userRow = await getUserById(c.env.DB, c.get('user').id)
  if (!userRow || userRow.deleted_at) {
    return errorJson(c, 404, API_ERROR_CODES.NOT_FOUND, 'Account not found.')
  }

  const result: AccountDeleteResult = {
    deleted: true,
    ...(await deleteUserAccount(c.env.DB, userRow, now)),
  }
  clearSessionCookies(c)
  const oauthCookie = getCookie(c, OAUTH_COOKIE_NAME)
  if (oauthCookie !== undefined) {
    c.header('Set-Cookie', `${OAUTH_COOKIE_NAME}=; Path=/api/auth; Max-Age=0; HttpOnly; Secure; SameSite=Lax`, {
      append: true,
    })
  }
  return okJson(c, result)
})
