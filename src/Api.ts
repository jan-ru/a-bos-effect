/**
 * The HTTP API the dashboard reads: one definition, which the server
 * implements (`Server.ts`) and a client derives its calls from
 * (`HttpApiClient.make(AbosApi)`). No Python original.
 *
 * Read-only: recording stays with the CLI. `GET /api/status` is
 * `abos controls status --format json` over HTTP: the same snapshot, typed
 * by `StatusData`, and `ok: false` for the same "no" (a breached KCI, or
 * evidence that does not hold). A "no" is still `200`: the request worked.
 */
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { IsoDate, StatusData } from "./StatusData.js"

/** The snapshot, and whether its answer is yes. */
export const StatusAnswer = Schema.Struct({
  ok: Schema.Boolean,
  data: StatusData
})
export type StatusAnswer = typeof StatusAnswer.Type

/**
 * The settings or the stores cannot be read: `FT_DATA_DIR` unset, the register
 * unreadable, a store that will not open. Only the message is sent, never the
 * underlying error's fields: they can hold paths (R-OC-6).
 */
export class Unavailable extends Schema.TaggedError<Unavailable>()("Unavailable", {
  message: Schema.String
}) {}

export class AbosApi extends HttpApi.make("abos").add(
  HttpApiGroup.make("status").add(
    HttpApiEndpoint.get("snapshot", "/api/status", {
      /** The snapshot's date; today in Amsterdam when omitted. */
      query: { as_of: Schema.optionalKey(IsoDate) },
      success: StatusAnswer,
      error: Unavailable.pipe(HttpApiSchema.status(503))
    })
  )
) {}
