/** The risk view's query: `GET /api/risks`, as `GetStatus` reads `/api/status`. */
import { Effect, Schema } from "effect"
import { HttpApiClient } from "effect/http-api"
import { Query } from "effect/ui"
import { AbosApi, Unavailable } from "../src/Api.js"
import { IsoDate, RisksData } from "../src/StatusData.js"
import { toLoadError, Unreachable } from "./GetStatus.js"

export class GetRisks extends Query.Service<GetRisks>()("abos/GetRisks", {
  /** The day whose KCIs decide support; `null` is today in Amsterdam. */
  args: { as_of: Schema.NullOr(IsoDate) },
  success: RisksData,
  error: Schema.Union([Unavailable, Unreachable]),
  staleTime: "30 seconds"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const client = yield* HttpApiClient.make(AbosApi)
    return ({ as_of }) =>
      client.risks.ratings({ query: as_of === null ? {} : { as_of } }).pipe(Effect.mapError(toLoadError))
  }))
}
