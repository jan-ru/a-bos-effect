/**
 * The Vite plugin behind `virtual:abos-external-documents`: every `.md` file
 * under `dir` (skipping dot folders and `node_modules`), compiled at build
 * time as `ExternalModule`s keyed by path relative to `dir`. With no `dir`
 * the module is empty, so the reader shows only `documents/`.
 *
 * Parsing is lenient: these files were not written for this reader, so
 * syntax it does not support (raw HTML, for one) shows as text instead of
 * failing the build.
 *
 * The documents are compiled into the page, so a build with `dir` set puts
 * them in `dist/web`, which the Worker serves: the plugin warns, and such a
 * build is for local reading only, never for deploying.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { Markdown, MarkdownParser } from "effect/ui/html"
import type { Plugin } from "vite"
import { type ExternalModule, titleOf } from "./ExternalDocuments.js"

export const MODULE_ID = "virtual:abos-external-documents"
const RESOLVED_ID = `\0${MODULE_ID}`

const markdownFiles = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "node_modules") return []
    const path = join(dir, entry.name)
    return entry.isDirectory() ? markdownFiles(path) : entry.name.endsWith(".md") ? [path] : []
  })

/** The compiled documents under `dir`, keyed by `/`-separated relative path. */
export const compileFolder = (dir: string): Record<string, ExternalModule> =>
  Object.fromEntries(
    markdownFiles(dir).toSorted().map((file) => {
      const path = relative(dir, file).split(sep).join("/")
      const { document } = MarkdownParser.parseMarkdownLenient(readFileSync(file, "utf8"), { islands: {} })
      return [path, { document: Markdown.encodeDocument(document), title: titleOf(document, path) }]
    })
  )

export const externalDocuments = (options: { readonly dir?: string | undefined }): Plugin => {
  const dir = options.dir === undefined || options.dir === "" ? undefined : resolve(options.dir)
  let building = false
  return {
    name: "abos-external-documents",
    configResolved: (config) => {
      building = config.command === "build"
    },
    resolveId: (id) => (id === MODULE_ID ? RESOLVED_ID : undefined),
    load(id) {
      if (id !== RESOLVED_ID) return undefined
      if (dir === undefined) return "export default {}\n"
      const modules = compileFolder(dir)
      if (building) {
        this.warn(`${Object.keys(modules).length} documents from ${dir} are in this build: read it locally, do not deploy it`)
      }
      for (const path of Object.keys(modules)) this.addWatchFile(join(dir, path))
      return `export default ${JSON.stringify(modules)}\n`
    }
  }
}
