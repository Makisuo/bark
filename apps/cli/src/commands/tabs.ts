/** Tabs and tab groups. */
import { GroupColor, GroupId, TabId, TabZone } from "@bark/protocol"
import { Effect, Option } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { run, print, printOk, printStatus, timeout, optional } from "./shared.ts"

export const tabCommands = {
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
}
