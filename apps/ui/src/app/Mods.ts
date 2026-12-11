import { styled } from "@bark/mod-ui/html-style"
import { providerControl, type ModView, type ProfileId } from "@bark/protocol"
import { listingFor } from "../mods/store.ts"
import { ModFrame } from "./Widget.ts"
import { Icon } from "../Icon.ts"
import { AppMessage, type H } from "./def.ts"

const ProviderButton = (h: H, profile: ProfileId, mod: ModView) => {
	const control = providerControl(mod)
	if (!control) return null
	const { title, action } = control
	const button = h.button
		.class("mod-provider")
		.attr("title", mod.providerVersion ? `1Password extension ${mod.providerVersion}` : title)
		.children(Icon(h, "key"), h.span.children(title), Icon(h, "chevron-right"))
	return action === null
		? button.disabled(true)
		: button.on("click", AppMessage.ClickedModProvider({ profile, id: mod.manifest.id, action }))
}

export const SidebarMods = (
	h: H,
	profile: ProfileId,
	mods: ReadonlyArray<ModView>,
	position: "abovePins" | "belowPins",
) =>
	mods
		.filter(
			({ manifest, enabled, hidden }) =>
				enabled &&
				!hidden?.includes("sidebar") &&
				(manifest.sidebar || manifest.ui?.sidebar || manifest.provider) &&
				(manifest.sidebar?.position ?? "abovePins") === position,
		)
		.map((mod) => {
			if (mod.manifest.provider) return ProviderButton(h, profile, mod)
			const {
				manifest: { name, id, sidebar },
				rows,
				status,
			} = mod
			const listing = listingFor(id)
			const widget = mod.manifest.ui?.sidebar ?? sidebar?.widget
			return styled(h.section, { background: "key", radius: 10, padding: "xs" })
				.key(JSON.stringify([profile, id]))
				.class("sidebar-mod", rows.length > 1 && "mod-list")
				.attr("aria-label", name)
				.children(
					styled(h.div, { layout: "row", gap: "sm", font: "label", foreground: "muted" })
						.class("mod-header")
						.children(
							listing && Icon(h, listing.glyph),
							h.span.class("live-folder-name").children(name),
							status === "Failed" &&
								styled(h.span, { font: "small" })
									.attr("role", "status")
									.children(rows.length ? "Out of date" : "Unavailable"),
							sidebar?.source &&
								(status === "Loading"
									? h.span
											.class("live-folder-spinner")
											.attrs({ role: "status", "aria-label": "Refreshing" })
									: h.button
											.class("live-folder-key")
											.attrs({
												"aria-label": `Refresh ${name}`,
												title: `Refresh · every ${sidebar.source.minutes} min`,
											})
											.on("click", AppMessage.ClickedModRefresh({ profile, id }))
											.children(Icon(h, "reload"))),
						),
					widget
						? ModFrame(h, profile, mod, "sidebar", { height: widget.height + "px" })
						: status === "Loading" &&
								!rows.length &&
								h.div.class("mod-row", "mod-pending").children("Refreshing…"),
					!widget &&
						rows.map(({ text, url }) =>
							url === null
								? h.div.class("mod-row").attr("title", text).children(text)
								: h.button
										.class("mod-row")
										.attr("title", `${text}\n${url}`)
										.on("click", AppMessage.ClickedModLink({ profile, id, url }))
										.children(text),
						),
				)
		})
