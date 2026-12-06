/**
 * The phase 3 stack: the Worker and its D1 database (`worker/Abos.ts`).
 *
 *   pnpm build && pnpm alchemy dev      # locally, on workerd and a local D1: no Cloudflare account
 *
 * Deploying needs a Cloudflare account and is the owner's call.
 */
import * as Alchemy from "alchemy"
import * as Cloudflare from "@alchemy.run/cloudflare"
import { Effect } from "effect"
import Abos from "./worker/Abos.js"

export default Alchemy.Stack(
  "a-bos-effect",
  {
    providers: Cloudflare.providers(),
    state: Alchemy.localState()
  },
  Effect.gen(function*() {
    const worker = yield* Abos
    return { url: worker.url.as<string>() }
  })
)
