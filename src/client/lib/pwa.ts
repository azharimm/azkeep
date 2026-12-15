/**
 * PWA support helpers (Phase 4).
 *
 * Safety model for service worker updates:
 * - a new worker installs and waits; it is never activated automatically while
 *   the page has unsaved editor work or any recovery draft in IndexedDB;
 * - the update banner explains why it is paused and never reloads the tab;
 * - only an explicit user action, after a fresh IndexedDB draft scan and dirty
 *   editor check, sends SKIP_WAITING and then reloads once on controllerchange.
 */
import type { SyncStatus } from '@/shared/constants'

export const SW_URL = '/sw.js'
export const SW_SCOPE = '/'
export const OFFLINE_URL = '/offline.html'

export type UpdateBlockReason = 'offline' | 'editor_dirty' | 'recovery_draft'

export interface UpdateSafetyInput {
  online: boolean
  editorDirty: boolean
  recoveryDraftCount: number
}

export interface UpdateSafety {
  safe: boolean
  reasons: UpdateBlockReason[]
}

/** Editor statuses that mean there is uncommitted text or an unresolved failed save. */
export function isEditorWorkUncommitted(status: SyncStatus | 'idle' | undefined): boolean {
  return status === 'saving' || status === 'save_failed' || status === 'save_failed_draft_saved'
}

/** Pure decision used by the banner UI, the apply handler, and unit tests. */
export function evaluateUpdateSafety(input: UpdateSafetyInput): UpdateSafety {
  const reasons: UpdateBlockReason[] = []
  if (!input.online) reasons.push('offline')
  if (input.editorDirty) reasons.push('editor_dirty')
  if (input.recoveryDraftCount > 0) reasons.push('recovery_draft')
  return { safe: reasons.length === 0, reasons }
}

// ── Work state registry (unsaved editors + drafts) ───────────────────────────

export interface PwaWorkSnapshot {
  editorDirtyCount: number
  recoveryDraftCount: number
}

const dirtyEditors = new Set<string>()
let scannedDraftCount = 0
let workspaceDraftHint = 0
let workSnapshot: PwaWorkSnapshot = { editorDirtyCount: 0, recoveryDraftCount: 0 }
const workListeners = new Set<() => void>()
const rescanListeners = new Set<() => void>()

function computeDraftCount(): number {
  return Math.max(scannedDraftCount, workspaceDraftHint)
}

function emitWork(): void {
  const next: PwaWorkSnapshot = {
    editorDirtyCount: dirtyEditors.size,
    recoveryDraftCount: computeDraftCount(),
  }
  if (
    next.editorDirtyCount === workSnapshot.editorDirtyCount &&
    next.recoveryDraftCount === workSnapshot.recoveryDraftCount
  ) {
    return
  }
  workSnapshot = next
  for (const listener of workListeners) listener()
}

export function subscribePwaWork(listener: () => void): () => void {
  workListeners.add(listener)
  return () => workListeners.delete(listener)
}

export function getPwaWorkSnapshot(): PwaWorkSnapshot {
  return workSnapshot
}

export function setEditorDirty(id: string, dirty: boolean): void {
  const had = dirtyEditors.has(id)
  if (dirty) dirtyEditors.add(id)
  else dirtyEditors.delete(id)
  if (dirty !== had) emitWork()
}

export function setWorkspaceRecoveryDraftHint(count: number): void {
  const next = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  if (next === workspaceDraftHint) return
  workspaceDraftHint = next
  emitWork()
  for (const listener of rescanListeners) listener()
}

export function setScannedRecoveryDraftCount(count: number): void {
  const next = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  if (next === scannedDraftCount) return
  scannedDraftCount = next
  emitWork()
}

export function onRecoveryDraftsMayHaveChanged(listener: () => void): () => void {
  rescanListeners.add(listener)
  return () => rescanListeners.delete(listener)
}

/** Test helper: clears the module-level work registry between tests. */
export function resetPwaWorkForTests(): void {
  dirtyEditors.clear()
  scannedDraftCount = 0
  workspaceDraftHint = 0
  workSnapshot = { editorDirtyCount: 0, recoveryDraftCount: 0 }
  for (const listener of workListeners) listener()
}

// ── Install prompt store (beforeinstallprompt) ───────────────────────────────

export interface PwaInstallState {
  canInstall: boolean
  installed: boolean
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>
}

let deferredInstallPrompt: BeforeInstallPromptEvent | null = null
let installSnapshot: PwaInstallState = { canInstall: false, installed: false }
const installListeners = new Set<() => void>()

function emitInstall(): void {
  const next: PwaInstallState = {
    canInstall: deferredInstallPrompt !== null,
    installed: installSnapshot.installed,
  }
  if (
    next.canInstall === installSnapshot.canInstall &&
    next.installed === installSnapshot.installed
  ) {
    return
  }
  installSnapshot = next
  for (const listener of installListeners) listener()
}

export function subscribePwaInstall(listener: () => void): () => void {
  installListeners.add(listener)
  return () => installListeners.delete(listener)
}

export function getPwaInstallSnapshot(): PwaInstallState {
  return installSnapshot
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const displayMode = window.matchMedia?.('(display-mode: standalone)').matches ?? false
    const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true
    return displayMode || iosStandalone
  } catch {
    return false
  }
}

export function isServiceWorkerSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator
}

/** Captures the browser's deferred install prompt so Settings can offer one honest button. */
export function initPwaInstallCapture(): () => void {
  if (typeof window === 'undefined') return () => undefined
  installSnapshot = { ...installSnapshot, installed: isStandaloneDisplay() }
  emitInstall()

  const handlePrompt = (event: Event) => {
    event.preventDefault()
    deferredInstallPrompt = event as BeforeInstallPromptEvent
    emitInstall()
  }
  const handleInstalled = () => {
    deferredInstallPrompt = null
    installSnapshot = { ...installSnapshot, installed: true }
    emitInstall()
  }

  window.addEventListener('beforeinstallprompt', handlePrompt)
  window.addEventListener('appinstalled', handleInstalled)
  return () => {
    window.removeEventListener('beforeinstallprompt', handlePrompt)
    window.removeEventListener('appinstalled', handleInstalled)
  }
}

export async function promptPwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = deferredInstallPrompt
  if (!event) return 'unavailable'
  deferredInstallPrompt = null
  emitInstall()
  try {
    await event.prompt()
    const choice = await event.userChoice
    return choice.outcome === 'accepted' ? 'accepted' : 'dismissed'
  } catch {
    return 'unavailable'
  }
}

export function resetPwaInstallForTests(): void {
  deferredInstallPrompt = null
  installSnapshot = { canInstall: false, installed: false }
  for (const listener of installListeners) listener()
}
