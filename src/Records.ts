/**
 * What a report reads about an entity: its evaluations, its assessment due
 * dates, its resolutions, and whether its evidence still holds. No Python
 * original: Python's `status.py` reads the files directly.
 *
 * A service, so the report does not know where the records are kept. `files`
 * reads them where the CLI writes them, under the client-data root; a server
 * without a disk (phase 3: a Cloudflare Worker on D1) provides another.
 */
import { Context, Effect, FileSystem, Layer, Option, Path } from "effect"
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
