import { describe, expect, test } from 'bun:test'
import {
  createThemeInitScript,
  isAppLocale,
  isThemePreference,
  LOCALE_STORAGE_KEY,
  nextThemePreference,
  readQueryPreferences,
  resolveTheme,
  THEME_STORAGE_KEY,
} from '@/client/lib/theme'

describe('theme helpers', () => {
  test('resolves system preference from the OS flag', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })

  test('cycles Light → Dark → System → Light', () => {
    expect(nextThemePreference('light')).toBe('dark')
    expect(nextThemePreference('dark')).toBe('system')
    expect(nextThemePreference('system')).toBe('light')
  })

  test('validates stored values strictly', () => {
    expect(isThemePreference('light')).toBe(true)
    expect(isThemePreference('system')).toBe(true)
    expect(isThemePreference('auto')).toBe(false)
    expect(isAppLocale('en')).toBe(true)
    expect(isAppLocale('id')).toBe(true)
    expect(isAppLocale('ID')).toBe(false)
  })

  test('reads valid query preferences and ignores invalid ones', () => {
    expect(readQueryPreferences('?theme=dark&lang=id')).toEqual({ theme: 'dark', locale: 'id' })
    expect(readQueryPreferences('?theme=neon&lang=fr')).toEqual({ theme: null, locale: null })
    expect(readQueryPreferences('')).toEqual({ theme: null, locale: null })
  })

  test('pre-paint script references the shared storage keys and guards errors', () => {
    const script = createThemeInitScript()
    expect(script).toContain(JSON.stringify(THEME_STORAGE_KEY))
    expect(script).toContain(JSON.stringify(LOCALE_STORAGE_KEY))
    expect(script).toContain(`localStorage.setItem(${JSON.stringify(THEME_STORAGE_KEY)},th)`)
    expect(script).toContain(`localStorage.setItem(${JSON.stringify(LOCALE_STORAGE_KEY)},lg)`)
    expect(script).toContain("classList.toggle('dark'")
    expect(script).toContain("matchMedia('(prefers-color-scheme: dark)')")
    expect(script).toContain("q.get('rm')==='1'")
    expect(script.startsWith('(function(){try{')).toBe(true)
    expect(THEME_STORAGE_KEY).toBe('azkeep:theme')
    expect(LOCALE_STORAGE_KEY).toBe('azkeep:lang')
  })
})
