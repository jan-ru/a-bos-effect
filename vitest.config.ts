import * as MarkdownVite from "effect/ui/html/MarkdownVite"
import { defineConfig } from "vitest/config"
import { Frontmatter } from "./web/Frontmatter.js"

export default defineConfig({
  // The reader's documents, compiled as the page's build compiles them.
  plugins: [MarkdownVite.markdown({ frontmatter: Frontmatter })],
  test: { include: ["test/**/*.test.ts", "web/**/*.test.ts"] }
})
