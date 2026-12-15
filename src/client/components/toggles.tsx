import { Laptop, Moon, Sun } from 'lucide-react'
import { usePreferences } from '@/client/lib/preferences'

/** Cycles Light → Dark → System. The current mode is always in the accessible name. */
export function ThemeToggle() {
  const { theme, cycleTheme, t } = usePreferences()
  const label = `${t('theme.label')}: ${t(`theme.${theme}`)}`

  return (
    <button
      type="button"
      className="tgl"
      data-theme-btn
      data-mode={theme}
      onClick={cycleTheme}
      aria-label={label}
      title={label}
    >
      <span className="tico" aria-hidden="true">
        <Sun className="ic s" />
        <Moon className="ic m" />
        <Laptop className="ic s2" />
      </span>
      <span className="tl hide-sm">{t(`theme.${theme}`)}</span>
    </button>
  )
}

export function LanguageSwitch() {
  const { locale, setLocale, t } = usePreferences()

  return (
    <span className="langsw" role="group" aria-label={t('lang.label')}>
      {(['en', 'id'] as const).map((code) => (
        <button
          key={code}
          type="button"
          data-l={code}
          aria-pressed={locale === code}
          title={code === 'en' ? 'English' : 'Bahasa Indonesia'}
          onClick={() => setLocale(code)}
        >
          {t(`lang.${code}`)}
        </button>
      ))}
    </span>
  )
}
