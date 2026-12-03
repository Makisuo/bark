/**
 * What the page drawn in a tab's place says when its page could not load or crashed (`Tab.problem`), in
 * the words Chrome's error pages use for the net errors people meet most. Pure, so it is tested alone.
 */
import type { PageProblem } from "@bark/protocol"
import { Match } from "effect"

export interface ProblemText {
	readonly title: string
	readonly detail: string
	/** The button that loads the page again. */
	readonly action: string
	/** Chromium's name for the error, shown small for whoever needs it; `null` for a crash. */
	readonly code: string | null
}

/** Chromium's net errors (`net/base/net_error_list.h`) that get their own words. */
const NET_ERRORS = new Map<number, Pick<ProblemText, "title" | "detail">>([
	[-105, { title: "This site can’t be found", detail: "Check the address for a typo, then try again." }],
	[-106, { title: "You’re offline", detail: "Check your connection to the internet, then try again." }],
	[-102, { title: "This site refused to connect", detail: "It may be down, or not take visitors here." }],
	[
		-118,
		{ title: "This site took too long to respond", detail: "It may be busy or down. Try again soon." },
	],
	[-7, { title: "This site took too long to respond", detail: "It may be busy or down. Try again soon." }],
	[-101, { title: "The connection was reset", detail: "Something cut it off. Try again." }],
	[-100, { title: "The connection was closed", detail: "The site hung up before it answered. Try again." }],
	[-21, { title: "Your network changed", detail: "Try again now that you’re connected." }],
	[-109, { title: "This address can’t be reached", detail: "Check the address, then try again." }],
	[-6, { title: "This file can’t be found", detail: "It may have been moved or deleted." }],
])

/** Chromium's certificate errors are -200 to -299. */
const isCertificateError = (code: number) => code <= -200 && code > -300

export const problemText = (problem: PageProblem): ProblemText =>
	Match.valueTags(problem, {
		Crashed: () => ({
			title: "This page crashed",
			detail: "Something went wrong while showing it. Reload it to try again.",
			action: "Reload",
			code: null,
		}),
		LoadFailed: ({ code, description }) => {
			const known = isCertificateError(code)
				? {
						title: "This site’s connection isn’t private",
						detail: "Its certificate isn’t trusted, so the page wasn’t loaded.",
					}
				: (NET_ERRORS.get(code) ?? {
						title: "This page couldn’t load",
						detail: "Something went wrong reaching it. Try again.",
					})
			return { ...known, action: "Try Again", code: description === "" ? String(code) : description }
		},
	})
