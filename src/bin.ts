#!/usr/bin/env node
/**
 * The `abos` executable: `Cli.main` on the process's arguments, with Node's
 * services, the environment as configuration, and the code it returns as the
 * exit code. Python's `[project.scripts] abos = "abos.cli:main"`.
 */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect } from "effect"
import { main } from "./Cli.js"

main(process.argv.slice(2)).pipe(
  Effect.flatMap((code) => Effect.sync(() => (process.exitCode = code))),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain
)
