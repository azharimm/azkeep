import { HeadContent, Link, Scripts, createRootRoute } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import globalsCss from '@/client/styles/globals.css?url'
import { usePreferences, PreferencesProvider } from '@/client/lib/preferences'
import { createThemeInitScript } from '@/client/lib/theme'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'color-scheme', content: 'light dark' },
      { name: 'theme-color', content: '#FAF9F5', media: '(prefers-color-scheme: light)' },
      { name: 'theme-color', content: '#111214', media: '(prefers-color-scheme: dark)' },
    ],
    links: [
      { rel: 'stylesheet', href: globalsCss },
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
    ],
  }),
  shellComponent: RootDocument,
  notFoundComponent: NotFoundPage,
})

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: createThemeInitScript() }} />
        <HeadContent />
      </head>
      <body>
        <PreferencesProvider>
          <div className="bgfx" aria-hidden="true">
            <i />
          </div>
          {children}
        </PreferencesProvider>
        <Scripts />
      </body>
    </html>
  )
}

function NotFoundPage() {
  const { t } = usePreferences()
  return (
    <main id="main" className="wrap" style={{ paddingBlock: 'var(--s7)' }}>
      <div className="state card" style={{ marginTop: 'var(--s6)' }}>
        <span className="big" aria-hidden="true">
          <span style={{ font: '800 26px/1 var(--f-mono)' }}>404</span>
        </span>
        <span className="eyebrow">{t('notFound.eyebrow')}</span>
        <h1 style={{ fontSize: 'var(--fs-2xl)' }}>{t('notFound.title')}</h1>
        <p className="muted">{t('notFound.body')}</p>
        <Link to="/" className="btn primary">
          {t('notFound.cta')}
        </Link>
      </div>
    </main>
  )
}
