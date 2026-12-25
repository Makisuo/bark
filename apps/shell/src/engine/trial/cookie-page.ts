import type { Page } from "@bark/engine"
import { Effect } from "effect"

/** What the check site's server was sent for the page at `url`, or null until that page is there and loaded. */
export const cookiesShownAt = (page: Pick<Page, "isLoading" | "run" | "url">, url: string) =>
	page
		.run(`document.getElementById("cookies")?.textContent ?? null`)
		.pipe(
			Effect.map((cookies) =>
				page.url() === url && !page.isLoading() && typeof cookies === "string" ? cookies : null,
			),
		)
