/**
 * What WebKit is as an engine of a portable host (`EngineHooks` in `portable/platform.ts`): how it names
 * a profile's store, what its pages do that a portable host's otherwise lack, and that it plays protected
 * media through FairPlay rather than Widevine.
 */
import type { ContentRules } from "@bark/engine"
import type { PageTransportDefinition } from "../portable/transport.ts"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { EngineHooks } from "../portable/platform.ts"
import { webKitLists } from "./content-rules.ts"

/**
 * The native website data store a profile keeps on disk: a UUID, as WebKit names its stores, the same each
 * launch for the profile in this browser's folder, and different in another's (a development profile).
 */
export const storeIdOf = (root: string, profile: string) => {
	const hex = createHash("sha256").update(`${root}\0${profile}`).digest("hex")
	// Version 4 and the RFC 4122 variant, so it parses as any other UUID.
	const variant = ((Number.parseInt(hex[16] ?? "0", 16) & 0x3) | 0x8).toString(16)
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/**
 * What the native host's WebKit pages do of what a portable host otherwise lacks (`PageEngine.swift`):
 * WebKit's inspector, `view-source:` pages, the site's camera, microphone and location asked of the
 * browser, and WebKit's Picture in Picture.
 */
export const WEBKIT_FEATURES: PageTransportDefinition["features"] = [
	"DevTools",
	"ViewSource",
	"SitePermissions",
	"PictureInPicture",
]

/** The system's WebKit, whose version is the engine's: pages are drawn by the one macOS carries. */
const WEBKIT_INFO = "/System/Library/Frameworks/WebKit.framework/Versions/A/Resources/Info.plist"

/** The build of WebKit an `Info.plist` names (`CFBundleVersion`), or none when it names none. */
export const webKitBuild = (plist: string): string | undefined =>
	/<key>CFBundleVersion<\/key>\s*<string>([^<]{1,64})<\/string>/.exec(plist)?.[1]

/** What the pages and the shell run on, for diagnostics: the system's WebKit, where it can be read, and Node. */
const runtimeVersions = (): Readonly<Record<string, string>> => {
	let webkit: string | undefined
	try {
		webkit = webKitBuild(readFileSync(WEBKIT_INFO, "utf8"))
	} catch {
		// Off macOS, or a system that keeps it elsewhere: the version is not known.
	}
	return { ...(webkit !== undefined && { webkit }), node: process.versions.node }
}

/** The lists last made, kept while the domains and exceptions they were made of are the same arrays. */
let made:
	| {
			readonly from: ContentRules
			readonly root: string
			readonly lists: ReadonlyArray<{ readonly id: string; readonly path: string }>
	  }
	| undefined

/**
 * The lists of the last provisional rules (the bundled list's, at launch), which later rules keep: the next
 * launch gives them again, and finds them written and compiled.
 */
let provisional: ReadonlyArray<{ readonly id: string; readonly path: string }> = []

/**
 * The rules as WebKit's pages take them (`Pages.swift`): the content-blocker lists to compile, each written
 * once to a file in the browser's folder under the identifier WebKit keeps its compiled list by, so the
 * native side compiles only a list it has not kept, and reads no file for one it has. A pause alone keeps
 * the same arrays (`ContentBlocking`), so the lists are not made again for it.
 */
const webKitContentRules = (rules: ContentRules, root: string) => {
	const same =
		made !== undefined &&
		made.root === root &&
		made.from.blocked === rules.blocked &&
		made.from.allowed === rules.allowed &&
		made.from.exceptions === rules.exceptions
	const lists =
		same && made !== undefined
			? made.lists
			: writeLists(rules, root, rules.provisional ? undefined : provisional)
	made = { from: rules, root, lists }
	if (rules.provisional) provisional = lists
	return {
		lists,
		// Provisional rules leave other rules' compiled lists in WebKit's store (`Pages.swift`), and later
		// rules leave the provisional ones'.
		prune: !rules.provisional,
		keep: rules.provisional ? [] : provisional.map(({ id }) => id),
		paused: rules.paused,
		pageScript: rules.pageScript,
		isolatedScript: rules.isolatedScript,
	}
}

/** Writes the rules' lists; then, unless `keep` is undefined, removes every other file but `keep`'s. */
const writeLists = (
	rules: ContentRules,
	root: string,
	keep: ReadonlyArray<{ readonly path: string }> | undefined,
) => {
	const folder = join(root, "content-blocking", "webkit")
	const lists = webKitLists({
		blocked: new Set(rules.blocked),
		allowed: new Set(rules.allowed),
		exceptions: rules.exceptions,
	}).map(({ id, json }) => {
		const path = join(folder, `${id}.json`)
		if (!existsSync(path)) {
			mkdirSync(folder, { recursive: true })
			// Whole or not at all: a file cut short by a crash would be read as the list from then on.
			writeFileSync(`${path}.part`, json)
			renameSync(`${path}.part`, path)
		}
		return { id, path }
	})
	// The files of lists no longer given go, as WebKit's compiled copies of them do (`Pages.swift`); not
	// for provisional rules, whose files the rules that follow would make again.
	if (keep === undefined) return lists
	const kept = new Set([...lists, ...keep].map(({ path }) => path))
	for (const name of existsSync(folder) ? readdirSync(folder) : [])
		if (!kept.has(join(folder, name))) rmSync(join(folder, name), { force: true })
	return lists
}

/**
 * WebKit's hooks: its own store names, the system's WebKit and Node for diagnostics, no Widevine (FairPlay
 * needs no module of its own), and its content-blocker lists, which do not say what they block.
 */
export const webKitEngine: EngineHooks = {
	storeIdOf,
	widevine: "Unsupported",
	runtimeVersions: runtimeVersions(),
	contentRules: webKitContentRules,
	countsBlocked: false,
}
