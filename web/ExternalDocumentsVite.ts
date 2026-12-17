/**
 * The Vite plugin behind `virtual:abos-external-documents`: the `.md` files
 * in each folder, compiled at build time as `ExternalModule`s, keyed by the
 * folder's label and then by path relative to the folder. With no folders
 * the module is empty, so the reader shows only `documents/`.
 *
 * Two kinds of folder: one `ABOS_DOCS_DIR` names, read whole (`scope: "all"`),
 * and a repository checkout under `ABOS_REPOS_ROOT` (`reposUnder`), read for
 * its own documents only (`scope: "docs"`): the `.md` files at its root and
 * under any folder called `docs`. Either way dot folders (`.git`, `.kiro`),
 * `node_modules`, symlinks and generated files (a `GENERATED` or "do not
 * edit" note in the first lines) are skipped.
 *
 * Parsing is lenient: these files were not written for this reader, so
 * syntax it does not support (raw HTML, for one) shows as text instead of
 * failing the build.
 *
 * The documents are compiled into the page, so a build with `dir` set puts
 * them in `dist/web`, which the Worker serves: the plugin warns, and such a
 * build is for local reading only, never for deploying.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { basename, delimiter, join, relative, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { Markdown, MarkdownParser } from "effect/ui/html"
import type { Plugin } from "vite"
import { type ExternalModule, titleOf } from "./ExternalDocuments.js"

export const MODULE_ID = "virtual:abos-external-documents"
const RESOLVED_ID = `\0${MODULE_ID}`

/** Read the whole folder, or only a repository's own documents. */
export type Scope = "all" | "docs"

/** `.md` files under `dir`; with `inDocs` false (scope `docs`), only those at the top or under a `docs` folder. */
const markdownFiles = (dir: string, inDocs: boolean, top: boolean): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "node_modules") return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return markdownFiles(path, inDocs || entry.name === "docs", false)
    return entry.isFile() && entry.name.endsWith(".md") && (inDocs || top) ? [path] : []
  })

/** A file that says, near its top, that a tool writes it. */
export const isGenerated = (source: string): boolean => {
  const head = source.split("\n", 8).join("\n")
  return /GENERATED/.test(head) || /do not edit/i.test(head)
}

/** The compiled documents under `dir`, keyed by `/`-separated relative path. */
export const compileFolder = (dir: string, scope: Scope = "all"): Record<string, ExternalModule> =>
  Object.fromEntries(
    markdownFiles(dir, scope === "all", true).toSorted().flatMap((file) => {
      const source = readFileSync(file, "utf8")
      if (isGenerated(source)) return []
      const path = relative(dir, file).split(sep).join("/")
      const { document } = MarkdownParser.parseMarkdownLenient(source, { islands: {} })
      return [[path, { document: Markdown.encodeDocument(document), title: titleOf(document, path) }]]
    })
  )

/** A folder to read, and the label (usually its repository) the reader shows for it. */
export interface Folder {
  readonly label: string
  readonly dir: string
  readonly scope: Scope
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
      return { label: labelOf(at === -1 ? basename(dir) : entry.slice(0, at)), dir, scope: "all" }
    })
  const labels = folders.map((folder) => folder.label)
  const repeated = labels.find((label, i) => label.length === 0 || labels.indexOf(label) !== i)
  if (repeated !== undefined) {
    throw new Error(`ABOS_DOCS_DIR: label "${repeated}" is empty or used twice; write label=path to tell folders apart`)
  }
  return folders
}

/** Where the repository list lives, in a control-tower checkout. */
export const REPOS_FILE = "control-tower/github-config/src/Repos.ts"

/** The repositories `managed` names in control-tower's `Repos.ts`: the one list of them. */
export const managedRepos = async (root: string): Promise<ReadonlyArray<string>> => {
  const file = join(root, REPOS_FILE)
  if (!existsSync(file)) throw new Error(`ABOS_REPOS_ROOT: no ${REPOS_FILE} under ${root}; clone control-tower there`)
  const repos: { readonly managed: ReadonlyArray<{ readonly name: string }> } = await import(pathToFileURL(file).href)
  return repos.managed.map((repo) => repo.name)
}

/**
 * The checkouts under `root`, one folder per repository named as on GitHub,
 * read for their own documents, minus `exclude`. `missing` lists the
 * repositories with no checkout there.
 */
export const reposUnder = (
  root: string,
  names: ReadonlyArray<string>,
  exclude: ReadonlyArray<string>
): { readonly folders: ReadonlyArray<Folder>; readonly missing: ReadonlyArray<string> } => {
  const wanted = names.filter((name) => !exclude.includes(name))
  const present = wanted.filter((name) => existsSync(join(root, name)))
  return {
    folders: present.map((name): Folder => ({ label: labelOf(name), dir: join(root, name), scope: "docs" })),
    missing: wanted.filter((name) => !present.includes(name))
  }
}

/** `ABOS_REPOS_EXCLUDE`: repository names split by commas. */
export const parseExclude = (value: string | undefined): ReadonlyArray<string> =>
  (value ?? "").split(",").map((name) => name.trim()).filter((name) => name.length > 0)

/**
 * Every folder the environment names: `ABOS_REPOS_ROOT`'s checkouts of the
 * repositories in control-tower's list, less `ABOS_REPOS_EXCLUDE`, then
 * `ABOS_DOCS_DIR`'s folders, and the listed repositories with no checkout.
 */
export const foldersFromEnv = async (
  env: Readonly<Record<string, string | undefined>>
): Promise<{ readonly folders: ReadonlyArray<Folder>; readonly missing: ReadonlyArray<string> }> => {
  const root = env["ABOS_REPOS_ROOT"]
  const extra = parseFolders(env["ABOS_DOCS_DIR"])
  if (root === undefined || root === "") return { folders: extra, missing: [] }
  const repos = reposUnder(resolve(root), await managedRepos(resolve(root)), parseExclude(env["ABOS_REPOS_EXCLUDE"]))
  return { folders: [...repos.folders, ...extra], missing: repos.missing }
}

export const externalDocuments = (
  options: { readonly folders: ReadonlyArray<Folder>; readonly missing?: ReadonlyArray<string> }
): Plugin => {
  const { folders, missing = [] } = options
  const labels = folders.map((folder) => folder.label)
  const repeated = labels.find((label, i) => labels.indexOf(label) !== i)
  if (repeated !== undefined) throw new Error(`Two document folders are labelled "${repeated}"; write label=path in ABOS_DOCS_DIR`)
  let building = false
  return {
    name: "abos-external-documents",
    configResolved: (config) => {
      building = config.command === "build"
    },
    buildStart() {
      if (missing.length > 0) this.warn(`no checkout of ${missing.join(", ")} under ABOS_REPOS_ROOT; skipped`)
    },
    resolveId: (id) => (id === MODULE_ID ? RESOLVED_ID : undefined),
    load(id) {
      if (id !== RESOLVED_ID) return undefined
      const compiled = Object.fromEntries(folders.map(({ dir, label, scope }) => {
        const modules = compileFolder(dir, scope)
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
