/**
 * The risks page, at `/risks`: each risk's gross and net rating, the controls
 * that treat it, and whether that day's evidence supports the net rating. The
 * date comes from the URL, through `App`, as a prop; the page holds no state
 * of its own, so its Model is `null`.
 */
import { Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import type * as StatusData from "../src/StatusData.js"
import { Badge } from "./Badge.js"
import { GetRisks } from "./GetRisks.js"

/** Whether the evidence that day supports the net rating, and why not. */
const support = (risk: StatusData.RiskData) =>
  risk.unsupported
    ? { tone: "critical", icon: "✕", label: "Not supported: a KCI on its controls is breached" } as const
    : risk.controls.length === 0
    ? { tone: "neutral", icon: "–", label: "No control treats it" } as const
    : { tone: "good", icon: "✓", label: "Supported" } as const

/** One line above the tables: how many net ratings the evidence does not support. */
const summary = (data: StatusData.RisksData): string => {
  const risks = data.entities.flatMap((e) => e.risks)
  const unsupported = risks.filter((r) => r.unsupported).length
  return unsupported === 0
    ? `The evidence supports every net rating (${risks.length} risks).`
    : `${unsupported} of ${risks.length} net ratings are not supported by the evidence.`
}

const Entity = <M>(h: Html.H<M>, entity: StatusData.EntityRisksData) =>
  h.table.key(entity.entity).children(
    h.caption(`${entity.entity} risks`),
    h.thead(h.tr(...["Risk", "Tax", "Gross", "Net", "Treated by", "Net rating"].map((name) =>
      h.th.key(name).attr("scope", "col").children(name)
    ))),
    h.tbody(entity.risks.map((risk) =>
      h.tr.key(risk.id).children(
        h.th.attr("scope", "row").children(h.span.attr("title", risk.statement).children(risk.id)),
        h.td(risk.tax ?? ""),
        h.td(risk.gross),
        h.td(risk.net),
        h.td(risk.controls.join(", ")),
        h.td(Badge(h, support(risk)))
      )
    ))
  )

export const RisksPageNoDeps = Html.component({
  name: "RisksPage",
  /** The date from the URL; `null` follows today. */
  props: Schema.Struct({ asOf: Schema.NullOr(Schema.String) }),
  model: Schema.Null,
  // Nothing happens here: the date changes in the URL, and comes as a prop.
  message: UiSchema.TaggedEnum({}),
  queries: {
    risks: { query: GetRisks, args: ({ props }) => ({ as_of: props.asOf }) }
  }
}).make({
  init: () => null,
  update: {},
  head: () => [Head.title("Risks")],
  view: (h) =>
    h.section.attr("aria-labelledby", "risks-heading").children(
      h.h1.attr("id", "risks-heading").children("Risks"),
      AsyncResult.match(h.queries.risks, {
        onInitial: () => h.p("Loading the risks…"),
        onFailure: (failed) =>
          h.p.attr("role", "alert").children(
            `The risks could not be loaded: ${
              Option.match(AsyncResult.error(failed), { onNone: () => "an unexpected error", onSome: (e) => e.message })
            }.`
          ),
        onSuccess: ({ value, waiting }) =>
          h.div.attr("aria-busy", `${waiting}`).children(
            h.p.class("summary", value.entities.some((e) => e.risks.some((r) => r.unsupported)) ? "tone-critical" : "tone-good")
              .children(summary(value)),
            ...value.entities.map((entity) => Entity(h, entity))
          )
      })
    )
})

/** The risks page with its query; it needs only an `HttpClient`. */
export const RisksPage = RisksPageNoDeps.pipe(Component.provide(GetRisks.layer))
