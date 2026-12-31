/** Chrome extensions: installing, pinning, their popups and their logs. */
import { type ExtensionLog, ExtensionLogLevel } from "@bark/control"
import { TabId } from "@bark/protocol"
import { Console, Effect, Option, Schedule } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { bark, run, print } from "./shared.ts"

/** An extension's log entry as a line: when, how bad, where it ran, what it said, and which script said it. */
const logLine = (entry: ExtensionLog) => {
	const time = new Date(entry.time).toTimeString().slice(0, 8)
	const millis = String(entry.time % 1000).padStart(3, "0")
	return `${time}.${millis} ${entry.level.padEnd(7)} ${entry.context.padEnd(14)} ${entry.message}  (${entry.source}:${entry.line})`
}

export const extensionCommands = {
	extension_install: Command.make("install-extension", { id: Argument.String("id") }, ({ id }) =>
		run((client) => client("extension_install", { id })),
	).pipe(Command.withDescription("Install from the Chrome Web Store (asks the user)")),

	extension_uninstall: Command.make("uninstall-extension", { id: Argument.String("id") }, ({ id }) =>
		run((client) => client("extension_uninstall", { id })),
	).pipe(Command.withDescription("Uninstall an extension (asks the user)")),

	extension_pin: Command.make(
		"pin-extension",
		{ id: Argument.String("id"), off: Flag.Boolean("off").pipe(Flag.withDefault(false)) },
		({ id, off }) => run((client) => client("extension_pin", { id, pinned: !off })),
	).pipe(Command.withDescription("Show the extension's button in the address bar (--off to hide)")),

	extension_popup: Command.make("popup", { id: Argument.String("id") }, ({ id }) =>
		run((client) => client("extension_popup", { id })).pipe(
			Effect.flatMap((popup) =>
				print(
					popup,
					() =>
						`${popup.name} — ${popup.url}\npopup ${popup.tab}: pass --tab ${popup.tab} to snapshot, click and the rest`,
				),
			),
		),
	).pipe(Command.withDescription("Open an extension's toolbar popup, as clicking its button does")),

	extension_popups: Command.make("popups", {}, () =>
		run((client) => client("extension_popups", {})).pipe(
			Effect.flatMap((popups) =>
				print(
					popups,
					() =>
						popups.map((each) => `${each.tab.padEnd(5)} ${each.name} — ${each.url}`).join("\n") ||
						"No extension popups are open",
				),
			),
		),
	).pipe(Command.withDescription("The extension popups that are open, with their ids")),

	extension_popup_close: Command.make(
		"close-popup",
		{ id: Argument.String("popup").pipe(Argument.withSchema(TabId)) },
		({ id }) => run((client) => client("extension_popup_close", { tab: id })),
	).pipe(Command.withDescription("Close an extension's popup")),

	extension_logs: Command.make(
		"extension-logs",
		{
			id: Argument.String("id"),
			level: Flag.Literals("level", ExtensionLogLevel.literals).pipe(
				Flag.withDescription("Only this level and worse"),
				Flag.optional,
			),
			follow: Flag.Boolean("follow").pipe(
				Flag.withAlias("f"),
				Flag.withDescription("Keep printing what it logs until stopped"),
				Flag.withDefault(false),
			),
		},
		({ id, level, follow }) =>
			run((client) =>
				Effect.gen(function* () {
					const root = yield* bark
					const read = (since: number) =>
						client("extension_logs", {
							id,
							since,
							level: Option.getOrElse(level, () => "debug" as const),
						})
					const entries = yield* read(0)
					if (!follow)
						return yield* print(
							entries,
							() =>
								entries.map(logLine).join("\n") ||
								`${id} has logged nothing in its pages or content scripts since Bark started`,
						)
					// Followed, each entry is a line of its own as it comes: JSON lines with --json.
					const show = (batch: ReadonlyArray<ExtensionLog>) =>
						Effect.forEach(batch, (entry) =>
							Console.log(root.json ? JSON.stringify(entry) : logLine(entry)),
						)
					// Bark has no stream of an extension's log: what is new is asked for every half second.
					let since = 0
					const shown = (batch: ReadonlyArray<ExtensionLog>) =>
						show(batch).pipe(
							Effect.tap(() =>
								Effect.sync(() => {
									since = batch.at(-1)?.seq ?? since
								}),
							),
						)
					yield* shown(entries)
					return yield* Effect.suspend(() => read(since)).pipe(
						Effect.flatMap(shown),
						// Each read half a second after the last, the first too.
						Effect.schedule(Schedule.spaced("500 millis")),
					)
				}),
			),
	).pipe(
		Command.withDescription(
			"What an extension logged since Bark started, in its pages and content scripts (-f to follow)",
		),
	),
}
