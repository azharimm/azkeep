/**
 * Local preview of the built Worker under Bun.
 *
 * `vite preview` with @cloudflare/vite-plugin relies on Miniflare's undici
 * dispatcher, which Bun's fetch() ignores (oven-sh/bun#39247). This script
 * serves dist/client and forwards every other request to the built Worker
 * bundle in dist/server/index.js.
 *
 * Phase 0 handlers only use env vars; the D1 binding is undefined here. Once
 * Phase 1 adds database-backed routes, test them through `wrangler dev` against
 * `dist/server/wrangler.json`.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type { AppEnv } from '../src/server/env'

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

const env = {
  APP_NAME: builtVars.APP_NAME ?? 'AzKeep',
  APP_URL: builtVars.APP_URL ?? 'http://localhost:3000',
  ENVIRONMENT: builtVars.ENVIRONMENT ?? 'production',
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
    process.exit(0)
  })
}
