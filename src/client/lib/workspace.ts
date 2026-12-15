/**
 * Workspace data hook: resolves the active Google session, hydrates the
 * per-user IndexedDB cache, runs incremental sync, listens for online/offline
 * changes, and falls back to a read-only cached account when offline.
 *
 * Online-first contract: mutations are only allowed while online with a valid
 * session (`canMutate`). Cached notes stay readable offline, and drafts are
 * never discarded by this hook.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { API_ERROR_CODES, CLIENT_ERROR_CODES, type SyncStatus } from '@/shared/constants'
import { quotaFromTotals, type AccountQuota } from '@/shared/quota'
import type { ApiResult, ApiClient, ApiError } from './api'
import { ApiClient as Client, isUnauthorizedResult } from './api'
import { syncUserNotes, loadOfflineCache } from './sync'
import {
  broadcastUserEvent,
  deleteCachedLabel,
  deleteCachedNotes,
  openUserChannel,
  putCachedLabel,
  putCachedNote,
  readUserCache,
  type UserCacheSnapshot,
} from './idb'
import {
  deleteAccountAndClearAccount,
  discardLocalAccount,
  logoutAndClearAccount,
  reconcileAuthenticatedUser,
  watchAuthEventsForUser,
  type LogoutResult,
} from './session'
import {
  clearStoredProfile,
  readStoredProfile,
  writeStoredProfile,
} from './active-user'
import {
  clearResolvedConflictIds,
  markConflictResolved as markStoredConflictResolved,
  readResolvedConflictIds,
} from './conflict-resolution'
import type { AccountDeleteResult, Label, Note, RecoveryDraft, UserProfile } from '@/shared/schemas'

export type WorkspacePhase = 'loading' | 'ready' | 'offline_no_cache' | 'redirect_auth'

export interface WorkspaceState {
  phase: WorkspacePhase
  profile: UserProfile | null
  notes: Note[]
  labels: Label[]
  drafts: RecoveryDraft[]
  quota: AccountQuota | null
  navigatorOnline: boolean
  networkDown: boolean
  syncing: boolean
  syncStatus: SyncStatus
  reauthRequired: boolean
  syncError: ApiError | null
  cacheIncomplete: boolean
}

export interface WorkspaceValue extends WorkspaceState {
  /** True when cached data is readable but all mutations must stay locked. */
  isOffline: boolean
  /** True only while online and with a non-expired session. */
  canMutate: boolean
  quotaReached: boolean
  api: ApiClient
  refreshCache: () => Promise<void>
  syncNow: () => Promise<void>
  reconnect: () => Promise<void>
  createLabel: (name: string) => Promise<ApiResult<{ label: Label }>>
  renameLabel: (labelId: string, name: string) => Promise<ApiResult<{ label: Label }>>
  deleteLabel: (labelId: string) => Promise<ApiResult<{ deleted: true; id: string }>>
  mutateNoteLifecycle: (
    note: Pick<Note, 'id' | 'revision'>,
    action: 'archive' | 'unarchive' | 'trash' | 'restore',
  ) => Promise<ApiResult<{ note: Note }>>
  deleteNotePermanently: (note: Pick<Note, 'id' | 'revision'>) => Promise<ApiResult<{ deleted: true; id: string }>>
  saveProfilePreferences: (prefs: {
    lang?: UserProfile['lang']
    theme?: UserProfile['theme']
  }) => Promise<ApiResult<{ user: UserProfile }>>
  logoutAndClear: () => Promise<LogoutResult>
  /** Explicit local-only logout used offline with an acknowledgment. */
  logoutLocalAndClear: () => Promise<LogoutResult>
  deleteAccountAndClear: () => Promise<ApiResult<AccountDeleteResult>>
  /** Local-only dismissal of a conflict pair ("Keep both"). */
  resolvedConflictIds: string[]
  markConflictResolved: (copyId: string) => void
}

const INITIAL_STATE: WorkspaceState = {
  phase: 'loading',
  profile: null,
  notes: [],
  labels: [],
  drafts: [],
  quota: null,
  navigatorOnline: true,
  networkDown: false,
  syncing: false,
  syncStatus: 'synced',
  reauthRequired: false,
  syncError: null,
  cacheIncomplete: false,
}

function withSnapshot(state: WorkspaceState, snapshot: UserCacheSnapshot): WorkspaceState {
  const quota = snapshot.state
    ? quotaFromTotals(snapshot.state.quota_usage.count, snapshot.state.quota_usage.bytes)
    : state.quota
  return {
    ...state,
    notes: snapshot.notes,
    labels: snapshot.labels,
    drafts: snapshot.drafts,
    quota,
    cacheIncomplete: snapshot.state ? !snapshot.state.is_complete : false,
  }
}

function navigatorIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true
  return navigator.onLine !== false
}

export function useWorkspace(): WorkspaceValue {
  const [state, setState] = useState<WorkspaceState>(INITIAL_STATE)
  const [resolvedConflictIds, setResolvedConflictIds] = useState<string[]>([])
  const api = useMemo<ApiClient>(() => new Client(), [])
  const mountedRef = useRef(false)
  const profileRef = useRef<UserProfile | null>(null)
  const navigatorOnlineRef = useRef(true)

  useEffect(() => {
    profileRef.current = state.profile
  }, [state.profile])

  useEffect(() => {
    setResolvedConflictIds(state.profile ? readResolvedConflictIds(state.profile.id) : [])
  }, [state.profile])

  const refreshCache = useCallback(async (): Promise<void> => {
    const uid = profileRef.current?.id
    if (!uid) return
    try {
      const snapshot = await readUserCache(uid)
      if (!mountedRef.current || profileRef.current?.id !== uid) return
      setState((prev) => (prev.profile?.id === uid ? withSnapshot(prev, snapshot) : prev))
    } catch {
      // IndexedDB unavailable: keep whatever is already in memory.
    }
  }, [])

  const runSync = useCallback(
    async (uid: string): Promise<void> => {
      if (!mountedRef.current || !navigatorOnlineRef.current) return
      setState((prev) =>
        prev.profile && prev.profile.id !== uid
          ? prev
          : { ...prev, syncing: true, syncStatus: 'syncing', syncError: null },
      )
      const result = await syncUserNotes(uid, api)
      if (!mountedRef.current || profileRef.current?.id !== uid) return
      const unchanged = result.status === 'synced' && result.changed === false
      if (unchanged) {
        // Empty delta on a warm cache: avoid re-reading ~20 MiB from IndexedDB
        // and re-rendering every note card at the beta limit.
        setState((prev) => {
          if (!prev.profile || prev.profile.id !== uid) return prev
          return {
            ...prev,
            syncing: false,
            networkDown: false,
            reauthRequired: false,
            syncStatus: 'synced',
            syncError: null,
          }
        })
        return
      }
      const snapshot = await readUserCache(uid).catch(() => null)
      if (!mountedRef.current || profileRef.current?.id !== uid) return
      setState((prev) => {
        if (!prev.profile || prev.profile.id !== uid) return prev
        let next = snapshot ? withSnapshot(prev, snapshot) : prev
        next = { ...next, syncing: false }
        if (result.status === 'synced') {
          next = {
            ...next,
            networkDown: false,
            reauthRequired: false,
            syncStatus: 'synced',
            syncError: null,
          }
        } else if (result.status === 'reauth_required') {
          next = { ...next, reauthRequired: true, syncStatus: 'reauth_required', networkDown: false }
        } else if (result.status === 'offline_read_only') {
          next = { ...next, networkDown: true, syncStatus: 'offline_read_only' }
        } else {
          next = {
            ...next,
            syncStatus: 'synced',
            syncError: result.error ?? { code: API_ERROR_CODES.INTERNAL_ERROR, message: 'Sync failed.' },
          }
        }
        return next
      })
    },
    [api],
  )

  const reconnect = useCallback(async (): Promise<void> => {
    const navOnline = navigatorIsOnline()
    navigatorOnlineRef.current = navOnline
    if (!navOnline) {
      setState((prev) => ({
        ...prev,
        navigatorOnline: false,
        networkDown: false,
        syncing: false,
        ...(prev.phase === 'ready' ? { syncStatus: 'offline_read_only' as SyncStatus } : {}),
      }))
      return
    }
    setState((prev) => ({ ...prev, navigatorOnline: true }))
    const stored = profileRef.current ?? readStoredProfile()
    const me = await api.getMe()
    if (!mountedRef.current) return
    if (me.ok) {
      const user = me.data.user
      if (stored && stored.id !== user.id) {
        try {
          await reconcileAuthenticatedUser(stored.id, user.id)
        } catch {
          // Reconcile is defensive; a failure must not block the valid session.
        }
        clearResolvedConflictIds(stored.id)
      }
      writeStoredProfile(user)
      profileRef.current = user
      if (!stored || stored.id !== user.id) {
        const view = await readUserCache(user.id)
        if (!mountedRef.current) return
        setState((prev) =>
          withSnapshot(
            {
              ...prev,
              phase: 'ready',
              profile: user,
              quota: me.data.quota,
              navigatorOnline: true,
              networkDown: false,
              reauthRequired: false,
              syncError: null,
            },
            view,
          ),
        )
        await runSync(user.id)
        return
      }
      setState((prev) => ({
        ...prev,
        phase: 'ready',
        profile: user,
        quota: prev.quota ?? me.data.quota,
        navigatorOnline: true,
        reauthRequired: false,
        syncError: null,
      }))
      await runSync(user.id)
      return
    }
    if (isUnauthorizedResult(me)) {
      setState((prev) =>
        prev.profile
          ? { ...prev, reauthRequired: true, syncStatus: 'reauth_required', syncing: false }
          : { ...prev, phase: 'redirect_auth', syncing: false },
      )
      return
    }
    if (stored) {
      const view = await loadOfflineCache(stored.id).catch(() => null)
      if (!mountedRef.current) return
      if (view?.hasAnyCache) {
        setState((prev) =>
          withSnapshot(
            {
              ...prev,
              phase: 'ready',
              profile: stored,
              networkDown: true,
              syncing: false,
              syncStatus: 'offline_read_only',
              syncError: me.error,
            },
            view.snapshot,
          ),
        )
        return
      }
      setState((prev) => ({
        ...prev,
        phase: 'offline_no_cache',
        syncing: false,
        networkDown: true,
        syncStatus: 'offline_read_only',
        syncError: me.error,
      }))
      return
    }
    setState((prev) => ({
      ...prev,
      phase: 'offline_no_cache',
      syncing: false,
      networkDown: true,
      syncError: me.error,
    }))
  }, [api, runSync])

  // Initial load: resolve session online, or open the cached account read-only.
  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    const navOnline = navigatorIsOnline()
    navigatorOnlineRef.current = navOnline

    const init = async () => {
      const stored = readStoredProfile()
      if (!navOnline) {
        if (!stored) {
          setState({
            ...INITIAL_STATE,
            phase: 'offline_no_cache',
            navigatorOnline: false,
            syncStatus: 'offline_read_only',
          })
          return
        }
        try {
          const view = await loadOfflineCache(stored.id)
          if (cancelled) return
          if (view.hasAnyCache) {
            profileRef.current = stored
            setState((prev) =>
              withSnapshot(
                {
                  ...prev,
                  phase: 'ready',
                  profile: stored,
                  navigatorOnline: false,
                  networkDown: false,
                  reauthRequired: false,
                  syncStatus: 'offline_read_only',
                },
                view.snapshot,
              ),
            )
          } else {
            setState({
              ...INITIAL_STATE,
              phase: 'offline_no_cache',
              navigatorOnline: false,
              syncStatus: 'offline_read_only',
            })
          }
        } catch {
          if (!cancelled) {
            setState({
              ...INITIAL_STATE,
              phase: 'offline_no_cache',
              navigatorOnline: false,
              syncStatus: 'offline_read_only',
            })
          }
        }
        return
      }

      const me = await api.getMe()
      if (cancelled) return
      if (me.ok) {
        const user = me.data.user
        if (stored && stored.id !== user.id) {
          try {
            await reconcileAuthenticatedUser(stored.id, user.id)
          } catch {
            // See reconnect.
          }
          clearResolvedConflictIds(stored.id)
        }
        writeStoredProfile(user)
        profileRef.current = user
        const snapshot = await readUserCache(user.id).catch(() => null)
        if (cancelled) return
        setState((prev) => {
          const base: WorkspaceState = {
            ...prev,
            phase: 'ready',
            profile: user,
            quota: me.data.quota,
            navigatorOnline: true,
            networkDown: false,
            reauthRequired: false,
            syncError: null,
          }
          return snapshot ? withSnapshot(base, snapshot) : base
        })
        await runSync(user.id)
        return
      }
      if (isUnauthorizedResult(me)) {
        if (stored) {
          const view = await loadOfflineCache(stored.id).catch(() => null)
          if (cancelled) return
          if (view?.hasAnyCache) {
            profileRef.current = stored
            setState((prev) =>
              withSnapshot(
                {
                  ...prev,
                  phase: 'ready',
                  profile: stored,
                  navigatorOnline: true,
                  networkDown: false,
                  reauthRequired: true,
                  syncStatus: 'reauth_required',
                },
                view.snapshot,
              ),
            )
            return
          }
        }
        profileRef.current = null
        setState({
          ...INITIAL_STATE,
          phase: 'redirect_auth',
          navigatorOnline: true,
          syncStatus: 'reauth_required',
        })
        return
      }
      // Network or server failure while online: fall back to the cached account read-only.
      if (stored) {
        const view = await loadOfflineCache(stored.id).catch(() => null)
        if (cancelled) return
        if (view?.hasAnyCache) {
          profileRef.current = stored
          setState((prev) =>
            withSnapshot(
              {
                ...prev,
                phase: 'ready',
                profile: stored,
                navigatorOnline: true,
                networkDown: true,
                reauthRequired: false,
                syncStatus: 'offline_read_only',
                syncError: me.error,
              },
              view.snapshot,
            ),
          )
          return
        }
      }
      setState({
        ...INITIAL_STATE,
        phase: 'offline_no_cache',
        navigatorOnline: navOnline,
        syncError: me.error,
      })
    }

    void init()
    return () => {
      cancelled = true
      mountedRef.current = false
    }
  }, [api, runSync])

  // Browser connectivity events: offline locks mutations; online re-verifies and syncs.
  useEffect(() => {
    const handleOffline = () => {
      navigatorOnlineRef.current = false
      setState((prev) => ({
        ...prev,
        navigatorOnline: false,
        networkDown: false,
        syncing: false,
        ...(prev.phase === 'ready' ? { syncStatus: 'offline_read_only' as SyncStatus } : {}),
      }))
    }
    const handleOnline = () => {
      navigatorOnlineRef.current = true
      setState((prev) => ({ ...prev, navigatorOnline: true }))
      void reconnect()
    }
    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', handleOnline)
    return () => {
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('online', handleOnline)
    }
  }, [reconnect])

  // Multi-tab cache refresh + auth broadcast logout.
  const activeUserId = state.profile?.id ?? null
  useEffect(() => {
    if (!activeUserId) return
    let debounce: ReturnType<typeof setTimeout> | null = null
    const scheduleRefresh = () => {
      if (debounce) clearTimeout(debounce)
      debounce = setTimeout(() => {
        void refreshCache()
      }, 60)
    }
    const channel = openUserChannel(activeUserId, scheduleRefresh)
    const stopAuth = watchAuthEventsForUser(activeUserId, {
      onSignedOut: () => {
        clearStoredProfile()
        clearResolvedConflictIds(activeUserId)
        profileRef.current = null
        setResolvedConflictIds([])
        if (typeof window !== 'undefined') window.location.assign('/auth?signedout=1')
      },
    })
    const handleFocus = () => scheduleRefresh()
    window.addEventListener('focus', handleFocus)
    return () => {
      if (debounce) clearTimeout(debounce)
      channel.close()
      stopAuth()
      window.removeEventListener('focus', handleFocus)
    }
  }, [activeUserId, refreshCache])

  const syncNow = useCallback(async (): Promise<void> => {
    const uid = profileRef.current?.id
    if (!uid) return
    if (!navigatorIsOnline()) {
      navigatorOnlineRef.current = false
      setState((prev) => ({
        ...prev,
        navigatorOnline: false,
        syncing: false,
        syncStatus: 'offline_read_only',
      }))
      return
    }
    navigatorOnlineRef.current = true
    await runSync(uid)
  }, [runSync])

  const createLabel = useCallback(
    async (name: string): Promise<ApiResult<{ label: Label }>> => {
      const trimmed = name.trim()
      const result = await api.createLabel({ operation_id: crypto.randomUUID(), name: trimmed })
      if (result.ok) {
        const uid = profileRef.current?.id
        if (uid) {
          try {
            await putCachedLabel(uid, result.data.label)
            broadcastUserEvent({ type: 'labels_changed', user_id: uid, at: new Date().toISOString() })
          } catch {
            // The server accepted the label; the next sync will restore the cache entry.
          }
          await refreshCache()
        }
      }
      return result
    },
    [api, refreshCache],
  )

  const renameLabel = useCallback(
    async (labelId: string, name: string): Promise<ApiResult<{ label: Label }>> => {
      const result = await api.renameLabel(labelId, {
        operation_id: crypto.randomUUID(),
        name: name.trim(),
      })
      if (result.ok) {
        const uid = profileRef.current?.id
        if (uid) {
          try {
            await putCachedLabel(uid, result.data.label)
            broadcastUserEvent({ type: 'labels_changed', user_id: uid, at: new Date().toISOString() })
          } catch {
            // The server accepted the rename; the next sync repairs the cache.
          }
          await refreshCache()
        }
      }
      return result
    },
    [api, refreshCache],
  )

  const deleteLabel = useCallback(
    async (labelId: string): Promise<ApiResult<{ deleted: true; id: string }>> => {
      const result = await api.deleteLabel(labelId, { operation_id: crypto.randomUUID() })
      if (result.ok) {
        const uid = profileRef.current?.id
        if (uid) {
          try {
            await deleteCachedLabel(uid, labelId)
            broadcastUserEvent({ type: 'labels_changed', user_id: uid, at: new Date().toISOString() })
            broadcastUserEvent({ type: 'notes_changed', user_id: uid, note_ids: [], at: new Date().toISOString() })
          } catch {
            // The server accepted the delete; the next sync repairs the cache.
          }
          await refreshCache()
        }
      }
      return result
    },
    [api, refreshCache],
  )

  const mutateNoteLifecycle = useCallback(
    async (
      note: Pick<Note, 'id' | 'revision'>,
      action: 'archive' | 'unarchive' | 'trash' | 'restore',
    ): Promise<ApiResult<{ note: Note }>> => {
      const result = await api.mutateNoteLifecycle(note.id, action, {
        operation_id: crypto.randomUUID(),
        base_revision: note.revision,
      })
      if (result.ok) {
        const uid = profileRef.current?.id
        if (uid) {
          try {
            await putCachedNote(uid, result.data.note)
            broadcastUserEvent({ type: 'notes_changed', user_id: uid, note_ids: [result.data.note.id], at: new Date().toISOString() })
          } catch {
            // The server accepted the change; the next sync repairs the cache.
          }
          await refreshCache()
        }
      }
      return result
    },
    [api, refreshCache],
  )

  const deleteNotePermanently = useCallback(
    async (note: Pick<Note, 'id' | 'revision'>): Promise<ApiResult<{ deleted: true; id: string }>> => {
      const result = await api.deleteNote(note.id, {
        operation_id: crypto.randomUUID(),
        base_revision: note.revision,
      })
      if (result.ok) {
        const uid = profileRef.current?.id
        if (uid) {
          try {
            await deleteCachedNotes(uid, [note.id])
            broadcastUserEvent({ type: 'notes_changed', user_id: uid, note_ids: [note.id], at: new Date().toISOString() })
          } catch {
            // The server accepted the permanent delete; the next sync repairs the cache.
          }
          await refreshCache()
        }
      }
      return result
    },
    [api, refreshCache],
  )

  const saveProfilePreferences = useCallback(
    async (prefs: {
      lang?: UserProfile['lang']
      theme?: UserProfile['theme']
    }): Promise<ApiResult<{ user: UserProfile }>> => {
      const result = await api.updatePreferences(prefs)
      if (result.ok) {
        const user = result.data.user
        const current = profileRef.current
        if (current && current.id === user.id) {
          writeStoredProfile(user)
          profileRef.current = user
          setState((prev) => (prev.profile?.id === user.id ? { ...prev, profile: user } : prev))
        }
      }
      return result
    },
    [api],
  )

  const resetAfterSignOut = useCallback((userId: string): void => {
    clearStoredProfile()
    clearResolvedConflictIds(userId)
    profileRef.current = null
    setResolvedConflictIds([])
    setState((prev) => ({
      ...INITIAL_STATE,
      navigatorOnline: prev.navigatorOnline,
      phase: 'loading',
    }))
  }, [])

  const logoutAndClear = useCallback(async (): Promise<LogoutResult> => {
    const profile = profileRef.current
    if (!profile) {
      return {
        ok: false,
        error: { code: API_ERROR_CODES.UNAUTHORIZED, message: 'No active session.' },
      }
    }
    if (!navigatorOnlineRef.current) {
      return {
        ok: false,
        error: {
          code: CLIENT_ERROR_CODES.OFFLINE_READ_ONLY,
          message: 'You are offline. Signing out requires revoking the server session.',
        },
      }
    }
    const result = await logoutAndClearAccount(profile.id, api)
    if (!result.ok) return result
    resetAfterSignOut(profile.id)
    return result
  }, [api, resetAfterSignOut])

  const logoutLocalAndClear = useCallback(async (): Promise<LogoutResult> => {
    const profile = profileRef.current
    if (!profile) {
      return {
        ok: false,
        error: { code: API_ERROR_CODES.UNAUTHORIZED, message: 'No active session.' },
      }
    }
    await discardLocalAccount(profile.id)
    resetAfterSignOut(profile.id)
    return { ok: true }
  }, [resetAfterSignOut])

  const deleteAccountAndClear = useCallback(async (): Promise<ApiResult<AccountDeleteResult>> => {
    const profile = profileRef.current
    if (!profile) {
      return {
        ok: false,
        status: 401,
        error: { code: API_ERROR_CODES.UNAUTHORIZED, message: 'No active session.' },
      }
    }
    if (!navigatorOnlineRef.current) {
      return {
        ok: false,
        status: null,
        error: {
          code: CLIENT_ERROR_CODES.OFFLINE_READ_ONLY,
          message: 'You are offline. Deleting the account requires the server.',
        },
      }
    }
    const result = await deleteAccountAndClearAccount(profile.id, api)
    if (!result.ok) return result
    resetAfterSignOut(profile.id)
    return result
  }, [api, resetAfterSignOut])

  const markConflictResolved = useCallback((copyId: string): void => {
    const uid = profileRef.current?.id
    if (!uid) return
    setResolvedConflictIds(markStoredConflictResolved(uid, copyId))
  }, [])

  const isOffline = !state.navigatorOnline || state.networkDown
  const canMutate = state.phase === 'ready' && !isOffline && !state.reauthRequired
  const quotaReached = Boolean(
    state.quota &&
      (state.quota.exceeded ||
        state.quota.notesRemaining === 0 ||
        state.quota.bytesRemaining === 0),
  )

  return {
    ...state,
    isOffline,
    canMutate,
    quotaReached,
    api,
    refreshCache,
    syncNow,
    reconnect,
    createLabel,
    renameLabel,
    deleteLabel,
    mutateNoteLifecycle,
    deleteNotePermanently,
    saveProfilePreferences,
    logoutAndClear,
    logoutLocalAndClear,
    deleteAccountAndClear,
    resolvedConflictIds,
    markConflictResolved,
  }
}
