import { BrowserState, modCommand } from "@bark/protocol"
import { Component, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema, Stream } from "effect"
import { ModFrame } from "./app/Widget.ts"
import { isMac } from "./keys.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { shownTheme, themeStyle } from "./theme.ts"

const Message = UiSchema.TaggedEnum({ Changed: { state: BrowserState } })

/** The native window owns the title bar and its controls. Only its content is supplied by the mod. */
export const ModWindow = Html.component({
	name: "ModWindow",
	props: Schema.Struct({ id: Schema.String, command: Schema.String }),
	model: Schema.Struct({ browser: Schema.NullOr(BrowserState) }),
	message: Message,
})
	.make({
		init: () => ({ browser: null }),
		update: { Changed: ($, { state }) => $.evolve({ browser: state }) },
		subscriptions: () => [
			Subscription.make(
				"state",
				Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
					Stream.map((state) => Message.Changed({ state })),
				),
			),
		],
		view: (h, { browser }) => {
			const mod = browser?.mods.find((each) => each.manifest.id === h.props.id)
			const entry = modCommand(mod, h.props.command)
			return h.div
				.class("mod-window")
				.style(themeStyle(shownTheme(browser).backdrop))
				.children(
					h.div
						.class("mod-titlebar", !isMac(browser) && "windows-caption")
						.children(mod?.manifest.name, " · ", entry?.title),
					browser &&
						mod &&
						entry &&
						ModFrame(
							h,
							browser.activeProfileId,
							mod,
							"window",
							{ height: "calc(100vh - 44px)" },
							entry.id,
						),
				)
		},
	})
	.pipe(Component.provide(ShellBridge.layer))
