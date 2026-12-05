/** Breach resolutions: append-only, one per breach, a correction replaces the note (port of test_resolutions.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { DateTime, Effect, FileSystem, Path, type Scope } from "effect"
import * as Resolutions from "../src/Resolutions.js"

const AT = DateTime.makeUnsafe("2027-01-04T09:00:00Z")
const KCI = "telco.tax-checks-on-time"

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
 * Run `f` against a fresh resolution file in a fresh client: Python's `conn` fixture.
 * The file's layer closes the connection before the scope removes the directory.
 */
const withFile = <A, E>(
  f: (controls: string) => Effect.Effect<A, E, Resolutions.ResolutionStore | FileSystem.FileSystem | Path.Path>
) =>
  node(Effect.gen(function*() {
    const controls = yield* client
    return yield* Effect.provide(f(controls), Resolutions.connect(controls))
  }))

/** Resolve the LB filing check's breach in `period`. */
const record = (period = "2026-11", note = "login", recordedAt = AT) =>
  Resolutions.record({
    entity: "TELCO",
    indicator: KCI,
    control: "telco.tax-filing-check.lb",
    period,
    resolvedBy: "managing-director",
    note,
    recordedAt
  })

const correct = (supersedes: number, note: string, recordedAt = AT, indicator = KCI) =>
  Resolutions.correct({ indicator, supersedes, note, recordedAt })

/** The `SqlError` SQLite refuses a raw statement with, past `record`'s and `correct`'s own guards. */
const refusedRaw = (statement: string) =>
  Effect.flatMap(Resolutions.ResolutionStore, (sql) => Effect.flip(sql.unsafe(statement)))

describe("record", () => {
  it.effect("reads a resolution back", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        expect(yield* record()).toBe(1)
        const [found, ...rest] = yield* Resolutions.current(controls, "2027-01-04")
        expect(rest).toEqual([])
        expect([found?.indicator, found?.control, found?.period, found?.note, found?.resolvedBy]).toEqual([
          KCI,
          "telco.tax-filing-check.lb",
          "2026-11",
          "login",
          "managing-director"
        ])
      })
    ))

  it.effect.each(["", "   "])("refuses a blank note: %j", (note) =>
    withFile(() =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(record("2026-11", note))
        expect(error._tag).toBe("RecordRefused")
        expect(error.message).toMatch(/needs a note/)
      })
    ))

  it.effect("has the table refuse a blank note too", () =>
    withFile(() =>
      Effect.gen(function*() {
        const error = yield* refusedRaw(
          `INSERT INTO resolution (event, entity, indicator, control, period, resolved_by, note, recorded_at)
           VALUES ('BreachResolved', 'T', 'k', 'c', 'p', 'r', ' ', 'x')`
        )
        expect(String(error.reason.cause)).toMatch(/CHECK/)
      })
    ))

  it.effect("resolves a breach once, and another breach still", () =>
    withFile(() =>
      Effect.gen(function*() {
        yield* record()
        const error = yield* Effect.flip(record("2026-11", "again"))
        expect(error.message).toMatch(/already resolved/)
        yield* record("2026-12")
      })
    ))

  it.effect("keeps rows append-only", () =>
    withFile(() =>
      Effect.gen(function*() {
        yield* record()
        expect(String((yield* refusedRaw("UPDATE resolution SET note = 'other'")).reason.cause)).toMatch(/append-only/)
        expect(String((yield* refusedRaw("DELETE FROM resolution")).reason.cause)).toMatch(/append-only/)
      })
    ))
})

describe("correct", () => {
  it.effect("replaces the note, and keeps the breach and when it ended", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        yield* record()
        expect(yield* correct(1, "the MD logged in", DateTime.makeUnsafe("2027-01-06T09:00:00Z"))).toBe(2)
        const found = yield* Resolutions.current(controls, "2027-01-06")
        expect(found.map((r) => [r.id, r.period, r.note, r.recordedAt])).toEqual([[2, "2026-11", "the MD logged in", AT]])
      })
    ))

  it.effect("corrects a row once", () =>
    withFile(() =>
      Effect.gen(function*() {
        yield* record()
        yield* correct(1, "a")
        const error = yield* Effect.flip(correct(1, "b"))
        expect(error.message).toMatch(/already corrected/)
      })
    ))

  it.effect("refuses a correction of nothing", () =>
    withFile(() =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(correct(9, "a"))
        expect(error.message).toMatch(/no such resolution/)
      })
    ))

  it.effect("refuses a row of another indicator", () =>
    withFile(() =>
      Effect.gen(function*() {
        yield* record()
        const error = yield* Effect.flip(correct(1, "a", AT, "other"))
        expect(error.message).toMatch(/no such resolution/)
      })
    ))

  it.effect("needs a note", () =>
    withFile(() =>
      Effect.gen(function*() {
        yield* record()
        const error = yield* Effect.flip(correct(1, " "))
        expect(error.message).toMatch(/needs a note/)
      })
    ))
})

describe("a snapshot", () => {
  it.effect("leaves out a resolution recorded after it", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        yield* record()
        expect(yield* Resolutions.current(controls, "2027-01-03")).toEqual([])
      })
    ))

  it.effect("is not changed by a later correction", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        yield* record()
        yield* correct(1, "new", DateTime.makeUnsafe("2027-02-01T09:00:00Z"))
        const found = yield* Resolutions.current(controls, "2027-01-31")
        expect(found.map((r) => r.note)).toEqual(["login"])
      })
    ))

  it.effect("gives no resolution without a file, and creates nothing", () =>
    node(Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const controls = yield* client
      expect(yield* Resolutions.current(controls, "2027-01-04")).toEqual([])
      expect(yield* fs.exists(path.join(controls, Resolutions.FILE))).toBe(false)
    })))
})

// Not in test_resolutions.py: a chain longer than one correction, which `current` walks to its end.

describe("a correction chain", () => {
  it.effect("ends at its last correction, keeping the original's breach and time", () =>
    withFile((controls) =>
      Effect.gen(function*() {
        yield* record()
        yield* record("2026-12", "other breach")
        yield* correct(1, "second")
        yield* correct(3, "third")
        const found = yield* Resolutions.current(controls, "2027-01-04")
        expect(found.map((r) => [r.id, r.period, r.note, r.recordedAt])).toEqual([
          [4, "2026-11", "third", AT],
          [2, "2026-12", "other breach", AT]
        ])
      })
    ))
})
