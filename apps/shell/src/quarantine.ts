/**
 * Marks a downloaded file as from the internet, as Safari and Chrome do, so the system looks at it before
 * it first runs: macOS's quarantine attribute, which Gatekeeper reads, and Windows's Mark of the Web
 * (the `Zone.Identifier` stream), which SmartScreen and Office read. Electron leaves its downloads
 * unmarked, so a script or an unsigned app from a web page would otherwise run without a word.
 */
import { Data, Effect, FileSystem } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { randomUUID } from "node:crypto"

/** Where a download came from. */
export interface DownloadSource {
	/** The file's own address. */
	readonly url: string
	/** The page it was downloaded from, if any. */
	readonly referrer: string | undefined
}

export class QuarantineFailed extends Data.TaggedError("QuarantineFailed")<{ readonly path: string }> {}

/**
 * The `com.apple.quarantine` attribute's value: flags, the time in hex seconds, the app that downloaded
 * it and an event id, as browsers write it. `0081` says it was downloaded and has not been opened yet.
 */
export const quarantineValue = (now: number, id: string) =>
	`0081;${Math.floor(now / 1000).toString(16)};Bark;${id}`

/** An address as the mark keeps it: http(s) only, without a user name or password. */
const markedUrl = (url: string | undefined): string | undefined => {
	const parsed = url === undefined ? null : URL.parse(url)
	if (parsed === null || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return undefined
	parsed.username = ""
	parsed.password = ""
	return parsed.href
}

/**
 * The `Zone.Identifier` stream Windows reads: zone 3 is the internet. A file from a `data:` or `blob:`
 * address says `about:internet`, as Chrome's does.
 */
export const zoneIdentifier = (source: DownloadSource) => {
	const referrer = markedUrl(source.referrer)
	return [
		"[ZoneTransfer]",
		"ZoneId=3",
		...(referrer === undefined ? [] : [`ReferrerUrl=${referrer}`]),
		`HostUrl=${markedUrl(source.url) ?? "about:internet"}`,
		"",
	].join("\r\n")
}

/** Marks the file at `path`, downloaded from `source`, on the systems that have a mark. */
export const markDownloaded = Effect.fn("markDownloaded")(function* (path: string, source: DownloadSource) {
	if (process.platform === "darwin") {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const code = yield* spawner.exitCode(
			ChildProcess.make("/usr/bin/xattr", [
				"-w",
				"com.apple.quarantine",
				quarantineValue(Date.now(), randomUUID().toUpperCase()),
				path,
			]),
		)
		if (code !== 0) return yield* new QuarantineFailed({ path })
	} else if (process.platform === "win32") {
		const fs = yield* FileSystem.FileSystem
		yield* fs.writeFileString(`${path}:Zone.Identifier`, zoneIdentifier(source))
	}
})
