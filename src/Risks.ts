/**
 * The register's risks with their ratings, and whether a snapshot supports the net rating.
 * Port of `a-bos/src/abos/risks.py`.
 *
 * A risk carries a gross and a net rating from its most recent `[[assessment]]` of
 * each basis (file order breaks a tie on the date), named by the entity's
 * `[scale]`, as the design view `register.md` shows them. A risk with no net
 * assessment is carried at its gross rating.
 *
 * **Unsupported** (ADR-119 §4, R-IND-4): while a KCI is breached, the net rating of
 * each risk its controls treat is not supported by the evidence. The snapshot says
 * so; no assessment is edited.
 *
 * Python reads these from the parsed TOML; here `Register` decodes them, so this
 * module is plain functions over the loaded register.
 */
import { Option } from "effect"
import type * as Register from "./Register.js"
import type * as Status from "./Status.js"

/** One risk as the report shows it. */
export interface RiskRating {
  readonly id: string
  readonly tax: Option.Option<string>
  readonly statement: string
  /** `2 medium`, or `—` when not assessed. */
  readonly gross: string
  /** `1 low`, or `as gross`. */
  readonly net: string
  readonly controls: ReadonlyArray<string>
  /** A breached KCI watches a control that treats it. */
  readonly unsupported: boolean
}

/** `level` with its name from the scale: `2 medium`; just `2` when it has no name; `—` when there is none. */
const named = (levels: ReadonlyMap<number, string>, level: Option.Option<number>): string =>
  Option.match(level, {
    onNone: () => "—",
    onSome: (l) => {
      const name = levels.get(l)
      return name ? `${l} ${name}` : String(l)
    }
  })

/**
 * The level of the most recent assessment of `risk` on `basis`. A later date
 * wins; on the same date, the later entry in the file. An assessment without a
 * date counts as the oldest, as Python's empty string sorts first.
 */
const latest = (assessments: ReadonlyArray<Register.RiskAssessment>, risk: string, basis: string): Option.Option<number> => {
  let best: { readonly on: string; readonly level: number } | undefined
  for (const a of assessments) {
    if (a.risk !== risk || a.basis !== basis) continue
    const on = Option.getOrElse(a.assessedOn, () => "")
    if (best === undefined || on >= best.on) best = { on, level: a.level }
  }
  return Option.fromNullishOr(best?.level)
}

/** Every risk of `entity`, in register order, with its support in this snapshot. */
export const ratings = (
  register: Register.Register,
  entity: string,
  indicators: ReadonlyArray<Status.IndicatorStatus>
): ReadonlyArray<RiskRating> => {
  const levels = register.scales.get(entity) ?? new Map<number, string>()
  const breached = new Set(indicators.filter((i) => i.verdict === "breached").map((i) => i.id))
  const watchedByBreach = new Set(register.indicators.filter((i) => breached.has(i.id)).flatMap((i) => i.controls))
  const controls = [...register.controls.values()]
  return register.risks
    .filter((r) => r.entity === entity)
    .map((risk): RiskRating => {
      const treating = controls.filter((c) => Option.contains(c.risk, risk.id)).map((c) => c.id)
      const net = latest(register.riskAssessments, risk.id, "net")
      return {
        id: risk.id,
        tax: risk.tax,
        statement: risk.statement,
        gross: named(levels, latest(register.riskAssessments, risk.id, "gross")),
        net: Option.isNone(net) ? "as gross" : named(levels, net),
        controls: treating,
        unsupported: treating.some((c) => watchedByBreach.has(c))
      }
    })
}
