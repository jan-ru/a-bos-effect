/**
 * The front-matter every document in `documents/` starts with, as a Schema.
 * In a file of its own, importing only `effect`: the Markdown plugin in
 * `vite.config.ts` checks each document against it at build time, so a
 * document with a missing or wrong field fails the build, not the page.
 */
import { Schema } from "effect"

/** The kinds of document, in the order the reader lists them. */
export const DOCUMENT_TYPES = ["mission", "vision", "policy", "procedure"] as const
export type DocumentType = (typeof DOCUMENT_TYPES)[number]

/**
 * Every kind the reader lists, in order: the front-matter kinds, then the
 * kinds only documents from an external folder (`ExternalDocuments.ts`) have.
 */
export const LIBRARY_TYPES = [...DOCUMENT_TYPES, "process", "adr", "reference", "repository"] as const
export type LibraryType = (typeof LIBRARY_TYPES)[number]

const isRealDate = (date: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

export const Frontmatter = Schema.Struct({
  title: Schema.NonEmptyString,
  type: Schema.Literals(DOCUMENT_TYPES),
  owner: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  /** When the document is next due for review, `YYYY-MM-DD`. */
  review_date: Schema.String.check(
    Schema.makeFilter((date: string) => isRealDate(date) || `expected a date (YYYY-MM-DD), got ${date}`)
  )
})
export type Frontmatter = typeof Frontmatter.Type
