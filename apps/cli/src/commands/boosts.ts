/** Boosts, a site changed for its user. */
import { BoostColors, BoostFont, BoostTint } from "@bark/protocol"
import { Effect } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { run, print, optional } from "./shared.ts"

export const boostCommands = {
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
}
