/**
 * Chromium as an engine of a portable host (`docs/rune-chromium.md`): its pages are on the native
 * process's line, where every line of theirs carries the engine's tag (`apps/shell/native/chromium`), and
 * everything the shell sends them carries the tag and the folder Chromium keeps its data in (`fields`).
 * It knows nothing of the other engines a platform has.
 */
import type { EngineCapabilities } from "@bark/engine"
import { Option, Schema } from "effect"
import { homedir } from "node:os"
import { join } from "node:path"
import { isolatedScript } from "../isolated-page.ts"
import { installMedia } from "../media-page.ts"
import { installActivity } from "../activity-page.ts"
import { installSound } from "./sound-page.ts"
import { installWidevine, WIDEVINE_KEY_SYSTEMS } from "./widevine-page.ts"
import type { NativeEngine } from "../portable/native.ts"
import type { EngineHooks } from "../portable/platform.ts"
import { chromiumDevTools } from "./devtools.ts"
import { chromiumExtensions } from "./extensions.ts"

/** Where Chromium keeps its profiles' data, in the browser's folder. */
const chromiumRoot = (root: string) => join(root, "Chromium")

/**
 * Where Widevine is, as `bark-chromium` last said (`widevine` there): Chromium's component updater
 * fetches its CDM, and nothing else, the first time Chromium starts, and updates it after. Until Chromium
 * has said, it is on its way.
 */
let widevine: EngineCapabilities["widevine"] = "Pending"

/** BOUNDARY: a line of Chromium's that is no page's event, which may say where Widevine is. */
const decodeWidevine = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.TaggedStruct("Widevine", { state: Schema.Literals(["Unsupported", "Pending", "Ready"]) }),
	),
)

/**
 * The Chrome version the Chrome Web Store is told when Bark downloads an extension, which is the one the
 * `cef` crate's framework is (`native/chromium/Cargo.toml`): the store sends the newest version that runs
 * on it.
 */
const CHROME_VERSION = "158.0.8127.108"

/**
 * The script the next page made runs before each document's own, beside the media player's: a popup's
 * (`createView` below). A page is made at once as its view is, so nothing else is made meanwhile.
 */
let nextScript: string | undefined
/**
 * Whether the next page made is an extension's popup, which is no tab: with Bark's build of CEF every other
 * page is a tab of Chrome's that extensions see (`tabs.rs`).
 */
let nextPopup = false

/** What each profile does with a tab an extension opened (`ExtensionTab` in `extensions.rs`). */
const openers = new Map<string, (url: string) => void>()

const ExtensionTab = Schema.TaggedStruct("ExtensionTab", {
	profile: Schema.String,
	url: Schema.String,
})
const decodeExtensionTab = Schema.decodeUnknownOption(Schema.fromJsonString(ExtensionTab))

/**
 * What each profile does when an extension's button changes over one of its pages, or (`page` 0) every
 * page (`ActionChanged` in `lib.rs`, in Bark's build of CEF). A page is one profile's, so each profile
 * hears every change and keeps those of its own pages.
 */
const actionWatchers = new Map<string, (extension: string, page: number) => void>()

const ActionChanged = Schema.TaggedStruct("ActionChanged", {
	extension: Schema.String,
	page: Schema.Int,
})
const decodeActionChanged = Schema.decodeUnknownOption(Schema.fromJsonString(ActionChanged))

/** The user data folders of the browsers whose native messaging hosts Bark's Chromium takes, on macOS. */
const OTHER_BROWSERS = [
	"Google/Chrome",
	"Chromium",
	"Arc/User Data",
	"BraveSoftware/Brave-Browser",
	"Microsoft Edge",
]

/**
 * What Chromium is as an engine of a portable host: whether it plays Widevine's protected media now,
 * and Chrome's extensions, run by Chrome's own extension system in each profile (`extensions.ts`).
 */
const chromiumHooks: EngineHooks = {
	get widevine() {
		return widevine
	},
	// Its resource request handler cancels what the rules block and says so (`bark-chromium`'s `blocking.rs`).
	countsBlocked: true,
	extensions: ({ options, handlers, root, request, createView, runFork }) => {
		openers.set(options.profile, (url) => {
			handlers.createTab(url, true)
		})
		const watchActions = (watch: (extension: string, page: number) => void) => {
			actionWatchers.set(options.profile, watch)
		}
		return chromiumExtensions({
			watchActions,
			profile: options.profile,
			folder: options.extensionsPath ?? join(root, "Extensions"),
			borrowed: options.borrowedExtensionsPath,
			preinstall: options.preinstall,
			request,
			createView: (script) => {
				nextScript = script
				nextPopup = true
				try {
					return createView()
				} finally {
					nextScript = undefined
					nextPopup = false
				}
			},
			nativeHosts: {
				// Chrome's own place for them in its user data folder, which is Bark's Chromium folder.
				folder: join(chromiumRoot(root), "NativeMessagingHosts"),
				from: OTHER_BROWSERS.map((folder) =>
					join(homedir(), "Library", "Application Support", folder, "NativeMessagingHosts"),
				),
			},
			approveInstall: handlers.approveInstall,
			chromeVersion: CHROME_VERSION,
			locale: Intl.DateTimeFormat().resolvedOptions().locale,
			runFork,
		})
	},
}

/**
 * The key systems whose failures offer WebKit (`widevine-page.ts`): Widevine's, and in a smoke run those it
 * adds (`BARK_WIDEVINE_KEY_SYSTEMS=org.w3.clearkey`, which every Chromium has and whose licence a fixture
 * can refuse on purpose). Anywhere else the variable is not read.
 */
const watchedKeySystems = [
	...WIDEVINE_KEY_SYSTEMS,
	...(process.env.BARK_TRIAL_SMOKE === "1" ? (process.env.BARK_WIDEVINE_KEY_SYSTEMS ?? "") : "")
		.split(",")
		.filter((keySystem) => keySystem !== ""),
]

/**
 * The sidebar's media player in the page (`media-page.ts`), whether the page is heard (`sound-page.ts`)
 * and whether its Widevine fails (`widevine-page.ts`), told through the binding Chromium gives the page's
 * world (`Runtime.addBinding`), with the binding taken before the page's own scripts run; and what the page
 * is in the middle of, which the shell asks before it sleeps (`activity-page.ts`). It runs once a
 * document: `bark-chromium` runs it again in a document that came before it was installed.
 */
const mediaScript = `(() => { const ran = Symbol.for("bark.mediaScript"); const send = window.__barkMedia; if (window[ran] || typeof send !== "function") return; window[ran] = true; const post = (channel, payload) => send(JSON.stringify({ channel, payload })); (${installSound.toString()})()(post); (${installWidevine.toString()})(${JSON.stringify(watchedKeySystems)})(post); (${installMedia.toString()})()(post); (${installActivity.toString()})()() })()`

/**
 * Bark's isolated world's scripts (`isolated-page.ts`), told through the binding Chromium gives that world
 * alone (`Runtime.addBinding` with its name), which the page's own scripts cannot call.
 */
const linkScript = isolatedScript(
	`((send) => typeof send === "function" ? (channel, payload) => send(JSON.stringify({ channel, payload })) : undefined)(window.__barkIsolated)`,
)

/**
 * Chromium's pages: its DevTools, the site's camera, microphone and location asked of the browser, Picture
 * in Picture, and `view-source:` pages, which Chromium shows itself. A window a page opens with a size
 * keeps its opener, in a window beside the browser's (`popups.rs`); an element shown full screen fills
 * the window (`FullScreen`); and the tab's sound is its media elements' (`sound-page.ts`). It keeps
 * nothing of a page that closes. Agent control drives a tab through the page's own DevTools protocol
 * (`devtools.ts`), and makes no page of its own here (`automates`): a device's picture, a styled shot and
 * an agent's script are WebKit's, beside it (`hybrid.ts`), and on a platform with Chromium alone fail as
 * unavailable.
 */
export const chromium: NativeEngine<"Chromium"> = {
	name: "Chromium",
	isolatedWorlds: true,
	keepsPages: false,
	// A close runs the page's beforeunload and unload, and its question comes back as `Leave` (`lib.rs`):
	// on macOS, where Bark handles Chromium's dialogs (`BarkDialogs`); elsewhere Chromium shows its own.
	asksToLeave: process.platform === "darwin",
	hooks: chromiumHooks,
	features: ["DevTools", "SitePermissions", "PictureInPicture", "ViewSource", "AutoDarkMode"],
	drive: chromiumDevTools,
	// Every command and request names the folder Chromium keeps its data in (`bark-chromium`).
	fields: (root) => ({ root: chromiumRoot(root) }),
	// Every page runs the media player's and the sound's script (`bark-chromium` installs it as it makes
	// the page), after a popup's own (`createView` above).
	connect: () => ({
		create: () => ({
			mediaScript: nextScript === undefined ? mediaScript : `${nextScript}\n${mediaScript}`,
			isolatedScript: linkScript,
			...(nextPopup && { popup: "1" }),
		}),
		// Where Widevine is, or a tab an extension opened, which opens as a tab of Bark's in its profile.
		extra: (line) => {
			const said = decodeWidevine(line)
			if (Option.isSome(said)) {
				widevine = said.value.state
				return true
			}
			const changed = decodeActionChanged(line)
			if (Option.isSome(changed)) {
				for (const watch of actionWatchers.values())
					watch(changed.value.extension, changed.value.page)
				return true
			}
			return Option.match(decodeExtensionTab(line), {
				onNone: () => false,
				onSome: ({ profile, url }) => {
					openers.get(profile)?.(url)
					return true
				},
			})
		},
	}),
}
