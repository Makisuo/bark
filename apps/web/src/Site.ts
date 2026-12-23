/**
 * What every page of the site has: its head, with its icons and what search engines read, and the footer.
 * Links are relative to the site root, including on nested pages where the template sets a base URL.
 */
import { Head } from "@effect/ui"
import { HtmlHead } from "@effect/ui/html"
import type { Html } from "@effect/ui/html"
import { Icon, Mark } from "./Icon.ts"
import { ISSUES_URL, PRIVACY_PATH, RELEASES_PATH, SITE_URL } from "./release.ts"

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

/** The hero, as a link to the site is pictured where it is shared (`public/og.jpg`). */
export const SHARE_IMAGE = `${SITE_URL}og.jpg`

/** What search engines and shared links read of a page they may list, at `url`, its one address. */
export const pageHead = (page: {
	readonly title: string
	readonly description: string
	readonly url: string
	readonly type?: "website" | "article"
}) => [
	Head.title(page.title),
	HtmlHead.lang("en"),
	HtmlHead.meta({ name: "description", content: page.description }),
	HtmlHead.meta({ property: "og:site_name", content: "Bark" }),
	HtmlHead.meta({ property: "og:title", content: page.title }),
	HtmlHead.meta({ property: "og:description", content: page.description }),
	HtmlHead.meta({ property: "og:type", content: page.type ?? "website" }),
	HtmlHead.meta({ property: "og:url", content: page.url }),
	HtmlHead.meta({ property: "og:image", content: SHARE_IMAGE }),
	HtmlHead.meta({ property: "og:image:width", content: "1200" }),
	HtmlHead.meta({ property: "og:image:height", content: "630" }),
	HtmlHead.meta({ name: "twitter:card", content: "summary_large_image" }),
	HtmlHead.link({ rel: "canonical", href: page.url }),
	...siteIcons(),
]

/** Bark's source code, as `@bark/protocol`'s `SOURCE_URL` names it for the app. */
export const SOURCE_URL = "https://github.com/Makisuo/bark"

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

export const SiteNav = <M>(h: Html.H<M>) =>
	h.header.class("nav").children(
		h.nav
			.class("nav-bar")
			.attr("aria-label", "Bark")
			.children(
				h.a.class("brand").attr("href", HOME_PATH).children(Mark(h), "Bark"),
				GitHubLink(h),
				h.a.class("button", "small").attr("href", `${HOME_PATH}#download`).children("Download"),
			),
	)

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
							h.a.attr("href", RELEASES_PATH).children("Changelog"),
							h.a.attr("href", ISSUES_URL).children("Support"),
							h.a.attr("href", SOURCE_URL).children("GitHub"),
							h.a.attr("href", X_URL).children("X (Twitter)"),
						),
				),
		)
