import type { AppEnv } from './env'

/**
 * Daily Cron handler (03:17 UTC, configured in wrangler.jsonc).
 * Phase 0 keeps the trigger wired and observable. Phase 3 adds housekeeping:
 * purge trash older than 30 days, expired sessions, old operation-ledger rows,
 * and accounts past their deletion grace period.
 */
export async function scheduled(
  controller: ScheduledController,
  env: AppEnv,
  ctx: ExecutionContext,
): Promise<void> {
  console.info(
    JSON.stringify({
      event: 'cron.scheduled',
      cron: controller.cron,
      scheduledTime: controller.scheduledTime,
      environment: env.ENVIRONMENT,
      phase: 0,
    }),
  )
  ctx.waitUntil(Promise.resolve())
}
