/**
 * `abos serve`: `AbosApi`'s handlers (`Handlers.ts`) on Node's HTTP server,
 * with the dashboard. No Python original.
 *
 * Each request reads the settings and the register afresh, as each CLI run
 * does, so an edited register shows on the next request. The server listens
 * on `127.0.0.1` unless told otherwise: the snapshot is built from client data
 * under `FT_DATA_DIR`, which stays on this machine (finance-tools ADR-088).
 */
import { NodeHttpServer } from "@effect/platform-node"
import { Effect, type FileSystem, Layer, type Path } from "effect"
import {
  HttpMiddleware,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
  HttpStaticServer
} from "effect/http"
import { NetAddress } from "effect/net"
import { createServer } from "node:http"
import { fileURLToPath } from "node:url"
import { ApiLive, Policies } from "./Handlers.js"
import * as Records from "./Records.js"
import * as Settings from "./Settings.js"

/** The address `abos serve` listens on by default: this machine only. */
export const DEFAULT_HOST = "127.0.0.1"
export const DEFAULT_PORT = 8787

/** The names this machine answers to on the loopback interface. */
const LOOPBACK_NAMES = ["127.0.0.1", "localhost", "[::1]"]

/** A host as a `Host` header writes it: an IPv6 address in brackets. */
const headerName = (host: string): string => (host.includes(":") && !host.startsWith("[") ? `[${host}]` : host)

/**
 * The `Host` values a request may carry: the loopback names and `host`, each
 * with the port the server actually listens on.
 */
export const allowedHosts = (host: string, port: number): ReadonlySet<string> =>
  new Set([...LOOPBACK_NAMES, headerName(host).toLowerCase()].map((name) => `${name}:${port}`))

/**
 * Refuse, with `403`, a request whose `Host` is not this server's own address.
 *
 * Against DNS rebinding: a web page can point its own domain at `127.0.0.1`,
 * and the browser then lets it read this server's answers as its own. Its
 * requests still carry that domain in `Host`, so they are refused here. No
 * CORS headers are sent, so a page on another origin cannot read an answer
 * either; and the API only reads, so there is nothing for it to forge.
 */
const ownHostOnly = (host: string) =>
  HttpMiddleware.make((app) =>
    Effect.gen(function*() {
      const server = yield* HttpServer.HttpServer
      const request = yield* HttpServerRequest.HttpServerRequest
      const given = request.headers["host"]?.toLowerCase()
      const allowed = NetAddress.isUnixPathAddress(server.address)
        ? new Set<string>()
        : allowedHosts(host, server.address.port)
      if (given === undefined || !allowed.has(given)) {
        yield* Effect.logWarning("request_refused_host").pipe(Effect.annotateLogs({ host: given ?? "" }))
        return HttpServerResponse.text("refused: unknown Host", { status: 403 })
      }
      return yield* app
    })
  )

/** The built dashboard, `dist/web`: next to this module once compiled to `dist/Server.js`. */
export const WEB_ROOT = fileURLToPath(new URL("./web/", import.meta.url))

/** The register at `ABOS_REGISTER`, or the copy this port ships, reread on every request. */
const registerFile = Layer.effect(
  Policies,
  Effect.map(
    Effect.context<FileSystem.FileSystem | Path.Path>(),
    (disk) => Settings.loadRegister.pipe(Effect.provideContext(disk))
  )
)

/**
 * The API on whichever `HttpServer` is provided, reading the register and the
 * records under `FT_DATA_DIR`, and refusing any `Host` but `host`'s and the loopback names.
 * With `web`, the files under it are served too, `/` being its `index.html`:
 * the dashboard, on the API's own origin. The other options as
 * `HttpRouter.serve` takes them.
 */
export const app = (host: string, options: {
  readonly web?: string
  readonly disableLogger?: boolean
  readonly disableListenLog?: boolean
} = {}) => {
  const { web, ...serveOptions } = options
  // `spa`: a path that is not a file, such as `/risks`, gets `index.html`, and
  // the page routes it, so a link or a reload opens the right page.
  const routes = web === undefined ? ApiLive : Layer.merge(ApiLive, HttpStaticServer.layer({ root: web, spa: true }))
  // The handlers ask for `Policies` and `Records` per request, so both are provided to the router.
  return HttpRouter.serve(routes, { ...serveOptions, middleware: ownHostOnly(host) }).pipe(
    Layer.provide([Records.files(Settings.dataRoot), registerFile])
  )
}

/** Serve the API and the dashboard with Node's HTTP server on `host:port`. */
export const layer = (options: { readonly host: string; readonly port: number }) =>
  app(options.host, { web: WEB_ROOT }).pipe(Layer.provide(NodeHttpServer.layer(createServer, options)))
