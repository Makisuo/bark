/** A page: reading it, and acting on its elements. */
import { diffSnapshots, nothingFound } from "@bark/control"
import { Console, Effect, FileSystem, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { resolve } from "node:path"
import { run, print, printStatus, printSnapshot, output, timeout, ref, optional } from "./shared.ts"

export const pageCommands = {
	snapshot: Command.make(
		"snapshot",
		{
			interactive: Flag.Boolean("interactive").pipe(
				Flag.withAlias("i"),
				Flag.withDescription("Only what can be acted on, as a flat list"),
				Flag.withDefault(false),
			),
			compact: Flag.Boolean("compact").pipe(
				Flag.withAlias("c"),
				Flag.withDescription("Drop unnamed structure"),
				Flag.withDefault(false),
			),
			depth: Flag.Int("depth").pipe(Flag.withAlias("d"), Flag.optional),
			ref: Flag.String("ref").pipe(Flag.withDescription("Only this element's subtree"), Flag.optional),
			urls: Flag.Boolean("urls").pipe(
				Flag.withAlias("u"),
				Flag.withDescription("Show link targets"),
				Flag.withDefault(false),
			),
			diff: Flag.String("diff").pipe(
				Flag.withDescription("Compare against a previous snapshot file and print only what changed"),
				Flag.optional,
			),
			output,
		},
		({ interactive, compact, depth, ref: subtree, urls, diff: diffFile, output: file }) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem
				const previous = Option.isSome(diffFile)
					? yield* fs.readFileString(diffFile.value)
					: undefined
				const snapshot = yield* run((client, tab) =>
					client("snapshot", {
						...tab,
						interactive,
						compact,
						urls,
						depth: optional(depth),
						ref: optional(subtree),
					}),
				)
				if (Option.isSome(file)) yield* fs.writeFileString(file.value, snapshot.snapshot)
				if (previous !== undefined) {
					const diff = diffSnapshots(previous, snapshot.snapshot)
					return yield* print({ ...snapshot, diff }, () => diff.text)
				}
				if (Option.isNone(file)) return yield* printSnapshot(snapshot)
				yield* Console.log(resolve(file.value))
			}),
	).pipe(Command.withDescription("The page's elements, with refs to act on")),

	find: Command.make("find", { text: Argument.String("text") }, ({ text }) =>
		run((client, tab) => client("find", { ...tab, text })).pipe(
			Effect.tap(printSnapshot),
			// Nothing found exits non-zero, as grep does.
			Effect.tap((found) =>
				Effect.sync(() => {
					if (found.snapshot === nothingFound(text)) process.exitCode = 1
				}),
			),
		),
	).pipe(Command.withDescription("Snapshot lines matching text or a /regex/")),

	text: Command.make("text", { ref: Argument.String("ref").pipe(Argument.optional) }, ({ ref: element }) =>
		run((client, tab) => client("text", { ...tab, ref: optional(element) })).pipe(
			Effect.flatMap((page) => print(page, () => page.text)),
		),
	).pipe(Command.withDescription("The page's visible text, or an element's")),

	click: Command.make(
		"click",
		{
			ref,
			right: Flag.Boolean("right").pipe(Flag.withDefault(false)),
			double: Flag.Boolean("double").pipe(Flag.withDefault(false)),
		},
		({ ref: element, right, double }) =>
			run((client, tab) =>
				client("click", { ...tab, ref: element, button: right ? "right" : "left", double }),
			).pipe(Effect.flatMap(printStatus)),
	).pipe(Command.withDescription("Click an element")),

	hover: Command.make("hover", { ref }, ({ ref: element }) =>
		run((client, tab) => client("hover", { ...tab, ref: element })).pipe(Effect.flatMap(printStatus)),
	).pipe(Command.withDescription("Move the pointer over an element")),

	fill: Command.make(
		"fill",
		{
			ref,
			text: Argument.String("text"),
			submit: Flag.Boolean("submit").pipe(
				Flag.withDescription("Press Enter after"),
				Flag.withDefault(false),
			),
		},
		({ ref: element, text, submit }) =>
			run((client, tab) => client("fill", { ...tab, ref: element, text, submit })).pipe(
				Effect.flatMap(printStatus),
			),
	).pipe(Command.withDescription("Replace a field's text")),

	fill_form: Command.make(
		"fill-form",
		{
			fields: Argument.String("field").pipe(
				Argument.withDescription(
					'ref=value: text, "true"/"false" for a checkbox or radio, an option',
				),
				Argument.variadic({ min: 1 }),
			),
		},
		({ fields }) =>
			run((client, tab) =>
				client("fill_form", {
					...tab,
					fields: fields.map((field) => {
						const at = field.indexOf("=")
						return at === -1
							? { ref: field, value: "" }
							: { ref: field.slice(0, at), value: field.slice(at + 1) }
					}),
				}),
			).pipe(Effect.flatMap(printStatus)),
	).pipe(Command.withDescription("Fill many fields at once: bark fill-form @e3=Ada @e5=true @e7=Large")),

	type: Command.make("type", { text: Argument.String("text") }, ({ text }) =>
		run((client, tab) => client("type", { ...tab, text })).pipe(Effect.flatMap(printStatus)),
	).pipe(Command.withDescription("Type into whatever has focus")),

	press: Command.make("press", { key: Argument.String("key") }, ({ key }) =>
		run((client, tab) => client("press", { ...tab, key })).pipe(Effect.flatMap(printStatus)),
	).pipe(Command.withDescription("Press a key or chord: Enter, Escape, Meta+a")),

	select: Command.make(
		"select",
		{ ref, values: Argument.String("value").pipe(Argument.variadic({ min: 1 })) },
		({ ref: element, values }) =>
			run((client, tab) => client("select", { ...tab, ref: element, values })).pipe(
				Effect.flatMap(printStatus),
			),
	).pipe(Command.withDescription("Choose options in a select, by value or label")),

	scroll: Command.make(
		"scroll",
		{
			ref: Argument.String("ref").pipe(Argument.optional),
			dx: Flag.Int("dx").pipe(Flag.optional),
			dy: Flag.Int("dy").pipe(Flag.withDescription("Pixels; positive scrolls down"), Flag.optional),
		},
		({ ref: element, dx, dy }) =>
			run((client, tab) =>
				client("scroll", {
					...tab,
					ref: optional(element),
					dx: optional(dx),
					dy: optional(Option.orElse(dy, () => Option.some(600))),
				}),
			).pipe(Effect.flatMap(printStatus)),
	).pipe(Command.withDescription("Scroll an element into view, or the page (600px down by default)")),

	upload: Command.make(
		"upload",
		{ ref, files: Argument.String("file").pipe(Argument.variadic({ min: 1 })) },
		({ ref: element, files }) =>
			run((client, tab) =>
				client("upload", { ...tab, ref: element, files: files.map((file) => resolve(file)) }),
			).pipe(Effect.flatMap(printStatus)),
	).pipe(Command.withDescription("Set a file input's files (asks the user)")),

	wait: Command.make(
		"wait",
		{
			text: Flag.String("text").pipe(Flag.optional),
			gone: Flag.String("gone").pipe(Flag.withDescription("Until this text is gone"), Flag.optional),
			ref: Flag.String("ref").pipe(Flag.optional),
			load: Flag.Boolean("load").pipe(Flag.withDefault(false)),
			ms: Flag.Int("ms").pipe(Flag.optional),
			timeout,
		},
		({ text, gone, ref: element, load, ms, timeout: limit }) =>
			run((client, tab) =>
				client("wait", {
					...tab,
					text: optional(text),
					textGone: optional(gone),
					ref: optional(element),
					load,
					ms: optional(ms),
					timeout: optional(limit),
				}),
			).pipe(Effect.flatMap(printStatus)),
	).pipe(Command.withDescription("Wait for text, an element, the load, or a time")),

	eval: Command.make("eval", { expression: Argument.String("expression") }, ({ expression }) =>
		run((client, tab) => client("eval", { ...tab, expression })).pipe(
			Effect.flatMap((json) => Console.log(json)),
		),
	).pipe(Command.withDescription("Run JavaScript in the page (asks the user)")),

	dialog: Command.make(
		"dialog",
		{
			answer: Argument.Literals("answer", ["accept", "dismiss"]),
			text: Flag.String("text").pipe(Flag.optional),
		},
		({ answer, text }) =>
			run((client, tab) =>
				client("dialog", { ...tab, accept: answer === "accept", text: optional(text) }),
			).pipe(Effect.flatMap(printStatus)),
	).pipe(Command.withDescription("Accept or dismiss an alert, confirm or prompt")),
}
