/**
 * Documents from an external folder: type, slug and title worked out from
 * the file, the plugin's compile over a temporary folder, and the library
 * they join.
 */
import { describe, expect, it } from "@effect/vitest"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MarkdownParser } from "effect/ui/html"
import { combine, fromExternal } from "./Documents.js"
import { slugOf, titleOf, typeOf } from "./ExternalDocuments.js"
import { compileFolder } from "./ExternalDocumentsVite.js"
import { LIBRARY } from "./library.js"

describe("typeOf", () => {
  it("takes mission and vision from the file name", () => {
    expect(typeOf("docs/vision.md")).toBe("vision")
    expect(typeOf("Mission.md")).toBe("mission")
  })

  it("takes the rest from the nearest folder it knows", () => {
    expect(typeOf("docs/adr/ADR-0001-EDAB-OS.md")).toBe("adr")
    expect(typeOf("docs/processes/annual-report.md")).toBe("process")
    expect(typeOf("policies/register.md")).toBe("policy")
    expect(typeOf("procedures/vat.md")).toBe("procedure")
    expect(typeOf("adr/processes/x.md")).toBe("process")
  })

  it("calls anything else reference", () => {
    expect(typeOf("docs/events/glossary.md")).toBe("reference")
    expect(typeOf("docs/observability.md")).toBe("reference")
  })
})

describe("slugOf", () => {
  it("makes the path one lower-case URL segment", () => {
    expect(slugOf("docs/adr/ADR-0001-EDAB-OS.md")).toBe("docs-adr-adr-0001-edab-os")
  })
})

describe("titleOf", () => {
  it("is the first level-1 heading", () => {
    const document = MarkdownParser.parseMarkdown("Intro.\n\n## Not this\n\n# ADR-0001: *Adopt* EDAB-OS\n\n# Nor this")
    expect(titleOf(document, "docs/adr/x.md")).toBe("ADR-0001: Adopt EDAB-OS")
  })

  it("falls back to the file name", () => {
    expect(titleOf(MarkdownParser.parseMarkdown("## Only a subheading"), "docs/events/glossary.md")).toBe("glossary")
  })
})

const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "abos-docs-"))
  for (const sub of ["docs/adr", "docs/events", "node_modules/pkg", ".git"]) mkdirSync(join(dir, sub), { recursive: true })
  writeFileSync(join(dir, "docs/vision.md"), "# Vision\n\nWhere the business is going.\n")
  writeFileSync(join(dir, "docs/adr/ADR-0001-X.md"), "# ADR-0001: Event sourcing\n\nA <b>raw</b> tag.\n")
  writeFileSync(join(dir, "docs/events/glossary.md"), "Terms, no heading.\n")
  writeFileSync(join(dir, "docs/diagram.pdf"), "not markdown")
  writeFileSync(join(dir, "node_modules/pkg/README.md"), "# Skipped\n")
  writeFileSync(join(dir, ".git/notes.md"), "# Skipped\n")
  return dir
}

describe("compileFolder", () => {
  it("compiles every .md file outside dot folders and node_modules, with no front-matter needed", () => {
    const docs = fromExternal(compileFolder(folder()))
    expect(docs.map((d) => [d.slug, d.meta.type, d.meta.title])).toEqual([
      ["docs-vision", "vision", "Vision"],
      ["docs-adr-adr-0001-x", "adr", "ADR-0001: Event sourcing"],
      ["docs-events-glossary", "reference", "glossary"]
    ])
    expect(docs[0]!.meta).toEqual({ title: "Vision", type: "vision", source: "docs/vision.md" })
    expect(docs.every((d) => !d.sample)).toBe(true)
  })

  it("shows syntax the reader lacks as text instead of failing", () => {
    const adr = fromExternal(compileFolder(folder())).find((d) => d.meta.type === "adr")!
    expect(adr.text).toContain("<b>")
  })
})

describe("the library with an external folder", () => {
  it("lists both sets together, by type and then title, the samples marked", () => {
    const docs = combine(LIBRARY, fromExternal(compileFolder(folder())))
    expect(docs.map((d) => [d.slug, d.sample])).toEqual([
      ["mission", true],
      ["docs-vision", false],
      ["vision", true],
      ["policy-evidence", true],
      ["policy-segregation", true],
      ["policy-tax-compliance", true],
      ["procedure-vat-return", true],
      ["docs-adr-adr-0001-x", false],
      ["docs-events-glossary", false]
    ])
  })

  it("refuses two documents with one slug", () => {
    const external = fromExternal(compileFolder(folder()))
    expect(() => combine(external, external)).toThrow(/docs-vision/)
  })
})
