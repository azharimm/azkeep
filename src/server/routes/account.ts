import { Hono } from 'hono'
import { API_ERROR_CODES } from '@/shared/constants'
import { accountPreferencesSchema } from '@/shared/schemas'
import { userRowToProfile } from '../db/data'
import { updateUserPreferences } from '../db/users'
import { csrfProtect, requireSession } from '../auth/session'
import type { AppContext } from '../env'
import { errorJson, okJson, parseJsonBody } from '../http'

export const accountRoutes = new Hono<AppContext>()

accountRoutes.patch('/preferences', requireSession, csrfProtect, async (c) => {
  const user = c.get('user')
  const prefs = await parseJsonBody(c, accountPreferencesSchema)
  const updated = await updateUserPreferences(c.env.DB, user.id, prefs)
  if (!updated) return errorJson(c, 404, API_ERROR_CODES.NOT_FOUND, 'Account not found.')
  return okJson(c, { user: userRowToProfile(updated) })
})
