/**
 * The HTTP server for `AbosApi`: the handlers, and the Layers that serve them.
 * No Python original.
 *
 * Each request reads the settings and the register afresh, as each CLI run
 * does, so an edited register shows on the next request. The server listens
 * on `127.0.0.1` unless told otherwise: the snapshot is built from client data
 * under `FT_DATA_DIR`, which stays on this machine (finance-tools ADR-088).
 */
import { NodeHttpServer } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import {
  HttpMiddleware,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
  HttpStaticServer
} from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { NetAddress } from "effect/net"
import { createServer } from "node:http"
import { fileURLToPath } from "node:url"
import { AbosApi, type StatusAnswer, Unavailable } from "./Api.js"
import type { ConfigError, StorageError } from "./Errors.js"
import * as Records from "./Records.js"
import * as Settings from "./Settings.js"
import * as Status from "./Status.js"
import * as View from "./View.js"
import type { IsoDate } from "./Workdays.js"

/** The address `abos serve` listens on by default: this machine only. */
export const DEFAULT_HOST = "127.0.0.1"
export const DEFAULT_PORT = 8787

/** An expected failure, as the client sees it: its message, nothing else. */
const unavailable = (error: ConfigError | StorageError) =>
  Effect.logWarning("status_unavailable").pipe(
    Effect.annotateLogs({ error_type: error._tag }),
    Effect.andThen(Effect.fail(new Unavailable({ message: error.message })))
  )

/** The snapshot as of `asOf`, or today in Amsterdam: what `GET /api/status` answers. */
export const snapshot = Effect.fn("Server.snapshot")(
  function*(asOf: IsoDate | undefined) {
    const { day, reports } = yield* reportAsOf(asOf)
    return { ok: !reports.some(Status.failed), data: View.asData(reports, day) } satisfies StatusAnswer
  },
  Effect.catchTags({ ConfigError: unavailable, StorageError: unavailable })
)

/** The risks as of `asOf`, or today in Amsterdam: what `GET /api/risks` answers. */
export const risks = Effect.fn("Server.risks")(
  function*(asOf: IsoDate | undefined) {
    const { day, register, reports } = yield* reportAsOf(asOf)
    return View.risksData(register, reports, day)
  },
  Effect.catchTags({ ConfigError: unavailable, StorageError: unavailable })
)

/** The day asked, or today; the register; and the report as of that day. */
const reportAsOf = Effect.fnUntraced(function*(asOf: IsoDate | undefined) {
  const day = asOf ?? (yield* Settings.today)
  const register = yield* Settings.loadRegister
  const reports = yield* Status.report(register, day)
  return { day, register, reports }
})

const StatusHandlers = HttpApiBuilder.group(
  AbosApi,
  "status",
  (handlers) => handlers.handle("snapshot", ({ query }) => snapshot(query.as_of))
)

const RisksHandlers = HttpApiBuilder.group(
  AbosApi,
  "risks",
  (handlers) => handlers.handle("ratings", ({ query }) => risks(query.as_of))
)

/** The API's routes and handlers, for any `HttpRouter`, reading whichever `Records` is provided. */
export const ApiLive = HttpApiBuilder.layer(AbosApi).pipe(Layer.provide([StatusHandlers, RisksHandlers]))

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

/**
 * The API on whichever `HttpServer` is provided, reading the records under
 * `FT_DATA_DIR` and refusing any `Host` but `host`'s and the loopback names.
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
  // The handlers ask for `Records` per request, so it is provided to the router.
  return HttpRouter.serve(routes, { ...serveOptions, middleware: ownHostOnly(host) }).pipe(
    Layer.provide(Records.files(Settings.dataRoot))
  )
}

/** Serve the API and the dashboard with Node's HTTP server on `host:port`. */
export const layer = (options: { readonly host: string; readonly port: number }) =>
  app(options.host, { web: WEB_ROOT }).pipe(Layer.provide(NodeHttpServer.layer(createServer, options)))
