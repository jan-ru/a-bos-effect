/**
 * The phase 3 stack: the Worker and its D1 database (`worker/Abos.ts`).
 *
 *   pnpm dev:worker    # build, then alchemy dev: workerd and a local D1, no Cloudflare account
 *
 * Deploys run only from `.github/workflows/deploy.yml`, started by hand. They
 * set `ALCHEMY_STATE=cloudflare`: CI keeps nothing between runs, so the stack's
 * state lives in Alchemy's state store in the Cloudflare account. `alchemy dev`
 * keeps its state in `.alchemy/`, which git ignores.
 */
import * as Alchemy from "alchemy"
import * as Cloudflare from "@alchemy.run/cloudflare"
import { Effect } from "effect"
import Abos from "./worker/Abos.js"

const inCloudflare = process.env["ALCHEMY_STATE"] === "cloudflare"

export default Alchemy.Stack(
  "a-bos-effect",
  {
    providers: Cloudflare.providers(),
    state: inCloudflare ? Cloudflare.state() : Alchemy.localState()
  },
  Effect.gen(function*() {
    const worker = yield* Abos
    return { url: worker.url.as<string>() }
  })
)
