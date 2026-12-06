/**
 * The control status page, through Scenes with the `status` result written
 * by the test. `App.test.ts` runs it for real, inside the app, against the
 * server.
 */
import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { type StatusAnswer, Unavailable } from "../src/Api.js"
import { Unreachable } from "./GetStatus.js"
import { StatusPageNoDeps } from "./StatusPage.js"
const run = (control: string, state: "on time" | "late" | "missing" | "to be submitted") => ({
  control,
  period: "2026-11",
  year: 2026,
  deadline: "2026-12-20",
  run_on: "2026-12-10",
  due_by: "2026-12-20",
  state,
  result: state === "on time" ? "pass" : null
})

const met: StatusAnswer = {
  ok: true,
  data: {
    as_of: "2026-11-26",
    entities: [{
      entity: "TELCO",
      store: "/data/telco/controls/evaluations.sqlite",
      years: [2026],
      runs: [run("telco.tax-filing-check.lb", "on time")],
      not_computable: [],
      indicators: [{
        id: "telco.tax-checks-on-time",
        verdict: "met",
        due: 1,
        on_time: 1,
        not_computable: [],
        breaches: []
      }],
      evidence_problems: []
    }]
  }
}

const breached: StatusAnswer = {
  ok: false,
  data: {
    as_of: "2026-12-29",
    entities: [{
      entity: "TELCO",
      store: null,
      years: [2026],
      runs: [run("telco.tax-filing-check.lb", "missing"), run("telco.tax-payment-check.lb", "late")],
      not_computable: ["telco.vat-reverse-charge.lb"],
      indicators: [{
        id: "telco.tax-checks-on-time",
        verdict: "breached",
        due: 2,
        on_time: 0,
        not_computable: [],
        breaches: [
          {
            control: "telco.tax-filing-check.lb",
            period: "2026-11",
            state: "missing",
            began_on: "2026-12-21",
            resolution: {
              row: 1,
              recorded_at: "2026-12-29T10:00:00+01:00",
              resolved_by: "managing-director",
              note: "logged in late"
            }
          },
          { control: "telco.tax-payment-check.lb", period: "2026-11", state: "late", began_on: "2026-12-21", resolution: null }
        ]
      }],
      evidence_problems: ["telco.tax-filing-check.lb 2026-10: the evidence file changed since it was recorded"]
    }]
  }
}

const summary = HtmlLocator.role("status")
const alert = HtmlLocator.role("alert")
describe("StatusPage", () => {
  it.effect("says loading until the snapshot arrives", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(StatusPageNoDeps, { asOf: "2026-11-26" })
      s.expect(summary).toHaveText("Loading…").keepPending("status")
    }))

  it.effect("shows a yes: the summary, the KCI met, the run on time", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(StatusPageNoDeps, { asOf: "2026-11-26" })
      s.loaded("status", met)
        .expect(summary).toHaveText("✓ Every KCI is met and the evidence holds.")
        .expect(HtmlLocator.role("heading", { name: "TELCO" })).toExist()
        .expect(HtmlLocator.role("row", { name: /^telco\.tax-checks-on-time/ })).toHaveText("telco.tax-checks-on-time✓ Met1 of 1")
        .expect(HtmlLocator.role("row", { name: /^2026 telco\.tax-filing-check\.lb/ }))
        .toHaveText("2026telco.tax-filing-check.lb2026-11✓ On time2026-12-102026-12-20pass")
        .expect(alert).toBeAbsent()
    }))

  it.effect("shows a no: what is breached, resolved or not, and the evidence problem", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(StatusPageNoDeps, { asOf: "2026-11-26" })
      s.loaded("status", breached)
        .expect(summary).toHaveText("✕ Needs attention: 1 KCI breached, 1 evidence problem.")
        .expect(HtmlLocator.role("row", { name: /^telco\.tax-checks-on-time/ })).toHaveText("telco.tax-checks-on-time✕ Breached0 of 2")
        .expect(Locator.text("telco.tax-filing-check.lb 2026-11 (missing) since 2026-12-21: resolved 2026-12-29 by managing-director: logged in late")).toExist()
        .expect(Locator.text("telco.tax-payment-check.lb 2026-11 (late) since 2026-12-21: unresolved")).toExist()
        .expect(Locator.text("telco.vat-reverse-charge.lb")).toExist()
        .expect(alert).toHaveText(
          "Evidence problemstelco.tax-filing-check.lb 2026-10: the evidence file changed since it was recorded"
        )
        .expect(Locator.text("No evaluations recorded yet.")).toExist()
    }))

  it.effect("shows why the snapshot is unavailable, in the server's words", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(StatusPageNoDeps, { asOf: "2026-11-26" })
      s.loadFailed("status", new Unavailable({ message: "FT_DATA_DIR is not set: point it at the client-data root" }))
        .expect(alert).toHaveText(
          "The status could not be loaded: FT_DATA_DIR is not set: point it at the client-data root."
        )
    }))

  it.effect("says so when the server cannot be reached", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(StatusPageNoDeps, { asOf: "2026-11-26" })
      s.loadFailed("status", new Unreachable({ message: "the server could not be reached" }))
        .expect(alert).toHaveText("The status could not be loaded: the server could not be reached.")
    }))


  it.effect("names the page in its heading and its region", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(StatusPageNoDeps, { asOf: null })
      s.loaded("status", met)
        .expect(HtmlLocator.role("heading", { name: "Control status", level: 1 })).toExist()
        .expect(HtmlLocator.role("region", { name: "Control status" })).toExist()
    }))
})