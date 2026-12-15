import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const isBunRuntime = Boolean(process.versions.bun)

export default defineConfig(({ command }) => ({
  server: {
    port: 3000,
  },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    // The Cloudflare Vite plugin's dev transport goes through Miniflare's
    // undici dispatcher, which Bun's fetch() ignores (oven-sh/bun#39247).
    // Under Bun, `vite dev` serves TanStack Start's SSR directly and still uses
    // src/server.ts as the server entry. Builds always use the Cloudflare plugin
    // so the deployable Worker bundle and wrangler.json are produced.
    ...(command === 'build' || !isBunRuntime
      ? [cloudflare({ viteEnvironment: { name: 'ssr' } })]
      : []),
    tailwindcss(),
    tanstackStart({
      router: {
        routesDirectory: 'client/routes',
        generatedRouteTree: 'client/routeTree.gen.ts',
      },
    }),
    viteReact(),
  ],
}))
