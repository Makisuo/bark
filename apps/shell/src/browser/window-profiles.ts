/** Which profile each window shows. A profile may be on screen in several at once. */
import type { WindowId } from "@bark/browser-state"
import type { ProfileId } from "@bark/protocol"

export const makeWindowProfiles = <P extends { readonly id: ProfileId }>() => {
	const shown = new Map<WindowId, P>()
	return {
		show: (window: WindowId, profile: P) => {
			shown.set(window, profile)
		},
		shownIn: (window: WindowId): P | undefined => shown.get(window),
		/** Whether any window shows the profile. */
		isShown: (id: ProfileId) => [...shown.values()].some((profile) => profile.id === id),
	}
}
