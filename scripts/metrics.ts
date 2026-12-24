// Write metrics.json, jan-ru/control-tower's format version 1 (its ADR-0003), from the reports that
// .github/workflows/metrics.yml leaves in one directory:
//   node scripts/metrics.ts REPORTS [--gate NAME=OUTCOME ...] [--secrets-found N] > metrics.json
// What was not measured is left out: a missing or malformed report never becomes a 0. Node's standard library
// only, run with Node 24's type stripping.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"

export interface Gate {
  readonly name: string
  readonly passed: boolean
}

interface Tests {
  readonly passed: number
  readonly failed: number
  readonly skipped: number
}

interface Vulnerabilities {
  readonly scanner: string
  readonly critical: number
  readonly high: number
  readonly medium: number
  readonly low: number
}

/** The parts of the format this repository measures. */
export interface Metrics {
  readonly schema_version: 1
  readonly repo: string
  readonly commit: string
  readonly ref: string
  readonly measured_at: string
  readonly source?: { readonly run_url: string }
  readonly quality?: {
    readonly coverage_pct?: number
    readonly lint_errors?: number
    readonly type_errors?: number
    readonly tests?: Tests
  }
  readonly security?: { readonly vulnerabilities?: Vulnerabilities; readonly secrets_found?: number }
  readonly gates?: ReadonlyArray<Gate>
}

/** What the file is built from; a report that was not written is undefined. */
export interface Input {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly now: Date
  readonly gates: ReadonlyArray<Gate>
  readonly vitest?: unknown
  readonly coverage?: unknown
  readonly audit?: unknown
  readonly secretsFound?: number | undefined
}

/** The value at a path of keys, or undefined where the path ends early. */
const at = (value: unknown, ...keys: ReadonlyArray<string>): unknown =>
  keys.reduce<unknown>(
    (found, key): unknown => typeof found === "object" && found !== null ? Reflect.get(found, key) : undefined,
    value
  )

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0

/**
 * The counts of a test report. A suite that fails to run (an import error, a beforeAll that throws) counts no failed
 * test but is not a success: its counts are not what the suite holds, so they are not measured.
 */
const testCounts = (report: unknown): Tests | undefined => {
  const passed = at(report, "numPassedTests")
  const failed = at(report, "numFailedTests")
  const pending = at(report, "numPendingTests")
  const todo = at(report, "numTodoTests")
  const ran = at(report, "success") === true || (isCount(failed) && failed > 0)
  return ran && isCount(passed) && isCount(failed) && isCount(pending) && isCount(todo)
    ? { passed, failed, skipped: pending + todo }
    : undefined
}

/** Covered over total lines, in percent to one decimal; no lines is not measured. */
const lineCoverage = (summary: unknown): number | undefined => {
  const covered = at(summary, "total", "lines", "covered")
  const total = at(summary, "total", "lines", "total")
  return isCount(covered) && isCount(total) && total > 0 ? Math.round((1000 * covered) / total) / 10 : undefined
}

const advisories = (report: unknown): Vulnerabilities | undefined => {
  const found = at(report, "metadata", "vulnerabilities")
  const critical = at(found, "critical")
  const high = at(found, "high")
  const medium = at(found, "moderate")
  const low = at(found, "low")
  return isCount(critical) && isCount(high) && isCount(medium) && isCount(low)
    ? { scanner: "pnpm-audit", critical, high, medium, low }
    : undefined
}

const required = (env: Input["env"], name: string): string => {
  const value = env[name]
  if (!value) throw new Error(`${name} is not set: metrics.json must say what it measured`)
  return value
}

/** A pull request's ref, refs/pull/N/merge, is outside the format: its head branch is named instead. */
const measuredRef = (env: Input["env"]): string => {
  const ref = required(env, "GITHUB_REF")
  return ref.startsWith("refs/pull/") ? `refs/heads/${required(env, "GITHUB_HEAD_REF")}` : ref
}

export const metrics = ({ audit, coverage, env, gates, now, secretsFound, vitest }: Input): Metrics => {
  const repo = required(env, "GITHUB_REPOSITORY")
  const runId = env["GITHUB_RUN_ID"]
  const tests = testCounts(vitest)
  // Only a successful run says what the suite covers.
  const coveragePct = at(vitest, "success") === true ? lineCoverage(coverage) : undefined
  // Both steps fail on any error, so a pass counted 0; a failed step's count is not known.
  const passed = (name: string): boolean => gates.some((g) => g.name === name && g.passed)
  const vulnerabilities = advisories(audit)
  const quality = {
    ...(coveragePct === undefined ? {} : { coverage_pct: coveragePct }),
    ...(passed("lint") ? { lint_errors: 0 } : {}),
    ...(passed("typecheck") ? { type_errors: 0 } : {}),
    ...(tests === undefined ? {} : { tests })
  }
  const security = {
    ...(vulnerabilities === undefined ? {} : { vulnerabilities }),
    ...(secretsFound === undefined ? {} : { secrets_found: secretsFound })
  }
  return {
    schema_version: 1,
    repo,
    commit: required(env, "GITHUB_SHA"),
    ref: measuredRef(env),
    measured_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    ...(runId
      ? { source: { run_url: `${env["GITHUB_SERVER_URL"] ?? "https://github.com"}/${repo}/actions/runs/${runId}` } }
      : {}),
    ...(Object.keys(quality).length > 0 ? { quality } : {}),
    ...(Object.keys(security).length > 0 ? { security } : {}),
    ...(gates.length > 0 ? { gates } : {})
  }
}

/** A gate from NAME=OUTCOME, a workflow step's outcome: only `success` passed. */
export const gate = (text: string): Gate => {
  const split = text.indexOf("=")
  if (split < 1) throw new Error(`a gate is NAME=OUTCOME, not ${JSON.stringify(text)}`)
  return { name: text.slice(0, split), passed: text.slice(split + 1) === "success" }
}

/** A count of 0 or more; empty, which a failed scan leaves, is not measured. */
export const count = (text: string | undefined): number | undefined => {
  if (text === undefined || text === "") return undefined
  if (!/^\d+$/.test(text)) throw new Error(`not a count: ${JSON.stringify(text)}`)
  return Number(text)
}

/** A report's JSON; one that is missing or is not JSON was not measured, and a warning says so. */
const read = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch (error) {
    process.stderr.write(`warning: not measured, ${path}: ${String(error)}\n`)
    return undefined
  }
}

const main = (): void => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { gate: { type: "string", multiple: true }, "secrets-found": { type: "string" } }
  })
  const [reports] = positionals
  if (reports === undefined) throw new Error("usage: node scripts/metrics.ts REPORTS [--gate NAME=OUTCOME ...]")
  const file = metrics({
    env: process.env,
    now: new Date(),
    gates: (values.gate ?? []).map(gate),
    vitest: read(join(reports, "vitest.json")),
    coverage: read(join(reports, "coverage", "coverage-summary.json")),
    audit: read(join(reports, "pnpm-audit.json")),
    secretsFound: count(values["secrets-found"])
  })
  process.stdout.write(`${JSON.stringify(file, null, 2)}\n`)
}

if (import.meta.main) main()
