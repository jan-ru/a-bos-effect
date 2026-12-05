/** The evidence store refuses what ADR-115 forbids, and `append` what the schema cannot (port of test_store.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { DateTime, Effect, FileSystem, Option, Path, type Scope } from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import { mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Store from "../src/Store.js"

const AT = DateTime.makeUnsafe("2026-11-26T09:00:00Z")

/** A synthetic evaluation; `overrides` replace fields. No client data. */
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

/** Run a test that needs Node's file system and a scope for its temporary directory. */
const node = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** Run `effect` against the store in `controls`; the store is closed when `effect` ends. */
const inStore = <A, E, R>(controls: string, effect: Effect.Effect<A, E, R>) =>
  Effect.provide(effect, Store.connect(controls))

/**
 * Run `f` against a fresh store in a fresh client: Python's `conn` fixture.
 * The store's layer closes the connection before the scope removes the directory.
 */
const withStore = <A, E>(
  f: (controls: string) => Effect.Effect<A, E, Store.EvaluationStore | FileSystem.FileSystem | Path.Path>
) =>
  node(Effect.gen(function*() {
    const { controls } = yield* client
    return yield* inStore(controls, f(controls))
  }))

/** The `SqlError` SQLite refuses a raw statement with, run on `sql` past `append`'s own guards. */
const refused = (sql: SqlClient.SqlClient, statement: string) => Effect.flip(sql.unsafe(statement))

/** Run a raw statement on the evaluation store, and return the `SqlError` SQLite refuses it with. */
const refusedRaw = (statement: string) => Effect.flatMap(Store.EvaluationStore, (sql) => refused(sql, statement))

/** What SQLite itself said, which the driver keeps as the cause of the reason. */
const sqliteSaid = (error: SqlError.SqlError): string => String(error.reason.cause)

describe("connect", () => {
  it.effect("refuses a missing controls directory and does not make it", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { tmp } = yield* client
      const missing = path.join(tmp, "elsewhere", "controls")
      const error = yield* Effect.flip(inStore(missing, Effect.void))
      expect(error._tag).toBe("RecordRefused")
      expect(error.message).toMatch(/no controls directory/)
      expect(yield* fs.exists(missing)).toBe(false)
    })))

  it.effect("turns foreign keys on", () =>
    withStore(() =>
      Effect.gen(function*() {
        const sql = yield* Store.EvaluationStore
        expect(yield* sql`PRAGMA foreign_keys`).toEqual([{ foreign_keys: 1 }])
      })
    ))

  it.effect("keeps the rows when opened twice", () =>
    node(Effect.gen(function*() {
      const { controls } = yield* client
      yield* inStore(controls, Store.append(evaluation(), AT))
      const count = yield* inStore(
        controls,
        Effect.flatMap(Store.EvaluationStore, (sql) => sql`SELECT count(*) AS n FROM evaluation`)
      )
      expect(count).toEqual([{ n: 1 }])
    })))

  it.effect("leaves one file, with no WAL beside it", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const { controls } = yield* client
      yield* inStore(controls, Store.append(evaluation(), AT))
      expect((yield* fs.readDirectory(controls)).toSorted()).toEqual(["evaluations.sqlite", "evidence"])
    })))

  it.effect("fails with a StorageError, not a SqlError, when the file cannot be opened", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { controls } = yield* client
      yield* fs.makeDirectory(path.join(controls, Store.STORE)) // a directory where the file should be
      const error = yield* Effect.flip(inStore(controls, Effect.void))
      expect(error._tag).toBe("StorageError")
      expect(error.cause).toMatchObject({ _tag: "SqlError" })
    })))
})

describe("append", () => {
  it.effect("writes a row as given", () =>
    withStore(() =>
      Effect.gen(function*() {
        const sql = yield* Store.EvaluationStore
        const id = yield* Store.append(evaluation({ accessBy: "managing-director" }), AT)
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

  it.effect("refuses a second original of a run, keeping the constraint failure as its cause", () =>
    withStore(() =>
      Effect.gen(function*() {
        yield* Store.append(evaluation(), AT)
        const error = yield* Effect.flip(Store.append(evaluation({ result: "fail" }), AT))
        expect(error._tag).toBe("RecordRefused")
        expect(error.message).toMatch(/record a correction/)
        expect(error.cause).toMatchObject({ _tag: "SqlError" })
      })
    ))

  it.effect("chains corrections", () =>
    withStore(() =>
      Effect.gen(function*() {
        const first = yield* Store.append(evaluation({ result: "fail" }), AT)
        const second = yield* Store.append(evaluation({ supersedes: first }), AT)
        const third = yield* Store.append(evaluation({ supersedes: second }), AT)
        expect([first, second, third]).toEqual([1, 2, 3])
      })
    ))

  it.effect("corrects a row once", () =>
    withStore(() =>
      Effect.gen(function*() {
        const first = yield* Store.append(evaluation({ result: "fail" }), AT)
        yield* Store.append(evaluation({ supersedes: first }), AT)
        const error = yield* Effect.flip(Store.append(evaluation({ supersedes: first }), AT))
        expect(error.message).toMatch(/record a correction/)
      })
    ))

  it.effect("refuses a correction of another run", () =>
    withStore(() =>
      Effect.gen(function*() {
        const first = yield* Store.append(evaluation(), AT)
        const otherPeriod = yield* Effect.flip(Store.append(evaluation({ period: "2026-Q4", supersedes: first }), AT))
        expect(otherPeriod.message).toMatch(/same control and period/)
        const otherControl = yield* Effect.flip(
          Store.append(evaluation({ control: "telco.tax-payment-check.vat", supersedes: first }), AT)
        )
        expect(otherControl.message).toMatch(/same control and period/)
      })
    ))

  it.effect("refuses a correction of nothing", () =>
    withStore(() =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(Store.append(evaluation({ supersedes: 99 }), AT))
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
        expect(error.reason._tag).toBe("ConstraintError")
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

/** Whether this machine lets a test make a symlink: Windows needs Developer Mode or admin for one. */
const canSymlink = (() => {
  try {
    const dir = mkdtempSync(join(tmpdir(), "abos-link-"))
    try {
      symlinkSync(join(dir, "target"), join(dir, "link"))
      return true
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  } catch {
    return false
  }
})()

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

  it.effect("takes a file whose name starts with two dots", () =>
    node(Effect.gen(function*() {
      const path = yield* Path.Path
      const { controls } = yield* client
      const shot = path.join(controls, "evidence", "..vat.png")
      yield* write(shot, "png")
      expect(yield* Store.evidenceReference(controls, shot)).toBe("evidence/..vat.png")
    })))

  it.effect.each(["outside.png", "controls/stray.png", "controls/evidence/nope.png"])(
    "refuses anything else: %s",
    (where) =>
      node(Effect.gen(function*() {
        const path = yield* Path.Path
        const { tmp, controls } = yield* client
        const target = path.join(tmp, "telco", ...where.split("/"))
        if (!where.endsWith("nope.png")) yield* write(target, "png")
        const error = yield* Effect.flip(Store.evidenceReference(controls, target))
        expect(error.message).toMatch(/not a file under/)
      }))
  )

  it.effect("refuses the evidence directory itself", () =>
    node(Effect.gen(function*() {
      const path = yield* Path.Path
      const { controls } = yield* client
      const error = yield* Effect.flip(Store.evidenceReference(controls, path.join(controls, "evidence", "2026-Q3")))
      expect(error.message).toMatch(/not a file under/)
    })))

  it.effect.skipIf(!canSymlink)("refuses a link inside evidence/ that points outside it", () =>
    node(Effect.gen(function*() {
      const path = yield* Path.Path
      const { tmp, controls } = yield* client
      const outside = path.join(tmp, "telco", "outside.png")
      yield* write(outside, "png")
      const link = path.join(controls, "evidence", "2026-Q3", "link.png")
      symlinkSync(outside, link)
      const error = yield* Effect.flip(Store.evidenceReference(controls, link))
      expect(error.message).toMatch(/not a file under/)
    })))

  it.effect("hashes the bytes", () =>
    node(Effect.gen(function*() {
      const path = yield* Path.Path
      const { tmp } = yield* client
      const shot = path.join(tmp, "shot.png")
      yield* write(shot, "abc")
      expect(yield* Store.sha256File(shot)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    })))
})

describe("the read side", () => {
  it.effect("gives None without a store, and creates nothing", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { controls } = yield* client
      expect(yield* Store.readRows(controls)).toEqual(Option.none())
      expect(yield* fs.exists(path.join(controls, Store.STORE))).toBe(false)
    })))

  it.effect("reads rows back oldest first", () =>
    withStore((controls) =>
      Effect.gen(function*() {
        const first = yield* Store.append(evaluation({ result: "fail" }), AT)
        yield* Store.append(evaluation({ supersedes: first }), AT)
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
          Effect.flatMap(SqlClient.SqlClient, (sql) => refused(sql, "CREATE TABLE intruder (x)")),
          Store.openReadOnly(path.join(controls, Store.STORE))
        )
        expect(sqliteSaid(error)).toMatch(/readonly/)
      })
    ))
})

// Not in test_store.py: these pin down the two conversions the port adds.

describe("recordedBy (#2014)", () => {
  it("counts a row by its date in Amsterdam, not in UTC", () => {
    // 23:30 UTC on 31 Dec is already 1 Jan in Amsterdam (UTC+1 in winter).
    const lateEvening = DateTime.makeUnsafe("2026-12-31T23:30:00Z")
    expect(Store.recordedBy(lateEvening, "2026-12-31")).toBe(false)
    expect(Store.recordedBy(lateEvening, "2027-01-01")).toBe(true)
  })

  it("uses summer time in summer", () => {
    // 22:30 UTC on 30 Jun is 00:30 on 1 Jul in Amsterdam (UTC+2); 21:30 UTC is still 30 Jun.
    expect(Store.recordedBy(DateTime.makeUnsafe("2026-06-30T22:30:00Z"), "2026-06-30")).toBe(false)
    expect(Store.recordedBy(DateTime.makeUnsafe("2026-06-30T21:30:00Z"), "2026-06-30")).toBe(true)
  })
})

describe("isoformat", () => {
  it.each([
    ["2026-11-26T09:00:00Z", "2026-11-26T09:00:00+00:00"],
    ["2026-11-26T09:00:00.120Z", "2026-11-26T09:00:00.120000+00:00"]
  ])("writes %s as Python does: %s", (input, expected) => {
    expect(Store.isoformat(DateTime.makeUnsafe(input))).toBe(expected)
  })
})
