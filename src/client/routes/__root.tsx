import { HeadContent, Link, Scripts, createRootRoute } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import globalsCss from '@/client/styles/globals.css?url'
import { PwaProvider } from '@/client/components/pwa'
import { usePreferences, PreferencesProvider } from '@/client/lib/preferences'
import { createThemeInitScript } from '@/client/lib/theme'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'color-scheme', content: 'light dark' },
      { name: 'application-name', content: 'AzKeep' },
      { name: 'apple-mobile-web-app-title', content: 'AzKeep' },
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'theme-color', content: '#FAF9F5', media: '(prefers-color-scheme: light)' },
      { name: 'theme-color', content: '#111214', media: '(prefers-color-scheme: dark)' },
    ],
    links: [
      { rel: 'stylesheet', href: globalsCss },
      { rel: 'manifest', href: '/manifest.webmanifest' },
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
      { rel: 'icon', type: 'image/png', href: '/icons/icon-192.png', sizes: '192x192' },
      { rel: 'apple-touch-icon', href: '/icons/apple-touch-icon.png', sizes: '180x180' },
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
          <PwaProvider>
            <div className="bgfx" aria-hidden="true">
              <i />
            </div>
            {children}
          </PwaProvider>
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
