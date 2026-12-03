/**
 * The requests to sign in (HTTP authentication) waiting for the person to answer. Chromium holds the
 * page's load until its callback is called, so each one here keeps its callback and is answered exactly
 * once: with what was typed, or cancelled (no arguments) when the prompt is cancelled or the page goes.
 * Without Electron, so it is tested on its own; `browser.ts` shows a tab's first request when it shows.
 */
import { type Credentials, SignInId, type SignInPrompt, type TabId } from "@bark/protocol"

export interface SignInRequest extends SignInPrompt {
	readonly tab: TabId
}

/** Chromium's `login` callback: a username and password sign in, nothing cancels. */
export type SignInCallback = (username?: string, password?: string) => void

interface Held extends SignInRequest {
	readonly respond: SignInCallback
}

export const makeSignIns = () => {
	/** In the order they were asked, so a tab's requests come one after another. */
	let held: Array<Held> = []
	let lastId = 0

	/** Takes the request out before answering it, so an answer never reaches Chromium twice. */
	const answer = (request: Held, credentials: Credentials | null) => {
		held = held.filter((each) => each !== request)
		if (credentials === null) request.respond()
		else request.respond(credentials.username, credentials.password)
	}

	return {
		add: (request: Omit<SignInRequest, "id">, respond: SignInCallback): SignInRequest => {
			lastId += 1
			const added: Held = { ...request, id: SignInId.make(String(lastId)), respond }
			held = [...held, added]
			return added
		},
		/** The tab's request to show now: the first it made that is still waiting. */
		first: (tab: TabId): SignInRequest | undefined => held.find((each) => each.tab === tab),
		/** Signs in with `credentials`, or cancels with `null`; a request already answered is left alone. */
		answer: (id: SignInId, credentials: Credentials | null) => {
			const request = held.find((each) => each.id === id)
			if (request !== undefined) answer(request, credentials)
		},
		/** The tab's page went (it closed, slept or crashed): its requests are cancelled. */
		forget: (tab: TabId) => {
			for (const request of held.filter((each) => each.tab === tab)) answer(request, null)
		},
	}
}
