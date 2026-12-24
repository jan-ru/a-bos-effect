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
- Coverage is written only when the test report says the run succeeded; it is left out when a test failed or the tests
  did not report. `test/Metrics.test.ts::metrics::leaves out the coverage of a run with a failed test, or without a test report`
- A run that did not succeed and counts no failed test (a suite that did not run) gives neither tests nor coverage.
  `test/Metrics.test.ts::metrics::leaves out the tests and coverage of a suite that did not run`
- Type and lint errors are 0 when their step passed. Otherwise the count is not known and is left out; the gate says
  it did not pass.
  `test/Metrics.test.ts::metrics::leaves out the type and lint errors of a step that did not pass, and records the gate`
- On a pull request the ref is its head branch, and the commit stays the one measured.
  `test/Metrics.test.ts::metrics::names a pull request's head branch as the ref, and keeps the measured commit`
- Without the repository, commit or ref (on a pull request, its head branch) there is no file.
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

## The run (`.github/workflows/metrics.yml`)

- Typecheck, lint, deps, tests and build may each fail: the file is still written, with each outcome as a gate.
  `test/Metrics.test.ts::the workflow::writes the file whatever the checks' outcomes, and passes each on as a gate`
- The shared gitleaks action counts the secrets in the tracked files, straight after the checkout.
  `test/Metrics.test.ts::the workflow::counts the secrets straight after the checkout, before a step writes into the tree`
- The file is checked against control-tower's schema at a fixed commit, and uploaded as the artifact `metrics` only
  from a push to `main`.
  `test/Metrics.test.ts::the workflow::checks the file against control-tower's schema, then uploads it as metrics, only from a push to main`
- Line coverage is over every `.ts` file in `src/`, `web/` and `worker/`, without the tests, the declaration files
  (`*.d.ts`) and the generated `worker/register.ts` (`vitest.config.ts`). `untested`

## Known gaps

The artifact expires after 90 days: with no push to `main` for that long, control-tower shows "nothing published".
