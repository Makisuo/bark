import type { BrowserState, ModView, ProfileId } from "@bark/protocol"
import type { H } from "@mapletechlabs/tessera"
import { ModCompactSlot, ModToolbarStrip } from "../tessera/chrome-page.ts"
import { ModFrame as ModFrameExt } from "../tessera/extensions.ts"

type Surface = "sidebar" | "toolbar" | "littleArc" | "newTab" | "command" | "window"
type ExtensionHelper<Msg> = Pick<H<{}, Msg>, "extension">

export const ModFrame = <Msg>(
	h: ExtensionHelper<Msg>,
	profile: ProfileId,
	mod: ModView,
	surface: Surface,
	dimensions: { height: number | "window"; width?: number },
	command = "",
) => {
	const {
		manifest: { id, ui, sidebar },
		instance,
	} = mod
	const source = ui?.source ?? sidebar?.widget?.source
	if (!source || !mod.enabled) return null
	return h
		.extension(ModFrameExt, {
			mod: id,
			profile,
			surface,
			command,
			height: dimensions.height,
			width: dimensions.width,
		})
		.key(JSON.stringify([profile, id, instance ?? source, surface, command]))
}

export const ModStrip = <Msg>(
	h: ExtensionHelper<Msg>,
	browser: BrowserState,
	surface: "toolbar" | "littleArc",
	open: (id: string, command: string) => Msg,
) => {
	const entries = browser.mods.filter(
		(mod) => mod.enabled && !mod.hidden?.includes(surface) && mod.manifest.ui?.[surface],
	)
	if (!entries.length) return null
	return h
		.extension(ModToolbarStrip, {})
		.key(`mod-strip-${surface}`)
		.children(
			entries.map((mod) => {
				const { name, id, ui } = mod.manifest
				const command = mod.hidden?.includes("commands") ? undefined : ui?.commands?.[0]
				const expandTitle =
					command === undefined
						? undefined
						: (surface === "littleArc" ? "Pop out " : "Open ") + command.title
				const slot = h
					.extension(ModCompactSlot, {
						name,
						expandTitle,
						expandGlyph:
							command === undefined
								? undefined
								: surface === "littleArc"
									? "expand"
									: "chevron-down",
					})
					.key(id)
					.children(
						ModFrame(h, browser.activeProfileId, mod, surface, {
							width: ui?.[surface]?.width ?? 28,
							height: 28,
						}),
					)
				return command === undefined ? slot : slot.on("expand", () => open(id, command.id))
			}),
		)
}
