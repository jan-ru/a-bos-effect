/**
 * The control status page, at `/`: `abos controls status` for a person, in a
 * browser. The date comes from the URL, through `App`, as a prop; the
 * snapshot lives in the `status` query's result. The page holds no state of
 * its own, so its Model is `null`.
 *
 * Read-only, like the API. Status is never carried by colour alone: every
 * badge has an icon and a word.
 */
import { Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type { StatusAnswer } from "../src/Api.js"
import type * as StatusData from "../src/StatusData.js"
import { Badge, type Look } from "./Badge.js"
import { GetStatus } from "./GetStatus.js"

const VERDICT: Record<StatusData.IndicatorData["verdict"], Look> = {
  met: { tone: "good", icon: "✓", label: "Met" },
  breached: { tone: "critical", icon: "✕", label: "Breached" },
  incomplete: { tone: "warning", icon: "!", label: "Incomplete" }
}

const STATE: Record<StatusData.RunData["state"], Look> = {
  "on time": { tone: "good", icon: "✓", label: "On time" },
  late: { tone: "serious", icon: "◷", label: "Late" },
  missing: { tone: "critical", icon: "✕", label: "Missing" },
  "to be submitted": { tone: "neutral", icon: "…", label: "To be submitted" }
}

/** One line for the whole snapshot: the answer `ok` gives, in words. */
const summary = (answer: StatusAnswer): string => {
  if (answer.ok) return "✓ Every KCI is met and the evidence holds."
  const indicators = answer.data.entities.flatMap((e) => e.indicators)
  const breached = indicators.filter((i) => i.verdict === "breached").length
  const problems = answer.data.entities.reduce((n, e) => n + e.evidence_problems.length, 0)
  const parts = [
    breached > 0 && `${breached} KCI${breached === 1 ? "" : "s"} breached`,
    problems > 0 && `${problems} evidence problem${problems === 1 ? "" : "s"}`
  ].filter((part) => part !== false)
  return `✕ Needs attention: ${parts.length > 0 ? parts.join(", ") : "the answer is no"}.`
}

const breachLine = (b: StatusData.BreachData): string => {
  const began = `${b.control} ${b.period} (${b.state}) since ${b.began_on}`
  return b.resolution === null
    ? `${began}: unresolved`
    : `${began}: resolved ${b.resolution.recorded_at.slice(0, 10)} by ${b.resolution.resolved_by}: ${b.resolution.note}`
}

const Entity = <M>(h: Html.H<M>, entity: StatusData.EntityData) =>
  h.section.key(entity.entity).class("entity").children(
    h.h2(entity.entity),
    entity.store === null && h.p("No evaluations recorded yet."),
    h.table.children(
      h.caption("Key control indicators"),
      h.thead(h.tr(h.th.attr("scope", "col").children("KCI"), h.th.attr("scope", "col").children("Verdict"),
        h.th.attr("scope", "col").children("Due runs on time"), h.th.attr("scope", "col").children("Not computable"))),
      h.tbody(entity.indicators.map((i) =>
        h.tr.key(i.id).children(
          h.th.attr("scope", "row").children(i.id),
          h.td(Badge(h, VERDICT[i.verdict])),
          h.td(`${i.on_time} of ${i.due}`),
          h.td(i.not_computable.join(", "))
        )
      ))
    ),
    ...entity.indicators.filter((i) => i.breaches.length > 0).map((i) =>
      h.div.key(`breaches ${i.id}`).children(
        h.h3(`Breaches of ${i.id}`),
        h.ul(i.breaches.map((b) => h.li.key(`${b.control} ${b.period}`).children(breachLine(b))))
      )
    ),
    h.table.children(
      h.caption("Runs"),
      h.thead(h.tr(...["Year", "Control", "Period", "State", "Run on", "Due by", "Result"].map((name) =>
        h.th.key(name).attr("scope", "col").children(name)
      ))),
      h.tbody(entity.runs.map((r) =>
        h.tr.key(`${r.control} ${r.period}`).children(
          h.td(String(r.year)),
          h.th.attr("scope", "row").children(r.control),
          h.td(r.period),
          h.td(Badge(h, STATE[r.state])),
          h.td(r.run_on),
          h.td(r.due_by),
          h.td(r.result ?? "")
        )
      ))
    ),
    entity.runs.length === 0 && h.p("No period has ended yet."),
    entity.not_computable.length > 0 && h.div.children(
      h.h3("Triggered by an event"),
      h.p("No runs are computed from the register for these controls."),
      h.ul(entity.not_computable.map((c) => h.li.key(c).children(c)))
    ),
    entity.evidence_problems.length > 0 && h.div.attr("role", "alert").children(
      h.h3("Evidence problems"),
      h.ul(entity.evidence_problems.map((p) => h.li.key(p).children(p)))
    )
  )

export const StatusPageNoDeps = Html.component({
  name: "StatusPage",
  /** The date from the URL; `null` follows today. */
  props: Schema.Struct({ asOf: Schema.NullOr(Schema.String) }),
  model: Schema.Null,
  message: UiSchema.TaggedEnum({}),
  queries: {
    status: { query: GetStatus, args: ({ props }) => ({ as_of: props.asOf }) }
  }
}).make({
  init: () => null,
  update: {},
  head: () => [Head.title("Control status")],
  view: (h) =>
    h.section.attr("aria-labelledby", "status-heading").children(
      h.h1.attr("id", "status-heading").children("Control status"),
      AsyncResult.match(h.queries.status, {
        onInitial: () => h.p.attr("role", "status").children("Loading…"),
        onFailure: (failed) =>
          h.p.attr("role", "alert").children(
            `The status could not be loaded: ${
              Option.match(AsyncResult.error(failed), { onNone: () => "an unexpected error", onSome: (e) => e.message })
            }.`
          ),
        onSuccess: ({ value, waiting }) =>
          h.div.attr("aria-busy", `${waiting}`).children(
            h.p.attr("role", "status").class("summary", value.ok ? "tone-good" : "tone-critical")
              .children(summary(value)),
            ...value.data.entities.map((entity) => Entity(h, entity))
          )
      })
    )
})

/** The status page with its query; it needs only an `HttpClient`. */
export const StatusPage = StatusPageNoDeps.pipe(Component.provide(GetStatus.layer))
