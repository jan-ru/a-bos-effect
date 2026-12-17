/**
 * Documents read from a folder outside this repository, such as a local
 * checkout of finance-tools' `a-bos/`, so the reader shows them without
 * copying them here. They have no front-matter: the plugin in
 * `ExternalDocumentsVite.ts` compiles each `.md` file and this module works
 * out its title from its first `#` heading and its type from where it lives.
 *
 * Pure, so the plugin (in Node) and the page share it.
 */
import type { Markdown } from "effect/ui/html"
import type { LibraryType } from "./Frontmatter.js"

/** What the plugin compiles an external `.md` file to. */
export interface ExternalModule {
  /** The encoded document tree. */
  readonly document: unknown
  readonly title: string
}

const FOLDER_TYPE: Readonly<Record<string, LibraryType>> = {
  adr: "adr",
  process: "process",
  processes: "process",
  policy: "policy",
  policies: "policy",
  procedure: "procedure",
  procedures: "procedure"
}

/** Repository housekeeping, wherever it sits. */
const HOUSEKEEPING = new Set(["security", "contributing", "changelog", "license", "code_of_conduct"])

/**
 * A file's type from its path relative to the folder: `mission.md` and
 * `vision.md` are what they say; housekeeping (`SECURITY.md`, `CHANGELOG.md`
 * and the like, and the folder's own `README.md`) is repository; otherwise
 * the nearest folder named in `FOLDER_TYPE` decides (`docs/adr/…` is an
 * ADR, `docs/adr/README.md` too); anything else is reference.
 */
export const typeOf = (path: string): LibraryType => {
  const parts = path.toLowerCase().split("/")
  const name = parts.at(-1)!.replace(/\.md$/, "")
  if (name === "mission" || name === "vision") return name
  if (HOUSEKEEPING.has(name) || (name === "readme" && parts.length === 1)) return "repository"
  return parts.slice(0, -1).toReversed().map((dir) => FOLDER_TYPE[dir]).find((type) => type !== undefined) ??
    "reference"
}

/**
 * `docs/adr/ADR-0001-X.md` becomes `docs-adr-adr-0001-x`: one URL segment,
 * every character outside `a-z`, `0-9`, `.`, `_` and `-` a `-`, so a space,
 * `#`, `?` or `%` in a file name cannot break the link.
 */
export const slugOf = (path: string): string =>
  path.toLowerCase().replace(/\.md$/, "").replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "")

const inlineText = (inlines: ReadonlyArray<Markdown.Inline>): string =>
  inlines.map((inline) =>
    "value" in inline && typeof inline.value === "string"
      ? inline.value
      : "content" in inline && Array.isArray(inline.content)
      ? inlineText(inline.content as ReadonlyArray<Markdown.Inline>)
      : ""
  ).join("")

/** The first level-1 heading's text, or the file name when there is none. */
export const titleOf = (document: Markdown.Document, path: string): string => {
  const heading = document.blocks.find((block) => block._tag === "Heading" && block.level === 1)
  const text = heading?._tag === "Heading" ? inlineText(heading.content).trim() : ""
  return text.length > 0 ? text : path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "")
}
