/** Bark's own menus and settings: actions, site settings and downloads. */
import { ActionId, PermissionSetting, SitePermission, ZoomDirection } from "@bark/protocol"
import { Effect } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { run, print } from "./shared.ts"

export const browserCommands = {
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
}
