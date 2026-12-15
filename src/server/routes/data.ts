import { Hono } from 'hono'
import {
  importCommitSchema,
  importPreviewRequestSchema,
} from '@/shared/schemas'
import { csrfProtect, requireSession } from '../auth/session'
import { buildExportEnvelope } from '../db/export'
import { commitImport, previewImport } from '../db/import'
import { respondLedgerResult } from '../db/ledger'
import type { AppContext } from '../env'
import { okJson, parseJsonBody } from '../http'

export const dataRoutes = new Hono<AppContext>()

dataRoutes.get('/export', requireSession, async (c) => {
  const user = c.get('user')
  const exportEnvelope = await buildExportEnvelope(c.env.DB, user.id)
  return okJson(c, { export: exportEnvelope })
})

dataRoutes.post('/import/preview', requireSession, csrfProtect, async (c) => {
  const user = c.get('user')
  const input = await parseJsonBody(c, importPreviewRequestSchema)
  const preview = await previewImport(c.env.DB, user.id, input.payload)
  return okJson(c, preview)
})

dataRoutes.post('/import/commit', requireSession, csrfProtect, async (c) => {
  const user = c.get('user')
  const input = await parseJsonBody(c, importCommitSchema)
  const result = await commitImport(c.env.DB, user.id, input)
  return respondLedgerResult(c, result, 201)
})
