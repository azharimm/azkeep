import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { Locale, ThemePreference } from '@/shared/constants'
import { translate, type TranslationKey, type TranslationVars } from './i18n'
import {
  applyThemeToDocument,
  nextThemePreference,
  readQueryPreferences,
  readStoredLocale,
  readStoredTheme,
  resolveTheme,
  writeStoredLocale,
  writeStoredTheme,
  type ResolvedTheme,
} from './theme'

interface PreferencesValue {
  theme: ThemePreference
  resolvedTheme: ResolvedTheme
  locale: Locale
  setTheme: (theme: ThemePreference) => void
  cycleTheme: () => void
  setLocale: (locale: Locale) => void
  t: (key: TranslationKey, vars?: TranslationVars) => string
}

const PreferencesContext = createContext<PreferencesValue | null>(null)

const DARK_QUERY = '(prefers-color-scheme: dark)'

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemePreference>('system')
  const [locale, setLocaleState] = useState<Locale>('en')
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>('light')

  const setTheme = useCallback((next: ThemePreference) => {
    setThemeState(next)
    writeStoredTheme(next)
  }, [])

  const cycleTheme = useCallback(() => {
    setThemeState((current) => {
      const next = nextThemePreference(current)
      writeStoredTheme(next)
      return next
    })
  }, [])

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next)
    writeStoredLocale(next)
  }, [])

  // Hydrate preferences once on the client: URL query wins over stored value.
  useEffect(() => {
    const query = readQueryPreferences(window.location.search)
    const initialTheme = query.theme ?? readStoredTheme() ?? 'system'
    const initialLocale = query.locale ?? readStoredLocale() ?? 'en'

    const media = window.matchMedia(DARK_QUERY)
    const resolved = resolveTheme(initialTheme, media.matches)
    setThemeState(initialTheme)
    setLocaleState(initialLocale)
    setResolvedTheme(resolved)
    applyThemeToDocument(resolved)

    if (query.theme) writeStoredTheme(initialTheme)
    if (query.locale) writeStoredLocale(initialLocale)
  }, [])

  // Keep the document in sync whenever the preference or OS colour scheme changes.
  useEffect(() => {
    const media = window.matchMedia(DARK_QUERY)
    const apply = () => {
      const resolved = resolveTheme(theme, media.matches)
      setResolvedTheme(resolved)
      applyThemeToDocument(resolved)
    }
    apply()
    if (theme !== 'system') return
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  const t = useCallback(
    (key: TranslationKey, vars?: TranslationVars) => translate(locale, key, vars),
    [locale],
  )

  const value = useMemo<PreferencesValue>(
    () => ({ theme, resolvedTheme, locale, setTheme, cycleTheme, setLocale, t }),
    [theme, resolvedTheme, locale, setTheme, cycleTheme, setLocale, t],
  )

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>
}

export function usePreferences(): PreferencesValue {
  const value = useContext(PreferencesContext)
  if (!value) throw new Error('usePreferences must be used inside <PreferencesProvider>.')
  return value
}
