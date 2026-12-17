/**
 * The governance documents (mission, vision, policies, procedures) as data:
 * Markdown files in `documents/`, each with the front-matter `Frontmatter`
 * describes. The Markdown plugin in `vite.config.ts` compiles each file to its
 * document tree and front-matter at build time, so no parser ships to the
 * browser; `fromModules` decodes them, and `search` filters them.
 *
 * The documents are made-up samples: no client data goes in `documents/`.
 * `fromExternal` adds documents from folders outside the repository
 * (`ExternalDocuments.ts`), which have a title, a type, a label for their
 * folder and a source path, but no owner, version or review date.
 */
import { Schema } from "effect"
import { Markdown } from "effect/ui/html"
import { type ExternalModule, slugOf as externalSlugOf, typeOf } from "./ExternalDocuments.js"
import { Frontmatter, LIBRARY_TYPES, type LibraryType } from "./Frontmatter.js"

/** What the reader knows about a document: its front-matter, or less. */
export interface DocMeta {
  readonly title: string
  readonly type: LibraryType
  readonly owner?: string
  readonly version?: string
  readonly review_date?: string
  /** For an external document, its folder's label (usually its repository). */
  readonly repo?: string
  /** For an external document, `<label>/<path in the folder>`. */
  readonly source?: string
}

export interface Doc {
  /** The file name without `.md`: the document's address, `/documents/<slug>`. */
  readonly slug: string
  readonly meta: DocMeta
  readonly body: Markdown.Document
  /** The body's words, lower-cased, for search. */
  readonly text: string
  /** A made-up sample from `documents/`, which the reader marks as such. */
  readonly sample: boolean
}

/** What the Markdown plugin compiles a `.md` file to. */
export interface CompiledModule {
  readonly default: unknown
  readonly frontmatter: unknown
}

const decodeFrontmatter = Schema.decodeUnknownSync(Frontmatter)

/** Every string under a `value` key in a compiled document: its text. */
const textOf = (node: unknown): Array<string> => {
  if (Array.isArray(node)) return node.flatMap(textOf)
  if (node === null || typeof node !== "object") return []
  return Object.entries(node).flatMap(([key, child]) =>
    key === "value" && typeof child === "string" ? [child] : textOf(child)
  )
}

const slugOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "")

const typeRank = (doc: Doc): number => LIBRARY_TYPES.indexOf(doc.meta.type)

const sorted = (docs: ReadonlyArray<Doc>): ReadonlyArray<Doc> =>
  docs.toSorted((a, b) => typeRank(a) - typeRank(b) || a.meta.title.localeCompare(b.meta.title))

/**
 * The documents from their compiled modules, keyed by path as
 * `import.meta.glob` gives them: by type in `DOCUMENT_TYPES` order, then by
 * title. Throws on a module whose front-matter or tree does not decode,
 * which the build has already checked.
 */
export const fromModules = (modules: Readonly<Record<string, CompiledModule>>): ReadonlyArray<Doc> =>
  sorted(Object.entries(modules)
    .map(([path, module]): Doc => {
      const meta = decodeFrontmatter(module.frontmatter)
      return {
        slug: slugOf(path),
        meta,
        body: Markdown.decodeDocument(module.default),
        text: [meta.title, ...textOf(module.default)].join(" ").toLowerCase(),
        sample: true
      }
    }))

/**
 * The documents from the external folder labelled `label`, keyed by path in
 * that folder, sorted as `fromModules` sorts. The label leads the slug, so
 * two folders' `README.md`s do not collide.
 */
export const fromExternal = (label: string, modules: Readonly<Record<string, ExternalModule>>): ReadonlyArray<Doc> =>
  sorted(Object.entries(modules).map(([path, module]): Doc => ({
    slug: `${label}-${externalSlugOf(path)}`,
    meta: { title: module.title, type: typeOf(path), repo: label, source: `${label}/${path}` },
    body: Markdown.decodeDocument(module.document),
    text: [module.title, label, ...textOf(module.document)].join(" ").toLowerCase(),
    sample: false
  })))

/**
 * Both sets of documents as one library, sorted. A slug already taken (two
 * paths can map to one) gets `-2`, `-3`, … in the order the sets come, so
 * every document opens and the samples keep theirs.
 */
export const combine = (...sets: ReadonlyArray<ReadonlyArray<Doc>>): ReadonlyArray<Doc> => {
  const taken = new Set<string>()
  const unique = (slug: string): string => {
    let candidate = slug
    for (let n = 2; taken.has(candidate); n++) candidate = `${slug}-${n}`
    taken.add(candidate)
    return candidate
  }
  return sorted(sets.flat().map((doc): Doc => ({
    slug: unique(doc.slug),
    meta: doc.meta,
    body: doc.body,
    text: doc.text,
    sample: doc.sample
  })))
}

/**
 * The documents that hold every word of `query`, in any case, in their title,
 * type, owner or body. An empty query keeps them all.
 */
export const search = (docs: ReadonlyArray<Doc>, query: string): ReadonlyArray<Doc> => {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word.length > 0)
  if (words.length === 0) return docs
  return docs.filter((doc) => {
    const haystack = `${doc.text} ${doc.meta.type} ${doc.meta.owner?.toLowerCase() ?? ""}`
    return words.every((word) => haystack.includes(word))
  })
}

/** The documents `filter` keeps: `""` keeps all, `"samples"` the samples, a label that folder's. */
export const inRepo = (docs: ReadonlyArray<Doc>, filter: string): ReadonlyArray<Doc> =>
  filter === "" ? docs : docs.filter((doc) => (filter === "samples" ? doc.sample : doc.meta.repo === filter))

/** The folder labels the documents come from, sorted, for the filter's choices. */
export const reposOf = (docs: ReadonlyArray<Doc>): ReadonlyArray<string> =>
  [...new Set(docs.flatMap((doc) => (doc.meta.repo === undefined ? [] : [doc.meta.repo])))].toSorted()

/** The documents in runs of one type, in the order they come (`LIBRARY_TYPES` order once sorted). */
export const byType = (docs: ReadonlyArray<Doc>): ReadonlyArray<readonly [LibraryType, ReadonlyArray<Doc>]> =>
  LIBRARY_TYPES.flatMap((type) => {
    const ofType = docs.filter((doc) => doc.meta.type === type)
    return ofType.length === 0 ? [] : [[type, ofType] as const]
  })
