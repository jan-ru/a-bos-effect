/**
 * `abos controls status` as data for the JSON envelope, and as text for a person.
 * Port of `a-bos/src/abos/view.py`.
 *
 * Plain functions over a `Status.EntityReport`. The data keeps Python's
 * snake_case keys, so the JSON a command prints is the same in both ports, and
 * an `Option` becomes `null`, as Python's `None` does.
 */
import { Option } from "effect"
import type * as Register from "./Register.js"
import * as Risks from "./Risks.js"
import type * as Status from "./Status.js"
import type * as StatusData from "./StatusData.js"
import * as Store from "./Store.js"

/** A JSON value, as the envelope's `data` holds it. */
export type Json = null | boolean | number | string | ReadonlyArray<Json> | { readonly [key: string]: Json }

const runData = (s: Status.RunStatus): StatusData.RunData => ({
  control: s.run.control,
  period: s.run.period,
  year: s.run.year,
  deadline: s.run.deadline,
  run_on: s.run.runOn,
  due_by: s.run.dueBy,
  state: s.state,
  result: Option.getOrNull(s.result)
})

const breachData = (b: Status.Breach): StatusData.BreachData => ({
  control: b.control,
  period: b.period,
  state: b.state,
  began_on: b.beganOn,
  resolution: Option.match(b.resolution, {
    onNone: () => null,
    onSome: (r) => ({
      row: r.id,
      recorded_at: Store.isoformat(r.recordedAt),
      resolved_by: r.resolvedBy,
      note: r.note
    })
  })
})

/**
 * The envelope's `data`: per entity its years, runs, triggered controls, KCIs
 * and evidence. Typed by `StatusData`, the Schema the HTTP API sends.
 */
export const asData = (reports: ReadonlyArray<Status.EntityReport>, asOf: string): StatusData.StatusData => ({
  as_of: asOf,
  entities: reports.map((r) => ({
    entity: r.entity,
    store: Option.getOrNull(r.store),
    years: [...r.years],
    runs: r.runs.map(runData),
    not_computable: [...r.triggered],
    indicators: r.indicators.map((i) => ({
      id: i.id,
      verdict: i.verdict,
      due: i.due,
      on_time: i.onTime,
      not_computable: [...i.notComputable],
      breaches: i.breaches.map(breachData)
    })),
    evidence_problems: [...r.evidence]
  }))
})

/**
 * The risks of each entity in `reports`, rated as of `asOf`: a risk's net
 * rating is unsupported while a KCI of that report is breached. No Python
 * original: Python prints these only in the PDF report.
 */
export const risksData = (
  register: Register.Register,
  reports: ReadonlyArray<Status.EntityReport>,
  asOf: string
): StatusData.RisksData => ({
  as_of: asOf,
  entities: reports.map((r) => ({
    entity: r.entity,
    risks: Risks.ratings(register, r.entity, r.indicators).map((risk) => ({
      id: risk.id,
      tax: Option.getOrNull(risk.tax),
      statement: risk.statement,
      gross: risk.gross,
      net: risk.net,
      controls: [...risk.controls],
      unsupported: risk.unsupported
    }))
  }))
})

const runLine =(s: Status.RunStatus): string => {
  const result = Option.match(s.result, { onNone: () => "", onSome: (r) => (r ? `, ${r}` : "") })
  return `    ${s.run.control} ${s.run.period}: ${s.state}${result} (run ${s.run.runOn}, due by ${s.run.dueBy})`
}

const breachLine = (b: Status.Breach): string => {
  const began = `    breach ${b.control} ${b.period} (${b.state}) since ${b.beganOn}`
  return Option.match(b.resolution, {
    onNone: () => `${began}: unresolved`,
    onSome: (r) => `${began}: resolved ${Store.amsterdamDate(r.recordedAt)} by ${r.resolvedBy}: ${r.note}`
  })
}

const entityLines = (report: Status.EntityReport): ReadonlyArray<string> => {
  const lines = [`${report.entity}: ${Option.getOrElse(report.store, () => "no evaluations recorded yet")}`]
  for (const year of report.years) {
    lines.push(`  ${year}`)
    const inYear = report.runs.filter((s) => s.run.year === year)
    lines.push(...(inYear.length > 0 ? inYear.map(runLine) : ["    no period has ended yet"]))
  }
  lines.push(...report.triggered.map((c) => `  ${c}: triggered by an event, no runs computed from the register`))
  for (const i of report.indicators) {
    const blind = i.notComputable.length > 0 ? `; not computable: ${i.notComputable.join(", ")}` : ""
    lines.push(`  KCI ${i.id}: ${i.verdict}, ${i.onTime} of ${i.due} due runs on time${blind}`)
    lines.push(...i.breaches.map(breachLine))
  }
  lines.push(...report.evidence.map((p) => `  evidence: ${p}`))
  return lines
}

/** The report a person reads: one block per entity, its runs by year. */
export const asText = (reports: ReadonlyArray<Status.EntityReport>, asOf: string): string =>
  [`control status as of ${asOf}`, ...reports.flatMap(entityLines)].join("\n")
