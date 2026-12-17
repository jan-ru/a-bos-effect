import * as MarkdownVite from "effect/ui/html/MarkdownVite"
import { defineConfig } from "vitest/config"
import { externalDocuments } from "./web/ExternalDocumentsVite.js"
import { Frontmatter } from "./web/Frontmatter.js"

export default defineConfig({
  // The reader's documents, compiled as the page's build compiles them.
  // No external folder, whatever ABOS_DOCS_DIR says: the tests count the samples.
  plugins: [MarkdownVite.markdown({ frontmatter: Frontmatter }), externalDocuments({ folders: [] })],
  test: { include: ["test/**/*.test.ts", "web/**/*.test.ts"] }
})
