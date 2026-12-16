/**
 * The governance documents (mission, vision, policies, procedures) as data:
 * Markdown files in `documents/`, each with the front-matter `Frontmatter`
 * describes. The Markdown plugin in `vite.config.ts` compiles each file to its
 * document tree and front-matter at build time, so no parser ships to the
 * browser; `fromModules` decodes them, and `search` filters them.
 *
 * The documents are made-up samples: no client data goes in `documents/`.
 */
import { Schema } from "effect"
import { Markdown } from "effect/ui/html"
import { DOCUMENT_TYPES, Frontmatter } from "./Frontmatter.js"

export interface Doc {
  /** The file name without `.md`: the document's address, `/documents/<slug>`. */
  readonly slug: string
  readonly meta: Frontmatter
  readonly body: Markdown.Document
  /** The body's words, lower-cased, for search. */
  readonly text: string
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

const typeRank = (doc: Doc): number => DOCUMENT_TYPES.indexOf(doc.meta.type)

/**
 * The documents from their compiled modules, keyed by path as
 * `import.meta.glob` gives them: by type in `DOCUMENT_TYPES` order, then by
 * title. Throws on a module whose front-matter or tree does not decode,
 * which the build has already checked.
 */
export const fromModules = (modules: Readonly<Record<string, CompiledModule>>): ReadonlyArray<Doc> =>
  Object.entries(modules)
    .map(([path, module]): Doc => {
      const meta = decodeFrontmatter(module.frontmatter)
      return {
        slug: slugOf(path),
        meta,
        body: Markdown.decodeDocument(module.default),
        text: [meta.title, ...textOf(module.default)].join(" ").toLowerCase()
      }
    })
    .toSorted((a, b) => typeRank(a) - typeRank(b) || a.meta.title.localeCompare(b.meta.title))

/**
 * The documents that hold every word of `query`, in any case, in their title,
 * type, owner or body. An empty query keeps them all.
 */
export const search = (docs: ReadonlyArray<Doc>, query: string): ReadonlyArray<Doc> => {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word.length > 0)
  if (words.length === 0) return docs
  return docs.filter((doc) => {
    const haystack = `${doc.text} ${doc.meta.type} ${doc.meta.owner.toLowerCase()}`
    return words.every((word) => haystack.includes(word))
  })
}

