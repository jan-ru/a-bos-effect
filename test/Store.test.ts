/** The evidence store refuses what ADR-115 forbids, and `append` what the schema cannot (port of test_store.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { DateTime, Effect, Layer, Option } from "effect"
import { SqlClient } from "effect/sql"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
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

/** A fresh `<tmp>/telco/controls` with `evidence/2026-Q3/` in it. */
const controlsDir = (): string => {
  const directory = join(mkdtempSync(join(tmpdir(), "abos-store-")), "telco", "controls")
  mkdirSync(join(directory, "evidence", "2026-Q3"), { recursive: true })
  return directory
}

/** Run `effect` against the store in `dir`; the store is closed when it ends. */
const withStore = <A, E>(dir: string, effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(Store.connect(dir).pipe(Layer.provide(NodeServices.layer))))

/** The `SqlError` a raw statement fails with, past `append`'s own guards. */
const rawError = (statement: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    return yield* Effect.flip(sql.unsafe(statement))
  })

describe("connect", () => {
  it.effect("refuses a missing controls directory, and does not make it", () =>
    Effect.gen(function*() {
      const missing = join(mkdtempSync(join(tmpdir(), "abos-store-")), "telco", "controls")
      const error = yield* Effect.flip(withStore(missing, Effect.void))
      expect(error._tag).toBe("RecordRefused")
      expect(error.message).toMatch(/no controls directory/)
      expect(existsSync(missing)).toBe(false)
    }))

  it.effect("turns foreign keys on", () =>
    withStore(
      controlsDir(),
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        expect(yield* sql`PRAGMA foreign_keys`).toEqual([{ foreign_keys: 1 }])
      })
    ))

  it.effect("keeps the rows when opened twice", () =>
    Effect.gen(function*() {
      const dir = controlsDir()
      yield* withStore(dir, Store.append(evaluation(), AT))
      const count = yield* withStore(
        dir,
        Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          return yield* sql`SELECT count(*) AS n FROM evaluation`
        })
      )
      expect(count).toEqual([{ n: 1 }])
    }))

  it.effect("leaves one file, with no WAL beside it", () =>
    Effect.gen(function*() {
      const dir = controlsDir()
      yield* withStore(dir, Store.append(evaluation(), AT))
      expect(readdirSync(dir).sort()).toEqual(["evaluations.sqlite", "evidence"])
    }))
})

describe("append", () => {
  it.effect("writes a row as given", () =>
    withStore(
      controlsDir(),
      Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        const id = yield* Store.append(evaluation({ accessBy: "managing-director" }), AT)
        const rows = yield* sql`SELECT event, control, period, due_on, result, access_by, recorded_at
                                FROM evaluation WHERE id = ${id}`
        expect(rows).toEqual([{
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
    withStore(
      controlsDir(),
      Effect.gen(function*() {
        yield* Store.append(evaluation(), AT)
        const error = yield* Effect.flip(Store.append(evaluation({ result: "fail" }), AT))
        expect(error._tag).toBe("RecordRefused")
        expect(error.message).toMatch(/record a correction/)
      })
    ))

  it.effect("forms a chain of corrections", () =>
    withStore(
      controlsDir(),
      Effect.gen(function*() {
        const first = yield* Store.append(evaluation({ result: "fail" }), AT)
        const second = yield* Store.append(evaluation({ supersedes: first }), AT)
        const third = yield* Store.append(evaluation({ supersedes: second }), AT)
        expect([first, second, third]).toEqual([1, 2, 3])
      })
    ))

  it.effect("corrects a row once", () =>
    withStore(
      controlsDir(),
      Effect.gen(function*() {
        const first = yield* Store.append(evaluation({ result: "fail" }), AT)
        yield* Store.append(evaluation({ supersedes: first }), AT)
        const error = yield* Effect.flip(Store.append(evaluation({ supersedes: first }), AT))
        expect(error.message).toMatch(/record a correction/)
      })
    ))

  it.effect("refuses a correction of another run", () =>
    withStore(
      controlsDir(),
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
    withStore(
      controlsDir(),
      Effect.gen(function*() {
        const error = yield* Effect.flip(Store.append(evaluation({ supersedes: 99 }), AT))
        expect(error.message).toMatch(/does not exist/)
      })
    ))

  it.effect("has the foreign key refuse a dangling supersedes, past append's own guard", () =>
    withStore(
      controlsDir(),
      Effect.gen(function*() {
        const error = yield* rawError(
          `INSERT INTO evaluation (event, entity, control, period, due_on, evaluated_on,
             result, evidence_path, evidence_sha256, performed_by, recorded_at, supersedes)
           VALUES ('ControlEvaluated', 'TELCO', 'c', 'p', 'd', 'd', 'pass', 'e', 'h',
             'software-agent', 'r', 99)`
        )
        expect(error.reason._tag).toBe("ConstraintError")
        expect(String(error.reason.cause)).toMatch(/FOREIGN KEY/)
      })
    ))

  it.effect("keeps rows append-only", () =>
    withStore(
      controlsDir(),
      Effect.gen(function*() {
        yield* Store.append(evaluation(), AT)
        const update = yield* rawError("UPDATE evaluation SET result = 'fail'")
        expect(String(update.reason.cause)).toMatch(/append-only/)
        const remove = yield* rawError("DELETE FROM evaluation")
        expect(String(remove.reason.cause)).toMatch(/append-only/)
      })
    ))
})

describe("evidence", () => {
  const reference = (dir: string, evidence: string) =>
    Store.evidenceReference(dir, evidence).pipe(Effect.provide(NodeServices.layer))

  it.effect("references a file under evidence/ from controls/", () =>
    Effect.gen(function*() {
      const dir = controlsDir()
      const shot = join(dir, "evidence", "2026-Q3", "vat.png")
      writeFileSync(shot, "png")
      expect(yield* reference(dir, shot)).toBe("evidence/2026-Q3/vat.png")
    }))

  it.effect.each(["outside.png", "controls/stray.png", "controls/evidence/nope.png"])("refuses anything else: %s", (where) =>
    Effect.gen(function*() {
      const dir = controlsDir()
      const target = join(dir, "..", where)
      if (!where.endsWith("nope.png")) writeFileSync(target, "png")
      const error = yield* Effect.flip(reference(dir, target))
      expect(error.message).toMatch(/not a file under/)
    }))

  it.effect("refuses the evidence directory itself", () =>
    Effect.gen(function*() {
      const dir = controlsDir()
      const error = yield* Effect.flip(reference(dir, join(dir, "evidence", "2026-Q3")))
      expect(error.message).toMatch(/not a file under/)
    }))

  it.effect("refuses a link inside evidence/ that points outside it", () =>
    Effect.gen(function*() {
      const dir = controlsDir()
      const outside = join(dir, "..", "outside.png")
      writeFileSync(outside, "png")
      const link = join(dir, "evidence", "2026-Q3", "link.png")
      symlinkSync(outside, link)
      const error = yield* Effect.flip(reference(dir, link))
      expect(error.message).toMatch(/not a file under/)
    }))

  it.effect("hashes the bytes", () =>
    Effect.gen(function*() {
      const shot = join(mkdtempSync(join(tmpdir(), "abos-store-")), "shot.png")
      writeFileSync(shot, "abc")
      expect(yield* Store.sha256File(shot).pipe(Effect.provide(NodeServices.layer))).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
      )
    }))
})

describe("the read side", () => {
  const read = (dir: string) => Store.readRows(dir).pipe(Effect.provide(NodeServices.layer))

  it.effect("is None without a store, and creates nothing", () =>
    Effect.gen(function*() {
      const dir = controlsDir()
      expect(yield* read(dir)).toEqual(Option.none())
      expect(existsSync(join(dir, Store.STORE))).toBe(false)
    }))

  it.effect("reads rows back oldest first", () =>
    Effect.gen(function*() {
      const dir = controlsDir()
      yield* withStore(
        dir,
        Effect.gen(function*() {
          const first = yield* Store.append(evaluation({ result: "fail" }), AT)
          yield* Store.append(evaluation({ supersedes: first }), AT)
        })
      )
      const rows = Option.getOrThrow(yield* read(dir))
      expect(rows.map((r) => [r.id, r.result, r.supersedes, r.recordedAt])).toEqual([
        [1, "fail", Option.none(), AT],
        [2, "pass", Option.some(1), AT]
      ])
    }))

  it.effect("has a read connection that refuses writes", () =>
    Effect.gen(function*() {
      const dir = controlsDir()
      yield* withStore(dir, Store.append(evaluation(), AT))
      const error = yield* rawError("CREATE TABLE intruder (x)").pipe(
        Effect.provide(Store.openReadOnly(join(dir, Store.STORE)))
      )
      expect(String(error.reason.cause)).toMatch(/readonly/)
    }))
})

describe("recordedBy (#2014)", () => {
  it("counts a row by its date in Amsterdam, not in UTC", () => {
    // 23:30 UTC on 31 Dec is already 1 Jan in Amsterdam (UTC+1 in winter).
    const lateEvening = DateTime.makeUnsafe("2026-12-31T23:30:00Z")
    expect(Store.recordedBy(lateEvening, "2026-12-31")).toBe(false)
    expect(Store.recordedBy(lateEvening, "2027-01-01")).toBe(true)
  })

  it("uses summer time in summer", () => {
    // 22:30 UTC on 30 Jun is 00:30 on 1 Jul in Amsterdam (UTC+2).
    const summer = DateTime.makeUnsafe("2026-06-30T22:30:00Z")
    expect(Store.recordedBy(summer, "2026-06-30")).toBe(false)
    expect(Store.recordedBy(DateTime.makeUnsafe("2026-06-30T21:30:00Z"), "2026-06-30")).toBe(true)
  })
})

describe("isoformat", () => {
  it.each([
    ["2026-11-26T09:00:00Z", "2026-11-26T09:00:00+00:00"],
    ["2026-11-26T09:00:00.250Z", "2026-11-26T09:00:00.250000+00:00"]
  ])("writes %s as Python does: %s", (input, expected) => {
    expect(Store.isoformat(DateTime.makeUnsafe(input))).toBe(expected)
  })
})
