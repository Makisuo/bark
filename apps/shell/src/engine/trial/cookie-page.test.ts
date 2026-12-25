import { expect, it } from "vitest"
import { Effect } from "effect"
import { runInNewContext } from "node:vm"
import { cookiesShownAt } from "./cookie-page.ts"

const before = "http://localhost:1/cookies"
const after = "http://127.0.0.1:1/cookies"

/** A document of the check site at `href`, whose request carried `cookies`. */
const shown = (href: string, cookies: string, readyState = "complete") => ({
	location: { href },
	document: { readyState, getElementById: () => ({ textContent: cookies }) },
})

/** A page that ran the script in `ran`, and that Bark has at `after` and loaded by the time it reads the reply. */
const arrived = (ran: ReturnType<typeof shown>) => ({
	run: (code: string) => Effect.sync((): unknown => runInNewContext(code, ran)),
	url: () => after,
	isLoading: () => false,
})

const read = (ran: ReturnType<typeof shown>) => Effect.runPromise(cookiesShownAt(arrived(ran), after))

it("reads what the page's own request carried", async () => {
	expect(await read(shown(after, "signed=in"))).toBe("signed=in")
	expect(await read(shown(after, ""))).toBe("")
})

it("takes no answer from the page before, read as the next one arrived", async () => {
	expect(await read(shown(before, ""))).toBeNull()
})

it("takes no answer from a page not yet read whole", async () => {
	expect(await read(shown(after, "", "loading"))).toBeNull()
})
