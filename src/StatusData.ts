/**
 * The status snapshot as data: the shape `View.asData` builds and the HTTP API
 * sends. No Python original: Python's `view.as_data` returns an untyped dict.
 *
 * One Schema serves the CLI's JSON envelope, the server's response and the
 * dashboard's decoding, so the three cannot drift apart. The keys stay
 * Python's snake_case, and a missing value is `null`, as the envelope has it.
 */
import { Schema } from "effect"
import { isIsoDate } from "./Workdays.js"

/** A `YYYY-MM-DD` date that exists, as the CLI's `--as-of` takes it. */
export const IsoDate = Schema.String.check(
  Schema.makeFilter((date: string) => isIsoDate(date) || `expected a date (YYYY-MM-DD), got ${date}`)
)

export const RunState = Schema.Literals(["on time", "late", "missing", "to be submitted"])

/** One scheduled run of a control, and what the store says about it. */
export const RunData = Schema.Struct({
  control: Schema.String,
  period: Schema.String,
  year: Schema.Number,
  deadline: IsoDate,
  run_on: IsoDate,
  due_by: IsoDate,
  state: RunState,
  /** The end of the correction chain, when anything is recorded. */
  result: Schema.NullOr(Schema.String)
})
export type RunData = typeof RunData.Type

/** What ended a breach (ADR-119 §4). */
export const ResolutionData = Schema.Struct({
  row: Schema.Number,
  recorded_at: Schema.String,
  resolved_by: Schema.String,
  note: Schema.String
})

/** One watched run that was not on time. */
export const BreachData = Schema.Struct({
  control: Schema.String,
  period: Schema.String,
  state: Schema.Literals(["late", "missing"]),
  began_on: IsoDate,
  resolution: Schema.NullOr(ResolutionData)
})
export type BreachData = typeof BreachData.Type

/** A KCI's verdict over the runs of the controls it watches. */
export const IndicatorData = Schema.Struct({
  id: Schema.String,
  verdict: Schema.Literals(["met", "breached", "incomplete"]),
  due: Schema.Number,
  on_time: Schema.Number,
  not_computable: Schema.Array(Schema.String),
  breaches: Schema.Array(BreachData)
})
export type IndicatorData = typeof IndicatorData.Type

/** Everything the snapshot says about one entity. */
export const EntityData = Schema.Struct({
  entity: Schema.String,
  /** The store's path, or `null` when nothing is recorded yet. */
  store: Schema.NullOr(Schema.String),
  years: Schema.Array(Schema.Number),
  runs: Schema.Array(RunData),
  /** The event-triggered controls: no runs are computed from the register. */
  not_computable: Schema.Array(Schema.String),
  indicators: Schema.Array(IndicatorData),
  /** One line per missing or changed evidence file. */
  evidence_problems: Schema.Array(Schema.String)
})
export type EntityData = typeof EntityData.Type

/** The snapshot as of a date: the envelope's `data` for `abos controls status`. */
export const StatusData = Schema.Struct({
  as_of: IsoDate,
  entities: Schema.Array(EntityData)
})
export type StatusData = typeof StatusData.Type
