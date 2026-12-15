import { Link, createFileRoute } from '@tanstack/react-router'
import {
  Check,
  CircleCheck,
  CloudOff,
  Eye,
  ListTodo,
  Pin,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  WifiOff,
} from 'lucide-react'
import { useState } from 'react'
import { BrandLockup } from '@/client/components/brand'
import { GoogleButton } from '@/client/components/google-button'
import { LanguageSwitch, ThemeToggle } from '@/client/components/toggles'
import { usePreferences } from '@/client/lib/preferences'
import { en, type TranslationKey } from '@/client/lib/i18n'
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
  component: LandingPage,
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
  icon: typeof ListTodo
  title: TranslationKey
  body: TranslationKey
}> = [
  { icon: ListTodo, title: 'landing.featureWriteTitle', body: 'landing.featureWriteText' },
  { icon: RefreshCw, title: 'landing.featureSyncTitle', body: 'landing.featureSyncText' },
  { icon: ShieldCheck, title: 'landing.featurePrivateTitle', body: 'landing.featurePrivateText' },
]

const FLOW_STEPS: readonly TranslationKey[] = [
  'landing.flow1',
  'landing.flow2',
  'landing.flow3',
]

function LandingPage() {
  const { t } = usePreferences()
  const [selectedColor, setSelectedColor] = useState<NoteColor>('sand')

  return (
    <>
      <a className="skip" href="#main">
        {t('nav.skip')}
      </a>
      <header className="nav solid">
        <div className="nav-in">
          <Link className="brand" to="/" aria-label={t('app.name')}>
            <BrandLockup />
          </Link>
          <nav className="nav-links" aria-label={t('nav.overview')}>
            <a className="navlink hide-sm" href="#fitur">
              {t('landing.featuresEyebrow')}
            </a>
            <a className="navlink hide-sm" href="#alur">
              {t('landing.flowEyebrow')}
            </a>
            <a className="navlink hide-sm" href="#warna">
              {t('nav.palette')}
            </a>
            <span className="nav-toggles">
              <ThemeToggle />
              <LanguageSwitch />
            </span>
            <Link to="/auth" className="btn primary hide-sm" style={{ marginLeft: '6px' }}>
              {t('nav.signIn')}
            </Link>
          </nav>
        </div>
      </header>

      <main id="main" className="wrap">
        <section className="hero" aria-labelledby="hero-title">
          <div>
            <span className="eyebrow">
              <Sparkles className="ic sm" aria-hidden="true" />
              {t('hero.eyebrow')}
            </span>
            <h1 id="hero-title">{t('hero.title')}</h1>
            <p className="lead">{t('hero.lead')}</p>
            <div className="cta">
              <GoogleButton href="/api/auth/google" label={t('landing.ctaSignIn')} />
              <Link to="/notes" className="btn lg">
                <Eye className="ic" aria-hidden="true" />
                {t('hero.ctaNotes')}
              </Link>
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

        <section className="section" id="fitur" aria-labelledby="features-heading">
          <div className="section-head">
            <span className="eyebrow">{t('landing.featuresEyebrow')}</span>
            <h2 id="features-heading">{t('landing.featuresHeading')}</h2>
          </div>
          <div className="cols">
            {FEATURES.map(({ icon: Icon, title, body }) => (
              <article key={title} className="card pad feat lift">
                <span className="big" aria-hidden="true">
                  <Icon className="ic lg" />
                </span>
                <h3>{t(title)}</h3>
                <p className="muted">{t(body)}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="section" id="alur" aria-labelledby="flow-heading">
          <div className="section-head">
            <span className="eyebrow">{t('landing.flowEyebrow')}</span>
            <h2 id="flow-heading">{t('landing.flowHeading')}</h2>
          </div>
          <div className="landing-flow">
            {FLOW_STEPS.map((step, index) => (
              <article className="step" key={step}>
                <span className="num" aria-hidden="true">
                  0{index + 1}
                </span>
                <p>{t(step)}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="section" id="warna" aria-labelledby="palette-heading">
          <div className="section-head">
            <span className="eyebrow">{t('landing.paletteEyebrow')}</span>
            <h2 id="palette-heading">{t('landing.paletteHeading')}</h2>
            <p>{t('landing.paletteLead')}</p>
          </div>
          <div className="palette-grid">
            <div className="card palette-panel">
              <div className="palette-options" role="group" aria-label={t('landing.paletteEyebrow')}>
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

        <section className="band" aria-labelledby="cta-heading">
          <h2 id="cta-heading">{t('landing.ctaHeading')}</h2>
          <p>{t('landing.ctaBody')}</p>
          <div
            style={{
              display: 'flex',
              gap: '12px',
              justifyContent: 'center',
              flexWrap: 'wrap',
              marginTop: 'var(--s4)',
            }}
          >
            <GoogleButton href="/api/auth/google" label={t('landing.ctaSignIn')} />
            <Link to="/notes" className="btn lg">
              <Eye className="ic" aria-hidden="true" />
              {t('landing.openNotes')}
            </Link>
          </div>
        </section>

        <footer className="foot">
          <span>{t('footer.license')}</span>
          <span>{t('footer.note')}</span>
        </footer>
      </main>
    </>
  )
}
