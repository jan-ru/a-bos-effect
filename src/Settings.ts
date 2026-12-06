/**
 * What every way into a-bos reads from outside: the client-data root, the
 * policy register, and today's date. Shared by the CLI and the HTTP server.
 *
 * Each is an Effect over a service, not a read of the process: the settings
 * come from the `ConfigProvider` (the environment, in `bin.ts`), the date from
 * the `Clock`, the register from the `FileSystem`. A test provides them.
 */
import { Config, DateTime, Effect } from "effect"
import { fileURLToPath } from "node:url"
import { ConfigError } from "./Errors.js"
import * as Register from "./Register.js"
import * as Store from "./Store.js"

/** The register this port ships: a copy of finance-tools' `a-bos/policies/register.toml`. */
export const DEFAULT_REGISTER = fileURLToPath(new URL("../fixtures/register.toml", import.meta.url))

/** The client-data root: `FT_DATA_DIR`. */
export const dataRoot = Config.String("FT_DATA_DIR").pipe(
  Effect.mapError(() => new ConfigError({ message: "FT_DATA_DIR is not set: point it at the client-data root" }))
)

/** The policy register, from `ABOS_REGISTER` or the copy this port ships. */
export const loadRegister = Config.String("ABOS_REGISTER").pipe(
  Config.withDefault(DEFAULT_REGISTER),
  Effect.mapError(() => new ConfigError({ message: "ABOS_REGISTER cannot be read" })),
  Effect.flatMap(Register.load)
)

/** Today in Amsterdam: a snapshot is as of today unless another date is asked (#2014). */
export const today = Effect.map(DateTime.now, Store.amsterdamDate)
