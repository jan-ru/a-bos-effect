/**
 * The whole dashboard: `App`, its pages, their real queries and HTTP client,
 * against the real server on an ephemeral port (`Server.test.ts` covers the
 * server alone). `Router.memory` stands in for the browser's address bar,
 * starting at the URL a test gives.
 */
import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { assert, describe, it } from "@effect/vitest"
import { ConfigProvider, Effect, FileSystem, Layer } from "effect"
import { Router } from "effect/ui"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import * as Server from "../src/Server.js"
import { App } from "./App.js"
import { AppRoute } from "./routes.js"

/**
 * The app at `url`: the Router, and the real server with FT_DATA_DIR an empty
 * directory, or unset when `dataDir` is false. Its `HttpClient` reaches the
 * server; the host runs the app's fibers.
 */
const appAt = (url: string, options: { readonly dataDir?: boolean } = {}) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    Layer.unwrap(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const root = yield* fs.makeTempDirectoryScoped()
      const env: Record<string, string> = options.dataDir === false ? {} : { FT_DATA_DIR: root }
      return Server.app("127.0.0.1", { disableLogger: true, disableListenLog: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env)))
      )
    })).pipe(Layer.provide(NodeServices.layer))
  ).pipe(Layer.provideMerge(TestHost.layer()))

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

const date = HtmlLocator.label("As of")
const statusSummary = HtmlLocator.role("status")
const link = (name: string) => HtmlLocator.role("link", { name })

/**
 * Goes to `href`, as a click on a link to it does. In the browser,
 * `BrowserRouter` turns such a click into a navigation; the test host has no
 * such interception, so a test checks the link's `href`, then asks the Router.
 */
const navigate = (href: string) =>
  Effect.flatMap(Router.Router, (router) => router.navigate(href)).pipe(Effect.andThen(TestHost.settle))

/** The URL's date, as the root's Model holds the route. */
const asOfIn = (model: { readonly route: AppRoute } | undefined) =>
  model === undefined || !("as_of" in model.route.search) ? undefined : model.route.search.as_of

describe("App", () => {
  it.effect("opens the page and the date the URL names", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* eventually(play.expect(statusSummary).toHaveText("✓ Every KCI is met and the evidence holds."))
      yield* play.expect(date).toHaveValue("2026-11-26")
      yield* play.expect(link("Control status")).toHaveAttributes({ "aria-current": "page" })
      yield* play.expect(link("Risks")).toHaveAttributes({ "aria-current": false, href: "/risks?as_of=2026-11-26" })
      assert.strictEqual(play.root.head().title, "Control status · a-bos")
    }).pipe(Effect.provide(appAt("/?as_of=2026-11-26"))))

  it.effect("keeps the date when it moves to the risks", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* eventually(play.expect(statusSummary).toHaveText("✕ Needs attention: 1 KCI breached."))
      yield* play.expect(link("Risks")).toHaveAttributes({ href: "/risks?as_of=2026-12-29" })
      yield* navigate("/risks?as_of=2026-12-29")
      yield* eventually(play.expect(Locator.text("6 of 9 net ratings are not supported by the evidence.")).toExist())
      yield* play.expect(date).toHaveValue("2026-12-29")
      yield* play.expect(link("Risks")).toHaveAttributes({ "aria-current": "page" })
      yield* play.expect(statusSummary).toBeAbsent()
      assert.strictEqual(play.root.head().title, "Risks · a-bos")
    }).pipe(Effect.provide(appAt("/?as_of=2026-12-29"))))

  it.effect("puts the date typed in the URL, and Back to today takes it out", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* play.expect(date).toHaveValue("")
      yield* play.expect(HtmlLocator.role("button", { name: "Today" })).toBeDisabled()
      yield* play.type(date, "2026-12-29")
      assert.strictEqual(asOfIn(play.root.model()), "2026-12-29")
      yield* eventually(play.expect(HtmlLocator.role("row", { name: /^telco\.tax-filing-late\.vpb/ })).toHaveText(/Not supported/))
      yield* play.expect(link("Control status")).toHaveAttributes({ href: "/?as_of=2026-12-29" })
      yield* play.click(HtmlLocator.role("button", { name: "Back to today" }))
      assert.isUndefined(asOfIn(play.root.model()))
      yield* play.expect(date).toHaveValue("")
    }).pipe(Effect.provide(appAt("/risks"))))

  it.effect("ignores a cleared date, and drops an impossible one from the URL", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      assert.isUndefined(asOfIn(play.root.model()))
      yield* play.type(date, "2026-11-26")
      yield* play.type(date, "")
      assert.strictEqual(asOfIn(play.root.model()), "2026-11-26")
    }).pipe(Effect.provide(appAt("/?as_of=2026-02-30"))))

  it.effect("opens the documents from the navigation, without a date, and keeps the search", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* play.expect(link("Documents")).toHaveAttributes({ href: "/documents" })
      yield* navigate("/documents")
      yield* play.expect(HtmlLocator.role("heading", { name: "Documents", level: 1 })).toExist()
      yield* play.expect(link("Documents")).toHaveAttributes({ "aria-current": "page" })
      yield* play.expect(date).toBeAbsent()
      yield* play.type(HtmlLocator.label("Search documents"), "vat")
      yield* play.expect(link("VAT return procedure")).toHaveAttributes({ href: "/documents/procedure-vat-return" })
      yield* navigate("/documents/procedure-vat-return")
      yield* play.expect(HtmlLocator.role("heading", { name: "VAT return procedure", level: 1 })).toExist()
      yield* play.expect(HtmlLocator.label("Search documents")).toHaveValue("vat")
      yield* play.expect(link("Documents")).toHaveAttributes({ "aria-current": "page" })
      assert.strictEqual(play.root.head().title, "VAT return procedure · a-bos")
    }).pipe(Effect.provide(appAt("/?as_of=2026-11-26"))))

  it.effect("says a page is not found, with a way back", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* play.expect(HtmlLocator.role("heading", { name: "Page not found" })).toExist()
      yield* play.expect(date).toBeAbsent()
      yield* play.expect(link("Go to the control status")).toHaveAttributes({ href: "/" })
      yield* navigate("/")
      yield* play.expect(HtmlLocator.role("heading", { name: "Control status", level: 1 })).toExist()
    }).pipe(Effect.provide(appAt("/nowhere"))))

  it.effect("shows the server's reason on both pages when it cannot read the data", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
      yield* eventually(play.expect(HtmlLocator.role("alert")).toHaveText(
        "The status could not be loaded: FT_DATA_DIR is not set: point it at the client-data root."
      ))
      yield* play.expect(link("Risks")).toHaveAttributes({ href: "/risks" })
      yield* navigate("/risks")
      yield* eventually(play.expect(HtmlLocator.role("alert")).toHaveText(
        "The risks could not be loaded: FT_DATA_DIR is not set: point it at the client-data root."
      ))
    }).pipe(Effect.provide(appAt("/", { dataDir: false }))))
})
