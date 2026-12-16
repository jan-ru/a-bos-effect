/**
 * The documents in `documents/`, compiled at build time by the Markdown
 * plugin in `vite.config.ts` (and `vitest.config.ts`), decoded once.
 */
import { type CompiledModule, fromModules } from "./Documents.js"

export const LIBRARY = fromModules(import.meta.glob<CompiledModule>("../documents/*.md", { eager: true }))
