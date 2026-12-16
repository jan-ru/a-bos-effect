/**
 * The documents as the build compiles them (the Markdown plugin, via
 * `vitest.config.ts`), and search over them.
 */
import { describe, expect, it } from "@effect/vitest"
import { Schema } from "effect"
import { MarkdownParser } from "effect/ui/html"
import { fromModules, search } from "./Documents.js"
import { Frontmatter } from "./Frontmatter.js"
import { LIBRARY } from "./library.js"

const compiled = (source: string) => {
  const { document, frontmatter } = MarkdownParser.parseMarkdownWithFrontmatter(source, { frontmatter: Frontmatter })
  return { default: JSON.parse(JSON.stringify(document)), frontmatter: frontmatter._tag === "Some" ? frontmatter.value : undefined }
}

const source = (fields: Record<string, string>, body = "Some text.") =>
  `---\n${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n\n${body}\n`

const fields = { title: "A policy", type: "policy", owner: "Board", version: "1.0", review_date: "2027-01-31" }

describe("the library", () => {
  it("has every sample document, by type and then title", () => {
    expect(LIBRARY.map((d) => d.slug)).toEqual([
      "mission",
      "vision",
      "policy-evidence",
      "policy-segregation",
      "policy-tax-compliance",
      "procedure-vat-return"
    ])
  })

  it("decodes each document's front-matter and body", () => {
    const mission = LIBRARY[0]!
    expect(mission.meta).toEqual({ title: "Mission", type: "mission", owner: "Board", version: "1.0", review_date: "2027-06-30" })
    expect(mission.body.blocks[0]?._tag).toBe("Paragraph")
  })
})

describe("fromModules", () => {
  it("takes the slug from the file name", () => {
    const docs = fromModules({ "../documents/a-policy.md": compiled(source(fields)) })
    expect(docs.map((d) => [d.slug, d.meta.title])).toEqual([["a-policy", "A policy"]])
  })

  it("refuses front-matter the schema does not accept", () => {
    expect(() => fromModules({ "x.md": { default: { blocks: [] }, frontmatter: { ...fields, type: "memo" } } }))
      .toThrow(/\["type"\]/)
  })
})

describe("the front-matter", () => {
  const decode = Schema.decodeUnknownExit(Frontmatter)

  it("needs a real review date", () => {
    expect(decode({ ...fields, review_date: "2027-02-30" })._tag).toBe("Failure")
    expect(decode({ ...fields, review_date: "31-01-2027" })._tag).toBe("Failure")
    expect(decode(fields)._tag).toBe("Success")
  })

  it("fails the parse of a document with a field missing", () => {
    const { owner: _, ...withoutOwner } = fields
    expect(() => compiled(source(withoutOwner))).toThrow(/owner/)
  })
})

const slugs = (query: string) => search(LIBRARY, query).map((d) => d.slug)

describe("search", () => {
  it("keeps every document for an empty query", () => {
    expect(slugs("  ")).toHaveLength(LIBRARY.length)
  })

  it("matches title, body, type and owner, in any case", () => {
    expect(slugs("VAT")).toEqual(["policy-tax-compliance", "procedure-vat-return"])
    expect(slugs("four-eyes")).toEqual(["policy-tax-compliance"])
    expect(slugs("procedure")).toContain("procedure-vat-return")
    expect(slugs("compliance officer")).toEqual(["policy-evidence", "policy-segregation"])
  })

  it("needs every word", () => {
    expect(slugs("evidence sha-256")).toEqual(["policy-evidence"])
    expect(slugs("vat nothing-like-this")).toEqual([])
  })
})
