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
import { HttpMiddleware, HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { NetAddress } from "effect/net"
import { createServer } from "node:http"
import { AbosApi, type StatusAnswer, Unavailable } from "./Api.js"
import type { ConfigError, StorageError } from "./Errors.js"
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
    const day = asOf ?? (yield* Settings.today)
    const reports = yield* Status.report(yield* Settings.loadRegister, yield* Settings.dataRoot, day)
    return { ok: !reports.some(Status.failed), data: View.asData(reports, day) } satisfies StatusAnswer
  },
  Effect.catchTags({ ConfigError: unavailable, StorageError: unavailable })
)

const StatusHandlers = HttpApiBuilder.group(
  AbosApi,
  "status",
  (handlers) => handlers.handle("snapshot", ({ query }) => snapshot(query.as_of))
)

/** The API's routes and handlers, for any `HttpRouter`. */
export const ApiLive = HttpApiBuilder.layer(AbosApi).pipe(Layer.provide(StatusHandlers))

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

/**
 * The API on whichever `HttpServer` is provided, refusing any `Host` but
 * `host`'s and the loopback names. `options` as `HttpRouter.serve` takes them.
 */
export const app = (host: string, options: { readonly disableLogger?: boolean; readonly disableListenLog?: boolean } = {}) =>
  HttpRouter.serve(ApiLive, { ...options, middleware: ownHostOnly(host) })

/** Serve the API with Node's HTTP server on `host:port`. */
export const layer = (options: { readonly host: string; readonly port: number }) =>
  app(options.host).pipe(Layer.provide(NodeHttpServer.layer(createServer, options)))
