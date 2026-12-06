/**
 * The `abos` command (ADR-118). Port of `a-bos/src/abos/cli.py`.
 *
 * `abos controls record`, `abos assessments record|correct` and `abos indicators
 * resolve|correct` are write commands (ADR-077): each prints one line naming the
 * row it wrote.
 *
 * `abos controls status` is a read command with `--format text|json`. Its answer
 * is "no", exit 3 with the full report kept in the envelope (ADR-077 §3 point 2),
 * when a KCI is breached or recorded evidence is missing or changed. An
 * incomplete KCI is not a "no": it is reported, and the exit is 0. `status` has
 * its own boundary, so that under `--format json` a failure is still exactly
 * one envelope on stdout.
 *
 * The client's directory is the control's entity under the data root
 * (`$FT_DATA_DIR/telco/controls/`), so the register, not a flag, says whose store
 * a control's evaluation goes in.
 *
 * **How it differs from Python.**
 *
 * - The commands are `effect/cli` `Command`s. `main` runs them and is the one
 *   boundary: it turns every failure into an exit code (ADR-077 §2) and returns
 *   it, rather than raising `SystemExit`. `bin.ts` sets the process's exit code.
 * - What Python reads from the process, this port reads from Effect services, so
 *   a test provides them instead of monkeypatching: settings from the
 *   `ConfigProvider` (`FT_DATA_DIR`, and `ABOS_REGISTER` for the register), the
 *   time from the `Clock`, stdout and stderr from the `Console`.
 * - `FT_DATA_DIR` is required: Python's fallback, a `finance-data` directory
 *   beside the finance-tools checkout, has no counterpart here.
 * - `abos controls report`, the PDF, is out of scope (see the README).
 */
import { Cause, Console, Data, DateTime, Effect, Layer, Logger, Option, Path } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import * as Assessments from "./Assessments.js"
import { ConfigError, RecordRefused, StorageError } from "./Errors.js"
import * as Records from "./Records.js"
import * as Register from "./Register.js"
import * as Resolutions from "./Resolutions.js"
import * as Server from "./Server.js"
import { dataRoot, loadRegister, today } from "./Settings.js"
import * as Status from "./Status.js"
import * as Store from "./Store.js"
import * as View from "./View.js"
import { type IsoDate, isIsoDate } from "./Workdays.js"

// --- The CLI output contract (ADR-077), as finance-tools' `errors` package has it. ---

/** The exit codes every finance-tools CLI shares (ADR-077 §2). */
export const ExitCode = {
  /** The command ran and the answer is yes. */
  SUCCESS: 0,
  /** A bug: anything no other code describes. */
  UNEXPECTED_ERROR: 1,
  /** The command line is wrong. */
  USAGE_ERROR: 2,
  /** The command ran and the answer is no: a check failed. */
  CHECKS_FAILED: 3,
  /** The input could not be used: fix it and run again. */
  INPUT_ERROR: 4,
  /** The configuration is wrong. */
  CONFIG_ERROR: 7
} as const

/** Raised when an envelope field changes meaning or disappears (ADR-077 §3 point 7). */
export const ENVELOPE_VERSION = 1

interface ErrorBody {
  readonly code: string
  readonly message: string
  readonly hint: string | null
}

/** The envelope a read command's `--format json` prints, success or failure (ADR-077 §3). */
const build = (ok: boolean, data: View.Json, error: ErrorBody | null) => ({
  version: ENVELOPE_VERSION,
  ok,
  data,
  total: null,
  truncated: false,
  next_offset: null,
  warnings: [],
  error
})

export const envelope = (data: View.Json) => build(true, data, null)

/** A failed answer: an exit-3 "no" keeps its `data`; a real error has none. */
export const errorEnvelope = (code: string, message: string, data: View.Json = null) =>
  build(false, data, { code, message, hint: null })

/** Python's `json.dumps(answer, indent=2)`. */
const dumps = (answer: unknown): string => JSON.stringify(answer, null, 2)

/** How a failure ends the command: its exit code, and its `error.code` and message for the envelope. */
interface Outcome {
  readonly exit: number
  readonly code: string
  readonly message: string
}

/**
 * The outcome of an expected failure, or `undefined` for anything else (a bug).
 *
 * The codes are Python's: `RecordRefusedError` is an `AppError` with no code of
 * its own, so its envelope code is `app_error`. Only the message leaves the
 * process, never the error's fields: they can hold paths (R-OC-6).
 */
const expected = (error: unknown): Outcome | undefined => {
  if (error instanceof RecordRefused) return { exit: ExitCode.INPUT_ERROR, code: "app_error", message: error.message }
  if (error instanceof ConfigError) return { exit: ExitCode.CONFIG_ERROR, code: "config_error", message: error.message }
  if (error instanceof StorageError) return { exit: ExitCode.CONFIG_ERROR, code: "storage_error", message: error.message }
  return undefined
}

/** The name an unexpected failure is reported by: its type, never its text, which is unvetted. */
const typeName = (error: unknown): string => {
  if (error instanceof Error) return error.name
  if (typeof error === "object" && error !== null && "_tag" in error && typeof error._tag === "string") return error._tag
  return typeof error
}

/** The failure in `cause`, or its defect: whichever ended the command. */
const reason = (cause: Cause.Cause<unknown>): unknown =>
  Option.getOrElse(Cause.findErrorOption(cause), () => Cause.squash(cause))

/**
 * A failure already reported in full, with the code to exit with: the status
 * command's "no", and anything its own JSON boundary turned into an envelope.
 */
class Reported extends Data.TaggedError("Reported")<{ readonly exit: number }> {}

// --- Settings: see `Settings.ts`, shared with the HTTP server. ---

export { DEFAULT_REGISTER } from "./Settings.js"

/** The `controls/` directory of `entity`'s client under the data root. */
const controlsDirectoryOf = (entity: string) =>
  Effect.gen(function*() {
    const path = yield* Path.Path
    return Store.controlsDirectory(path.join(yield* dataRoot, Register.clientDirectory(entity)))
  })

/** A `YYYY-MM-DD` flag: anything else is a usage error. */
const dateFlag = (name: string) =>
  Flag.String(name).pipe(Flag.filter(isIsoDate, (value) => `expected a date (YYYY-MM-DD), got ${value}`))

// --- abos controls record ---

const record = Command.make("record", {
  control: Argument.String("control").pipe(Argument.withDescription("The [[control]] id in the register.")),
  period: Argument.String("period").pipe(
    Argument.withDescription("What the run checked: 2026-10, 2026-Q3, 2026, or a triggered run's name.")
  ),
  dueOn: dateFlag("due-on").pipe(Flag.withDescription("The run date.")),
  evaluatedOn: dateFlag("evaluated-on").pipe(Flag.withDescription("The date the check was performed.")),
  result: Flag.Literals("result", ["pass", "fail"] as const).pipe(Flag.withDescription("pass or fail.")),
  evidence: Flag.String("evidence").pipe(
    Flag.withDescription("The screenprint, under the client's controls/evidence/.")
  ),
  performedBy: Flag.String("performed-by").pipe(
    Flag.withDescription("The role that performed the check, e.g. software-agent.")
  ),
  accessBy: Flag.String("access-by").pipe(
    Flag.withDescription("The role that gave access, e.g. managing-director."),
    Flag.optional
  ),
  note: Flag.String("note").pipe(Flag.withDescription("A remark for the reader of the evaluation."), Flag.optional),
  supersedes: Flag.Int("supersedes").pipe(Flag.withDescription("The row id this evaluation corrects."), Flag.optional)
}, (args) =>
  Effect.gen(function*() {
    const path = yield* Path.Path
    const found = yield* Register.find(yield* loadRegister, args.control)
    yield* Register.checkPeriod(found, args.period)
    const controlsDir = yield* controlsDirectoryOf(found.entity)
    const recordedAt = yield* DateTime.now
    const row = yield* Effect.gen(function*() {
      const reference = yield* Store.evidenceReference(controlsDir, args.evidence)
      const sha256 = yield* Store.sha256File(path.join(controlsDir, ...reference.split("/"))).pipe(
        Effect.mapError((cause) => new StorageError({ message: "the evidence cannot be read", cause }))
      )
      return yield* Store.append({
        entity: found.entity,
        control: args.control,
        period: args.period,
        dueOn: args.dueOn,
        evaluatedOn: args.evaluatedOn,
        result: args.result,
        evidencePath: reference,
        evidenceSha256: sha256,
        performedBy: args.performedBy,
        ...Option.match(args.accessBy, { onNone: () => ({}), onSome: (accessBy) => ({ accessBy }) }),
        ...Option.match(args.note, { onNone: () => ({}), onSome: (note) => ({ note }) }),
        ...Option.match(args.supersedes, { onNone: () => ({}), onSome: (supersedes) => ({ supersedes }) })
      }, recordedAt)
    }).pipe(Effect.provide(Store.connect(controlsDir)))
    yield* Console.log(`recorded evaluation ${row}: ${args.control} ${args.period} ${args.result}`)
  })).pipe(Command.withDescription("Append one ControlEvaluated row to the control's client store."))

// --- abos controls status ---

/** Print the snapshot, and whether it is a "no". */
const answer = (reports: ReadonlyArray<Status.EntityReport>, asOf: IsoDate, asJson: boolean) =>
  Effect.gen(function*() {
    const failed = reports.some(Status.failed)
    if (!asJson) {
      yield* Console.log(View.asText(reports, asOf))
    } else {
      const data = View.asData(reports, asOf)
      yield* Console.log(dumps(
        failed ? errorEnvelope("checks_failed", "a KCI is breached or recorded evidence does not hold", data) : envelope(data)
      ))
    }
    return failed
  })

/**
 * The status command's own boundary under `--format json`: a failure becomes
 * exactly one error envelope on stdout, and the command exits with its code.
 * Under `text` the failure goes on to `main`'s boundary.
 */
const jsonBoundary = <A, E, R>(asJson: boolean, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | Reported, R> =>
  asJson
    ? effect.pipe(Effect.catchCause((cause) =>
      Effect.gen(function*() {
        const error = reason(cause)
        const outcome = expected(error)
        if (outcome === undefined) {
          yield* Effect.logError("command_failed_unexpectedly", cause).pipe(
            Effect.annotateLogs({ command: "abos controls status", error_type: typeName(error) })
          )
          // Built directly: even an expected error's fields stay out; only the type name shows.
          yield* Console.log(dumps(errorEnvelope("unexpected_error", typeName(error))))
          return yield* new Reported({ exit: ExitCode.UNEXPECTED_ERROR })
        }
        yield* Console.log(dumps(errorEnvelope(outcome.code, outcome.message)))
        return yield* new Reported({ exit: outcome.exit })
      })
    ))
    : effect

const status = Command.make("status", {
  asOf: dateFlag("as-of").pipe(
    Flag.withDescription("The snapshot's date: only what was recorded by then counts. Today in Amsterdam when omitted."),
    Flag.optional
  ),
  format: Flag.Literals("format", ["text", "json"] as const).pipe(
    Flag.withDescription("text for a person, json for the ADR-077 envelope."),
    Flag.withDefault("text" as const)
  )
}, (args) =>
  Effect.gen(function*() {
    const asJson = args.format === "json"
    const failed = yield* jsonBoundary(
      asJson,
      Effect.gen(function*() {
        const day = Option.isSome(args.asOf) ? args.asOf.value : yield* today
        const reports = yield* Status.report(yield* loadRegister, day).pipe(Effect.provide(Records.files(dataRoot)))
        return yield* answer(reports, day, asJson)
      })
    )
    if (failed) return yield* new Reported({ exit: ExitCode.CHECKS_FAILED })
  })).pipe(
    Command.withDescription("Report a snapshot: each run by year, whether it was evaluated in time, and each KCI.")
  )

// --- abos assessments record|correct ---

/** The assessment-triggered control `controlId`, and its client's controls directory. */
const assessmentStore = (controlId: string) =>
  Effect.gen(function*() {
    const found = yield* Register.find(yield* loadRegister, controlId)
    if (!Option.contains(found.trigger, Register.ASSESSMENT_TRIGGER)) {
      return yield* new RecordRefused({ message: "the control is not scheduled by assessments", control: controlId })
    }
    return [found, yield* controlsDirectoryOf(found.entity)] as const
  })

const paymentCheck = Argument.String("control").pipe(
  Argument.withDescription("The payment check the assessment schedules, e.g. telco.tax-payment-check.vpb.")
)

const recordAssessment = Command.make("record", {
  control: paymentCheck,
  assessment: Argument.String("assessment").pipe(Argument.withDescription("The number on the assessment.")),
  dueOn: dateFlag("due-on").pipe(
    Flag.withDescription("A payment due date; repeat for each instalment, first to last."),
    Flag.atLeast(1)
  ),
  receivedOn: dateFlag("received-on").pipe(Flag.withDescription("The date the assessment was received."))
}, (args) =>
  Effect.gen(function*() {
    const [found, controlsDir] = yield* assessmentStore(args.control)
    const rows = yield* Assessments.record({
      entity: found.entity,
      control: args.control,
      assessment: args.assessment,
      dueDates: args.dueOn,
      receivedOn: args.receivedOn,
      recordedAt: yield* DateTime.now
    }).pipe(Effect.provide(Assessments.connect(controlsDir)))
    yield* Console.log(
      `recorded ${rows.length} due date(s) of assessment ${args.assessment}: rows ${rows[0]}-${rows[rows.length - 1]}`
    )
  })).pipe(
    Command.withDescription(
      "Record an assessment's payment due dates, one per instalment, in order: pass --due-on once per instalment."
    )
  )

const correctAssessment = Command.make("correct", {
  control: paymentCheck,
  row: Argument.Int("row").pipe(Argument.withDescription("The row id of the due date being corrected.")),
  dueOn: dateFlag("due-on").pipe(Flag.withDescription("The corrected payment due date."))
}, (args) =>
  Effect.gen(function*() {
    const [, controlsDir] = yield* assessmentStore(args.control)
    const row = yield* Assessments.correct({ supersedes: args.row, dueOn: args.dueOn, recordedAt: yield* DateTime.now })
      .pipe(Effect.provide(Assessments.connect(controlsDir)))
    yield* Console.log(`recorded due date ${row}, correcting row ${args.row}`)
  })).pipe(Command.withDescription("Record a corrected due date for the instalment of an earlier row."))

// --- abos indicators resolve|correct ---

/**
 * The breach of `control` in `period` under `indicator` today, if it may be resolved.
 *
 * Fails with `RecordRefused` if the indicator does not watch the control, the run
 * is not a breach today, or it is still missing (ADR-119 §4 (a), R-IND-8).
 */
const breachToResolve = (register: Register.Register, indicator: Register.Indicator, control: string, period: string) =>
  Effect.gen(function*() {
    if (!indicator.controls.includes(control)) {
      return yield* new RecordRefused({ message: "the indicator does not watch that control", indicator: indicator.id, control })
    }
    const report = yield* Status.entityReport(indicator.entity, register, yield* today).pipe(
      Effect.provide(Records.files(dataRoot))
    )
    const verdict = report.indicators.find((i) => i.id === indicator.id)
    const found = verdict?.breaches.find((b) => b.control === control && b.period === period)
    if (found === undefined) {
      return yield* new RecordRefused({ message: "that run is not a breach today: it is on time, or not yet due", control, period })
    }
    if (found.state === "missing") {
      return yield* new RecordRefused({ message: "that run is still missing: record its evaluation first, even late", control, period })
    }
    return found
  })

/** The role that resolves `indicator`'s breaches, and its client's controls directory. */
const resolutionStore = (indicator: Register.Indicator) =>
  Effect.gen(function*() {
    if (Option.isNone(indicator.escalateTo)) {
      return yield* new RecordRefused({ message: "the indicator names no escalate_to role", indicator: indicator.id })
    }
    return [indicator.escalateTo.value, yield* controlsDirectoryOf(indicator.entity)] as const
  })

const indicatorId = Argument.String("indicator").pipe(
  Argument.withDescription("The [[indicator]] id, e.g. telco.tax-checks-on-time.")
)

const resolve = Command.make("resolve", {
  indicator: indicatorId,
  control: Argument.String("control").pipe(Argument.withDescription("The watched control whose run was late.")),
  period: Argument.String("period").pipe(Argument.withDescription("The run's period, e.g. 2026-11 or 2026-Q4.")),
  note: Flag.String("note").pipe(Flag.withDescription("What was done about the breach."))
}, (args) =>
  Effect.gen(function*() {
    const register = yield* loadRegister
    const found = yield* Register.findIndicator(register, args.indicator)
    const [role, controlsDir] = yield* resolutionStore(found)
    yield* breachToResolve(register, found, args.control, args.period)
    const row = yield* Resolutions.record({
      entity: found.entity,
      indicator: args.indicator,
      control: args.control,
      period: args.period,
      resolvedBy: role,
      note: args.note,
      recordedAt: yield* DateTime.now
    }).pipe(Effect.provide(Resolutions.connect(controlsDir)))
    yield* Console.log(`recorded resolution ${row}: ${args.control} ${args.period} under ${args.indicator}`)
  })).pipe(
    Command.withDescription(
      "Record that a late run's breach was dealt with, ending it from now on (ADR-119 §4). A missing run is recorded first."
    )
  )

const correctResolution = Command.make("correct", {
  indicator: indicatorId,
  row: Argument.Int("row").pipe(Argument.withDescription("The row id of the resolution being corrected.")),
  note: Flag.String("note").pipe(Flag.withDescription("The corrected note."))
}, (args) =>
  Effect.gen(function*() {
    const found = yield* Register.findIndicator(yield* loadRegister, args.indicator)
    const [, controlsDir] = yield* resolutionStore(found)
    const row = yield* Resolutions.correct({
      indicator: args.indicator,
      supersedes: args.row,
      note: args.note,
      recordedAt: yield* DateTime.now
    }).pipe(Effect.provide(Resolutions.connect(controlsDir)))
    yield* Console.log(`recorded resolution ${row}, correcting row ${args.row}`)
  })).pipe(Command.withDescription("Record a corrected note for an earlier resolution; the breach stays resolved."))

// --- abos serve ---

/** The hosts that keep the server on this machine. */
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"])

const serve = Command.make("serve", {
  host: Flag.String("host").pipe(
    Flag.withDescription("The address to listen on. The default keeps the client data on this machine."),
    Flag.withDefault(Server.DEFAULT_HOST)
  ),
  port: Flag.Int("port").pipe(
    Flag.withDescription("The port to listen on."),
    Flag.filter((port) => port >= 0 && port <= 65_535, (port) => `expected a port (0-65535), got ${port}`),
    Flag.withDefault(Server.DEFAULT_PORT)
  )
}, ({ host, port }) =>
  Effect.gen(function*() {
    if (!LOOPBACK.has(host)) {
      yield* Effect.logWarning("serving_beyond_this_machine").pipe(Effect.annotateLogs({ host }))
    }
    return yield* Layer.launch(Server.layer({ host, port })).pipe(
      Effect.catchTag("ServeError", () => Effect.fail(new ConfigError({ message: `cannot listen on ${host}:${port}` })))
    )
  })).pipe(
    Command.withDescription("Serve the status snapshot over HTTP, for the dashboard: GET /api/status?as_of=YYYY-MM-DD.")
  )

// --- The command tree, and the one boundary. ---

const controls = Command.make("controls").pipe(
  Command.withDescription("Record and report control evaluations."),
  Command.withSubcommands([record, status])
)

const assessments = Command.make("assessments").pipe(
  Command.withDescription("Record the due dates on tax assessments (ADR-117 §4)."),
  Command.withSubcommands([recordAssessment, correctAssessment])
)

const indicators = Command.make("indicators").pipe(
  Command.withDescription("Resolve KCI breaches (ADR-119)."),
  Command.withSubcommands([resolve, correctResolution])
)

export const abos = Command.make("abos").pipe(
  Command.withDescription("a-bos governance: control evaluations (ADR-115, ADR-118)."),
  Command.withSubcommands([controls, assessments, indicators, serve])
)

/** The exit code for a failed command, having told the user in the contract's shape. */
const report = (cause: Cause.Cause<unknown>) =>
  Effect.gen(function*() {
    const error = reason(cause)
    if (error instanceof Reported) return error.exit
    // A parse error: effect/cli has printed the help; name what was wrong on stderr.
    if (Cause.hasFails(cause) && typeof error === "object" && error !== null && "_tag" in error) {
      if (error._tag === "ShowHelp" && "errors" in error && Array.isArray(error.errors)) {
        for (const e of error.errors) yield* Console.error(`error: ${String(e.message)}`)
        return error.errors.length > 0 ? ExitCode.USAGE_ERROR : ExitCode.SUCCESS
      }
    }
    const outcome = expected(error)
    if (outcome !== undefined) {
      yield* Effect.logWarning("command_refused").pipe(Effect.annotateLogs({ error_type: typeName(error) }))
      yield* Console.error(`error: ${outcome.message}`)
      return outcome.exit
    }
    // The ADR-077 boundary: a bug. The traceback goes to the log, only the type name to the user.
    yield* Effect.logError("command_failed_unexpectedly", cause).pipe(
      Effect.annotateLogs({ command: "abos", error_type: typeName(error) })
    )
    yield* Console.error(`error: unexpected ${typeName(error)}; see the log`)
    return ExitCode.UNEXPECTED_ERROR
  })

/**
 * Run `abos` with `argv` (the command line without the program name) and
 * return the exit code. Never fails: every failure is reported and becomes a code.
 * Logs go to stderr, so stdout holds only the answer.
 */
export const main = (argv: ReadonlyArray<string>) =>
  Command.runWith(abos, { version: "0.1.0", renderErrors: false })(argv).pipe(
    Effect.as(ExitCode.SUCCESS as number),
    Effect.catchCause(report),
    Effect.provideService(Logger.LogToStderr, true)
  )
