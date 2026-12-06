/**
 * The policy register as a-bos reads it: its controls and their schedules (ADR-117).
 * Port of `a-bos/src/abos/register.py`.
 *
 * What this module shows of Effect:
 *
 * - **Schema** decodes the parsed TOML into typed rows, so a malformed register
 *   fails with a `ConfigError` at load time, not with `undefined` later.
 * - **FileSystem** is a service the effect requires, not a global: tests and the
 *   Node runtime each provide their own.
 * - **Context.Service + Layer**: `PolicyRegister` is the loaded register as a
 *   service, so commands ask for it instead of loading it themselves.
 * - **Option** replaces Python's `None` for the optional schedule fields.
 */
import { Context, Effect, FileSystem, Layer, Option, Schema } from "effect"
import { parse, TomlDate } from "smol-toml"
import { ConfigError, RecordRefused } from "./Errors.js"

/** The trigger whose due dates are recorded as input (ADR-117 §4). */
export const ASSESSMENT_TRIGGER = "assessment-received"

/** The period of an assessment-triggered run: `<assessment>/<instalment>`. */
const ASSESSMENT_PERIOD = /^\S+\/[1-9]\d*$/

/** What one run checks, per ADR-117 §1 `period`: 2026-10, 2026-Q3, 2026. */
const PERIOD_SHAPES = {
  month: /^\d{4}-(0[1-9]|1[0-2])$/,
  quarter: /^\d{4}-Q[1-4]$/,
  year: /^\d{4}$/
} as const

const Period = Schema.Literals(["month", "quarter", "year"])
export type Period = typeof Period.Type

// --- The register's shape, as far as a-bos needs it. Other keys are ignored. ---

/** A count of days or months: a negative one would silently give the start date. */
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const RawSchedule = Schema.Struct({
  period: Schema.optionalKey(Period),
  trigger: Schema.optionalKey(Schema.String),
  deadline_months_after: Schema.optionalKey(Count),
  run_working_days_before: Schema.optionalKey(Count)
})

/**
 * A TOML local date (`2026-11-24`). smol-toml parses every TOML date and time
 * to a `TomlDate` (a subclass of `Date`), so a plain `Schema.Date` would also
 * take a time (`09:00:00`) or a date-time. The filter keeps dates only.
 */
const LocalDate = Schema.instanceOf(TomlDate).check(
  Schema.makeFilter((d) => d.isDate() || `expected a date (YYYY-MM-DD), got ${d.toISOString()}`)
)

const RawControl = Schema.Struct({
  id: Schema.String,
  entity: Schema.String,
  /** The `[[risk]]` the control treats. */
  risk: Schema.optionalKey(Schema.String),
  schedule: Schema.optionalKey(RawSchedule),
  linked_on: Schema.optionalKey(LocalDate)
})

const RawRisk = Schema.Struct({
  id: Schema.String,
  entity: Schema.String,
  tax: Schema.optionalKey(Schema.String),
  statement: Schema.optionalKey(Schema.String)
})

/** A risk `[[assessment]]` (ADR-0007): not a tax assessment, whose due dates `Assessments` records. */
const RawRiskAssessment = Schema.Struct({
  risk: Schema.String,
  basis: Schema.String,
  level: Schema.Int,
  assessed_on: Schema.optionalKey(LocalDate)
})

/** `[scale.<ENTITY>]`: the names of the levels its assessments use. */
const RawScale = Schema.Struct({
  levels: Schema.optionalKey(Schema.Array(Schema.Struct({ level: Schema.Int, name: Schema.optionalKey(Schema.String) })))
})

const RawIndicator = Schema.Struct({
  id: Schema.String,
  entity: Schema.String,
  controls: Schema.optionalKey(Schema.Array(Schema.String)),
  grace_working_days: Count,
  escalate_to: Schema.optionalKey(Schema.String)
})

const RawRegister = Schema.Struct({
  control: Schema.optionalKey(Schema.Array(RawControl)),
  indicator: Schema.optionalKey(Schema.Array(RawIndicator)),
  risk: Schema.optionalKey(Schema.Array(RawRisk)),
  assessment: Schema.optionalKey(Schema.Array(RawRiskAssessment)),
  scale: Schema.optionalKey(Schema.Record(Schema.String, RawScale))
})

// --- The domain types. ---

/** A `[[control]]` entry, as far as recording and reporting evaluations need it. */
export interface Control {
  readonly id: string
  readonly entity: string
  /** month | quarter | year, for a computed schedule. */
  readonly period: Option.Option<Period>
  /** What starts the run, for a schedule the calendar cannot give. */
  readonly trigger: Option.Option<string>
  readonly deadlineMonthsAfter: Option.Option<number>
  readonly runWorkingDaysBefore: Option.Option<number>
  /** When the control was linked (`YYYY-MM-DD`): no run is due before it. */
  readonly linkedOn: Option.Option<string>
  /** The risk the control treats. */
  readonly risk: Option.Option<string>
}

/** A `[[risk]]` entry, as far as the risk ratings need it. */
export interface Risk {
  readonly id: string
  readonly entity: string
  readonly tax: Option.Option<string>
  readonly statement: string
}

/** A risk `[[assessment]]`: one rating of one risk, gross or net. */
export interface RiskAssessment {
  readonly risk: string
  /** `gross` or `net`. */
  readonly basis: string
  readonly level: number
  /** `YYYY-MM-DD`. */
  readonly assessedOn: Option.Option<string>
}

/** An `[[indicator]]` entry: the controls it watches and its grace (ADR-114, ADR-117). */
export interface Indicator {
  readonly id: string
  readonly entity: string
  readonly controls: ReadonlyArray<string>
  readonly graceWorkingDays: number
  /** The role that resolves a breach (ADR-119 §4). */
  readonly escalateTo: Option.Option<string>
}

/** The loaded register: controls by id; indicators, risks and risk assessments in declaration order. */
export interface Register {
  readonly controls: ReadonlyMap<string, Control>
  readonly indicators: ReadonlyArray<Indicator>
  readonly risks: ReadonlyArray<Risk>
  readonly riskAssessments: ReadonlyArray<RiskAssessment>
  /** Per entity, the name of each level of its `[scale]`. */
  readonly scales: ReadonlyMap<string, ReadonlyMap<number, string>>
}

/** A TOML local date as `YYYY-MM-DD`. */
const isoDate = (d: TomlDate): string => d.toISOString().slice(0, 10)

const toControl = (raw: typeof RawControl.Type): Control => ({
  id: raw.id,
  entity: raw.entity,
  period: Option.fromNullishOr(raw.schedule?.period),
  trigger: Option.fromNullishOr(raw.schedule?.trigger),
  deadlineMonthsAfter: Option.fromNullishOr(raw.schedule?.deadline_months_after),
  runWorkingDaysBefore: Option.fromNullishOr(raw.schedule?.run_working_days_before),
  linkedOn: Option.map(Option.fromNullishOr(raw.linked_on), isoDate),
  risk: Option.fromNullishOr(raw.risk)
})

const toRisk = (raw: typeof RawRisk.Type): Risk => ({
  id: raw.id,
  entity: raw.entity,
  tax: Option.fromNullishOr(raw.tax),
  statement: raw.statement ?? ""
})

const toRiskAssessment = (raw: typeof RawRiskAssessment.Type): RiskAssessment => ({
  risk: raw.risk,
  basis: raw.basis,
  level: raw.level,
  assessedOn: Option.map(Option.fromNullishOr(raw.assessed_on), isoDate)
})

const toScales = (raw: typeof RawRegister.Type["scale"]): ReadonlyMap<string, ReadonlyMap<number, string>> =>
  new Map(
    Object.entries(raw ?? {}).map(([entity, scale]) => [
      entity,
      new Map((scale.levels ?? []).map((l) => [l.level, l.name ?? ""]))
    ])
  )

const toIndicator = (raw: typeof RawIndicator.Type): Indicator => ({
  id: raw.id,
  entity: raw.entity,
  controls: raw.controls ?? [],
  graceWorkingDays: raw.grace_working_days,
  escalateTo: Option.fromNullishOr(raw.escalate_to)
})

/** The ids that occur more than once in `ids`, in first-seen order. */
const duplicates = (ids: ReadonlyArray<string>): ReadonlyArray<string> => {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const id of ids) (seen.has(id) ? repeated : seen).add(id)
  return [...repeated]
}

/**
 * What is wrong with a decoded register beyond its shape, or `undefined` if nothing.
 *
 * The rules a schema cannot state field by field: ids are unique, every control
 * has exactly one of a period and a trigger, and every control an indicator
 * watches is declared.
 */
const inconsistency = (raw: typeof RawRegister.Type): string | undefined => {
  const controls = raw.control ?? []
  const indicators = raw.indicator ?? []

  const twice = [...duplicates(controls.map((c) => c.id)), ...duplicates(indicators.map((i) => i.id))]
  if (twice.length > 0) return `ids declared more than once: ${twice.join(", ")}`

  const unscheduled = controls.filter((c) => (c.schedule?.period === undefined) === (c.schedule?.trigger === undefined))
  if (unscheduled.length > 0) {
    return `controls need exactly one of schedule.period and schedule.trigger: ${unscheduled.map((c) => c.id).join(", ")}`
  }

  const declared = new Set(controls.map((c) => c.id))
  const unknown = indicators.flatMap((i) => (i.controls ?? []).filter((id) => !declared.has(id)).map((id) => `${i.id} -> ${id}`))
  if (unknown.length > 0) return `indicators watch undeclared controls: ${unknown.join(", ")}`

  return undefined
}

/**
 * The register at `path`, decoded and checked.
 *
 * Fails with `ConfigError` if the file is missing, is not valid TOML, does not
 * have the shape above, or is inconsistent (see `inconsistency`).
 */
export const load = Effect.fn("Register.load")(function*(path: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(path).pipe(
    Effect.mapError((cause) => new ConfigError({ message: "the policy register cannot be read", path, cause }))
  )
  return yield* parseText(text, path)
})

/**
 * The register in `text`, the TOML of `register.toml`; `path` names it in a
 * refusal. For a runtime without files (a Worker), which ships the text.
 */
export const parseText = Effect.fn("Register.parseText")(function*(text: string, path: string) {
  // `cause` is optional: an inconsistency (below) has nothing underneath it.
  const refuse = (message: string, cause?: unknown) =>
    new ConfigError(cause === undefined ? { message, path } : { message, path, cause })

  const toml = yield* Effect.try({
    try: () => parse(text),
    catch: (cause) => refuse("the policy register is not valid TOML", cause)
  })
  const raw = yield* Schema.decodeUnknownEffect(RawRegister)(toml).pipe(
    Effect.mapError((issue) => refuse(`the policy register has the wrong shape: ${issue.message}`, issue))
  )
  const problem = inconsistency(raw)
  if (problem !== undefined) return yield* refuse(`the policy register is inconsistent: ${problem}`)
  return {
    controls: new Map((raw.control ?? []).map((c) => [c.id, toControl(c)])),
    indicators: (raw.indicator ?? []).map(toIndicator),
    risks: (raw.risk ?? []).map(toRisk),
    riskAssessments: (raw.assessment ?? []).map(toRiskAssessment),
    scales: toScales(raw.scale)
  } satisfies Register
})

/** The loaded register as a service: provide it once, read it anywhere. */
export class PolicyRegister extends Context.Service<PolicyRegister, Register>()("abos/PolicyRegister") {
  /** Load the register at `path` into the service. Needs a FileSystem. */
  static readonly layer = (path: string) => Layer.effect(PolicyRegister, load(path))
}

/** The control `controlId`, or `RecordRefused` if the register declares none. */
export const find = (register: Register, controlId: string): Effect.Effect<Control, RecordRefused> => {
  const control = register.controls.get(controlId)
  return control === undefined
    ? Effect.fail(new RecordRefused({ message: "the register declares no such control", control: controlId }))
    : Effect.succeed(control)
}

/** The indicator `indicatorId`, or `RecordRefused` if the register declares none. */
export const findIndicator = (register: Register, indicatorId: string): Effect.Effect<Indicator, RecordRefused> => {
  const indicator = register.indicators.find((i) => i.id === indicatorId)
  return indicator === undefined
    ? Effect.fail(new RecordRefused({ message: "the register declares no such indicator", indicator: indicatorId }))
    : Effect.succeed(indicator)
}

/**
 * Refuse a `period` that is not the shape the control's schedule checks.
 *
 * An assessment-triggered control's period is `<assessment>/<instalment>`.
 * Another triggered control's period names its run and only has to be non-empty.
 */
export const checkPeriod = (control: Control, period: string): Effect.Effect<void, RecordRefused> => {
  const refuse = (message: string) => Effect.fail(new RecordRefused({ message, control: control.id, period }))

  if (Option.contains(control.trigger, ASSESSMENT_TRIGGER)) {
    return ASSESSMENT_PERIOD.test(period) ? Effect.void : refuse("an assessment's run is <assessment>/<instalment>")
  }
  return Option.match(control.period, {
    onNone: () => (period.trim() !== "" ? Effect.void : refuse("a triggered control needs a non-empty period")),
    onSome: (kind) =>
      PERIOD_SHAPES[kind].test(period) ? Effect.void : refuse(`the period does not have the shape of a ${kind}`)
  })
}

/** The data directory of `entity`: the register says `TELCO`, the data root `telco`. */
export const clientDirectory = (entity: string): string => entity.toLowerCase()
