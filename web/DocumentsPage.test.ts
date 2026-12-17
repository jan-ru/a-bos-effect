/**
 * The document reader, through Scenes over the sample documents.
 * `App.test.ts` opens it from the navigation.
 */
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { DocumentsPage } from "./DocumentsPage.js"

const search = HtmlLocator.label("Search documents")
const count = HtmlLocator.role("status")
const link = (name: string) => HtmlLocator.role("link", { name })

describe("DocumentsPage", () => {
  it.effect("lists every document and asks to choose one", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DocumentsPage, { slug: null })
      s.expect(count).toHaveText("6 documents")
        .expect(HtmlLocator.role("link")).toHaveCount(6)
        .expect(link("Mission")).toHaveAttributes({ href: "/documents/mission", "aria-current": false })
        .expect(HtmlLocator.role("heading", { name: "Documents", level: 1 })).toExist()
        .expect(Locator.text("Choose a document from the list.")).toExist()
    }))

  it.effect("reads the document the URL names, with its details", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DocumentsPage, { slug: "procedure-vat-return" })
      s.expect(HtmlLocator.role("heading", { name: "VAT return procedure", level: 1 })).toExist()
        .expect(link("VAT return procedure")).toHaveAttributes({ "aria-current": "page" })
        .expect(HtmlLocator.role("heading", { name: "Steps", level: 2 })).toExist()
        .expect(Locator.text("Tax specialist")).toExist()
        .expect(Locator.text("2027-04-30")).toExist()
        .expect(Locator.text("Export the VAT ledger for the quarter.")).toExist()
        .expect(HtmlLocator.role("note")).toHaveText(/^Sample document: made-up content/)
        .expect(Locator.text("Sample")).toExist()
    }))

  it.effect("renders tables and links in a document", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DocumentsPage, { slug: "policy-segregation" })
      s.expect(HtmlLocator.role("table")).toExist()
        .expect(HtmlLocator.role("cell", { name: "Treasury" })).toExist()
      const t = yield* HtmlScene.make(DocumentsPage, { slug: "policy-tax-compliance" })
      t.expect(link("VAT return procedure")).toHaveCount(2)
    }))

  it.effect("narrows the list to what the search finds", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DocumentsPage, { slug: null })
      s.type(search, "vat")
        .expect(count).toHaveText("2 of 6 documents")
        .expect(link("Tax compliance policy")).toExist()
        .expect(link("Mission")).toBeAbsent()
        .type(search, "")
        .expect(count).toHaveText("6 documents")
    }))

  it.effect("groups the list by type", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DocumentsPage, { slug: null })
      s.expect(HtmlLocator.role("heading", { level: 2 })).toHaveCount(4)
        .expect(HtmlLocator.role("heading", { name: "Policies", level: 2 })).toExist()
        .expect(HtmlLocator.role("heading", { name: "Procedures", level: 2 })).toExist()
        .type(search, "vat")
        .expect(HtmlLocator.role("heading", { level: 2 })).toHaveCount(2)
    }))

  it.effect("filters by repository, the samples being one choice", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DocumentsPage, { slug: null })
      s.expect(HtmlLocator.role("option")).toHaveCount(2)
        .change(HtmlLocator.role("combobox"), "samples")
        .expect(count).toHaveText("6 documents")
    }))

  it.effect("says when the URL names no document", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DocumentsPage, { slug: "nowhere" })
      s.expect(HtmlLocator.role("alert")).toHaveText("Document not foundThere is no document called “nowhere”.")
    }))
})
