import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { RecoveryDraft, UserProfile } from '@/shared/schemas'
import {
  ACTIVE_PROFILE_STORAGE_KEY,
  clearStoredProfile,
  readStoredProfile,
  writeStoredProfile,
} from '@/client/lib/active-user'
import {
  clearResolvedConflictIds,
  markConflictResolved,
  readResolvedConflictIds,
  resolvedConflictsKey,
} from '@/client/lib/conflict-resolution'
import { draftJsonText, draftsBackupText } from '@/client/lib/download'

const originalWindow = (globalThis as { window?: unknown }).window
let store: Map<string, string>

function installFakeWindow() {
  store = new Map()
  const fakeWindow = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value))
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
      clear: () => store.clear(),
    },
  }
  ;(globalThis as { window?: unknown }).window = fakeWindow
}

beforeEach(() => {
  installFakeWindow()
})

afterEach(() => {
  ;(globalThis as { window?: unknown }).window = originalWindow
})

const profile: UserProfile = {
  id: crypto.randomUUID(),
  email: 'sova@example.test',
  name: 'Sova',
  avatar_url: null,
  lang: 'id',
  theme: 'dark',
}

describe('active profile pointer (offline cache lookup)', () => {
  test('writes, validates, reads, and clears the stored profile', () => {
    expect(readStoredProfile()).toBeNull()
    expect(ACTIVE_PROFILE_STORAGE_KEY).toBe('azkeep:active_profile')

    writeStoredProfile(profile)
    expect(readStoredProfile()).toEqual(profile)
    expect(JSON.parse(store.get(ACTIVE_PROFILE_STORAGE_KEY) ?? '')).toEqual(profile)

    clearStoredProfile()
    expect(readStoredProfile()).toBeNull()
    expect(store.has(ACTIVE_PROFILE_STORAGE_KEY)).toBe(false)
  })

  test('ignores malformed or schema-invalid stored values', () => {
    store.set(ACTIVE_PROFILE_STORAGE_KEY, '{not json')
    expect(readStoredProfile()).toBeNull()
    store.set(ACTIVE_PROFILE_STORAGE_KEY, JSON.stringify({ ...profile, id: 'not-a-uuid' }))
    expect(readStoredProfile()).toBeNull()
    store.set(ACTIVE_PROFILE_STORAGE_KEY, JSON.stringify({ ...profile, theme: 'neon' }))
    expect(readStoredProfile()).toBeNull()
    store.set(ACTIVE_PROFILE_STORAGE_KEY, JSON.stringify({ ...profile, extra: true }))
    expect(readStoredProfile()).toBeNull()
  })

  test('is a safe no-op without a window (SSR)', () => {
    ;(globalThis as { window?: unknown }).window = undefined
    expect(readStoredProfile()).toBeNull()
    expect(() => writeStoredProfile(profile)).not.toThrow()
    expect(() => clearStoredProfile()).not.toThrow()
  })
})

describe('resolved conflict ids per user', () => {
  test('mark keep-both idempotently and scope by user id', () => {
    const userId = crypto.randomUUID()
    const copyId = crypto.randomUUID()
    expect(readResolvedConflictIds(userId)).toEqual([])
    expect(resolvedConflictsKey(userId)).toBe(`azkeep:resolved_conflicts:${userId}`)

    expect(markConflictResolved(userId, copyId)).toEqual([copyId])
    expect(markConflictResolved(userId, copyId)).toEqual([copyId])
    const second = crypto.randomUUID()
    expect(markConflictResolved(userId, second)).toEqual([copyId, second])
    expect(readResolvedConflictIds(userId)).toEqual([copyId, second])

    const otherUser = crypto.randomUUID()
    expect(readResolvedConflictIds(otherUser)).toEqual([])

    clearResolvedConflictIds(userId)
    expect(readResolvedConflictIds(userId)).toEqual([])
    expect(readResolvedConflictIds(otherUser)).toEqual([])
  })

  test('ignores corrupted storage values', () => {
    const userId = crypto.randomUUID()
    store.set(resolvedConflictsKey(userId), '{bad')
    expect(readResolvedConflictIds(userId)).toEqual([])
    store.set(resolvedConflictsKey(userId), JSON.stringify({ not: 'array' }))
    expect(readResolvedConflictIds(userId)).toEqual([])
    store.set(resolvedConflictsKey(userId), JSON.stringify(['ok', 1, null, 'fine']))
    expect(readResolvedConflictIds(userId)).toEqual(['ok', 'fine'])
  })
})

describe('local recovery draft backups', () => {
  const draft: RecoveryDraft = {
    user_id: crypto.randomUUID(),
    note_id: crypto.randomUUID(),
    base_revision: 3,
    operation_id: crypto.randomUUID(),
    payload: { type: 'text', title: 'Draf', body: 'Isi yang diamankan' },
    saved_at: '2026-12-15T09:00:00.000Z',
  }

  test('draftJsonText is a self-describing recovery backup, not the Phase 3 export envelope', () => {
    const parsed = JSON.parse(draftJsonText(draft, '2026-12-15T10:00:00.000Z'))
    expect(parsed).toEqual({
      kind: 'azkeep-recovery-draft',
      exported_at: '2026-12-15T10:00:00.000Z',
      saved_at: draft.saved_at,
      user_id: draft.user_id,
      note_id: draft.note_id,
      base_revision: 3,
      operation_id: draft.operation_id,
      payload: draft.payload,
    })
    expect(parsed.format).toBeUndefined()
  })

  test('draftsBackupText lists all local drafts with version and timestamp', () => {
    const second: RecoveryDraft = {
      ...draft,
      note_id: null,
      operation_id: crypto.randomUUID(),
      payload: {
        type: 'checklist',
        title: 'Daftar',
        items: [{ id: crypto.randomUUID(), text: 'A', checked: false, order: 0 }],
      },
    }
    const parsed = JSON.parse(draftsBackupText([draft, second], '2026-12-15T10:00:00.000Z'))
    expect(parsed).toMatchObject({
      kind: 'azkeep-recovery-drafts',
      version: 1,
      exported_at: '2026-12-15T10:00:00.000Z',
    })
    expect(parsed.drafts).toHaveLength(2)
    expect(parsed.drafts[1].payload.type).toBe('checklist')
    expect(JSON.parse(draftsBackupText([])).drafts).toEqual([])
  })
})
