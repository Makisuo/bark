/** Deliver one snapshot per pass. Sending can synchronously queue another publication.
 * A reloaded overlay needs both its page baseline and its separate palette streams reset. */
import type { Page } from "@bark/engine"
import {
	type BrowserState,
	Channel,
	type HistorySnapshot,
	HistoryUpdate,
	historyUpdate,
	modCommand,
	PaletteMemory,
} from "@bark/protocol"
import { Schema } from "effect"
import type { Profile, LittleArcWindow, ModWindowPanel } from "../browser-model.ts"
import { withProviderState } from "../mod-provider.ts"
import { makeUiUpdates } from "../ui-updates.ts"

const encodeHistory = Schema.encodeSync(HistoryUpdate)
const encodePaletteMemory = Schema.encodeSync(PaletteMemory)

interface PublisherOptions {
	readonly current: () => Profile
	readonly tearingDown: () => boolean
	readonly state: () => BrowserState
	readonly ui: Page
	readonly overlay: Page
	readonly littleArcs: ReadonlyMap<string, LittleArcWindow>
	readonly modWindows: ReadonlyMap<Page, ModWindowPanel>
	readonly paletteOpen: () => boolean
	readonly prepare: () => void
	/** The state about to be sent: what the window itself keeps of it follows here. */
	readonly built: (state: BrowserState) => void
	readonly settleIcons: () => void
	readonly notifyChange: () => void
}

/** Finish the current delivery before sending again, even if several listeners request it. */
export const makePublishLoop = (tearingDown: () => boolean, send: () => void) => {
	let sending = false
	let pendingSend = false
	return () => {
		if (tearingDown()) return
		if (sending) {
			pendingSend = true
			return
		}
		sending = true
		try {
			do {
				pendingSend = false
				send()
			} while (pendingSend && !tearingDown())
		} finally {
			sending = false
		}
	}
}

export const makeStatePublisher = ({
	current,
	tearingDown,
	state,
	ui,
	overlay,
	littleArcs,
	modWindows,
	paletteOpen,
	prepare,
	built,
	settleIcons,
	notifyChange,
}: PublisherOptions) => {
	/** The history the overlay holds, which the next is sent as changes to. */
	let sentHistory: HistorySnapshot | null = null
	let sentPalette: PaletteMemory | null = null
	const updates = makeUiUpdates()

	const sendState = makePublishLoop(tearingDown, () => {
		const cur = current()
		prepare()
		const snapshot = state()
		built(snapshot)
		settleIcons()

		if (paletteOpen() && sentHistory?.history !== cur.history) {
			const { update, held } = historyUpdate(sentHistory, cur.history)
			sentHistory = held
			overlay.send(Channel.history, encodeHistory(update))
		}
		if (paletteOpen() && sentPalette !== cur.palette) {
			sentPalette = cur.palette
			overlay.send(Channel.paletteMemory, encodePaletteMemory(cur.palette))
		}
		const recipients = new Map<Profile, Page[]>([[cur, [ui, overlay]]])
		const add = (owner: Profile, page: Page) => {
			const pages = recipients.get(owner)
			if (pages) pages.push(page)
			else recipients.set(owner, [page])
		}
		for (const { toolbar, owner } of littleArcs.values()) add(owner, toolbar.page)
		const staleModWindows: Array<() => void> = []
		for (const [page, panel] of modWindows) {
			if (!modCommand(panel.owner.mods.find(panel.id), panel.command)) {
				if (!panel.window.isDestroyed()) staleModWindows.push(() => panel.window.close())
			} else if (!page.isDestroyed()) add(panel.owner, page)
		}
		for (const [owner, pages] of recipients)
			updates.send(
				pages,
				owner === cur
					? snapshot
					: {
							...snapshot,
							activeProfileId: owner.id,
							themeId: owner.themeId,
							extensionInstall: owner.extensionInstall,
							mods: withProviderState(
								owner.mods.views(),
								owner.session.extensions,
								owner.extensionInstall,
							),
						},
			)
		for (const closeStale of staleModWindows) closeStale()
		notifyChange()
	})

	const resetPage = (page: Page) => {
		updates.reset(page)
		if (page === overlay) {
			sentHistory = null
			sentPalette = null
		}
	}

	return { sendState, resetPage }
}
