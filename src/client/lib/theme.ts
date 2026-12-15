import {
  DEFAULT_LOCALE,
  DEFAULT_THEME,
  LOCALES,
  STORAGE_PREFIX,
  THEMES,
  type Locale,
  type ThemePreference,
} from '@/shared/constants'

export const THEME_STORAGE_KEY = `${STORAGE_PREFIX}:theme`
export const LOCALE_STORAGE_KEY = `${STORAGE_PREFIX}:lang`

export type ResolvedTheme = 'light' | 'dark'

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value)
}

export function isAppLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value)
}

export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (preference === 'system') return prefersDark ? 'dark' : 'light'
  return preference
}

export function nextThemePreference(current: ThemePreference): ThemePreference {
  const order: readonly ThemePreference[] = ['light', 'dark', 'system']
  const index = order.indexOf(current)
  return order[(index + 1) % order.length] ?? DEFAULT_THEME
}

export function readStoredTheme(): ThemePreference | null {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isThemePreference(value) ? value : null
  } catch {
    return null
  }
}

export function writeStoredTheme(value: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, value)
  } catch {
    // Storage can be blocked (private mode / embedded webview); the in-memory preference still works.
  }
}

export function readStoredLocale(): Locale | null {
  try {
    const value = window.localStorage.getItem(LOCALE_STORAGE_KEY)
    return isAppLocale(value) ? value : null
  } catch {
    return null
  }
}

export function writeStoredLocale(value: Locale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, value)
  } catch {
    // See writeStoredTheme.
  }
}

/** Query-string preferences make the theme/locale shareable, e.g. `/?theme=dark&lang=id`. */
export function readQueryPreferences(search: string): {
  theme: ThemePreference | null
  locale: Locale | null
} {
  const params = new URLSearchParams(search)
  const theme = params.get('theme')
  const lang = params.get('lang')
  return {
    theme: isThemePreference(theme) ? theme : null,
    locale: isAppLocale(lang) ? lang : null,
  }
}

export function applyThemeToDocument(resolved: ResolvedTheme): void {
  const root = document.documentElement
  root.classList.toggle('dark', resolved === 'dark')
  root.style.colorScheme = resolved
  root.dataset.theme = resolved
}

/**
 * Runs in <head> before first paint so returning visitors never see a flash of
 * the wrong theme. Mirrors the keys and validation used by preferences.tsx.
 */
export function createThemeInitScript(): string {
  // Query preferences are persisted before the router hydrates/canonicalizes the URL,
  // so `?lang=id&theme=dark` keeps working on routes with their own search schema.
  return `(function(){try{var d=document.documentElement;var q=new URLSearchParams(location.search);var th=q.get('theme');if(th==='light'||th==='dark'||th==='system'){try{localStorage.setItem(${JSON.stringify(THEME_STORAGE_KEY)},th)}catch(e){}}else{th=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})}if(th!=='light'&&th!=='dark'&&th!=='system'){th='system'}var lg=q.get('lang');if(lg==='en'||lg==='id'){try{localStorage.setItem(${JSON.stringify(LOCALE_STORAGE_KEY)},lg)}catch(e){}}else{lg=localStorage.getItem(${JSON.stringify(LOCALE_STORAGE_KEY)})}if(lg==='en'||lg==='id'){d.lang=lg}var dark=th==='dark'||(th==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);d.classList.toggle('dark',dark);d.style.colorScheme=dark?'dark':'light';d.dataset.theme=th;if(q.get('rm')==='1'){d.classList.add('rm')}}catch(e){}})();`
}

export { DEFAULT_LOCALE, DEFAULT_THEME }
