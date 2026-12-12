/**
 * What every page of the site has: the icons in its head and the footer at its foot. The pages are the
 * landing page (`Page.ts`) and the privacy policy (`Privacy.ts`); links between them are relative, so the
 * built site works from any folder.
 */
import { HtmlHead } from "@effect/ui/html"
import type { Html } from "@effect/ui/html"
import { Icon, Mark } from "./Icon.ts"
import { ISSUES_URL, PRIVACY_PATH, RELEASES_URL } from "./release.ts"

/**
 * The page's icons: the mark, light or dark as the system is, for the browsers that take an SVG; the app
 * icon for the rest; and the one iOS puts on a home screen (`scripts/icons.sh` draws the PNGs).
 */
export const siteIcons = () => [
	HtmlHead.link({ key: "icon-svg", rel: "icon", href: "favicon.svg", type: "image/svg+xml" }),
	HtmlHead.link({ key: "icon-32", rel: "icon", href: "icon-32.png", type: "image/png", sizes: "32x32" }),
	HtmlHead.link({
		key: "icon-192",
		rel: "icon",
		href: "icon-192.png",
		type: "image/png",
		sizes: "192x192",
	}),
	HtmlHead.link({ rel: "apple-touch-icon", href: "apple-touch-icon.png", sizes: "180x180" }),
]

/** Bark's source code. */
const SOURCE_URL = "https://github.com/Makisuo/bark"

/** The maker of Bark on X. */
const X_URL = "https://x.com/Makisuo"

/** Bark's source, as an icon in the navigation; on a phone, where the words go, it stays. */
export const GitHubLink = <M>(h: Html.H<M>) =>
	h.a
		.class("nav-link", "nav-icon")
		.attr("href", SOURCE_URL)
		.attr("aria-label", "Bark on GitHub")
		.children(Icon(h, "github"))

/** Where the landing page is, from a page beside it. */
export const HOME_PATH = "./"

/**
 * The foot of every page: Bark, the word about Arc, and the links a reader looks for at the bottom. `home`
 * is where the mark goes: the top of the landing page, or the landing page from another.
 */
export const Footer = <M>(h: Html.H<M>, home: string) =>
	h.footer
		.class("footer")
		.children(
			h.div
				.class("wrap")
				.children(
					h.a.class("brand").attr("href", home).children(Mark(h), "Bark"),
					h.p(
						"Arc is a trademark of The Browser Company of New York. Bark is an independent project and is not affiliated with it.",
					),
					h.nav
						.class("footer-links")
						.attr("aria-label", "About Bark")
						.children(
							h.a.attr("href", PRIVACY_PATH).children("Privacy"),
							h.a.attr("href", RELEASES_URL).children("Changelog"),
							h.a.attr("href", ISSUES_URL).children("Support"),
							h.a.attr("href", SOURCE_URL).children("GitHub"),
							h.a.attr("href", X_URL).children("X (Twitter)"),
						),
				),
		)
