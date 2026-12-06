/**
 * The BPMN models in processes/ name the register's controls by id, so a control's status can be
 * shown on its task. These tests keep the two in step: every control has exactly one task, and
 * every task that claims to be a control is one.
 */
import { NodeFileSystem } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import * as Register from "../src/Register.js"

const REGISTER = fileURLToPath(new URL("../fixtures/register.toml", import.meta.url))
const PROCESSES = fileURLToPath(new URL("../processes/", import.meta.url))

const registerLayer = Register.PolicyRegister.layer(REGISTER).pipe(Layer.provide(NodeFileSystem.layer))

interface Element {
  readonly file: string
  readonly type: string
  readonly id: string
  readonly attrs: ReadonlyMap<string, string>
}

/** The BPMN elements of every model, with their abos: attributes. A model is written by hand or
 * by a modeller, never by a library this repo depends on, so a regular expression reads it. */
const elements: ReadonlyArray<Element> = readdirSync(PROCESSES)
  .filter((f) => f.endsWith(".bpmn"))
  .flatMap((file) =>
    [...readFileSync(PROCESSES + file, "utf8").matchAll(/<bpmn:(\w+) id="([^"]+)"([^>]*)>/g)].map((m) => ({
      file,
      type: m[1]!,
      id: m[2]!,
      attrs: new Map([...m[3]!.matchAll(/abos:(\w+)="([^"]*)"/g)].map((a) => [a[1]!, a[2]!]))
    }))
  )

describe("processes", () => {
  it("has the three tax processes", () => {
    expect(new Set(elements.map((e) => e.file))).toEqual(
      new Set(["lb-monthly.bpmn", "vat-quarterly.bpmn", "vpb-annual.bpmn"])
    )
  })

  it("gives every element an id unique across all models", () => {
    const ids = elements.map((e) => e.id)
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([])
  })

  it.effect("models every register control as exactly one task, under its own id", () =>
    Effect.gen(function*() {
      const register = yield* Register.PolicyRegister
      const tasks = elements.filter((e) => e.attrs.get("kind") === "control")
      expect(tasks.map((t) => t.id).toSorted()).toEqual([...register.controls.keys()].toSorted())
      for (const t of tasks) {
        expect(t.type).toMatch(/Task$/)
        expect(t.attrs.get("control")).toBe(t.id)
      }
    }).pipe(Effect.provide(registerLayer)))

  it.effect("names only indicators the register declares", () =>
    Effect.gen(function*() {
      const register = yield* Register.PolicyRegister
      const known = new Set(register.indicators.map((i) => i.id))
      const named = elements.flatMap((e) => e.attrs.get("indicator") ?? [])
      expect(named.length).toBeGreaterThan(0)
      for (const id of named) expect(known).toContain(id)
    }).pipe(Effect.provide(registerLayer)))

  it("marks every task as a control or an activity with its source", () => {
    const tasks = elements.filter((e) => /Task$|^task$/.test(e.type))
    for (const t of tasks) expect(["control", "activity"]).toContain(t.attrs.get("kind"))
    const unsourced = tasks.filter((t) => t.attrs.get("kind") === "activity" && !t.attrs.get("source"))
    expect(unsourced.map((t) => t.id)).toEqual([])
  })
})
