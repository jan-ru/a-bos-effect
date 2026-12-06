/**
 * The browser entry: mounts the app at the URL's route and provides only the
 * platform: the browser Router and `fetch`. The page is served by
 * `abos serve`, so `/api` is the same origin and passes the server's Host
 * check, and every other path gets this page, which routes it.
 */
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { Router } from "effect/ui"
import { BrowserHost, BrowserRouter } from "effect/ui/html"
import { App } from "./App.js"
import { AppRoute } from "./routes.js"

export const Main = Layer.suspend(() => {
  const root = document.getElementById("app")
  if (root === null) throw new Error("index.html has no #app")
  return BrowserHost.mount(App, Router.props(AppRoute), root)
}).pipe(Layer.provide([BrowserRouter.layer({ routes: AppRoute }), FetchHttpClient.layer]))

Layer.launch(Main).pipe(Effect.runFork)
