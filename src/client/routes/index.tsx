import { createFileRoute } from '@tanstack/react-router'
import {
  ArrowRight,
  Check,
  CircleCheck,
  CloudOff,
  Layers,
  Palette,
  Pin,
  ShieldCheck,
  Sparkles,
  WifiOff,
} from 'lucide-react'
import { useState } from 'react'
import { Badge } from '@/client/components/ui/badge'
import { Button } from '@/client/components/ui/button'
import { BrandLockup } from '@/client/components/brand'
import { LanguageSwitch, ThemeToggle } from '@/client/components/toggles'
import { en, type TranslationKey } from '@/client/lib/i18n'
import { usePreferences } from '@/client/lib/preferences'
import { NOTE_COLORS, type NoteColor } from '@/shared/constants'

export const Route = createFileRoute('/')({
  head: () => ({
    meta: [
      { title: en['meta.title'] },
      { name: 'description', content: en['meta.description'] },
      { property: 'og:title', content: en['meta.title'] },
      { property: 'og:description', content: en['meta.description'] },
      { property: 'og:type', content: 'website' },
    ],
  }),
  component: FoundationShell,
})

const PALETTE_LABELS: Record<NoteColor, TranslationKey> = {
  default: 'palette.default',
  sand: 'palette.sand',
  sage: 'palette.sage',
  sky: 'palette.sky',
  lavender: 'palette.lavender',
  rose: 'palette.rose',
}

const FEATURES: ReadonlyArray<{
  icon: typeof Layers
  title: TranslationKey
  body: TranslationKey
}> = [
  { icon: Layers, title: 'features.stackTitle', body: 'features.stackText' },
  { icon: Palette, title: 'features.brandTitle', body: 'features.brandText' },
  { icon: ShieldCheck, title: 'features.contractsTitle', body: 'features.contractsText' },
]

const STATS: ReadonlyArray<{ value: TranslationKey; label: TranslationKey }> = [
  { value: 'stats.colorsValue', label: 'stats.colorsLabel' },
  { value: 'stats.languagesValue', label: 'stats.languagesLabel' },
  { value: 'stats.notesValue', label: 'stats.notesLabel' },
  { value: 'stats.bytesValue', label: 'stats.bytesLabel' },
]

const READY_ITEMS: readonly TranslationKey[] = [
  'foundation.done1',
  'foundation.done2',
  'foundation.done3',
  'foundation.done4',
  'foundation.done5',
  'foundation.done6',
]

const NEXT_ITEMS: readonly TranslationKey[] = [
  'foundation.next1',
  'foundation.next2',
  'foundation.next3',
  'foundation.next4',
]

function FoundationShell() {
  const { t } = usePreferences()
  const [selectedColor, setSelectedColor] = useState<NoteColor>('sand')

  return (
    <>
      <a className="skip" href="#main">
        {t('nav.skip')}
      </a>

      <header className="nav solid">
        <div className="nav-in">
          <a className="brand" href="/" aria-label={t('app.name')}>
            <BrandLockup />
          </a>
          <Badge variant="accent" className="hide-sm">
            {t('nav.phaseBadge')}
          </Badge>
          <nav className="nav-links shell-nav" aria-label={t('nav.overview')}>
            <a className="navlink hide-sm" href="#ringkasan">
              {t('nav.overview')}
            </a>
            <a className="navlink hide-sm" href="#warna">
              {t('nav.palette')}
            </a>
            <a className="navlink hide-sm" href="#berikutnya">
              {t('nav.next')}
            </a>
            <span className="nav-toggles">
              <ThemeToggle />
              <LanguageSwitch />
            </span>
          </nav>
        </div>
      </header>

      <main id="main" className="wrap">
        <section className="hero" id="ringkasan" aria-labelledby="hero-title">
          <div>
            <span className="eyebrow">
              <Sparkles className="ic sm" aria-hidden="true" />
              {t('hero.eyebrow')}
            </span>
            <h1 id="hero-title">{t('hero.title')}</h1>
            <p className="lead">{t('hero.lead')}</p>
            <div className="cta">
              <Button asChild size="lg">
                <a href="#siap">
                  {t('hero.ctaFoundation')}
                  <ArrowRight aria-hidden="true" />
                </a>
              </Button>
              <Button asChild variant="outline" size="lg">
                <a href="#berikutnya">{t('hero.ctaNext')}</a>
              </Button>
            </div>
            <div className="auth-scope">
              <div className="scope-row">
                <ShieldCheck className="ic sm" aria-hidden="true" />
                <span>{t('hero.googleNote')}</span>
              </div>
              <div className="scope-row">
                <WifiOff className="ic sm" aria-hidden="true" />
                <span>{t('hero.offlineNote')}</span>
              </div>
            </div>
          </div>

          <div className="hero-vis" role="img" aria-label={t('hero.visualAria')}>
            <div className="card c1 note-card" data-color="sand">
              <div className="note-head">
                <b>{t('hero.noteTitle')}</b>
                <Pin className="ic sm" aria-hidden="true" />
              </div>
              <div className="cl">
                <div className="cl-row">
                  <span className="cl-box" />
                  <span>{t('hero.item1')}</span>
                </div>
                <div className="cl-row">
                  <span className="cl-box done">
                    <Check className="ic sm" aria-hidden="true" />
                  </span>
                  <span className="cl-done-txt">{t('hero.item2')}</span>
                </div>
              </div>
            </div>
            <div className="card c2 glass">
              <span className="thumb">
                <CloudOff className="ic lg" aria-hidden="true" />
              </span>
              <div>
                <b>{t('hero.offlineTitle')}</b>
                <div className="hint">{t('hero.previewTag')}</div>
              </div>
            </div>
            <div className="card c3">
              <span className="thumb">
                <CircleCheck className="ic lg" aria-hidden="true" />
              </span>
              <div>
                <b>{t('hero.syncedTitle')}</b>
                <div className="hint">{t('hero.previewTag')}</div>
              </div>
            </div>
          </div>
        </section>

        <section className="cols" aria-label={t('features.heading')}>
          {FEATURES.map(({ icon: Icon, title, body }) => (
            <article key={title} className="card pad feat lift">
              <span className="big" aria-hidden="true">
                <Icon className="ic lg" />
              </span>
              <h3>{t(title)}</h3>
              <p className="muted">{t(body)}</p>
            </article>
          ))}
        </section>

        <section className="section" id="warna" aria-labelledby="palette-heading">
          <div className="section-head">
            <span className="eyebrow">{t('palette.eyebrow')}</span>
            <h2 id="palette-heading">{t('palette.heading')}</h2>
            <p>{t('palette.lead')}</p>
          </div>

          <div className="palette-grid">
            <div className="card palette-panel">
              <div className="palette-options" role="group" aria-label={t('palette.eyebrow')}>
                {NOTE_COLORS.map((color) => {
                  const colorLabel = t(PALETTE_LABELS[color])
                  const selected = color === selectedColor
                  return (
                    <button
                      key={color}
                      type="button"
                      className="palette-option"
                      data-c={color}
                      aria-pressed={selected}
                      aria-label={t('palette.selected', { color: colorLabel })}
                      onClick={() => setSelectedColor(color)}
                    >
                      <span className="swatch" data-c={color} aria-hidden="true" />
                      <span>{colorLabel}</span>
                    </button>
                  )
                })}
              </div>
              <p className="hint" aria-live="polite">
                {t('palette.selected', { color: t(PALETTE_LABELS[selectedColor]) })}
              </p>
            </div>

            <article
              className="note-card palette-preview"
              data-color={selectedColor}
              aria-label={t('palette.previewTitle')}
            >
              <div className="note-head">
                <h3>{t('palette.previewTitle')}</h3>
                <Pin className="ic sm" aria-hidden="true" />
              </div>
              <p className="note-body">{t('palette.previewBody')}</p>
              <div className="palette-preview-foot">
                <span className="tag-pill">{t('palette.previewLabel')}</span>
                <span className="mono muted" style={{ fontSize: '11px' }}>
                  {t(PALETTE_LABELS[selectedColor])}
                </span>
              </div>
            </article>
          </div>
        </section>

        <section className="section" id="siap" aria-labelledby="foundation-heading">
          <div className="section-head">
            <span className="eyebrow">{t('foundation.eyebrow')}</span>
            <h2 id="foundation-heading">{t('foundation.heading')}</h2>
            <p>{t('foundation.lead')}</p>
          </div>

          <div className="stats">
            {STATS.map((stat) => (
              <div key={stat.label} className="stat">
                <strong>{t(stat.value)}</strong>
                <span>{t(stat.label)}</span>
              </div>
            ))}
          </div>

          <div className="ready-grid">
            <article className="ready-card">
              <h3>
                <CircleCheck className="ic" aria-hidden="true" />
                {t('foundation.doneTitle')}
                <Badge variant="ok">{t('foundation.doneBadge')}</Badge>
              </h3>
              <ul className="ready-list">
                {READY_ITEMS.map((item) => (
                  <li key={item}>
                    <Check className="ic sm" aria-hidden="true" />
                    <span>{t(item)}</span>
                  </li>
                ))}
              </ul>
            </article>

            <article className="ready-card next-card" id="berikutnya">
              <h3>
                <Sparkles className="ic" aria-hidden="true" />
                {t('foundation.nextTitle')}
                <Badge variant="accent">{t('foundation.nextBadge')}</Badge>
              </h3>
              <ul className="ready-list">
                {NEXT_ITEMS.map((item) => (
                  <li key={item}>
                    <ArrowRight className="ic sm" aria-hidden="true" />
                    <span>{t(item)}</span>
                  </li>
                ))}
              </ul>
            </article>
          </div>
        </section>

        <footer className="foot shell-foot">
          <span>{t('footer.license')}</span>
          <span>{t('footer.note')}</span>
        </footer>
      </main>
    </>
  )
}
