/**
 * A snapshot of the controls as of a date: their runs, the evidence, and the KCI (#2014).
 * Port of `a-bos/src/abos/status.py`.
 *
 * The runs come from the register's schedules (ADR-117) and the working-day
 * calendar (`Workdays`); missing runs are computed, never recorded (ADR-115 §4).
 *
 * **A snapshot is as of a date** (#2014, the managing director's design of
 * 2026-11-26). It holds only what was recorded by then (`Store.recordedBy`): the
 * evaluations, the assessments' due dates and the breach resolutions. So a report
 * for a past date gives the same answer when it is run again later.
 *
 * **Which runs it shows.** Every run whose period has ended by the as-of date, so a
 * return not yet due already shows as *to be submitted*. An assessment-triggered
 * control (the VPB payment check) has one run per due date recorded in
 * `Assessments`, shown from the day it is recorded. A run counts only when its
 * run date falls on or after the day its control was linked (`counts`): the
 * maintainer chose this over counting from the due-by date on 2026-11-26 (#2026).
 *
 * **Which years.** Each run belongs to a calendar year: its period's, or for an
 * assessment's instalment the year of its due date. A snapshot shows the as-of
 * date's year, and every earlier year that still has a run to be submitted, a
 * missing run, or an unresolved breach; a settled year drops out.
 *
 * **A run's state**, matched against the store by control and period:
 *
 * - **on time** when its *original* row was recorded no later than its due-by date
 *   (run date plus the watching indicator's grace), as a date in Amsterdam. The
 *   recording time is the test, not the `evaluatedOn` the recorder states, and a
 *   correction does not make a late run on time;
 * - **late** when it was recorded after that;
 * - **missing** when nothing is recorded and the due-by date has passed;
 * - **to be submitted** when nothing is recorded and the due-by date has not passed.
 *
 * The result shown is the end of the run's correction chain. A failed check that
 * ran on time is on time: it follows its own escalation, not the KCI's (ADR-119 §2).
 *
 * **The KCI** (ADR-119). A breach is one watched run that is late or missing; it
 * begins the day after the run's due-by date and lasts until a resolution is
 * recorded (`Resolutions`). Resolved, a late run stays late: the resolution
 * changes the verdict, not the count of runs on time. The verdict is breached while
 * any breach is unresolved; else incomplete while a watched control cannot be
 * computed (one triggered by an event other than an assessment, ADR-117 §4); else met.
 *
 * Every recorded row's evidence is rehashed; a missing file or a changed hash is
 * reported (ADR-115 §3).
 *
 * What this module shows of Effect: almost nothing, on purpose. Runs, states and
 * verdicts are plain functions over plain data, as in Python, and test without
 * a runtime. Only what touches the disk is an Effect: rehashing the evidence,
 * and reading the three stores into a report.
 */
import { Effect, FileSystem, Option, Path } from "effect"
import * as Assessments from "./Assessments.js"
import { StorageError } from "./Errors.js"
import * as Register from "./Register.js"
import * as Resolutions from "./Resolutions.js"
import * as Store from "./Store.js"
import { addDays, type IsoDate, workingDaysAfter, workingDaysBefore } from "./Workdays.js"

export const AMSTERDAM = Store.AMSTERDAM
export const TO_BE_SUBMITTED = "to be submitted"

const MONTHS: Record<Register.Period, number> = { month: 1, quarter: 3, year: 12 }

/** One scheduled run of a control: what it checks, and its three dates. */
export interface Run {
  readonly control: string
  readonly period: string
  readonly deadline: IsoDate
  readonly runOn: IsoDate
  readonly dueBy: IsoDate
  /** The calendar year it is reported under. */
  readonly year: number
}

export type RunState = "on time" | "late" | "missing" | typeof TO_BE_SUBMITTED

/** A run, and what the store says about it. */
export interface RunStatus {
  readonly run: Run
  readonly state: RunState
  /** The end of the correction chain, when anything is recorded. */
  readonly result: Option.Option<string>
  /** The original row's recording date, in Amsterdam. */
  readonly recordedOn: Option.Option<IsoDate>
}

/** Whether the run still has no record: to be submitted, or missing. */
export const outstanding = (s: RunStatus): boolean => s.state === TO_BE_SUBMITTED || s.state === "missing"

/** One watched run that was not on time, and what ended it (ADR-119 §3–4). */
export interface Breach {
  readonly control: string
  readonly period: string
  readonly year: number
  readonly state: "late" | "missing"
  /** The day after the run's due-by date. */
  readonly beganOn: IsoDate
  readonly resolution: Option.Option<Resolutions.Resolution>
}

export type Verdict = "met" | "breached" | "incomplete"

/** An indicator's verdict over the runs of the controls it watches. */
export interface IndicatorStatus {
  readonly id: string
  readonly verdict: Verdict
  readonly due: number
  readonly onTime: number
  readonly notComputable: ReadonlyArray<string>
  readonly breaches: ReadonlyArray<Breach>
}

/** Everything `abos controls status` says about one entity. */
export interface EntityReport {
  readonly entity: string
  /** The store's path, or none when nothing is recorded yet. */
  readonly store: Option.Option<string>
  /** The years shown, oldest first. */
  readonly years: ReadonlyArray<number>
  readonly runs: ReadonlyArray<RunStatus>
  readonly triggered: ReadonlyArray<string>
  readonly indicators: ReadonlyArray<IndicatorStatus>
  /** One line per missing or changed evidence file. */
  readonly evidence: ReadonlyArray<string>
}

/** Whether the answer is "no": a breached KCI or evidence that does not hold. */
export const failed = (report: EntityReport): boolean =>
  report.evidence.length > 0 || report.indicators.some((i) => i.verdict === "breached")

const yearOf = (date: IsoDate): number => Number(date.slice(0, 4))
const monthOf = (date: IsoDate): number => Number(date.slice(5, 7))
const pad = (n: number): string => String(n).padStart(2, "0")

/** The last day of `month` in `year`; a month past 12 runs on into the next years. */
const lastDay = (year: number, month: number): IsoDate => {
  const y = year + Math.floor((month - 1) / 12)
  const m = ((month - 1) % 12) + 1
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate() // day 0 of the next month
  return `${y}-${pad(m)}-${pad(days)}`
}

/** Each period of `kind` in `year`: its label and its last day. */
const periods = (kind: Register.Period, year: number): ReadonlyArray<readonly [string, IsoDate]> => {
  if (kind === "year") return [[String(year), `${year}-12-31`]]
  const step = MONTHS[kind]
  const found: Array<readonly [string, IsoDate]> = []
  for (let month = step, index = 1; month <= 12; month += step, index += 1) {
    found.push([kind === "month" ? `${year}-${pad(month)}` : `${year}-Q${index}`, lastDay(year, month)])
  }
  return found
}

/** Whether `run` is due at all: not before the control was linked. */
export const counts = (control: Register.Control, run: Run): boolean =>
  Option.match(control.linkedOn, { onNone: () => true, onSome: (linked) => run.runOn >= linked })

const makeRun = (control: string, period: string, deadline: IsoDate, before: number, grace: number, year: number): Run => {
  const runOn = workingDaysBefore(deadline, before)
  return { control, period, deadline, runOn, dueBy: workingDaysAfter(runOn, grace), year }
}

/** The computed runs of `control` whose period has ended by `asOf`, oldest first. */
export const runs = (control: Register.Control, grace: number, asOf: IsoDate): ReadonlyArray<Run> => {
  if (Option.isNone(control.period) || Option.isNone(control.deadlineMonthsAfter)) return []
  const kind = control.period.value
  const monthsAfter = control.deadlineMonthsAfter.value
  const before = Option.getOrElse(control.runWorkingDaysBefore, () => 0)
  const first = yearOf(Option.getOrElse(control.linkedOn, () => asOf)) - Math.floor(monthsAfter / 12) - 1
  const found: Array<Run> = []
  for (let year = first; year <= yearOf(asOf); year += 1) {
    for (const [label, end] of periods(kind, year)) {
      const deadline = lastDay(yearOf(end), monthOf(end) + monthsAfter)
      const run = makeRun(control.id, label, deadline, before, grace, year)
      if (end <= asOf && counts(control, run)) found.push(run)
    }
  }
  return found
}

/** Python's tuple order on (due date, period): plain code-unit comparison, not locale order. */
const byDueThenPeriod = (a: Assessments.DueDate, b: Assessments.DueDate): number =>
  a.dueOn !== b.dueOn ? (a.dueOn < b.dueOn ? -1 : 1) : a.period < b.period ? -1 : a.period > b.period ? 1 : 0

/**
 * The runs of an assessment-triggered `control`: one per recorded due date (ADR-117 §4).
 *
 * `dueDates` is the snapshot's: a due date shows from the day it is recorded.
 */
export const assessmentRuns = (
  control: Register.Control,
  dueDates: ReadonlyArray<Assessments.DueDate>,
  grace: number
): ReadonlyArray<Run> => {
  const before = Option.getOrElse(control.runWorkingDaysBefore, () => 0)
  return dueDates
    .toSorted(byDueThenPeriod)
    .filter((due) => due.control === control.id)
    .map((due) => makeRun(control.id, due.period, due.dueOn, before, grace, yearOf(due.dueOn)))
    .filter((run) => counts(control, run))
}

/** Whether the control's runs can be computed: from the calendar, or from recorded input. */
export const computable = (control: Register.Control): boolean =>
  Option.isSome(control.period) || Option.contains(control.trigger, Register.ASSESSMENT_TRIGGER)

/** The run's original row and the end of its correction chain, if anything is recorded. */
const chain = (rows: ReadonlyArray<Store.Row>, run: Run): readonly [Store.Row, Store.Row] | undefined => {
  const original = rows.find((r) => r.control === run.control && r.period === run.period && Option.isNone(r.supersedes))
  if (original === undefined) return undefined
  const correctionOf = new Map(rows.flatMap((r) => Option.match(r.supersedes, { onNone: () => [], onSome: (id) => [[id, r] as const] })))
  let current = original
  for (let next = correctionOf.get(current.id); next !== undefined; next = correctionOf.get(current.id)) current = next
  return [original, current]
}

/** What the store's `rows` (the snapshot's) say about `run` as of `asOf`. */
export const judge = (run: Run, rows: ReadonlyArray<Store.Row>, asOf: IsoDate): RunStatus => {
  const found = chain(rows, run)
  if (found === undefined) {
    return { run, state: asOf > run.dueBy ? "missing" : TO_BE_SUBMITTED, result: Option.none(), recordedOn: Option.none() }
  }
  const [original, current] = found
  const recorded = Store.amsterdamDate(original.recordedAt)
  return {
    run,
    state: recorded <= run.dueBy ? "on time" : "late",
    result: Option.some(current.result),
    recordedOn: Option.some(recorded)
  }
}

const key = (control: string, period: string): string => `${control}\u0000${period}`

/** Each watched run that is late or missing, with its resolution if one is recorded. */
export const breaches = (
  indicator: Register.Indicator,
  statuses: ReadonlyArray<RunStatus>,
  resolved: ReadonlyArray<Resolutions.Resolution> = []
): ReadonlyArray<Breach> => {
  const byRun = new Map(resolved.filter((r) => r.indicator === indicator.id).map((r) => [key(r.control, r.period), r]))
  return statuses.flatMap((s): Array<Breach> =>
    indicator.controls.includes(s.run.control) && (s.state === "late" || s.state === "missing")
      ? [{
        control: s.run.control,
        period: s.run.period,
        year: s.run.year,
        state: s.state,
        beganOn: addDays(s.run.dueBy, 1),
        resolution: Option.fromNullishOr(byRun.get(key(s.run.control, s.run.period)))
      }]
      : []
  )
}

/** The verdict of `indicator`: breached, else incomplete, else met (ADR-119 §4). */
export const indicatorStatus = (
  indicator: Register.Indicator,
  statuses: ReadonlyArray<RunStatus>,
  controls: ReadonlyMap<string, Register.Control>,
  resolved: ReadonlyArray<Resolutions.Resolution> = []
): IndicatorStatus => {
  const watched = statuses.filter((s) => indicator.controls.includes(s.run.control) && s.state !== TO_BE_SUBMITTED)
  const found = breaches(indicator, statuses, resolved)
  const blind = indicator.controls.filter((c) => {
    const control = controls.get(c)
    return control !== undefined && !computable(control)
  })
  const verdict: Verdict = found.some((b) => Option.isNone(b.resolution))
    ? "breached"
    : blind.length > 0
    ? "incomplete"
    : "met"
  return {
    id: indicator.id,
    verdict,
    due: watched.length,
    onTime: watched.filter((s) => s.state === "on time").length,
    notComputable: blind,
    breaches: found
  }
}

/** One line per row whose evidence file is gone or no longer has its recorded hash. */
export const evidenceProblems = Effect.fn("Status.evidenceProblems")(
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

/** The grace of the indicator watching `controlId`; none for an unwatched control. */
const graceOf = (controlId: string, indicators: ReadonlyArray<Register.Indicator>): number =>
  indicators.find((i) => i.controls.includes(controlId))?.graceWorkingDays ?? 0

const runsOf = (
  control: Register.Control,
  dueDates: ReadonlyArray<Assessments.DueDate>,
  grace: number,
  asOf: IsoDate
): ReadonlyArray<Run> =>
  Option.contains(control.trigger, Register.ASSESSMENT_TRIGGER)
    ? assessmentRuns(control, dueDates, grace)
    : runs(control, grace, asOf)

/** The as-of year, and each earlier year with an outstanding run or an unresolved breach. */
export const shownYears = (
  statuses: ReadonlyArray<RunStatus>,
  indicators: ReadonlyArray<IndicatorStatus>,
  asOf: IsoDate
): ReadonlyArray<number> => {
  const open = new Set(statuses.filter(outstanding).map((s) => s.run.year))
  for (const i of indicators) for (const b of i.breaches) if (Option.isNone(b.resolution)) open.add(b.year)
  const thisYear = yearOf(asOf)
  return [...new Set([...[...open].filter((y) => y < thisYear), thisYear])].toSorted((a, b) => a - b)
}

/** The snapshot of every control of `entity` as of `asOf`. Reads the three stores; creates nothing. */
export const entityReport = Effect.fn("Status.entityReport")(
  function*(entity: string, register: Register.Register, dataRoot: string, asOf: IsoDate) {
    const path = yield* Path.Path
    const controls = new Map([...register.controls].filter(([, c]) => c.entity === entity))
    const indicators = register.indicators.filter((i) => i.entity === entity)
    const controlsDir = Store.controlsDirectory(path.join(dataRoot, Register.clientDirectory(entity)))

    const stored = yield* Store.readRows(controlsDir)
    const rows = Option.getOrElse(stored, () => []).filter((r) => Store.recordedBy(r.recordedAt, asOf))
    const dueDates = yield* Assessments.current(controlsDir, asOf)
    const resolved = yield* Resolutions.current(controlsDir, asOf)

    const every = [...controls.values()].flatMap((control) =>
      runsOf(control, dueDates, graceOf(control.id, indicators), asOf).map((run) => judge(run, rows, asOf))
    )
    const years = shownYears(every, indicators.map((i) => indicatorStatus(i, every, controls, resolved)), asOf)
    const statuses = every.filter((s) => years.includes(s.run.year))
    return {
      entity,
      store: Option.map(stored, () => path.join(controlsDir, Store.STORE)),
      years,
      runs: statuses,
      triggered: [...controls.values()].filter((c) => !computable(c)).map((c) => c.id),
      indicators: indicators.map((i) => indicatorStatus(i, statuses, controls, resolved)),
      evidence: yield* evidenceProblems(controlsDir, rows)
    } satisfies EntityReport
  }
)

/** The snapshot of every entity that declares a control, by entity code. */
export const report = Effect.fn("Status.report")(function*(register: Register.Register, dataRoot: string, asOf: IsoDate) {
  const entities = [...new Set([...register.controls.values()].map((c) => c.entity))].toSorted()
  return yield* Effect.forEach(entities, (e) => entityReport(e, register, dataRoot, asOf))
})
