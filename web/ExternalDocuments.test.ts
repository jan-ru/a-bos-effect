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
import { compileFolder, externalDocuments, parseFolders } from "./ExternalDocumentsVite.js"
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

  it("calls housekeeping and the folder's own README repository", () => {
    expect(typeOf("README.md")).toBe("repository")
    expect(typeOf("SECURITY.md")).toBe("repository")
    expect(typeOf("docs/CHANGELOG.md")).toBe("repository")
    expect(typeOf("docs/adr/README.md")).toBe("adr")
    expect(typeOf("github-config/README.md")).toBe("reference")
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

  it("leaves nothing in it that breaks a link", () => {
    expect(slugOf("docs/Q&A #2 (draft) 100%?.md")).toBe("docs-q-a-2-draft-100")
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
    const docs = fromExternal("a-bos", compileFolder(folder()))
    expect(docs.map((d) => [d.slug, d.meta.type, d.meta.title])).toEqual([
      ["a-bos-docs-vision", "vision", "Vision"],
      ["a-bos-docs-adr-adr-0001-x", "adr", "ADR-0001: Event sourcing"],
      ["a-bos-docs-events-glossary", "reference", "glossary"]
    ])
    expect(docs[0]!.meta).toEqual({ title: "Vision", type: "vision", repo: "a-bos", source: "a-bos/docs/vision.md" })
    expect(docs.every((d) => !d.sample)).toBe(true)
  })

  it("shows syntax the reader lacks as text instead of failing", () => {
    const adr = fromExternal("a-bos", compileFolder(folder())).find((d) => d.meta.type === "adr")!
    expect(adr.text).toContain("<b>")
  })
})

describe("the library with an external folder", () => {
  it("lists both sets together, by type and then title, the samples marked", () => {
    const docs = combine(LIBRARY, fromExternal("a-bos", compileFolder(folder())))
    expect(docs.map((d) => [d.slug, d.sample])).toEqual([
      ["mission", true],
      ["a-bos-docs-vision", false],
      ["vision", true],
      ["policy-evidence", true],
      ["policy-segregation", true],
      ["policy-tax-compliance", true],
      ["procedure-vat-return", true],
      ["a-bos-docs-adr-adr-0001-x", false],
      ["a-bos-docs-events-glossary", false]
    ])
  })

  it("keeps two folders' documents apart by label", () => {
    const docs = combine(fromExternal("a-bos", compileFolder(folder())), fromExternal("infra", compileFolder(folder())))
    expect(docs.filter((d) => d.meta.type === "vision").map((d) => [d.slug, d.meta.source])).toEqual([
      ["a-bos-docs-vision", "a-bos/docs/vision.md"],
      ["infra-docs-vision", "infra/docs/vision.md"]
    ])
  })

  it("numbers a slug already taken, so both documents open", () => {
    const external = fromExternal("a-bos", compileFolder(folder()))
    const slugs = combine(external, external).map((d) => d.slug)
    expect(slugs.filter((slug) => slug.startsWith("a-bos-docs-vision"))).toEqual(["a-bos-docs-vision", "a-bos-docs-vision-2"])
    expect(new Set(slugs).size).toBe(slugs.length)
  })
})

describe("parseFolders", () => {
  it("reads label=path and bare paths, labelling a bare path by its folder name", () => {
    expect(parseFolders("/src/finance-tools/a-bos:ct=/src/Control Tower/:", ":")).toEqual([
      { label: "a-bos", dir: "/src/finance-tools/a-bos" },
      { label: "ct", dir: "/src/Control Tower" }
    ])
    expect(parseFolders("/src/Control Tower", ":")).toEqual([{ label: "control-tower", dir: "/src/Control Tower" }])
  })

  it("reads nothing from an unset or empty variable", () => {
    expect(parseFolders(undefined)).toEqual([])
    expect(parseFolders(" ")).toEqual([])
  })

  it("refuses two folders with one label", () => {
    expect(() => parseFolders("/a/docs:/b/docs", ":")).toThrow(/"docs"/)
  })
})

const resolved = (folders: Parameters<typeof externalDocuments>[0]["folders"], command: "build" | "serve") => () => {
  const hook = externalDocuments({ folders }).configResolved
  if (typeof hook === "function") Reflect.apply(hook, undefined, [{ command }])
}

describe("the plugin", () => {

  it("refuses to build a page with external documents in it", () => {
    expect(resolved([{ label: "a-bos", dir: folder() }], "build")).toThrow(/dist\/web/)
  })

  it("builds without them, and serves with them", () => {
    expect(resolved([], "build")).not.toThrow()
    expect(resolved([{ label: "a-bos", dir: folder() }], "serve")).not.toThrow()
  })
})
