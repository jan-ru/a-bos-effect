/** Runs due, on time or not, and the KCI's verdict (port of test_status.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { DateTime, Effect, FileSystem, Layer, Option, Path, type Scope } from "effect"
import { fileURLToPath } from "node:url"
import * as Assessments from "../src/Assessments.js"
import * as Records from "../src/Records.js"
import * as Register from "../src/Register.js"
import * as Status from "../src/Status.js"
import * as Store from "../src/Store.js"

const REGISTER = fileURLToPath(new URL("../fixtures/register.toml", import.meta.url))

/** A control with no schedule but what `fields` give it. */
const control = (fields: Partial<Register.Control> & Pick<Register.Control, "id">): Register.Control => ({
  entity: "X",
  period: Option.none(),
  trigger: Option.none(),
  deadlineMonthsAfter: Option.none(),
  runWorkingDaysBefore: Option.none(),
  linkedOn: Option.none(),
  risk: Option.none(),
  ...fields
})

const VAT = control({
  id: "vat",
  period: Option.some("quarter"),
  deadlineMonthsAfter: Option.some(1),
  runWorkingDaysBefore: Option.some(5),
  linkedOn: Option.some("2026-01-01")
})
const VPB_PAY = control({
  id: "vpb-pay",
  trigger: Option.some("assessment-received"),
  runWorkingDaysBefore: Option.some(5),
  linkedOn: Option.some("2026-01-01")
})
const YEAR_END = control({ id: "year-end", trigger: Option.some("statements-compiled") })
const Q3: Status.Run = {
  control: "vat",
  period: "2026-Q3",
  deadline: "2026-10-31",
  runOn: "2026-10-26",
  dueBy: "2026-10-28",
  year: 2026
}

const row = (id: number, recordedAt: string, extra: { supersedes?: number; result?: string } = {}): Store.Row => ({
  id,
  control: "vat",
  period: "2026-Q3",
  result: extra.result ?? "pass",
  evidencePath: "evidence/2026-Q3/x.png",
  evidenceSha256: "0".repeat(64),
  recordedAt: DateTime.makeUnsafe(recordedAt),
  supersedes: Option.fromNullishOr(extra.supersedes)
})

const status = (run: Status.Run, state: Status.RunState, result?: string): Status.RunStatus => ({
  run,
  state,
  result: Option.fromNullishOr(result),
  recordedOn: Option.none()
})

/** Run a test that needs Node's file system and a scope for its temporary directory. */
const node = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe("runs", () => {
  it("are the quarters that have ended", () => {
    const found = Status.runs(VAT, 2, "2026-10-26")
    expect(found.map((r) => [r.period, r.runOn, r.dueBy])).toEqual([
      ["2025-Q4", "2026-01-26", "2026-01-28"],
      ["2026-Q1", "2026-04-22", "2026-04-24"],
      ["2026-Q2", "2026-07-24", "2026-07-28"],
      ["2026-Q3", "2026-10-26", "2026-10-28"]
    ])
  })

  it("leave out a run before the control was linked", () => {
    expect(Status.runs({ ...VAT, linkedOn: Option.some("2026-10-27") }, 2, "2026-12-30")).toEqual([])
    const onTheDay = { ...VAT, linkedOn: Option.some("2026-10-26") }
    expect(Status.runs(onTheDay, 2, "2026-12-30").map((r) => r.period)).toEqual(["2026-Q3"])
  })

  it("show a period on its last day, before its run date", () => {
    const last = Status.runs(VAT, 2, "2026-12-31").at(-1)
    expect([last?.period, last?.runOn, last?.year]).toEqual(["2026-Q4", "2027-01-25", 2026])
    expect(Status.runs(VAT, 2, "2026-12-30").at(-1)?.period).toBe("2026-Q3")
  })

  it("put a year's deadline five months on", () => {
    const vpb = { ...VAT, period: Option.some("year" as const), deadlineMonthsAfter: Option.some(5) }
    expect(Status.runs(vpb, 2, "2026-12-31").map((r) => [r.period, r.deadline, r.runOn, r.year])).toEqual([
      ["2025", "2026-05-31", "2026-05-22", 2025],
      ["2026", "2027-05-31", "2027-05-24", 2026]
    ])
  })

  it("give a month twelve labels", () => {
    const lb = { ...VAT, period: Option.some("month" as const) }
    expect(Status.runs(lb, 2, "2026-03-31").map((r) => r.period)).toEqual(["2025-12", "2026-01", "2026-02", "2026-03"])
  })

  it("are none for a triggered control", () => {
    expect(Status.runs(VPB_PAY, 2, "2026-12-31")).toEqual([])
  })
})

describe("judge", () => {
  it("counts a run recorded by its due-by date as on time", () => {
    expect(Status.judge(Q3, [row(1, "2026-10-28T15:00:00Z")], "2026-11-01")).toEqual({
      run: Q3,
      state: "on time",
      result: Option.some("pass"),
      recordedOn: Option.some("2026-10-28")
    })
  })

  it("takes the due-by date as a date in Amsterdam", () => {
    // 23:30 UTC on the due-by date is already the next day in Amsterdam: late.
    const found = Status.judge(Q3, [row(1, "2026-10-28T23:30:00Z")], "2026-11-01")
    expect([found.state, found.recordedOn]).toEqual(["late", Option.some("2026-10-29")])
  })

  it("does not make a late run on time for a correction", () => {
    const late = row(1, "2026-10-30T09:00:00Z", { result: "fail" })
    const fixed = row(2, "2026-10-27T09:00:00Z", { supersedes: 1 })
    expect(Status.judge(Q3, [late, fixed], "2026-11-01")).toEqual({
      run: Q3,
      state: "late",
      result: Option.some("pass"),
      recordedOn: Option.some("2026-10-30")
    })
  })

  it("finds the original whatever the row order", () => {
    const late = row(1, "2026-10-30T09:00:00Z", { result: "fail" })
    const fixed = row(2, "2026-10-27T09:00:00Z", { supersedes: 1 })
    expect(Status.judge(Q3, [fixed, late], "2026-11-01").state).toBe("late")
  })

  it("gives the result at the end of the chain", () => {
    const rows = [
      row(1, "2026-10-26T09:00:00Z", { result: "fail" }),
      row(2, "2026-10-27T09:00:00Z", { supersedes: 1, result: "pass" }),
      row(3, "2026-10-27T10:00:00Z", { supersedes: 2, result: "fail" })
    ]
    expect(Status.judge(Q3, rows, "2026-11-01").result).toEqual(Option.some("fail"))
  })

  it("calls nothing recorded to be submitted, then missing", () => {
    expect(Status.judge(Q3, [], "2026-10-28").state).toBe("to be submitted")
    expect(Status.judge(Q3, [], "2026-10-29").state).toBe("missing")
  })

  it("does not count another period", () => {
    const other = { ...row(1, "2026-10-26T00:00:00Z"), period: "2026-Q2" }
    expect(Status.judge(Q3, [other], "2026-11-01").state).toBe("missing")
  })
})

const indicator = (...controls: ReadonlyArray<string>): Register.Indicator => ({
  id: "kci",
  entity: "X",
  controls,
  graceWorkingDays: 2,
  escalateTo: Option.none()
})

describe("indicatorStatus", () => {
  const controls = new Map([["vat", VAT], ["vpb-pay", VPB_PAY], ["year-end", YEAR_END]])

  it("is met when every due run is on time", () => {
    const onTime = status(Q3, "on time", "fail") // a failed check that ran is on time
    const found = Status.indicatorStatus(indicator("vat"), [onTime], controls)
    expect([found.verdict, found.due, found.onTime]).toEqual(["met", 1, 1])
  })

  it.each(["missing", "late"] as const)("is breached by a %s run", (state) => {
    expect(Status.indicatorStatus(indicator("vat"), [status(Q3, state)], controls).verdict).toBe("breached")
  })

  it("does not count a run that is not yet due", () => {
    const found = Status.indicatorStatus(indicator("vat"), [status(Q3, "to be submitted")], controls)
    expect([found.verdict, found.due]).toEqual(["met", 0])
  })

  it("is incomplete, never met, while it watches a triggered control", () => {
    const found = Status.indicatorStatus(indicator("vat", "year-end"), [status(Q3, "on time", "pass")], controls)
    expect([found.verdict, found.notComputable]).toEqual(["incomplete", ["year-end"]])
  })

  it("can compute an assessment-triggered control", () => {
    const found = Status.indicatorStatus(indicator("vat", "vpb-pay"), [status(Q3, "on time", "pass")], controls)
    expect([found.verdict, found.notComputable]).toEqual(["met", []])
  })

  it("puts a breach above incomplete", () => {
    const found = Status.indicatorStatus(indicator("vat", "year-end"), [status(Q3, "missing")], controls)
    expect(found.verdict).toBe("breached")
  })
})

describe("evidenceProblems", () => {
  it.effect("reports a missing and a changed file", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const tmp = yield* fs.makeTempDirectoryScoped()
      const good = path.join(tmp, "evidence", "good.png")
      yield* fs.makeDirectory(path.join(tmp, "evidence"))
      yield* fs.writeFileString(good, "abc")
      const rows: ReadonlyArray<Store.Row> = [
        { ...row(1, "2026-10-26T00:00:00Z"), evidencePath: "evidence/good.png", evidenceSha256: yield* Store.sha256File(good) },
        { ...row(2, "2026-07-24T00:00:00Z"), period: "2026-Q2", evidencePath: "evidence/gone.png" }
      ]
      expect(yield* Records.evidenceProblems(tmp, rows)).toEqual(["row 2: evidence evidence/gone.png is missing"])
      yield* fs.writeFileString(good, "abd")
      expect((yield* Records.evidenceProblems(tmp, rows))[0]).toBe("row 1: evidence evidence/good.png has changed")
    })))
})

/** The report of every entity in the real register, with `dataRoot` as the data root. */
const reportOn = (dataRoot: string, asOf: string) =>
  Effect.flatMap(Register.load(REGISTER), (register) => Status.report(register, asOf)).pipe(Effect.provide(Records.at(dataRoot)))

describe("a report from records held elsewhere", () => {
  // No disk: the records come from the `Records` service, as on a server without files.
  it.effect("reads the evaluations, due dates, resolutions and evidence through Records", () =>
    Effect.gen(function*() {
      const asked: Array<string> = []
      const records = Layer.succeed(
        Records.Records,
        Records.Records.of({
          evaluations: (entity) => {
            asked.push(`evaluations ${entity}`)
            return Effect.succeed(Option.some({
              location: "memory:X",
              // The second is recorded after the day asked, so the report leaves it out.
              rows: [row(1, "2026-10-26T00:00:00Z"), row(2, "2026-11-30T00:00:00Z", { supersedes: 1, result: "fail" })]
            }))
          },
          dueDates: (entity, asOf) => Effect.sync(() => (asked.push(`due dates ${entity} ${asOf}`), [])),
          resolutions: (entity, asOf) => Effect.sync(() => (asked.push(`resolutions ${entity} ${asOf}`), [])),
          evidenceProblems: (entity, rows) =>
            Effect.succeed([`${entity}: ${rows.map((r) => r.id).join(",")} checked elsewhere`])
        })
      )
      const register = yield* Register.load(REGISTER).pipe(Effect.provide(NodeServices.layer))
      const report = yield* Status.entityReport("X", { ...register, controls: new Map([["vat", VAT]]), indicators: [] }, "2026-11-26")
        .pipe(Effect.provide(records))

      expect(asked).toEqual(["evaluations X", "due dates X 2026-11-26", "resolutions X 2026-11-26"])
      expect(report.store).toEqual(Option.some("memory:X"))
      expect(report.evidence).toEqual(["X: 1 checked elsewhere"])
      const q3 = report.runs.find((s) => s.run.period === "2026-Q3")
      expect([q3?.state, q3?.result]).toEqual(["on time", Option.some("pass")])
    }))
})

describe("the real register", () => {  it.effect("has no TELCO run due on 2026-11-26, and the KCI met", () =>
    node(Effect.gen(function*() {
      // LB 2026-10's run date (23 Nov) is before the controls were linked (24 Nov).
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const tmp = yield* fs.makeTempDirectoryScoped()
      const [report, ...rest] = yield* reportOn(tmp, "2026-11-26")
      expect(rest).toEqual([])
      expect([report?.entity, report?.store, report?.runs]).toEqual(["TELCO", Option.none(), []])
      const [kci] = report?.indicators ?? []
      expect([kci?.verdict, kci?.due, kci?.notComputable]).toEqual(["met", 0, []])
      expect(report !== undefined && Status.failed(report)).toBe(false)
      expect(yield* fs.exists(path.join(tmp, "telco"))).toBe(false) // a report creates nothing
    })))

  it.effect.each(["2026-12-28", "2026-12-29"])("has the first LB runs fall due after Christmas: %s", (today) =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const [report] = yield* reportOn(yield* fs.makeTempDirectoryScoped(), today)
      const expected = today === "2026-12-28" ? "to be submitted" : "missing"
      expect(report?.runs.map((s) => [s.run.control, s.run.period, s.state])).toEqual([
        ["telco.tax-filing-check.lb", "2026-11", expected],
        ["telco.tax-payment-check.lb", "2026-11", expected]
      ])
      expect(report !== undefined && Status.failed(report)).toBe(expected === "missing")
    })))
})

const due = (assessment: string, instalment: number, dueOn: string, controlId = "vpb-pay"): Assessments.DueDate => ({
  control: controlId,
  assessment,
  instalment,
  dueOn,
  period: `${assessment}/${instalment}`
})

describe("assessmentRuns", () => {
  it("gives one run per due date, counted back from it", () => {
    const found = Status.assessmentRuns(VPB_PAY, [due("A1", 2, "2027-02-28"), due("A1", 1, "2027-01-31")], 2)
    expect(found.map((r) => [r.period, r.deadline, r.runOn, r.dueBy, r.year])).toEqual([
      ["A1/1", "2027-01-31", "2027-01-25", "2027-01-27", 2027],
      ["A1/2", "2027-02-28", "2027-02-22", "2027-02-24", 2027]
    ])
  })

  it("takes only its own control's due dates", () => {
    const dues = [due("A1", 1, "2027-01-31"), due("B1", 1, "2027-01-31", "other")]
    expect(Status.assessmentRuns(VPB_PAY, dues, 2).map((r) => r.period)).toEqual(["A1/1"])
  })

  it("leaves out a run before the control was linked", () => {
    const late = { ...VPB_PAY, linkedOn: Option.some("2027-01-26") }
    expect(Status.assessmentRuns(late, [due("A1", 1, "2027-01-31")], 2)).toEqual([])
  })

  it.effect("are read by the report from the recorded due dates", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const tmp = yield* fs.makeTempDirectoryScoped()
      const controls = path.join(tmp, "telco", "controls")
      yield* fs.makeDirectory(controls, { recursive: true })
      yield* Assessments.record({
        entity: "TELCO",
        control: "telco.tax-payment-check.vpb",
        assessment: "A1",
        dueDates: ["2027-01-31"],
        receivedOn: "2027-01-05",
        recordedAt: DateTime.makeUnsafe("2027-01-05T00:00:00Z")
      }).pipe(Effect.provide(Assessments.connect(controls)))
      const [report] = yield* reportOn(tmp, "2027-01-28")
      const vpb = report?.runs.filter((s) => s.run.control === "telco.tax-payment-check.vpb") ?? []
      expect(vpb.map((s) => [s.run.period, s.state])).toEqual([["A1/1", "missing"]])
      expect(report?.triggered).not.toContain("telco.tax-payment-check.vpb")
    })))
})

const inYear = (year: number, state: Status.RunState) => status({ ...Q3, year }, state)

describe("shownYears", () => {
  it("shows an earlier year with a missing run, even unwatched", () => {
    expect(Status.shownYears([inYear(2025, "missing")], [], "2026-03-01")).toEqual([2025, 2026])
  })

  it("does not show an earlier settled year", () => {
    expect(Status.shownYears([inYear(2025, "late")], [], "2026-03-01")).toEqual([2026])
  })
})
