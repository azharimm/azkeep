import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { en, id } from '@/client/lib/i18n'

const root = path.resolve(import.meta.dir, '..', '..')

function walk(dir: string, extension: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) files.push(...walk(full, extension))
    else if (full.endsWith(extension)) files.push(full)
  }
  return files
}

const clientFiles = walk(path.join(root, 'src/client'), '.tsx')
const tokensCss = readFileSync(path.join(root, 'src/client/styles/tokens.css'), 'utf8')
const componentsCss = readFileSync(path.join(root, 'src/client/styles/components.css'), 'utf8')
const workspaceCss = readFileSync(path.join(root, 'src/client/styles/workspace.css'), 'utf8')

function tokensOf(block: string): Record<string, string> {
  const tokens: Record<string, string> = {}
  for (const match of block.matchAll(/--([a-z0-9-]+):(#[0-9A-Fa-f]{6})/g)) {
    if (match[1] && match[2]) tokens[match[1]] = match[2]
  }
  return tokens
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
  const [r, g, b] = channels.map((value) =>
    value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  ) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(foreground: string, background: string): number {
  const a = luminance(foreground)
  const b = luminance(background)
  const lighter = Math.max(a, b)
  const darker = Math.min(a, b)
  return (lighter + 0.05) / (darker + 0.05)
}

const darkStart = tokensCss.indexOf('.dark{')
const lightTokens = tokensOf(tokensCss.slice(0, darkStart))
const darkTokens = tokensOf(tokensCss.slice(darkStart))

const TEXT_PAIRS: Array<[string, string]> = [
  ['ink', 'canvas'],
  ['ink', 'card'],
  ['ink-soft', 'canvas'],
  ['ink-soft', 'card'],
  ['ink-soft', 'rail'],
  ['ink-mute', 'canvas'],
  ['ink-mute', 'card'],
  ['ink-mute', 'rail'],
  ['accent', 'canvas'],
  ['accent', 'card'],
  ['accent-ink', 'accent-soft'],
  ['on-accent', 'accent'],
  ['on-danger', 'danger'],
  ['ok', 'ok-soft'],
  ['warn', 'warn-soft'],
  ['danger', 'danger-soft'],
  ['info', 'info-soft'],
  ['ok', 'canvas'],
  ['danger', 'canvas'],
  ['warn', 'canvas'],
  ['info', 'canvas'],
]

describe('F15 i18n audit — no hard-coded user-facing UI copy', () => {
  test('visible JSX attributes do not contain raw English literals', () => {
    const rawAttributes: string[] = []
    const allowed = new Set(['placeholder="DELETE"'])
    for (const file of clientFiles) {
      const content = readFileSync(file, 'utf8')
      for (const match of content.matchAll(/(?:aria-label|title|placeholder|alt)="([^"]*)"/g)) {
        const full = match[0]
        const value = match[1] ?? ''
        if (!/[A-Za-z]/.test(value)) continue
        if (allowed.has(full)) continue
        rawAttributes.push(`${path.relative(root, file)}: ${full}`)
      }
    }
    expect(rawAttributes).toEqual([])
  })

  test('JSX text nodes stay wrapped in translation calls (brand/logo only exception)', () => {
    const offenders: string[] = []
    for (const file of clientFiles) {
      if (file.endsWith('note-card.tsx')) continue // literal checkmark glyph inside a decorative span
      const content = readFileSync(file, 'utf8')
      for (const [index, line] of content.split('\n').entries()) {
        const trimmed = line.trim()
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue
        if (line.includes('import ') || line.includes('Map<') || line.includes('Promise<')) continue
        for (const match of line.matchAll(/>([^<>{}]*[A-Za-z]{2,}[^<>{}]*)</g)) {
          const text = (match[1] ?? '').trim()
          if (!text) continue
          if (['AzKeep', 'EN', 'ID', '404'].includes(text)) continue
          if (file.endsWith('workspace-shell.tsx') && (text === 'Az' || text === 'Keep')) continue
          // Type-level snippets (`& VariantProps`, `(a.saved_at ...`) are not JSX text.
          if (/^[&()[\]<>|]/.test(text) || text.includes('_')) continue
          offenders.push(`${path.relative(root, file)}:${index + 1}: ${text}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  test('all user-facing route titles, PWA status and errors use the shared dictionaries', () => {
    const required = [
      'pwa.updateTitle',
      'pwa.updateBlocked',
      'pwa.updateBlockedOffline',
      'pwa.updateNow',
      'pwa.updateLater',
      'set.pwaInstalled',
      'set.pwaInstallReady',
      'set.pwaInstallButton',
      'set.pwaInstallHint',
      'set.pwaShellHeading',
      'set.pwaShellReady',
      'set.pwaShellDevOnly',
      'set.pwaUpdateNone',
      'set.pwaUpdateWaiting',
      'set.pwaCheckUpdate',
    ]
    for (const key of required) {
      expect(typeof en[key as keyof typeof en]).toBe('string')
      expect(typeof id[key as keyof typeof id]).toBe('string')
    }
    // The Settings copy must no longer claim PWA is "not available yet (Phase 4)".
    expect(en['set.pwaUnavailable']).not.toMatch(/not available yet/i)
    expect(id['set.pwaUnavailable']).not.toMatch(/belum tersedia/i)
    expect(en['set.pwaBody']).toContain('/api/*')
    expect(id['set.pwaBody']).toContain('/api/*')
  })

  test('import JSON errors no longer render a hard-coded English issue message', () => {
    const settings = readFileSync(path.join(root, 'src/client/routes/settings.tsx'), 'utf8')
    expect(settings).toContain("importFailure.kind !== 'json'")
    expect(settings).toContain("t('set.importRoot')")
    const exportImport = readFileSync(path.join(root, 'src/client/lib/export-import.ts'), 'utf8')
    expect(exportImport).toContain("code: 'invalid_json'")
  })
})

describe('F15 accessibility audit — structure, keyboard, motion and contrast', () => {
  test('every top-level route has a skip link and a main landmark target', () => {
    for (const route of ['index.tsx', 'auth.tsx', 'notes.tsx', 'collections.tsx', 'settings.tsx']) {
      const content = readFileSync(path.join(root, 'src/client/routes', route), 'utf8')
      const usesShell = content.includes('<WorkspaceShell') || content.includes('<WorkspaceOfflineScreen')
      expect(usesShell || content.includes('className="skip"')).toBe(true)
    }
    const shell = readFileSync(path.join(root, 'src/client/components/workspace-shell.tsx'), 'utf8')
    expect(shell).toContain('className="skip"')
    expect(shell).toContain('href="#main"')
    const offline = readFileSync(path.join(root, 'src/client/components/workspace-state.tsx'), 'utf8')
    expect(offline).toContain('className="skip"')
    for (const file of clientFiles.filter((f) => f.includes('/routes/'))) {
      const content = readFileSync(file, 'utf8')
      if (content.includes('className="skip"') || content.includes('<WorkspaceShell') || content.includes('<WorkspaceOfflineScreen')) {
        expect(content.includes('id="main"') || file.endsWith('__root.tsx')).toBe(true)
      }
    }
  })

  test('modal implements dialog semantics, Escape close, Tab trap and focus restore', () => {
    const modal = readFileSync(path.join(root, 'src/client/components/modal.tsx'), 'utf8')
    expect(modal).toContain('role="dialog"')
    expect(modal).toContain('aria-modal="true"')
    expect(modal).toContain('aria-labelledby={titleId}')
    expect(modal).toContain("event.key === 'Escape'")
    expect(modal).toContain("event.key !== 'Tab'")
    expect(modal).toContain('previousFocus')
    expect(modal).toContain('tabIndex={-1}')
  })

  test('focus-visible outline, skip-link focus style, reduced motion and theme tokens exist', () => {
    expect(componentsCss).toContain(':focus-visible{outline:2px solid var(--accent)')
    expect(componentsCss).toMatch(/\.skip:focus\{top:12px\}/)
    expect(componentsCss).toContain('@media (prefers-reduced-motion:reduce)')
    expect(componentsCss).toContain('html.rm')
    expect(workspaceCss).toContain('@media (prefers-reduced-motion: reduce)')
    expect(componentsCss).toContain('.btn.danger{--bg:var(--danger);--fg:var(--on-danger)')
    expect(tokensCss).toContain('.dark{')
  })

  test('all text token pairs meet WCAG AA 4.5:1 in both light and dark themes', () => {
    for (const [themeName, tokens] of [
      ['light', lightTokens],
      ['dark', darkTokens],
    ] as const) {
      for (const [fg, bg] of TEXT_PAIRS) {
        const foreground = tokens[fg]
        const background = tokens[bg]
        expect({ theme: themeName, fg, bg, value: Boolean(foreground && background) }).toMatchObject({
          value: true,
        })
        const ratio = contrast(foreground as string, background as string)
        expect(
          ratio,
          `${themeName}: ${fg} (${foreground}) on ${bg} (${background}) = ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  test('interactive controls expose accessible names instead of unlabeled icon buttons', () => {
    const offenders: string[] = []
    for (const file of clientFiles) {
      const content = readFileSync(file, 'utf8')
      // Icon-only buttons: remove self-closing icon tags; anything left (text or `{label}`) gives a name.
      for (const match of content.matchAll(/<button\b([\s\S]*?)>([\s\S]*?)<\/button>/g)) {
        const attrs = match[1] ?? ''
        const body = (match[2] ?? '').replace(/<[A-Za-z][^>]*\/>/g, '').trim()
        const iconOnly = body.length === 0 && !/aria-label|aria-labelledby/.test(attrs)
        if (!iconOnly) continue
        offenders.push(`${path.relative(root, file)}: button without accessible name`)
      }
    }
    expect(offenders).toEqual([])
  })
})
