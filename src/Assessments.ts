/**
 * The assessment input: the payment due dates of tax assessments (ADR-117 §4).
 * Port of `a-bos/src/abos/assessments.py`.
 *
 * A control whose schedule is `trigger = "assessment-received"` (Telco's VPB
 * payment check) has no date the calendar can give: its due dates are printed on
 * the assessments the tax authority sends. This module records them, so the status
 * command can compute that control's runs like any other.
 *
 * **One row per due date** (maintainer's decision, 2026-11-26). A final assessment
 * has one; a provisional assessment paid in monthly instalments has one per
 * instalment, entered from the schedule on the assessment, numbered from 1. Each
 * due date is one run of the payment check, period `<assessment>/<instalment>`.
 * Paying a provisional assessment at once does not remove its later instalments:
 * their checks still run and pass, the portal showing them paid.
 *
 * The rows live in their own append-only file, `controls/assessments.sqlite`,
 * beside ADR-115's evaluation store and built the same way (strict table, no
 * update, no delete, a correction supersedes one row of the same instalment).
 * ADR-115 keeps its one event type. An assessment nobody records does not exist
 * for the KCI: recording each one when it arrives is part of the procedure.
 *
 * Known limit: an assessment withdrawn or replaced (a new provisional assessment
 * for the same year) has no form here yet; its instalments stay due until they
 * are corrected.
 *
 * What this module shows of Effect: a second store beside the evaluation store,
 * each its own service (`AssessmentStore`, `Store.EvaluationStore`), so a command
 * can hold both without one `SqlClient` standing in for the other.
 */
import { Context, type DateTime, Effect, FileSystem, Path, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import { RecordRefused, StorageError } from "./Errors.js"
import * as Store from "./Store.js"
import type { IsoDate } from "./Workdays.js"

export const FILE = "assessments.sqlite"

/** The due-date table: the evaluation store's shape, for assessments. One statement per entry, as in `Store.SCHEMA`. */
export const SCHEMA: ReadonlyArray<string> = [
  `CREATE TABLE IF NOT EXISTS due_date (
  id           INTEGER PRIMARY KEY,
  event        TEXT NOT NULL CHECK (event = 'AssessmentReceived'),
  entity       TEXT NOT NULL,
  control      TEXT NOT NULL,                 -- the payment check the due date schedules
  assessment   TEXT NOT NULL,                 -- the number on the assessment
  instalment   INTEGER NOT NULL CHECK (instalment >= 1),
  due_on       TEXT NOT NULL,                 -- ISO
  received_on  TEXT NOT NULL,                 -- ISO
  recorded_at  TEXT NOT NULL,                 -- ISO, timezone-aware
  supersedes   INTEGER UNIQUE REFERENCES due_date(id)
) STRICT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_original_per_instalment
  ON due_date(control, assessment, instalment) WHERE supersedes IS NULL`,
  `CREATE TRIGGER IF NOT EXISTS no_update BEFORE UPDATE ON due_date
  BEGIN SELECT RAISE(ABORT, 'assessment due dates are append-only'); END`,
  `CREATE TRIGGER IF NOT EXISTS no_delete BEFORE DELETE ON due_date
  BEGIN SELECT RAISE(ABORT, 'assessment due dates are append-only'); END`
]

/** The current due date of one instalment of one assessment. */
export interface DueDate {
  readonly control: string
  readonly assessment: string
  readonly instalment: number
  readonly dueOn: IsoDate
  /** The run's period, as the evaluation store records it: `<assessment>/<instalment>`. */
  readonly period: string
}

const dueDate = (control: string, assessment: string, instalment: number, dueOn: IsoDate): DueDate => ({
  control,
  assessment,
  instalment,
  dueOn,
  period: `${assessment}/${instalment}`
})

/** The writable assessment input: the `SqlClient` of `controls/assessments.sqlite`. */
export class AssessmentStore extends Context.Service<AssessmentStore, SqlClient.SqlClient>()("abos/AssessmentStore") {}

/** Open the assessment file in `controlsDir` for writing, creating it on first use (see `Store.openStore`). */
export const connect = (controlsDir: string) => Store.storeLayer(AssessmentStore, controlsDir, FILE, SCHEMA)

/** One row of `due_date`, as `insert` writes it. */
interface NewRow {
  readonly entity: string
  readonly control: string
  readonly assessment: string
  readonly instalment: number
  readonly dueOn: IsoDate
  readonly receivedOn: IsoDate
  readonly recordedAt: string
  readonly supersedes: number | null
}

/** Insert `row` and return its id. */
const insert = (sql: SqlClient.SqlClient, row: NewRow) =>
  Effect.gen(function*() {
    const [inserted] = yield* sql<{ readonly id: number }>`INSERT INTO due_date ${
      sql.insert({
        event: "AssessmentReceived",
        entity: row.entity,
        control: row.control,
        assessment: row.assessment,
        instalment: row.instalment,
        due_on: row.dueOn,
        received_on: row.receivedOn,
        recorded_at: row.recordedAt,
        supersedes: row.supersedes
      })
    } RETURNING id`
    if (inserted === undefined) return yield* new StorageError({ message: "the insert returned no row id" })
    return inserted.id
  })

/** What `record` needs to know about an assessment. */
export interface Assessment {
  readonly entity: string
  /** The payment check the due dates schedule. */
  readonly control: string
  /** The number on the assessment. */
  readonly assessment: string
  /** Instalment 1's due date first. */
  readonly dueDates: ReadonlyArray<IsoDate>
  readonly receivedOn: IsoDate
  readonly recordedAt: DateTime.Utc
}

/**
 * Record an assessment's due dates as instalments 1, 2, ..., in one transaction,
 * and return their row ids.
 *
 * Fails with `RecordRefused` if no due date is given, or the assessment's
 * instalments are already recorded (correct one instead); with `StorageError`
 * if the database fails for any other reason. Nothing is written when it fails.
 */
export const record = Effect.fn("Assessments.record")(function*(a: Assessment) {
  if (a.dueDates.length === 0) {
    return yield* new RecordRefused({ message: "an assessment needs at least one due date", assessment: a.assessment })
  }
  const sql = yield* AssessmentStore
  const recordedAt = Store.isoformat(a.recordedAt)
  const writeAll = Effect.forEach(a.dueDates, (dueOn, i) =>
    insert(sql, {
      entity: a.entity,
      control: a.control,
      assessment: a.assessment,
      instalment: i + 1,
      dueOn,
      receivedOn: a.receivedOn,
      recordedAt,
      supersedes: null
    }))

  return yield* sql.withTransaction(writeAll).pipe(
    Effect.catchTag("SqlError", (error) =>
      Effect.fail(
        Store.isConstraint(error)
          ? new RecordRefused({
            message: "the assessment is already recorded: correct an instalment instead",
            assessment: a.assessment,
            cause: error
          })
          : new StorageError({ message: "the assessment could not be written", path: FILE, cause: error })
      ))
  )
})

/** What `correct` needs: the row to correct, and the instalment's new due date. */
export interface Correction {
  readonly supersedes: number
  readonly dueOn: IsoDate
  readonly recordedAt: DateTime.Utc
}

/**
 * Record a corrected due date for the instalment of row `supersedes`, and return its row id.
 * Everything but the due date is copied from that row.
 *
 * Fails with `RecordRefused` if that row does not exist, or is already corrected.
 */
export const correct = Effect.fn("Assessments.correct")(function*(c: Correction) {
  const sql = yield* AssessmentStore
  const write = Effect.gen(function*() {
    const [old] = yield* sql<{
      readonly entity: string
      readonly control: string
      readonly assessment: string
      readonly instalment: number
      readonly received_on: string
    }>`SELECT entity, control, assessment, instalment, received_on FROM due_date WHERE id = ${c.supersedes}`
    if (old === undefined) {
      return yield* new RecordRefused({ message: "the due date to correct does not exist", id: c.supersedes })
    }
    return yield* insert(sql, {
      entity: old.entity,
      control: old.control,
      assessment: old.assessment,
      instalment: old.instalment,
      dueOn: c.dueOn,
      receivedOn: old.received_on,
      recordedAt: Store.isoformat(c.recordedAt),
      supersedes: c.supersedes
    })
  })

  return yield* sql.withTransaction(write).pipe(
    Effect.catchTag("SqlError", (error) =>
      Effect.fail(
        Store.isConstraint(error)
          ? new RecordRefused({ message: "that due date is already corrected", id: c.supersedes, cause: error })
          : new StorageError({ message: "the correction could not be written", path: FILE, cause: error })
      ))
  )
})

/** A row of `due_date` as `current` reads it; the read-only client returns camelCase names. */
export const StoredDueDate = Schema.Struct({
  id: Schema.Int,
  control: Schema.String,
  assessment: Schema.String,
  instalment: Schema.Int,
  dueOn: Schema.String,
  supersedes: Schema.NullOr(Schema.Int),
  recordedAt: Schema.DateTimeUtcFromString
})

export type StoredDueDate = typeof StoredDueDate.Type

/** The rows of `due_date`, oldest first: every row, or only `entity`'s (see `Store.evaluationRows`). */
export const dueDateRows = SqlSchema.findAll({
  Request: Schema.UndefinedOr(Schema.String),
  Result: StoredDueDate,
  execute: (entity) =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      return yield* entity === undefined
        ? sql`
          SELECT id, control, assessment, instalment, due_on, supersedes, recorded_at
          FROM due_date ORDER BY id`
        : sql`
          SELECT id, control, assessment, instalment, due_on, supersedes, recorded_at
          FROM due_date WHERE entity = ${entity} ORDER BY id`
    })
})

/**
 * Of `all`, every instalment's current due date (the end of its correction
 * chain), oldest first. With `asOf`, only the rows recorded by then count.
 */
export const standing = (all: ReadonlyArray<StoredDueDate>, asOf?: IsoDate): ReadonlyArray<DueDate> => {
  const rows = asOf === undefined ? all : all.filter((r) => Store.recordedBy(r.recordedAt, asOf))
  const replaced = new Set(rows.flatMap((r) => (r.supersedes === null ? [] : [r.supersedes])))
  return rows
    .filter((r) => !replaced.has(r.id))
    .map((r): DueDate => dueDate(r.control, r.assessment, r.instalment, r.dueOn))
}

/**
 * Every instalment's current due date (the end of its correction chain), oldest
 * first; none without a file. The file is opened read-only and never created.
 *
 * With `asOf`, only the rows recorded by then count (`Store.recordedBy`): a
 * correction recorded later does not change an earlier snapshot.
 */
export const current = Effect.fn("Assessments.current")(function*(controlsDir: string, asOf?: IsoDate) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(controlsDir, FILE)
  if (!(yield* Store.isFile(fs, file))) return [] as ReadonlyArray<DueDate>

  const all = yield* dueDateRows(undefined).pipe(
    Effect.catchTags({
      SqlError: (cause) => Effect.fail(new StorageError({ message: "the assessment file cannot be read", path: file, cause })),
      SchemaError: (cause) =>
        Effect.fail(new StorageError({ message: "the assessment file has a row of the wrong shape", path: file, cause }))
    }),
    Effect.provide(Store.openReadOnly(file))
  )
  return standing(all, asOf)
})
