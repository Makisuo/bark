/** How a download is written in the bucket: its size, how long ago, and its kind. */
import { type Download, downloadProgress } from "@bark/protocol"
import { Match } from "effect"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY
const MONTH = 30 * DAY
const YEAR = 365 * DAY

const relative = new Intl.RelativeTimeFormat("en", { numeric: "always" })

/** `Just now`, `41 minutes ago`, `3 days ago`, as Arc writes it. */
export const ago = (then: number, now: number): string => {
	const elapsed = Math.max(0, now - then)
	if (elapsed < MINUTE) return "Just now"
	const [unit, size] =
		elapsed < HOUR
			? (["minute", MINUTE] as const)
			: elapsed < DAY
				? (["hour", HOUR] as const)
				: elapsed < WEEK
					? (["day", DAY] as const)
					: elapsed < MONTH
						? (["week", WEEK] as const)
						: elapsed < YEAR
							? (["month", MONTH] as const)
							: (["year", YEAR] as const)
	return relative.format(-Math.floor(elapsed / size), unit)
}

/** A size as the Finder writes it, in powers of 1000: `812 bytes`, `4.2 MB`. */
export const bytes = (count: number): string => {
	if (count < 1000) return `${Math.round(count)} bytes`
	const units = ["KB", "MB", "GB", "TB"]
	let value = count / 1000
	let unit = 0
	while (value >= 1000 && unit < units.length - 1) {
		value /= 1000
		unit++
	}
	return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

/** The file's extension, upper case, for the tile shown before there is a picture: `PDF`, `ZIP`. */
export const kindOf = (name: string): string => {
	const dot = name.lastIndexOf(".")
	return dot <= 0 || dot === name.length - 1 ? "FILE" : name.slice(dot + 1, dot + 5).toUpperCase()
}

/** The line under a download's name. */
export const detailOf = (download: Download, now: number): string =>
	Match.value(download.state).pipe(
		Match.when("Completed", () =>
			download.totalBytes > 0
				? `${bytes(download.totalBytes)} · ${ago(download.startedAt, now)}`
				: ago(download.startedAt, now),
		),
		Match.when("Cancelled", () => "Cancelled"),
		Match.when("Interrupted", () => "Failed"),
		Match.whenOr("Paused", "Progressing", () => {
			const received = bytes(download.receivedBytes)
			return downloadProgress(download) === null
				? received
				: `${received} of ${bytes(download.totalBytes)}`
		}),
		Match.exhaustive,
	)
