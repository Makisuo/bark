/**
 * Tessera parts shared by Settings pages (`barkScreen`): a scrolling page, a titled card group, a justified
 * property row, a switch, a segmented choice group, and an action button.
 */
import {
	type ActionId,
	actionAvailable,
	actionOf,
	actionTitle,
	type BrowserState,
	type Profile,
} from "@bark/protocol"
import { Renderer, type View } from "@effect/ui"
import type { NoTextInput } from "@mapletechlabs/tessera"
import type { IconName } from "../tessera/vocabulary.ts"
import { shortcutText } from "../keys.ts"
import type { BarkElements } from "../tessera/screen.ts"
import { capsOf } from "../tessera/parts.ts"
import { barkThemes, settingsStyles } from "../design/index.ts"

export type SettingsH<M> = View.WithTags<M, unknown, BarkElements>

export const activeProfileOf = (browser: BrowserState): Profile | undefined =>
	browser.profiles.find((each) => each.id === browser.activeProfileId)

/** A page's row or section by the name on it, which the search over the sections scrolls to. */
export const SettingRow = Renderer.ref("Settings.row")

/** The scrolling column a Settings page's groups sit in. */
export const TsPage = <M>(h: SettingsH<M>) =>
	h.scroll.theme(barkThemes.settings).style(settingsStyles.page).inset("page")

/** A titled (or untitled) Settings section with its bordered card of rows. */
export const TsGroup = <M, R = never>(
	h: SettingsH<M>,
	title: string | null,
	rows: ReadonlyArray<NoTextInput<M, R>>,
) =>
	h.section
		.appearance("sidebar")
		.title(title ?? undefined)
		.ref(SettingRow.at(title ?? ""))
		.children(h.frame.surface("card").children(...rows))

/** One row inside a Settings card: label and optional detail on the left, controls on the right. */
export const TsRow = <M, R = never>(
	h: SettingsH<M>,
	label: string,
	detail: string | null,
	...controls: ReadonlyArray<NoTextInput<M, R>>
) =>
	h.property
		.appearance("justified")
		.label(label)
		.ref(SettingRow.at(label))
		.description(detail ?? undefined)
		.children(...controls)

/** A gliding switch control for a boolean setting. */
export const TsSwitch = <M>(
	h: SettingsH<M>,
	label: string,
	on: boolean,
	message: (checked: boolean) => M,
	disabled = false,
) =>
	h.toggle
		.appearance("switch")
		.label(label)
		.checked(on)
		.disabled(disabled)
		.on("change", ({ checked }) => message(checked))

/** A segmented radio group for choosing one of several values. */
export const TsSegmented = <M, A extends string>(
	h: SettingsH<M>,
	label: string,
	choices: ReadonlyArray<{ readonly value: A; readonly label: string; readonly icon?: IconName }>,
	selected: A,
	message: (value: A) => M,
) =>
	h.choiceGroup
		.appearance("segmented")
		.label(label)
		.labelHidden()
		.options(choices)
		.selected([selected])
		.on("change", ({ selected: picked }) => {
			const match = choices.find((each) => each.value === picked[0])
			return match === undefined ? undefined : message(match.value)
		})

/** A button that runs one of the browser's actions, dimmed while the action can do nothing. */
export const TsActionButton = <M>(
	h: SettingsH<M>,
	browser: BrowserState,
	id: ActionId,
	message: (id: ActionId) => M,
	label = actionTitle(actionOf(id), browser),
	primary = false,
) =>
	h.button
		.variant(primary ? "primary" : "secondary")
		.disabled(!actionAvailable(id, browser))
		.label(label)
		.on("press", () => message(id))

/** Keyboard shortcut caps shown beside a Settings control. */
export const TsShortcut = <M>(h: SettingsH<M>, shortcut: string, mac: boolean) =>
	h.stack
		.axis("horizontal")
		.density("tight")
		.children(...capsOf(shortcutText(shortcut, mac)).map((cap) => h.text.role("kbd").children(cap)))
