/**
 * What a report reads about an entity: its evaluations, its assessment due
 * dates, its resolutions, and whether its evidence still holds. No Python
 * original: Python's `status.py` reads the files directly.
 *
 * A service, so the report does not know where the records are kept. `files`
 * reads them where the CLI writes them, under the client-data root; a server
 * without a disk (phase 3: a Cloudflare Worker on D1) provides another.
 */
import { Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { SqlClient, type SqlError, SqlSchema } from "effect/sql"
import * as Assessments from "./Assessments.js"
import { type ConfigError, StorageError } from "./Errors.js"
import * as Register from "./Register.js"
import * as Resolutions from "./Resolutions.js"
import * as Store from "./Store.js"
import type { IsoDate } from "./Workdays.js"

/** An entity's evaluations, and where they are kept, for the report to name. */
export interface Evaluations {
  readonly location: string
  readonly rows: ReadonlyArray<Store.Row>
}

/** A failure to read the records: the settings, or a store. */
export type ReadError = ConfigError | StorageError

export class Records extends Context.Service<Records, {
  /** Every evaluation recorded, oldest first; `None` when nothing is recorded yet. */
  readonly evaluations: (entity: string) => Effect.Effect<Option.Option<Evaluations>, ReadError>
  /** The assessment due dates that stand, as recorded by `asOf`. */
  readonly dueDates: (entity: string, asOf: IsoDate) => Effect.Effect<ReadonlyArray<Assessments.DueDate>, ReadError>
  /** The resolutions that stand, as recorded by `asOf`. */
  readonly resolutions: (entity: string, asOf: IsoDate) => Effect.Effect<ReadonlyArray<Resolutions.Resolution>, ReadError>
  /** One line per row whose evidence is gone or no longer has its recorded hash. */
  readonly evidenceProblems: (entity: string, rows: ReadonlyArray<Store.Row>) => Effect.Effect<ReadonlyArray<string>, ReadError>
}>()("abos/Records") {}

/** One line per row whose evidence file is gone or no longer has its recorded hash. */
export const evidenceProblems = Effect.fn("Records.evidenceProblems")(
  function*(controlsDir: string, rows: ReadonlyArray<Store.Row>) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const problems: Array<string> = []
    for (const row of rows) {
      const file = path.join(controlsDir, ...row.evidencePath.split("/"))
      if (!(yield* Store.isFile(fs, file))) {
        problems.push(`row ${row.id}: evidence ${row.evidencePath} is missing`)
        continue
      }
      const hash = yield* Store.sha256File(file).pipe(
        Effect.mapError((cause) => new StorageError({ message: "the evidence cannot be read", path: file, cause }))
      )
      if (hash !== row.evidenceSha256) problems.push(`row ${row.id}: evidence ${row.evidencePath} has changed`)
    }
    return problems
  }
)

/**
 * The records as the CLI writes them: each entity's stores and evidence under
 * `<dataRoot>/<client directory>/controls`. `dataRoot` is read on every call,
 * so an unset `FT_DATA_DIR` fails that call, not the Layer.
 */
export const files = (dataRoot: Effect.Effect<string, ConfigError>): Layer.Layer<Records, never, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    Records,
    Effect.gen(function*() {
      const disk = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
      const path = yield* Path.Path
      const controlsDir = (entity: string) =>
        Effect.map(dataRoot, (root) => Store.controlsDirectory(path.join(root, Register.clientDirectory(entity))))
      const onDisk = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
        Effect.provideContext(effect, disk)

      return Records.of({
        evaluations: (entity) =>
          Effect.flatMap(controlsDir(entity), (dir) =>
            onDisk(Store.readRows(dir)).pipe(
              Effect.map(Option.map((rows): Evaluations => ({ location: path.join(dir, Store.STORE), rows })))
            )),
        dueDates: (entity, asOf) => Effect.flatMap(controlsDir(entity), (dir) => onDisk(Assessments.current(dir, asOf))),
        resolutions: (entity, asOf) => Effect.flatMap(controlsDir(entity), (dir) => onDisk(Resolutions.current(dir, asOf))),
        evidenceProblems: (entity, rows) =>
          Effect.flatMap(controlsDir(entity), (dir) => onDisk(evidenceProblems(dir, rows)))
      })
    })
  )

/** The records under one data root, for tests and tools that already know it. */
export const at = (dataRoot: string) => files(Effect.succeed(dataRoot))

/**
 * The evidence a database holds for: the hash of each file as it is kept,
 * which `sql` compares with the hash an evaluation recorded. Where the bytes
 * themselves are kept is not the database's concern.
 */
export const EVIDENCE_TABLE = `CREATE TABLE IF NOT EXISTS evidence (
  entity  TEXT NOT NULL,
  path    TEXT NOT NULL,                     -- as evaluation.evidence_path
  sha256  TEXT NOT NULL,                     -- of the file as kept
  PRIMARY KEY (entity, path)
) STRICT`

/**
 * The schema of one database holding every entity's records: the three
 * stores' tables, as the files have them, and `evidence`. Their rows already
 * name their entity. Each store calls its triggers `no_update` and `no_delete`,
 * which one database cannot hold three times over, so here each is named after
 * its table: `evaluation_no_update`, and so on.
 */
export const SCHEMA: ReadonlyArray<string> = [
  ...withTableTriggers("evaluation", Store.SCHEMA),
  ...withTableTriggers("due_date", Assessments.SCHEMA),
  ...withTableTriggers("resolution", Resolutions.SCHEMA),
  EVIDENCE_TABLE
]

function withTableTriggers(table: string, statements: ReadonlyArray<string>): ReadonlyArray<string> {
  return statements.map((s) => s.replace(/TRIGGER IF NOT EXISTS (no_\w+)/, `TRIGGER IF NOT EXISTS ${table}_$1`))
}

/** The current hash of each evidence file of `entity` the database holds, by path. */
const evidenceHashes = SqlSchema.findAll({
  Request: Schema.String,
  Result: Schema.Struct({ path: Schema.String, sha256: Schema.String }),
  execute: (entity) =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      return yield* sql`SELECT path, sha256 FROM evidence WHERE entity = ${entity}`
    })
})

/**
 * Every entity's records in one SQL database with `SCHEMA` (D1, on a Worker):
 * the same rows the files hold, chosen by their `entity` column. `name` is
 * what a report gives as the records' location.
 *
 * The client must return camelCase column names, as the files' read-only
 * client does (`transformResultNames`). It only reads: the CLI's commands
 * write the files, never this database.
 */
export const sql = (name: string): Layer.Layer<Records, never, SqlClient.SqlClient> =>
  Layer.effect(
    Records,
    Effect.gen(function*() {
      const client = yield* SqlClient.SqlClient
      const read = <A>(what: string, effect: Effect.Effect<A, SqlError.SqlError | Schema.SchemaError, SqlClient.SqlClient>) =>
        effect.pipe(
          Effect.provideService(SqlClient.SqlClient, client),
          Effect.catchTags({
            SqlError: (cause) => Effect.fail(new StorageError({ message: `the ${what} cannot be read`, path: name, cause })),
            SchemaError: (cause) =>
              Effect.fail(new StorageError({ message: `the ${what} have a row of the wrong shape`, path: name, cause }))
          })
        )

      return Records.of({
        evaluations: (entity) =>
          read("evaluations", Store.evaluationRows(entity)).pipe(
            Effect.map((rows) => (rows.length === 0 ? Option.none() : Option.some({ location: name, rows })))
          ),
        dueDates: (entity, asOf) =>
          Effect.map(read("assessment due dates", Assessments.dueDateRows(entity)), (rows) => Assessments.standing(rows, asOf)),
        resolutions: (entity, asOf) =>
          Effect.map(read("resolutions", Resolutions.resolutionRows(entity)), (rows) => Resolutions.standing(rows, asOf)),
        evidenceProblems: (entity, rows) =>
          Effect.map(read("evidence hashes", evidenceHashes(entity)), (held) => {
            const hashOf = new Map(held.map((e) => [e.path, e.sha256]))
            return rows.flatMap((row) => {
              const hash = hashOf.get(row.evidencePath)
              if (hash === undefined) return [`row ${row.id}: evidence ${row.evidencePath} is missing`]
              return hash === row.evidenceSha256 ? [] : [`row ${row.id}: evidence ${row.evidencePath} has changed`]
            })
          })
      })
    })
  )
