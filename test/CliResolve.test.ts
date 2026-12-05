/** `abos indicators resolve|correct`: only a late run's breach is resolved, ADR-119 §4, §6 (port of test_cli_resolve.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { DateTime, Effect, FileSystem, Option, Path, type Scope } from "effect"
import { readFileSync } from "node:fs"
import * as Cli from "../src/Cli.js"
import * as Resolutions from "../src/Resolutions.js"
import * as Store from "../src/Store.js"
import { abos, type Setup } from "./cli.js"

const KCI = "telco.tax-checks-on-time"
const LB = "telco.tax-filing-check.lb"
/** Today, for every command: Python patches `cli._today` to 31 December. */
const TODAY = "2026-12-31T09:00:00Z"
const LATE = "2026-12-30T09:00:00Z"

/** A data root with `telco/controls/evidence/`, removed when the scope closes. */
const dataRoot = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  const controls = path.join(root, "telco", "controls")
  yield* fs.makeDirectory(path.join(controls, "evidence"), { recursive: true })
  return { root, controls }
})

/** Run a test that needs Node's file system and a scope for its temporary directory. */
const node = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** Record a passed run of `control` in `period` at `at`, with evidence of its own. */
const evaluate = (controls: string, control: string, period: string, at: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const name = `${control}-${period}.png`
    const shot = path.join(controls, "evidence", name)
    yield* fs.writeFileString(shot, period)
    const day = at.slice(0, 10)
    yield* Store.append({
      entity: "TELCO",
      control,
      period,
      dueOn: day,
      evaluatedOn: day,
      result: "pass",
      evidencePath: `evidence/${name}`,
      evidenceSha256: yield* Store.sha256File(shot),
      performedBy: "software-agent"
    }, DateTime.makeUnsafe(at)).pipe(Effect.provide(Store.connect(controls)))
  })

const cli = (root: string, argv: ReadonlyArray<string>, setup: Setup = {}) =>
  abos(["indicators", ...argv], { env: { FT_DATA_DIR: root }, now: TODAY, ...setup })

/** The resolutions in force, far in the future. */
const resolved = (controls: string) => Resolutions.current(controls, "2099-01-01")

const noResolutionFile = (controls: string) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    expect(yield* fs.exists(path.join(controls, Resolutions.FILE))).toBe(false)
  })

describe("resolve", () => {
  it.effect("resolves a late run's breach as by the escalation role", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* dataRoot
      yield* evaluate(controls, LB, "2026-11", LATE)
      const ran = yield* cli(root, ["resolve", KCI, LB, "2026-11", "--note", "logged in late"])
      expect([ran.code, ran.out]).toEqual([0, `recorded resolution 1: ${LB} 2026-11 under ${KCI}\n`])
      const [found, ...rest] = yield* resolved(controls)
      expect(rest).toEqual([])
      expect([found?.period, found?.resolvedBy, found?.note]).toEqual(["2026-11", "managing-director", "logged in late"])
    })))

  it.effect("refuses a missing run until it is recorded", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* dataRoot
      const ran = yield* cli(root, ["resolve", KCI, LB, "2026-11", "--note", "n"])
      expect(ran.code).toBe(4)
      expect(ran.err).toContain("still missing: record its evaluation first")
      yield* noResolutionFile(controls)
    })))

  it.effect("does not call an on-time run a breach", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* dataRoot
      yield* evaluate(controls, LB, "2026-11", "2026-12-23T09:00:00Z")
      const ran = yield* cli(root, ["resolve", KCI, LB, "2026-11", "--note", "n"])
      expect(ran.code).toBe(4)
      expect(ran.err).toContain("not a breach today")
    })))

  it.effect("does not call a run not yet due a breach", () =>
    node(Effect.gen(function*() {
      const { root } = yield* dataRoot
      expect((yield* cli(root, ["resolve", KCI, LB, "2026-12", "--note", "n"])).code).toBe(4)
    })))

  it.effect("resolves a breach once", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* dataRoot
      yield* evaluate(controls, LB, "2026-11", LATE)
      expect((yield* cli(root, ["resolve", KCI, LB, "2026-11", "--note", "n"])).code).toBe(0)
      expect((yield* cli(root, ["resolve", KCI, LB, "2026-11", "--note", "again"])).code).toBe(4)
    })))

  it.effect("refuses an unwatched control and an unknown indicator", () =>
    node(Effect.gen(function*() {
      const { root } = yield* dataRoot
      const unwatched = yield* cli(root, ["resolve", KCI, "telco.tax-return-yearend-check.vat", "2026", "--note", "n"])
      expect(unwatched.code).toBe(4)
      expect(unwatched.err).toContain("does not watch")
      const unknown = yield* cli(root, ["resolve", "no-such-kci", LB, "2026-11", "--note", "n"])
      expect(unknown.code).toBe(4)
      expect(unknown.err).toContain("no such indicator")
    })))

  it.effect("does not take another period of a breached control for its breach", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* dataRoot
      yield* evaluate(controls, LB, "2026-11", LATE)
      expect((yield* cli(root, ["resolve", KCI, LB, "2026-10", "--note", "n"])).code).toBe(4)
      yield* noResolutionFile(controls)
    })))

  it.effect("refuses an indicator without an escalation role", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, controls } = yield* dataRoot
      // Python pops escalate_to from the parsed register; here the test writes a register without it.
      const register = path.join(root, "register.toml")
      yield* fs.writeFileString(register, readFileSync(Cli.DEFAULT_REGISTER, "utf8").replace(/^escalate_to = .*$/gm, ""))
      yield* evaluate(controls, LB, "2026-11", LATE)
      const ran = yield* cli(root, ["resolve", KCI, LB, "2026-11", "--note", "n"], {
        env: { FT_DATA_DIR: root, ABOS_REGISTER: register }
      })
      expect(ran.code).toBe(4)
      expect(ran.err).toContain("names no escalate_to role")
      yield* noResolutionFile(controls)
    })))

  it.effect("refuses a blank note", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* dataRoot
      yield* evaluate(controls, LB, "2026-11", LATE)
      expect((yield* cli(root, ["resolve", KCI, LB, "2026-11", "--note", " "])).code).toBe(4)
    })))

  it.effect("judges the breach as of today in Amsterdam (new)", () =>
    node(Effect.gen(function*() {
      // LB 2026-11 is due by 28 December. At 23:30 UTC on the 28th it is the 29th in
      // Amsterdam: the run recorded late, at 23:00 UTC that day, is a breach.
      const { root, controls } = yield* dataRoot
      yield* evaluate(controls, LB, "2026-11", "2026-12-28T23:00:00Z")
      const ran = yield* cli(root, ["resolve", KCI, LB, "2026-11", "--note", "n"], { now: "2026-12-28T23:30:00Z" })
      expect(ran.code).toBe(0)
    })))
})

describe("correct", () => {
  it.effect("replaces the note", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* dataRoot
      yield* evaluate(controls, LB, "2026-11", LATE)
      expect((yield* cli(root, ["resolve", KCI, LB, "2026-11", "--note", "n"])).code).toBe(0)
      const ran = yield* cli(root, ["correct", KCI, "1", "--note", "the MD logged in"])
      expect([ran.code, ran.out]).toEqual([0, "recorded resolution 2, correcting row 1\n"])
      const [found] = yield* resolved(controls)
      expect(Option.fromNullishOr(found?.note)).toEqual(Option.some("the MD logged in"))
    })))

  it.effect("refuses a correction of nothing", () =>
    node(Effect.gen(function*() {
      const { root } = yield* dataRoot
      expect((yield* cli(root, ["correct", KCI, "1", "--note", "n"])).code).toBe(4)
    })))
})
