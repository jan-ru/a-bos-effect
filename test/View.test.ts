/** The status view: how a resolved breach reads (port of test_view.py), and the JSON it gives. */
import { describe, expect, it } from "@effect/vitest"
import { DateTime, Option } from "effect"
import type * as Resolutions from "../src/Resolutions.js"
import type * as Status from "../src/Status.js"
import * as View from "../src/View.js"

const resolution: Resolutions.Resolution = {
  id: 1,
  indicator: "kci",
  control: "vat",
  period: "2026-Q3",
  resolvedBy: "managing-director",
  note: "n",
  recordedAt: DateTime.makeUnsafe("2027-01-04T23:30:00Z")
}

const breach = (resolved: Option.Option<Resolutions.Resolution>): Status.Breach => ({
  control: "vat",
  period: "2026-Q3",
  year: 2026,
  state: "late",
  beganOn: "2026-10-29",
  resolution: resolved
})

const run: Status.RunStatus = {
  run: { control: "vat", period: "2026-Q3", deadline: "2026-10-31", runOn: "2026-10-26", dueBy: "2026-10-28", year: 2026 },
  state: "late",
  result: Option.some("pass"),
  recordedOn: Option.some("2026-10-30")
}

const report = (fields: Partial<Status.EntityReport> = {}): Status.EntityReport => ({
  entity: "X",
  store: Option.none(),
  years: [2026],
  runs: [],
  triggered: [],
  indicators: [{ id: "kci", verdict: "met", due: 1, onTime: 0, notComputable: [], breaches: [breach(Option.some(resolution))] }],
  evidence: [],
  ...fields
})

describe("asText", () => {
  it("dates a resolution in Amsterdam", () => {
    // 23:30 UTC on 4 January is 00:30 on the 5th in Amsterdam.
    expect(View.asText([report()], "x")).toContain("resolved 2027-01-05 by managing-director: n")
  })

  it("reads a whole entity", () => {
    const text = View.asText(
      [report({
        runs: [run],
        years: [2025, 2026],
        triggered: ["year-end"],
        indicators: [{ id: "kci", verdict: "breached", due: 1, onTime: 0, notComputable: ["year-end"], breaches: [breach(Option.none())] }],
        evidence: ["row 1: evidence evidence/x.png is missing"]
      })],
      "2026-11-01"
    )
    expect(text.split("\n")).toEqual([
      "control status as of 2026-11-01",
      "X: no evaluations recorded yet",
      "  2025",
      "    no period has ended yet",
      "  2026",
      "    vat 2026-Q3: late, pass (run 2026-10-26, due by 2026-10-28)",
      "  year-end: triggered by an event, no runs computed from the register",
      "  KCI kci: breached, 0 of 1 due runs on time; not computable: year-end",
      "    breach vat 2026-Q3 (late) since 2026-10-29: unresolved",
      "  evidence: row 1: evidence evidence/x.png is missing"
    ])
  })
})

describe("asData", () => {
  it("keeps Python's keys, and gives null for none", () => {
    expect(View.asData([report({ runs: [{ ...run, result: Option.none() }] })], "2026-11-01")).toEqual({
      as_of: "2026-11-01",
      entities: [{
        entity: "X",
        store: null,
        years: [2026],
        runs: [{
          control: "vat",
          period: "2026-Q3",
          year: 2026,
          deadline: "2026-10-31",
          run_on: "2026-10-26",
          due_by: "2026-10-28",
          state: "late",
          result: null
        }],
        not_computable: [],
        indicators: [{
          id: "kci",
          verdict: "met",
          due: 1,
          on_time: 0,
          not_computable: [],
          breaches: [{
            control: "vat",
            period: "2026-Q3",
            state: "late",
            began_on: "2026-10-29",
            resolution: { row: 1, recorded_at: "2027-01-04T23:30:00+00:00", resolved_by: "managing-director", note: "n" }
          }]
        }],
        evidence_problems: []
      }]
    })
  })
})
