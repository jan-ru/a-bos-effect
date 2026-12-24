# Publish metrics.json Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upload a valid `metrics.json` from every push to `main`, for jan-ru/control-tower's collector.

**Architecture:** `metrics.yml` runs the checks as steps that may fail and leaves their reports in `reports/`.
`scripts/metrics.ts` turns those reports and the steps' outcomes into one file, which is validated, then uploaded.

**Tech Stack:** Node 24 (type stripping), TypeScript 7, Vitest 5.1.2, GitHub Actions.

**Spec:** `docs/designs/33-metrics.md`

## Global Constraints

- `scripts/metrics.ts` uses Node's standard library only, erasable TypeScript only, and no relative imports.
- A figure not measured is left out: never `0`, never `null`.
- `@vitest/coverage-v8` is pinned exactly at `5.1.2`.
- Actions are pinned by commit, with the release as a comment. The job is not named `check`.
- No semicolons, double quotes, 2 spaces, as in `src/`. Every suppression carries its reason.
- Every tracked file is owned in `features.toml`; every statement in `spec/` cites its tests or says `untested`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Never push; the controller does.

---

### Task 1: The script that writes metrics.json

**Files:**
- Create: `scripts/metrics.ts`, `test/Metrics.test.ts`, `spec/metrics.md`
- Modify: `tsconfig.json` (`include`), `features.toml`, `spec/README.md` (table), `.gitignore`

**Interfaces:**
- Produces: `metrics(input: Input): Metrics`, `gate(text: string): Gate`, `count(text: string | undefined): number | undefined`,
  and the command `node scripts/metrics.ts REPORTS [--gate NAME=OUTCOME ...] [--secrets-found N]`, which prints the
  file. It reads `REPORTS/vitest.json`, `REPORTS/coverage/coverage-summary.json` and `REPORTS/pnpm-audit.json`. The
  gates named `typecheck` and `lint` also give `type_errors` and `lint_errors`.

- [ ] **Step 1: Write the failing test** `test/Metrics.test.ts`

```ts
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { count, gate, type Input, metrics } from "../scripts/metrics.js"

const COMMIT = "0123456789abcdef0123456789abcdef01234567"
const env = {
  GITHUB_REPOSITORY: "example/repo",
  GITHUB_SHA: COMMIT,
  GITHUB_REF: "refs/heads/main",
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_RUN_ID: "42"
}
const vitest = { numPassedTests: 10, numFailedTests: 0, numPendingTests: 1, numTodoTests: 2 }
const coverage = { total: { lines: { total: 300, covered: 200, pct: 66.66 } } }
const audit = { metadata: { vulnerabilities: { info: 5, low: 4, moderate: 3, high: 2, critical: 1 } } }
const nothing: Input = { env, now: new Date("2026-12-24T10:00:00.123Z"), gates: [] }
const identity = {
  schema_version: 1,
  repo: "example/repo",
  commit: COMMIT,
  ref: "refs/heads/main",
  measured_at: "2026-12-24T10:00:00Z",
  source: { run_url: "https://github.com/example/repo/actions/runs/42" }
}

describe("metrics", () => {
  it("writes every figure when every report is there", () => {
    const gates = ["typecheck=success", "lint=success", "deps=success", "tests=success", "build=success"].map(gate)
    expect(metrics({ ...nothing, vitest, coverage, audit, gates, secretsFound: 0 })).toEqual({
      ...identity,
      quality: { coverage_pct: 66.7, lint_errors: 0, type_errors: 0, tests: { passed: 10, failed: 0, skipped: 3 } },
      security: {
        vulnerabilities: { scanner: "pnpm-audit", critical: 1, high: 2, medium: 3, low: 4 },
        secrets_found: 0
      },
      gates: ["typecheck", "lint", "deps", "tests", "build"].map((name) => ({ name, passed: true }))
    })
  })

  it("leaves out every figure when nothing was measured", () => {
    expect(metrics(nothing)).toEqual(identity)
  })

  it("leaves out the figure of a malformed report", () => {
    expect(metrics({
      ...nothing,
      vitest: { numPassedTests: "10" },
      coverage: { total: { lines: { total: 0, covered: 0, pct: 100 } } },
      audit: { error: { code: "ERR_PNPM_AUDIT_BAD_RESPONSE" } }
    })).toEqual(identity)
  })

  it("leaves out the coverage of a run with a failed test, or without a test report", () => {
    const failed = metrics({ ...nothing, vitest: { ...vitest, numFailedTests: 1 }, coverage })
    expect(failed.quality).toEqual({ tests: { passed: 10, failed: 1, skipped: 3 } })
    expect(metrics({ ...nothing, coverage }).quality).toBeUndefined()
  })

  it("leaves out the type and lint errors of a step that did not pass, and records the gate", () => {
    const result = metrics({ ...nothing, gates: [gate("typecheck=failure"), gate("lint=skipped")] })
    expect(result.quality).toBeUndefined()
    expect(result.gates).toEqual([{ name: "typecheck", passed: false }, { name: "lint", passed: false }])
  })

  it("names a pull request's head branch as the ref, and keeps the measured commit", () => {
    const result = metrics({ ...nothing, env: { ...env, GITHUB_REF: "refs/pull/7/merge", GITHUB_HEAD_REF: "topic" } })
    expect(result.ref).toBe("refs/heads/topic")
    expect(result.commit).toBe(COMMIT)
  })

  it("refuses to write a file that does not say what it measured", () => {
    expect(() => metrics({ ...nothing, env: { ...env, GITHUB_SHA: undefined } })).toThrow(/GITHUB_SHA/)
  })
})

describe("the arguments", () => {
  it("takes a gate as NAME=OUTCOME, passed only on success", () => {
    expect(gate("tests=success")).toEqual({ name: "tests", passed: true })
    expect(gate("tests=cancelled")).toEqual({ name: "tests", passed: false })
    expect(() => gate("tests")).toThrow(/NAME=OUTCOME/)
    expect(() => gate("=success")).toThrow(/NAME=OUTCOME/)
  })

  it("takes the secrets found as a count, empty as not measured", () => {
    expect(count("0")).toBe(0)
    expect(count("")).toBeUndefined()
    expect(count(undefined)).toBeUndefined()
    expect(() => count("-1")).toThrow(/count/)
  })
})

describe("the command", () => {
  const run = (files: Readonly<Record<string, string>>, ...args: ReadonlyArray<string>): unknown => {
    const reports = mkdtempSync(join(tmpdir(), "metrics-"))
    try {
      mkdirSync(join(reports, "coverage"))
      for (const [name, text] of Object.entries(files)) writeFileSync(join(reports, name), text)
      const script = fileURLToPath(new URL("../scripts/metrics.ts", import.meta.url))
      const out = execFileSync(process.execPath, [script, reports, ...args], {
        encoding: "utf8",
        env: { ...process.env, ...env, GITHUB_HEAD_REF: "" }
      })
      return JSON.parse(out)
    } finally {
      rmSync(reports, { recursive: true })
    }
  }

  it("reads the reports directory and prints the file", () => {
    const files = {
      "vitest.json": JSON.stringify(vitest),
      "coverage/coverage-summary.json": JSON.stringify(coverage),
      "pnpm-audit.json": JSON.stringify(audit)
    }
    expect(run(files, "--gate", "tests=success", "--secrets-found", "2")).toMatchObject({
      repo: "example/repo",
      quality: { coverage_pct: 66.7, tests: { passed: 10 } },
      security: { vulnerabilities: { critical: 1 }, secrets_found: 2 },
      gates: [{ name: "tests", passed: true }]
    })
  })

  it("leaves out a report that is empty or not JSON, and still writes the file", () => {
    const result = run({ "vitest.json": "", "pnpm-audit.json": "not json" }, "--secrets-found", "")
    expect(result).toMatchObject({ repo: "example/repo" })
    expect(result).not.toHaveProperty("quality")
    expect(result).not.toHaveProperty("security")
  })
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm exec vitest run test/Metrics.test.ts`. Expected: FAIL, `../scripts/metrics.js` cannot be resolved.

- [ ] **Step 3: Write** `scripts/metrics.ts`

```ts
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
    (found, key) => typeof found === "object" && found !== null ? (found as Record<string, unknown>)[key] : undefined,
    value
  )

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0

const testCounts = (report: unknown): Tests | undefined => {
  const passed = at(report, "numPassedTests")
  const failed = at(report, "numFailedTests")
  const pending = at(report, "numPendingTests")
  const todo = at(report, "numTodoTests")
  return isCount(passed) && isCount(failed) && isCount(pending) && isCount(todo)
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
  // A run with a failed test, or no known result, does not say what the suite covers.
  const coveragePct = tests?.failed === 0 ? lineCoverage(coverage) : undefined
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
```

- [ ] **Step 4: Bring it under the checks.** In `tsconfig.json` add `"scripts"` to `include`. Append to `.gitignore`:

```
# What .github/workflows/metrics.yml measures, when run by hand
reports/
/metrics.json
```

In `features.toml`, before the `tooling` feature:

```toml
[[feature]]
id = "metrics"
name = "metrics.json, measured on main for control-tower"
spec = "spec/metrics.md"
code = ["scripts/metrics.ts", "test/Metrics.test.ts"]
```

- [ ] **Step 5: Write** `spec/metrics.md`

```markdown
# metrics.json: what it does now

`scripts/metrics.ts` writes this repository's measurements in
[control-tower's format, version 1](https://github.com/jan-ru/control-tower/blob/main/docs/adr/0003-metrics-format-v1.md),
from the reports in one directory. Present tense, rewritten in place when the behaviour changes.

## The file

- With every report there, it holds the tests (pending and todo as skipped), line coverage to one decimal, type and
  lint errors, pnpm's advisories (`moderate` as `medium`), the secrets found and the gates.
  `test/Metrics.test.ts::metrics::writes every figure when every report is there`
- What was not measured is left out, never 0: with no reports the file only says what was measured and when.
  `test/Metrics.test.ts::metrics::leaves out every figure when nothing was measured`
- A malformed report, or a coverage report with no lines, is not measured.
  `test/Metrics.test.ts::metrics::leaves out the figure of a malformed report`
- Coverage is left out when a test failed or the tests did not report.
  `test/Metrics.test.ts::metrics::leaves out the coverage of a run with a failed test, or without a test report`
- Type and lint errors are 0 when their step passed. Otherwise the count is not known and is left out; the gate says
  it did not pass.
  `test/Metrics.test.ts::metrics::leaves out the type and lint errors of a step that did not pass, and records the gate`
- On a pull request the ref is its head branch, and the commit stays the one measured.
  `test/Metrics.test.ts::metrics::names a pull request's head branch as the ref, and keeps the measured commit`
- Without the repository, commit or ref there is no file.
  `test/Metrics.test.ts::metrics::refuses to write a file that does not say what it measured`

## The command

- `node scripts/metrics.ts REPORTS` reads `vitest.json`, `coverage/coverage-summary.json` and `pnpm-audit.json` in
  that directory and prints the file. `test/Metrics.test.ts::the command::reads the reports directory and prints the file`
- A report that is empty or not JSON is not measured, and the file is still written.
  `test/Metrics.test.ts::the command::leaves out a report that is empty or not JSON, and still writes the file`
- `--gate NAME=OUTCOME` passes only on `success`.
  `test/Metrics.test.ts::the arguments::takes a gate as NAME=OUTCOME, passed only on success`
- `--secrets-found` is a count; empty is not measured.
  `test/Metrics.test.ts::the arguments::takes the secrets found as a count, empty as not measured`
```

Add to the table in `spec/README.md`:

```markdown
| [metrics.json, for control-tower](metrics.md) | `scripts/metrics.ts`, `.github/workflows/metrics.yml` |
```

- [ ] **Step 6: Verify.** Run `pnpm check`: expected to pass, the 11 new tests included. Run
  `python3 /private/tmp/claude-501/s/481792548298/scratchpad/features.py --root .` after `git add -A`: expected no errors.

- [ ] **Step 7: Commit** as `metrics: write metrics.json from the reports (#33)`.

### Task 2: Coverage and the workflow

**Files:**
- Create: `.github/workflows/metrics.yml`
- Modify: `package.json`, `pnpm-lock.yaml`, `vitest.config.ts`, `test/Metrics.test.ts`, `spec/metrics.md`,
  `features.toml`, `README.md` (the CI paragraph in *Commands*)

**Interfaces:**
- Consumes: Task 1's command, its three report paths, and the gate names `typecheck` and `lint`.

- [ ] **Step 1: Write the failing test.** Add `readFileSync` to the `node:fs` import in `test/Metrics.test.ts`, and append:

```ts
describe("the workflow", () => {
  const workflow = readFileSync(new URL("../.github/workflows/metrics.yml", import.meta.url), "utf8")
  /** The steps, each as its text, in order. */
  const steps = workflow.split(/^ {6}- /m).slice(1)
  const step = (text: string): string => steps.find((s) => s.includes(text)) ?? ""

  it("writes the file whatever the checks' outcomes, and passes each on as a gate", () => {
    for (const name of ["typecheck", "lint", "deps", "tests", "build"]) {
      expect(step(`id: ${name}\n`)).toContain("continue-on-error: true")
      expect(step("scripts/metrics.ts")).toContain(`--gate "${name}=$`)
      expect(step("scripts/metrics.ts")).toContain(`\${{ steps.${name}.outcome }}`)
    }
  })

  it("counts the secrets straight after the checkout, before a step writes into the tree", () => {
    expect(steps[0]).toContain("actions/checkout@")
    expect(steps[1]).toContain("jan-ru/.github/actions/gitleaks@")
    expect(steps[1]).toContain("continue-on-error: true")
    expect(step("scripts/metrics.ts")).toContain("steps.secrets.outputs.count")
  })

  it("checks the file against control-tower's schema, then uploads it as metrics, only from a push to main", () => {
    const check = steps.findIndex((s) => s.includes("schema/metrics.v1.schema.json"))
    const upload = steps.findIndex((s) => s.includes("actions/upload-artifact@"))
    expect(check).toBeGreaterThan(0)
    expect(steps[check]).not.toContain("continue-on-error")
    expect(upload).toBeGreaterThan(check)
    expect(steps[upload]).toContain("if: github.event_name == 'push' && github.ref == 'refs/heads/main'")
    expect(steps[upload]).toContain("name: metrics\n")
    expect(steps[upload]).toContain("path: metrics.json\n")
  })
})
```

- [ ] **Step 2: Run it and see it fail.** `pnpm exec vitest run test/Metrics.test.ts`. Expected: FAIL, ENOENT on `metrics.yml`.

- [ ] **Step 3: Add coverage.** Run `pnpm add -D --save-exact @vitest/coverage-v8@5.1.2`. In `vitest.config.ts` replace the
  `test` line with:

```ts
  test: {
    include: ["test/**/*.test.ts", "web/**/*.test.ts"],
    // Off unless asked for (--coverage.enabled, as metrics.yml does). Every source file counts, loaded by a test or not.
    coverage: {
      provider: "v8",
      include: ["{src,web,worker}/**/*.ts"],
      // Tests are not what is covered, and worker/register.ts is generated text.
      exclude: ["**/*.test.ts", "**/*.d.ts", "worker/register.ts"]
    }
  }
```

- [ ] **Step 4: Write** `.github/workflows/metrics.yml`

```yaml
name: Metrics

# This repository's metrics.json (jan-ru/control-tower ADR-0003), which control-tower's collector takes from the newest
# `metrics` artifact of a run on main. scripts/metrics.ts writes it; spec/metrics.md says what it holds.
#
# Measured, not a gate: each check may fail, its outcome goes into `gates`, and the file is still written. The required
# check stays ci.yml's `check`. A pull request builds and checks the file without uploading it.
on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  metrics:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      # The secrets in the tracked files, before any step writes into the tree. A failed scan leaves the count empty,
      # which is not measured.
      - id: secrets
        continue-on-error: true
        uses: jan-ru/.github/actions/gitleaks@41584c334569a7e2c48df83759dee2fa9ae60a12 # 2026.12.08
        with:
          scan: tree
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 24
      - run: corepack enable
      - run: pnpm install --frozen-lockfile
      - run: mkdir -p reports
      - id: typecheck
        continue-on-error: true
        run: pnpm typecheck
      - id: lint
        continue-on-error: true
        run: pnpm lint
      - id: deps
        continue-on-error: true
        run: pnpm deps
      - id: tests
        continue-on-error: true
        run: >-
          pnpm exec vitest run --reporter=default --reporter=json --outputFile.json=reports/vitest.json
          --coverage.enabled --coverage.reporter=json-summary --coverage.reportsDirectory=reports/coverage
      - id: build
        continue-on-error: true
        run: pnpm build
      # Exits 1 when it finds an advisory: the count is the measurement. ci.yml's audit is the gate.
      - run: pnpm audit --json > reports/pnpm-audit.json || true
      - name: Write metrics.json
        env:
          TYPECHECK: ${{ steps.typecheck.outcome }}
          LINT: ${{ steps.lint.outcome }}
          DEPS: ${{ steps.deps.outcome }}
          TESTS: ${{ steps.tests.outcome }}
          BUILD: ${{ steps.build.outcome }}
          SECRETS_FOUND: ${{ steps.secrets.outputs.count }}
        run: |
          node scripts/metrics.ts reports --gate "typecheck=$TYPECHECK" --gate "lint=$LINT" --gate "deps=$DEPS" \
            --gate "tests=$TESTS" --gate "build=$BUILD" --secrets-found "$SECRETS_FOUND" > metrics.json
          cat metrics.json
      # The schema at a fixed commit of control-tower, so a change there reaches this check by a change here.
      - name: Check it against control-tower's schema
        run: >-
          pipx run check-jsonschema==0.40.0 --schemafile
          https://raw.githubusercontent.com/jan-ru/control-tower/0c6c3cad47369c4e03415db82b466d2bb74c5801/schema/metrics.v1.schema.json
          metrics.json
      - if: github.event_name == 'push' && github.ref == 'refs/heads/main'
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: metrics
          path: metrics.json
          retention-days: 90
          if-no-files-found: error
```

- [ ] **Step 5: Document.** Add `".github/workflows/metrics.yml"` to the `metrics` feature's `code`. Append to `spec/metrics.md`:

```markdown
## The run (`.github/workflows/metrics.yml`)

- Typecheck, lint, deps, tests and build may each fail: the file is still written, with each outcome as a gate.
  `test/Metrics.test.ts::the workflow::writes the file whatever the checks' outcomes, and passes each on as a gate`
- The shared gitleaks action counts the secrets in the tracked files, straight after the checkout.
  `test/Metrics.test.ts::the workflow::counts the secrets straight after the checkout, before a step writes into the tree`
- The file is checked against control-tower's schema at a fixed commit, and uploaded as the artifact `metrics` only
  from a push to `main`.
  `test/Metrics.test.ts::the workflow::checks the file against control-tower's schema, then uploads it as metrics, only from a push to main`
- Line coverage is over every `.ts` file in `src/`, `web/` and `worker/`, without the tests and the generated
  `worker/register.ts` (`vitest.config.ts`). `untested`

## Known gaps

The artifact expires after 90 days: with no push to `main` for that long, control-tower shows "nothing published".
```

  `untested` statements are counted: set `untested = 1` on the `metrics` feature in `features.toml`, and if the checker
  refuses that key's place, follow its message. Add to `README.md`, after the paragraph starting "CI audits the dependencies":

```markdown
Every push to `main` also publishes `metrics.json` (tests, line coverage, type and lint errors,
advisories, secrets found, and whether each check passed) as the workflow artifact `metrics`, which
jan-ru/control-tower collects: [spec/metrics.md](spec/metrics.md).
```

- [ ] **Step 6: Verify.** `pnpm check` and `pnpm build` pass; the features check reports no errors after `git add -A`.
  Then measure for real, as the workflow does:

```bash
mkdir -p reports
pnpm exec vitest run --reporter=json --outputFile.json=reports/vitest.json --coverage.enabled \
  --coverage.reporter=json-summary --coverage.reportsDirectory=reports/coverage
pnpm audit --json > reports/pnpm-audit.json || true
GITHUB_REPOSITORY=jan-ru/a-bos-effect GITHUB_SHA=$(git rev-parse HEAD) GITHUB_REF=refs/heads/main \
  node scripts/metrics.ts reports --gate typecheck=success --gate lint=success --secrets-found 0 > metrics.json
uvx check-jsonschema@0.40.0 --schemafile https://raw.githubusercontent.com/jan-ru/control-tower/0c6c3cad47369c4e03415db82b466d2bb74c5801/schema/metrics.v1.schema.json metrics.json
cat metrics.json
```

  Expected: `ok -- validation done`, with tests, coverage and advisories present. Report the figures.

- [ ] **Step 7: Commit** as `ci: publish metrics.json from main (#33)`.

## After the tasks (controller)

Remove `docs/designs/33-metrics.md` and this plan in the last commit, push, open the pull request with `Closes #33`,
move the issue to In review, and check the workflow's run on the pull request. The owner merges.
