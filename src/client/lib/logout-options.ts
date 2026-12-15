/** Pure policy for the logout dialog: what is offered online vs offline. */
export interface LogoutPolicyInput {
  offline: boolean
  pendingCount: number
}

export interface LogoutPolicy {
  /** Syncing first is only real while online and only useful with pending drafts. */
  canSync: boolean
  /** Local JSON copy of pending recovery drafts. */
  canDownload: boolean
  /** Discarding pending drafts requires an explicit checkbox confirmation. */
  requiresDiscardAck: boolean
  /** Offline sign-out cannot revoke the server session and must warn clearly. */
  requiresOfflineAck: boolean
  /** True when the server session is actually revoked by this action. */
  revokesSession: boolean
  /** True when only this device is cleared and the server session stays active. */
  localOnly: boolean
}

export function describeLogoutPolicy({ offline, pendingCount }: LogoutPolicyInput): LogoutPolicy {
  const pending = pendingCount > 0
  if (offline) {
    return {
      canSync: false,
      canDownload: pending,
      requiresDiscardAck: pending,
      requiresOfflineAck: true,
      revokesSession: false,
      localOnly: true,
    }
  }
  return {
    canSync: pending,
    canDownload: pending,
    requiresDiscardAck: pending,
    requiresOfflineAck: false,
    revokesSession: true,
    localOnly: false,
  }
}
