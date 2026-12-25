import type { Page } from "@bark/engine"
import { Effect } from "effect"

/**
 * What the check site's server was sent for the page at `url`, or null until that page is there and loaded.
 * The document says which page it is: a script can run in the page before, and Bark be at `url` by the time
 * its answer is read.
 */
export const cookiesShownAt = (page: Pick<Page, "isLoading" | "run" | "url">, url: string) =>
	page
		.run(
			`location.href === ${JSON.stringify(url)} && document.readyState === "complete" ? (document.getElementById("cookies")?.textContent ?? null) : null`,
		)
		.pipe(
			Effect.map((cookies) =>
				page.url() === url && !page.isLoading() && typeof cookies === "string" ? cookies : null,
			),
		)
