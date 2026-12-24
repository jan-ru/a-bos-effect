import * as MarkdownVite from "effect/ui/html/MarkdownVite"
import { defineConfig } from "vitest/config"
import { externalDocuments } from "./web/ExternalDocumentsVite.js"
import { Frontmatter } from "./web/Frontmatter.js"

export default defineConfig({
  // The reader's documents, compiled as the page's build compiles them.
  // No external folder, whatever ABOS_DOCS_DIR says: the tests count the samples.
  plugins: [MarkdownVite.markdown({ frontmatter: Frontmatter }), externalDocuments({ folders: [] })],
  test: {
    include: ["test/**/*.test.ts", "web/**/*.test.ts"],
    // Off unless asked for (--coverage.enabled, as metrics.yml does). Every source file counts, loaded by a test or not.
    coverage: {
      provider: "v8",
      include: ["{src,web,worker}/**/*.ts"],
      // Tests are not what is covered, and worker/register.ts is generated text.
      exclude: ["**/*.test.ts", "**/*.d.ts", "worker/register.ts"]
    }
  }
})
