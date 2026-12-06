/**
 * The Cloudflare side of phase 3, as Alchemy resources: a D1 database holding
 * made-up records, and the Worker that serves the API over it with the
 * dashboard as static assets. No Python original.
 *
 * Made-up data only: the database is created from `migrations/` and filled
 * from `seed.sql`; no command writes client data to it (finance-tools ADR-088).
 */
import * as Cloudflare from "@alchemy.run/cloudflare"
import * as SQL from "@alchemy.run/cloudflare/D1/SQL"
import { Config, Effect, Layer, String as Str } from "effect"
import { HttpRouter } from "effect/http"
import { register, routes, services } from "./App.js"

/** Every entity's records: `Records.SCHEMA`, then the made-up seed. */
export const Database = Cloudflare.D1.Database("Records", {
  migrations: "./worker/migrations",
  importFiles: ["./worker/seed.sql"]
})

/**
 * An address no one receives mail at: without `ABOS_ALLOWED_EMAIL`, Access
 * lets no one in, rather than everyone.
 */
export const NOBODY = "nobody@invalid.example"

/**
 * Who may open the Worker: `ABOS_ALLOWED_EMAIL`, after Cloudflare Access has
 * sent that address a one-time code. Not public, the Worker's `workers.dev`
 * URL and its preview URLs included. The address is a deploy secret, so it is
 * not in the repo.
 */
const allowed = Config.String("ABOS_ALLOWED_EMAIL").pipe(Config.withDefault(NOBODY))

/**
 * `GET /api/*` reaches the Worker; every other path is the built dashboard
 * (`pnpm build` writes it to `dist/web`), and a page path such as `/risks`
 * gets its `index.html`, as `abos serve` does.
 */
export default class Abos extends Cloudflare.Worker<Abos>()(
  "Abos",
  Effect.gen(function*() {
    const email = yield* allowed
    return {
      main: import.meta.url,
      assets: {
        directory: "./dist/web",
        notFoundHandling: "single-page-application" as const,
        runWorkerFirst: ["/api/*"]
      },
      access: {
        name: "a-bos",
        policies: [{ decision: "allow" as const, include: [{ email }] }]
      }
    }
  }),
  Effect.gen(function*() {
    const d1 = yield* Cloudflare.D1.QueryDatabase(Database)
    // camelCase names, as `Records.sql` reads them and the files' client gives them.
    const database = SQL.D1Layer(d1, { transformResultNames: Str.snakeToCamel })
    // The register ships with the Worker: one that does not parse is a broken build.
    const policies = yield* Effect.orDie(register)
    const fetch = yield* HttpRouter.toHttpEffect(routes)
    return { fetch: fetch.pipe(Effect.provide(services(policies).pipe(Layer.provide(database)))) }
  }).pipe(Effect.provide(Cloudflare.D1.QueryDatabaseBinding))
) {}
