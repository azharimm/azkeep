import { Link, createFileRoute } from '@tanstack/react-router'
import {
  Ban,
  CheckCircle2,
  Clock,
  Info,
  Lock,
  LogIn,
  ShieldCheck,
  TriangleAlert,
  WifiOff,
} from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { BrandLockup } from '@/client/components/brand'
import { GoogleButton } from '@/client/components/google-button'
import { LanguageSwitch, ThemeToggle } from '@/client/components/toggles'
import { readStoredProfile } from '@/client/lib/active-user'
import { ApiClient } from '@/client/lib/api'
import { en } from '@/client/lib/i18n'
import { listRecoveryDrafts } from '@/client/lib/idb'
import { formatNoteTimestamp, findPendingDrafts } from '@/client/lib/notes-view'
import { usePreferences } from '@/client/lib/preferences'
import type { RecoveryDraft, UserProfile } from '@/shared/schemas'

type AuthErrorCode = 'cancelled' | 'invalid' | 'unavailable' | 'account_unavailable'

interface AuthSearch {
  error?: AuthErrorCode
  reauth?: boolean
  signedout?: boolean
  localonly?: boolean
}

const AUTH_ERROR_CODES: readonly AuthErrorCode[] = [
  'cancelled',
  'invalid',
  'unavailable',
  'account_unavailable',
]

function parseFlag(value: unknown): true | undefined {
  // TanStack's default search parser turns `?reauth=1` into the number 1.
  return value === '1' || value === 1 || value === true || value === 'true' ? true : undefined
}

export const Route = createFileRoute('/auth')({
  validateSearch: (search: Record<string, unknown>): AuthSearch => {
    const rawError = typeof search.error === 'string' ? search.error : undefined
    const error = AUTH_ERROR_CODES.find((code) => code === rawError)
    return {
      error,
      reauth: parseFlag(search.reauth),
      signedout: parseFlag(search.signedout),
      localonly: parseFlag(search.localonly),
    }
  },
  head: () => ({
    meta: [{ title: `${en['auth.eyebrow']} — ${en['app.name']}` }],
  }),
  component: AuthPage,
})

function AuthPage() {
  const { t, locale } = usePreferences()
  const search = Route.useSearch()
  const [checking, setChecking] = useState(false)
  const [online, setOnline] = useState(true)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [drafts, setDrafts] = useState<RecoveryDraft[]>([])

  useEffect(() => {
    const api = new ApiClient()
    let cancelled = false
    const stored = readStoredProfile()
    setProfile(stored)
    const isNavigatorOnline = typeof navigator === 'undefined' || navigator.onLine !== false
    setOnline(isNavigatorOnline)

    if (stored) {
      void listRecoveryDrafts(stored.id)
        .then((all) => {
          if (!cancelled) setDrafts(findPendingDrafts(all))
        })
        .catch(() => {
          if (!cancelled) setDrafts([])
        })
    }

    const hasExplicitState = Boolean(search.error || search.reauth || search.signedout)
    if (isNavigatorOnline && !hasExplicitState) {
      setChecking(true)
      void api.getMe().then((result) => {
        if (cancelled) return
        if (result.ok) {
          window.location.replace('/notes')
          return
        }
        setChecking(false)
      })
    }

    const handleOnline = () => setOnline(true)
    const handleOffline = () => setOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      cancelled = true
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [search.error, search.reauth, search.signedout, search.localonly])

  const sortedDrafts = useMemo(() => findPendingDrafts(drafts), [drafts])

  let content: ReactNode

  if (search.signedout) {
    content = (
      <section className="card pad stack auth-card" aria-labelledby="auth-heading">
        <div className="state" style={{ padding: 'var(--s4) var(--s2)' }}>
          <span className="big" aria-hidden="true">
            <CheckCircle2 className="ic" />
          </span>
          <h1 id="auth-heading" style={{ fontSize: 'var(--fs-2xl)' }}>
            {search.localonly ? t('auth.signedOutLocalTitle') : t('auth.signedOutTitle')}
          </h1>
          <p className="muted">
            {search.localonly ? t('auth.signedOutLocalBody') : t('auth.signedOutBody')}
          </p>
          <div className="google-row" style={{ marginTop: 'var(--s2)' }}>
            <GoogleButton href="/api/auth/google" label={t('auth.googleCta')} />
            <Link to="/" className="btn lg">
              {t('auth.backHome')}
            </Link>
          </div>
        </div>
      </section>
    )
  } else if (search.error) {
    const meta = {
      cancelled: {
        icon: Ban,
        title: 'auth.cancelledTitle',
        body: 'auth.cancelledBody',
      },
      invalid: {
        icon: TriangleAlert,
        title: 'auth.invalidTitle',
        body: 'auth.invalidBody',
      },
      unavailable: {
        icon: TriangleAlert,
        title: 'auth.unavailableTitle',
        body: 'auth.unavailableBody',
      },
      account_unavailable: {
        icon: Ban,
        title: 'auth.accountUnavailableTitle',
        body: 'auth.accountUnavailableBody',
      },
    }[search.error] as {
      icon: typeof Ban
      title: 'auth.cancelledTitle' | 'auth.invalidTitle' | 'auth.unavailableTitle' | 'auth.accountUnavailableTitle'
      body:
        | 'auth.cancelledBody'
        | 'auth.invalidBody'
        | 'auth.unavailableBody'
        | 'auth.accountUnavailableBody'
    }
    const Icon = meta.icon
    content = (
      <section className="card pad stack auth-card" aria-labelledby="auth-heading">
        <div className="state warn" role="alert" style={{ padding: 'var(--s4) var(--s2)' }}>
          <span className="big" aria-hidden="true">
            <Icon className="ic" />
          </span>
          <h1 id="auth-heading" style={{ fontSize: 'var(--fs-2xl)' }}>
            {t(meta.title)}
          </h1>
          <p className="muted">{t(meta.body)}</p>
          <div className="google-row" style={{ marginTop: 'var(--s2)' }}>
            <GoogleButton href="/api/auth/google" label={t('auth.googleCta')} />
            <Link to="/" className="btn lg">
              {t('auth.backHome')}
            </Link>
          </div>
        </div>
      </section>
    )
  } else if (!online) {
    content = (
      <section className="card pad stack auth-card" aria-labelledby="auth-heading">
        <div className="state warn" style={{ padding: 'var(--s4) var(--s2)' }}>
          <span className="big" aria-hidden="true">
            <WifiOff className="ic" />
          </span>
          <h1 id="auth-heading" style={{ fontSize: 'var(--fs-2xl)' }}>
            {t('auth.offlineTitle')}
          </h1>
          <p className="muted">{t('auth.offlineNote')}</p>
          <div className="google-row" style={{ marginTop: 'var(--s2)' }}>
            <GoogleButton
              href="/api/auth/google"
              label={t('auth.googleCta')}
              disabled
              disabledReason={t('auth.firstLoginOnline')}
            />
            {profile ? (
              <Link to="/notes" className="btn lg">
                {t('auth.continueToNotes')}
              </Link>
            ) : (
              <Link to="/" className="btn lg">
                {t('auth.backHome')}
              </Link>
            )}
          </div>
        </div>
      </section>
    )
  } else if (checking) {
    content = (
      <section className="card pad auth-card">
        <div className="state" role="status" aria-live="polite">
          <span className="big" aria-hidden="true">
            <LogIn className="ic" />
          </span>
          <h1 style={{ fontSize: 'var(--fs-2xl)' }}>{t('auth.checkingSession')}</h1>
        </div>
      </section>
    )
  } else if (search.reauth) {
    content = (
      <section className="card pad stack auth-card" aria-labelledby="auth-heading">
        <div className="banner warn" role="alert">
          <Lock className="ic" aria-hidden="true" />
          <div>
            <b>{t('auth.reauthTitle')}</b>
            <span className="muted">{t('auth.reauthBody')}</span>
          </div>
        </div>
        <div>
          <h1 id="auth-heading" style={{ fontSize: 'var(--fs-2xl)', marginBottom: 'var(--s2)' }}>
            {t('auth.title')}
          </h1>
          <p className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
            {t('auth.lead')}
          </p>
        </div>
        {profile ? (
          <p className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
            {t('ws.account')}: <span className="mono">{profile.email}</span>
          </p>
        ) : null}
        <div className="banner info">
          <ShieldCheck className="ic" aria-hidden="true" />
          <div>
            <b>{t('auth.reauthPreservedTitle')}</b>
            <span className="muted">{t('auth.reauthPreservedBody')}</span>
          </div>
        </div>
        {sortedDrafts.length > 0 ? (
          <div className="auth-draft-list">
            <b style={{ fontSize: 'var(--fs-sm)' }}>
              {t('ws.draftsBannerBody', { count: sortedDrafts.length })}
            </b>
            {sortedDrafts.map((draft) => {
              const draftTitle = draft.payload.title.trim() || (draft.note_id ? t('ws.untitled') : t('ws.draftUntitled'))
              return (
                <div className="row" key={`${draft.note_id ?? 'new'}:${draft.operation_id}`}>
                  <span className="thumb" aria-hidden="true">
                    <Clock className="ic" />
                  </span>
                  <div>
                    <b>{draftTitle}</b>
                    <small className="muted" style={{ display: 'block' }}>
                      {formatNoteTimestamp(draft.saved_at, locale, t)}
                    </small>
                  </div>
                  <span className="badge warn">{t('ws.pending')}</span>
                </div>
              )
            })}
          </div>
        ) : (
          <p className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
            {t('ws.sidebarNote')}
          </p>
        )}
        <div className="google-row" style={{ justifyContent: 'flex-start' }}>
          <GoogleButton
            href="/api/auth/google?prompt=select_account"
            label={t('auth.reauthCta')}
          />
          <Link to="/notes" className="btn lg">
            {t('auth.continueToNotes')}
          </Link>
        </div>
        <p className="hint">
          <ShieldCheck
            className="ic sm"
            aria-hidden="true"
            style={{ verticalAlign: '-2px', marginRight: '6px' }}
          />
          {t('auth.googleScope')}
        </p>
      </section>
    )
  } else {
    content = (
      <section className="card pad stack auth-card" aria-labelledby="auth-heading">
        <div style={{ display: 'grid', justifyItems: 'center', textAlign: 'center', gap: 'var(--s3)' }}>
          <span className="eyebrow">{t('auth.eyebrow')}</span>
          <h1 id="auth-heading" style={{ fontSize: 'var(--fs-2xl)' }}>
            {t('auth.title')}
          </h1>
          <p className="muted" style={{ maxWidth: '46ch' }}>
            {t('auth.lead')}
          </p>
          <GoogleButton href="/api/auth/google" label={t('auth.googleCta')} />
          <p className="hint" style={{ maxWidth: '46ch' }}>
            {t('auth.redirectNote')}
          </p>
        </div>
        <div className="banner info">
          <ShieldCheck className="ic" aria-hidden="true" />
          <div>
            <b>{t('auth.googleScope').split(':')[0]}</b>
            <span className="muted">{t('auth.googleScope')}</span>
          </div>
        </div>
        <div className="banner">
          <WifiOff className="ic" aria-hidden="true" />
          <div>
            <b>{t('auth.firstLoginOnline')}</b>
            <span className="muted">{t('hero.offlineNote')}</span>
          </div>
        </div>
        <div className="banner">
          <Info className="ic" aria-hidden="true" />
          <div>
            <b>{t('auth.deviceTitle')}</b>
            <span className="muted">{t('auth.deviceBody')}</span>
          </div>
        </div>
        <div style={{ textAlign: 'center' }}>
          <Link to="/" className="btn ghost">
            {t('auth.backHome')}
          </Link>
        </div>
      </section>
    )
  }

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
            <span className="nav-toggles">
              <ThemeToggle />
              <LanguageSwitch />
            </span>
          </nav>
        </div>
      </header>
      <main id="main" className="wrap auth-wrap">
        {content}
      </main>
    </>
  )
}
