/** a-bos reads the real register, and refuses a period that does not fit the schedule (port of test_register.py). */
import { NodeFileSystem } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import * as Register from "../src/Register.js"

const REGISTER = fileURLToPath(new URL("../fixtures/register.toml", import.meta.url))

/** The fixture register as a layer. It needs a FileSystem, so the Node one is provided under it. */
const registerLayer = Register.PolicyRegister.layer(REGISTER).pipe(Layer.provide(NodeFileSystem.layer))

/** Run `f` with the register the layer loaded: a service key is itself an effect that yields the service. */
const withRegister = <A, E>(f: (r: Register.Register) => Effect.Effect<A, E>) =>
  Effect.gen(function*() {
    const register = yield* Register.PolicyRegister
    return yield* f(register)
  }).pipe(Effect.provide(registerLayer))

const control = (period: Register.Period | undefined): Register.Control => ({
  id: "x",
  entity: "X",
  period: Option.fromNullishOr(period),
  trigger: period === undefined ? Option.some("t") : Option.none(),
  deadlineMonthsAfter: Option.none(),
  runWorkingDaysBefore: Option.none(),
  linkedOn: Option.none(),
  risk: Option.none()
})

describe("the real register (ADR-118)", () => {
  it.effect("gives every TELCO control a period or a trigger", () =>
    withRegister((register) =>
      Effect.sync(() => {
        const controls = [...register.controls.values()]
        expect(controls).toHaveLength(8)
        for (const c of controls) expect(Option.isNone(c.period)).not.toBe(Option.isNone(c.trigger))
      })
    ))

  it.effect("makes the VAT filing check quarterly", () =>
    withRegister((register) =>
      Effect.gen(function*() {
        const c = yield* Register.find(register, "telco.tax-filing-check.vat")
        expect([c.entity, c.period, c.trigger]).toEqual(["TELCO", Option.some("quarter"), Option.none()])
        expect(c.linkedOn).toEqual(Option.some("2026-11-24"))
      })
    ))

  it.effect("makes the VPB payment check triggered", () =>
    withRegister((register) =>
      Effect.gen(function*() {
        const c = yield* Register.find(register, "telco.tax-payment-check.vpb")
        expect([c.period, c.trigger]).toEqual([Option.none(), Option.some("assessment-received")])
      })
    ))

  it.effect("reads the KCI indicator", () =>
    withRegister((register) =>
      Effect.gen(function*() {
        const i = yield* Register.findIndicator(register, "telco.tax-checks-on-time")
        expect(i.controls).toContain("telco.tax-filing-check.lb")
        expect(i.graceWorkingDays).toBeGreaterThan(0)
      })
    ))
})

describe("find", () => {
  it.effect("refuses an unknown control", () =>
    withRegister((register) =>
      Effect.gen(function*() {
        const error = yield* Effect.flip(Register.find(register, "telco.nothing"))
        expect(error._tag).toBe("RecordRefused")
        expect(error.message).toMatch(/no such control/)
      })
    ))

  it.effect("fails with a ConfigError on a missing register", () =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(Register.load("/nonexistent/register.toml"))
      expect(error._tag).toBe("ConfigError")
    }).pipe(Effect.provide(NodeFileSystem.layer)))
})

/** Write `toml` to a fresh temporary register file and return its path. */
const registerFile = (toml: string): string => {
  const path = join(mkdtempSync(join(tmpdir(), "abos-")), "register.toml")
  writeFileSync(path, toml)
  return path
}

const CONTROL = (id: string, schedule: string) => `
[[control]]
id = "${id}"
entity = "X"
schedule = ${schedule}
`

const INDICATOR = (id: string, controls: string, grace = 2) => `
[[indicator]]
id = "${id}"
entity = "X"
controls = [${controls}]
grace_working_days = ${grace}
`

const MONTHLY = '{ period = "month", deadline_months_after = 1, run_working_days_before = 5 }'

/** The ConfigError message that loading `toml` fails with. */
const loadError = (toml: string) =>
  Effect.flip(Register.load(registerFile(toml))).pipe(
    Effect.map((error) => error.message),
    Effect.provide(NodeFileSystem.layer)
  )

describe("an inconsistent register is refused at load", () => {
  it.effect("loads a consistent one", () =>
    Register.load(registerFile(CONTROL("a", MONTHLY) + INDICATOR("k", '"a"'))).pipe(
      Effect.map((register) => expect(register.controls.size).toBe(1)),
      Effect.provide(NodeFileSystem.layer)
    ))

  it.effect("refuses a negative grace", () =>
    Effect.map(loadError(CONTROL("a", MONTHLY) + INDICATOR("k", '"a"', -2)), (m) =>
      expect(m).toMatch(/wrong shape/)))

  it.effect("refuses a negative run offset", () =>
    Effect.map(loadError(CONTROL("a", '{ period = "month", run_working_days_before = -5 }')), (m) =>
      expect(m).toMatch(/wrong shape/)))

  it.effect("refuses a duplicate control id", () =>
    Effect.map(loadError(CONTROL("a", MONTHLY) + CONTROL("a", MONTHLY)), (m) =>
      expect(m).toMatch(/more than once: a/)))

  it.effect("refuses a duplicate indicator id", () =>
    Effect.map(loadError(CONTROL("a", MONTHLY) + INDICATOR("k", '"a"') + INDICATOR("k", '"a"')), (m) =>
      expect(m).toMatch(/more than once: k/)))

  it.effect("refuses a control with neither a period nor a trigger", () =>
    Effect.map(loadError(CONTROL("a", "{ deadline_months_after = 1 }")), (m) =>
      expect(m).toMatch(/exactly one of .* a$/)))

  it.effect("refuses a control with both a period and a trigger", () =>
    Effect.map(loadError(CONTROL("a", '{ period = "year", trigger = "t" }')), (m) =>
      expect(m).toMatch(/exactly one of/)))

  it.effect("refuses an indicator watching an undeclared control", () =>
    Effect.map(loadError(CONTROL("a", MONTHLY) + INDICATOR("k", '"a", "typo"')), (m) =>
      expect(m).toMatch(/undeclared controls: k -> typo/)))
})

describe("checkPeriod", () => {
  it.effect.each([
    ["month", "2026-10"],
    ["month", "2026-01"],
    ["quarter", "2026-Q3"],
    ["year", "2026"]
  ] as const)("passes a %s of the right shape: %s", ([kind, period]) =>
    Register.checkPeriod(control(kind), period))

  it.effect.each([
    ["month", "2026-13"],
    ["month", "2026-Q3"],
    ["quarter", "2026-Q5"],
    ["quarter", "2026-10"],
    ["year", "2026-10"],
    ["year", "26"]
  ] as const)("refuses a %s of the wrong shape: %s", ([kind, period]) =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(Register.checkPeriod(control(kind), period))
      expect(error.message).toMatch(/shape/)
    }))

  it.effect("needs a name for a triggered run", () =>
    Effect.gen(function*() {
      yield* Register.checkPeriod(control(undefined), "assessment 2026-1")
      const error = yield* Effect.flip(Register.checkPeriod(control(undefined), "  "))
      expect(error.message).toMatch(/non-empty/)
    }))
})

it("lowers the entity for its client directory", () => {
  expect(Register.clientDirectory("TELCO")).toBe("telco")
})

/** A register with one control linked on `value`. */
const linked = (value: string) => `
[[control]]
id = "a"
entity = "X"
schedule = ${MONTHLY}
linked_on = ${value}
`

describe("linked_on (review note on PR 1)", () => {
  it.effect("takes a local date", () =>
    Register.load(registerFile(linked("2026-11-24"))).pipe(
      Effect.map((register) => expect(register.controls.get("a")?.linkedOn).toEqual(Option.some("2026-11-24"))),
      Effect.provide(NodeFileSystem.layer)
    ))

  it.effect.each(["09:00:00", "2026-11-24T09:00:00", "2026-11-24T09:00:00Z"])("refuses a time or date-time: %s", (value) =>
    Effect.map(loadError(linked(value)), (m) => expect(m).toMatch(/wrong shape.*expected a date/s)))
})

/** The `cause` of the ConfigError that loading `path` fails with. */
const causeOf = (path: string) =>
  Effect.flip(Register.load(path)).pipe(Effect.map((error) => error.cause), Effect.provide(NodeFileSystem.layer))

describe("a load error keeps its cause (review note on PR 1)", () => {
  it.effect("keeps the I/O error of a missing file", () =>
    Effect.map(causeOf("/nonexistent/register.toml"), (cause) => expect(cause).toMatchObject({ _tag: "PlatformError" })))

  it.effect("keeps the TOML parse error", () =>
    Effect.map(causeOf(registerFile("[[control]\n")), (cause) => expect(cause).toBeInstanceOf(Error)))

  it.effect("keeps the schema issue", () =>
    Effect.map(causeOf(registerFile(CONTROL("a", '{ period = "fortnight" }'))), (cause) => expect(cause).toBeDefined()))

  it.effect("has none for an inconsistency, which has nothing underneath", () =>
    Effect.map(causeOf(registerFile(CONTROL("a", "{ deadline_months_after = 1 }"))), (cause) => expect(cause).toBeUndefined()))
})
