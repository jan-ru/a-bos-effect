/**
 * The failures a-bos expects, as tagged errors.
 *
 * Python raises `ConfigError` and `RecordRefusedError` (subclasses of `AppError`
 * with keyword context). Here each is a `Schema.TaggedError`: the `_tag` lets a
 * caller match it with `Effect.catchTag`, and the error type shows in the
 * signature of every effect that can fail with it.
 */
import { Schema } from "effect"

/** The policy register cannot be read or does not have the expected shape. */
export class ConfigError extends Schema.TaggedError<ConfigError>()("ConfigError", {
  message: Schema.String,
  path: Schema.String
}) {}

/**
 * A request the register or the store refuses: fix the input and run again.
 * Exit 4, the CLI contract's input error (ADR-077 §2).
 */
export class RecordRefused extends Schema.TaggedError<RecordRefused>()("RecordRefused", {
  message: Schema.String,
  control: Schema.optionalKey(Schema.String),
  indicator: Schema.optionalKey(Schema.String),
  period: Schema.optionalKey(Schema.String)
}) {}
