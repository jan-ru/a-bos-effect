/**
 * Dutch working days, as ADR-117 §3 defines them for the control schedules.
 * Port of `a-bos/src/abos/workdays.py`.
 *
 * A working day is Monday to Friday, excluding the public holidays of article 3
 * of the Algemene termijnenwet: New Year's Day, Easter Monday, King's Day, 5 May,
 * Ascension Day, Whit Monday, and both Christmas days. Good Friday is not one.
 *
 * Counting never includes its starting point. Deadlines are never moved.
 *
 * This module is plain TypeScript on purpose: pure date arithmetic needs no
 * Effect. A date is an ISO string, `YYYY-MM-DD`, computed in UTC so no time zone
 * can shift it. Every function throws a `RangeError` on a malformed date.
 */

/** A calendar date as `YYYY-MM-DD`. */
export type IsoDate = string

const DAY_MS = 86_400_000

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

const fromUtc = (date: Date): IsoDate => date.toISOString().slice(0, 10)

/** True when `date` is `YYYY-MM-DD` and names a real day (not `2026-02-30`). */
export const isIsoDate = (date: string): boolean => {
  if (!ISO_DATE.test(date)) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && fromUtc(parsed) === date
}

/**
 * `date` as a UTC midnight.
 *
 * Throws a `RangeError` on anything but a real `YYYY-MM-DD` date: a malformed
 * date is a caller's bug, and an answer computed from it would be wrong silently.
 */
const toUtc = (date: IsoDate): Date => {
  if (!isIsoDate(date)) throw new RangeError(`not a YYYY-MM-DD date: ${JSON.stringify(date)}`)
  return new Date(`${date}T00:00:00Z`)
}
const make = (year: number, month: number, day: number): IsoDate =>
  fromUtc(new Date(Date.UTC(year, month - 1, day)))

/** `date` moved by `days` calendar days. */
export const addDays = (date: IsoDate, days: number): IsoDate =>
  fromUtc(new Date(toUtc(date).getTime() + days * DAY_MS))

/** Easter Sunday of `year`, by the anonymous Gregorian computus. */
export const easterSunday = (year: number): IsoDate => {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const weekday = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * weekday) / 451)
  const n = h + weekday - 7 * m + 114
  return make(year, Math.floor(n / 31), (n % 31) + 1)
}

/** King's Day: 27 April, or the 26th when the 27th is a Sunday. */
export const kingsDay = (year: number): IsoDate => {
  const day = make(year, 4, 27)
  return toUtc(day).getUTCDay() === 0 ? addDays(day, -1) : day
}

/** The public holidays of article 3 of the Algemene termijnenwet in `year`. */
export const holidays = (year: number): ReadonlySet<IsoDate> => {
  const easter = easterSunday(year)
  return new Set([
    make(year, 1, 1),
    addDays(easter, 1), // Easter Monday
    kingsDay(year),
    make(year, 5, 5),
    addDays(easter, 39), // Ascension Day
    addDays(easter, 50), // Whit Monday
    make(year, 12, 25),
    make(year, 12, 26)
  ])
}

/** Monday to Friday, and not a public holiday. */
export const isWorkingDay = (date: IsoDate): boolean => {
  const weekday = toUtc(date).getUTCDay()
  return weekday !== 0 && weekday !== 6 && !holidays(Number(date.slice(0, 4))).has(date)
}

const step = (start: IsoDate, count: number, direction: 1 | -1): IsoDate => {
  if (!Number.isInteger(count) || count < 0) throw new RangeError(`not a count of days: ${count}`)
  let day = start
  let left = count
  while (left > 0) {
    day = addDays(day, direction)
    if (isWorkingDay(day)) left -= 1
  }
  return day
}

/** The `count`-th working day before `deadline`; `deadline` is not counted. */
export const workingDaysBefore = (deadline: IsoDate, count: number): IsoDate => step(deadline, count, -1)

/** The `count`-th working day after `start`; `start` is not counted. */
export const workingDaysAfter = (start: IsoDate, count: number): IsoDate => step(start, count, 1)
