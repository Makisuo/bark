#!/usr/bin/env bun
/**
 * `bark`: drives a running Bark from the command line, and `bark mcp` serves the same requests to MCP
 * agents. Every request in `ControlRpcs` has a command here; `COMMAND_FOR` is keyed by request so a new
 * request does not compile without one.
 *
 *     bark open example.com        bark snapshot -i       bark click @e12
 *     bark fill @e3 "hello" --submit                      bark screenshot -o page.png
 *     bark shot example.com --frame browser --background aurora -o launch.png
 */
import {
	ControlError,
	type ControlTag,
	type ExtensionLog,
	ExtensionLogLevel,
	ImageFormat,
	nothingFound,
	type PageStatus,
	ShotBackground,
	ShotBorder,
	ShotCanvasPreset,
	ShotFit,
	ShotFrame,
	ShotOverlay,
	ShotLens,
	ShotOverlayMode,
	ShotPosition,
	ShotShadow,
	ShotTheme,
	ShotTilt,
	type Snapshot,
} from "@bark/control"
import { apiReference } from "@bark/control/reference"
import {
	ActionId,
	BoostColors,
	BoostFont,
	BoostTint,
	GroupColor,
	GroupId,
	PermissionSetting,
	SitePermission,
	TabId,
	TabZone,
	ZoomDirection,
} from "@bark/protocol"
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Console, Effect, FileSystem, Layer, Logger, Option, Result, Stream } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { type BarkClient, resolveProfile, withBark } from "./client.ts"
import { launch } from "./launch.ts"
import { mcpLayer, parseCaps } from "./mcp.ts"
import { extensionOf, formatOrFail, readPicture, savedLine } from "./shots.ts"
import { VERSION } from "./version.ts"

const bark = Command.make("bark").pipe(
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
const run = <A, E, R>(
	use: (client: BarkClient, tab: { readonly tab: TabId | undefined }) => Effect.Effect<A, E, R>,
) =>
	Effect.gen(function* () {
		const root = yield* bark
		const profile = resolveProfile(root.profile)
		const remembered = Option.isNone(root.tab) ? readLastTab(profile) : undefined
		if (remembered === undefined)
			return yield* withBark(profile, (client) => use(client, tabOf(root.tab)))
		// The tab last acted on, unless it has closed since: then the active tab, as with no memory.
		return yield* withBark(profile, (client) => use(client, { tab: remembered })).pipe(
			Effect.catch((error) =>
				error instanceof ControlError && error.reason === "NoSuchTab"
					? Effect.sync(() => forgetLastTab(profile)).pipe(
							Effect.andThen(withBark(profile, (client) => use(client, { tab: undefined }))),
						)
					: Effect.fail(error),
			),
		)
	})

/**
 * The tab the CLI last opened or acted on in a profile. Each command is its own connection, so
 * `bark open --background` then `bark snapshot` reads the opened page only because this is kept.
 */
const lastTabFile = (profile: string) => join(profile, "cli-last-tab")

const readLastTab = (profile: string): TabId | undefined => {
	try {
		const text = readFileSync(lastTabFile(profile), "utf8").trim()
		return text === "" ? undefined : TabId.make(text)
	} catch {
		return undefined
	}
}

const forgetLastTab = (profile: string) => rmSync(lastTabFile(profile), { force: true })

const rememberTab = (tab: TabId) =>
	Effect.gen(function* () {
		const root = yield* bark
		yield* Effect.sync(() => {
			try {
				writeFileSync(lastTabFile(resolveProfile(root.profile)), tab)
			} catch {
				// Only a convenience: without it, commands act on the active tab.
			}
		})
	})

const print = (value: unknown, text: () => string) =>
	Effect.gen(function* () {
		const root = yield* bark
		yield* Console.log(root.json ? JSON.stringify(value, null, 2) : text())
	})

/** An extension's log entry as a line: when, how bad, where it ran, what it said, and which script said it. */
const logLine = (entry: ExtensionLog) => {
	const time = new Date(entry.time).toTimeString().slice(0, 8)
	const millis = String(entry.time % 1000).padStart(3, "0")
	return `${time}.${millis} ${entry.level.padEnd(7)} ${entry.context.padEnd(14)} ${entry.message}  (${entry.source}:${entry.line})`
}

/** What a command that returns nothing prints, so a script or agent sees it worked. */
const printOk = print(null, () => "ok")

const printStatus = (status: PageStatus) => rememberTab(status.tab).pipe(Effect.andThen(printOnly(status)))

const printOnly = (status: PageStatus) =>
	print(status, () =>
		[
			`${status.title === "" ? "(untitled)" : status.title} — ${status.url}`,
			`tab ${status.tab}${status.loading ? " · loading" : ""}${status.navigated ? " · navigated" : ""}`,
			...(status.dialog === null ? [] : [`dialog open: ${status.dialog} (bark dialog accept|dismiss)`]),
		].join("\n"),
	)

const printSnapshot = (snapshot: Snapshot) =>
	rememberTab(snapshot.tab).pipe(Effect.andThen(printSnapshotOnly(snapshot)))

const printSnapshotOnly = (snapshot: Snapshot) =>
	print(snapshot, () =>
		[
			`${snapshot.title} — ${snapshot.url} (tab ${snapshot.tab})`,
			snapshot.snapshot,
			...(snapshot.truncated ? ["(truncated: narrow it with --ref, --depth or bark find)"] : []),
		].join("\n"),
	)

const output = Flag.String("output").pipe(
	Flag.withAlias("o"),
	Flag.withDescription("Write to this file and print its path"),
	Flag.optional,
)
const timeout = Flag.Int("timeout").pipe(Flag.withDescription("Milliseconds to wait"), Flag.optional)
const ref = Argument.String("ref").pipe(Argument.withDescription("Element ref from a snapshot, e.g. @e12"))

const optional = <A>(option: Option.Option<A>) => Option.getOrUndefined(option)

/** One command per request: the CLI half of the contract `COMMANDS` is for MCP. */
const COMMAND_FOR = {
	state: Command.make("state", {}, () =>
		run((client) => client("state", {})).pipe(
			Effect.flatMap((state) =>
				print(state, () => {
					const groupOf = new Map(
						state.groups.flatMap((group) => group.tabs.map((id) => [id, group] as const)),
					)
					return [
						`${state.tabs.length} tabs, agent control ${state.agent.enabled ? "on" : "off"}, ${state.agent.clients} connected`,
						...state.tabs.map((tab) => {
							const group = groupOf.get(tab.id)
							return `${tab.id === state.activeTabId ? "*" : " "} ${tab.id.padEnd(5)} ${tab.zone.padEnd(8)} ${tab.title || "(untitled)"} — ${tab.url}${group === undefined ? "" : `  [${group.name} ${group.id}]`}`
						}),
					].join("\n")
				}),
			),
		),
	).pipe(
		Command.withAlias("tabs"),
		Command.withDescription("List the tabs (* is the active one, [name id] its group)"),
	),

	watch: Command.make("watch", {}, () =>
		run((client) =>
			client("watch", {}).pipe(
				Stream.runForEach((state) =>
					Console.log(
						JSON.stringify({
							activeTabId: state.activeTabId,
							tabs: state.tabs.map(({ id, url, title, loading }) => ({
								id,
								url,
								title,
								loading,
							})),
							agent: state.agent,
						}),
					),
				),
			),
		),
	).pipe(Command.withDescription("Print the browser's state as JSON on every change")),

	tab_open: Command.make(
		"open",
		{
			url: Argument.String("url").pipe(Argument.withDescription("URL, host or search text")),
			background: Flag.Boolean("background").pipe(
				Flag.withAlias("b"),
				Flag.withDescription("Open without switching to it"),
				Flag.withDefault(false),
			),
			zone: Flag.Literals("zone", TabZone.literals).pipe(Flag.optional),
			group: Flag.String("group").pipe(
				Flag.withDescription("Put the tab in this group (an id from group-create)"),
				Flag.withSchema(GroupId),
				Flag.optional,
			),
		},
		({ url, background, zone, group }) =>
			run((client) =>
				client("tab_open", { url, background, zone: optional(zone), group: optional(group) }),
			).pipe(Effect.flatMap(printStatus)),
	).pipe(Command.withDescription("Open a tab and wait for it to load")),

	tab_select: Command.make(
		"switch",
		{ id: Argument.String("tab").pipe(Argument.withSchema(TabId)) },
		({ id }) => run((client) => client("tab_select", { tab: id })).pipe(Effect.flatMap(printStatus)),
	).pipe(Command.withDescription("Switch to a tab")),

	tab_close: Command.make(
		"close",
		{ id: Argument.String("tab").pipe(Argument.withSchema(TabId), Argument.optional) },
		({ id }) =>
			run((client, tab) => client("tab_close", { tab: Option.getOrElse(id, () => tab.tab) })).pipe(
				Effect.andThen(printOk),
			),
	).pipe(Command.withDescription("Close a tab (default: --tab, else the active one)")),

	tab_navigate: Command.make("goto", { url: Argument.String("url"), timeout }, ({ url, timeout: ms }) =>
		run((client, tab) => client("tab_navigate", { ...tab, url, timeout: optional(ms) })).pipe(
			Effect.flatMap(printStatus),
		),
	).pipe(Command.withAlias("navigate"), Command.withDescription("Load a URL in the tab")),

	tab_history: Command.make(
		"history",
		{
			go: Argument.Literals("go", ["back", "forward", "reload", "reload-ignoring-cache"]).pipe(
				Argument.withDescription("back, forward, reload or reload-ignoring-cache"),
			),
			timeout,
		},
		({ go, timeout: ms }) =>
			run((client, tab) => client("tab_history", { ...tab, go, timeout: optional(ms) })).pipe(
				Effect.flatMap(printStatus),
			),
	).pipe(Command.withDescription("Go back, forward, reload or reload-ignoring-cache")),

	tab_move: Command.make(
		"move",
		{ zone: Argument.Literals("zone", TabZone.literals), index: Flag.Int("index").pipe(Flag.optional) },
		({ zone, index }) =>
			run((client, tab) => client("tab_move", { ...tab, zone, index: optional(index) })),
	).pipe(Command.withDescription("Move the tab to Favorite, Pinned or Today")),

	group_create: Command.make(
		"group-create",
		{
			name: Argument.String("name"),
			color: Flag.Literals("color", GroupColor.literals).pipe(Flag.optional),
			tabs: Argument.String("tab").pipe(Argument.withSchema(TabId), Argument.variadic()),
		},
		({ name, color, tabs }) =>
			run((client) => client("group_create", { name, color: optional(color), tabs })).pipe(
				Effect.flatMap((group) => print(group, () => group.id)),
			),
	).pipe(
		Command.withDescription("Make a named, coloured group of tabs; prints its id (--json for all of it)"),
	),

	group_add: Command.make(
		"group-add",
		{
			group: Argument.String("group").pipe(Argument.withSchema(GroupId)),
			tabs: Argument.String("tab").pipe(Argument.withSchema(TabId), Argument.variadic({ min: 1 })),
		},
		({ group, tabs }) => run((client) => client("group_add", { group, tabs })),
	).pipe(Command.withDescription("Put tabs in a group")),

	group_ungroup: Command.make(
		"ungroup",
		{ tabs: Argument.String("tab").pipe(Argument.withSchema(TabId), Argument.variadic({ min: 1 })) },
		({ tabs }) => run((client) => client("group_ungroup", { tabs })),
	).pipe(Command.withDescription("Take tabs out of their group")),

	group_close: Command.make(
		"group-close",
		{ group: Argument.String("group").pipe(Argument.withSchema(GroupId)) },
		({ group }) => run((client) => client("group_close", { group })).pipe(Effect.andThen(printOk)),
	).pipe(Command.withDescription("Close a group and every tab in it")),

	action_list: Command.make("actions", {}, () =>
		run((client) => client("action_list", {})).pipe(
			Effect.flatMap((actions) =>
				print(actions, () =>
					actions
						.map(
							(action) =>
								`${action.available ? " " : "-"} ${action.id.padEnd(20)} ${action.title}${action.shortcut === null ? "" : `  ${action.shortcut}`}`,
						)
						.join("\n"),
				),
			),
		),
	).pipe(Command.withDescription("The browser's actions ('-' cannot run now)")),

	action_run: Command.make("action", { id: Argument.Literals("id", ActionId.literals) }, ({ id }) =>
		run((client) => client("action_run", { id })),
	).pipe(Command.withDescription("Run a browser action, as its menu item would")),

	site_permission: Command.make(
		"permission",
		{
			permission: Argument.Literals("permission", SitePermission.literals),
			setting: Argument.Literals("setting", PermissionSetting.literals),
		},
		({ permission, setting }) =>
			run((client, tab) => client("site_permission", { ...tab, permission, setting })),
	).pipe(
		Command.withDescription(
			"Set the site's Camera, Microphone, Location, Notifications or Apps (opening links in other apps)",
		),
	),

	site_mute: Command.make(
		"mute",
		{ off: Flag.Boolean("off").pipe(Flag.withDescription("Unmute instead"), Flag.withDefault(false)) },
		({ off }) => run((client, tab) => client("site_mute", { ...tab, muted: !off })),
	).pipe(Command.withDescription("Mute the tab (--off to unmute)")),

	site_zoom: Command.make(
		"zoom",
		{ direction: Argument.Literals("direction", ZoomDirection.literals) },
		({ direction }) => run((client, tab) => client("site_zoom", { ...tab, direction })),
	).pipe(Command.withDescription("Zoom In, Out or Reset")),

	site_clear_data: Command.make("clear-site-data", {}, () =>
		run((client, tab) => client("site_clear_data", tab)),
	).pipe(Command.withDescription("Clear the site's cookies and storage (asks the user)")),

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
								`${id} has logged nothing since Bark started`,
						)
					// Followed, each entry is a line of its own as it comes: JSON lines with --json.
					const show = (batch: ReadonlyArray<ExtensionLog>) =>
						Effect.forEach(batch, (entry) =>
							Console.log(root.json ? JSON.stringify(entry) : logLine(entry)),
						)
					let since = 0
					let batch = entries
					while (true) {
						yield* show(batch)
						since = batch.at(-1)?.seq ?? since
						yield* Effect.sleep("500 millis")
						batch = yield* read(since)
					}
				}),
			),
	).pipe(
		Command.withDescription(
			"What an extension logged since Bark started: its service worker, pages and content scripts (-f to follow)",
		),
	),

	downloads: Command.make("downloads", {}, () =>
		run((client) => client("downloads", {})).pipe(
			Effect.flatMap((downloads) =>
				print(
					downloads,
					() =>
						downloads
							.map((each) => `${each.id} ${each.state.padEnd(11)} ${each.path}`)
							.join("\n") || "No downloads",
				),
			),
		),
	).pipe(Command.withDescription("Downloads since Bark started")),

	boost_list: Command.make("boosts", {}, () =>
		run((client) => client("boost_list", {})).pipe(
			Effect.flatMap((boosts) =>
				print(
					boosts,
					() =>
						boosts
							.map(
								(boost) =>
									`${boost.enabled ? " " : "-"} ${boost.host.padEnd(28)} ${boost.zaps.length} zapped · font ${boost.font} · colours ${boost.colors} · tint ${boost.tint}${boost.css.trim() === "" ? "" : " · CSS"}${boost.js.trim() === "" ? "" : " · JS"}`,
							)
							.join("\n") || "No boosts",
				),
			),
		),
	).pipe(Command.withDescription("The boosts of the profile on screen ('-' is turned off)")),

	boost_save: Command.make(
		"boost",
		{
			site: Argument.String("site"),
			css: Flag.String("css").pipe(Flag.withDescription("CSS, replacing the boost's"), Flag.optional),
			js: Flag.String("js").pipe(
				Flag.withDescription("JavaScript run in the page as it loads, replacing the boost's"),
				Flag.optional,
			),
			zap: Flag.String("zap").pipe(
				Flag.withDescription("A selector to hide; repeat for more, replacing the boost's"),
				Flag.atLeast(0),
			),
			font: Flag.Literals("font", BoostFont.literals).pipe(Flag.optional),
			colors: Flag.Literals("colors", BoostColors.literals).pipe(Flag.optional),
			tint: Flag.Literals("tint", BoostTint.literals).pipe(Flag.optional),
			off: Flag.Boolean("off").pipe(
				Flag.withDescription("Keep it, turned off"),
				Flag.withDefault(false),
			),
			on: Flag.Boolean("on").pipe(Flag.withDescription("Turn it back on"), Flag.withDefault(false)),
		},
		({ site, css, js, zap, font, colors, tint, off, on }) =>
			run((client) =>
				client("boost_save", {
					site,
					enabled: off ? false : on ? true : undefined,
					css: optional(css),
					js: optional(js),
					zaps: zap.length === 0 ? undefined : zap,
					font: optional(font),
					colors: optional(colors),
					tint: optional(tint),
				}),
			).pipe(Effect.flatMap((boost) => print(boost, () => `Boosted ${boost.host}`))),
	).pipe(Command.withDescription("Make or change a site's boost (asks the user)")),

	boost_delete: Command.make("unboost", { site: Argument.String("site") }, ({ site }) =>
		run((client) => client("boost_delete", { site })),
	).pipe(Command.withDescription("Delete a site's boost (asks the user)")),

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
			output,
		},
		({ interactive, compact, depth, ref: subtree, urls, output: file }) =>
			Effect.gen(function* () {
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
				if (Option.isNone(file)) return yield* printSnapshot(snapshot)
				const fs = yield* FileSystem.FileSystem
				yield* fs.writeFileString(file.value, snapshot.snapshot)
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

	screenshot: Command.make(
		"screenshot",
		{
			output,
			full: Flag.Boolean("full").pipe(
				Flag.withDescription("The whole page, not just the viewport"),
				Flag.withDefault(false),
			),
			ref: Flag.String("ref").pipe(Flag.withDescription("Only this element"), Flag.optional),
		},
		({ output: file, full, ref: element }) =>
			Effect.gen(function* () {
				const png = yield* run((client, tab) =>
					client("screenshot", { ...tab, fullPage: full, ref: optional(element) }),
				)
				const path = Option.getOrElse(file, () => join(tmpdir(), `bark-screenshot-${Date.now()}.png`))
				const fs = yield* FileSystem.FileSystem
				yield* fs.writeFile(path, png)
				yield* Console.log(resolve(path))
			}),
	).pipe(Command.withDescription("Save a PNG of the tab, even in the background")),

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
	screenshot_devices: Command.make(
		"screenshots",
		{
			url: Argument.String("url").pipe(
				Argument.withDescription("The page (default: the tab's page, in the tab's session)"),
				Argument.optional,
			),
			devices: Flag.String("devices").pipe(
				Flag.withAlias("d"),
				Flag.withDescription(
					"Comma separated: mobile, mobile-small, mobile-landscape, tablet, tablet-landscape, laptop, desktop, desktop-wide (default mobile,tablet,laptop,desktop)",
				),
				Flag.optional,
			),
			size: Flag.String("size").pipe(
				Flag.withDescription("Your own viewport, WIDTHxHEIGHT; repeat for more"),
				Flag.atLeast(0),
			),
			full: Flag.Boolean("full").pipe(
				Flag.withDescription("Whole pages, not viewports"),
				Flag.withDefault(false),
			),
			format: Flag.Literals("format", ImageFormat.literals).pipe(Flag.optional),
			quality: Flag.Int("quality").pipe(Flag.optional),
			scale: Flag.Finite("scale").pipe(
				Flag.withDescription("Image pixels per CSS pixel (default 1; 0 for each device's own)"),
				Flag.optional,
			),
			out: Flag.String("out").pipe(
				Flag.withAlias("o"),
				Flag.withDescription("Directory to write the pictures to (default a new temp directory)"),
				Flag.optional,
			),
		},
		({ url, devices, size, full, format, quality, scale, out }) =>
			Effect.gen(function* () {
				const sizes = size.map((each) => {
					const [width = 0, height = 0] = each.toLowerCase().split("x").map(Number)
					return { name: each, width, height }
				})
				const shots = yield* run((client, tab) =>
					client("screenshot_devices", {
						...tab,
						url: optional(url),
						devices: Option.isSome(devices)
							? devices.value.split(",").map((each) => each.trim())
							: undefined,
						sizes: sizes.length === 0 ? undefined : sizes,
						fullPage: full,
						format: optional(format),
						quality: optional(quality),
						scale: optional(scale),
					}),
				)
				const fs = yield* FileSystem.FileSystem
				const dir = Option.isSome(out)
					? out.value
					: yield* fs.makeTempDirectory({ prefix: "bark-shots-" })
				yield* fs.makeDirectory(dir, { recursive: true })
				for (const shot of shots) {
					const file = join(dir, `${shot.device}.${shot.format === "jpeg" ? "jpg" : shot.format}`)
					yield* fs.writeFile(file, shot.image)
					yield* Console.log(
						`${resolve(file)}  ${shot.width}×${shot.height} ${shot.ms} ms${shot.cut ? " (cut)" : ""}`,
					)
				}
			}),
	).pipe(Command.withDescription("Picture a page on several devices at once, side by side")),

	screenshot_styled: Command.make(
		"shot",
		{
			url: Argument.String("url").pipe(
				Argument.withDescription(
					"A page to render for the shot (default: the tab as it is, or its page with --device)",
				),
				Argument.optional,
			),
			output,
			device: Flag.String("device").pipe(
				Flag.withAlias("d"),
				Flag.withDescription(
					"Render the page on this device first: mobile, tablet, laptop, desktop, … or WIDTHxHEIGHT (default laptop with a url)",
				),
				Flag.optional,
			),
			full: Flag.Boolean("full").pipe(
				Flag.withDescription("The whole page, not just the viewport"),
				Flag.withDefault(false),
			),
			ref: Flag.String("ref").pipe(Flag.withDescription("Only this element of the tab"), Flag.optional),
			image: Flag.String("image").pipe(
				Flag.withAlias("i"),
				Flag.withDescription("Style this picture (PNG, JPEG, WebP) instead of a page"),
				Flag.optional,
			),
			canvas: Flag.String("canvas").pipe(
				Flag.withAlias("c"),
				Flag.withDescription(
					`Where it will be posted: ${ShotCanvasPreset.literals.join(", ")}; auto to wrap the shot; or WIDTHxHEIGHT (default twitter, 1600x900)`,
				),
				Flag.optional,
			),
			background: Flag.String("background").pipe(
				Flag.withAlias("b"),
				Flag.withDescription(
					`${ShotBackground.literals.join(", ")}, or a CSS colour or gradient (default auto: a mesh of the shot's own colours)`,
				),
				Flag.optional,
			),
			backgroundImage: Flag.String("background-image").pipe(
				Flag.withDescription("A picture to use as the background"),
				Flag.optional,
			),
			backgroundBlur: Flag.Finite("background-blur").pipe(
				Flag.withDescription("Blur of --background-image, 0-100"),
				Flag.optional,
			),
			noise: Flag.Finite("noise").pipe(
				Flag.withDescription("Film grain over the background, 0-100"),
				Flag.optional,
			),
			frame: Flag.Literals("frame", ShotFrame.literals).pipe(
				Flag.withAlias("f"),
				Flag.withDescription(
					"What the shot sits in (default auto: browser for a page, phone or tablet for a mobile device, none for an element or image)",
				),
				Flag.optional,
			),
			theme: Flag.Literals("theme", ShotTheme.literals).pipe(
				Flag.withDescription("Light or dark frame (default auto: by the shot)"),
				Flag.optional,
			),
			title: Flag.String("title").pipe(
				Flag.withDescription("A window's title or a browser's address (default the page's host)"),
				Flag.optional,
			),
			border: Flag.Literals("border", ShotBorder.literals).pipe(
				Flag.withDescription(
					"A band around the shot: frosted glass or a solid mat (a device has its own edge)",
				),
				Flag.optional,
			),
			radius: Flag.Finite("radius").pipe(
				Flag.withDescription("Corner radius in canvas pixels (a device has its own corners)"),
				Flag.optional,
			),
			shadow: Flag.Literals("shadow", ShotShadow.literals).pipe(
				Flag.withAlias("s"),
				Flag.withDescription("Default soft"),
				Flag.optional,
			),
			shadowStrength: Flag.Finite("shadow-strength").pipe(
				Flag.withDescription("0-200, default 100"),
				Flag.optional,
			),
			padding: Flag.Finite("padding").pipe(
				Flag.withAlias("p"),
				Flag.withDescription(
					"Room around the shot, percent of the canvas's shorter side (default 8)",
				),
				Flag.optional,
			),
			fit: Flag.Literals("fit", ShotFit.literals).pipe(
				Flag.withDescription(
					"contain shows all of it; width or height fills that side and lets the rest bleed off the canvas",
				),
				Flag.optional,
			),
			zoom: Flag.Finite("zoom").pipe(
				Flag.withDescription("Percent of the fitted size (default 100)"),
				Flag.optional,
			),
			position: Flag.Literals("position", ShotPosition.literals).pipe(
				Flag.withDescription(
					"The edge or corner the shot is held to; one larger than the canvas bleeds off the other side",
				),
				Flag.optional,
			),
			offsetX: Flag.Finite("offset-x").pipe(
				Flag.withDescription("Nudge right, percent of the canvas's width"),
				Flag.optional,
			),
			offsetY: Flag.Finite("offset-y").pipe(
				Flag.withDescription("Nudge down, percent of the canvas's height"),
				Flag.optional,
			),
			tilt: Flag.Literals("tilt", ShotTilt.literals).pipe(
				Flag.withDescription("Turn the shot in space"),
				Flag.optional,
			),
			rotate: Flag.Finite("rotate").pipe(Flag.withDescription("Degrees clockwise"), Flag.optional),
			overlay: Flag.Literals("overlay", ShotOverlay.literals).pipe(
				Flag.withDescription("Light and shadow cast over the whole picture"),
				Flag.optional,
			),
			overlayMode: Flag.Literals("overlay-mode", ShotOverlayMode.literals).pipe(
				Flag.withDescription(
					"shade darkens what is in shadow (default); light brightens what the sun reaches instead",
				),
				Flag.optional,
			),
			overlayStrength: Flag.Finite("overlay-strength").pipe(
				Flag.withDescription("0-200, default 100"),
				Flag.optional,
			),
			lens: Flag.Literals("lens", ShotLens.literals).pipe(
				Flag.withDescription(
					"The lens it is taken through, for a photographed look: perspective, a falloff of focus on a tilted shot, darker corners, glow and grain (default auto: portrait for a tilted shot or a laptop, none otherwise)",
				),
				Flag.optional,
			),
			focus: Flag.Finite("focus").pipe(
				Flag.withDescription(
					"Where along a tilted shot the lens is focused, 0 (its nearest edge) to 100 (its furthest), default 50",
				),
				Flag.optional,
			),
			lensStrength: Flag.Finite("lens-strength").pipe(
				Flag.withDescription("How strong the lens's blur and finish are, 0-200, default 100"),
				Flag.optional,
			),
			scale: Flag.Finite("scale").pipe(
				Flag.withDescription("Image pixels per canvas pixel, 1-3 (default 2)"),
				Flag.optional,
			),
			format: Flag.Literals("format", ImageFormat.literals).pipe(
				Flag.withDescription("Default png, or what --output's extension says"),
				Flag.optional,
			),
			quality: Flag.Int("quality").pipe(
				Flag.withDescription("0-100 for jpeg and webp (default 92)"),
				Flag.optional,
			),
			wait: Flag.Int("wait").pipe(
				Flag.withDescription("Milliseconds to let a url settle after it loads (default 300)"),
				Flag.optional,
			),
			timeout,
		},
		(flags) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem
				const format = yield* formatOrFail(optional(flags.output), optional(flags.format))
				const image = yield* readPicture(optional(flags.image))
				const backgroundImage = yield* readPicture(optional(flags.backgroundImage))
				const shot = yield* run((client, tab) =>
					client("screenshot_styled", {
						...tab,
						url: optional(flags.url),
						device: optional(flags.device),
						fullPage: flags.full ? true : undefined,
						ref: optional(flags.ref),
						image,
						wait: optional(flags.wait),
						timeout: optional(flags.timeout),
						canvas: optional(flags.canvas),
						background: optional(flags.background),
						backgroundImage,
						backgroundBlur: optional(flags.backgroundBlur),
						noise: optional(flags.noise),
						frame: optional(flags.frame),
						theme: optional(flags.theme),
						title: optional(flags.title),
						border: optional(flags.border),
						radius: optional(flags.radius),
						shadow: optional(flags.shadow),
						shadowStrength: optional(flags.shadowStrength),
						padding: optional(flags.padding),
						fit: optional(flags.fit),
						zoom: optional(flags.zoom),
						position: optional(flags.position),
						offsetX: optional(flags.offsetX),
						offsetY: optional(flags.offsetY),
						tilt: optional(flags.tilt),
						rotate: optional(flags.rotate),
						overlay: optional(flags.overlay),
						overlayMode: optional(flags.overlayMode),
						overlayStrength: optional(flags.overlayStrength),
						lens: optional(flags.lens),
						focus: optional(flags.focus),
						lensStrength: optional(flags.lensStrength),
						scale: optional(flags.scale),
						format,
						quality: optional(flags.quality),
					}),
				)
				const path = resolve(
					Option.getOrElse(flags.output, () =>
						join(tmpdir(), `bark-shot-${Date.now()}.${extensionOf(shot.format)}`),
					),
				)
				yield* fs.writeFile(path, shot.image)
				const saved = {
					path,
					width: shot.width,
					height: shot.height,
					format: shot.format,
					bytes: shot.image.length,
					cut: shot.cut,
				}
				yield* print(saved, () => `${path}  ${savedLine(saved)}`)
			}),
	).pipe(
		Command.withDescription(
			"A screenshot made to be shared: in a frame, on a background, shadowed, sized for where it is posted",
		),
	),

	run_code: Command.make(
		"run",
		{
			file: Argument.String("file").pipe(
				Argument.withDescription("The script, or - to read it from stdin"),
			),
			timeout: Flag.Int("timeout").pipe(
				Flag.withDescription("Milliseconds, default 60000"),
				Flag.optional,
			),
			reference: Flag.Boolean("reference").pipe(
				Flag.withDescription("Print the bark API the script can use, and run nothing"),
				Flag.withDefault(false),
			),
		},
		({ file, timeout: limit, reference }) =>
			Effect.gen(function* () {
				if (reference) return yield* Console.log(apiReference())
				const fs = yield* FileSystem.FileSystem
				const code = file === "-" ? yield* readStdin : yield* fs.readFileString(file)
				const result = yield* run((client) => client("run_code", { code, timeout: optional(limit) }))
				for (const line of result.logs) yield* Console.error(line)
				if (result.images.length > 0) {
					const dir = yield* fs.makeTempDirectory({ prefix: "bark-run-" })
					for (const [index, image] of result.images.entries()) {
						const name = join(
							dir,
							`image-${index + 1}.${image.format === "jpeg" ? "jpg" : image.format}`,
						)
						yield* fs.writeFile(name, image.image)
						yield* Console.error(`[image ${index + 1}] ${image.label}: ${name}`)
					}
				}
				yield* Console.log(result.value)
			}),
	).pipe(
		Command.withDescription(
			"Run a script against Bark: bark.<request>(payload) for every request (see --reference), sandboxed in Bark",
		),
	),
} satisfies { readonly [Tag in ControlTag]: unknown }

/** All of stdin, as text. */
const readStdin = Effect.promise(() => new Response(Bun.stdin.stream()).text())

const mcp = Command.make(
	"mcp",
	{
		caps: Flag.String("caps").pipe(
			Flag.withDescription("Tool groups besides core, comma separated: manage, eval, or all"),
			Flag.withDefault(""),
		),
		code: Flag.Boolean("code").pipe(
			Flag.withDescription(
				"Code mode: only run_code, screenshot_devices and screenshot_styled, one script per task",
			),
			Flag.withDefault(false),
		),
	},
	({ caps, code }) =>
		Effect.gen(function* () {
			const root = yield* bark
			const groups = parseCaps(caps)
			if (Result.isFailure(groups)) {
				yield* Console.error(groups.failure)
				process.exitCode = 1
				return
			}
			return yield* Layer.launch(mcpLayer(resolveProfile(root.profile), groups.success, code)).pipe(
				Effect.orDie,
				// stdout carries the protocol, so logs go to stderr.
				Effect.provide(Logger.layer([Logger.withConsoleError(Logger.formatSimple)])),
			)
		}),
).pipe(Command.withDescription("Serve these commands as MCP tools on stdio"))

const launchCommand = Command.make(
	"launch",
	{
		window: Flag.Literals("window", ["background", "hidden", "normal"]).pipe(
			Flag.withDescription("background: behind other apps, no focus (default); hidden: never shown"),
			Flag.withDefault("background"),
		),
		app: Flag.String("app").pipe(
			Flag.withDescription(
				"The Bark app to start (default: BARK_APP, this workspace, /Applications/Bark.app)",
			),
			Flag.optional,
		),
	},
	({ window, app }) =>
		Effect.gen(function* () {
			const root = yield* bark
			yield* Console.log(yield* launch(root.profile, resolveProfile(root.profile), window, app))
		}),
).pipe(Command.withDescription("Start Bark and wait for its control socket"))

const cli = bark.pipe(Command.withSubcommands([...Object.values(COMMAND_FOR), mcp, launchCommand]))

Command.run(cli, { version: VERSION }).pipe(
	Effect.catchTag("ControlError", (error) =>
		Console.error(`${error.reason}: ${error.message}`).pipe(
			Effect.andThen(Effect.sync(() => (process.exitCode = 1))),
		),
	),
	Effect.provide(NodeServices.layer),
	NodeRuntime.runMain,
)
