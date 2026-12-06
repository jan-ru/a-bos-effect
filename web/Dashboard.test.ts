/**
 * The dashboard. Stories drive `update`; Scenes drive the view with query
 * results the test writes; one Play runs the real component, query and HTTP
 * client against the real server (`Server.test.ts` covers the server alone).
 */
import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { ConfigProvider, Effect, FileSystem, Layer } from "effect"
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"
import { type StatusAnswer, Unavailable } from "../src/Api.js"
import * as Server from "../src/Server.js"
import { Dashboard, DashboardMessage, DashboardNoDeps } from "./Dashboard.js"
import { Unreachable } from "./GetStatus.js"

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

const date = HtmlLocator.label("As of")
const summary = HtmlLocator.role("status")
const alert = HtmlLocator.role("alert")

describe("update", () => {
  it.effect("follows today until a date is chosen, and back", () =>
    Effect.gen(function*() {
      // Each change of date is a new query, which the next step must load.
      const s = yield* Story.make(DashboardNoDeps, {})
      assert.isNull(s.model.asOf)
      s.loaded("status", met).send(DashboardMessage.ChangedDate({ asOf: "2026-12-29" }))
      assert.strictEqual(s.model.asOf, "2026-12-29")
      s.loaded("status", breached).send(DashboardMessage.ChoseToday())
      assert.isNull(s.model.asOf)
      s.loaded("status", met)
    }))

  it.effect("ignores a cleared or impossible date", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(DashboardNoDeps, {})
      s.loaded("status", met)
        .send(DashboardMessage.ChangedDate({ asOf: "2026-12-29" }))
        .loaded("status", breached)
        .send(DashboardMessage.ChangedDate({ asOf: "" }))
        .send(DashboardMessage.ChangedDate({ asOf: "2026-02-30" }))
      assert.strictEqual(s.model.asOf, "2026-12-29")
    }))
})

describe("view", () => {
  it.effect("says loading until the snapshot arrives", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DashboardNoDeps, {})
      s.expect(summary).toHaveText("Loading…").keepPending("status")
    }))

  it.effect("shows a yes: the summary, the KCI met, the run on time, today's date", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DashboardNoDeps, {})
      s.loaded("status", met)
        .expect(summary).toHaveText("✓ Every KCI is met and the evidence holds.")
        .expect(HtmlLocator.role("heading", { name: "TELCO" })).toExist()
        .expect(HtmlLocator.role("row", { name: /^telco\.tax-checks-on-time/ })).toHaveText("telco.tax-checks-on-time✓ Met1 of 1")
        .expect(HtmlLocator.role("row", { name: /^2026 telco\.tax-filing-check\.lb/ }))
        .toHaveText("2026telco.tax-filing-check.lb2026-11✓ On time2026-12-102026-12-20pass")
        .expect(date).toHaveValue("2026-11-26")
        .expect(HtmlLocator.role("button", { name: "Today" })).toBeDisabled()
        .expect(alert).toBeAbsent()
    }))

  it.effect("shows a no: what is breached, resolved or not, and the evidence problem", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DashboardNoDeps, {})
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
      const s = yield* HtmlScene.make(DashboardNoDeps, {})
      s.loadFailed("status", new Unavailable({ message: "FT_DATA_DIR is not set: point it at the client-data root" }))
        .expect(alert).toHaveText(
          "The status could not be loaded: FT_DATA_DIR is not set: point it at the client-data root."
        )
    }))

  it.effect("says so when the server cannot be reached", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DashboardNoDeps, {})
      s.loadFailed("status", new Unreachable({ message: "the server could not be reached" }))
        .expect(alert).toHaveText("The status could not be loaded: the server could not be reached.")
    }))

  it.effect("asks for the date typed, and Today goes back", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(DashboardNoDeps, {})
      s.loaded("status", met)
        .type(date, "2026-12-29")
        .loaded("status", breached)
        .expect(date).toHaveValue("2026-12-29")
        .expect(summary).toHaveText("✕ Needs attention: 1 KCI breached, 1 evidence problem.")
        .click(HtmlLocator.role("button", { name: "Today" }))
        .loaded("status", met)
        .expect(date).toHaveValue("2026-11-26")
    }))
})

// The real server on an ephemeral port: its `HttpClient` reaches it, and the
// host runs the dashboard's fibers. FT_DATA_DIR is an empty directory, or
// unset when `dataDir` is false.
const servedTest = (dataDir: boolean) =>
  Layer.unwrap(Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.makeTempDirectoryScoped()
    const env: Record<string, string> = dataDir ? { FT_DATA_DIR: root } : {}
    return Server.app("127.0.0.1", { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env)))
    )
  })).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(TestHost.layer()))

/**
 * Retries a Play step until it passes, pausing 50ms of real time between
 * tries, for up to 5 seconds. A step settles the host's own work, not a real
 * HTTP round trip, and the test clock never moves, so a Schedule would not wait.
 */
const eventually = <A, E, R>(step: Effect.Effect<A, E, R>, tries = 100): Effect.Effect<A, E, R> =>
  step.pipe(Effect.catchCause((cause) =>
    tries <= 1
      ? Effect.failCause(cause)
      : Effect.andThen(Effect.promise(() => new Promise((resume) => setTimeout(resume, 50))), eventually(step, tries - 1))
  ))

layer(servedTest(false), { buildPerTest: true })("against a server without FT_DATA_DIR", (served) => {
  served.effect("shows the server's reason, which crossed HTTP as a 503", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Dashboard, {})
      yield* eventually(play.expect(Locator.text(
        "The status could not be loaded: FT_DATA_DIR is not set: point it at the client-data root."
      )).toHaveAttributes({ role: "alert" }))
      yield* eventually(play.expect(Locator.text(
        "The risks could not be loaded: FT_DATA_DIR is not set: point it at the client-data root."
      )).toHaveAttributes({ role: "alert" }))
    }))
})

layer(servedTest(true), { buildPerTest: true })("against the server", (served) => {
  served.effect("loads the snapshot for the date typed", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Dashboard, {})
      yield* play.type(date, "2026-11-26")
      yield* eventually(play.expect(summary).toHaveText("✓ Every KCI is met and the evidence holds."))
      yield* eventually(play.expect(Locator.text("The evidence supports every net rating (9 risks).")).toExist())
      yield* play.type(date, "2026-12-29")
      yield* eventually(play.expect(summary).toHaveText("✕ Needs attention: 1 KCI breached."))
      yield* eventually(play.expect(HtmlLocator.role("row", { name: /^2026 telco\.tax-filing-check\.lb/ })).toHaveText(/Missing/))
      // The risk table, a child with its own query, follows the date.
      yield* eventually(play.expect(Locator.text("6 of 9 net ratings are not supported by the evidence.")).toExist())
      yield* eventually(play.expect(HtmlLocator.role("row", { name: /^telco\.tax-filing-late\.vpb/ })).toHaveText(/Not supported/))
    }))
})
