/**
 * The browser entry: mounts the dashboard and provides only the platform,
 * `fetch`. The page is served by `abos serve`, so `/api/status` is the same
 * origin and passes the server's Host check.
 */
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { BrowserHost } from "effect/ui/html"
import { Dashboard } from "./Dashboard.js"

export const Main = Layer.suspend(() => {
  const root = document.getElementById("app")
  if (root === null) throw new Error("index.html has no #app")
  return BrowserHost.mount(Dashboard, {}, root)
}).pipe(Layer.provide(FetchHttpClient.layer))

Layer.launch(Main).pipe(Effect.runFork)
