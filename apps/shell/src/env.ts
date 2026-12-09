/**
 * What a launch is told through the environment, decoded in one place. Unset is the default; a value Bark
 * does not know is logged and read as unset (an empty one is unset, without a word), so a typo does not change what the browser does unseen.
 */
import { Effect, Option, Schema } from "effect"

/**
 * How the window shows (`BARK_WINDOW`): `background` opens it behind the current app without focus,
 * `hidden` never shows it. Both are for agents launched with `bark launch`; pages in a hidden window report
 * themselves hidden, so `background` is the default there.
 */
const WindowMode = Schema.Literals(["shown", "background", "hidden"])
export type WindowMode = typeof WindowMode.Type

/** Whether agents may drive the browser this launch (`BARK_CONTROL`), whatever Settings saved. */
const AgentControl = Schema.Literals(["0", "1"])

/** The value of `name` in `env` as one of `schema`'s literals; none when unset or unknown. */
const literalOf = <S extends Schema.Literals<ReadonlyArray<string>>>(
	schema: S,
	name: string,
	env: NodeJS.ProcessEnv,
): Effect.Effect<Option.Option<S["Type"]>> => {
	const value = env[name]
	// Launchers pass an empty value to mean unset (`bark launch` with a shown window, the bench).
	if (value === undefined || value === "") return Effect.succeedNone
	const decoded = Schema.decodeOption(schema)(value)
	return Option.isSome(decoded)
		? Effect.succeed(decoded)
		: Effect.logWarning(`${name} is not one of ${schema.literals.join(", ")}; it is ignored`).pipe(
				Effect.as(Option.none()),
			)
}

/** How the window shows; `shown` when `BARK_WINDOW` is unset or unknown. */
export const windowModeOf = (env: NodeJS.ProcessEnv): Effect.Effect<WindowMode> =>
	literalOf(WindowMode, "BARK_WINDOW", env).pipe(Effect.map(Option.getOrElse((): WindowMode => "shown")))

/** Whether `BARK_CONTROL` turns agent control on or off for this launch alone; none leaves it to Settings. */
export const agentControlOf = (env: NodeJS.ProcessEnv): Effect.Effect<Option.Option<boolean>> =>
	literalOf(AgentControl, "BARK_CONTROL", env).pipe(Effect.map(Option.map((value) => value === "1")))
