/** `abos controls record` end to end: the row, the hash, and the exit codes (port of test_cli.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Path, type Scope } from "effect"
import { DatabaseSync } from "node:sqlite"
import { abos, failingFileSystem, type Setup } from "./cli.js"

const CONTROL = "telco.tax-filing-check.vat"
const NOW = "2026-10-23T09:00:00Z"

/** A data root with `telco/controls/evidence/2026-Q3/`, removed when the scope closes. */
const dataRoot = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.makeDirectory(path.join(root, "telco", "controls", "evidence", "2026-Q3"), { recursive: true })
  return root
})

/** Run a test that needs Node's file system and a scope for its temporary directory. */
const node = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** The evidence file `vat.png` in the 2026-Q3 folder, holding `abc`. */
const shot = (root: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(root, "telco", "controls", "evidence", "2026-Q3", "vat.png")
    yield* fs.writeFileString(file, "abc")
    return file
  })

const args = (evidence: string, ...extra: ReadonlyArray<string>): Array<string> => [
  CONTROL,
  "2026-Q3",
  "--due-on",
  "2026-10-23",
  "--evaluated-on",
  "2026-10-23",
  "--result",
  "pass",
  "--evidence",
  evidence,
  "--performed-by",
  "software-agent",
  ...extra
]

const record = (root: string, argv: ReadonlyArray<string>, setup: Setup = {}) =>
  abos(["controls", "record", ...argv], { env: { FT_DATA_DIR: root }, now: NOW, ...setup })

/** The store's rows, read with plain SQLite as Python's test does. */
const rows = (root: string) =>
  Effect.gen(function*() {
    const path = yield* Path.Path
    const db = new DatabaseSync(path.join(root, "telco", "controls", "evaluations.sqlite"))
    try {
      return db.prepare("SELECT control, period, evidence_path, evidence_sha256, supersedes FROM evaluation").all()
    } finally {
      db.close()
    }
  })

describe("abos controls record", () => {
  it.effect("records a run with its evidence hash", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const ran = yield* record(root, args(yield* shot(root)))
      expect([ran.code, ran.out, ran.err]).toEqual([0, `recorded evaluation 1: ${CONTROL} 2026-Q3 pass\n`, ""])
      expect(yield* rows(root)).toEqual([{
        control: CONTROL,
        period: "2026-Q3",
        evidence_path: "evidence/2026-Q3/vat.png",
        evidence_sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        supersedes: null
      }])
    })))

  it.effect("names the row a correction corrects", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const file = yield* shot(root)
      expect((yield* record(root, args(file))).code).toBe(0)
      expect((yield* record(root, args(file, "--supersedes", "1"))).code).toBe(0)
      expect((yield* rows(root)).map((r) => r.supersedes)).toEqual([null, 1])
    })))

  it.effect("exits with an input error on a second original", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const file = yield* shot(root)
      yield* record(root, args(file))
      const ran = yield* record(root, args(file))
      expect(ran.code).toBe(4)
      expect(ran.err).toContain("record a correction")
      expect(yield* rows(root)).toHaveLength(1)
    })))

  it.effect("exits with an input error on evidence outside the store", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* dataRoot
      const stray = path.join(root, "stray.png")
      yield* fs.writeFileString(stray, "abc")
      expect((yield* record(root, args(stray))).code).toBe(4)
    })))

  it.effect("exits with an input error on an unknown control", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const ran = yield* record(root, ["telco.nothing", ...args(`${root}/x.png`).slice(1)])
      expect(ran.code).toBe(4)
      expect(ran.err).toContain("error: the register declares no such control\n")
    })))

  it.effect("calls a bad date a usage error", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const argv = args(`${root}/x.png`)
      argv[argv.indexOf("--due-on") + 1] = "nope"
      const ran = yield* record(root, argv)
      expect(ran.code).toBe(2)
      expect(ran.err).toContain("expected a date (YYYY-MM-DD), got nope")
    })))

  it.effect("exits 1 on an unexpected failure, without its text", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const ran = yield* record(root, args(`${root}/x.png`), { fileSystem: failingFileSystem })
      expect([ran.code, ran.out]).toEqual([1, ""])
      // The user's line names only the type; the cause goes to the log.
      expect(ran.err).toContain("error: unexpected Error; see the log\n")
      expect(ran.err.split("\n").filter((l) => l.startsWith("error:") && l.includes("secret"))).toEqual([])
    })))
})

describe("the boundary (new)", () => {
  it.effect("exits with a configuration error when FT_DATA_DIR is not set", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const ran = yield* abos(["controls", "record", ...args(yield* shot(root))], { now: NOW })
      expect(ran.code).toBe(7)
      expect(ran.err).toContain("error: FT_DATA_DIR is not set: point it at the client-data root\n")
    })))

  it.effect("exits with a configuration error on a register that cannot be read, without its path", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const ran = yield* record(root, args(yield* shot(root)), {
        env: { FT_DATA_DIR: root, ABOS_REGISTER: `${root}/secret/register.toml` }
      })
      expect(ran.code).toBe(7)
      expect(ran.err).toContain("error: the policy register cannot be read\n")
      expect(ran.err).not.toContain("secret")
    })))

  it.effect("shows help with exit 0", () =>
    Effect.gen(function*() {
      const ran = yield* abos(["controls", "record", "--help"])
      expect(ran.code).toBe(0)
      expect(ran.out).toContain("abos controls record")
    }))

  it.effect("calls an unknown command a usage error", () =>
    Effect.map(abos(["controls", "nothing"]), (ran) => expect(ran.code).toBe(2)))
})
