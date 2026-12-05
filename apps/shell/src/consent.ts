/**
 * Whether Bark may send what it records yet (`telemetry.ts`). Nothing leaves before the user has seen the
 * choice: a first launch asks on the onboarding's welcome, and until it is answered what is recorded is
 * held here, to go once sharing is chosen and be dropped if it is not. An install from before there was a
 * question keeps the choice it had (`savedTelemetry`). Pure, so it is tested without Electron.
 */

/** The user's choice: whether they were asked, and what they said. */
export interface Consent {
	/** Whether the user has chosen, on the onboarding's welcome or in Settings. */
	readonly asked: boolean
	/** Whether they let Bark share how it is used; before they are asked, what the welcome offers. */
	readonly enabled: boolean
}

/** The most held before the user has chosen: a launch's worth, so an unanswered welcome cannot grow it. */
export const MAX_HELD = 200

/** Holds what is recorded until the user has chosen, and lets it go when they have. */
export const makeConsentGate = <A>(initial: Consent) => {
	let consent = initial
	let held: Array<A> = []
	const sharing = () => consent.asked && consent.enabled
	return {
		consent: () => consent,
		/** Whether what is recorded is sent: only once the user has chosen to share. */
		sharing,
		/**
		 * What is recorded: to send now when the user shares, or nothing. Before they have chosen it is held,
		 * up to `MAX_HELD`; once they chose not to share it is dropped.
		 */
		offer: (item: A): ReadonlyArray<A> => {
			if (sharing()) return [item]
			if (!consent.asked && held.length < MAX_HELD) held.push(item)
			return []
		},
		/** The user chose. What was held, to send now if they share, and dropped if they do not. */
		decide: (enabled: boolean): ReadonlyArray<A> => {
			const released = enabled ? held : []
			held = []
			consent = { asked: true, enabled }
			return released
		},
	}
}
