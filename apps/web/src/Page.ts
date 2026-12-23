/**
 * The hero is prerendered with the photographed window. Its interactive replacement
 * loads separately, leaving the theme swatches usable even if it never loads.
 */
import { Command, Component, UiSchema } from "@effect/ui"
import { Html, HtmlHead } from "@effect/ui/html"
import { Effect, Layer, Match, Schema } from "effect"
import { macDownloads } from "./downloads.ts"
import { type Glyph, Icon, Mark } from "./Icon.ts"
import { ASSET_NAMES, releasePath, RELEASES_PATH, SITE_URL } from "./release.ts"
import { stable } from "./releases.json"
import { Footer, GitHubLink, pageHead, SHARE_IMAGE, SOURCE_URL } from "./Site.ts"
import { AskShot, StopShot, TabsShot, ThemeName, THEMES, windowUrl, WindowShot } from "./Shots.ts"

/** "Bark" alone is many things, so the title has the name people search for. */
const TITLE = "Bark Browser · For you and your agents"
const DESCRIPTION =
	"Bark is an Arc-style browser for Mac with agent control built in. Agents work in tabs of their own, signed in as you, while you carry on in yours."

/**
 * The site and the app as schema.org has them, for search engines: the names people look for Bark by, and
 * what it is, runs on and costs. It says only what the page or the releases do.
 */
const ABOUT_BARK = {
	"@context": "https://schema.org",
	"@graph": [
		{
			"@type": "WebSite",
			"@id": `${SITE_URL}#website`,
			name: "Bark",
			alternateName: ["Bark Browser", "barkbrowser.com"],
			url: SITE_URL,
		},
		{
			"@type": "SoftwareApplication",
			"@id": `${SITE_URL}#app`,
			name: "Bark",
			alternateName: "Bark Browser",
			description: DESCRIPTION,
			url: SITE_URL,
			image: SHARE_IMAGE,
			applicationCategory: "BrowserApplication",
			operatingSystem: "macOS 13 or later",
			processorRequirements: "Apple silicon",
			softwareVersion: stable,
			releaseNotes: `${SITE_URL}${releasePath(stable)}`,
			downloadUrl: macDownloads(ASSET_NAMES).primary.href,
			license: `${SOURCE_URL}/blob/main/LICENSE`,
			sameAs: SOURCE_URL,
			offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
		},
	],
}

/** What gives Claude Code Bark's tools, as Install Command Line Tool… offers it. */
const CONNECT_COMMAND = "claude mcp add bark -- bark mcp"

/** Whether the command was just copied, or could not be. */
const CopyState = Schema.Literals(["Idle", "Copied", "Failed"])
type CopyState = typeof CopyState.Type

const PageMessage = UiSchema.TaggedEnum({
	ClickedTheme: { theme: ThemeName },
	DemoReady: {},
	ResetDemo: {},
	ClickedCopy: {},
	SucceededCopyText: {},
	FailedCopyText: {},
	CompletedWaitBeforeReset: {},
})

const PageModel = Schema.Struct({
	theme: ThemeName,
	ready: Schema.Boolean,
	session: Schema.Int,
	copy: CopyState,
})

const PageDef = Html.component({ name: "Page", model: PageModel, message: PageMessage })

class CopyText extends Command.Service<CopyText>()("web/CopyText", {
	args: { text: Schema.String },
	success: PageMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ text }) =>
			Effect.tryPromise(() => navigator.clipboard.writeText(text)).pipe(
				Effect.match({
					onSuccess: () => PageMessage.SucceededCopyText(),
					onFailure: () => PageMessage.FailedCopyText(),
				}),
			),
		),
	)
}

/** How long the button says what happened before it offers to copy again. */
class WaitBeforeReset extends Command.Service<WaitBeforeReset>()("web/WaitBeforeReset", {
	args: {},
	success: PageMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("1800 millis").pipe(Effect.as(PageMessage.CompletedWaitBeforeReset())),
		),
	)
}

const DOWNLOADS = macDownloads(ASSET_NAMES)
const Requirements = <M>(h: Html.H<M>, label = "") =>
	h.p
		.class("fine")
		.children(
			label,
			h.a.attr("href", releasePath(stable)).children(`Version ${stable}`),
			" · ",
			DOWNLOADS.requirements,
		)

const Nav = <M>(h: Html.H<M>) =>
	h.header.class("nav").children(
		h.nav
			.class("nav-bar")
			.attr("aria-label", "Bark")
			.children(
				h.a.class("brand").attr("href", "#top").children(Mark(h), "Bark"),
				h.a.class("nav-link").attr("href", "#agents").children("Agents"),
				h.a.class("nav-link").attr("href", "#browser").children("Browser"),
				h.a.class("nav-link").attr("href", RELEASES_PATH).children("Releases"),
				GitHubLink(h),
				h.a.class("button", "small").attr("href", DOWNLOADS.primary.href).children("Download"),
			),
	)

/** The ribbon of light across a stage (`ribbon.svg`). */
const Ribbon = <M>(h: Html.H<M>) => h.div.class("ribbon").attr("aria-hidden", "true")

/** The big button: the Mac download. */
const DownloadButton = <M>(h: Html.H<M>) =>
	h.a.class("button").attr("href", DOWNLOADS.primary.href).children(Icon(h, "apple"), "Download for Mac")

const Demo = Html.customElement({
	tag: "bark-demo",
	events: { mounted: Schema.Struct({}), switched: Schema.Struct({ theme: ThemeName }) },
})

const Hero = PageDef.fragment((h, { theme, copy, ready, session }: typeof PageModel.Type) =>
	h.section
		.class("stage-panel", "hero")
		.attr("id", "top")
		.children(
			Ribbon(h),
			h.div.class("wrap").children(
				h.h1.children("A browser for you.", h.br, "And your agents."),
				h.p
					.class("lead")
					.children(
						"Bark is a native Arc-style browser for Mac with agent control built in. Claude and other agents work in tabs of their own, signed in as you, while you carry on in yours.",
					),
				h.div.class("actions").children(
					DownloadButton(h),
					h.div.class("glass").children(
						h.code(CONNECT_COMMAND),
						h.button
							.class("copy", copy === "Copied" && "copied")
							.attrs({
								type: "button",
								"aria-label": "Copy the command that connects Claude Code",
							})
							.on("click", PageMessage.ClickedCopy())
							.children(Icon(h, "duplicate"), Icon(h, "check")),
					),
				),
				Requirements(h),
				h.div.class("stage").children(
					!ready && WindowShot(h, theme),
					Demo(h)
						.key(String(session))
						.attrs({
							theme,
							role: "region",
							"aria-label": "Interactive Bark demo with a simulated agent",
						})
						.on("mounted", () => PageMessage.DemoReady())
						.on("switched", ({ theme }) => PageMessage.ClickedTheme({ theme })),
				),
				h.div.class("themes").children(
					h.span.attr("id", "themes-label").children("Try a theme."),
					h.div
						.class("swatches")
						.attrs({ role: "group", "aria-labelledby": "themes-label" })
						.children(
							THEMES.map(([name, label]) =>
								h.button
									.key(name)
									.class("swatch", `theme-${name}`)
									.attrs({
										type: "button",
										"aria-label": label,
										"aria-pressed": name === theme ? "true" : "false",
									})
									.on("click", PageMessage.ClickedTheme({ theme: name })),
							),
						),
					ready &&
						h.span
							.class("demo-caption")
							.children(
								"Demo pages and simulated agent",
								h.button
									.class("reset-demo")
									.attr("type", "button")
									.on("click", PageMessage.ResetDemo())
									.children("Reset demo"),
							),
				),
			),
		),
)

/** A session at the command line: what an agent types, and the one line of a snapshot it reads back. */
const Terminal = <M>(h: Html.H<M>) => {
	const ref = (text: string) => h.span.class("ref").children(text)
	const typed = (...parts: ReadonlyArray<string | ReturnType<typeof ref>>) =>
		h.span.children(h.span.class("prompt").children("$ "), ...parts, "\n")
	return h.pre
		.class("term")
		.attr("aria-label", "A session with the bark command line tool")
		.children(
			h.code.children(
				typed("bark open example.com"),
				typed("bark snapshot -i"),
				h.span.class("out").children('- button "Sign in" ', ref("[ref=e12]"), "\n"),
				typed("bark click ", ref("@e12")),
				typed("bark fill ", ref("@e3"), ' "hello" --submit'),
				typed("bark screenshot --tab 7 -o page.png"),
			),
		)
}

const copyWords = (copy: CopyState): string =>
	Match.value(copy).pipe(
		Match.when("Idle", () => ""),
		Match.when("Copied", () => "Copied. Paste it in your terminal."),
		Match.when("Failed", () => "Couldn't reach the clipboard. Select the command and copy it."),
		Match.exhaustive,
	)

const Connect = PageDef.fragment((h, copy: CopyState) =>
	h.div.class("connect").children(
		h.div.class("command").children(
			h.code(CONNECT_COMMAND),
			h.button
				.class("copy", copy === "Copied" && "copied")
				.attrs({ type: "button", "aria-label": "Copy the command" })
				.on("click", PageMessage.ClickedCopy())
				.children(Icon(h, "duplicate"), Icon(h, "check")),
		),
		h.p.class("copy-said").attrs({ role: "status", "aria-live": "polite" }).children(copyWords(copy)),
		h.ul
			.class("tools")
			.attr("aria-label", "Some of the tools it adds")
			.children(
				["tab_open", "snapshot", "click", "fill", "screenshot_devices", "run_code"].map((tool) =>
					h.li.key(tool).children(tool),
				),
			),
	),
)

const Device = <M>(h: Html.H<M>, name: string, blocks: number) =>
	h.div
		.class("device", name)
		.children(
			h.i.children(Array.from({ length: blocks + 2 }, (_, index) => h.b.key(String(index)))),
			name,
		)

const Devices = <M>(h: Html.H<M>) =>
	h.div
		.class("devices")
		.attrs({ role: "img", "aria-label": "One page drawn as a phone, a tablet, a laptop and a desktop." })
		.children(
			Device(h, "phone", 3),
			Device(h, "tablet", 4),
			Device(h, "laptop", 3),
			Device(h, "desktop", 4),
		)

const SCRIPT = `const sites = ["example.com", "example.org"]
const tabs = []
for (const url of sites) {
  const page = await bark.tab_open({ url, background: true })
  tabs.push(page.tab)
}
await bark.group_create({ name: "Sites", tabs })
return bark.screenshot_devices({ url: sites[0] })`

const Agents = PageDef.fragment((h, copy: CopyState) =>
	h.section
		.class("section")
		.attr("id", "agents")
		.children(
			h.div.class("wrap").children(
				h.div
					.class("section-head")
					.children(
						h.p.class("eyebrow", "agent").children(Icon(h, "agent"), "Agent first"),
						h.h2("Anything you can do, an agent can do."),
						h.p
							.class("lead")
							.children(
								"Bark comes with ",
								h.code("bark"),
								", a command line and an MCP server. Agents open, read, click and type in any tab, the ones in the background too, and no debugging port is opened to let them.",
							),
					),
				h.div.class("bento").children(
					h.article
						.class("card", "wide", "ink")
						.children(
							h.div.class("card-art").children(Terminal(h)),
							h.h3("Refs, not selectors"),
							h.p(
								"A snapshot names every element on the page once. A ref from before a navigation fails as ",
								h.code("StaleRef"),
								" instead of clicking whatever took its place.",
							),
						),
					h.article
						.class("card", "narrow")
						.children(
							h.div.class("card-art").children(Connect(h, copy)),
							h.h3("One line to connect Claude Code"),
							h.p(
								"Install Command Line Tool… in the View menu puts ",
								h.code("bark"),
								" on your path. Every request is then a tool that answers in a line of text, not a wall of JSON.",
							),
						),
					h.article
						.class("card", "tinted", "tint-sky")
						.children(
							h.div.class("card-art").children(TabsShot(h)),
							h.h3("Tabs of its own"),
							h.p(
								"An agent opens its tabs in the background and works there. Yours stay where you left them, and the sidebar shows which are whose.",
							),
						),
					h.article
						.class("card", "tinted", "tint-bark")
						.children(
							h.div.class("card-art").children(AskShot(h)),
							h.h3("It asks first"),
							h.p(
								"Running JavaScript, uploads, password and card fields, downloads, and banks or payment sites all wait for your answer. No answer in a minute is a no.",
							),
						),
					h.article
						.class("card", "tinted", "tint-rose")
						.children(
							h.div.class("card-art").children(StopShot(h)),
							h.h3("One button stops it"),
							h.p(
								"Stop disconnects every agent at once. Everything they asked Bark to do is in a log in your profile.",
							),
						),
					h.article
						.class("card", "half", "tinted", "tint-lilac")
						.children(
							h.div.class("card-art").children(Devices(h)),
							h.h3("Every screen at once"),
							h.p(
								"One request pictures a page as a phone, a tablet, a laptop and a desktop, signed in, side by side. Four take about 400 ms.",
							),
						),
					h.article.class("card", "half", "tinted", "tint-moss").children(
						h.div.class("card-art").children(
							h.pre
								.class("code")
								.attr("aria-label", "A script for bark run")
								.children(
									h.code.children(
										h.span.class("dim").children("// bark run task.js\n"),
										SCRIPT,
									),
								),
						),
						h.h3("Twenty tabs, one call"),
						h.p(
							"In code mode an agent sends a script instead of one request at a time. It runs sandboxed inside Bark, and each call in it is still logged and asked about.",
						),
					),
				),
			),
		),
)

const FEATURES: ReadonlyArray<readonly [Glyph, string, string]> = [
	[
		"pin",
		"Favorites, Pinned, Today",
		"The tabs you keep sit above the line. Today's sit below it and archive themselves when left unseen.",
	],
	[
		"folder",
		"Folders, and live ones",
		"Nest pinned tabs in folders. A live folder fills itself with your open pull requests on GitHub.",
	],
	[
		"split",
		"Split View",
		"Two to four tabs side by side. Drag a tab onto the edge of the page to start one.",
	],
	[
		"expand",
		"Peek",
		"A link out of a pinned tab opens in a card over the page. Keep it as a tab, or let it go.",
	],
	[
		"switch",
		"Profiles",
		"Separate cookies, extensions, tabs and theme for each. Swipe the sidebar to move between them.",
	],
	["brush", "Themes", "One to three colours, an intensity and film grain, in light, dark or auto."],
	[
		"zap",
		"Boosts",
		"Change a site for yourself: its font, your own CSS and JavaScript. Zap what you never want to see.",
	],
	["search", "Command palette", "⌘T finds open tabs, pages you visited and every action in the browser."],
	[
		"moon",
		"Sleeping tabs",
		"A tab only holds a page while it is needed, so hundreds of pinned tabs stay light.",
	],
]

/** What Import from Arc… brings over, as its sheet lists it, and the themes its spaces wore. */
const ARC_BRINGS = ["Favorites", "Pinned tabs", "Folders", "Cookies", "Extensions", "Themes"]

const Browser = <M>(h: Html.H<M>) =>
	h.section
		.class("section")
		.attr("id", "browser")
		.children(
			h.div.class("wrap").children(
				h.div
					.class("section-head")
					.children(
						h.p.class("eyebrow").children("In the spirit of Arc"),
						h.h2("And it's the browser you missed."),
						h.p
							.class("lead")
							.children(
								"A sidebar of tabs instead of a strip of them, and the habits that came with it. Built on Chromium, so the web works. Ad and tracker blocking is on from the start, with EasyList and EasyPrivacy.",
							),
					),
				h.div.class("glassworks").children(
					h.ul.class("features").children(
						FEATURES.map(([glyph, title, words]) =>
							h.li
								.key(title)
								.class("feature")
								.children(
									h.span.class("chip").children(Icon(h, glyph)),
									h.h3(title),
									h.p(words),
								),
						),
					),
					h.div.class("moving").children(
						h.div.children(
							h.h3("Coming from Arc?"),
							h.p(
								"Import from Arc… brings your sidebar with you, and opens it signed in. Nothing in Arc is changed.",
							),
						),
						h.ul
							.class("brings")
							.attr("aria-label", "What the import brings")
							.children(
								ARC_BRINGS.map((thing) =>
									h.li.key(thing).children(h.span.children(Icon(h, "check")), thing),
								),
							),
					),
				),
			),
		)

const Get = <M>(h: Html.H<M>) =>
	h.section
		.class("stage-panel", "get")
		.attr("id", "download")
		.children(
			Ribbon(h),
			h.div
				.class("wrap")
				.children(
					h.span.class("app-icon").children(Mark(h)),
					h.h2("Get Bark."),
					h.p.class("lead").children(DOWNLOADS.install),
					h.div.class("actions").children(DownloadButton(h)),
					Requirements(h, `${DOWNLOADS.primary.label} · `),
					h.p
						.class("fine")
						.children(
							"Bark is new. It has no Safe Browsing yet, so it does not warn about malware or phishing sites, and no built-in password manager: bring your password manager's extension.",
						),
				),
		)

const PageNoDeps = PageDef.make({
	init: () => ({
		theme: "bark" as const,
		ready: false,
		session: 0,
		copy: "Idle" as const,
	}),
	update: {
		DemoReady: ($) => $.evolve({ ready: true }),
		ResetDemo: ($) => $.evolve({ session: $.model.session + 1, ready: false, theme: "bark" }),
		ClickedTheme: ($, { theme }) => $.evolve({ theme }),
		ClickedCopy: ($) => $.run(CopyText.make({ text: CONNECT_COMMAND })),
		SucceededCopyText: ($) => $.evolve({ copy: "Copied" }).run(WaitBeforeReset.make({})),
		FailedCopyText: ($) => $.evolve({ copy: "Failed" }).run(WaitBeforeReset.make({})),
		CompletedWaitBeforeReset: ($) => $.evolve({ copy: "Idle" }),
	},
	head: () => [
		...pageHead({ title: TITLE, description: DESCRIPTION, url: SITE_URL }),
		HtmlHead.jsonLd(ABOUT_BARK),
		// The window the hero opens on, asked for before the page's own markup is read.
		HtmlHead.link({
			key: "window-light",
			rel: "preload",
			as: "image",
			href: windowUrl("bark", "light"),
			media: "(prefers-color-scheme: light)",
		}),
		HtmlHead.link({
			key: "window-dark",
			rel: "preload",
			as: "image",
			href: windowUrl("bark", "dark"),
			media: "(prefers-color-scheme: dark)",
		}),
	],
	view: (h, model) =>
		h.div
			.class("site")
			.children(
				Nav(h),
				h.main.children(Hero(h, model), Agents(h, model.copy), Browser(h), Get(h)),
				Footer(h, "#top"),
			),
})

export const Page = PageNoDeps.pipe(Component.provide(Layer.mergeAll(CopyText.layer, WaitBeforeReset.layer)))
