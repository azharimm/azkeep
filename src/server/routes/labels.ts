import { Hono } from 'hono'
import { API_ERROR_CODES } from '@/shared/constants'
import { labelCreateSchema, labelDeleteSchema, labelRenameSchema, uuidSchema } from '@/shared/schemas'
import { createLabel, deleteLabel, listUserLabels, renameLabel } from '../db/labels'
import { respondLedgerResult } from '../db/ledger'
import { csrfProtect, requireSession } from '../auth/session'
import type { AppContext } from '../env'
import { ApiHttpError, okJson, parseJsonBody } from '../http'

function requireLabelId(raw: string): string {
  const parsed = uuidSchema.safeParse(raw)
  if (!parsed.success) throw new ApiHttpError(404, API_ERROR_CODES.NOT_FOUND, 'Label not found.')
  return parsed.data
}

export const labelsRoutes = new Hono<AppContext>()

labelsRoutes.get('/', requireSession, async (c) => {
  const user = c.get('user')
  const labels = await listUserLabels(c.env.DB, user.id)
  return okJson(c, { labels })
})

labelsRoutes.post('/', requireSession, csrfProtect, async (c) => {
  const user = c.get('user')
  const input = await parseJsonBody(c, labelCreateSchema)
  const result = await createLabel(c.env.DB, user.id, input)
  return respondLedgerResult(c, result, 201)
})

labelsRoutes.patch('/:id', requireSession, csrfProtect, async (c) => {
  const user = c.get('user')
  const labelId = requireLabelId(c.req.param('id'))
  const input = await parseJsonBody(c, labelRenameSchema)
  const result = await renameLabel(c.env.DB, user.id, labelId, input)
  return respondLedgerResult(c, result, 200)
})

labelsRoutes.delete('/:id', requireSession, csrfProtect, async (c) => {
  const user = c.get('user')
  const labelId = requireLabelId(c.req.param('id'))
  const input = await parseJsonBody(c, labelDeleteSchema)
  const result = await deleteLabel(c.env.DB, user.id, labelId, input)
  return respondLedgerResult(c, result, 200)
})
