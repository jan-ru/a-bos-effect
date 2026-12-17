/**
 * The documents in `documents/`, compiled at build time by the Markdown
 * plugin in `vite.config.ts` (and `vitest.config.ts`), and those in the
 * folders `ABOS_DOCS_DIR` names, compiled by `ExternalDocumentsVite.ts`;
 * decoded once.
 */
import external from "virtual:abos-external-documents"
import { type CompiledModule, combine, fromExternal, fromModules } from "./Documents.js"

export const LIBRARY = combine(
  fromModules(import.meta.glob<CompiledModule>("../documents/*.md", { eager: true })),
  ...Object.entries(external).map(([label, modules]) => fromExternal(label, modules))
)
