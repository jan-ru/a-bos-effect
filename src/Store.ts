/**
 * The control evidence store: one append-only SQLite file per client (ADR-115).
 * Port of `a-bos/src/abos/store.py`.
 *
 * This module is the only writer of the store (ADR-118 R-ABP-2). Every connection
 * it opens turns foreign keys on, because SQLite leaves them off per connection
 * and `supersedes` is a foreign key.
 *
 * The schema enforces append-only rows, one original per run and one correction
 * per row. It does not enforce that a correction names a row *of the same run*;
 * `append` does, before it writes.
 *
 * A store is created on its first write, but its directory is never made: a client
 * without `controls/` is a mistake to report, not a directory to invent.
 *
 * What this module shows of Effect:
 *
 * - **`effect/sql`**: queries are tagged templates on the `SqlClient` service, so
 *   every `${value}` is a bound parameter, never spliced text. The functions here
 *   ask for a `SqlClient`; `connect` is the Layer that provides one. A D1 driver
 *   can provide the same service later without these functions changing.
 * - **Layer lifecycle**: the connection opens when the layer is built and closes
 *   when its scope ends, so there is no `conn.close()` to forget.
 * - **`SqlError.reason`**: the driver classifies SQLite's failures, so the
 *   `IntegrityError` → `RecordRefused` mapping matches on a tag, not a message.
 * - **Schema** decodes rows read back, so a malformed store fails loudly.
 */
import { SqliteClient } from "@effect/sql-sqlite-node"
import { Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { SqlClient, type SqlError } from "effect/sql"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { RecordRefused, StorageError } from "./Errors.js"
import type { IsoDate } from "./Workdays.js"

/**
 * ADR-115 §2, verbatim but for `IF NOT EXISTS`, so opening a store is idempotent.
 *
 * One statement per entry: `node:sqlite` prepares one statement at a time, where
 * Python's `executescript` took the whole script.
 */
export const SCHEMA: ReadonlyArray<string> = [
  `CREATE TABLE IF NOT EXISTS evaluation (
  id              INTEGER PRIMARY KEY,
  event           TEXT NOT NULL CHECK (event = 'ControlEvaluated'),
  entity          TEXT NOT NULL,
  control         TEXT NOT NULL,
  period          TEXT NOT NULL,
  due_on          TEXT NOT NULL,
  evaluated_on    TEXT NOT NULL,
  result          TEXT NOT NULL CHECK (result IN ('pass', 'fail')),
  evidence_path   TEXT NOT NULL,
  evidence_sha256 TEXT NOT NULL,
  performed_by    TEXT NOT NULL,
  access_by       TEXT,
  note            TEXT,
  recorded_at     TEXT NOT NULL,
  supersedes      INTEGER UNIQUE REFERENCES evaluation(id)
) STRICT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_original_per_run
  ON evaluation(control, period) WHERE supersedes IS NULL`,
  `CREATE TRIGGER IF NOT EXISTS no_update BEFORE UPDATE ON evaluation
  BEGIN SELECT RAISE(ABORT, 'evaluations are append-only'); END`,
  `CREATE TRIGGER IF NOT EXISTS no_delete BEFORE DELETE ON evaluation
  BEGIN SELECT RAISE(ABORT, 'evaluations are append-only'); END`
]

export const CONTROLS = "controls"
export const EVIDENCE = "evidence"
export const STORE = "evaluations.sqlite"

/** One `ControlEvaluated` event, as recorded. */
export interface Evaluation {
  readonly entity: string
  readonly control: string
  readonly period: string
  readonly dueOn: IsoDate
  readonly evaluatedOn: IsoDate
  readonly result: "pass" | "fail"
  /** Relative to the client's `controls/` directory, POSIX form. */
  readonly evidencePath: string
  readonly evidenceSha256: string
  readonly performedBy: string
  readonly accessBy: Option.Option<string>
  readonly note: Option.Option<string>
  /** The id of the row this one corrects. */
  readonly supersedes: Option.Option<number>
}

/** A recorded evaluation, as the status command reads it back. */
export interface Row {
  readonly id: number
  readonly control: string
  readonly period: string
  readonly result: string
  readonly evidencePath: string
  readonly evidenceSha256: string
  readonly recordedAt: Date
  readonly supersedes: Option.Option<number>
}

/** The client's `controls/` directory, which holds the store and the evidence. */
export const controlsDirectory = (clientRoot: string): string => join(clientRoot, CONTROLS)

const AMSTERDAM = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Amsterdam",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
})

/**
 * Whether a row recorded at `recordedAt` exists in a snapshot as of `asOf` (#2014).
 *
 * The snapshot holds every row recorded on or before `asOf`, as a date in
 * Amsterdam, so a report for a past date gives the same answer when it is run
 * again later. (`en-CA` formats a date as `YYYY-MM-DD`, so the comparison is a
 * string comparison of ISO dates.)
 */
export const recordedBy = (recordedAt: Date, asOf: IsoDate): boolean => AMSTERDAM.format(recordedAt) <= asOf

/**
 * `date` as Python's `datetime.isoformat()` writes an aware UTC datetime:
 * `2026-11-26T09:00:00+00:00`, with microseconds only when there are any.
 *
 * A JavaScript `Date` is an instant without an offset, so it is always written
 * in UTC; Python keeps the offset it was given. Both read back as the same instant.
 */
export const isoformat = (date: Date): string => {
  const ms = date.getUTCMilliseconds()
  const fraction = ms === 0 ? "" : `.${String(ms).padStart(3, "0")}000`
  return `${date.toISOString().slice(0, 19)}${fraction}+00:00`
}

/** Whether `path` is a directory; a path that cannot be read is not one. */
const isDirectory = (fs: FileSystem.FileSystem, path: string) =>
  fs.stat(path).pipe(Effect.map((info) => info.type === "Directory"), Effect.orElseSucceed(() => false))

/** Whether `path` is a file; a path that cannot be read is not one. */
const isFile = (fs: FileSystem.FileSystem, path: string) =>
  fs.stat(path).pipe(Effect.map((info) => info.type === "File"), Effect.orElseSucceed(() => false))

/** Turn foreign keys on for this connection, check that they are, and create `schema`. */
const prepare = (file: string, schema: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql`PRAGMA foreign_keys = ON`
    const [row] = yield* sql<{ readonly foreign_keys: number }>`PRAGMA foreign_keys`
    if (row?.foreign_keys !== 1) {
      return yield* new StorageError({ message: "foreign keys could not be turned on", path: file })
    }
    for (const statement of schema) yield* sql.unsafe(statement)
  })

/**
 * Open the SQLite file `name` in `controlsDir` for writing, creating `schema` on first use.
 *
 * Shared by the evaluation store, the assessment input and the breach
 * resolutions: foreign keys on for every connection, and the directory never made.
 *
 * WAL is off so the store stays one file, as Python writes it: WAL would add
 * `-wal` and `-shm` files beside it.
 *
 * Fails with `RecordRefused` if `controlsDir` does not exist, and with
 * `StorageError` if foreign keys cannot be turned on, which is not a user error.
 */
export const openStore = (controlsDir: string, name: string, schema: ReadonlyArray<string>) =>
  Layer.unwrap(
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      if (!(yield* isDirectory(fs, controlsDir))) {
        return yield* new RecordRefused({ message: "the client has no controls directory", path: controlsDir })
      }
      const file = path.join(controlsDir, name)
      return Layer.effectDiscard(prepare(file, schema)).pipe(
        Layer.provideMerge(SqliteClient.layer({ filename: file, disableWAL: true }))
      )
    })
  )

/** Open the evaluation store in `controlsDir`, creating its schema on first use (see `openStore`). */
export const connect = (controlsDir: string) => openStore(controlsDir, STORE, SCHEMA)

/** The SHA-256 of `file`'s bytes, as lowercase hex. */
export const sha256File = Effect.fn("Store.sha256File")(function*(file: string) {
  const fs = yield* FileSystem.FileSystem
  const bytes = yield* fs.readFile(file)
  return createHash("sha256").update(bytes).digest("hex")
})

/**
 * `evidence` relative to `controlsDir`, in POSIX form, refusing a file outside its `evidence/`.
 *
 * Both paths are resolved through symlinks first, as Python's `Path.resolve()`
 * does, so a link cannot smuggle a file in from elsewhere.
 *
 * Fails with `RecordRefused` if `evidence` is not a file under `<controlsDir>/evidence/`.
 */
export const evidenceReference = Effect.fn("Store.evidenceReference")(function*(controlsDir: string, evidence: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const refused = new RecordRefused({
    message: "the evidence is not a file under the client's controls/evidence/",
    path: evidence
  })
  const real = (p: string) => fs.realPath(p).pipe(Effect.mapError(() => refused))

  const controls = yield* real(controlsDir)
  const root = yield* real(path.join(controlsDir, EVIDENCE))
  const resolved = yield* real(evidence)
  const inside = path.relative(root, resolved)
  const outside = inside === "" || inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)
  if (outside || !(yield* isFile(fs, resolved))) return yield* refused
  return path.relative(controls, resolved).split(path.sep).join("/")
})

/** Refuse a correction of a row that does not exist, or of another run. */
const checkSupersedes = (sql: SqlClient.SqlClient, evaluation: Evaluation) =>
  Effect.gen(function*() {
    if (Option.isNone(evaluation.supersedes)) return
    const id = evaluation.supersedes.value
    const [row] = yield* sql<{ readonly control: string; readonly period: string }>`
      SELECT control, period FROM evaluation WHERE id = ${id}`
    if (row === undefined) {
      return yield* new RecordRefused({ message: "the evaluation to correct does not exist", id })
    }
    if (row.control !== evaluation.control || row.period !== evaluation.period) {
      return yield* new RecordRefused({
        message: "a correction must be of the same control and period",
        id,
        corrects: `${row.control} ${row.period}`
      })
    }
  })

/**
 * Append `evaluation`, recorded at `recordedAt`, and return its row id.
 *
 * Fails with `RecordRefused` if it would be a second original of its run, a
 * second correction of a row, or a correction of another run.
 *
 * Unlike Python, the check of `supersedes` and the insert run in one
 * transaction, so no other writer can slip in between them.
 */
export const append = Effect.fn("Store.append")(function*(evaluation: Evaluation, recordedAt: Date) {
  const sql = yield* SqlClient.SqlClient
  const e = evaluation
  const insert = Effect.gen(function*() {
    yield* checkSupersedes(sql, e)
    return yield* sql<{ readonly id: number }>`
      INSERT INTO evaluation (event, entity, control, period, due_on, evaluated_on, result,
        evidence_path, evidence_sha256, performed_by, access_by, note, recorded_at, supersedes)
      VALUES ('ControlEvaluated', ${e.entity}, ${e.control}, ${e.period}, ${e.dueOn}, ${e.evaluatedOn},
        ${e.result}, ${e.evidencePath}, ${e.evidenceSha256}, ${e.performedBy},
        ${Option.getOrNull(e.accessBy)}, ${Option.getOrNull(e.note)}, ${isoformat(recordedAt)},
        ${Option.getOrNull(e.supersedes)})
      RETURNING id`
  })

  const rows = yield* sql.withTransaction(insert).pipe(
    Effect.catchTag("SqlError", (error): Effect.Effect<never, RecordRefused | SqlError.SqlError> =>
      error.reason._tag === "UniqueViolation" || error.reason._tag === "ConstraintError"
        ? Effect.fail(
          new RecordRefused({
            message: "the run already has this evaluation: record a correction instead",
            control: e.control,
            period: e.period,
            ...Option.match(e.supersedes, { onNone: () => ({}), onSome: (id) => ({ id }) })
          })
        )
        : Effect.fail(error))
  )
  const [row] = rows
  if (row === undefined) {
    return yield* new StorageError({ message: "the insert returned no row id", path: STORE })
  }
  return row.id
})

/** A connection to the store at `file` that refuses every write, and never creates the file. */
export const openReadOnly = (file: string) => SqliteClient.layer({ filename: file, readonly: true, disableWAL: true })

/** A row as SQLite returns it. */
const StoredRow = Schema.Struct({
  id: Schema.Number,
  control: Schema.String,
  period: Schema.String,
  result: Schema.String,
  evidence_path: Schema.String,
  evidence_sha256: Schema.String,
  recorded_at: Schema.String,
  supersedes: Schema.NullOr(Schema.Number)
})

/**
 * Every row of the store in `controlsDir`, oldest first; `None` when there is no store.
 *
 * The store is opened read-only: reading never creates it, nor its directory,
 * and never runs the schema.
 */
export const readRows = Effect.fn("Store.readRows")(function*(controlsDir: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(controlsDir, STORE)
  if (!(yield* isFile(fs, file))) return Option.none<ReadonlyArray<Row>>()

  const found = yield* Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    return yield* sql`
      SELECT id, control, period, result, evidence_path, evidence_sha256, recorded_at, supersedes
      FROM evaluation ORDER BY id`
  }).pipe(Effect.provide(openReadOnly(file)))

  const stored = yield* Schema.decodeUnknownEffect(Schema.Array(StoredRow))(found).pipe(
    Effect.mapError((issue) => new StorageError({ message: `the store has a row of the wrong shape: ${issue.message}`, path: file }))
  )
  const rows: Array<Row> = []
  for (const r of stored) {
    const recordedAt = new Date(r.recorded_at)
    if (Number.isNaN(recordedAt.getTime())) {
      return yield* new StorageError({ message: `row ${r.id} has an unreadable recorded_at: ${r.recorded_at}`, path: file })
    }
    rows.push({
      id: r.id,
      control: r.control,
      period: r.period,
      result: r.result,
      evidencePath: r.evidence_path,
      evidenceSha256: r.evidence_sha256,
      recordedAt,
      supersedes: Option.fromNullishOr(r.supersedes)
    })
  }
  return Option.some<ReadonlyArray<Row>>(rows)
})
