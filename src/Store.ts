/**
 * The control evidence store: one append-only SQLite file per client (ADR-115).
 * Port of `a-bos/src/abos/store.py`.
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
 * - **effect/sql**: `SqlClient` is a service. Code that queries asks for it and
 *   does not know which database or file it talks to; a Layer decides that.
 *   The `sql` template tag turns `${value}` into a bound parameter, never into text.
 * - **A Layer with a resource**: `connect` opens the file, turns foreign keys on
 *   and runs the schema while the Layer is built, and closes the file when the
 *   scope that built it ends. Python's `connect` + `conn.close()` in one value.
 * - **Errors as values**: a `SqlError` carries a `reason` (`UniqueViolation`,
 *   `ConstraintError`, ...), so `append` turns a constraint failure into
 *   `RecordRefused` and anything else into `StorageError` by matching on it.
 * - **SqlSchema + Schema**: rows read back are decoded, so `recorded_at` comes
 *   back as a `DateTime.Utc` and `supersedes` as an `Option`.
 */
import { SqliteClient } from "@effect/sql-sqlite-node"
import { DateTime, Effect, FileSystem, Layer, Option, Path, Schema, String as Str } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient, SqlSchema } from "effect/sql"
import type { SqlError } from "effect/sql/SqlError"
import { createHash } from "node:crypto"
import { RecordRefused, StorageError } from "./Errors.js"
import type { IsoDate } from "./Workdays.js"

/**
 * ADR-115 §2, verbatim but for `IF NOT EXISTS`, so opening a store is idempotent.
 *
 * One statement per entry: a prepared statement holds one statement, and the
 * triggers have a `;` inside them, so the script cannot be split on `;`.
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

/** One `ControlEvaluated` event, as recorded. A Schema, so the CLI can decode its input with it later. */
export const Evaluation = Schema.Struct({
  entity: Schema.String,
  control: Schema.String,
  period: Schema.String,
  dueOn: Schema.String,
  evaluatedOn: Schema.String,
  result: Schema.Literals(["pass", "fail"]),
  /** Relative to the client's controls/ directory, POSIX form. */
  evidencePath: Schema.String,
  evidenceSha256: Schema.String,
  performedBy: Schema.String,
  accessBy: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
  supersedes: Schema.optionalKey(Schema.Int)
})
export type Evaluation = typeof Evaluation.Type

/** The client's `controls/` directory, which holds the store and the evidence. */
export const controlsDirectory = (path: Path.Path, clientRoot: string): string => path.join(clientRoot, CONTROLS)

export const AMSTERDAM = "Europe/Amsterdam"

/**
 * Whether a row recorded at `recordedAt` exists in a snapshot as of `asOf` (#2014).
 *
 * The snapshot holds every row recorded on or before `asOf`, as a date in
 * Amsterdam, so a report for a past date gives the same answer when it is run
 * again later.
 */
export const recordedBy = (recordedAt: DateTime.DateTime, asOf: IsoDate): boolean =>
  DateTime.formatIsoDate(DateTime.setZoneNamedUnsafe(recordedAt, AMSTERDAM)) <= asOf

/**
 * `at` as Python's `datetime.isoformat()` writes a UTC time: `+00:00`, not `Z`,
 * and fractional seconds only when there are any (as microseconds). The Python
 * store and this one then write the same text for the same instant.
 */
export const isoformat = (at: DateTime.Utc): string => {
  const [whole, millis] = DateTime.formatIso(at).replace(/Z$/, "").split(".")
  return `${whole}${millis !== undefined && millis !== "000" ? `.${millis}000` : ""}+00:00`
}

/**
 * A SQLite client for `config.filename` as a layer, failing with `StorageError`.
 *
 * `SqliteClient.layer` would fail with a `SqlError`; building the layer from
 * `SqliteClient.make` lets the error be mapped before it leaves this module.
 * The client is closed when the scope that built the layer ends.
 */
const sqlite = (config: SqliteClient.SqliteClientConfig): Layer.Layer<SqlClient.SqlClient, StorageError> =>
  Layer.effect(
    SqlClient.SqlClient,
    SqliteClient.make(config).pipe(
      Effect.mapError((cause) => new StorageError({ message: "the store cannot be opened", path: config.filename, cause }))
    )
  ).pipe(Layer.provide(Reactivity.layer))

/** The writable store as a layer: the SQLite client for one file, opened and prepared. */
export type Connection = Layer.Layer<SqlClient.SqlClient, RecordRefused | StorageError, FileSystem.FileSystem | Path.Path>

/**
 * Open the SQLite file `name` in `controlsDir` for writing, creating `schema` on first use.
 *
 * Shared by the evaluation store and, later, the assessment input and breach
 * resolutions: foreign keys on, and the directory never made.
 *
 * Fails with `RecordRefused` if `controlsDir` does not exist, and with
 * `StorageError` if the file cannot be opened or foreign keys cannot be turned on.
 */
export const openStore = (controlsDir: string, name: string, schema: ReadonlyArray<string>): Connection =>
  Layer.unwrap(
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const isDirectory = yield* fs.stat(controlsDir).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false)
      )
      if (!isDirectory) return yield* new RecordRefused({ message: "the client has no controls directory", path: controlsDir })

      const file = path.join(controlsDir, name)
      const storage = (message: string) => (cause: SqlError) => new StorageError({ message, path: file, cause })

      // Runs once, when the layer is built. The client holds a single connection,
      // so the pragma holds for every statement that follows.
      const prepare = Layer.effectDiscard(
        Effect.gen(function*() {
          const sql = yield* SqlClient.SqlClient
          yield* sql`PRAGMA foreign_keys = ON`
          const [state] = yield* sql<{ readonly foreign_keys: number }>`PRAGMA foreign_keys`
          if (state?.foreign_keys !== 1) {
            return yield* new StorageError({ message: "foreign keys could not be turned on", path: file })
          }
          for (const statement of schema) yield* sql.unsafe(statement)
        }).pipe(Effect.catchTag("SqlError", (e) => Effect.fail(storage("the store schema could not be created")(e))))
      )

      // disableWAL: keep SQLite's default rollback journal, as the Python store
      // does, so the store stays one file with no -wal/-shm beside it.
      return Layer.provideMerge(prepare, sqlite({ filename: file, disableWAL: true }))
    })
  )

/** The evaluation store in `controlsDir`, creating its schema on first use. */
export const connect = (controlsDir: string): Connection => openStore(controlsDir, STORE, SCHEMA)

/** The SHA-256 of `file`'s bytes, as lowercase hex. */
export const sha256File = Effect.fn("Store.sha256File")(function*(file: string) {
  const fs = yield* FileSystem.FileSystem
  const bytes = yield* fs.readFile(file)
  return createHash("sha256").update(bytes).digest("hex")
})

/**
 * `evidence` relative to `controlsDir`, refusing a file outside its `evidence/`.
 *
 * Both paths are resolved through symlinks first (Python's `Path.resolve()`),
 * so a link inside `evidence/` that points outside it is refused too.
 */
export const evidenceReference = Effect.fn("Store.evidenceReference")(function*(controlsDir: string, evidence: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const refused = new RecordRefused({ message: "the evidence is not a file under the client's controls/evidence/", evidence })

  const controls = yield* fs.realPath(controlsDir).pipe(Effect.mapError(() => refused))
  const resolved = yield* fs.realPath(evidence).pipe(Effect.mapError(() => refused))
  const info = yield* fs.stat(resolved).pipe(Effect.mapError(() => refused))
  const underEvidence = path.relative(path.join(controls, EVIDENCE), resolved)
  if (info.type !== "File" || underEvidence.startsWith("..") || path.isAbsolute(underEvidence)) {
    return yield* refused
  }
  return path.relative(controls, resolved).split(path.sep).join("/")
})

/** Whether a failed write broke a constraint (the user's mistake) rather than the database. */
const isConstraint = (error: SqlError): boolean =>
  error.reason._tag === "UniqueViolation" || error.reason._tag === "ConstraintError"

/** Refuse a correction of nothing, or of another run. */
const checkSupersedes = Effect.fn("Store.checkSupersedes")(function*(sql: SqlClient.SqlClient, evaluation: Evaluation) {
  const id = evaluation.supersedes
  if (id === undefined) return
  const [row] = yield* sql<{ readonly control: string; readonly period: string }>`
    SELECT control, period FROM evaluation WHERE id = ${id}`
  if (row === undefined) return yield* new RecordRefused({ message: "the evaluation to correct does not exist", id })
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
 * Unlike the Python, the supersedes check and the insert run in one transaction
 * (`BEGIN IMMEDIATE`), so no other writer can slip in between them.
 */
export const append = Effect.fn("Store.append")(function*(evaluation: Evaluation, recordedAt: DateTime.Utc) {
  const sql = yield* SqlClient.SqlClient
  const e = evaluation
  const write = Effect.gen(function*() {
    yield* checkSupersedes(sql, e)
    // `sql.insert` builds `(columns) VALUES (?, ...)` from the record.
    const rows = yield* sql<{ readonly id: number }>`INSERT INTO evaluation ${
      sql.insert({
        event: "ControlEvaluated",
        entity: e.entity,
        control: e.control,
        period: e.period,
        due_on: e.dueOn,
        evaluated_on: e.evaluatedOn,
        result: e.result,
        evidence_path: e.evidencePath,
        evidence_sha256: e.evidenceSha256,
        performed_by: e.performedBy,
        access_by: e.accessBy ?? null,
        note: e.note ?? null,
        recorded_at: isoformat(recordedAt),
        supersedes: e.supersedes ?? null
      })
    } RETURNING id`
    const [row] = rows
    if (row === undefined) {
      return yield* new StorageError({ message: "the insert returned no row id" })
    }
    return row.id
  })

  return yield* sql.withTransaction(write).pipe(
    Effect.catchTag("SqlError", (error) =>
      Effect.fail(
        isConstraint(error)
          ? new RecordRefused({
            message: "the run already has this evaluation: record a correction instead",
            control: e.control,
            period: e.period,
            ...(e.supersedes === undefined ? {} : { id: e.supersedes }),
            cause: error
          })
          : new StorageError({ message: "the evaluation could not be written", cause: error })
      ))
  )
})

/** A recorded evaluation, as the status command reads it back. */
export const Row = Schema.Struct({
  id: Schema.Int,
  control: Schema.String,
  period: Schema.String,
  result: Schema.String,
  evidencePath: Schema.String,
  evidenceSha256: Schema.String,
  /** Stored as ISO text; decoded to a `DateTime.Utc`. */
  recordedAt: Schema.DateTimeUtcFromString,
  /** `NULL` for an original; decoded to an `Option`. */
  supersedes: Schema.OptionFromNullOr(Schema.Int)
})
export type Row = typeof Row.Type

/**
 * A client for the store at `file` that refuses every write.
 *
 * Column names come back in camelCase (`recorded_at` -> `recordedAt`), so rows
 * decode straight into `Row`.
 */
export const openReadOnly = (file: string): Layer.Layer<SqlClient.SqlClient, StorageError> =>
  sqlite({ filename: file, readonly: true, transformResultNames: Str.snakeToCamel })

const allRows = SqlSchema.findAll({
  Request: Schema.Void,
  Result: Row,
  execute: () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      return yield* sql`SELECT id, control, period, result, evidence_path, evidence_sha256, recorded_at, supersedes
          FROM evaluation ORDER BY id`
    })
})

/**
 * Every row of the store in `controlsDir`, oldest first; `None` when there is no store.
 *
 * The store is opened read-only: reading never creates it, nor its directory,
 * and never runs the schema. The read-only client is closed when this returns.
 */
export const readRows = Effect.fn("Store.readRows")(function*(controlsDir: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(controlsDir, STORE)
  const isFile = yield* fs.stat(file).pipe(Effect.map((info) => info.type === "File"), Effect.orElseSucceed(() => false))
  if (!isFile) return Option.none<ReadonlyArray<Row>>()
  const rows = yield* allRows().pipe(
    Effect.catchTags({
      SqlError: (cause) => Effect.fail(new StorageError({ message: "the store cannot be read", path: file, cause })),
      SchemaError: (cause) => Effect.fail(new StorageError({ message: "the store has a row of the wrong shape", path: file, cause }))
    }),
    Effect.provide(openReadOnly(file))
  )
  return Option.some(rows)
})
