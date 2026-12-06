/**
 * The handlers of `AbosApi`, for any server: `abos serve` on Node, and the
 * Worker on Cloudflare. No Python original.
 *
 * They read the register from `Policies` and the records from `Records`, so
 * they do not know where either is kept; each server provides both. Nothing
 * here imports a Node module.
 */
import { Context, DateTime, Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { AbosApi, type StatusAnswer, Unavailable } from "./Api.js"
import type { ConfigError, StorageError } from "./Errors.js"
import type * as Register from "./Register.js"
import * as Status from "./Status.js"
import * as Store from "./Store.js"
import * as View from "./View.js"
import type { IsoDate } from "./Workdays.js"

/**
 * The policy register, read on every request: `abos serve` rereads its file,
 * so an edited register shows on the next request; a Worker ships its text.
 */
export class Policies extends Context.Service<Policies, Effect.Effect<Register.Register, ConfigError>>()(
  "abos/Policies"
) {
  /** The same register on every request. */
  static readonly fixed = (register: Register.Register) => Layer.succeed(Policies, Effect.succeed(register))
}

/** Today in Amsterdam: a snapshot is as of today unless another date is asked (#2014). */
export const today = Effect.map(DateTime.now, Store.amsterdamDate)

/** An expected failure, as the client sees it: its message, nothing else. */
const unavailable = (error: ConfigError | StorageError) =>
  Effect.logWarning("status_unavailable").pipe(
    Effect.annotateLogs({ error_type: error._tag }),
    Effect.andThen(Effect.fail(new Unavailable({ message: error.message })))
  )

/** The day asked, or today; the register; and the report as of that day. */
const reportAsOf = Effect.fnUntraced(function*(asOf: IsoDate | undefined) {
  const day = asOf ?? (yield* today)
  const register = yield* yield* Policies
  const reports = yield* Status.report(register, day)
  return { day, register, reports }
})

/** The snapshot as of `asOf`, or today in Amsterdam: what `GET /api/status` answers. */
export const snapshot = Effect.fn("Handlers.snapshot")(
  function*(asOf: IsoDate | undefined) {
    const { day, reports } = yield* reportAsOf(asOf)
    return { ok: !reports.some(Status.failed), data: View.asData(reports, day) } satisfies StatusAnswer
  },
  Effect.catchTags({ ConfigError: unavailable, StorageError: unavailable })
)

/** The risks as of `asOf`, or today in Amsterdam: what `GET /api/risks` answers. */
export const risks = Effect.fn("Handlers.risks")(
  function*(asOf: IsoDate | undefined) {
    const { day, register, reports } = yield* reportAsOf(asOf)
    return View.risksData(register, reports, day)
  },
  Effect.catchTags({ ConfigError: unavailable, StorageError: unavailable })
)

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

/**
 * The API's routes and handlers, for any `HttpRouter`. Each request needs
 * `Policies` and `Records`, provided to the router.
 */
export const ApiLive = HttpApiBuilder.layer(AbosApi).pipe(Layer.provide([StatusHandlers, RisksHandlers]))
