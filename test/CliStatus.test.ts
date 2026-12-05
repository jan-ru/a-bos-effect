/** `abos controls status`: text, the ADR-077 envelope, exit 3 on a "no", one envelope on failure (port of test_cli_status.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { DateTime, Effect, FileSystem, Path, type Scope } from "effect"
import * as Resolutions from "../src/Resolutions.js"
import { abos, failingFileSystem, type Setup } from "./cli.js"

/** A fresh, empty data root, removed when the scope closes. */
const dataRoot = Effect.flatMap(FileSystem.FileSystem, (fs) => fs.makeTempDirectoryScoped())

/** Run a test that needs Node's file system and a scope for its temporary directory. */
const node = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const status = (root: string, argv: ReadonlyArray<string>, setup: Setup = {}) =>
  abos(["controls", "status", ...argv], { env: { FT_DATA_DIR: root }, ...setup })

/** Record the LB filing check for `period` through the CLI, at 09:00 UTC on `day`. */
const recordLb = (root: string, period: string, day: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = path.join(root, "telco", "controls", "evidence", period)
    yield* fs.makeDirectory(folder, { recursive: true })
    const shot = path.join(folder, "lb.png")
    yield* fs.writeFileString(shot, "abc")
    const ran = yield* abos(
      ["controls", "record", "telco.tax-filing-check.lb", period, "--due-on", day, "--evaluated-on", day]
        .concat(["--result", "pass", "--evidence", shot, "--performed-by", "software-agent"]),
      { env: { FT_DATA_DIR: root }, now: `${day}T09:00:00Z` }
    )
    expect(ran.code).toBe(0)
  })

describe("text", () => {
  it.effect("calls a KCI with nothing due met, with exit 0", () =>
    node(Effect.gen(function*() {
      const ran = yield* status(yield* dataRoot, ["--as-of", "2026-11-26"])
      expect(ran.code).toBe(0)
      expect(ran.out.startsWith("control status as of 2026-11-26\nTELCO: no evaluations recorded yet\n")).toBe(true)
      expect(ran.out).toContain("KCI telco.tax-checks-on-time: met, 0 of 0 due runs on time")
    })))

  it.effect("calls a missing run a no, with exit 3", () =>
    node(Effect.gen(function*() {
      const ran = yield* status(yield* dataRoot, ["--as-of", "2026-12-29"])
      expect(ran.code).toBe(3)
      expect(ran.out).toContain("telco.tax-filing-check.lb 2026-11: missing (run 2026-12-23, due by 2026-12-28)")
      expect(ran.out).toContain("KCI telco.tax-checks-on-time: breached, 0 of 2 due runs on time")
    })))

  it.effect("calls changed evidence a no", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* dataRoot
      yield* recordLb(root, "2026-11", "2026-12-23")
      yield* fs.writeFileString(path.join(root, "telco", "controls", "evidence", "2026-11", "lb.png"), "x")
      const ran = yield* status(root, ["--as-of", "2026-12-24"])
      expect(ran.code).toBe(3)
      expect(ran.out).toContain("evidence: row 1: evidence evidence/2026-11/lb.png has changed")
    })))

  it.effect("is as of today in Amsterdam when no date is given (new)", () =>
    node(Effect.gen(function*() {
      // 23:30 UTC on 28 December is the 29th in Amsterdam: the LB runs are missing.
      const ran = yield* status(yield* dataRoot, [], { now: "2026-12-28T23:30:00Z" })
      expect(ran.code).toBe(3)
      expect(ran.out.startsWith("control status as of 2026-12-29\n")).toBe(true)
    })))
})

describe("json", () => {
  it.effect("gives a yes as one ok envelope", () =>
    node(Effect.gen(function*() {
      const ran = yield* status(yield* dataRoot, ["--as-of", "2026-11-26", "--format", "json"])
      expect(ran.code).toBe(0)
      const answer = JSON.parse(ran.out)
      expect([answer.version, answer.ok, answer.error]).toEqual([1, true, null])
      const [entity, ...rest] = answer.data.entities
      expect(rest).toEqual([])
      expect(entity.indicators[0].verdict).toBe("met")
      expect(entity.not_computable).toEqual(["telco.tax-return-yearend-check.lb", "telco.tax-return-yearend-check.vat"])
    })))

  it.effect("keeps a no's data", () =>
    node(Effect.gen(function*() {
      const ran = yield* status(yield* dataRoot, ["--as-of", "2026-12-29", "--format", "json"])
      expect(ran.code).toBe(3)
      const answer = JSON.parse(ran.out)
      expect([answer.ok, answer.error.code]).toEqual([false, "checks_failed"])
      const runs: Array<{ control: string; state: string }> = answer.data.entities[0].runs
      expect(new Set(runs.map((r) => `${r.control} ${r.state}`))).toEqual(
        new Set(["telco.tax-filing-check.lb missing", "telco.tax-payment-check.lb missing"])
      )
    })))

  it.effect("gives a typed error as one error envelope", () =>
    node(Effect.gen(function*() {
      const root = yield* dataRoot
      const ran = yield* status(root, ["--format", "json"], {
        env: { FT_DATA_DIR: root, ABOS_REGISTER: "/secret/register.toml" }
      })
      expect(ran.code).toBe(7)
      const answer = JSON.parse(ran.out)
      expect([answer.ok, answer.data, answer.error.code]).toEqual([false, null, "config_error"])
      expect(ran.out).not.toContain("secret")
    })))

  it.effect("gives an unexpected error as one error envelope", () =>
    node(Effect.gen(function*() {
      const ran = yield* status(yield* dataRoot, ["--format", "json"], { fileSystem: failingFileSystem })
      expect(ran.code).toBe(1)
      const answer = JSON.parse(ran.out)
      expect([answer.ok, answer.error.code]).toEqual([false, "unexpected_error"])
      expect(ran.out).not.toContain("secret")
    })))
})

it.effect("creates nothing", () =>
  node(Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const root = yield* dataRoot
    expect((yield* status(root, ["--as-of", "2026-11-26"])).code).toBe(0)
    expect(yield* fs.readDirectory(root)).toEqual([])
  })))

describe("breaches", () => {
  it.effect("lists an unresolved breach under its KCI", () =>
    node(Effect.gen(function*() {
      const ran = yield* status(yield* dataRoot, ["--as-of", "2026-12-29"])
      expect(ran.code).toBe(3)
      expect(ran.out).toContain("  2026\n")
      expect(ran.out).toContain("    breach telco.tax-filing-check.lb 2026-11 (missing) since 2026-12-29: unresolved")
    })))

  it.effect("shows who resolved a breach, and what they did, in text and json", () =>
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

      const text = yield* status(root, ["--as-of", "2026-12-29"])
      expect(text.code).toBe(3) // the payment check is still unresolved
      expect(text.out).toContain(
        "breach telco.tax-filing-check.lb 2026-11 (missing) since 2026-12-29: resolved 2026-12-29 by managing-director: logged in late"
      )

      const json = yield* status(root, ["--as-of", "2026-12-29", "--format", "json"])
      expect(json.code).toBe(3)
      const data = JSON.parse(json.out).data
      expect(data.as_of).toBe("2026-12-29")
      expect(data.entities).toHaveLength(1)
      expect(data.entities[0].years).toEqual([2026])
      expect(data.entities[0].indicators[0].breaches[0]).toEqual({
        control: "telco.tax-filing-check.lb",
        period: "2026-11",
        state: "missing",
        began_on: "2026-12-29",
        resolution: {
          row: 1,
          recorded_at: "2026-12-29T09:00:00+00:00",
          resolved_by: "managing-director",
          note: "logged in late"
        }
      })
    })))
})
