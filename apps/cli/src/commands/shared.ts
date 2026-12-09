/** What the commands share: the root command and its flags, the Bark they drive, and printing. */
import { ControlError, type PageStatus, type Snapshot } from "@bark/control"
import { TabId } from "@bark/protocol"
import { Console, Effect, FileSystem, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { join } from "node:path"
import { type BarkClient, resolveProfile, withBark } from "../client.ts"

export const bark = Command.make("bark").pipe(
	Command.withSharedFlags({
		profile: Flag.String("profile").pipe(
			Flag.withDescription(
				"Profile directory of the Bark to drive (default: BARK_PROFILE_DIR, then Bark's own)",
			),
			Flag.optional,
		),
		tab: Flag.String("tab").pipe(
			Flag.withAlias("t"),
			Flag.withDescription("Tab id to act on (default: the active tab)"),
			Flag.withSchema(TabId),
			Flag.optional,
		),
		json: Flag.Boolean("json").pipe(Flag.withDescription("Print JSON"), Flag.withDefault(false)),
	}),
	Command.withDescription("Drive the Bark browser: tabs, pages and everything in its menus"),
)

/** The `tab` field of a request, from `--tab`. */
const tabOf = (tab: Option.Option<TabId>) => ({ tab: Option.getOrUndefined(tab) })

/** Runs `use` against the Bark the shared flags point at. */
export const run = <A, E, R>(
	use: (client: BarkClient, tab: { readonly tab: TabId | undefined }) => Effect.Effect<A, E, R>,
) =>
	Effect.gen(function* () {
		const root = yield* bark
		const profile = resolveProfile(root.profile)
		const remembered = Option.isNone(root.tab) ? yield* readLastTab(profile) : undefined
		if (remembered === undefined)
			return yield* withBark(profile, (client) => use(client, tabOf(root.tab)))
		// The tab last acted on, unless it has closed since: then the active tab, as with no memory.
		return yield* withBark(profile, (client) => use(client, { tab: remembered })).pipe(
			Effect.catchIf(
				(error) => error instanceof ControlError && error.reason === "NoSuchTab",
				() =>
					forgetLastTab(profile).pipe(
						Effect.andThen(withBark(profile, (client) => use(client, { tab: undefined }))),
					),
			),
		)
	})

/**
 * The tab the CLI last opened or acted on in a profile. Each command is its own connection, so
 * `bark open --background` then `bark snapshot` reads the opened page only because this is kept.
 */
const lastTabFile = (profile: string) => join(profile, "cli-last-tab")

// Only a convenience: when it cannot be read or written, commands act on the active tab.
const readLastTab = (profile: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const text = (yield* fs.readFileString(lastTabFile(profile))).trim()
		return text === "" ? undefined : TabId.make(text)
	}).pipe(Effect.orElseSucceed(() => undefined))

const forgetLastTab = (profile: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		yield* fs.remove(lastTabFile(profile), { force: true })
	}).pipe(Effect.ignore)

const rememberTab = (tab: TabId) =>
	Effect.gen(function* () {
		const root = yield* bark
		const fs = yield* FileSystem.FileSystem
		yield* fs.writeFileString(lastTabFile(resolveProfile(root.profile)), tab)
	}).pipe(Effect.ignore)

export const print = (value: unknown, text: () => string) =>
	Effect.gen(function* () {
		const root = yield* bark
		yield* Console.log(root.json ? JSON.stringify(value, null, 2) : text())
	})

/** What a command that returns nothing prints, so a script or agent sees it worked. */
export const printOk = print(null, () => "ok")

export const printStatus = (status: PageStatus) =>
	rememberTab(status.tab).pipe(Effect.andThen(printOnly(status)))

const printOnly = (status: PageStatus) =>
	print(status, () =>
		[
			`${status.title === "" ? "(untitled)" : status.title} — ${status.url}`,
			`tab ${status.tab}${status.loading ? " · loading" : ""}${status.navigated ? " · navigated" : ""}`,
			...(status.dialog === null ? [] : [`dialog open: ${status.dialog} (bark dialog accept|dismiss)`]),
		].join("\n"),
	)

export const printSnapshot = (snapshot: Snapshot) =>
	rememberTab(snapshot.tab).pipe(Effect.andThen(printSnapshotOnly(snapshot)))

const printSnapshotOnly = (snapshot: Snapshot) =>
	print(snapshot, () =>
		[
			`${snapshot.title} — ${snapshot.url} (tab ${snapshot.tab})`,
			snapshot.snapshot,
			...(snapshot.truncated ? ["(truncated: narrow it with --ref, --depth or bark find)"] : []),
		].join("\n"),
	)

export const output = Flag.String("output").pipe(
	Flag.withAlias("o"),
	Flag.withDescription("Write to this file and print its path"),
	Flag.optional,
)
export const timeout = Flag.Int("timeout").pipe(Flag.withDescription("Milliseconds to wait"), Flag.optional)
export const ref = Argument.String("ref").pipe(
	Argument.withDescription("Element ref from a snapshot, e.g. @e12"),
)

export const optional = <A>(option: Option.Option<A>) => Option.getOrUndefined(option)
