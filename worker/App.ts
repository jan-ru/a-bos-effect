/**
 * What the Worker serves, without Cloudflare: `AbosApi` over records in a SQL
 * database (`Records.sql`) and the register this port ships. `Abos.ts` runs
 * it on D1; the tests run it on SQLite.
 */
import { Layer } from "effect"
import { Etag, HttpPlatform } from "effect/http"
import { ApiLive, Policies } from "../src/Handlers.js"
import * as Records from "../src/Records.js"
import * as Register from "../src/Register.js"
import { REGISTER_TOML } from "./register.js"

/** Where a report says the records are kept. */
export const LOCATION = "D1 records"

/** The register the Worker ships; parsed when the Worker starts. */
export const register = Register.parseText(REGISTER_TOML, "fixtures/register.toml")

/** The API's routes, with what any server provides them: the platform (it needs a `FileSystem`) and ETags. */
export const routes = ApiLive.pipe(Layer.provide([HttpPlatform.layer, Etag.layer]))

/** What each request reads: `register`, and the records of the SQL database provided. */
export const services = (policies: Register.Register) => Layer.mergeAll(Records.sql(LOCATION), Policies.fixed(policies))

/**
 * How Cloudflare splits a request between the Worker and the built dashboard:
 * `GET /api/*` reaches the Worker; every other path is a file of `dist/web`
 * (`pnpm build` writes it there), and a page path such as `/risks`, which is
 * no file, gets its `index.html`, as `abos serve` does. Cloudflare applies
 * this, so the tests check the configuration, not a request.
 */
export const assets = {
  directory: "./dist/web",
  notFoundHandling: "single-page-application" as const,
  runWorkerFirst: ["/api/*"]
}
