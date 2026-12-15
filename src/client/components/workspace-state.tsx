import { Link } from '@tanstack/react-router'
import { RefreshCw, WifiOff } from 'lucide-react'
import { BrandLockup } from '@/client/components/brand'
import { LanguageSwitch, ThemeToggle } from '@/client/components/toggles'
import { usePreferences } from '@/client/lib/preferences'
import type { WorkspaceValue } from '@/client/lib/workspace'

/** Honest offline empty-state shared by the workspace routes (no shell: nothing readable). */
export function WorkspaceOfflineScreen({ workspace }: { workspace: WorkspaceValue }) {
  const { t } = usePreferences()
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
      <main id="main" className="wrap auth-wrap offline-no-cache">
        <section className="card pad auth-card">
          <div className="state warn">
            <span className="big" aria-hidden="true">
              <WifiOff className="ic" />
            </span>
            <h1 style={{ fontSize: 'var(--fs-2xl)' }}>{t('ws.offlineNoCacheTitle')}</h1>
            <p className="muted">{t('ws.offlineNoCacheBody')}</p>
            <div className="google-row" style={{ marginTop: 'var(--s2)' }}>
              <button
                type="button"
                className="btn primary"
                onClick={() => void workspace.reconnect()}
                disabled={!workspace.navigatorOnline}
                title={!workspace.navigatorOnline ? t('auth.offlineNote') : undefined}
              >
                <RefreshCw className="ic sm" aria-hidden="true" />
                {t('common.retry')}
              </button>
              <Link to="/auth" className="btn">
                {t('nav.signIn')}
              </Link>
              <Link to="/" className="btn ghost">
                {t('auth.backHome')}
              </Link>
            </div>
          </div>
        </section>
      </main>
    </>
  )
}

/** Loading placeholder shown inside the workspace shell while the cache hydrates. */
export function WorkspaceLoadingPanel() {
  const { t } = usePreferences()
  return (
    <>
      <div className="topbar">
        <span className="sk" style={{ width: '180px', height: '34px', borderRadius: '12px' }} />
        <span className="sp" />
      </div>
      <p className="sr" role="status" aria-live="polite">
        {t('common.loading')}
      </p>
      <div className="card pad" aria-busy="true" style={{ display: 'grid', gap: '12px' }}>
        <span className="sk" style={{ width: '40%', height: '18px' }} />
        <span className="sk" style={{ width: '100%', height: '14px' }} />
        <span className="sk" style={{ width: '86%', height: '14px' }} />
        <span className="sk" style={{ width: '64%', height: '14px' }} />
      </div>
    </>
  )
}
