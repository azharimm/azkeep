import { Hono } from 'hono'
import { API_ERROR_CODES } from '@/shared/constants'
import { noteCreateSchema, noteMutationMetaSchema, noteUpdateSchema, syncQuerySchema, uuidSchema } from '@/shared/schemas'
import { getNoteById } from '../db/data'
import {
  createNote,
  deleteNotePermanently,
  mutateNoteLifecycle,
  updateNote,
  type NotePatchInput,
} from '../db/notes'
import { respondLedgerResult } from '../db/ledger'
import { buildSyncResponse } from '../db/sync'
import { csrfProtect, requireSession } from '../auth/session'
import type { AppContext } from '../env'
import { ApiHttpError, okJson, parseJsonBody, validationError } from '../http'

function requireUuidParam(raw: string, what = 'Note'): string {
  const parsed = uuidSchema.safeParse(raw)
  if (!parsed.success) throw new ApiHttpError(404, API_ERROR_CODES.NOT_FOUND, `${what} not found.`)
  return parsed.data
}

export const notesRoutes = new Hono<AppContext>()

notesRoutes.get('/sync', requireSession, async (c) => {
  const parsed = syncQuerySchema.safeParse(c.req.query())
  if (!parsed.success) {
    throw validationError(
      'Sync query failed validation.',
      parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    )
  }
  const user = c.get('user')
  const response = await buildSyncResponse(c.env.DB, user.id, parsed.data.cursor, parsed.data.limit)
  return okJson(c, response)
})

notesRoutes.post('/', requireSession, csrfProtect, async (c) => {
  const user = c.get('user')
  const input = await parseJsonBody(c, noteCreateSchema)
  const result = await createNote(c.env.DB, user.id, input)
  return respondLedgerResult(c, result, 201)
})

notesRoutes.get('/:id', requireSession, async (c) => {
  const user = c.get('user')
  const noteId = requireUuidParam(c.req.param('id'))
  const note = await getNoteById(c.env.DB, user.id, noteId)
  if (!note) throw new ApiHttpError(404, API_ERROR_CODES.NOT_FOUND, 'Note not found.')
  return okJson(c, { note })
})

notesRoutes.patch('/:id', requireSession, csrfProtect, async (c) => {
  const user = c.get('user')
  const noteId = requireUuidParam(c.req.param('id'))
  const patch = await parseJsonBody(c, noteUpdateSchema)
  const result = await updateNote(c.env.DB, user.id, noteId, patch as NotePatchInput)
  return okJson(c, result.data)
})

for (const action of ['archive', 'unarchive', 'trash', 'restore'] as const) {
  notesRoutes.post(`/:id/${action}`, requireSession, csrfProtect, async (c) => {
    const user = c.get('user')
    const noteId = requireUuidParam(c.req.param('id'))
    const meta = await parseJsonBody(c, noteMutationMetaSchema)
    const result = await mutateNoteLifecycle(c.env.DB, user.id, noteId, action, meta)
    return respondLedgerResult(c, result, 200)
  })
}

notesRoutes.delete('/:id', requireSession, csrfProtect, async (c) => {
  const user = c.get('user')
  const noteId = requireUuidParam(c.req.param('id'))
  const meta = await parseJsonBody(c, noteMutationMetaSchema)
  const result = await deleteNotePermanently(c.env.DB, user.id, noteId, meta)
  return respondLedgerResult(c, result, 200)
})
