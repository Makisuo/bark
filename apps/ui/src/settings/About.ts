/** Settings ▸ About: Bark's version, its updates and the ways back to its help. */
import {
	ActionId,
	BrowserState,
	ShellCommand,
	shortcutOf,
	SOURCE_URL,
	supports,
	updateBusy,
	type UpdateState,
	UpdateStatus,
	WEBSITE_URL,
} from "@bark/protocol"
import { Component, UiSchema } from "@effect/ui"
import { Schema } from "effect"
import { barkScreen } from "../tessera/screen.ts"
import { isMac, shortcutText } from "../keys.ts"
import { runAction, send, SendShellCommand } from "../SendShellCommand.ts"
import { BarkMark } from "../tessera/extensions.ts"
import { TsActionButton, TsGroup, TsPage, TsRow, TsSwitch } from "./ts-parts.ts"
import { settingsStyles } from "../design/index.ts"

const AboutMessage = UiSchema.TaggedEnum({
	ClickedAction: { id: ActionId },
	ClickedLink: { site: Schema.Literals(["Website", "GitHub"]) },
	ClickedBetaUpdates: { enabled: Schema.Boolean },
})

const clicked = (id: ActionId) => AboutMessage.ClickedAction({ id })

/** What the update line says now. */
export const updateText = (update: UpdateState): string =>
	UpdateStatus.match(update.status, {
		Idle: () => "Bark looks for updates at launch and every few hours.",
		Checking: () => "Checking for updates…",
		Downloading: () => "Downloading an update…",
		UpToDate: () => "Bark is up to date.",
		Ready: ({ version }) => `Bark ${version} is ready, and installs when Bark restarts.`,
		Failed: ({ message }) => message,
	})

export const AboutSettings = barkScreen({
	name: "AboutSettings",
	props: BrowserState,
	model: Schema.Struct({}),
	message: AboutMessage,
})
	.make({
		init: () => ({}),
		update: {
			ClickedAction: ($, { id }) => $.run(runAction(id)),
			ClickedLink: ($, { site }) =>
				$.run(
					send(
						ShellCommand.cases.OpenLittleArc.make({
							input: site === "Website" ? WEBSITE_URL : SOURCE_URL,
						}),
					),
				),
			ClickedBetaUpdates: ($, { enabled }) =>
				$.run(send(ShellCommand.cases.SetBetaUpdates.make({ enabled }))),
		},
		view: (h) => {
			const browser = h.props
			const ready = UpdateStatus.guards.Ready(browser.update.status)
			const shortcuts = shortcutOf("ShowShortcuts", browser.keyBindings)
			return TsPage(h).children(
				h.stack
					.style(settingsStyles.aboutHeader)
					.axis("horizontal")
					.density("relaxed")
					.align("center")
					.children(
						h.extension(BarkMark, { surface: "about" }),
						h.stack
							.density("tight")
							.children(
								h.heading.level("3").children("Bark"),
								h.text.tone("muted").children(`Version ${browser.update.version}`),
							),
					),
				supports(browser, "Updates") &&
					TsGroup(h, "Updates", [
						TsRow(
							h,
							"Software update",
							updateText(browser.update),
							ready
								? TsActionButton(
										h,
										browser,
										"RestartToUpdate",
										clicked,
										"Restart to update",
										true,
									)
								: TsActionButton(h, browser, "CheckForUpdates", clicked, "Check now"),
						),
						TsRow(
							h,
							"Beta updates",
							ready
								? "Changing this setting won’t cancel the update that’s ready to install."
								: browser.betaUpdates
									? "Turn off to switch back when a newer stable version is available."
									: "Try new features early. Beta versions may be less reliable.",
							TsSwitch(
								h,
								"Beta updates",
								browser.betaUpdates,
								(enabled) => AboutMessage.ClickedBetaUpdates({ enabled }),
								updateBusy(browser.update.status),
							),
						),
					]),
				TsGroup(h, "Help", [
					TsRow(
						h,
						"Bark online",
						"Visit barkbrowser.com or browse the source code.",
						h.button
							.variant("secondary")
							.label("Website")
							.on("press", AboutMessage.ClickedLink({ site: "Website" })),
						h.button
							.variant("secondary")
							.label("GitHub")
							.on("press", AboutMessage.ClickedLink({ site: "GitHub" })),
					),
					TsRow(
						h,
						"Keyboard shortcuts",
						shortcuts === null
							? "Search all shortcuts."
							: `Press ${shortcutText(shortcuts, isMac(browser))} to search all shortcuts.`,
						TsActionButton(h, browser, "ShowShortcuts", clicked, "Show"),
					),
					TsRow(
						h,
						"Welcome to Bark",
						"Revisit the setup guide.",
						TsActionButton(h, browser, "ShowOnboarding", clicked, "Open…"),
					),
					TsRow(
						h,
						"Intro",
						"Play the opening animation with sound.",
						TsActionButton(h, browser, "PlayIntro", clicked, "Replay"),
					),
				]),
			)
		},
	})
	.pipe(Component.provide(SendShellCommand.layer))
