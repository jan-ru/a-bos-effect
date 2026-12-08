/**
 * The Worker's files and what it serves, without Cloudflare: its migration is
 * `Records.SCHEMA`, its register is the fixture, and its API over the made-up
 * seed (on SQLite, as D1 is) answers as `abos serve` would.
 */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from "effect"
import { HttpRouter } from "effect/http"
import { readFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import { StatusAnswer } from "../src/Api.js"
import * as Records from "../src/Records.js"
import * as Store from "../src/Store.js"
import { access, NOBODY } from "../worker/Access.js"
import { assets, LOCATION, register, routes, services } from "../worker/App.js"
import { REGISTER_TOML } from "../worker/register.js"

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8").replaceAll("\r\n", "\n")

const MIGRATION = read("../worker/migrations/0001_records.sql")
const SEED = read("../worker/seed.sql")

describe("the Worker's files", () => {
  it("migrate to Records.SCHEMA", () => {
    // Applied once and never edited: when the schema changes, add a migration instead.
    const statements = MIGRATION.replace(/^--.*\n/gm, "").trim()
    expect(statements).toBe(`${Records.SCHEMA.join(";\n\n")};`)
  })

  it("deploy only when started by hand", () => {
    // A push or a pull request must never deploy: the workflow's only trigger is workflow_dispatch.
    const workflow = read("../.github/workflows/deploy.yml")
    const triggers = /^on:\n((?: {2}.*\n)+)/m.exec(workflow)?.[1] ?? ""
    expect(triggers.split("\n").filter((line) => /^ {2}\S/.test(line))).toEqual(["  workflow_dispatch:"])
  })

  it("ship the register this port ships", () => {
    // After editing fixtures/register.toml: node scripts/worker-register.mjs
    expect(REGISTER_TOML).toBe(read("../fixtures/register.toml"))
  })
})

/** A database as the Worker's would be: migrated, then seeded `times` over. */
const seeded = (times: number) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(yield* fs.makeTempDirectoryScoped(), "d1.sqlite")
    const db = new DatabaseSync(file)
    db.exec(MIGRATION)
    for (let i = 0; i < times; i++) db.exec(SEED)
    db.close()
    return file
  })

/** `GET path` from the Worker's app on `file`, as JSON. */
const get = (file: string, path: string) =>
  Effect.gen(function*() {
    const policies = yield* register
    const app = Layer.mergeAll(routes, services(policies)).pipe(
      Layer.provide([Store.openReadOnly(file), NodeServices.layer])
    )
    const { handler, dispose } = HttpRouter.toWebHandler(app, { disableLogger: true })
    const response = yield* Effect.promise(() => handler(new Request(`http://worker${path}`)))
    const body: unknown = yield* Effect.promise(() => response.json())
    yield* Effect.promise(dispose)
    return { status: response.status, body }
  })

/** `GET path`'s snapshot, decoded with the API's own Schema, as the dashboard decodes it. */
const status = (file: string, path: string) =>
  Effect.flatMap(get(file, path), ({ body }) => Schema.decodeUnknownEffect(StatusAnswer)(body))

const runsOf = (answer: StatusAnswer) =>
  Object.fromEntries(answer.data.entities.flatMap((e) => e.runs.map((r) => [`${r.control} ${r.period}`, r.state])))

describe("the Worker's API over the made-up seed", () => {
  it.effect("says yes today: November's wage-tax return on time, the evidence as recorded", () =>
    Effect.gen(function*() {
      const file = yield* seeded(1)
      expect((yield* get(file, "/api/status?as_of=2026-12-06")).status).toBe(200)
      const answer = yield* status(file, "/api/status?as_of=2026-12-06")
      expect(answer.ok).toBe(true)
      expect(answer.data.entities.map((e) => [e.store, e.evidence_problems])).toEqual([[LOCATION, []]])
      expect(runsOf(answer)).toMatchObject({
        "telco.tax-filing-check.lb 2026-11": "on time",
        "telco.tax-payment-check.lb 2026-11": "on time"
      })
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect("says no once December's returns fall due unrecorded", () =>
    Effect.gen(function*() {
      const file = yield* seeded(1)
      const answer = yield* status(file, "/api/status?as_of=2027-01-29")
      expect(answer.ok).toBe(false)
      expect(runsOf(answer)["telco.tax-filing-check.lb 2026-12"]).toBe("missing")
      // The VPB assessment's instalment is a run of the payment check, due on its own date.
      expect(Object.keys(runsOf(answer)).some((run) => run.startsWith("telco.tax-payment-check.vpb"))).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect("serves the risks, and seeding twice changes nothing", () =>
    Effect.gen(function*() {
      const once = yield* get(yield* seeded(1), "/api/risks?as_of=2027-01-29")
      const twice = yield* get(yield* seeded(2), "/api/risks?as_of=2027-01-29")
      expect(once.status).toBe(200)
      expect(twice.body).toEqual(once.body)
      const statusTwice = yield* status(yield* seeded(2), "/api/status?as_of=2026-12-06")
      expect(statusTwice.ok).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
})

/** The Access policy the Worker deploys with, given its environment. */
const policyWith = (env: Record<string, string>) =>
  access.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env))))

/** Every address the policy lets in. */
const allowedIn = (policy: Effect.Success<typeof access>) =>
  policy.policies.flatMap((p) => (p.decision === "allow" ? p.include.map((i) => i.email) : []))

describe("the Worker's Access policy", () => {
  it.effect("lets in only ABOS_ALLOWED_EMAIL", () =>
    Effect.gen(function*() {
      const policy = yield* policyWith({ ABOS_ALLOWED_EMAIL: "owner@example.com" })
      expect(allowedIn(policy)).toEqual(["owner@example.com"])
    }))

  it.effect("lets no one in without ABOS_ALLOWED_EMAIL, rather than everyone", () =>
    Effect.gen(function*() {
      const policy = yield* policyWith({})
      expect(policy.policies).toHaveLength(1)
      expect(allowedIn(policy)).toEqual([NOBODY])
      // `.example` is reserved (RFC 2606): no one can register it, so no one receives that mail.
      expect(NOBODY).toMatch(/@[^@]+\.example$/)
    }))

  it.effect("lets no one in when ABOS_ALLOWED_EMAIL is blank", () =>
    Effect.gen(function*() {
      expect(allowedIn(yield* policyWith({ ABOS_ALLOWED_EMAIL: "" }))).toEqual([NOBODY])
      expect(allowedIn(yield* policyWith({ ABOS_ALLOWED_EMAIL: "  " }))).toEqual([NOBODY])
    }))

  it("is the policy the Worker deploys with", () => {
    // Abos.ts needs Cloudflare to load, so its wiring is read, not run.
    const worker = read("../worker/Abos.ts")
    expect(worker).toContain(`import { access } from "./Access.js"`)
    expect(worker).toMatch(/^\s*access: yield\* access$/m)
    expect(worker).not.toContain("ABOS_ALLOWED_EMAIL")
  })
})

describe("the Worker's routing", () => {
  it("sends /api/* to the Worker and every other path to the dashboard, a page path to index.html", () => {
    expect(assets.runWorkerFirst).toEqual(["/api/*"])
    expect(assets.notFoundHandling).toBe("single-page-application")
  })

  it("serves the dashboard from where pnpm build writes it", () => {
    // web/vite.config.ts: root web/, outDir ../dist/web.
    expect(read("../web/vite.config.ts")).toContain(`outDir: "../dist/web"`)
    expect(assets.directory).toBe("./dist/web")
  })

  it("has every endpoint of the API under /api/, so each reaches the Worker", () => {
    const paths = [...read("../src/Api.ts").matchAll(/HttpApiEndpoint\.\w+\(\s*"[^"]*",\s*"([^"]+)"/g)].map((m) => m[1])
    expect(paths.length).toBeGreaterThan(0)
    expect(paths.filter((p) => !p!.startsWith("/api/"))).toEqual([])
  })

  it("is the routing the Worker deploys with", () => {
    // Abos.ts needs Cloudflare to load, so its wiring is read, not run.
    const worker = read("../worker/Abos.ts")
    expect(worker).toMatch(/^import \{ assets, [^}]*\} from "\.\/App\.js"$/m)
    expect(worker).toMatch(/^\s*assets,$/m)
    expect(worker).not.toContain("runWorkerFirst")
  })
})
