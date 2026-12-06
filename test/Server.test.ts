/**
 * `GET /api/status` over a real Node HTTP server on an ephemeral port, called
 * through the client `HttpApiClient` derives from `AbosApi`. No Python
 * original: the cases follow `CliStatus.test.ts`, and one checks that the API
 * and `abos controls status --format json` give the same data.
 */
import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { ConfigProvider, DateTime, Effect, FileSystem, Layer, Path, type Scope } from "effect"
import { HttpClient, HttpServer } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { NetAddress } from "effect/net"
import { TestClock } from "effect/testing"
import { request } from "node:http"
import { AbosApi } from "../src/Api.js"
import * as Resolutions from "../src/Resolutions.js"
import * as Server from "../src/Server.js"
import { abos, failingFileSystem } from "./cli.js"

/** A fresh, empty data root, removed when the scope closes. */
const dataRoot = Effect.flatMap(FileSystem.FileSystem, (fs) => fs.makeTempDirectoryScoped())

/** Run a test that needs Node's file system and a scope for its temporary directory. */
const node = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/**
 * The API served on an ephemeral port with `env` as its environment, and an
 * `HttpClient` pointed at it. `fileSystem` replaces Node's for the handlers.
 */
const served = (env: Record<string, string>, fileSystem?: Layer.Layer<FileSystem.FileSystem>) =>
  Server.app("127.0.0.1", { disableLogger: true, disableListenLog: true }).pipe(
    Layer.provide(fileSystem ?? Layer.empty),
    Layer.provideMerge(NodeHttpServer.layerTest),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(env)))
  )

/**
 * `GET path` with `host` as the `Host` header, over `node:http`: `fetch`
 * will not send a `Host` it did not derive from the URL.
 */
const withHost = (path: string, host: string) =>
  Effect.gen(function*() {
    const server = yield* HttpServer.HttpServer
    const port = NetAddress.isUnixPathAddress(server.address) ? 0 : server.address.port
    return yield* Effect.callback<{ status: number; body: string }>((resume) => {
      const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
        let body = ""
        res.setEncoding("utf8")
        res.on("data", (chunk: string) => (body += chunk))
        res.on("end", () => resume(Effect.succeed({ status: res.statusCode ?? 0, body })))
      })
      req.on("error", (error) => resume(Effect.die(error)))
      req.end()
    })
  })

/** `GET /api/status`, through the typed client. */
const snapshot = (asOf?: string) =>
  Effect.flatMap(
    HttpApiClient.make(AbosApi),
    (client) => client.status.snapshot({ query: asOf === undefined ? {} : { as_of: asOf } })
  )

/** `GET path`, untyped: the status and the body as sent. */
const raw = (path: string) =>
  Effect.gen(function*() {
    const response = yield* HttpClient.get(path)
    return { status: response.status, body: yield* response.text }
  })

describe("GET /api/status", () => {
  it.effect("answers a yes with ok, the KCI met", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const answer = yield* snapshot("2026-11-26").pipe(Effect.provide(served({ FT_DATA_DIR: root })))
      expect(answer.ok).toBe(true)
      expect(answer.data.as_of).toBe("2026-11-26")
      const [entity, ...rest] = answer.data.entities
      expect(rest).toEqual([])
      expect(entity?.indicators[0]?.verdict).toBe("met")
    })))

  it.effect("answers a no with ok false and keeps its data, still 200", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const answer = yield* snapshot("2026-12-29").pipe(Effect.provide(served({ FT_DATA_DIR: root })))
      expect(answer.ok).toBe(false)
      expect(new Set(answer.data.entities[0]?.runs.map((r) => `${r.control} ${r.state}`))).toEqual(
        new Set(["telco.tax-filing-check.lb missing", "telco.tax-payment-check.lb missing"])
      )
    })))

  it.effect("is as of today in Amsterdam when no date is given", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      // 23:30 UTC on 28 December is the 29th in Amsterdam.
      yield* TestClock.setTime(Date.parse("2026-12-28T23:30:00Z"))
      const answer = yield* snapshot().pipe(Effect.provide(served({ FT_DATA_DIR: root })))
      expect(answer.data.as_of).toBe("2026-12-29")
    })))

  it.effect("refuses a date that does not exist with 400", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const response = yield* raw("/api/status?as_of=2026-02-30").pipe(Effect.provide(served({ FT_DATA_DIR: root })))
      expect(response.status).toBe(400)
    })))

  it.effect("answers missing settings with 503 and the message only", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const response = yield* raw("/api/status?as_of=2026-11-26").pipe(
        Effect.provide(served({ FT_DATA_DIR: root, ABOS_REGISTER: "/secret/register.toml" }))
      )
      expect(response.status).toBe(503)
      expect(JSON.parse(response.body)).toEqual({ _tag: "Unavailable", message: "the policy register cannot be read" })
      expect(response.body).not.toContain("secret")
    })))

  it.effect("answers an unexpected failure with 500 and none of its text", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const response = yield* raw("/api/status?as_of=2026-11-26").pipe(
        Effect.provide(served({ FT_DATA_DIR: root }, failingFileSystem))
      )
      expect(response.status).toBe(500)
      expect(response.body).not.toContain("secret")
    })))

  it.effect("gives the data abos controls status --format json gives", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* dataRoot
      const controls = path.join(root, "telco", "controls")
      yield* fs.makeDirectory(controls, { recursive: true })
      yield* Resolutions.record({
        entity: "TELCO",
        indicator: "telco.tax-checks-on-time",
        control: "telco.tax-filing-check.lb",
        period: "2026-11",
        resolvedBy: "managing-director",
        note: "logged in late",
        recordedAt: DateTime.makeUnsafe("2026-12-29T09:00:00Z")
      }).pipe(Effect.provide(Resolutions.connect(controls)))

      const cli = yield* abos(["controls", "status", "--as-of", "2026-12-29", "--format", "json"], {
        env: { FT_DATA_DIR: root }
      })
      const answer = yield* snapshot("2026-12-29").pipe(Effect.provide(served({ FT_DATA_DIR: root })))
      expect(answer.data).toEqual(JSON.parse(cli.out).data)
      expect(answer.ok).toBe(cli.code === 0)
      expect(answer.data.entities[0]?.indicators[0]?.breaches[0]?.resolution?.resolved_by).toBe("managing-director")
    })))
})

describe("the Host check (DNS rebinding)", () => {
  it.effect("refuses a request naming another host with 403, and sends no data", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const response = yield* withHost("/api/status?as_of=2026-11-26", "rebound.example").pipe(
        Effect.provide(served({ FT_DATA_DIR: root }))
      )
      expect(response.status).toBe(403)
      expect(response.body).not.toContain("entities")
    })))

  it.effect("refuses another host even on the right port", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const response = yield* Effect.gen(function*() {
        const server = yield* HttpServer.HttpServer
        const port = NetAddress.isUnixPathAddress(server.address) ? 0 : server.address.port
        return yield* withHost("/api/status?as_of=2026-11-26", `rebound.example:${port}`)
      }).pipe(Effect.provide(served({ FT_DATA_DIR: root })))
      expect(response.status).toBe(403)
    })))

  it.effect("answers localhost on its own port", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const response = yield* Effect.gen(function*() {
        const server = yield* HttpServer.HttpServer
        const port = NetAddress.isUnixPathAddress(server.address) ? 0 : server.address.port
        return yield* withHost("/api/status?as_of=2026-11-26", `localhost:${port}`)
      }).pipe(Effect.provide(served({ FT_DATA_DIR: root })))
      expect(response.status).toBe(200)
    })))

  it("allows the loopback names and the configured host, with the port", () => {
    expect([...Server.allowedHosts("127.0.0.1", 8787)]).toEqual(
      ["127.0.0.1:8787", "localhost:8787", "[::1]:8787"]
    )
    expect(Server.allowedHosts("::1", 1).has("[::1]:1")).toBe(true)
    expect(Server.allowedHosts("192.0.2.1", 80).has("192.0.2.1:80")).toBe(true)
  })
})

describe("the dashboard's files", () => {
  /** The API with `web` holding an `index.html`, as `dist/web` does after `pnpm build`. */
  const withPage = Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const web = yield* fs.makeTempDirectoryScoped()
    yield* fs.writeFileString(path.join(web, "index.html"), "<!doctype html><title>dashboard</title>")
    return Server.app("127.0.0.1", { web, disableLogger: true, disableListenLog: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({ FT_DATA_DIR: web })))
    )
  })

  it.effect("serves the page at / beside the API", () =>
    node(Effect.gen(function*() {
      const app = yield* withPage
      const [page, api] = yield* Effect.all([raw("/"), raw("/api/status?as_of=2026-11-26")]).pipe(Effect.provide(app))
      expect(page.status).toBe(200)
      expect(page.body).toContain("<title>dashboard</title>")
      expect(api.status).toBe(200)
    })))

  it.effect("refuses the page to another Host too", () =>
    node(Effect.gen(function*() {
      const app = yield* withPage
      const response = yield* withHost("/", "rebound.example").pipe(Effect.provide(app))
      expect(response.status).toBe(403)
      expect(response.body).not.toContain("dashboard")
    })))
})

it("listens on this machine only by default", () => {
  expect(Server.DEFAULT_HOST).toBe("127.0.0.1")
})
