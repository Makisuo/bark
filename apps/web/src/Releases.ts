import type { View } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { marked, type Token, type Tokens } from "marked"
import { Icon, Mark } from "./Icon.ts"
import { releasePath, RELEASES_PATH, RELEASES_URL, SITE_URL } from "./release.ts"
import archiveData from "./releases.json" with { type: "json" }
import { Footer, SiteNav, HOME_PATH, pageHead } from "./Site.ts"

const { releases, stable } = archiveData
type Release = (typeof releases)[number]
const latest = releases.find((release) => release.version === stable)
if (!latest) throw new Error("Missing stable release")

const date = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
})
const Published = <M>(h: Html.H<M>, release: Release) =>
	h.time.attr("datetime", release.published).children(date.format(new Date(release.published)))

/** Only create elements we recognise. Raw HTML in GitHub notes is plain text here. */
const Notes = <M>(h: Html.H<M>, tokens: Token[] = []): Array<string | View.Content<M>> =>
	tokens.flatMap<string | View.Content<M>>((token, index) => {
		const key = String(index)
		switch (token.type) {
			case "space":
			case "def":
				return []
			case "heading":
				return h.h2.key(key).children(Notes(h, token.tokens))
			case "paragraph":
				return h.p.key(key).children(Notes(h, token.tokens))
			case "strong":
				return h.strong.key(key).children(Notes(h, token.tokens))
			case "em":
				return h.em.key(key).children(Notes(h, token.tokens))
			case "codespan":
				return h.code.key(key).children(token.text)
			case "code":
				return h.pre.key(key).children(h.code(token.text))
			case "br":
				return h.br.key(key)
			case "text":
				return token.tokens ? Notes(h, token.tokens) : token.text
			case "link":
				return /^https?:\/\//i.test(token.href)
					? h.a.key(key).attr("href", token.href).children(Notes(h, token.tokens))
					: Notes(h, token.tokens)
			case "list":
				return (token.ordered ? h.ol : h.ul)
					.key(key)
					.children(
						token.items.map((item: Tokens.ListItem, i: number) =>
							h.li.key(String(i)).children(Notes(h, item.tokens ?? [])),
						),
					)
			default:
				return token.raw
		}
	})

const Cover = <M>(h: Html.H<M>, release: Release, featured: boolean) =>
	h.div
		.class("release-cover", release.beta && "is-beta")
		.children(
			h.div.class("landscape").attr("aria-hidden", "true").children(Mark(h)),
			h.div
				.class("cover-copy")
				.children(
					h.div
						.class("release-meta")
						.children(
							h.span(
								release.beta
									? "Beta"
									: release.version === stable
										? "Latest stable"
										: "Stable",
							),
							Published(h, release),
						),
					(featured ? h.h2 : h.h1).children(`Bark ${release.version}`),
					h.p(release.title),
					featured &&
						h.a
							.class("button")
							.attr("href", releasePath(release.version))
							.children("Read release notes", h.span.attr("aria-hidden", "true").children("→")),
				),
		)

const Archive = <M>(h: Html.H<M>, featured: Release) =>
	h.main.class("wrap", "releases").children(
		h.h1("Releases"),
		Cover(h, featured, true),
		h.div.class("archive-bar").children(
			h.h2("Release history"),
			h.div
				.class("release-filters")
				.attrs({ role: "radiogroup", "aria-label": "Release channel" })
				.children(
					["All", "Stable", "Beta"].map((channel) =>
						h.label
							.key(channel)
							.children(
								h.input
									.attrs({ type: "radio", name: "channel", value: channel })
									.checked(channel === "All"),
								h.span(channel),
							),
					),
				),
		),
		h.ul.class("archive").children(
			releases.map((release) =>
				h.li
					.key(release.version)
					.class(release.beta ? "is-beta" : "is-stable")
					.children(
						h.a
							.attr("href", releasePath(release.version))
							.children(
								h.span.class("version").children(release.version),
								h.span.class("channel").children(release.beta ? "Beta" : "Stable"),
								h.span.class("release-title").children(release.title),
								Published(h, release),
								h.span.class("chevron").attr("aria-hidden", "true"),
							),
					),
			),
		),
	)

const Detail = <M>(h: Html.H<M>, release: Release) => {
	const index = releases.findIndex((item) => item.version === release.version)
	const older = index < 0 ? undefined : releases[index + 1]
	const newer = releases[index - 1]
	return h.main.class("wrap", "releases").children(
		h.a.class("back-link").attr("href", RELEASES_PATH).children("← All releases"),
		h.article.children(
			Cover(h, release, false),
			h.div.class("release-notes").children(
				Notes(h, marked.lexer(release.notes || "No release notes were published for this version.")),
				h.a
					.class("release-files")
					.attr("href", `${RELEASES_URL}/tag/v${release.version}`)
					.children(Icon(h, "github"), "View release and downloads on GitHub ↗"),
				h.nav
					.class("adjacent")
					.attr("aria-label", "More releases")
					.children(
						older &&
							h.a
								.attr("href", releasePath(older.version))
								.children(h.span("← Older"), `Bark ${older.version}`),
						newer &&
							h.a
								.class("newer")
								.attr("href", releasePath(newer.version))
								.children(h.span("Newer →"), `Bark ${newer.version}`),
					),
			),
		),
	)
}

const ReleaseDef = Html.component({ name: "Releases", model: Schema.Struct({}), message: Schema.Never })
export const releasePage = (release?: Release) => {
	const title = release
		? `Bark ${release.version}${release.beta ? " Beta" : ""} · ${release.title}`
		: "Releases · Bark"
	const description = release
		? `What’s new in Bark ${release.version} — ${release.title}`
		: "Browse stable and beta releases of Bark, with changes, fixes and downloads for every version."
	const url = SITE_URL + (release ? releasePath(release.version) : RELEASES_PATH)
	return ReleaseDef.make({
		init: () => ({}),
		update: {},
		head: () => pageHead({ title, description, url, type: release ? "article" : "website" }),
		view: (h) =>
			h.div
				.class("site")
				.children(
					SiteNav(h),
					release ? Detail(h, release) : Archive(h, latest),
					Footer(h, HOME_PATH),
				),
	})
}
