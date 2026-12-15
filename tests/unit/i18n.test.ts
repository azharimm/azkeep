import { describe, expect, test } from 'bun:test'
import { detectLocale, dictionaries, en, id, isLocale, translate } from '@/client/lib/i18n'

describe('i18n dictionaries', () => {
  test('English and Indonesian expose exactly the same keys in the same order', () => {
    expect(Object.keys(id)).toEqual(Object.keys(en))
  })

  test('every string is non-empty and placeholders match across languages', () => {
    const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      expect(en[key].trim().length).toBeGreaterThan(0)
      expect(id[key].trim().length).toBeGreaterThan(0)
      expect(placeholders(id[key])).toEqual(placeholders(en[key]))
    }
  })

  test('Indonesian differs from English for representative UI copy', () => {
    expect(en['hero.title']).toBe('Write now, find it later.')
    expect(id['hero.title']).toBe('Tulis sekarang, temukan lagi nanti.')
    expect(id['nav.phaseBadge']).toBe('Phase 3 · Siklus akun & data')
    expect(id['theme.dark']).toBe('Gelap')
  })
})

describe('translate / locale helpers', () => {
  test('translates in the requested locale', () => {
    expect(translate('en', 'theme.light')).toBe('Light')
    expect(translate('id', 'theme.light')).toBe('Terang')
    expect(dictionaries.id['common.close']).toBe('Tutup')
  })

  test('interpolates variables and leaves unknown placeholders intact', () => {
    expect(translate('en', 'palette.selected', { color: 'Sand' })).toBe('Selected colour: Sand')
    expect(translate('id', 'palette.selected', { color: 'Pasir' })).toBe('Warna dipilih: Pasir')
    expect(translate('en', 'palette.selected')).toBe('Selected colour: {color}')
  })

  test('detects Indonesian from language tags and falls back to English', () => {
    expect(detectLocale('id')).toBe('id')
    expect(detectLocale('id-ID')).toBe('id')
    expect(detectLocale('ID')).toBe('id')
    expect(detectLocale('en-US')).toBe('en')
    expect(detectLocale('fr')).toBe('en')
    expect(detectLocale(null)).toBe('en')
    expect(detectLocale(undefined)).toBe('en')
  })

  test('isLocale accepts only supported locales', () => {
    expect(isLocale('en')).toBe(true)
    expect(isLocale('id')).toBe(true)
    expect(isLocale('EN')).toBe(false)
    expect(isLocale('fr')).toBe(false)
    expect(isLocale(null)).toBe(false)
  })
})
