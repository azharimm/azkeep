import { runHousekeeping } from './db/housekeeping'
import type { AppEnv } from './env'

/**
 * Daily Cron handler (03:17 UTC, configured in wrangler.jsonc).
 * Phase 1 runs trash/tombstone/session/ledger/rate-limit housekeeping using the
 * server clock and records aggregate counts only (no user content or identifiers).
 */
export async function scheduled(
  controller: ScheduledController,
  env: AppEnv,
  ctx: ExecutionContext,
): Promise<void> {
  if (!env.DB) {
    console.info(JSON.stringify({ event: 'cron.skipped', reason: 'no_database_binding', environment: env.ENVIRONMENT }))
    ctx.waitUntil(Promise.resolve())
    return
  }
  const work = runHousekeeping(env.DB, controller.scheduledTime)
    .then((summary) => {
      console.info(
        JSON.stringify({
          event: 'cron.housekeeping',
          cron: controller.cron,
          environment: env.ENVIRONMENT,
          phase: 1,
          ...summary,
        }),
      )
    })
    .catch(() => {
      console.error(JSON.stringify({ event: 'cron.housekeeping.failed', environment: env.ENVIRONMENT }))
    })
  ctx.waitUntil(work)
  await work
}
