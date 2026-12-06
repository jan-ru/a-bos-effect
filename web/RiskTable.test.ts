/**
 * The risk table, through Scenes with the `risks` result written by the test.
 * `Dashboard.test.ts` runs it for real, inside the dashboard, against the server.
 */
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { Unavailable } from "../src/Api.js"
import type { RisksData } from "../src/StatusData.js"
import { RiskTableNoDeps } from "./RiskTable.js"

const risk = (id: string, controls: ReadonlyArray<string>, unsupported: boolean) => ({
  id,
  tax: "VPB",
  statement: `The statement of ${id}.`,
  gross: "3 high",
  net: "1 low",
  controls: [...controls],
  unsupported
})

const risks = (unsupported: boolean): RisksData => ({
  as_of: "2026-12-29",
  entities: [{
    entity: "TELCO",
    risks: [
      risk("telco.tax-filing-late.vpb", ["telco.tax-filing-check.vpb"], unsupported),
      { ...risk("telco.tax-return-wrong.vpb", [], false), gross: "1 low", net: "as gross" }
    ]
  }]
})

const row = (id: string) => HtmlLocator.role("row", { name: new RegExp(`^${id.replaceAll(".", "\\.")}`) })

describe("RiskTable", () => {
  it.effect("says loading until the risks arrive", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(RiskTableNoDeps, { asOf: null })
      s.expect(Locator.text("Loading the risks…")).toExist().keepPending("risks")
    }))

  it.effect("shows each risk's ratings, controls and support", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(RiskTableNoDeps, { asOf: "2026-12-29" })
      s.loaded("risks", risks(false))
        .expect(HtmlLocator.role("heading", { name: "Risks" })).toExist()
        .expect(Locator.text("TELCO risks")).toExist()
        .expect(Locator.text("The evidence supports every net rating (2 risks).")).toExist()
        .expect(row("telco.tax-filing-late.vpb"))
        .toHaveText("telco.tax-filing-late.vpbVPB3 high1 lowtelco.tax-filing-check.vpb✓ Supported")
        .expect(row("telco.tax-return-wrong.vpb"))
        .toHaveText("telco.tax-return-wrong.vpbVPB1 lowas gross– No control treats it")
        .expect(Locator.text("telco.tax-filing-late.vpb")).toHaveAttributes({
          title: "The statement of telco.tax-filing-late.vpb."
        })
    }))

  it.effect("flags a net rating a breached KCI no longer supports", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(RiskTableNoDeps, { asOf: "2026-12-29" })
      s.loaded("risks", risks(true))
        .expect(Locator.text("1 of 2 net ratings are not supported by the evidence.")).toExist()
        .expect(row("telco.tax-filing-late.vpb")).toHaveText(/✕ Not supported: a KCI on its controls is breached$/)
        .expect(row("telco.tax-return-wrong.vpb")).toHaveText(/No control treats it$/)
    }))

  it.effect("shows why the risks are unavailable", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(RiskTableNoDeps, { asOf: null })
      s.loadFailed("risks", new Unavailable({ message: "the policy register cannot be read" }))
        .expect(HtmlLocator.role("alert")).toHaveText("The risks could not be loaded: the policy register cannot be read.")
    }))
})
