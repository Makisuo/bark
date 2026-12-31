/**
 * Chromium as an engine of a portable host (`docs/rune-chromium.md`): its pages are on the native
 * process's line, where every line of theirs carries the engine's tag (`apps/shell/native/chromium`), and
 * everything the shell sends them carries the tag and the folder Chromium keeps its data in (`fields`).
 * It knows nothing of the other engines a platform has.
 */
import type { EngineCapabilities } from "@bark/engine"
import { Option, Schema } from "effect"
import { homedir } from "node:os"
import { join, posix } from "node:path"
import { isolatedScript } from "../isolated-page.ts"
import { installMedia } from "../media-page.ts"
import { installActivity } from "../activity-page.ts"
import { installSound } from "./sound-page.ts"
import { darkPageScript } from "./dark-page.ts"
import { installWidevine, WIDEVINE_KEY_SYSTEMS } from "./widevine-page.ts"
import type { NativeEngine } from "../portable/native.ts"
import type { EngineHooks } from "../portable/platform.ts"
import { chromiumDevTools } from "./devtools.ts"
import { type ExtensionLogs, makeExtensionLogs } from "./extension-logs.ts"
import { chromiumExtensions } from "./extensions.ts"

/** Where Chromium keeps its profiles' data, in the browser's folder. */
const chromiumRoot = (root: string) => join(root, "Chromium")

/** BOUNDARY: a line of Chromium's that is no page's event, which may say where Widevine is. */
const decodeWidevine = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.TaggedStruct("Widevine", { state: Schema.Literals(["Unsupported", "Pending", "Ready"]) }),
	),
)

const ExtensionTab = Schema.TaggedStruct("ExtensionTab", {
	profile: Schema.String,
	url: Schema.String,
})
const decodeExtensionTab = Schema.decodeUnknownOption(Schema.fromJsonString(ExtensionTab))

const ActionChanged = Schema.TaggedStruct("ActionChanged", {
	extension: Schema.String,
	page: Schema.Int,
})
const decodeActionChanged = Schema.decodeUnknownOption(Schema.fromJsonString(ActionChanged))

/**
 * A line an extension logged in a page of `profile`'s (`on_console_message` in `handlers.rs`). Its script's
 * address is what the page said it is, so a page can log in an extension's name.
 */
const ExtensionLogged = Schema.TaggedStruct("ExtensionLog", {
	profile: Schema.String,
	extension: Schema.String,
	level: Schema.Literals(["debug", "info", "warning", "error"]),
	context: Schema.Literals(["page", "content-script"]),
	source: Schema.String,
	line: Schema.Int,
	message: Schema.String,
})
const decodeExtensionLogged = Schema.decodeUnknownOption(Schema.fromJsonString(ExtensionLogged))

/** The user data folders of the browsers whose native messaging hosts Bark's Chromium takes. */
export const nativeHostSources = (
	platform: NodeJS.Platform = process.platform,
	home: string = homedir(),
	env: NodeJS.ProcessEnv = process.env,
): ReadonlyArray<string> => {
	if (platform === "darwin")
		return [
			"Google/Chrome",
			"Chromium",
			"Arc/User Data",
			"BraveSoftware/Brave-Browser",
			"Microsoft Edge",
		].map((folder) => posix.join(home, "Library", "Application Support", folder, "NativeMessagingHosts"))
	if (platform === "linux") {
		const base = env.XDG_CONFIG_HOME
		const config = base && posix.isAbsolute(base) ? base : posix.join(home, ".config")
		return ["google-chrome", "chromium", "BraveSoftware/Brave-Browser", "microsoft-edge"].map((folder) =>
			posix.join(config, folder, "NativeMessagingHosts"),
		)
	}
	// Windows discovers native messaging hosts via Registry keys rather than browser user-data folders.
	return []
}

/**
 * What one launch of Chromium knows (`connect`): where Widevine is, as `bark-chromium` last said (`widevine`
 * there; Chromium's component updater fetches its CDM, and nothing else, the first time Chromium starts, and
 * updates it after, so until Chromium has said it is on its way); what each profile does with a tab an
 * extension opened (`ExtensionTab` in `extensions.rs`); and what each profile does when an extension's button
 * changes over one of its pages, or (`page` 0) every page (`ActionChanged` in `lib.rs`, in Bark's build of
 * CEF). A page is one profile's, so each profile hears every change and keeps those of its own pages. And
 * what each profile's extensions logged (`extension-logs.ts`).
 */
interface ChromiumState {
	widevine: EngineCapabilities["widevine"]
	readonly openers: Map<string, (url: string) => void>
	readonly actionWatchers: Map<string, (extension: string, page: number) => void>
	readonly logs: Map<string, ExtensionLogs>
}

/**
 * What Chromium is as an engine of a portable host: whether it plays Widevine's protected media now,
 * and Chrome's extensions, run by Chrome's own extension system in each profile (`extensions.ts`).
 */
const chromiumVersion = (): Readonly<Record<string, string>> => {
	const baked = process.env.BARK_CHROMIUM_VERSION
	return baked !== undefined && baked !== "" ? { chromium: baked } : {}
}

const chromiumHooks = (state: ChromiumState): EngineHooks => ({
	get widevine() {
		return state.widevine
	},
	runtimeVersions: chromiumVersion(),
	// Its resource request handler cancels what the rules block and says so (`bark-chromium`'s `blocking.rs`).
	countsBlocked: true,
	// The domain-only projection would lose paths and widen type-specific exceptions.
	contentRules: ({ network, paused, pageScript, isolatedScript, provisional }) => ({
		blocked: network?.bundled ?? [],
		filters: network?.filters ?? "",
		documents: network?.documents ?? [],
		paused,
		pageScript,
		isolatedScript,
		provisional,
	}),
	cookies: "changes",
	localStorage: true,
	inspectStorage: true,
	sessionStorage: true,
	privateExtensions: true,
	storesUnderRoot: true,
	extensionRuntime: ({ options, handlers, root, request, createView, runFork }) => {
		state.openers.set(options.profile, (url) => {
			handlers.createTab(url, true)
		})
		const watchActions = (watch: (extension: string, page: number) => void) => {
			state.actionWatchers.set(options.profile, watch)
		}
		const runtime = chromiumExtensions({
			watchActions,
			folder: options.extensionsPath ?? join(options.profilePath, "Extensions"),
			request,
			// An extension's popup, which is no tab: with Bark's build of CEF every other page is a tab of
			// Chrome's that extensions see (`tabs.rs`). Its script runs before each document's own.
			createView: (script) =>
				createView(undefined, { popup: true, ...(script !== undefined && { script }) }),
			nativeHosts: {
				// Chrome's own place for them in its user data folder, which is Bark's Chromium folder.
				folder: join(chromiumRoot(root), "NativeMessagingHosts"),
				from: nativeHostSources(),
			},
			runFork,
		})
		const logs = makeExtensionLogs()
		state.logs.set(options.profile, logs)
		return {
			...runtime,
			logs: logs.since,
			retire: () => {
				state.logs.delete(options.profile)
				state.openers.delete(options.profile)
				state.actionWatchers.delete(options.profile)
				runtime.retire()
			},
		}
	},
})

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
 * alone (`Runtime.addBinding` with its name), which the page's own scripts cannot call, along with
 * Chromium's native-dark detector (`dark-page.ts`).
 */
const linkScript = isolatedScript(
	`((send) => typeof send === "function" ? (channel, payload) => send(JSON.stringify({ channel, payload })) : undefined)(window.__barkIsolated)`,
	[darkPageScript("post")],
)

/**
 * Whether Chromium is to freeze hidden pages the shell lets it (docs/rune-chromium.md, "Memory"): off unless
 * `BARK_TAB_FREEZING` is `1`, or `quick`, with waits of seconds for a check. `bark-chromium` reads it too
 * (`app.rs`), and leaves freezing off in a CEF that cannot keep a page awake for the shell.
 */
export const freezes = (asked: string | undefined) => asked === "1" || asked === "quick"

/**
 * Chromium's pages: its DevTools, the site's camera, microphone, location and notifications asked of the
 * browser, Picture in Picture, and `view-source:` pages, which Chromium shows itself. A window a page opens with a size
 * keeps its opener, in a window beside the browser's (`popups.rs`); an element shown full screen fills
 * the window (`FullScreen`); and the tab's sound is its media elements' (`sound-page.ts`). It keeps
 * nothing of a page that closes. Agent control drives a tab through the page's own DevTools protocol
 * (`devtools.ts`), and makes no page of its own here (`automates`): a device's picture, a styled shot and
 * an agent's script are WebKit's, beside it (`content/compose.ts`), and on a platform with Chromium alone fail as
 * unavailable.
 */
export const chromium: NativeEngine<"Chromium"> = {
	name: "Chromium",
	isolatedWorlds: true,
	keepsPages: false,
	features: [
		"DevTools",
		"SitePermissions",
		"PictureInPicture",
		"ViewSource",
		"AutoDarkMode",
		"WebNotifications",
		...(freezes(process.env.BARK_TAB_FREEZING) ? (["Freezing"] as const) : []),
	],
	drive: chromiumDevTools,
	// Every command and request names the folder Chromium keeps its data in (`bark-chromium`).
	fields: (root) => ({ root: chromiumRoot(root) }),
	// Every page runs the media player's and the sound's script (`bark-chromium` installs it as it makes
	// the page), after a popup's own (`script` of its `create`). Each launch knows what it heard of its own.
	connect: () => {
		const state: ChromiumState = {
			widevine: "Pending",
			openers: new Map(),
			actionWatchers: new Map(),
			logs: new Map(),
		}
		return {
			hooks: chromiumHooks(state),
			create: (command) => ({
				mediaScript: command.script === undefined ? mediaScript : `${command.script}\n${mediaScript}`,
				isolatedScript: linkScript,
				...(command.popup === true && { popup: true }),
			}),
			// Where Widevine is, what an extension logged, or a tab one opened, which opens as a tab of Bark's
			// in its profile.
			extra: (line) => {
				const said = decodeWidevine(line)
				if (Option.isSome(said)) {
					state.widevine = said.value.state
					return true
				}
				const changed = decodeActionChanged(line)
				if (Option.isSome(changed)) {
					for (const watch of state.actionWatchers.values())
						watch(changed.value.extension, changed.value.page)
					return true
				}
				const logged = decodeExtensionLogged(line)
				if (Option.isSome(logged)) {
					const { profile, extension, level, context, source, line: at, message } = logged.value
					state.logs.get(profile)?.add(extension, { level, context, source, line: at, message })
					return true
				}
				return Option.match(decodeExtensionTab(line), {
					onNone: () => false,
					onSome: ({ profile, url }) => {
						state.openers.get(profile)?.(url)
						return true
					},
				})
			},
		}
	},
}
