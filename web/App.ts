/**
 * The dashboard's root: a header with the two pages and the date, and the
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
import { RisksPage } from "./RisksPage.js"
import { AppRoute } from "./routes.js"
import { StatusPage } from "./StatusPage.js"

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ChangedDate: { asOf: Schema.String },
  ChoseToday: {}
})

/** The date of a page's route; `undefined` follows today, and the not-found page has none. */
const asOfOf = (route: AppRoute): string | undefined => (route._tag === "NotFound" ? undefined : route.search.as_of)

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
        $.model.route._tag === "NotFound" || !isIsoDate(asOf)
          ? $.model
          : $.run(Router.patchSearch(AppRoute, $.model.route, { as_of: asOf }).pipe(Command.asNoop)),
      ChoseToday: () =>
        $.model.route._tag === "NotFound"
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
          link("Risks", AppRoute.Risks.href({ search }), route._tag === "Risks")
        ),
        route._tag !== "NotFound" && h.div.class("date").children(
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
