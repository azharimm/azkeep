import type { Locale } from '@/shared/constants'
import { DEFAULT_LOCALE, LOCALES } from '@/shared/constants'
import { en, type TranslationKey } from './en'
import { id } from './id'

export type { TranslationKey }
export type TranslationVars = Record<string, string | number>

export const dictionaries: Record<Locale, Record<TranslationKey, string>> = { en, id }

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value)
}

export function detectLocale(languageTag?: string | null): Locale {
  if (!languageTag) return DEFAULT_LOCALE
  return languageTag.toLowerCase().split('-')[0] === 'id' ? 'id' : 'en'
}

export function translate(locale: Locale, key: TranslationKey, vars?: TranslationVars): string {
  const template = dictionaries[locale][key]
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name]
    return value === undefined ? match : String(value)
  })
}

export { en, id }
