import { describe, expect, spyOn, test } from 'bun:test'
import { app } from '@/server/index'
import { scheduled } from '@/server/scheduled'
import type { AppEnv } from '@/server/env'

function fakeExecutionContext() {
  const pending: Promise<unknown>[] = []
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      pending.push(promise)
    },
    passThroughOnException() {},
    props: {},
  }
  return { ctx: ctx as unknown as ExecutionContext, pending }
}

describe('Hono API on /api', () => {
  test('GET /api/health returns liveness without caching', async () => {
    const response = await app.request('/api/health')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')

    const body = (await response.json()) as Record<string, unknown>
    expect(body).toMatchObject({ ok: true, service: 'AzKeep', phase: 0 })
    expect(typeof body.time).toBe('string')
    expect(Number.isNaN(Date.parse(String(body.time)))).toBe(false)
  })

  test('unknown /api routes return a JSON 404 with the shared error code', async () => {
    const response = await app.request('/api/not-a-route')
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      ok: false,
      error: { code: 'NOT_FOUND', message: 'API route not found.' },
    })
  })

  test('Hono only responds under the /api base path', async () => {
    const response = await app.request('/health')
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
})

describe('scheduled Cron handler (Phase 0 stub)', () => {
  test('logs the trigger, uses waitUntil, and does no database work', async () => {
    const info = spyOn(console, 'info').mockImplementation(() => {})
    const { ctx, pending } = fakeExecutionContext()

    try {
      await scheduled(
        { cron: '17 3 * * *', scheduledTime: 1_800_000_000_000 } as unknown as ScheduledController,
        { ENVIRONMENT: 'test' } as unknown as AppEnv,
        ctx,
      )
      expect(pending).toHaveLength(1)
      expect(info).toHaveBeenCalledTimes(1)
      const payload = JSON.parse(String(info.mock.calls[0]?.[0]))
      expect(payload).toMatchObject({
        event: 'cron.scheduled',
        cron: '17 3 * * *',
        scheduledTime: 1_800_000_000_000,
        environment: 'test',
        phase: 0,
      })
    } finally {
      info.mockRestore()
    }
  })
})
