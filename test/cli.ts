/**
 * Run `abos` in-process, as Python's tests call `cli.main(argv)` under pytest's
 * capsys and monkeypatch: the command line in, the exit code and what it
 * printed out. What Python monkeypatches, a test provides: the settings, the
 * time (the test clock), and a FileSystem that fails.
 */
import { NodeServices } from "@effect/platform-node"
import { ConfigProvider, Console, Effect, FileSystem, Layer } from "effect"
import { TestClock } from "effect/testing"
import { inspect } from "node:util"
import * as Cli from "../src/Cli.js"

export interface Ran {
  readonly code: number
  /** Everything printed to stdout, each line ending in a newline, as Python's `print` writes it. */
  readonly out: string
  readonly err: string
}

export interface Setup {
  /** The environment: `FT_DATA_DIR`, `ABOS_REGISTER`. */
  readonly env?: Record<string, string>
  /** The time the command runs at, as an ISO timestamp; the test clock's start (1970) when omitted. */
  readonly now?: string
  /** Replace Node's FileSystem, to make it fail. */
  readonly fileSystem?: Layer.Layer<FileSystem.FileSystem>
}

/** One console line, as the real console prints its arguments: a log's annotations are an object. */
const join = (args: ReadonlyArray<unknown>) => args.map((a) => (typeof a === "string" ? a : inspect(a))).join(" ")
const drop = () => {}
/** The lines as printed: each ending in a newline. */
const text = (lines: ReadonlyArray<string>) => lines.map((l) => `${l}\n`).join("")

/** A Console that keeps what `log` and `error` print, and drops the rest. */
const capture = () => {
  const out: Array<string> = []
  const err: Array<string> = []
  const console: Console.Console = {
    assert: drop,
    clear: drop,
    count: drop,
    countReset: drop,
    debug: drop,
    dir: drop,
    dirxml: drop,
    error: (...args) => void err.push(join(args)),
    group: drop,
    groupCollapsed: drop,
    groupEnd: drop,
    info: drop,
    log: (...args) => void out.push(join(args)),
    table: drop,
    time: drop,
    timeEnd: drop,
    timeLog: drop,
    trace: drop,
    warn: drop
  }
  return { console, read: () => ({ out: text(out), err: text(err) }) }
}

/** Run `abos argv` and return its exit code and output. */
export const abos = (argv: ReadonlyArray<string>, setup: Setup = {}) =>
  Effect.gen(function*() {
    if (setup.now !== undefined) yield* TestClock.setTime(Date.parse(setup.now))
    const { console, read } = capture()
    const code = yield* Cli.main(argv).pipe(
      Effect.provideService(Console.Console, console),
      // The test's FileSystem must shadow Node's, so the layers are provided one by one.
      // @effect-diagnostics-next-line multipleEffectProvide:off
      Effect.provide(setup.fileSystem ?? Layer.empty),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(setup.env ?? {}))),
      Effect.provide(NodeServices.layer)
    )
    return { code, ...read() } satisfies Ran
  })

/** Node's FileSystem, except that reading a file as text dies with an error naming a secret path. */
export const failingFileSystem: Layer.Layer<FileSystem.FileSystem> = Layer.effect(
  FileSystem.FileSystem,
  Effect.map(FileSystem.FileSystem, (fs) => ({
    ...fs,
    readFileString: () => Effect.die(new Error("secret path /x"))
  }))
).pipe(Layer.provide(NodeServices.layer))
