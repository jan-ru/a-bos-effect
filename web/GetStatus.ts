/**
 * The dashboard's one query: `GET /api/status`, through the client
 * `HttpApiClient` derives from `AbosApi`, so the browser decodes the answer
 * with the same `StatusData` Schema the server encoded it with.
 */
import { Effect, Schema } from "effect"
import { HttpApiClient } from "effect/http-api"
import { Query } from "effect/ui"
import { AbosApi, StatusAnswer, Unavailable } from "../src/Api.js"
import { IsoDate } from "../src/StatusData.js"

/** No answer this dashboard can read: the server is down, or sent something else. */
export class Unreachable extends Schema.TaggedError<Unreachable>()("Unreachable", {
  message: Schema.String
}) {}

/** The server's 503 keeps its words; anything else is `Unreachable`. */
export const toLoadError = (error: unknown): Unavailable | Unreachable =>
  error instanceof Unavailable
    ? error
    : new Unreachable({ message: "the server could not be reached, or sent an answer this page cannot read" })

export class GetStatus extends Query.Service<GetStatus>()("abos/GetStatus", {
  /** The snapshot's date; `null` is today in Amsterdam, as the server decides it. */
  args: { as_of: Schema.NullOr(IsoDate) },
  success: StatusAnswer,
  error: Schema.Union([Unavailable, Unreachable]),
  staleTime: "30 seconds"
}) {
  /** Requires only an `HttpClient`: the browser's `fetch`, or a test's. */
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* HttpApiClient.make(AbosApi)
    return ({ as_of }) =>
      client.status.snapshot({ query: as_of === null ? {} : { as_of } }).pipe(Effect.mapError(toLoadError))
  }))
}
