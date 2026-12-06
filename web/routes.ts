/**
 * The dashboard's routes. The date is in the URL (`?as_of=2026-12-29`), so a
 * link or a reload shows the same day; without it, a page follows today. A
 * date that is not a real one is dropped from the URL, as if absent.
 *
 * In a file of their own: the pages print links from them, and `App`
 * imports the pages.
 */
import { Schema } from "effect"
import { Route } from "effect/ui"
import { IsoDate } from "../src/StatusData.js"

const AsOf = { as_of: Schema.optional(IsoDate) }

export const AppRoute = Route.union({
  Status: Route.make("/", { search: AsOf }),
  Risks: Route.make("/risks", { search: AsOf }),
  NotFound: Route.make("/*")
})
export type AppRoute = typeof AppRoute.Type
