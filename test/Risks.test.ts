/** Risk ratings, and the net rating a breached KCI leaves unsupported (port of TestRisks and TestLatestAssessment in test_pdf.py). */
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { fileURLToPath } from "node:url"
import * as Register from "../src/Register.js"
import * as Risks from "../src/Risks.js"
import type * as Status from "../src/Status.js"

const REGISTER = fileURLToPath(new URL("../fixtures/register.toml", import.meta.url))
const KCI = "telco.tax-checks-on-time"

const kci = (verdict: Status.Verdict): Status.IndicatorStatus => ({
  id: KCI,
  verdict,
  due: 0,
  onTime: 0,
  notComputable: [],
  breaches: []
})

/** The TELCO ratings on the real register, with the KCI at `verdict`. */
const ratings = (verdict: Status.Verdict) =>
  Register.load(REGISTER).pipe(
    Effect.map((register) => Risks.ratings(register, "TELCO", [kci(verdict)])),
    Effect.provide(NodeServices.layer)
  )

describe("the real register's risks", () => {
  it.effect("take gross and net from the latest assessments, named by the scale", () =>
    Effect.map(ratings("met"), (found) => {
      const byId = new Map(found.map((r) => [r.id, r]))
      const vat = byId.get("telco.tax-filing-late.vat")
      expect([vat?.gross, vat?.net, vat?.controls]).toEqual(["2 medium", "1 low", ["telco.tax-filing-check.vat"]])
      expect(vat?.tax).toEqual(Option.some("VAT"))
      expect(byId.get("telco.tax-return-wrong.vpb")?.net).toBe("as gross")
      expect(found.some((r) => r.unsupported)).toBe(false)
      expect(found).toHaveLength(9) // every TELCO risk, in register order
      expect(found[0]?.id).toBe("telco.tax-filing-late.lb")
    }))

  it.effect("are unsupported when a breached KCI watches a control that treats them", () =>
    Effect.map(ratings("breached"), (found) => {
      const unsupported = new Set(found.filter((r) => r.unsupported).map((r) => r.id))
      // The year-end checks' risks are not watched by the KCI.
      expect(unsupported).toEqual(
        new Set(["filing", "payment"].flatMap((kind) => ["lb", "vat", "vpb"].map((tax) => `telco.tax-${kind}-late.${tax}`)))
      )
    }))

  it.effect("are all supported when no KCI is given", () =>
    Register.load(REGISTER).pipe(
      Effect.map((register) => expect(Risks.ratings(register, "TELCO", []).some((r) => r.unsupported)).toBe(false)),
      Effect.provide(NodeServices.layer)
    ))
})

/** A register with one risk `r` of entity X and its net assessments, given as (date, level). */
const withNet = (...net: ReadonlyArray<readonly [string | undefined, number]>): Register.Register => ({
  controls: new Map(),
  indicators: [],
  risks: [{ id: "r", entity: "X", tax: Option.none(), statement: "" }],
  riskAssessments: net.map(([on, level]) => ({ risk: "r", basis: "net", level, assessedOn: Option.fromNullishOr(on) })),
  scales: new Map([["X", new Map([[1, "low"], [2, "medium"]])]])
})

const netOf = (register: Register.Register) => Risks.ratings(register, "X", []).map((r) => r.net)

describe("the latest assessment", () => {
  it("rates the risk", () => {
    expect(netOf(withNet(["2026-12-01", 2], ["2026-11-01", 1]))).toEqual(["2 medium"])
  })

  it("is the later entry on the same day", () => {
    expect(netOf(withNet(["2026-12-01", 2], ["2026-12-01", 1]))).toEqual(["1 low"])
  })

  it("counts an undated assessment as the oldest", () => {
    expect(netOf(withNet(["2026-11-01", 2], [undefined, 1]))).toEqual(["2 medium"])
  })

  it("names a level the scale does not by its number, and none by a dash", () => {
    const register = withNet(["2026-11-01", 3])
    const [rating] = Risks.ratings(register, "X", [])
    expect([rating?.gross, rating?.net]).toEqual(["—", "3"])
  })
})
