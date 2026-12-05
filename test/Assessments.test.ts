/** The assessment input: one row per due date, append-only, corrections per instalment (port of test_assessments.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { DateTime, Effect, FileSystem, Layer, Path, type Scope } from "effect"
import { fileURLToPath } from "node:url"
import * as Assessments from "../src/Assessments.js"
import * as Register from "../src/Register.js"
import * as Store from "../src/Store.js"

const AT = DateTime.makeUnsafe("2027-01-05T09:00:00Z")
const VPB = "telco.tax-payment-check.vpb"
const REGISTER = fileURLToPath(new URL("../fixtures/register.toml", import.meta.url))

/** A fresh `<tmp>/telco/controls/`, removed when the scope closes. */
const client = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const tmp = yield* fs.makeTempDirectoryScoped()
  const controls = path.join(tmp, "telco", "controls")
  yield* fs.makeDirectory(controls, { recursive: true })
  return controls
})

/** Run a test that needs Node's file system and a scope for its temporary directory. */
const node = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/**
 * Run `f` against a fresh assessment file in a fresh client: Python's `conn` fixture.
 * The file's layer closes the connection before the scope removes the directory.
 */
const withFile = <A, E>(
  f: (controls: string) => Effect.Effect<A, E, Assessments.AssessmentStore | FileSystem.FileSystem | Path.Path>
) =>
  node(Effect.gen(function*() {
    const controls = yield* client
    return yield* Effect.provide(f(controls), Assessments.connect(controls))
  }))

/** Record assessment `number` of the VPB check, with `dues` as its instalments. */
const record = (number: string, ...dues: ReadonlyArray<string>) =>
  Assessments.record({
    entity: "TELCO",
    control: VPB,
    assessment: number,
    dueDates: dues,
    receivedOn: "2027-01-05",
    recordedAt: AT
  })

const correct = (supersedes: number, dueOn: string, recordedAt = AT) =>
  Assessments.correct({ supersedes, dueOn, recordedAt })

/** The `SqlError` SQLite refuses a raw statement with, past `record`'s and `correct`'s own guards. */
const refusedRaw = (statement: string) =>
  Effect.flatMap(Assessments.AssessmentStore, (sql) => Effect.flip(sql.unsafe(statement)))

describe("record", () => {
  it.effect("numbers instalments from one", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        expect(yield* record("A1", "2027-01-31", "2027-02-28")).toEqual([1, 2])
        const found = yield* Assessments.current(controls)
        expect(found.map((d) => [d.period, d.dueOn])).toEqual([["A1/1", "2027-01-31"], ["A1/2", "2027-02-28"]])
      })
    ))

  it.effect("refuses an assessment without a due date", () =>
    withFile(() =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(record("A1"))
        expect(error._tag).toBe("RecordRefused")
        expect(error.message).toMatch(/at least one due date/)
      })
    ))

  it.effect("records an assessment once", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        yield* record("A1", "2027-01-31")
        const error = yield* Effect.flip(record("A1", "2027-03-31", "2027-01-31"))
        expect(error.message).toMatch(/already recorded/)
        expect((yield* Assessments.current(controls)).map((d) => d.period)).toEqual(["A1/1"])
      })
    ))

  // Not in test_assessments.py, whose refused recording fails at instalment 1, before anything is written.
  it.effect("writes no instalment when a later one is refused", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        const sql = yield* Assessments.AssessmentStore
        yield* sql`INSERT INTO due_date (event, entity, control, assessment, instalment, due_on, received_on, recorded_at)
                   VALUES ('AssessmentReceived', 'TELCO', ${VPB}, 'A1', 2, '2027-02-28', '2027-01-05', '2027-01-05T09:00:00+00:00')`
        // Instalment 1 is new and goes in; instalment 2 then breaks the index, which must take instalment 1 back out.
        const error = yield* Effect.flip(record("A1", "2027-01-31", "2027-02-28"))
        expect(error.message).toMatch(/already recorded/)
        expect((yield* Assessments.current(controls)).map((d) => d.period)).toEqual(["A1/2"])
      })
    ))

  it.effect("keeps rows append-only", () =>
    withFile(() =>
      Effect.gen(function*() {
        yield* record("A1", "2027-01-31")
        const update = yield* refusedRaw("UPDATE due_date SET due_on = '2027-12-31'")
        expect(String(update.reason.cause)).toMatch(/append-only/)
        const remove = yield* refusedRaw("DELETE FROM due_date")
        expect(String(remove.reason.cause)).toMatch(/append-only/)
      })
    ))

  it.effect("gives no due dates without a file, and creates nothing", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const controls = yield* client
      expect(yield* Assessments.current(controls)).toEqual([])
      expect(yield* fs.exists(path.join(controls, Assessments.FILE))).toBe(false)
    })))
})

describe("correct", () => {
  it.effect("replaces the instalment's due date", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        yield* record("A1", "2027-01-31", "2027-02-28")
        expect(yield* correct(2, "2027-03-01")).toBe(3)
        const found = yield* Assessments.current(controls)
        expect(found.map((d) => [d.period, d.dueOn])).toEqual([["A1/1", "2027-01-31"], ["A1/2", "2027-03-01"]])
      })
    ))

  it.effect("ends a chain at its last correction", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        yield* record("A1", "2027-01-31")
        yield* correct(1, "2027-02-01")
        yield* correct(2, "2027-02-02")
        expect((yield* Assessments.current(controls)).map((d) => d.dueOn)).toEqual(["2027-02-02"])
      })
    ))

  it.effect("corrects a row once", () =>
    withFile(() =>
      Effect.gen(function*() {
        yield* record("A1", "2027-01-31")
        yield* correct(1, "2027-02-01")
        const error = yield* Effect.flip(correct(1, "2027-02-02"))
        expect(error.message).toMatch(/already corrected/)
      })
    ))

  it.effect("refuses a correction of nothing", () =>
    withFile(() =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(correct(9, "2027-02-01"))
        expect(error.message).toMatch(/does not exist/)
      })
    ))

  it.effect("holds the foreign key", () =>
    withFile(() =>
      Effect.gen(function*() {
        const error = yield* refusedRaw(
          `INSERT INTO due_date (event, entity, control, assessment, instalment, due_on,
             received_on, recorded_at, supersedes)
           VALUES ('AssessmentReceived', 'T', 'c', 'a', 1, 'd', 'r', 'x', 99)`
        )
        expect(String(error.reason.cause)).toMatch(/FOREIGN KEY/)
      })
    ))
})

describe("the period of an assessment's run", () => {
  it.effect("is <number>/<instalment>", () =>
    Effect.gen(function*() {
      const register = yield* Register.load(REGISTER)
      const control = yield* Register.find(register, VPB)
      yield* Register.checkPeriod(control, "A1/1")
      yield* Register.checkPeriod(control, "V-2027.01/12")
      for (const bad of ["A1", "A1/0", "A1/x", "/1", "A 1/1"]) {
        const error = yield* Effect.flip(Register.checkPeriod(control, bad))
        expect(error.message).toMatch(/<assessment>\/<instalment>/)
      }
    }).pipe(Effect.provide(NodeServices.layer)))
})

describe("a snapshot", () => {
  it.effect("leaves out a due date recorded after it", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        yield* record("A1", "2027-01-31")
        expect(yield* Assessments.current(controls, "2027-01-04")).toEqual([])
        expect(yield* Assessments.current(controls, "2027-01-05")).toHaveLength(1)
      })
    ))

  it.effect("is not changed by a later correction", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        yield* record("A1", "2027-01-31")
        yield* correct(1, "2027-02-01", DateTime.makeUnsafe("2027-01-20T09:00:00Z"))
        const found = yield* Assessments.current(controls, "2027-01-19")
        expect(found.map((d) => d.dueOn)).toEqual(["2027-01-31"])
      })
    ))
})

// Not in test_assessments.py: the reason each store is its own service.

describe("two stores at once", () => {
  it.effect("writes each to its own file", () =>
    node(Effect.gen(function*() {
      const controls = yield* client
      const both = Layer.mergeAll(Assessments.connect(controls), Store.connect(controls))
      yield* Effect.gen(function*() {
        yield* record("A1", "2027-01-31")
        yield* Store.append({
          entity: "TELCO",
          control: VPB,
          period: "A1/1",
          dueOn: "2027-01-31",
          evaluatedOn: "2027-01-31",
          result: "pass",
          evidencePath: "evidence/vpb.png",
          evidenceSha256: "0".repeat(64),
          performedBy: "software-agent"
        }, AT)
        const assessments = yield* Assessments.AssessmentStore
        const evaluations = yield* Store.EvaluationStore
        expect(yield* assessments`SELECT name FROM sqlite_master WHERE type = 'table'`).toEqual([{ name: "due_date" }])
        expect(yield* evaluations`SELECT name FROM sqlite_master WHERE type = 'table'`).toEqual([{ name: "evaluation" }])
      }).pipe(Effect.provide(both))
      expect(yield* Assessments.current(controls)).toHaveLength(1)
      expect(yield* Store.readRows(controls)).toMatchObject({ _tag: "Some", value: [{ period: "A1/1" }] })
    })))
})
