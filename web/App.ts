/**
 * The dashboard's root: a header with the pages and, on the dated ones, the date, and the
 * page the URL names. The route is the root's Model: the first arrives as a
 * prop, every later one as `ChangedRoute` from the Router.
 *
 * The date is the URL's `as_of`, never a copy in a Model: the date input
 * writes it with `Router.patchSearch`, and each page reads it as a prop. So
 * switching pages keeps the date, and a link or a reload shows the same day.
 */
import { Schema } from "effect"
import { Command, Head, Router, UiSchema } from "effect/ui"
import { Html, HtmlHead } from "effect/ui/html"
import { isIsoDate } from "../src/Workdays.js"
import { DocumentsPage } from "./DocumentsPage.js"
import { RisksPage } from "./RisksPage.js"
import { AppRoute } from "./routes.js"
import { StatusPage } from "./StatusPage.js"

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ChangedDate: { asOf: Schema.String },
  ChoseToday: {}
})

/** The routes with a date: the status and the risks. */
type DatedRoute = Extract<AppRoute, { readonly _tag: "Status" | "Risks" }>
const isDated = (route: AppRoute): route is DatedRoute => route._tag === "Status" || route._tag === "Risks"

/** The date of a page's route; `undefined` follows today, or the page has no date. */
const asOfOf = (route: AppRoute): string | undefined => (isDated(route) ? route.search.as_of : undefined)

export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage
}).make({
  init: ($) => ({ route: $.props.route }),
  update: ($, message) =>
    AppMessage.match(message, {
      ChangedRoute: ({ route }) => ({ route }),
      // A date input sends "" when cleared; only a real date changes the URL.
      // The new route comes back through the Router subscription.
      ChangedDate: ({ asOf }) =>
        !isDated($.model.route) || !isIsoDate(asOf)
          ? $.model
          : $.run(Router.patchSearch(AppRoute, $.model.route, { as_of: asOf }).pipe(Command.asNoop)),
      ChoseToday: () =>
        !isDated($.model.route)
          ? $.model
          : $.run(Router.patchSearch(AppRoute, $.model.route, { as_of: undefined }).pipe(Command.asNoop))
    }),
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))
  ],
  head: () => [Head.titleTemplate((title) => `${title} · a-bos`), HtmlHead.lang("en")],
  view: (h, { route }) => {
    const asOf = asOfOf(route)
    const search = asOf === undefined ? {} : { as_of: asOf }
    const link = (label: string, href: string, current: boolean) =>
      h.a.key(label).attr("href", href).attr("aria-current", current ? "page" : undefined).children(label)
    return h.div.children(
      h.header.children(
        h.p.class("brand").children("a-bos"),
        h.nav.attr("aria-label", "Pages").children(
          link("Control status", AppRoute.Status.href({ search }), route._tag === "Status"),
          link("Risks", AppRoute.Risks.href({ search }), route._tag === "Risks"),
          link("Documents", AppRoute.Documents.href(), route._tag === "Documents" || route._tag === "Document")
        ),
        isDated(route) && h.div.class("date").children(
          h.label.children(
            "As of ",
            h.input.attrs({ type: "date" }).value(asOf ?? "")
              .on("input", ({ value }) => AppMessage.ChangedDate({ asOf: value }))
          ),
          h.button.attr("type", "button").disabled(asOf === undefined)
            .on("click", AppMessage.ChoseToday()).children(asOf === undefined ? "Today" : "Back to today")
        )
      ),
      h.main.children(
        // Keyed by the path, without the search: a new date updates the page
        // in place, and its query keeps showing the last result while it loads.
        AppRoute.match(route, {
          Status: (r) => StatusPage(h, { key: AppRoute.printPath(r), props: { asOf: r.search.as_of ?? null } }),
          Risks: (r) => RisksPage(h, { key: AppRoute.printPath(r), props: { asOf: r.search.as_of ?? null } }),
          // One key for the list and every document: opening one keeps the search.
          Documents: () => DocumentsPage(h, { key: "documents", props: { slug: null } }),
          Document: (r) => DocumentsPage(h, { key: "documents", props: { slug: r.params.slug } }),
          NotFound: () =>
            h.section.children(
              h.h1("Page not found"),
              h.p.children(h.a.attr("href", AppRoute.Status.href({ search: {} })).children("Go to the control status"))
            )
        })
      )
    )
  }
})
