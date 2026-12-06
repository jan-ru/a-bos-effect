/**
 * A status badge: an icon and a word, with the tone colouring only the border
 * and the icon (see `index.html`), so status is never carried by colour alone.
 */
import type { Html } from "effect/ui/html"

export type Tone = "good" | "warning" | "serious" | "critical" | "neutral"

export interface Look {
  readonly tone: Tone
  readonly icon: string
  readonly label: string
}

export const Badge = <M>(h: Html.H<M>, look: Look) =>
  h.span.class("badge", `tone-${look.tone}`).children(
    h.span.attr("aria-hidden", "true").children(look.icon),
    ` ${look.label}`
  )
