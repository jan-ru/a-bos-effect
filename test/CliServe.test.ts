/**
 * `abos serve`: the command around `Server.layer`. No Python original. These
 * run in real time (`it.live`): they open real sockets and wait on them.
 */
import { NodeServices } from "@effect/platform-node"
import { expect, it } from "@effect/vitest"
import { Duration, Effect, Fiber, FileSystem, Schedule } from "effect"
import { createServer, type Server } from "node:net"
import { abos } from "./cli.js"

/** A TCP server holding a free port on 127.0.0.1 until the scope closes. */
const occupied = Effect.acquireRelease(
  Effect.callback<Server>((resume) => {
    const server = createServer()
    server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)))
  }),
  (server) => Effect.callback<void>((resume) => void server.close(() => resume(Effect.void)))
)

const portOf = (server: Server): number => {
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("no TCP address")
  return address.port
}

/** A port that was free a moment ago. */
const freePort = Effect.scoped(Effect.map(occupied, portOf))

it.live("refuses a port out of range as a usage error", () =>
  Effect.gen(function*() {
    const ran = yield* abos(["serve", "--port", "70000"])
    expect(ran.code).toBe(2)
    expect(ran.err).toContain("expected a port (0-65535), got 70000")
  }).pipe(Effect.provide(NodeServices.layer)))

it.live("reports a port in use as a configuration error, exit 7", () =>
  Effect.gen(function*() {
    const port = portOf(yield* occupied)
    const ran = yield* abos(["serve", "--port", String(port)]).pipe(Effect.timeout("10 seconds"))
    expect(ran.code).toBe(7)
    expect(ran.err).toContain(`error: cannot listen on 127.0.0.1:${port}`)
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

it.live("warns when told to listen beyond this machine", () =>
  Effect.gen(function*() {
    // Not an address this machine has, so nothing is opened: the warning comes first.
    const ran = yield* abos(["serve", "--host", "192.0.2.1", "--port", "0"]).pipe(Effect.timeout("10 seconds"))
    expect(ran.code).toBe(7)
    expect(ran.err).toContain("serving_beyond_this_machine")
  }).pipe(Effect.provide(NodeServices.layer)))

it.live("serves GET /api/status until interrupted", () =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.makeTempDirectoryScoped()
    const port = yield* freePort
    const running = yield* Effect.forkChild(abos(["serve", "--port", String(port)], { env: { FT_DATA_DIR: root } }))
    const body = yield* Effect.tryPromise(() =>
      fetch(`http://127.0.0.1:${port}/api/status?as_of=2026-11-26`).then((r) => r.json() as Promise<unknown>)
    ).pipe(Effect.retry({ schedule: Schedule.spaced(Duration.millis(100)), times: 50 }))
    expect(body).toMatchObject({ ok: true, data: { as_of: "2026-11-26" } })
    yield* Fiber.interrupt(running)
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
