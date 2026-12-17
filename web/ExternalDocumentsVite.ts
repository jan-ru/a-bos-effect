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
 * `node_modules`, symlinks and generated files (`GENERATED`, in capitals,
 * or an HTML comment saying "do not edit", in the first lines) are skipped.
 *
 * Parsing is lenient: these files were not written for this reader, so
 * syntax it does not support (raw HTML, for one) shows as text instead of
 * failing the build.
 *
 * The documents would be compiled into the page, and `dist/web` is what the
 * Worker serves, so a build (`vite build`, `pnpm build`) with any folder set
 * fails: external documents are for `pnpm dev:web` only.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { basename, delimiter, join, relative, resolve, sep } from "node:path"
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
  return /\bGENERATED\b/.test(head) || /<!--(?:(?!-->)[\s\S])*do not edit/i.test(head)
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

/**
 * The `name`s in the `managed` array of control-tower's `Repos.ts`, read as
 * text: the file is not run, so its imports, syntax and side effects cannot
 * break or touch this build. Throws when the array is not found.
 */
export const managedRepos = (root: string): ReadonlyArray<string> => {
  const file = join(root, REPOS_FILE)
  if (!existsSync(file)) throw new Error(`ABOS_REPOS_ROOT: no ${REPOS_FILE} under ${root}; clone control-tower there`)
  return managedNames(readFileSync(file, "utf8"), file)
}

/** The `name: "…"` values between `export const managed` and the next top-level `export`. */
export const managedNames = (source: string, file = REPOS_FILE): ReadonlyArray<string> => {
  const start = source.search(/^export const managed\b/m)
  if (start === -1) throw new Error(`${file}: no \`export const managed\` to read the repositories from`)
  const rest = source.slice(start + 1)
  const end = rest.search(/^export /m)
  const block = end === -1 ? rest : rest.slice(0, end)
  return [...block.matchAll(/\bname:\s*"([^"]+)"/g)].map((match) => match[1]!)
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
 * `ABOS_DOCS_DIR`'s folders (less any that is one of those checkouts, read
 * already), and the listed repositories with no checkout.
 */
export const foldersFromEnv = (
  env: Readonly<Record<string, string | undefined>>
): { readonly folders: ReadonlyArray<Folder>; readonly missing: ReadonlyArray<string> } => {
  const root = env["ABOS_REPOS_ROOT"]
  const extra = parseFolders(env["ABOS_DOCS_DIR"])
  if (root === undefined || root === "") return { folders: extra, missing: [] }
  const repos = reposUnder(resolve(root), managedRepos(resolve(root)), parseExclude(env["ABOS_REPOS_EXCLUDE"]))
  const read = new Set(repos.folders.map((folder) => folder.dir))
  return { folders: [...repos.folders, ...extra.filter((folder) => !read.has(folder.dir))], missing: repos.missing }
}

export const externalDocuments = (
  options: { readonly folders: ReadonlyArray<Folder>; readonly missing?: ReadonlyArray<string> }
): Plugin => {
  const { folders, missing = [] } = options
  const labels = folders.map((folder) => folder.label)
  const repeated = labels.find((label, i) => labels.indexOf(label) !== i)
  if (repeated !== undefined) {
    throw new Error(`Two document folders are labelled "${repeated}"; give the ABOS_DOCS_DIR one another name with label=path`)
  }
  return {
    name: "abos-external-documents",
    configResolved: (config) => {
      if (config.command === "build" && folders.length > 0) {
        throw new Error(
          "External documents (ABOS_REPOS_ROOT, ABOS_DOCS_DIR) would be bundled into dist/web, which the Worker serves: " +
            "unset them to build, and read them with pnpm dev:web"
        )
      }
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
        return [label, modules]
      }))
      return `export default ${JSON.stringify(compiled)}\n`
    }
  }
}
