/** a-bos reads the real register, and refuses a period that does not fit the schedule (port of test_register.py). */
import { NodeFileSystem } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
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
  linkedOn: Option.none()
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
