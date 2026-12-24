# Design: publish metrics.json (#33)

Approved by the owner on 2026-12-24. Class: Architectural. No ADR: control-tower's ADR-0003 decides the format.

## Goal

A workflow on `main` uploads an artifact `metrics` holding `metrics.json`, valid against control-tower's
`schema/metrics.v1.schema.json`. control-tower's collector takes the newest unexpired artifact of that name whose run
was on `main`.

## Workflow: `.github/workflows/metrics.yml`

- On pull requests and pushes to `main`; uploads only on a push to `main`.
- Measures, does not gate: each measuring step may fail, its outcome is recorded under `gates`, and the file is still
  written. `ci.yml`'s `check` stays the required check, so this job is not called `check`.
- gitleaks (`scan: tree`) runs straight after the checkout, before anything writes into the tree.
- The file is validated against the schema at a pinned control-tower commit; an invalid file fails the job.
- Actions are pinned by commit.

## Script: `scripts/metrics.ts`

Node's standard library only, run by Node 24's type stripping. A pure `metrics(input)` and a thin command. A report
that is missing or malformed leaves its figure out: never 0, never null.

| Figure | Source |
|---|---|
| `quality.tests` | Vitest's JSON report; pending and todo are skipped |
| `quality.coverage_pct` | `@vitest/coverage-v8`'s json-summary over `src`, `web` and `worker`, without tests and the generated `worker/register.ts`; left out when a test failed |
| `quality.type_errors`, `quality.lint_errors` | 0 when the step passed, else left out: the count is not known |
| `security.vulnerabilities` | `pnpm audit --json`, scanner `pnpm-audit`; `moderate` is `medium` |
| `security.secrets_found` | the shared gitleaks action's count; empty is not measured |
| `gates` | the outcome of typecheck, lint, deps, tests, build |

On a pull request `GITHUB_REF` is `refs/pull/N/merge`, which the schema refuses; the head branch is named instead.

## New dev dependency

`@vitest/coverage-v8` 5.1.2, exactly the installed Vitest's version.

## Out of scope

Scorecard and Lighthouse. The stale comment in control-tower's `sources.toml` is a separate pull request there.

## Known gaps

- The upload is proven only after the merge: the artifact is then downloaded from `main`'s run and validated.
- Artifacts expire after 90 days; with no push for that long the view says "nothing published" again.
