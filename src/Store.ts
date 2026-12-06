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
 *   every `${value}` is a bound parameter, never spliced text. `append` asks for
 *   the `EvaluationStore` service, a `SqlClient` under its own tag; `connect` is
 *   the Layer that provides it. A D1 driver can provide the same client later
 *   without `append` changing.
 * - **Layer lifecycle**: the connection opens when the layer is built and closes
 *   when its scope ends, so there is no `conn.close()` to forget.
 * - **Errors as values**: a `SqlError` carries a `reason` (`UniqueViolation`,
 *   `ConstraintError`, ...), so `append` turns a constraint failure into
 *   `RecordRefused` and anything else into `StorageError` by matching on a tag,
 *   not a message. No `SqlError` leaves this module.
 * - **SqlSchema + Schema**: rows read back are decoded, so `recordedAt` comes
 *   back as a `DateTime.Utc` and `supersedes` as an `Option`.
 */
import { SqliteClient } from "@effect/sql-sqlite-node"
import { Context, DateTime, Effect, FileSystem, Layer, Option, Path, Schema, String as Str } from "effect"
import * as Reactivity from "effect/reactivity/Reactivity"
import { SqlClient, type SqlError, SqlSchema } from "effect/sql"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { RecordRefused, StorageError } from "./Errors.js"
import type { IsoDate } from "./Workdays.js"

/**
 * ADR-115 §2, verbatim but for `IF NOT EXISTS`, so opening a store is idempotent.
 *
 * One statement per entry: `node:sqlite` prepares one statement at a time, where
 * Python's `executescript` took the whole script, and the triggers have a `;`
 * inside them, so the script cannot simply be split on `;`.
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

/**
 * One `ControlEvaluated` event, as recorded. A Schema, so the CLI can decode its
 * input with it later. The optional fields are Python's `None` defaults.
 */
export const Evaluation = Schema.Struct({
  entity: Schema.String,
  control: Schema.String,
  period: Schema.String,
  dueOn: Schema.String,
  evaluatedOn: Schema.String,
  result: Schema.Literals(["pass", "fail"]),
  /** Relative to the client's `controls/` directory, POSIX form. */
  evidencePath: Schema.String,
  evidenceSha256: Schema.String,
  performedBy: Schema.String,
  accessBy: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
  /** The id of the row this one corrects. */
  supersedes: Schema.optionalKey(Schema.Int)
})
export type Evaluation = typeof Evaluation.Type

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

/** The client's `controls/` directory, which holds the store and the evidence. */
export const controlsDirectory = (clientRoot: string): string => join(clientRoot, CONTROLS)

export const AMSTERDAM = "Europe/Amsterdam"

/**
 * Whether a row recorded at `recordedAt` exists in a snapshot as of `asOf` (#2014).
 *
 * The snapshot holds every row recorded on or before `asOf`, as a date in
 * Amsterdam, so a report for a past date gives the same answer when it is run
 * again later.
 */
export const recordedBy = (recordedAt: DateTime.DateTime, asOf: IsoDate): boolean => amsterdamDate(recordedAt) <= asOf

/** The date of `at` in Amsterdam, as `YYYY-MM-DD`: the day a recording counts for. */
export const amsterdamDate = (at: DateTime.DateTime): IsoDate =>
  DateTime.formatIsoDate(DateTime.setZoneNamedUnsafe(at, AMSTERDAM))

/**
 * `at` as Python's `datetime.isoformat()` writes an aware UTC datetime:
 * `2026-11-26T09:00:00+00:00`, with fractional seconds only when there are any,
 * as microseconds. The Python store and this one then write the same text for
 * the same instant.
 */
export const isoformat = (at: DateTime.Utc): string => {
  const [whole, millis] = DateTime.formatIso(at).replace(/Z$/, "").split(".")
  return `${whole}${millis !== undefined && millis !== "000" ? `.${millis}000` : ""}+00:00`
}

/** Whether `path` is a directory; a path that cannot be read is not one. */
const isDirectory = (fs: FileSystem.FileSystem, path: string) =>
  fs.stat(path).pipe(Effect.map((info) => info.type === "Directory"), Effect.orElseSucceed(() => false))

/** Whether `path` is a file; a path that cannot be read is not one. */
export const isFile = (fs: FileSystem.FileSystem, path: string) =>
  fs.stat(path).pipe(Effect.map((info) => info.type === "File"), Effect.orElseSucceed(() => false))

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
  }).pipe(
    Effect.catchTag("SqlError", (cause) =>
      Effect.fail(new StorageError({ message: "the store schema could not be created", path: file, cause })))
  )

/** A writable store as a layer: the SQLite client for one file, opened and prepared. */
export type Connection = Layer.Layer<SqlClient.SqlClient, RecordRefused | StorageError, FileSystem.FileSystem | Path.Path>

/**
 * Open the SQLite file `name` in `controlsDir` for writing, creating `schema` on first use.
 *
 * Shared by the evaluation store and, later, the assessment input and the breach
 * resolutions: foreign keys on for every connection, and the directory never made.
 *
 * WAL is off so the store stays one file, as Python writes it: WAL would add
 * `-wal` and `-shm` files beside it. The client holds a single connection, so
 * the foreign-keys pragma holds for every statement that follows.
 *
 * Fails with `RecordRefused` if `controlsDir` does not exist, and with
 * `StorageError` if the file cannot be opened or foreign keys cannot be turned on.
 */
export const openStore = (controlsDir: string, name: string, schema: ReadonlyArray<string>): Connection =>
  Layer.unwrap(
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      if (!(yield* isDirectory(fs, controlsDir))) {
        return yield* new RecordRefused({ message: "the client has no controls directory", path: controlsDir })
      }
      const file = path.join(controlsDir, name)
      return Layer.provideMerge(Layer.effectDiscard(prepare(file, schema)), sqlite({ filename: file, disableWAL: true }))
    })
  )

/**
 * The writable evaluation store: the `SqlClient` of `controls/evaluations.sqlite`.
 *
 * Its own service rather than a bare `SqlClient`, so a command can hold this
 * store and another one (the assessment input, the breach resolutions) at once
 * without the two clients standing in for each other.
 */
export class EvaluationStore extends Context.Service<EvaluationStore, SqlClient.SqlClient>()("abos/EvaluationStore") {}

/**
 * The store in `controlsDir` as `service`: `openStore`'s client, under a tag of its own.
 * The bare `SqlClient` stays inside the layer.
 */
export const storeLayer = <I>(
  service: Context.Service<I, SqlClient.SqlClient>,
  controlsDir: string,
  name: string,
  schema: ReadonlyArray<string>
): Layer.Layer<I, RecordRefused | StorageError, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(service, SqlClient.SqlClient).pipe(Layer.provide(openStore(controlsDir, name, schema)))

/** Open the evaluation store in `controlsDir`, creating its schema on first use (see `openStore`). */
export const connect = (controlsDir: string) => storeLayer(EvaluationStore, controlsDir, STORE, SCHEMA)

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
 * does, so a link inside `evidence/` that points outside it is refused too.
 *
 * Fails with `RecordRefused` if `evidence` is not a file under `<controlsDir>/evidence/`.
 */
export const evidenceReference = Effect.fn("Store.evidenceReference")(function*(controlsDir: string, evidence: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const refused = new RecordRefused({ message: "the evidence is not a file under the client's controls/evidence/", evidence })
  const real = (p: string) => fs.realPath(p).pipe(Effect.mapError(() => refused))

  const controls = yield* real(controlsDir)
  const root = yield* real(path.join(controlsDir, EVIDENCE))
  const resolved = yield* real(evidence)
  const inside = path.relative(root, resolved)
  // `..` followed by a separator, not any name starting with `..`: `..x.png` is a file inside.
  const outside = inside === "" || inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)
  if (outside || !(yield* isFile(fs, resolved))) return yield* refused
  return path.relative(controls, resolved).split(path.sep).join("/")
})

/** Whether a failed write broke a constraint (the user's mistake) rather than the database. */
export const isConstraint = (error: SqlError.SqlError): boolean =>
  error.reason._tag === "UniqueViolation" || error.reason._tag === "ConstraintError"

/** Refuse a correction of a row that does not exist, or of another run. */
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
 * second correction of a row, or a correction of another run; with
 * `StorageError` if the database fails for any other reason.
 *
 * Unlike Python, the check of `supersedes` and the insert run in one
 * transaction, so no other writer can slip in between them. (The driver takes
 * the write lock for a transaction on a writable connection.)
 */
export const append = Effect.fn("Store.append")(function*(evaluation: Evaluation, recordedAt: DateTime.Utc) {
  const sql = yield* EvaluationStore
  const e = evaluation
  const write = Effect.gen(function*() {
    yield* checkSupersedes(sql, e)
    // `sql.insert` builds `(columns) VALUES (?, ...)` from the record.
    const [row] = yield* sql<{ readonly id: number }>`INSERT INTO evaluation ${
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
    if (row === undefined) return yield* new StorageError({ message: "the insert returned no row id" })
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

/**
 * A client for the store at `file` that refuses every write, and never creates the file.
 *
 * Column names come back in camelCase (`recorded_at` -> `recordedAt`), so rows
 * decode straight into `Row`.
 */
export const openReadOnly = (file: string): Layer.Layer<SqlClient.SqlClient, StorageError> =>
  sqlite({ filename: file, readonly: true, disableWAL: true, transformResultNames: Str.snakeToCamel })

/**
 * The rows of `evaluation`, oldest first: every row, or only `entity`'s when a
 * database holds several entities. Needs a client that returns camelCase names.
 */
export const evaluationRows = SqlSchema.findAll({
  Request: Schema.UndefinedOr(Schema.String),
  Result: Row,
  execute: (entity) =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      return yield* entity === undefined
        ? sql`
          SELECT id, control, period, result, evidence_path, evidence_sha256, recorded_at, supersedes
          FROM evaluation ORDER BY id`
        : sql`
          SELECT id, control, period, result, evidence_path, evidence_sha256, recorded_at, supersedes
          FROM evaluation WHERE entity = ${entity} ORDER BY id`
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
  if (!(yield* isFile(fs, file))) return Option.none<ReadonlyArray<Row>>()
  const rows = yield* evaluationRows(undefined).pipe(
    Effect.catchTags({
      SqlError: (cause) => Effect.fail(new StorageError({ message: "the store cannot be read", path: file, cause })),
      SchemaError: (cause) =>
        Effect.fail(new StorageError({ message: "the store has a row of the wrong shape", path: file, cause }))
    }),
    Effect.provide(openReadOnly(file))
  )
  return Option.some(rows)
})
