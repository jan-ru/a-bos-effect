/**
 * The production build of the page: the DevTools plugin is for `vite dev`
 * only, so the page `abos serve` serves has no inspector and no MCP client.
 * Builds in memory (`write: false`), so `dist/web` is left alone.
 */
import { describe, expect, it } from "@effect/vitest"
import { fileURLToPath } from "node:url"
import { build, type Rollup } from "vite"

const outputs = async (): Promise<ReadonlyArray<Rollup.OutputChunk | Rollup.OutputAsset>> => {
  const result = await build({
    configFile: fileURLToPath(new URL("./vite.config.ts", import.meta.url)),
    logLevel: "silent",
    build: { write: false }
  })
  return (Array.isArray(result) ? result : [result]).flatMap((r) => ("output" in r ? r.output : []))
}

describe("the production build", () => {
  it("has the page and no DevTools", async () => {
    const files = await outputs()
    const text = files.map((f) => (f.type === "chunk" ? f.code : String(f.source))).join("\n")
    expect(files.some((f) => f.fileName === "index.html")).toBe(true)
    expect(text).toContain("/api/status")
    expect(text).not.toMatch(/ui-devtools|DevTools|4774/)
  }, 60_000)
})
