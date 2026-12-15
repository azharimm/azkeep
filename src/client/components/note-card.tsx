import { Link } from '@tanstack/react-router'
import { Clock, GitCompare, Pin, Archive } from 'lucide-react'
import { memo, type ReactNode } from 'react'
import { usePreferences } from '@/client/lib/preferences'
import { formatNoteTimestamp, isArchived, isConflictCopy } from '@/client/lib/notes-view'
import type { Label, Note, RecoveryDraft } from '@/shared/schemas'

export interface EditorTarget {
  id: string
  conflict?: string
}

/**
 * Cards show at most four CSS lines, so keeping the full body in the DOM only
 * bloats layout at the 2,000-note beta limit (up to ~20 MiB of text nodes).
 * Full content remains untouched in state, search, and the editor.
 */
const CARD_BODY_PREVIEW_CHARS = 400
const CARD_ITEM_PREVIEW_CHARS = 160

function previewText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  return `${value.slice(0, maxChars).trimEnd()}…`
}

function ChecklistPreview({ note }: { note: Extract<Note, { type: 'checklist' }> }) {
  const { t } = usePreferences()
  const visible = [
    ...note.items.filter((item) => !item.checked),
    ...note.items.filter((item) => item.checked),
  ].slice(0, 4)
  const done = note.items.filter((item) => item.checked).length
  const total = note.items.length
  if (total === 0) return null
  return (
    <div className="cl">
      {visible.map((item) => (
        <div className="cl-row" key={item.id}>
          <span className={`cl-box${item.checked ? ' done' : ''}`} aria-hidden="true">
            {item.checked ? '✓' : ''}
          </span>
          <span className={item.checked ? 'cl-done-txt' : undefined}>
            {item.text ? previewText(item.text, CARD_ITEM_PREVIEW_CHARS) : '—'}
          </span>
        </div>
      ))}
      <div className="cl-sep">
        {done > 0
          ? t('ws.completedCount', { done, total })
          : t('ws.itemCount', { count: total })}
      </div>
    </div>
  )
}

export const NoteCard = memo(function NoteCard({
  note,
  labelsById,
  draft = null,
  showArchived = false,
  showConflict = false,
  target,
  headBadge,
  extraBadge,
}: {
  note: Note
  labelsById: ReadonlyMap<string, Label>
  draft?: RecoveryDraft | null
  showArchived?: boolean
  showConflict?: boolean
  target?: EditorTarget
  headBadge?: ReactNode
  extraBadge?: ReactNode
}) {
  const { t, locale } = usePreferences()
  const title = note.title.trim()
  const archived = showArchived && isArchived(note)
  const conflict = showConflict && isConflictCopy(note)
  const labels = note.labelIds
    .map((id) => labelsById.get(id))
    .filter((label): label is Label => Boolean(label))
    .slice(0, 3)
  const updated = formatNoteTimestamp(note.updated_at, locale, t)
  const untitledText = !title && note.type === 'text'
  const linkTarget = target ?? { id: note.id }

  return (
    <Link
      to="/editor/$id"
      params={{ id: linkTarget.id }}
      search={linkTarget.conflict ? { conflict: linkTarget.conflict } : {}}
      className="note-card"
      data-color={note.color}
      data-note-id={note.id}
      data-conflict-copy={conflict ? 'true' : undefined}
    >
      <div className="note-head">
        {title ? (
          <h3>{title}</h3>
        ) : untitledText ? null : (
          <h3 className="muted">{t('ws.untitled')}</h3>
        )}
        {headBadge ?? (note.pinned ? <Pin className="ic sm pin-ic" aria-label={t('editor.pinOn')} /> : null)}
      </div>

      {note.type === 'text' ? (
        note.body.trim() ? (
          <p className={`note-body${untitledText ? ' is-untitled' : ''}`}>
            {previewText(note.body, CARD_BODY_PREVIEW_CHARS)}
          </p>
        ) : !title ? (
          <p className="note-body is-untitled">{t('ws.untitled')}</p>
        ) : null
      ) : (
        <ChecklistPreview note={note} />
      )}

      <div className="note-foot">
        <div className="note-tags">
          {labels.map((label) => (
            <span className="tag-pill" key={label.id}>
              {label.name}
            </span>
          ))}
          {archived ? (
            <span className="badge accent">
              <Archive className="ic sm" aria-hidden="true" />
              {t('ws.archived')}
            </span>
          ) : null}
          {conflict ? (
            <span className="badge warn">
              <GitCompare className="ic sm" aria-hidden="true" />
              {t('ws.conflictCopy')}
            </span>
          ) : null}
          {draft ? (
            <span className="badge warn">
              <Clock className="ic sm" aria-hidden="true" />
              {t('ws.pending')}
            </span>
          ) : null}
          {extraBadge}
        </div>
        {updated ? <span>{updated}</span> : null}
      </div>
    </Link>
  )
})
