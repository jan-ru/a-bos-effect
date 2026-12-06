import { DevToolsVite } from "@effect/ui-devtools/node"
import { defineConfig } from "vite"

/**
 * `pnpm build` writes the page to `dist/web`, which `abos serve` serves at `/`.
 * `pnpm dev:web` serves it with reloading and sends `/api` to an `abos serve`
 * on 8787; `changeOrigin` gives the request that server's own Host, which its
 * Host check requires.
 *
 * Under `pnpm dev:web` only, the DevTools plugin adds the inspector overlay to
 * the page and an MCP server at http://127.0.0.1:4774/mcp (see `.mcp.json`).
 * Builds, previews and tests get neither. Both show what the page loaded,
 * which is client data: point `abos serve` at made-up data while using them.
 */
export default defineConfig({
  root: import.meta.dirname,
  plugins: [DevToolsVite.plugin()],
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: { proxy: { "/api": { target: "http://127.0.0.1:8787", changeOrigin: true } } }
})
