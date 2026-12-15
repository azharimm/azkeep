/* AzKeep service worker (Phase 4).
 *
 * Contract:
 * - Precache + runtime-cache ONLY static app shell assets.
 * - NEVER intercept or cache /api/* (notes, auth, export, sync, etc.).
 * - Never cache responses marked Cache-Control: no-store.
 * - Never call skipWaiting() on install. The page asks the user, then checks for
 *   active recovery drafts / unsaved editor edits before reloading. The worker
 *   itself never deletes IndexedDB or drafts.
 */
const SW_VERSION = 'azkeep-sw-v4-1'
const SHELL_CACHE = SW_VERSION + '-shell'
const ASSET_CACHE = SW_VERSION + '-assets'
const OFFLINE_URL = '/offline.html'
const STATIC_PRECACHE = [
  OFFLINE_URL,
  '/manifest.webmanifest',
  '/favicon.svg',
  '/brand/icon.svg',
  '/brand/lockup-light.svg',
  '/brand/lockup-dark.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/fonts/plus-jakarta-sans-latin.woff2',
  '/fonts/plus-jakarta-sans-latin-ext.woff2',
  '/fonts/jetbrains-mono-latin.woff2',
  '/fonts/jetbrains-mono-latin-ext.woff2',
]
const STATIC_PATH_RE = /\.(?:js|css|woff2?|ttf|png|svg|ico|webmanifest|json|txt)$/i
const OLD_CACHE_PREFIXES = ['azkeep-sw-', 'azkeep-shell-', 'azkeep-asset']

function isCacheableResponse(response) {
  if (!response || !response.ok || response.status !== 200) return false
  const cacheControl = response.headers.get('cache-control') || ''
  return !cacheControl.toLowerCase().includes('no-store')
}

async function safePut(cacheName, request, response) {
  if (!isCacheableResponse(response)) return
  try {
    const cache = await caches.open(cacheName)
    await cache.put(request, response.clone())
  } catch (error) {
    // Quota or opaque response: caching is best-effort and must never break the request.
  }
}

async function handleNavigation(request) {
  const cache = await caches.open(SHELL_CACHE)
  try {
    const response = await fetch(request)
    if (isCacheableResponse(response)) {
      const url = new URL(request.url)
      await safePut(SHELL_CACHE, url.origin + url.pathname + url.search, response)
    }
    return response
  } catch (error) {
    const cached = await cache.match(request, { ignoreSearch: true })
    if (cached) return cached
    const offline = await cache.match(OFFLINE_URL)
    if (offline) return offline
    throw error
  }
}

async function handleHashedAsset(request) {
  const cache = await caches.open(ASSET_CACHE)
  const cached = await cache.match(request)
  if (cached) return cached
  const response = await fetch(request)
  await safePut(ASSET_CACHE, request, response)
  return response
}

async function handleStaticAsset(request) {
  const cache = await caches.open(SHELL_CACHE)
  try {
    const response = await fetch(request)
    if (isCacheableResponse(response)) {
      await safePut(SHELL_CACHE, request, response)
    }
    return response
  } catch (error) {
    const cached = await cache.match(request, { ignoreSearch: true })
    if (cached) return cached
    throw error
  }
}

self.addEventListener('install', (event) => {
  // Deliberately NO skipWaiting(): updates wait for the page to verify safety.
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE)
      const absolute = (path) => new URL(path, self.location.origin).toString()
      await cache.addAll(STATIC_PRECACHE.map((path) => new Request(absolute(path), { cache: 'reload' })))
      try {
        const root = await fetch(new Request(absolute('/'), { cache: 'reload' }))
        if (isCacheableResponse(root)) await cache.put('/', root.clone())
      } catch (error) {
        // Installation can still succeed when the root HTML is unavailable;
        // assets are cached during normal online navigation.
      }
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      const stale = keys.filter(
        (key) =>
          OLD_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix)) &&
          key !== SHELL_CACHE &&
          key !== ASSET_CACHE,
      )
      await Promise.all(stale.map((key) => caches.delete(key)))
      if (self.clients && typeof self.clients.claim === 'function') {
        await self.clients.claim()
      }
    })(),
  )
})

self.addEventListener('message', (event) => {
  const data = event.data
  if (!data || typeof data !== 'object') return
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  }
  if (data.type === 'GET_VERSION' && event.source && typeof event.source.postMessage === 'function') {
    event.source.postMessage({ type: 'AZKEEP_SW_VERSION', version: SW_VERSION })
  }
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return

  let url
  try {
    url = new URL(request.url)
  } catch (error) {
    return
  }
  if (url.origin !== self.location.origin) return
  // API responses are private and dynamic: never intercept them, never cache them.
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request))
    return
  }
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(handleHashedAsset(request))
    return
  }
  if (STATIC_PATH_RE.test(url.pathname)) {
    event.respondWith(handleStaticAsset(request))
  }
})
