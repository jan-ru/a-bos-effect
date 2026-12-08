/**
 * Who may open the Worker, as Cloudflare Access's policy: `ABOS_ALLOWED_EMAIL`,
 * after Access has sent that address a one-time code. Not public, the Worker's
 * `workers.dev` URL and its preview URLs included. The address is a deploy
 * secret, so it is not in the repo. Without Cloudflare, so it can be tested.
 */
import { Config, Effect, String as Str } from "effect"

/**
 * An address no one receives mail at: without `ABOS_ALLOWED_EMAIL`, or with it
 * blank, Access lets no one in, rather than everyone.
 */
export const NOBODY = "nobody@invalid.example"

/** The one address allowed in, or `NOBODY`. */
export const allowedEmail = Config.String("ABOS_ALLOWED_EMAIL").pipe(
  Config.map(Str.trim),
  Config.withDefault(""),
  Config.map((email) => (email === "" ? NOBODY : email))
)

/** The Worker's Access application: one policy, allowing that address only. */
export const access = Effect.map(allowedEmail, (email) => ({
  name: "a-bos",
  policies: [{ decision: "allow" as const, include: [{ email }] }]
}))
