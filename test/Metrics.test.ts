import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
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
const vitest = { success: true, numPassedTests: 10, numFailedTests: 0, numPendingTests: 1, numTodoTests: 2 }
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
    const tests = { tests: { passed: 10, failed: 0, skipped: 3 } }
    for (const lines of [{ total: 0, covered: 0 }, { total: 300, covered: "200" }]) {
      expect(metrics({ ...nothing, vitest, coverage: { total: { lines } } }).quality).toEqual(tests)
    }
  })

  it("leaves out the coverage of a run with a failed test, or without a test report", () => {
    const failed = metrics({ ...nothing, vitest: { ...vitest, success: false, numFailedTests: 1 }, coverage })
    expect(failed.quality).toEqual({ tests: { passed: 10, failed: 1, skipped: 3 } })
    expect(metrics({ ...nothing, coverage }).quality).toBeUndefined()
  })

  it("leaves out the tests and coverage of a suite that did not run", () => {
    expect(metrics({ ...nothing, vitest: { ...vitest, success: false }, coverage }).quality).toBeUndefined()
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
    for (const name of ["GITHUB_REPOSITORY", "GITHUB_SHA", "GITHUB_REF"] as const) {
      expect(() => metrics({ ...nothing, env: { ...env, [name]: undefined } })).toThrow(name)
    }
    expect(() => metrics({ ...nothing, env: { ...env, GITHUB_REF: "refs/pull/7/merge" } })).toThrow(/GITHUB_HEAD_REF/)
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

/** Run the script over a reports directory holding these files, and parse what it prints; its warnings are kept off the test output. */
const run = (files: Readonly<Record<string, string>>, ...args: ReadonlyArray<string>) => {
  const reports = mkdtempSync(join(tmpdir(), "metrics-"))
  try {
    mkdirSync(join(reports, "coverage"))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(reports, name), text)
    const script = fileURLToPath(new URL("../scripts/metrics.ts", import.meta.url))
    const { status, stderr, stdout } = spawnSync(process.execPath, [script, reports, ...args], {
      encoding: "utf8",
      env: { ...process.env, ...env, GITHUB_HEAD_REF: "" }
    })
    expect({ status, stderr }).toMatchObject({ status: 0 })
    const file: unknown = JSON.parse(stdout)
    return { file, stderr }
  } finally {
    rmSync(reports, { recursive: true })
  }
}

describe("the command", () => {
  it("reads the reports directory and prints the file", () => {
    const files = {
      "vitest.json": JSON.stringify(vitest),
      "coverage/coverage-summary.json": JSON.stringify(coverage),
      "pnpm-audit.json": JSON.stringify(audit)
    }
    const { file, stderr } = run(files, "--gate", "tests=success", "--secrets-found", "2")
    expect(stderr).toBe("")
    expect(file).toMatchObject({
      repo: "example/repo",
      quality: { coverage_pct: 66.7, tests: { passed: 10 } },
      security: { vulnerabilities: { critical: 1 }, secrets_found: 2 },
      gates: [{ name: "tests", passed: true }]
    })
  })

  it("leaves out a report that is empty or not JSON, and still writes the file", () => {
    const { file: result, stderr } = run({ "vitest.json": "", "pnpm-audit.json": "not json" }, "--secrets-found", "")
    for (const name of ["vitest.json", "coverage-summary.json", "pnpm-audit.json"]) {
      expect(stderr).toMatch(new RegExp(`warning: not measured, .*${name}`))
    }
    expect(result).toMatchObject({ repo: "example/repo" })
    expect(result).not.toHaveProperty("quality")
    expect(result).not.toHaveProperty("security")
  })
})

describe("the workflow", () => {
  const workflow = readFileSync(new URL("../.github/workflows/metrics.yml", import.meta.url), "utf8")
  /** The steps, each as its text, in order. */
  const steps = workflow.split(/^ {6}- /m).slice(1)
  const step = (text: string): string => steps.find((s) => s.includes(text)) ?? ""

  it("writes the file whatever the checks' outcomes, and passes each on as a gate", () => {
    for (const name of ["typecheck", "lint", "deps", "tests", "build"]) {
      expect(step(`id: ${name}\n`)).toContain("continue-on-error: true")
      const variable = name.toUpperCase()
      expect(step("scripts/metrics.ts")).toContain(`${variable}: \${{ steps.${name}.outcome }}\n`)
      expect(step("scripts/metrics.ts")).toContain(`--gate "${name}=$${variable}"`)
    }
    // An advisory makes the audit exit 1, which must not stop the file.
    expect(step("pnpm audit --json").trimEnd()).toMatch(/\|\| true$/)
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
    expect(steps[check]).toMatch(/control-tower\/[0-9a-f]{40}\/schema\/metrics\.v1\.schema\.json/)
    expect(steps[check]).not.toContain("continue-on-error")
    expect(upload).toBeGreaterThan(check)
    expect(steps[upload]).toContain("if: github.event_name == 'push' && github.ref == 'refs/heads/main'")
    expect(steps[upload]).toContain("name: metrics\n")
    expect(steps[upload]).toContain("path: metrics.json\n")
  })
})
