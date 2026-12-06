/** A snapshot as of a date: the cutoff, the years shown, and breaches until resolved (port of test_snapshot.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { DateTime, Effect, FileSystem, Option, Path, type Scope } from "effect"
import { fileURLToPath } from "node:url"
import * as Records from "../src/Records.js"
import * as Register from "../src/Register.js"
import * as Resolutions from "../src/Resolutions.js"
import * as Status from "../src/Status.js"
import * as Store from "../src/Store.js"

const REGISTER = fileURLToPath(new URL("../fixtures/register.toml", import.meta.url))
const KCI = "telco.tax-checks-on-time"
const LB_FILING = "telco.tax-filing-check.lb"
const LB_PAYMENT = "telco.tax-payment-check.lb"
const VAT_FILING = "telco.tax-filing-check.vat"
const VAT_PAYMENT = "telco.tax-payment-check.vat"
const VPB_FILING = "telco.tax-filing-check.vpb"

const at = (iso: string) => DateTime.makeUnsafe(iso)

/** A fresh data root with `telco/controls/evidence/`, removed when the scope closes. */
const client = Effect.gen(function*() {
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

/** Record a passed run of `control` in `period` at `when`, with evidence of its own. */
const evaluate = (controls: string, control: string, period: string, when: DateTime.Utc) =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const name = `${control}-${period}.png`
    const evidence = path.join(controls, "evidence", name)
    yield* fs.writeFileString(evidence, `${control} ${period}`)
    const day = DateTime.formatIsoDate(when)
    return yield* Store.append({
      entity: "TELCO",
      control,
      period,
      dueOn: day,
      evaluatedOn: day,
      result: "pass",
      evidencePath: `evidence/${name}`,
      evidenceSha256: yield* Store.sha256File(evidence),
      performedBy: "software-agent"
    }, when).pipe(Effect.provide(Store.connect(controls)))
  })

/** Resolve the breach of `control` in `period` under `indicator` at `when`. */
const resolve = (controls: string, control: string, period: string, when: DateTime.Utc, note = "x", indicator = KCI) =>
  Resolutions.record({
    entity: "TELCO",
    indicator,
    control,
    period,
    resolvedBy: "managing-director",
    note,
    recordedAt: when
  }).pipe(Effect.provide(Resolutions.connect(controls)))

/** The TELCO report as of `asOf`, on the real register. */
const snapshot = (root: string, asOf: string) =>
  Effect.gen(function*() {
    const register = yield* Register.load(REGISTER)
    const [found, ...rest] = yield* Status.report(register, asOf).pipe(Effect.provide(Records.at(root)))
    expect(rest).toEqual([])
    if (found === undefined) return yield* Effect.die("the register has no entity")
    return found
  })

const states = (report: Status.EntityReport): Record<string, string> =>
  Object.fromEntries(report.runs.map((s) => [`${s.run.control} ${s.run.period}`, s.state]))

const theKci = (report: Status.EntityReport): Status.IndicatorStatus => {
  const [kci, ...rest] = report.indicators
  expect(rest).toEqual([])
  if (kci === undefined) throw new Error("the register has no indicator")
  return kci
}

const onTimeNovember = (controls: string) =>
  Effect.forEach([LB_FILING, LB_PAYMENT], (c) => evaluate(controls, c, "2026-11", at("2026-12-23T09:00:00Z")))

/** Record every 2026 run after November on time: December's LB, Q4's VAT. */
const restOf2026OnTime = (controls: string) =>
  Effect.gen(function*() {
    for (const c of [LB_FILING, LB_PAYMENT]) yield* evaluate(controls, c, "2026-12", at("2027-01-22T09:00:00Z"))
    for (const c of [VAT_FILING, VAT_PAYMENT]) yield* evaluate(controls, c, "2026-Q4", at("2027-01-25T09:00:00Z"))
  })

describe("the managing director's examples", () => {
  it.effect("at the end of December, has the December and year returns to be submitted", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* client
      yield* onTimeNovember(controls)
      const report = yield* snapshot(root, "2026-12-31")
      expect(report.years).toEqual([2026])
      expect(states(report)).toEqual({
        [`${LB_FILING} 2026-11`]: "on time",
        [`${LB_PAYMENT} 2026-11`]: "on time",
        [`${LB_FILING} 2026-12`]: "to be submitted",
        [`${LB_PAYMENT} 2026-12`]: "to be submitted",
        [`${VAT_FILING} 2026-Q4`]: "to be submitted",
        [`${VAT_PAYMENT} 2026-Q4`]: "to be submitted",
        [`${VPB_FILING} 2026`]: "to be submitted"
      })
      expect(theKci(report).verdict).toBe("met")
    })))

  it.effect("at the end of January, keeps 2026 for its VPB return", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* client
      yield* onTimeNovember(controls)
      yield* restOf2026OnTime(controls)
      const report = yield* snapshot(root, "2027-01-31")
      expect(report.years).toEqual([2026, 2027])
      const s = states(report)
      expect(s[`${LB_FILING} 2026-12`]).toBe("on time")
      expect(s[`${VAT_FILING} 2026-Q4`]).toBe("on time")
      expect(s[`${VPB_FILING} 2026`]).toBe("to be submitted")
      expect(s[`${LB_FILING} 2027-01`]).toBe("to be submitted")
      expect(new Set(report.runs.filter((r) => r.run.period === "2027-01").map((r) => r.run.year))).toEqual(new Set([2027]))
    })))
})

describe("the years shown", () => {
  it.effect("drop a settled earlier year", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* client
      yield* onTimeNovember(controls)
      yield* restOf2026OnTime(controls)
      yield* evaluate(controls, VPB_FILING, "2026", at("2027-05-21T09:00:00Z"))
      const report = yield* snapshot(root, "2027-05-31")
      expect(report.years).toEqual([2027])
      expect(report.runs.every((s) => s.run.year === 2027)).toBe(true)
    })))

  it.effect("keep a year with an unresolved breach", () =>
    node(Effect.gen(function*() {
      // Every 2026 run recorded, one of them late: 2026 stays until the breach is resolved.
      const { root, controls } = yield* client
      yield* evaluate(controls, LB_FILING, "2026-11", at("2026-12-30T09:00:00Z"))
      yield* evaluate(controls, LB_PAYMENT, "2026-11", at("2026-12-23T09:00:00Z"))
      yield* restOf2026OnTime(controls)
      yield* evaluate(controls, VPB_FILING, "2026", at("2027-05-21T09:00:00Z"))
      expect((yield* snapshot(root, "2027-05-31")).years).toEqual([2026, 2027])
      yield* resolve(controls, LB_FILING, "2026-11", at("2027-06-01T09:00:00Z"))
      expect((yield* snapshot(root, "2027-06-01")).years).toEqual([2027])
    })))
})

describe("the cutoff", () => {
  it.effect("leaves out an evaluation recorded after the snapshot", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* client
      yield* evaluate(controls, LB_FILING, "2026-11", at("2026-12-23T09:00:00Z"))
      expect(states(yield* snapshot(root, "2026-12-22"))[`${LB_FILING} 2026-11`]).toBe("to be submitted")
      expect(states(yield* snapshot(root, "2026-12-23"))[`${LB_FILING} 2026-11`]).toBe("on time")
    })))

  it.effect("is the end of the day in Amsterdam", () =>
    node(Effect.gen(function*() {
      // 23:30 UTC on 22 December is 00:30 on the 23rd in Amsterdam.
      const { root, controls } = yield* client
      yield* evaluate(controls, LB_FILING, "2026-11", at("2026-12-22T23:30:00Z"))
      expect(states(yield* snapshot(root, "2026-12-22"))[`${LB_FILING} 2026-11`]).toBe("to be submitted")
    })))

  it.effect("does not check evidence recorded after the snapshot", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, controls } = yield* client
      yield* evaluate(controls, LB_FILING, "2026-11", at("2026-12-23T09:00:00Z"))
      yield* fs.remove(path.join(controls, "evidence", `${LB_FILING}-2026-11.png`))
      expect((yield* snapshot(root, "2026-12-22")).evidence).toEqual([])
      expect((yield* snapshot(root, "2026-12-23")).evidence).toHaveLength(1)
    })))
})

describe("breaches", () => {
  it.effect("begin for a late run the day after its due-by date", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* client
      yield* evaluate(controls, LB_FILING, "2026-11", at("2026-12-30T09:00:00Z"))
      yield* evaluate(controls, LB_PAYMENT, "2026-11", at("2026-12-23T09:00:00Z"))
      const report = yield* snapshot(root, "2026-12-31")
      const kci = theKci(report)
      expect(kci.breaches.map((b) => [b.control, b.period, b.state])).toEqual([[LB_FILING, "2026-11", "late"]])
      const dueBy = report.runs.find((s) => s.run.control === LB_FILING)?.run.dueBy
      expect(dueBy).toBe("2026-12-28")
      expect(kci.breaches[0]?.beganOn).toBe("2026-12-29")
      expect([kci.verdict, kci.breaches[0]?.resolution]).toEqual(["breached", Option.none()])
    })))

  it.effect("are not ended by recording the run late", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* client
      yield* onTimeNovember(controls)
      expect(theKci(yield* snapshot(root, "2027-01-29")).verdict).toBe("breached")
      for (const c of [LB_FILING, LB_PAYMENT]) yield* evaluate(controls, c, "2026-12", at("2027-01-22T09:00:00Z"))
      for (const c of [VAT_FILING, VAT_PAYMENT]) yield* evaluate(controls, c, "2026-Q4", at("2027-01-30T09:00:00Z"))
      const kci = theKci(yield* snapshot(root, "2027-01-31"))
      expect(kci.verdict).toBe("breached")
      expect(new Set(kci.breaches.map((b) => `${b.control} ${b.state}`))).toEqual(
        new Set([`${VAT_FILING} late`, `${VAT_PAYMENT} late`])
      )
    })))

  it.effect("end with a resolution, from the day it is recorded", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* client
      yield* evaluate(controls, LB_FILING, "2026-11", at("2026-12-30T09:00:00Z"))
      yield* evaluate(controls, LB_PAYMENT, "2026-11", at("2026-12-23T09:00:00Z"))
      yield* resolve(controls, LB_FILING, "2026-11", at("2027-01-04T09:00:00Z"), "login")
      const before = theKci(yield* snapshot(root, "2027-01-03"))
      const after = theKci(yield* snapshot(root, "2027-01-04"))
      expect([before.verdict, before.breaches[0]?.resolution]).toEqual(["breached", Option.none()])
      expect(after.verdict).toBe("met")
      const resolution = Option.getOrThrow(after.breaches[0]?.resolution ?? Option.none())
      expect([resolution.note, resolution.resolvedBy]).toEqual(["login", "managing-director"])
      expect([after.onTime, after.due]).toEqual([1, 2]) // resolved, the late run is still late
    })))

  it.effect("are not ended by a resolution of another run", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* client
      yield* evaluate(controls, LB_FILING, "2026-11", at("2026-12-30T09:00:00Z"))
      yield* evaluate(controls, LB_PAYMENT, "2026-11", at("2026-12-23T09:00:00Z"))
      yield* resolve(controls, LB_PAYMENT, "2026-11", at("2027-01-04T09:00:00Z"))
      yield* resolve(controls, LB_FILING, "2026-10", at("2027-01-04T09:00:00Z"))
      expect(theKci(yield* snapshot(root, "2027-01-05")).verdict).toBe("breached")
    })))

  it.effect("are not ended by a resolution under another indicator", () =>
    node(Effect.gen(function*() {
      const { root, controls } = yield* client
      yield* evaluate(controls, LB_FILING, "2026-11", at("2026-12-30T09:00:00Z"))
      yield* evaluate(controls, LB_PAYMENT, "2026-11", at("2026-12-23T09:00:00Z"))
      yield* resolve(controls, LB_FILING, "2026-11", at("2027-01-04T09:00:00Z"), "x", "another-kci")
      expect(theKci(yield* snapshot(root, "2027-01-05")).verdict).toBe("breached")
    })))

  it.effect("include a missing run", () =>
    node(Effect.gen(function*() {
      const { root } = yield* client
      const kci = theKci(yield* snapshot(root, "2026-12-31"))
      expect(new Set(kci.breaches.map((b) => `${b.control} ${b.state}`))).toEqual(
        new Set([`${LB_FILING} missing`, `${LB_PAYMENT} missing`])
      )
      expect(kci.verdict).toBe("breached")
    })))
})
