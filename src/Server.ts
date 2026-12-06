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
import { HttpRouter } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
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

/** Serve the API with Node's HTTP server on `host:port`. */
export const layer = (options: { readonly host: string; readonly port: number }) =>
  HttpRouter.serve(ApiLive).pipe(Layer.provide(NodeHttpServer.layer(createServer, options)))
