/**
 * Extensions' side panels (`chrome.sidePanel`): an extension's page docked beside a profile's tabs while the
 * profile is on screen. A profile has at most one open, as a Chrome window does; another profile's stays
 * alive out of sight.
 */
import { type ContextMenuRequest, type Page, type PageEvent, SidePanelRequest, type View } from "@bark/engine"
import { Effect, type Fiber, Match } from "effect"
import type { OpenSidePanel, Profile } from "../browser-model.ts"

export interface SidePanelsOptions {
	/** Whether the window is closing or gone. */
	readonly tearingDown: () => boolean
	/** Whether the profile is still the browser's. */
	readonly has: (owner: Profile) => boolean
	/** The profile on screen. */
	readonly profile: () => Profile
	/** Whether anything is over the pages (an overlay, a page's own full screen), which keeps the keyboard. */
	readonly covered: () => boolean
	/** A page view of `owner`'s for an extension page, on its way to `url`: Chromium's, which runs them. */
	readonly createView: (owner: Profile, url: string) => View
	readonly isWebLink: (url: string) => boolean
	readonly opensFromPage: (url: string) => boolean
	readonly openTab: (owner: Profile, url: string, activate: boolean) => void
	readonly openLink: (owner: Profile, url: string, activate: boolean) => void
	/** Hears a person's presses on the page, and opens its link clicks with `open`. */
	readonly hearLinks: (
		contents: Page,
		owner: Profile,
		open: (target: string, activate: boolean) => void,
	) => void
	readonly watch: (contents: Page, handle: (event: PageEvent) => Effect.Effect<void>) => Fiber.Fiber<void>
	readonly contextMenu: (contents: Page, request: ContextMenuRequest, owner: Profile) => void
	/** Takes the view out of the window and closes its page. */
	readonly closeView: (view: View) => void
	/** The panel of the profile on screen came or went: the window is laid out and the UI told. */
	readonly changed: () => void
}

export const makeSidePanels = (options: SidePanelsOptions) => {
	const { tearingDown, has, profile, covered, createView, closeView, changed } = options
	const panels = new Map<Profile, OpenSidePanel>()

	/** Takes `owner`'s side panel away and closes its page; the tabs take its room back. */
	const close = (owner: Profile) => {
		const open = panels.get(owner)
		if (open === undefined) return
		panels.delete(owner)
		open.watcher.interruptUnsafe()
		closeView(open.view)
		if (owner !== profile() || tearingDown()) return
		changed()
	}

	/**
	 * Docks the extension's side panel, showing `url`, beside `owner`'s tabs, in place of any other
	 * extension's. One already open goes to `url` if it shows another page.
	 */
	const open = (owner: Profile, extension: string, url: string) => {
		if (tearingDown() || !has(owner) || !owner.session.extensions.has(extension)) return
		const shown = panels.get(owner)
		if (shown?.extension === extension) {
			if (shown.view.page.url() !== url) shown.view.page.load(url)
			if (owner === profile() && !covered()) shown.view.page.focus()
			return
		}
		close(owner)
		const view = createView(owner, url)
		view.setBorderRadius(10)
		const contents = view.page
		const current = () => panels.get(owner)?.view === view
		contents.handle({
			// Keep the extension's header over its own pages only.
			navigate: (target) => {
				if (target.startsWith(`chrome-extension://${extension}/`)) return "Allow"
				if (current() && options.isWebLink(target))
					options.openTab(owner, target, owner === profile())
				return "Deny"
			},
			// A link in the panel that opens a tab opens one in its profile, as a link in a popup does.
			openWindow: (target, disposition) => {
				if (!options.opensFromPage(target)) return "Deny"
				if (disposition === "NewWindow") return "Allow"
				options.openLink(owner, target, disposition !== "BackgroundTab")
				return "Deny"
			},
		})
		// Only the panel on screen: another profile's stays alive out of sight.
		options.hearLinks(contents, owner, (target, activate) => {
			if (current() && owner === profile()) options.openLink(owner, target, activate)
		})
		const watcher = options.watch(contents, (event) =>
			Effect.sync(() =>
				Match.value(event).pipe(
					Match.tags({
						ContextMenu: ({ request }) => {
							if (current()) options.contextMenu(contents, request, owner)
						},
						// The page closed itself (`window.close()`), as a panel's close button may do.
						Destroyed: () => {
							if (current()) close(owner)
						},
					}),
					Match.orElse(() => undefined),
				),
			),
		)
		const extensions = owner.session.extensions
		const icon = extensions.icon(extension, 32)
		panels.set(owner, {
			extension,
			name: extensions.list().find(({ id }) => id === extension)?.name ?? extension,
			icon: icon === undefined ? "" : `data:image/png;base64,${Buffer.from(icon).toString("base64")}`,
			view,
			watcher,
		})
		if (owner !== profile()) return
		changed()
		if (!covered()) contents.focus()
	}

	return {
		/** `owner`'s open panel, if it has one. */
		of: (owner: Profile) => panels.get(owner),
		open,
		close,
		/** Closes every profile's panel, as the browser goes. */
		closeAll: () => {
			for (const owner of [...panels.keys()]) close(owner)
		},
		/** An extension of `owner`'s was removed or turned off: its side panel goes with it. */
		extensionsChanged: (owner: Profile) => {
			const panel = panels.get(owner)
			if (panel !== undefined && !owner.session.extensions.has(panel.extension)) close(owner)
		},
		/** What an extension of `owner`'s asks of its side panel (`chrome.sidePanel`, its toolbar button). */
		answer: (owner: Profile, request: SidePanelRequest) =>
			SidePanelRequest.$match(request, {
				Toggle: ({ extension, url }) =>
					panels.get(owner)?.extension === extension ? close(owner) : open(owner, extension, url),
				Open: ({ extension, url }) => open(owner, extension, url),
				Navigate: ({ extension, url }) => {
					const shown = panels.get(owner)
					if (shown?.extension === extension && shown.view.page.url() !== url)
						shown.view.page.load(url)
				},
				Close: ({ extension }) => {
					if (panels.get(owner)?.extension === extension) close(owner)
				},
			}),
	}
}
