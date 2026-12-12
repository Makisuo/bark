/**
 * The privacy policy, at `/privacy`: what Bark keeps on the computer, what it sends if the user lets it,
 * and where that goes. It says what the code does, so it changes with it: the events are
 * `apps/shell/src/usage.ts` and `telemetry.ts`, the scrubbing `scrub.ts`, the question `consent.ts`, the
 * proxy `apps/events`. The app links here (`PRIVACY_URL` in `@bark/protocol`), from the onboarding's
 * welcome and Settings ▸ Privacy.
 *
 * It is static: `scripts/prerender.ts` renders it into `dist/privacy.html` with no script, since nothing
 * on it is touched.
 *
 * TODO(owner): how long Maple keeps events, spans and logs, and whether Bark's organization there sets a
 * shorter retention; the section "Where it goes" says it is not settled.
 * TODO(owner): a private address for deletion requests, if GitHub issues should not be the only one.
 */
import { Head, type View } from "@effect/ui"
import { Html, HtmlHead } from "@effect/ui/html"
import { Schema } from "effect"
import { Mark } from "./Icon.ts"
import { ISSUES_URL, PRIVACY_PATH, RELEASES_URL, SITE_URL } from "./release.ts"
import { Footer, GitHubLink, HOME_PATH, siteIcons } from "./Site.ts"

const TITLE = "Privacy · Bark"
const DESCRIPTION =
	"What Bark keeps on your computer, the anonymous usage it sends only if you let it, and where that goes."

/** When the policy last changed: what it says changed with the code that day. */
const UPDATED = "6 December 2026"

const PrivacyDef = Html.component({ name: "Privacy", model: Schema.Struct({}), message: Schema.Never })

/** A part of the policy, under its heading, which names it. */
const Section = <M>(h: Html.H<M>, id: string, title: string, ...children: ReadonlyArray<View.Input<M>>) =>
	h.section
		.class("policy-section")
		.attr("aria-labelledby", id)
		.children(h.h2.attr("id", id).children(title), ...children)

const Code = <M>(h: Html.H<M>, text: string) => h.code.children(text)

/** The events Bark sends, each with what it carries (`usage.ts` and `telemetry.ts` in the shell). */
const EVENTS: ReadonlyArray<readonly [name: string, carries: string]> = [
	["app_installed", "The version, the first time an install sends anything."],
	["app_updated", "The version it was and the version it is now."],
	[
		"app_launched",
		"Counts, at each launch: profiles, Favorites, pinned and Today tabs, folders, live folders, extensions and themes. And how it is set up: where the address bar is, whether the sidebar shows, whether Bark is the default browser and whether agent control is on.",
	],
	[
		"command_used",
		"Which of the browser's controls was used, by Bark's own name for it (MoveTab, OpenPalette, SetThemeMode…), and the fixed word it chose where there is one: a zone, a palette mode, a permission and its setting, a theme mode, a direction. Frequent ones such as selecting or closing a tab are not counted.",
	],
	[
		"action_used",
		"Which of the browser's actions ran (TogglePin, NewTab…), and whether from the menu or the window.",
	],
	["agent_connected", "Nothing but that an agent connected to the browser."],
	[
		"process_gone",
		"Which kind of Chromium process stopped unexpectedly (tab, GPU, utility…) and the fixed reason Chromium reported.",
	],
]

/** What every string in Bark's spans and logs is put through before it leaves (`scrub.ts`). */
const SCRUBBED: ReadonlyArray<string> = [
	"Bark's profile folder reads <userData>, the app's own folder <app>, and your home folder ~.",
	"Any other path where your files are (a home, a disk, a temporary folder) is replaced whole, file name included.",
	"A web address keeps only its scheme (https://), and its host only when it is one Bark talks to itself: GitHub, barkbrowser.com, and the Chrome Web Store and the Google server extensions download from.",
	"IP addresses, email addresses and the host a failed connection tried to reach are replaced.",
	"Attributes about the machine and the process (host name, user name, command line, process id) and a request's path, query, headers and addresses are left out.",
	"Each piece of text is cut at 8,192 characters.",
]

const NEVER: ReadonlyArray<string> = [
	"The pages you visit, their addresses or titles, or anything on them.",
	"Anything you type: addresses, searches, forms, passwords.",
	"Your history, bookmarks, tabs, cookies or sign-ins.",
	"The names of your profiles, folders or files, or which extensions you have.",
	"Your name, email or any account: Bark has no accounts.",
]

const List = <M>(h: Html.H<M>, items: ReadonlyArray<string>) =>
	h.ul.class("policy-list").children(items.map((item) => h.li.key(item).children(item)))

const Events = <M>(h: Html.H<M>) =>
	h.dl
		.class("policy-events")
		.children(
			EVENTS.flatMap(([name, carries]) => [
				h.dt.key(`${name}-name`).children(Code(h, name)),
				h.dd.key(`${name}-carries`).children(carries),
			]),
		)

const External = <M>(h: Html.H<M>, href: string, text: string) => h.a.attr("href", href).children(text)

const Policy = <M>(h: Html.H<M>) =>
	h.article.class("policy wrap").children(
		h.header
			.class("policy-head")
			.children(
				h.p.class("eyebrow").children("Privacy"),
				h.h1("What Bark keeps, and what it shares."),
				h.p
					.class("lead")
					.children(
						"Bark is a browser that lives on your computer. What you do in it stays there. What it sends about you is anonymous usage, only if you let it, and a daily count of how many Barks are open, which carries nothing about you.",
					),
				h.p.class("fine").children(`Last changed ${UPDATED}.`),
			),
		Section(
			h,
			"on-your-computer",
			"What stays on your computer",
			h.p(
				"Your profiles are folders on your computer: history, tabs, cookies and sign-ins, extensions, themes, downloads and settings. Bark has no account and no server of its own that stores them, and nothing in them is sent anywhere by Bark. What you import from Arc is read and decrypted on your computer and stays there.",
			),
			h.p(
				"Agent control listens on a socket in your profile folder that only programs running as you on this computer can open (on Windows, a named pipe). It opens nothing on the network, and everything agents ask Bark to do is logged in your profile.",
				// TODO(owner): confirm the Windows named pipe refuses clients from other machines, then drop this comment.
			),
		),
		Section(
			h,
			"before-you-choose",
			"Nothing is sent before you choose",
			h.p(
				"The first time Bark opens, its welcome says what is shared and has a switch for it, on unless you turn it off. Nothing is sent until you go on from that screen. What Bark notes before then is held, and sent once you go on with sharing on, or thrown away if you turned it off. Installs from before the question was asked keep the choice they had.",
			),
		),
		Section(
			h,
			"counted",
			"Counted, whatever you choose",
			h.p(
				"So we know how many people use Bark, once a day each Bark sends one event, ",
				Code(h, "app_active"),
				", whether or not you share usage. It carries only whether it is the first of the week and of the month. It goes under a new random id each time, never your install's, so no two days can be put together, or tied to anything else Bark sends. It goes through the same proxy described below, and stops with ",
				Code(h, "BARK_TELEMETRY=0"),
				".",
			),
		),
		Section(
			h,
			"what-is-sent",
			"What Bark sends, if you let it",
			h.p(
				"Each install makes a random id the first time it opens, and everything below is sent under it. It is not tied to you, your computer or any account; it only lets the events from one install be read together.",
			),
			h.p(
				"What the install runs on, replaced at each launch: Bark's version and the first version it ran, the platform (macOS, Windows or Linux), the chip's architecture (arm64 or x64), the system's version number, and the Electron and Chromium versions inside Bark.",
			),
			h.p("Which features are used, as these events:"),
			Events(h),
			h.p(
				"And Bark's own traces and logs, with the errors in them and where in Bark's code they happened, so a failure on your computer can be found and fixed. They say what Bark was doing (reading Arc's library, starting a profile), never what you were. Before they leave, every piece of text in them is scrubbed:",
			),
			List(h, SCRUBBED),
		),
		Section(h, "never-sent", "What is never sent", List(h, NEVER)),
		Section(
			h,
			"where-it-goes",
			"Where it goes",
			h.p(
				"Bark posts it to ",
				Code(h, "events.barkbrowser.com"),
				", a small proxy Bark runs on Cloudflare. It takes only the events and attributes listed above and drops anything else, keeps no request logs, and uses your IP address only to limit how many requests one address can make in a minute. It passes what it keeps on to ",
				External(h, "https://maple.dev", "Maple"),
				", the service Bark uses to read usage and errors, in its EU region. Maple receives the data from the proxy, not from your computer, and never sees your IP address.",
			),
			h.p(
				"Maple processes the data for Bark and does nothing else with it. ",
				// TODO(owner): state Maple's retention period for Bark's events, spans and logs.
				"How long it is kept there is being settled, and will be written here.",
			),
		),
		Section(
			h,
			"turning-it-off",
			"Turning it off",
			h.p(
				"Turn off Share anonymous usage on Bark's welcome, or any time after in Settings ▸ Privacy. It stops at once: what was still waiting to be sent is dropped, and nothing more goes but the daily count above. If the file that keeps your choice is damaged, Bark treats it as off.",
			),
			h.p(
				"Bark run from its source code sends nothing unless asked to, and setting ",
				Code(h, "BARK_TELEMETRY=0"),
				" in the environment turns it off in any build.",
			),
		),
		Section(
			h,
			"other-connections",
			"Other connections Bark makes",
			h.p(
				"These are not about you, but they do reach other services, as any browser's would. Bark checks ",
				External(h, RELEASES_URL, "its releases on GitHub"),
				" for an update a little after it opens and every four hours. Extensions come from the Chrome Web Store. Widevine's content decryption module downloads from Google so DRM video plays. Searches typed into the address bar go to whichever search engine you chose in Settings (Google by default). Live folders read GitHub with your own sign-in. And the websites you visit see what any browser shows them.",
				// TODO(owner): list any connection Electron or Chromium makes on their own (spell-check dictionaries on Windows and Linux, component updates), or confirm there are none.
			),
		),
		Section(
			h,
			"this-site",
			"This website",
			h.p(
				"barkbrowser.com is static pages served by Cloudflare. It sets no cookies and runs no analytics.",
				// TODO(owner): confirm Cloudflare Web Analytics is off for barkbrowser.com.
			),
		),
		Section(
			h,
			"your-data",
			"Your data, and asking about it",
			h.p(
				"Deleting a profile folder, or Bark itself, deletes everything it kept on your computer. To have the usage sent under your install's id deleted, send us the id: it is the ",
				Code(h, "installId"),
				" in ",
				Code(h, "telemetry.json"),
				" in Bark's profile folder.",
			),
			h.p(
				"Questions, and requests like that, go to ",
				External(h, ISSUES_URL, "Bark's issues on GitHub"),
				". When this policy changes, the date at the top changes, and the release notes say what changed.",
			),
		),
	)

export const Privacy = PrivacyDef.make({
	init: () => ({}),
	update: {},
	head: () => [
		Head.title(TITLE),
		HtmlHead.lang("en"),
		HtmlHead.meta({ name: "description", content: DESCRIPTION }),
		HtmlHead.meta({ property: "og:title", content: TITLE }),
		HtmlHead.meta({ property: "og:description", content: DESCRIPTION }),
		HtmlHead.meta({ property: "og:type", content: "website" }),
		HtmlHead.meta({ property: "og:url", content: `${SITE_URL}${PRIVACY_PATH}` }),
		HtmlHead.meta({ property: "og:image", content: `${SITE_URL}og.jpg` }),
		HtmlHead.meta({ property: "og:image:width", content: "1200" }),
		HtmlHead.meta({ property: "og:image:height", content: "630" }),
		HtmlHead.meta({ name: "twitter:card", content: "summary_large_image" }),
		HtmlHead.link({ rel: "canonical", href: `${SITE_URL}${PRIVACY_PATH}` }),
		...siteIcons(),
	],
	view: (h) =>
		h.div.class("site").children(
			h.header.class("nav").children(
				h.nav
					.class("nav-bar")
					.attr("aria-label", "Bark")
					.children(
						h.a.class("brand").attr("href", HOME_PATH).children(Mark(h), "Bark"),
						GitHubLink(h),
						h.a
							.class("button", "small")
							.attr("href", `${HOME_PATH}#download`)
							.children("Download"),
					),
			),
			h.main.children(Policy(h)),
			Footer(h, HOME_PATH),
		),
})
