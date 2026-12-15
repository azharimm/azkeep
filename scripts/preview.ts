/**
 * Local preview of the built Worker under Bun.
 *
 * `vite preview` with @cloudflare/vite-plugin relies on Miniflare's undici
 * dispatcher, which Bun's fetch() ignores (oven-sh/bun#39247). This script
 * serves dist/client and forwards every other request to the built Worker
 * bundle in dist/server/index.js.
 *
 * Phase 1 routes get a local SQLite-backed D1 binding (`.wrangler/azkeep-preview.sqlite`
 * unless AZKEEP_PREVIEW_DB is set), migrated on startup. OAuth secrets are read
 * from `.dev.vars` / the environment; without them auth endpoints return 503
 * AUTH_NOT_CONFIGURED while the rest of the API remains testable.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { AppEnv } from '../src/server/env'
import { applyMigrations, createBunSqliteD1 } from './bun-d1'

const root = path.resolve(import.meta.dir, '..')
const clientDir = path.join(root, 'dist/client')
const serverEntryPath = path.join(root, 'dist/server/index.js')
const wranglerConfigPath = path.join(root, 'dist/server/wrangler.json')
const port = Number(process.env.PORT ?? 4173)

if (!existsSync(serverEntryPath) || !existsSync(clientDir)) {
  console.error('Missing build output. Run `bun run build` first.')
  process.exit(1)
}

const builtVars = existsSync(wranglerConfigPath)
  ? ((JSON.parse(readFileSync(wranglerConfigPath, 'utf8')) as { vars?: Record<string, string> })
      .vars ?? {})
  : {}

function parseVarsFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {}
  const vars: Record<string, string> = {}
  for (const rawLine of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const index = line.indexOf('=')
    if (index <= 0) continue
    const key = line.slice(0, index).trim()
    let value = line.slice(index + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (key) vars[key] = value
  }
  return vars
}

const fileVars = parseVarsFile(path.join(root, '.dev.vars'))
const pick = (key: string): string | undefined => {
  const processValue = process.env[key]
  if (processValue !== undefined && processValue !== '') return processValue
  const fileValue = fileVars[key]
  if (fileValue !== undefined && fileValue !== '') return fileValue
  return builtVars[key]
}

const dbPath = pick('AZKEEP_PREVIEW_DB') ?? pick('AZKEEP_DEV_DB') ?? path.join(root, '.wrangler', 'azkeep-preview.sqlite')
if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true })
const db = createBunSqliteD1(dbPath)
applyMigrations(db, path.join(root, 'migrations'))

const env = {
  DB: db as unknown as D1Database,
  APP_NAME: pick('APP_NAME') ?? 'AzKeep',
  APP_URL: pick('APP_URL') ?? `http://localhost:${port}`,
  ENVIRONMENT: pick('ENVIRONMENT') ?? 'production',
  ...(pick('GOOGLE_CLIENT_ID') ? { GOOGLE_CLIENT_ID: pick('GOOGLE_CLIENT_ID') } : {}),
  ...(pick('GOOGLE_CLIENT_SECRET') ? { GOOGLE_CLIENT_SECRET: pick('GOOGLE_CLIENT_SECRET') } : {}),
  ...(pick('AUTH_COOKIE_SECRET') ? { AUTH_COOKIE_SECRET: pick('AUTH_COOKIE_SECRET') } : {}),
  ...(pick('OIDC_ISSUER') ? { OIDC_ISSUER: pick('OIDC_ISSUER') } : {}),
  ...(pick('OIDC_AUTH_ENDPOINT') ? { OIDC_AUTH_ENDPOINT: pick('OIDC_AUTH_ENDPOINT') } : {}),
  ...(pick('OIDC_TOKEN_ENDPOINT') ? { OIDC_TOKEN_ENDPOINT: pick('OIDC_TOKEN_ENDPOINT') } : {}),
  ...(pick('OIDC_JWKS_ENDPOINT') ? { OIDC_JWKS_ENDPOINT: pick('OIDC_JWKS_ENDPOINT') } : {}),
} as unknown as AppEnv

const workerModule = (await import(serverEntryPath)) as {
  default: {
    fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response>
  }
}
const worker = workerModule.default

const executionContext = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function resolveStaticFile(pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  const candidate = path.resolve(clientDir, `.${decoded}`)
  if (!candidate.startsWith(clientDir + path.sep)) return null
  if (!existsSync(candidate) || !statSync(candidate).isFile()) return null
  return candidate
}

function staticResponse(filePath: string, method: string): Response {
  const extension = path.extname(filePath)
  const headers: Record<string, string> = {
    'Content-Type': MIME_TYPES[extension] ?? 'application/octet-stream',
    'Cache-Control': 'public, max-age=3600',
  }
  if (method === 'HEAD') {
    headers['Content-Length'] = String(statSync(filePath).size)
    return new Response(null, { headers })
  }
  return new Response(Bun.file(filePath), { headers })
}

const server = Bun.serve({
  port,
  hostname: '127.0.0.1',
  async fetch(request) {
    const url = new URL(request.url)
    if (request.method === 'GET' || request.method === 'HEAD') {
      const filePath = resolveStaticFile(url.pathname)
      if (filePath) return staticResponse(filePath, request.method)
    }
    return worker.fetch(request, env, executionContext)
  },
})

console.log(`AzKeep built preview on http://127.0.0.1:${server.port}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.stop(true)
    db.close()
    process.exit(0)
  })
}
