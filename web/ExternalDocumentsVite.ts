/**
 * The Vite plugin behind `virtual:abos-external-documents`: every `.md` file
 * under each folder (skipping dot folders and `node_modules`), compiled at
 * build time as `ExternalModule`s, keyed by the folder's label and then by
 * path relative to the folder. With no folders the module is empty, so the
 * reader shows only `documents/`.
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
import { basename, delimiter, join, relative, resolve, sep } from "node:path"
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

/** A folder to read, and the label (usually its repository) the reader shows for it. */
export interface Folder {
  readonly label: string
  readonly dir: string
}

const labelOf = (text: string): string => text.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")

/**
 * The folders `ABOS_DOCS_DIR` names: entries separated by the platform's
 * path delimiter (`:`, or `;` on Windows), each `label=path` or a bare path
 * labelled by its last folder name. Throws when two entries share a label.
 */
export const parseFolders = (value: string | undefined, separator: string = delimiter): ReadonlyArray<Folder> => {
  const folders = (value ?? "").split(separator).map((entry) => entry.trim()).filter((entry) => entry.length > 0)
    .map((entry): Folder => {
      const at = entry.indexOf("=")
      const dir = resolve(at === -1 ? entry : entry.slice(at + 1))
      return { label: labelOf(at === -1 ? basename(dir) : entry.slice(0, at)), dir }
    })
  const labels = folders.map((folder) => folder.label)
  const repeated = labels.find((label, i) => label.length === 0 || labels.indexOf(label) !== i)
  if (repeated !== undefined) {
    throw new Error(`ABOS_DOCS_DIR: label "${repeated}" is empty or used twice; write label=path to tell folders apart`)
  }
  return folders
}

export const externalDocuments = (options: { readonly folders: ReadonlyArray<Folder> }): Plugin => {
  const { folders } = options
  let building = false
  return {
    name: "abos-external-documents",
    configResolved: (config) => {
      building = config.command === "build"
    },
    resolveId: (id) => (id === MODULE_ID ? RESOLVED_ID : undefined),
    load(id) {
      if (id !== RESOLVED_ID) return undefined
      const compiled = Object.fromEntries(folders.map(({ dir, label }) => {
        const modules = compileFolder(dir)
        for (const path of Object.keys(modules)) this.addWatchFile(join(dir, path))
        if (building) {
          this.warn(`${Object.keys(modules).length} documents from ${dir} are in this build: read it locally, do not deploy it`)
        }
        return [label, modules]
      }))
      return `export default ${JSON.stringify(compiled)}\n`
    }
  }
}
