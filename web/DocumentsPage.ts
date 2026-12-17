/**
 * The document reader, at `/documents` and `/documents/<slug>`: a search box
 * and the list of documents beside the one the URL names. Which document is
 * open is the URL's, through `App`, as a prop; the search text is the page's
 * own Model, so it stays while documents are opened from the list.
 *
 * Read-only. The documents are compiled into the page (`library.ts`), so the
 * reader needs no server.
 */
import { Schema } from "effect"
import { Head, UiSchema } from "effect/ui"
import { Html, Markdown } from "effect/ui/html"
import { type Doc, search } from "./Documents.js"
import type { LibraryType } from "./Frontmatter.js"
import { LIBRARY } from "./library.js"
import { AppRoute } from "./routes.js"

const TYPE_LABEL: Record<LibraryType, string> = {
  mission: "Mission",
  vision: "Vision",
  policy: "Policy",
  procedure: "Procedure",
  process: "Process",
  adr: "ADR",
  reference: "Reference",
  repository: "Repository"
}

/** The details a document has, as `[label, value]`: external ones have fewer. */
const details = (doc: Doc): ReadonlyArray<readonly [string, string]> => {
  const rows: ReadonlyArray<readonly [string, string | undefined]> = [
    ["Type", TYPE_LABEL[doc.meta.type]],
    ["Owner", doc.meta.owner],
    ["Version", doc.meta.version],
    ["Review by", doc.meta.review_date],
    ["Source", doc.meta.source]
  ]
  return rows.flatMap(([label, value]) => (value === undefined ? [] : [[label, value] as const]))
}

export const DocumentsMessage = UiSchema.TaggedEnum({
  ChangedQuery: { query: Schema.String }
})

const Reader = <M>(h: Html.H<M>, doc: Doc) =>
  h.article.attr("aria-labelledby", "document-heading").children(
    h.h1.attr("id", "document-heading").children(doc.meta.title),
    doc.sample
      ? h.p.attr("role", "note").class("sample-note").children(
        "Sample document: made-up content to show the reader, not a real policy or procedure."
      )
      : null,
    h.dl.class("meta").children(details(doc).flatMap(([label, value]) => [h.dt(label), h.dd(value)])),
    Markdown.view(h, doc.body).class("prose")
  )

export const DocumentsPage = Html.component({
  name: "DocumentsPage",
  /** The open document's slug, from the URL; `null` on `/documents`. */
  props: Schema.Struct({ slug: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({ query: Schema.String }),
  message: DocumentsMessage
}).make({
  init: () => ({ query: "" }),
  update: ($, message) =>
    DocumentsMessage.match(message, {
      ChangedQuery: ({ query }) => ({ query })
    }),
  head: ({ props }) => [
    Head.title(LIBRARY.find((d) => d.slug === props.slug)?.meta.title ?? "Documents")
  ],
  view: (h, { query }) => {
    const slug = h.props.slug
    const found = search(LIBRARY, query)
    const open = LIBRARY.find((d) => d.slug === slug)
    return h.div.class("reader").children(
      h.aside.attr("aria-label", "Documents").children(
        h.label.children(
          "Search documents",
          h.input.attrs({ type: "search" }).value(query)
            .on("input", ({ value }) => DocumentsMessage.ChangedQuery({ query: value }))
        ),
        h.p.attr("role", "status").class("count").children(
          found.length === LIBRARY.length
            ? `${LIBRARY.length} documents`
            : `${found.length} of ${LIBRARY.length} documents`
        ),
        h.ul.class("doc-list").children(found.map((doc) =>
          h.li.key(doc.slug).children(
            h.a.attr("href", AppRoute.Document.href({ params: { slug: doc.slug } }))
              .attr("aria-current", doc.slug === slug ? "page" : undefined)
              .children(doc.meta.title),
            h.span.class("doc-type").children(
              [TYPE_LABEL[doc.meta.type], doc.sample ? "Sample" : doc.meta.repo].filter((part) => part !== undefined)
                .join(" · ")
            )
          )
        ))
      ),
      h.section.class("doc").children(
        open !== undefined
          ? Reader(h, open)
          : slug === null
          ? h.div.children(h.h1("Documents"), h.p("Choose a document from the list."))
          : h.div.attr("role", "alert").children(
            h.h1("Document not found"),
            h.p(`There is no document called “${slug}”.`)
          )
      )
    )
  }
})
