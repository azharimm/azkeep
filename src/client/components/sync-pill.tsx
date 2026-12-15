import {
  AlertCircle,
  CircleCheck,
  GitCompare,
  TriangleAlert,
  WifiOff,
} from 'lucide-react'
import { usePreferences } from '@/client/lib/preferences'
import type { UiSyncStatus } from '@/client/lib/status'

export type { UiSyncStatus }

const META: Record<
  UiSyncStatus,
  {
    tone: 'ok' | 'info' | 'warn' | 'danger'
    icon: typeof CircleCheck | null
    key:
      | 'status.synced'
      | 'status.saving'
      | 'status.syncing'
      | 'status.offlineReadOnly'
      | 'status.reauthRequired'
      | 'status.saveFailedDraftSaved'
      | 'status.saveFailed'
      | 'status.conflictSaved'
      | 'status.quotaReached'
      | 'ws.syncErrorTitle'
  }
> = {
  synced: { tone: 'ok', icon: CircleCheck, key: 'status.synced' },
  saving: { tone: 'info', icon: null, key: 'status.saving' },
  syncing: { tone: 'info', icon: null, key: 'status.syncing' },
  offline_read_only: { tone: 'warn', icon: WifiOff, key: 'status.offlineReadOnly' },
  reauth_required: { tone: 'danger', icon: TriangleAlert, key: 'status.reauthRequired' },
  save_failed_draft_saved: {
    tone: 'warn',
    icon: TriangleAlert,
    key: 'status.saveFailedDraftSaved',
  },
  save_failed: { tone: 'danger', icon: TriangleAlert, key: 'status.saveFailed' },
  conflict_saved: { tone: 'warn', icon: GitCompare, key: 'status.conflictSaved' },
  sync_error: { tone: 'danger', icon: TriangleAlert, key: 'ws.syncErrorTitle' },
  quota_reached: { tone: 'danger', icon: AlertCircle, key: 'status.quotaReached' },
}

/** Sync status always pairs an icon (or animated dot) with text, never colour alone. */
export function SyncPill({ status, className }: { status: UiSyncStatus; className?: string }) {
  const { t } = usePreferences()
  const meta = META[status]
  const Icon = meta.icon
  const isBusy = status === 'saving' || status === 'syncing'

  return (
    <span
      className={`sync-pill ${meta.tone}${className ? ` ${className}` : ''}`}
      role="status"
      aria-live="polite"
      aria-label={`${t('ws.syncStatusAria')}: ${t(meta.key)}`}
    >
      {Icon ? (
        <Icon className="ic sm" aria-hidden="true" />
      ) : isBusy ? (
        <span className="pulse" aria-hidden="true" />
      ) : null}
      <span>{t(meta.key)}</span>
    </span>
  )
}
