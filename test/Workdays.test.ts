/** The working-day calendar of ADR-117 §3, pinned on dates checked by hand (port of test_workdays.py). */
import { describe, expect, it } from "vitest"
import * as Workdays from "../src/Workdays.js"

describe("Workdays", () => {
  it.each([
    [2024, "2024-03-31"],
    [2025, "2025-04-20"],
    [2026, "2026-04-05"],
    [2027, "2027-03-28"]
  ])("Easter Sunday %i is %s", (year, easter) => {
    expect(Workdays.easterSunday(year)).toBe(easter)
  })

  it("lists the 2026 holidays", () => {
    expect([...Workdays.holidays(2026)].toSorted()).toEqual([
      "2026-01-01",
      "2026-04-06", // Easter Monday
      "2026-04-27", // King's Day
      "2026-05-05", // Liberation Day
      "2026-05-14", // Ascension Day
      "2026-05-25", // Whit Monday
      "2026-12-25",
      "2026-12-26"
    ])
  })

  it("treats Good Friday as a working day", () => {
    expect(Workdays.isWorkingDay("2026-04-03")).toBe(true)
  })

  it("moves King's Day to the 26th when the 27th is a Sunday", () => {
    expect(Workdays.kingsDay(2025)).toBe("2025-04-26")
    expect(Workdays.kingsDay(2026)).toBe("2026-04-27")
  })

  it("does not count weekends", () => {
    expect(Workdays.isWorkingDay("2026-10-31")).toBe(false) // Saturday
    expect(Workdays.isWorkingDay("2026-11-01")).toBe(false) // Sunday
    expect(Workdays.isWorkingDay("2026-10-30")).toBe(true) // Friday
  })

  it.each([
    // VAT 2026-Q3: a Saturday deadline, itself not counted.
    ["2026-10-31", "2026-10-26", "2026-10-28"],
    // VAT 2026-Q1: King's Day, Monday 27 April, is skipped.
    ["2026-04-30", "2026-04-22", "2026-04-24"],
    // LB 2026-11: Christmas is skipped going back, and the weekend and Boxing Day forward.
    ["2026-12-31", "2026-12-23", "2026-12-28"],
    // LB 2026-10: a Monday deadline, not counted.
    ["2026-11-30", "2026-11-23", "2026-11-25"]
  ])("deadline %s runs on %s, due by %s", (deadline, runOn, dueBy) => {
    expect(Workdays.workingDaysBefore(deadline, 5)).toBe(runOn)
    expect(Workdays.workingDaysAfter(runOn, 2)).toBe(dueBy)
  })

  it("counts zero days as the day itself", () => {
    expect(Workdays.workingDaysBefore("2026-10-31", 0)).toBe("2026-10-31")
  })
})

describe("malformed input", () => {
  it.each(["2026-1-5", "2026-02-30", "2026-13-01", "05-01-2026", ""])("rejects %j", (date) => {
    expect(Workdays.isIsoDate(date)).toBe(false)
    expect(() => Workdays.isWorkingDay(date)).toThrow(RangeError)
    expect(() => Workdays.workingDaysBefore(date, 1)).toThrow(RangeError)
  })

  it("accepts a leap day", () => {
    expect(Workdays.isIsoDate("2028-02-29")).toBe(true)
    expect(Workdays.isIsoDate("2026-02-29")).toBe(false)
  })

  it("rejects a negative or fractional count", () => {
    expect(() => Workdays.workingDaysBefore("2026-10-31", -5)).toThrow(RangeError)
    expect(() => Workdays.workingDaysAfter("2026-10-26", 1.5)).toThrow(RangeError)
  })
})
