/** `abos assessments record|correct` (port of TestCommands in test_assessments.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Path, type Scope } from "effect"
import * as Assessments from "../src/Assessments.js"
import { abos } from "./cli.js"

const VPB = "telco.tax-payment-check.vpb"
const NOW = "2027-01-05T09:00:00Z"

/** A data root with `telco/controls/`, removed when the scope closes. */
const dataRoot = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  const controls = path.join(root, "telco", "controls")
  yield* fs.makeDirectory(controls, { recursive: true })
  return { root, controls }
})

/** Run a test that needs Node's file system and a scope for its temporary directory. */
const node = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const cli = (root: string, ...argv: ReadonlyArray<string>) =>
  abos(["assessments", ...argv], { env: { FT_DATA_DIR: root }, now: NOW })

describe("abos assessments", () => {
  it.effect("records, then corrects", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* dataRoot
      const dues = ["--due-on", "2027-01-31", "--due-on", "2027-02-28"]
      const recorded = yield* cli(root, "record", VPB, "A1", ...dues, "--received-on", "2027-01-05")
      expect([recorded.code, recorded.out]).toEqual([0, "recorded 2 due date(s) of assessment A1: rows 1-2\n"])
      const corrected = yield* cli(root, "correct", VPB, "2", "--due-on", "2027-03-01")
      expect([corrected.code, corrected.out]).toEqual([0, "recorded due date 3, correcting row 2\n"])
      expect((yield* Assessments.current(controls)).map((d) => d.dueOn)).toEqual(["2027-01-31", "2027-03-01"])
    })))

  it.effect("refuses a control not scheduled by assessments", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, controls } = yield* dataRoot
      const ran = yield* cli(
        root,
        "record",
        "telco.tax-filing-check.vat",
        "A1",
        "--due-on",
        "2027-01-31",
        "--received-on",
        "2027-01-05"
      )
      expect(ran.code).toBe(4)
      expect(ran.err).toContain("error: the control is not scheduled by assessments\n")
      expect(yield* fs.exists(path.join(controls, Assessments.FILE))).toBe(false)
    })))

  it.effect("calls a second recording an input error", () =>
    node(Effect.gen(function*() {
      const { root } = yield* dataRoot
      const argv = ["record", VPB, "A1", "--due-on", "2027-01-31", "--received-on", "2027-01-05"]
      expect((yield* cli(root, ...argv)).code).toBe(0)
      expect((yield* cli(root, ...argv)).code).toBe(4)
    })))

  it.effect("needs at least one due date (new)", () =>
    node(Effect.gen(function*() {
      const { root } = yield* dataRoot
      expect((yield* cli(root, "record", VPB, "A1", "--received-on", "2027-01-05")).code).toBe(2)
    })))
})
