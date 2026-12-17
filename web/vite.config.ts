import { DevToolsVite } from "@effect/ui-devtools/node"
import * as MarkdownVite from "effect/ui/html/MarkdownVite"
import { defineConfig } from "vite"
import { externalDocuments, foldersFromEnv } from "./ExternalDocumentsVite.js"
import { Frontmatter } from "./Frontmatter.js"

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
 *
 * The Markdown plugin compiles `documents/*.md` for the reader, checking each
 * document's front-matter against `Frontmatter`; `vitest.config.ts` uses it too.
 *
 * The reader also lists documents from outside the repository, read where
 * they are (`ExternalDocumentsVite.ts`): with `ABOS_REPOS_ROOT` set to the
 * folder holding the checkouts, every repository in control-tower's list
 * (less `ABOS_REPOS_EXCLUDE`, comma-separated names); and every `.md` file
 * in the folders `ABOS_DOCS_DIR` names, split by `:` (`;` on Windows).
 */
export default defineConfig(async () => ({
  root: import.meta.dirname,
  plugins: [
    DevToolsVite.plugin(),
    MarkdownVite.markdown({ frontmatter: Frontmatter }),
    externalDocuments(await foldersFromEnv(process.env))
  ],
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: { proxy: { "/api": { target: "http://127.0.0.1:8787", changeOrigin: true } } }
}))
