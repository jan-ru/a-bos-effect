import { defineConfig } from "vite"

/**
 * `pnpm build` writes the page to `dist/web`, which `abos serve` serves at `/`.
 * `pnpm dev:web` serves it with reloading and sends `/api` to an `abos serve`
 * on 8787; `changeOrigin` gives the request that server's own Host, which its
 * Host check requires.
 */
export default defineConfig({
  root: import.meta.dirname,
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: { proxy: { "/api": { target: "http://127.0.0.1:8787", changeOrigin: true } } }
})
