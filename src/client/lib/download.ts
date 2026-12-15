import type { RecoveryDraft } from '@/shared/schemas'

/** Triggers a browser download for JSON text. Safe no-op outside the browser. */
export function downloadJsonText(filename: string, text: string): void {
  if (typeof document === 'undefined') return
  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function downloadJson(filename: string, data: unknown): void {
  downloadJsonText(filename, JSON.stringify(data, null, 2))
}

/** Raw JSON for one recovery draft (used by the editor's Download JSON action). */
export function draftJsonText(draft: RecoveryDraft, exportedAt: string = new Date().toISOString()): string {
  return JSON.stringify(
    {
      kind: 'azkeep-recovery-draft',
      exported_at: exportedAt,
      saved_at: draft.saved_at,
      user_id: draft.user_id,
      note_id: draft.note_id,
      base_revision: draft.base_revision,
      operation_id: draft.operation_id,
      payload: draft.payload,
    },
    null,
    2,
  )
}

/**
 * Local recovery backup of drafts that have not reached the server.
 * This is intentionally not the full `azkeep-export` envelope (Phase 3);
 * it protects unsynced edits before sign-out or when a quota is reached.
 */
export function draftsBackupText(
  drafts: readonly RecoveryDraft[],
  exportedAt: string = new Date().toISOString(),
): string {
  return JSON.stringify(
    {
      kind: 'azkeep-recovery-drafts',
      version: 1,
      exported_at: exportedAt,
      drafts: drafts.map((draft) => ({ ...draft, payload: draft.payload })),
    },
    null,
    2,
  )
}
