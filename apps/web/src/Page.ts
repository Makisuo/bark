/**
 * Bark's landing page: what Bark is (a browser agents can drive, shaped like Arc), how agents use it, what
 * the browser itself does, and where to get it. The browser it shows is the browser, photographed
 * (`Shots.ts`).
 *
 * `scripts/prerender.ts` renders it into the built HTML, so every word is in the page as it arrives, and
 * `main.ts` hydrates it for the two things that are touched: the window's theme and the copy button.
 * Nothing on it moves unless the reader makes it.
 */
import { Command, Component, Head, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlHead } from "@effect/ui/html"
import { Effect, Layer, Match, Option, Schema, Stream } from "effect"
import {
	detectPlatform,
	downloadsFor,
	glyphOf,
	MacChip,
	macChipOf,
	offerFor,
	Platform,
	PLATFORMS,
} from "./downloads.ts"
import { type Glyph, Icon, Mark } from "./Icon.ts"
import { ASSET_NAMES, SITE_URL, VERSION } from "./release.ts"
import { Footer, siteIcons } from "./Site.ts"
import { AskShot, StopShot, TabsShot, ThemeName, THEMES, windowUrl, WindowShot } from "./Shots.ts"

const DESCRIPTION =
	"Bark is an Arc-style browser for Mac, Windows and Linux with agent control built in. Agents work in tabs of their own, signed in as you, while you carry on in yours."

/** What gives Claude Code Bark's tools, as Install Command Line Tool… offers it. */
const CONNECT_COMMAND = "claude mcp add bark -- bark mcp"

/** Whether the command was just copied, or could not be. */
const CopyState = Schema.Literals(["Idle", "Copied", "Failed"])
type CopyState = typeof CopyState.Type

const PageMessage = UiSchema.TaggedEnum({
	ClickedTheme: { theme: ThemeName },
	ClickedPlatform: { platform: Platform },
	DetectedPlatform: { platform: Schema.NullOr(Platform) },
	DetectedMacChip: { chip: MacChip },
	ClickedCopy: {},
	SucceededCopyText: {},
	FailedCopyText: {},
	CompletedWaitBeforeReset: {},
})

/**
 * `platform` is the one the downloads are for: the Mac as the page is built, then the visitor's own once
 * the browser says (`detected`), unless they picked one first. On a Mac, `chip` is which one it has, as
 * far as the browser lets on (`macChipOf`), looked for once (`chipChecked`).
 */
const PageModel = Schema.Struct({
	theme: ThemeName,
	copy: CopyState,
	platform: Platform,
	detected: Schema.NullOr(Platform),
	checked: Schema.Boolean,
	picked: Schema.Boolean,
	chip: MacChip,
	chipChecked: Schema.Boolean,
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

/** Chromium's own word for the platform, which its user agent string no longer tells truly. */
const platformHint = (): string | undefined =>
	"userAgentData" in navigator &&
	typeof navigator.userAgentData === "object" &&
	navigator.userAgentData !== null &&
	"platform" in navigator.userAgentData &&
	typeof navigator.userAgentData.platform === "string"
		? navigator.userAgentData.platform
		: undefined

/** BOUNDARY: what `getHighEntropyValues` resolves to, read for the one value asked of it. */
const decodeArchitecture = Schema.decodeUnknownOption(Schema.Struct({ architecture: Schema.String }))
/** BOUNDARY: what WebGL's `getParameter` answers, which for the renderer is its name. */
const decodeRenderer = Schema.decodeUnknownOption(Schema.String)

/**
 * BOUNDARY: `navigator.userAgentData`, which only Chromium has, asked for the chip's architecture (`arm` or
 * `x86`), which it says only when asked.
 */
const askArchitecture = async (userAgentData: unknown): Promise<string | undefined> => {
	if (typeof userAgentData !== "object" || userAgentData === null) return undefined
	if (!("getHighEntropyValues" in userAgentData)) return undefined
	const ask = userAgentData.getHighEntropyValues
	if (typeof ask !== "function") return undefined
	const values: unknown = await ask.call(userAgentData, ["architecture"])
	return Option.getOrUndefined(Option.map(decodeArchitecture(values), (each) => each.architecture))
}

const architecture: Effect.Effect<string | undefined> = Effect.tryPromise(() =>
	askArchitecture("userAgentData" in navigator ? navigator.userAgentData : undefined),
).pipe(
	Effect.timeout("1 second"),
	Effect.orElseSucceed(() => undefined),
)

/** The graphics card WebGL names, which on a Mac with Apple silicon is the chip (`Apple M2`). */
const renderer = Effect.sync((): string | undefined => {
	const gl = document.createElement("canvas").getContext("webgl")
	if (gl === null) return undefined
	const debug = gl.getExtension("WEBGL_debug_renderer_info")
	const named = decodeRenderer(
		gl.getParameter(debug === null ? gl.RENDERER : debug.UNMASKED_RENDERER_WEBGL),
	)
	gl.getExtension("WEBGL_lose_context")?.loseContext()
	return Option.getOrUndefined(named)
})

/** Which chip this Mac has: Chromium's word for it, else the graphics card's name. */
const detectMacChip: Effect.Effect<MacChip> = Effect.gen(function* () {
	const said = yield* architecture
	return macChipOf({ architecture: said, renderer: said === undefined ? yield* renderer : undefined })
})

const Nav = <M>(h: Html.H<M>, platform: Platform, chip: MacChip) =>
	h.header.class("nav").children(
		h.nav
			.class("nav-bar")
			.attr("aria-label", "Bark")
			.children(
				h.a.class("brand").attr("href", "#top").children(Mark(h), "Bark"),
				h.a.class("nav-link").attr("href", "#agents").children("Agents"),
				h.a.class("nav-link").attr("href", "#browser").children("Browser"),
				h.a
					.class("button", "small")
					// Where there is nothing to download, the section that says why.
					.attr("href", hrefOf(platform, chip, "#download"))
					.children("Download"),
			),
	)

/** The ribbon of light across a stage (`ribbon.svg`). */
const Ribbon = <M>(h: Html.H<M>) => h.div.class("ribbon").attr("aria-hidden", "true")

const downloadsOf = (platform: Platform) => downloadsFor(platform, ASSET_NAMES)

/** The platform's download, or `otherwise` where there is none to offer (an Intel Mac). */
const hrefOf = (platform: Platform, chip: MacChip, otherwise: string) =>
	offerFor(platform, chip)._tag === "Download" ? downloadsOf(platform).primary.href : otherwise

/** The big button: the platform's download, or on an Intel Mac a button-shaped word that there is none yet. */
const DownloadButton = <M>(h: Html.H<M>, platform: Platform, chip: MacChip) => {
	const offer = offerFor(platform, chip)
	return offer._tag === "Download"
		? h.a
				.class("button")
				.attr("href", downloadsOf(platform).primary.href)
				.children(Icon(h, glyphOf(platform)), offer.label)
		: h.span
				.class("button", "unavailable")
				.attr("aria-disabled", "true")
				.children(Icon(h, glyphOf(platform)), offer.label)
}

const requirementsOf = (platform: Platform) => `Version ${VERSION} · ${downloadsOf(platform).requirements}`

/** The links under the hero's button: the other platforms, which the download section offers. */
const OtherPlatforms = PageDef.fragment((h, platform: Platform) =>
	h.p.class("fine").children(
		requirementsOf(platform),
		" · Also for ",
		PLATFORMS.filter((each) => each !== platform).flatMap((each, index) => [
			index > 0 ? " and " : "",
			h.a
				.key(each)
				.attr("href", "#download")
				.on("click", PageMessage.ClickedPlatform({ platform: each }))
				.children(each),
		]),
	),
)

const Hero = PageDef.fragment((h, theme: ThemeName, copy: CopyState, platform: Platform, chip: MacChip) =>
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
						"Bark is an Arc-style browser for Mac, Windows and Linux with agent control built in. Claude and other agents work in tabs of their own, signed in as you, while you carry on in yours.",
					),
				h.div.class("actions").children(
					DownloadButton(h, platform, chip),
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
				OtherPlatforms(h, platform),
				h.div.class("stage").children(WindowShot(h, theme)),
				h.div.class("themes").children(
					h.span.attr("id", "themes-label").children("Every profile wears its own theme. Try one."),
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
		"Change a site for yourself: its font, its colours, your own CSS and JavaScript. Zap what you never want to see.",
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
								"A sidebar of tabs instead of a strip of them, and the habits that came with it. Built on Chromium, so the web works.",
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

/** The platforms, one of them chosen: found on its own, and any can be picked. */
const PlatformPicker = PageDef.fragment((h, platform: Platform, detected: Platform | null) =>
	h.div
		.class("platforms")
		.attrs({ role: "group", "aria-label": "Platform" })
		.children(
			PLATFORMS.map((each) =>
				h.button
					.key(each)
					.class("platform", each === platform && "chosen")
					.attrs({ type: "button", "aria-pressed": String(each === platform) })
					.on("click", PageMessage.ClickedPlatform({ platform: each }))
					.children(
						Icon(h, glyphOf(each)),
						each,
						each === detected ? h.span.class("yours").children("Yours") : null,
					),
			),
		),
)

/**
 * On a Mac with an Intel chip, why there is no download, and the disk image anyway, for a Mac the guess
 * got wrong.
 */
const IntelNote = <M>(h: Html.H<M>, href: string) =>
	h.p
		.class("lead", "intel")
		.children(
			"This Mac looks like it has an Intel chip, and Bark is built for Apple silicon only for now. ",
			h.a.attr("href", href).children("Download for Apple silicon anyway"),
		)

const Get = PageDef.fragment((h, platform: Platform, detected: Platform | null, chip: MacChip) => {
	const downloads = downloadsOf(platform)
	const unsupported = offerFor(platform, chip)._tag === "Unsupported"
	return h.section
		.class("stage-panel", "get")
		.attr("id", "download")
		.children(
			Ribbon(h),
			h.div.class("wrap").children(
				h.span.class("app-icon").children(Mark(h)),
				h.h2("Get Bark."),
				PlatformPicker(h, platform, detected),
				unsupported
					? IntelNote(h, downloads.primary.href)
					: h.p.class("lead").children(downloads.install),
				h.div.class("actions").children(DownloadButton(h, platform, chip)),
				downloads.others.length === 0
					? null
					: h.ul
							.class("other-files")
							.attr("aria-label", `Other downloads for ${platform}`)
							.children(
								downloads.others.map((other) =>
									h.li
										.key(other.label)
										.children(h.a.attr("href", other.href).children(other.label)),
								),
							),
				h.p.class("fine").children(`${downloads.primary.label} · ${requirementsOf(platform)}`),
				h.p
					.class("fine")
					.children(
						"Bark is new. It has no Safe Browsing yet, so it does not warn about malware or phishing sites, and no password manager or sync of its own: bring your password manager's extension.",
					),
			),
		)
})

const PageNoDeps = PageDef.make({
	init: () => ({
		theme: "bark" as const,
		copy: "Idle" as const,
		platform: "Mac" as const,
		detected: null,
		checked: false,
		picked: false,
		chip: "Unknown" as const,
		chipChecked: false,
	}),
	update: {
		ClickedTheme: ($, { theme }) => $.evolve({ theme }),
		ClickedPlatform: ($, { platform }) => $.evolve({ platform, picked: true }),
		DetectedPlatform: ($, { platform }) =>
			$.evolve({
				detected: platform,
				checked: true,
				platform: platform === null || $.model.picked ? $.model.platform : platform,
			}),
		DetectedMacChip: ($, { chip }) => $.evolve({ chip, chipChecked: true }),
		ClickedCopy: ($) => $.run(CopyText.make({ text: CONNECT_COMMAND })),
		SucceededCopyText: ($) => $.evolve({ copy: "Copied" }).run(WaitBeforeReset.make({})),
		FailedCopyText: ($) => $.evolve({ copy: "Failed" }).run(WaitBeforeReset.make({})),
		CompletedWaitBeforeReset: ($) => $.evolve({ copy: "Idle" }),
	},
	head: () => [
		Head.title("Bark · A browser for you and your agents"),
		HtmlHead.lang("en"),
		HtmlHead.meta({ name: "description", content: DESCRIPTION }),
		HtmlHead.meta({ property: "og:title", content: "Bark · A browser for you and your agents" }),
		HtmlHead.meta({ property: "og:description", content: DESCRIPTION }),
		HtmlHead.meta({ property: "og:type", content: "website" }),
		HtmlHead.meta({ property: "og:url", content: SITE_URL }),
		// The hero, as a link to the page is pictured where it is shared (`public/og.jpg`).
		HtmlHead.meta({ property: "og:image", content: `${SITE_URL}og.jpg` }),
		HtmlHead.meta({ property: "og:image:width", content: "1200" }),
		HtmlHead.meta({ property: "og:image:height", content: "630" }),
		HtmlHead.meta({ name: "twitter:card", content: "summary_large_image" }),
		HtmlHead.link({ rel: "canonical", href: SITE_URL }),
		...siteIcons(),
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
	// Once, in the browser: a Subscription never runs on the server, so the built page offers the Mac, for
	// Apple silicon, until the visitor's computer says otherwise.
	subscriptions: ({ model }) => [
		!model.checked &&
			Subscription.make(
				"detect-platform",
				Stream.fromEffect(
					Effect.sync(() =>
						PageMessage.DetectedPlatform({
							platform: detectPlatform(navigator.userAgent, platformHint()),
						}),
					),
				),
			),
		model.detected === "Mac" &&
			!model.chipChecked &&
			Subscription.make(
				"detect-mac-chip",
				Stream.fromEffect(Effect.map(detectMacChip, (chip) => PageMessage.DetectedMacChip({ chip }))),
			),
	],
	view: (h, model) =>
		h.div
			.class("site")
			.children(
				Nav(h, model.platform, model.chip),
				h.main.children(
					Hero(h, model.theme, model.copy, model.platform, model.chip),
					Agents(h, model.copy),
					Browser(h),
					Get(h, model.platform, model.detected, model.chip),
				),
				Footer(h, "#top"),
			),
})

export const Page = PageNoDeps.pipe(Component.provide(Layer.mergeAll(CopyText.layer, WaitBeforeReset.layer)))
