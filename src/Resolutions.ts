/**
 * Breach resolutions: what ends a KCI breach (ADR-119 §4–5).
 * Port of `a-bos/src/abos/resolutions.py`.
 *
 * A breach is computed, never recorded: one watched run that is late or missing
 * (the status module). It lasts until the indicator's `escalate_to` role records
 * a **resolution** for that indicator, control and period, with a note on what
 * was done. Only a late run can be resolved; a missing run is recorded first,
 * with its evidence (ADR-119 §4 (a), R-IND-8). That check needs the status
 * computation, so the command that writes a resolution makes it
 * (`abos indicators resolve`); this module stores the row.
 *
 * The rows live in their own append-only file, `controls/resolutions.sqlite`,
 * beside ADR-115's evaluation store and built the same way (strict table, no
 * update, no delete, a correction supersedes one row and keeps the breach it
 * names). A resolution takes effect when it is recorded: it has no date of its
 * own to back-date, so a snapshot as of a past date holds exactly the
 * resolutions that existed then (R-IND-7).
 *
 * The third store, after the evaluation store and the assessment input: its own
 * service, `ResolutionStore`, built by `Store.storeLayer` like the others.
 */
import { Context, type DateTime, Effect, FileSystem, Path, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { RecordRefused, StorageError } from "./Errors.js"
import * as Store from "./Store.js"
import type { IsoDate } from "./Workdays.js"

export const FILE = "resolutions.sqlite"

/** The resolution table: the evaluation store's shape, for breaches. One statement per entry, as in `Store.SCHEMA`. */
export const SCHEMA: ReadonlyArray<string> = [
  `CREATE TABLE IF NOT EXISTS resolution (
  id           INTEGER PRIMARY KEY,
  event        TEXT NOT NULL CHECK (event = 'BreachResolved'),
  entity       TEXT NOT NULL,
  indicator    TEXT NOT NULL,                     -- [[indicator]] id in register.toml
  control      TEXT NOT NULL,                     -- a control the indicator watches
  period       TEXT NOT NULL,                     -- the run's period, as in the store
  resolved_by  TEXT NOT NULL,                     -- a role: the indicator's escalate_to
  note         TEXT NOT NULL CHECK (length(trim(note)) > 0),
  recorded_at  TEXT NOT NULL,                     -- ISO, timezone-aware: when it takes effect
  supersedes   INTEGER UNIQUE REFERENCES resolution(id)
) STRICT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_original_per_breach
  ON resolution(indicator, control, period) WHERE supersedes IS NULL`,
  `CREATE TRIGGER IF NOT EXISTS no_update BEFORE UPDATE ON resolution
  BEGIN SELECT RAISE(ABORT, 'resolutions are append-only'); END`,
  `CREATE TRIGGER IF NOT EXISTS no_delete BEFORE DELETE ON resolution
  BEGIN SELECT RAISE(ABORT, 'resolutions are append-only'); END`
]

/** The current resolution of one breach: the end of its correction chain. */
export interface Resolution {
  /** The row at the end of the chain. */
  readonly id: number
  readonly indicator: string
  readonly control: string
  readonly period: string
  readonly resolvedBy: string
  /** The latest note. */
  readonly note: string
  /** Of the original row: when the breach ended. A correction does not move it. */
  readonly recordedAt: DateTime.Utc
}

/** The writable resolution file: the `SqlClient` of `controls/resolutions.sqlite`. */
export class ResolutionStore extends Context.Service<ResolutionStore, SqlClient.SqlClient>()("abos/ResolutionStore") {}

/** Open the resolution file in `controlsDir` for writing, creating it on first use (see `Store.openStore`). */
export const connect = (controlsDir: string) => Store.storeLayer(ResolutionStore, controlsDir, FILE, SCHEMA)

/** One row of `resolution`, as `insert` writes it. */
interface NewRow {
  readonly entity: string
  readonly indicator: string
  readonly control: string
  readonly period: string
  readonly resolvedBy: string
  readonly note: string
  readonly recordedAt: DateTime.Utc
  readonly supersedes: number | null
}

/** Insert `row` and return its id. */
const insert = (sql: SqlClient.SqlClient, row: NewRow) =>
  Effect.gen(function*() {
    const [inserted] = yield* sql<{ readonly id: number }>`INSERT INTO resolution ${
      sql.insert({
        event: "BreachResolved",
        entity: row.entity,
        indicator: row.indicator,
        control: row.control,
        period: row.period,
        resolved_by: row.resolvedBy,
        note: row.note,
        recorded_at: Store.isoformat(row.recordedAt),
        supersedes: row.supersedes
      })
    } RETURNING id`
    if (inserted === undefined) return yield* new StorageError({ message: "the insert returned no row id" })
    return inserted.id
  })

/** Refuse a note with nothing in it. The table refuses one too; this says why. */
const refusedIfBlank = (note: string) =>
  note.trim() === ""
    ? Effect.fail(new RecordRefused({ message: "a resolution needs a note on what was done" }))
    : Effect.void

/** What `record` needs to know about a resolution. */
export interface NewResolution {
  readonly entity: string
  readonly indicator: string
  readonly control: string
  readonly period: string
  /** A role: the indicator's `escalate_to`. */
  readonly resolvedBy: string
  readonly note: string
  readonly recordedAt: DateTime.Utc
}

/**
 * Record the resolution of the breach of `control` in `period` under `indicator`,
 * and return its row id.
 *
 * Fails with `RecordRefused` if the note is blank, or the breach is already
 * resolved (correct its resolution instead).
 */
export const record = Effect.fn("Resolutions.record")(function*(r: NewResolution) {
  yield* refusedIfBlank(r.note)
  const sql = yield* ResolutionStore
  return yield* insert(sql, { ...r, supersedes: null }).pipe(
    Effect.catchTag("SqlError", (error) =>
      Effect.fail(
        Store.isConstraint(error)
          ? new RecordRefused({
            message: "the breach is already resolved: correct its resolution instead",
            indicator: r.indicator,
            control: r.control,
            period: r.period,
            cause: error
          })
          : new StorageError({ message: "the resolution could not be written", path: FILE, cause: error })
      ))
  )
})

/** What `correct` needs: the indicator, its row to correct, and the new note. */
export interface Correction {
  readonly indicator: string
  readonly supersedes: number
  readonly note: string
  readonly recordedAt: DateTime.Utc
}

/**
 * Record a corrected note for `indicator`'s resolution in row `supersedes`, and
 * return its row id. The breach it names is copied from that row.
 *
 * Fails with `RecordRefused` if the note is blank, or that row does not exist,
 * belongs to another indicator, or is already corrected.
 *
 * Unlike Python, the lookup of the row and the insert run in one transaction.
 */
export const correct = Effect.fn("Resolutions.correct")(function*(c: Correction) {
  yield* refusedIfBlank(c.note)
  const sql = yield* ResolutionStore
  const write = Effect.gen(function*() {
    const [old] = yield* sql<{
      readonly entity: string
      readonly indicator: string
      readonly control: string
      readonly period: string
      readonly resolved_by: string
    }>`SELECT entity, indicator, control, period, resolved_by FROM resolution
       WHERE id = ${c.supersedes} AND indicator = ${c.indicator}`
    if (old === undefined) {
      return yield* new RecordRefused({
        message: "that indicator has no such resolution",
        id: c.supersedes,
        indicator: c.indicator
      })
    }
    return yield* insert(sql, {
      entity: old.entity,
      indicator: old.indicator,
      control: old.control,
      period: old.period,
      resolvedBy: old.resolved_by,
      note: c.note,
      recordedAt: c.recordedAt,
      supersedes: c.supersedes
    })
  })

  return yield* sql.withTransaction(write).pipe(
    Effect.catchTag("SqlError", (error) =>
      Effect.fail(
        Store.isConstraint(error)
          ? new RecordRefused({ message: "that resolution is already corrected", id: c.supersedes, cause: error })
          : new StorageError({ message: "the correction could not be written", path: FILE, cause: error })
      ))
  )
})

/** A row of `resolution` as `current` reads it; the read-only client returns camelCase names. */
export const StoredResolution = Schema.Struct({
  id: Schema.Int,
  indicator: Schema.String,
  control: Schema.String,
  period: Schema.String,
  resolvedBy: Schema.String,
  note: Schema.String,
  recordedAt: Schema.DateTimeUtcFromString,
  supersedes: Schema.NullOr(Schema.Int)
})
export type StoredResolution = typeof StoredResolution.Type

/** The rows of `resolution`, oldest first: every row, or only `entity`'s (see `Store.evaluationRows`). */
export const resolutionRows = SqlSchema.findAll({
  Request: Schema.UndefinedOr(Schema.String),
  Result: StoredResolution,
  execute: (entity) =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      return yield* entity === undefined
        ? sql`
          SELECT id, indicator, control, period, resolved_by, note, recorded_at, supersedes
          FROM resolution ORDER BY id`
        : sql`
          SELECT id, indicator, control, period, resolved_by, note, recorded_at, supersedes
          FROM resolution WHERE entity = ${entity} ORDER BY id`
    })
})

/**
 * Of `all`, every breach's current resolution recorded by `asOf`, in the order
 * the breaches were first resolved.
 */
export const standing = (all: ReadonlyArray<StoredResolution>, asOf: IsoDate): ReadonlyArray<Resolution> => {
  const rows = all.filter((r) => Store.recordedBy(r.recordedAt, asOf))
  const correctionOf = new Map<number, StoredResolution>(
    rows.flatMap((r) => (r.supersedes === null ? [] : [[r.supersedes, r] as const]))
  )
  return rows
    .filter((r) => r.supersedes === null)
    .map((original): Resolution => {
      let end = original
      for (let next = correctionOf.get(end.id); next !== undefined; next = correctionOf.get(end.id)) end = next
      return {
        id: end.id,
        indicator: original.indicator,
        control: original.control,
        period: original.period,
        resolvedBy: original.resolvedBy,
        note: end.note,
        recordedAt: original.recordedAt
      }
    })
}

/**
 * Every breach's current resolution recorded by `asOf`, in the order the
 * breaches were first resolved; none without a file. The file is opened
 * read-only and never created.
 */
export const current = Effect.fn("Resolutions.current")(function*(controlsDir: string, asOf: IsoDate) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(controlsDir, FILE)
  if (!(yield* Store.isFile(fs, file))) return [] as ReadonlyArray<Resolution>

  const all = yield* resolutionRows(undefined).pipe(
    Effect.catchTags({
      SqlError: (cause) => Effect.fail(new StorageError({ message: "the resolution file cannot be read", path: file, cause })),
      SchemaError: (cause) =>
        Effect.fail(new StorageError({ message: "the resolution file has a row of the wrong shape", path: file, cause }))
    }),
    Effect.provide(Store.openReadOnly(file))
  )
  return standing(all, asOf)
})
