/** The evidence store refuses what ADR-115 forbids, and `append` what the schema cannot (port of test_store.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem, Option, Path } from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import * as Store from "../src/Store.js"

const AT = new Date("2026-11-26T09:00:00Z")

const evaluation = (overrides: Partial<Store.Evaluation> = {}): Store.Evaluation => ({
  entity: "TELCO",
  control: "telco.tax-filing-check.vat",
  period: "2026-Q3",
  dueOn: "2026-10-23",
  evaluatedOn: "2026-10-23",
  result: "pass",
  evidencePath: "evidence/2026-Q3/vat.png",
  evidenceSha256: "0".repeat(64),
  performedBy: "software-agent",
  accessBy: Option.none(),
  note: Option.none(),
  supersedes: Option.none(),
  ...overrides
})

/** A fresh client tree, `<tmp>/telco/controls/evidence/2026-Q3/`, removed when the scope closes. */
const client = Effect.gen(function*() {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const tmp = yield* fs.makeTempDirectoryScoped()
  const controls = path.join(tmp, "telco", "controls")
  yield* fs.makeDirectory(path.join(controls, "evidence", "2026-Q3"), { recursive: true })
  return { tmp, controls }
})

/** Write `bytes` to `file`. */
const write = (file: string, bytes: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) => fs.writeFileString(file, bytes))

/**
 * Run `f` against a fresh store in a fresh client: Python's `conn` fixture.
 * The store's layer closes the connection before the scope removes the directory.
 */
const withStore = <A, E>(
  f: (controls: string) => Effect.Effect<A, E, SqlClient.SqlClient | FileSystem.FileSystem | Path.Path>
) =>
  Effect.gen(function*() {
    const { controls } = yield* client
    return yield* f(controls).pipe(Effect.provide(Store.connect(controls)))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** What SQLite itself said, which the driver keeps as the cause of the `SqlError`. */
const sqliteSaid = (error: SqlError.SqlError): string =>
  `${error.message} ${error.reason.cause instanceof Error ? error.reason.cause.message : String(error.reason.cause)}`

/** Run a raw statement past `append`, and return the error SQLite refuses it with. */
const refusedRaw = (statement: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    return yield* Effect.flip(sql.unsafe(statement))
  })

describe("connect", () => {
  it.effect("refuses a missing controls directory and does not make it", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { tmp } = yield* client
      const missing = path.join(tmp, "elsewhere", "controls")
      const error = yield* Effect.flip(Effect.provide(Effect.void, Store.connect(missing)))
      expect(error._tag).toBe("RecordRefused")
      expect(error.message).toMatch(/no controls directory/)
      expect(yield* fs.exists(missing)).toBe(false)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect("turns foreign keys on", () =>
    withStore(() =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        expect(yield* sql`PRAGMA foreign_keys`).toEqual([{ foreign_keys: 1 }])
      })
    ))

  it.effect("keeps the rows when opened twice", () =>
    Effect.gen(function*() {
      const { controls } = yield* client
      yield* Effect.provide(Store.append(evaluation(), AT), Store.connect(controls))
      const count = yield* Effect.provide(
        Effect.flatMap(SqlClient.SqlClient, (sql) => sql`SELECT count(*) AS n FROM evaluation`),
        Store.connect(controls)
      )
      expect(count).toEqual([{ n: 1 }])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
})

describe("append", () => {
  it.effect("writes a row as given", () =>
    withStore(() =>
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const id = yield* Store.append(evaluation({ accessBy: Option.some("managing-director") }), AT)
        const got = yield* sql`
          SELECT event, control, period, due_on, result, access_by, recorded_at
          FROM evaluation WHERE id = ${id}`
        expect(got).toEqual([{
          event: "ControlEvaluated",
          control: "telco.tax-filing-check.vat",
          period: "2026-Q3",
          due_on: "2026-10-23",
          result: "pass",
          access_by: "managing-director",
          recorded_at: "2026-11-26T09:00:00+00:00"
        }])
      })
    ))

  it.effect("refuses a second original of a run", () =>
    withStore(() =>
      Effect.gen(function*() {
        yield* Store.append(evaluation(), AT)
        const error = yield* Effect.flip(Store.append(evaluation({ result: "fail" }), AT))
        expect(error._tag).toBe("RecordRefused")
        expect(error.message).toMatch(/record a correction/)
      })
    ))

  it.effect("chains corrections", () =>
    withStore(() =>
      Effect.gen(function*() {
        const first = yield* Store.append(evaluation({ result: "fail" }), AT)
        const second = yield* Store.append(evaluation({ supersedes: Option.some(first) }), AT)
        const third = yield* Store.append(evaluation({ supersedes: Option.some(second) }), AT)
        expect([first, second, third]).toEqual([1, 2, 3])
      })
    ))

  it.effect("corrects a row once", () =>
    withStore(() =>
      Effect.gen(function*() {
        const first = yield* Store.append(evaluation({ result: "fail" }), AT)
        yield* Store.append(evaluation({ supersedes: Option.some(first) }), AT)
        const error = yield* Effect.flip(Store.append(evaluation({ supersedes: Option.some(first) }), AT))
        expect(error.message).toMatch(/record a correction/)
      })
    ))

  it.effect("refuses a correction of another run", () =>
    withStore(() =>
      Effect.gen(function*() {
        const first = yield* Store.append(evaluation(), AT)
        const otherPeriod = yield* Effect.flip(
          Store.append(evaluation({ period: "2026-Q4", supersedes: Option.some(first) }), AT)
        )
        expect(otherPeriod.message).toMatch(/same control and period/)
        const otherControl = yield* Effect.flip(
          Store.append(evaluation({ control: "telco.tax-payment-check.vat", supersedes: Option.some(first) }), AT)
        )
        expect(otherControl.message).toMatch(/same control and period/)
      })
    ))

  it.effect("refuses a correction of nothing", () =>
    withStore(() =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(Store.append(evaluation({ supersedes: Option.some(99) }), AT))
        expect(error.message).toMatch(/does not exist/)
      })
    ))

  it.effect("has the foreign key refuse a dangling supersedes, past append's own guard", () =>
    withStore(() =>
      Effect.gen(function*() {
        const error = yield* refusedRaw(
          `INSERT INTO evaluation (event, entity, control, period, due_on, evaluated_on,
             result, evidence_path, evidence_sha256, performed_by, recorded_at, supersedes)
           VALUES ('ControlEvaluated', 'TELCO', 'c', 'p', 'd', 'd', 'pass', 'e', 'h',
             'software-agent', 'r', 99)`
        )
        expect(sqliteSaid(error)).toMatch(/FOREIGN KEY/)
      })
    ))

  it.effect("keeps rows append-only", () =>
    withStore(() =>
      Effect.gen(function*() {
        yield* Store.append(evaluation(), AT)
        expect(sqliteSaid(yield* refusedRaw("UPDATE evaluation SET result = 'fail'"))).toMatch(/append-only/)
        expect(sqliteSaid(yield* refusedRaw("DELETE FROM evaluation"))).toMatch(/append-only/)
      })
    ))
})

describe("evidence", () => {
  it.effect("references a file under evidence/ from controls/", () =>
    withStore((controls) =>
      Effect.gen(function*() {
        const path = yield* Path.Path
        const shot = path.join(controls, "evidence", "2026-Q3", "vat.png")
        yield* write(shot, "png")
        expect(yield* Store.evidenceReference(controls, shot)).toBe("evidence/2026-Q3/vat.png")
      })
    ))

  it.effect.each(["outside.png", "controls/stray.png", "controls/evidence/nope.png"])(
    "refuses anything else: %s",
    (where) =>
      Effect.gen(function*() {
        const path = yield* Path.Path
        const { tmp, controls } = yield* client
        const target = path.join(tmp, "telco", ...where.split("/"))
        if (!where.endsWith("nope.png")) yield* write(target, "png")
        const error = yield* Effect.flip(Store.evidenceReference(controls, target))
        expect(error.message).toMatch(/not a file under/)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  )

  it.effect("hashes the bytes", () =>
    Effect.gen(function*() {
      const path = yield* Path.Path
      const { tmp } = yield* client
      const shot = path.join(tmp, "shot.png")
      yield* write(shot, "abc")
      expect(yield* Store.sha256File(shot)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
})

describe("the read side", () => {
  it.effect("gives None without a store, and creates nothing", () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { controls } = yield* client
      expect(yield* Store.readRows(controls)).toEqual(Option.none())
      expect(yield* fs.exists(path.join(controls, Store.STORE))).toBe(false)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

  it.effect("reads rows back oldest first", () =>
    withStore((controls) =>
      Effect.gen(function*() {
        const first = yield* Store.append(evaluation({ result: "fail" }), AT)
        yield* Store.append(evaluation({ supersedes: Option.some(first) }), AT)
        const rows = Option.getOrThrow(yield* Store.readRows(controls))
        expect(rows.map((r) => [r.id, r.result, r.supersedes, r.recordedAt])).toEqual([
          [1, "fail", Option.none(), AT],
          [2, "pass", Option.some(1), AT]
        ])
      })
    ))

  it.effect("opens a read connection that refuses writes", () =>
    withStore((controls) =>
      Effect.gen(function*() {
        const path = yield* Path.Path
        const error = yield* Effect.provide(
          refusedRaw("CREATE TABLE intruder (x)"),
          Store.openReadOnly(path.join(controls, Store.STORE))
        )
        expect(sqliteSaid(error)).toMatch(/readonly/)
      })
    ))
})

// Not in test_store.py: these pin down the two conversions the port adds.

describe("recordedBy", () => {
  it("counts a row by its date in Amsterdam, not in UTC", () => {
    const lateEvening = new Date("2026-11-26T23:30:00Z") // 27 November, 00:30 in Amsterdam
    expect(Store.recordedBy(lateEvening, "2026-11-26")).toBe(false)
    expect(Store.recordedBy(lateEvening, "2026-11-27")).toBe(true)
  })
})

describe("isoformat", () => {
  it("writes what Python's isoformat writes for an aware UTC datetime", () => {
    expect(Store.isoformat(AT)).toBe("2026-11-26T09:00:00+00:00")
    expect(Store.isoformat(new Date("2026-11-26T09:00:00.120Z"))).toBe("2026-11-26T09:00:00.120000+00:00")
  })
})
