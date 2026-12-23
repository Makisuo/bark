import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { DownloadId, type Download } from "@bark/protocol"
import { TestClock } from "effect/testing"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"
import { mountOverlay, runPlay } from "./test-play.ts"
import { testBrowser } from "./test-shell.ts"

const button = (name: string) => HtmlLocator.role("button", { name })
const url = "https://files.example/notes.txt"

it("cancels a partial download and retries from the same bucket without duplicating the row", () =>
	withBrowserPlay(({ app, play, memory }, browser) =>
		Effect.gen(function* () {
			const downloads = memory.downloads
			const id = downloads.start({ profile: browser.session().profile, url })
			expect(downloads.arrive(id, 4)).toBe(true)
			yield* app.click(button("Downloads"))
			yield* publish
			yield* play.expect(Locator.text("notes.txt")).toExist()
			yield* play.click(button("Cancel Download"))
			yield* publish
			expect(downloads.ids()).toEqual([])
			expect(browser.state().downloads).toMatchObject([{ state: "Cancelled" }])
			yield* play.click(button("Retry"))
			yield* publish
			const [retry] = downloads.ids()
			expect(retry).toBeDefined()
			expect(retry).not.toBe(id)
			expect(downloads.arrive(retry!)).toBe(true)
			// The file is moved into place outside the test clock before Bark publishes completion.
			yield* publishUntil(
				"the retried file to land",
				() => browser.state().downloads[0]?.state === "Completed",
			)
			expect(browser.state().downloads).toMatchObject([{ url, state: "Completed" }])
			yield* play.expect(button("Retry")).toBeAbsent()
			yield* play.click(Locator.attr("title", "notes.txt"))
			yield* publish
			expect(browser.state().overlay).toBeNull()
		}),
	))

it("says so when the file of a finished download is no longer there", () =>
	withBrowserPlay(({ app, play, memory }, browser, root) =>
		Effect.gen(function* () {
			memory.downloads.arrive(memory.downloads.start({ profile: browser.session().profile, url }))
			yield* publishUntil("the file to land", () => browser.state().downloads[0]?.state === "Completed")
			rmSync(join(root, "Downloads", "notes.txt"))
			yield* app.click(button("Downloads"))
			yield* publish
			yield* play.click(Locator.attr("title", "notes.txt"))
			yield* publish
			expect(browser.state().overlay).toBeNull()
			// The toast waits until the bucket has faded.
			yield* publishUntil("the toast", () => browser.state().toast?.kind === "DownloadMissing")
		}),
	))

it("says how long the rest takes once its pace is known, and stops saying so once it is whole", () =>
	withBrowserPlay(({ app, play, memory }, browser) =>
		Effect.gen(function* () {
			const { profile } = browser.session()
			const id = memory.downloads.start({ profile, url, content: "x".repeat(100_000) })
			yield* app.click(button("Downloads"))
			memory.downloads.arrive(id, 1000)
			yield* publish
			yield* play.expect(Locator.text("1.0 KB of 100 KB")).toExist()
			for (let second = 0; second < 3; second++) {
				yield* TestClock.adjust("1 second")
				memory.downloads.arrive(id, 1000)
				yield* publish
			}
			// 96 KB more, at a kilobyte a second.
			yield* play.expect(Locator.text("2 min left · 100 KB")).toExist()
			memory.downloads.arrive(id)
			yield* publishUntil("the file to land", () => browser.state().downloads[0]?.state === "Completed")
			expect(browser.state().downloads[0]).not.toHaveProperty("secondsLeft")
			yield* play.expect(Locator.text("left")).toBeAbsent()
		}),
	))

it("expands the five most recent downloads to reveal older files", () =>
	withBrowserPlay(({ app, play, memory }, browser) =>
		Effect.gen(function* () {
			for (let i = 0; i < 6; i++) {
				const id = memory.downloads.start({
					profile: browser.session().profile,
					url: "https://files.example/file-" + i + ".txt",
				})
				memory.downloads.arrive(id)
				yield* publish
			}
			yield* app.fire(button("Downloads"), "pointerenter")
			yield* TestClock.adjust(140)
			yield* publish
			const oldest = Locator.text("file-0.txt")
			yield* play.expect(oldest).toBeAbsent()
			yield* play.click(button("Show All 6"))
			yield* publish
			yield* play.expect(oldest).toExist()
			expect(browser.state().overlay).toMatchObject({ _tag: "Downloads", expanded: true })
		}),
	))

it("clears the list but for what still arrives, and keeps the files", () =>
	withBrowserPlay(({ play, memory }, browser, root) =>
		Effect.gen(function* () {
			const { profile } = browser.session()
			const start = (name: string) =>
				memory.downloads.start({ profile, url: "https://files.example/" + name })
			const arriving = start("arriving.txt")
			memory.downloads.arrive(arriving, 4)
			browser.run({ _tag: "OpenDownloads", anchor: null, expanded: true })
			yield* publish
			yield* play.expect(Locator.text("arriving.txt")).toExist()
			yield* play.expect(button("Clear List")).toBeAbsent()
			memory.downloads.arrive(start("done.txt"))
			memory.downloads.fail(start("failed.txt"))
			yield* publishUntil(
				"the others to end",
				() => browser.state().downloads.filter((each) => each.state === "Progressing").length === 1,
			)
			yield* play.click(button("Clear List"))
			yield* publish
			expect(browser.state().downloads.map((each) => each.name)).toEqual(["arriving.txt"])
			expect(existsSync(join(root, "Downloads", "done.txt"))).toBe(true)
			expect(browser.state().overlay?._tag).toBe("Downloads")
			yield* play.expect(button("Clear List")).toBeAbsent()
			expect(memory.downloads.arrive(arriving)).toBe(true)
		}),
	))

it("cancels a brief bucket hover and never replaces an open palette", () =>
	withBrowserPlay(({ app, commands }, browser) =>
		Effect.gen(function* () {
			const bucket = button("Downloads")
			yield* app.fire(bucket, "pointerenter")
			yield* TestClock.adjust(100)
			yield* app.fire(bucket, "pointerleave")
			yield* TestClock.adjust(100)
			expect(browser.state().overlay).toBeNull()
			browser.runUserAction("NewTab", "Ui")
			yield* publish
			yield* app.fire(bucket, "pointerenter")
			yield* TestClock.adjust(140)
			expect(browser.state().overlay?._tag).toBe("Palette")
			expect(commands).not.toContain("OpenDownloads")
		}),
	))

const anchor = { x: 8, y: 856, width: 28, height: 28 }
const peek = { ...testBrowser, overlay: { _tag: "Downloads", anchor, expanded: false } as const }

it("keeps a peek open on reentry and closes only after the pointer stays away", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			yield* shell.state(peek)
			yield* play.expect(button("Show All")).toExist()
			yield* play.fire(button("Downloads"), "pointerleave")
			yield* TestClock.adjust(150)
			yield* play.fire(button("Downloads"), "pointerenter")
			yield* TestClock.adjust(100)
			expect(shell.sent).toEqual([])
			yield* play.fire(button("Downloads"), "pointerleave")
			yield* TestClock.adjust(220)
			expect(shell.sent).toEqual([{ _tag: "CloseOverlay" }])
		}),
	))

it("keeps a peek open while the pointer is over its card", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			yield* shell.state(peek)
			const card = HtmlLocator.role("group", { name: "Recent downloads" })
			yield* play.fire(button("Downloads"), "pointerleave")
			yield* play.fire(card, "pointerenter")
			yield* TestClock.adjust(1000)
			expect(shell.sent).toEqual([])
			yield* play.fire(card, "pointerleave")
			yield* TestClock.adjust(220)
			expect(shell.sent).toEqual([{ _tag: "CloseOverlay" }])
		}),
	))

it("keeps an expanded bucket at its anchor past the peek's pending close", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			yield* shell.state(peek)
			yield* play.fire(button("Downloads"), "pointerleave")
			yield* play.click(button("Show All"))
			yield* shell.state({ ...peek, overlay: { ...peek.overlay, expanded: true } })
			yield* TestClock.adjust(220)
			yield* play.expect(button("Open Folder")).toExist()
			yield* play.expect(button("Show All")).toBeAbsent()
			expect(shell.sent).toEqual([{ _tag: "OpenDownloads", expanded: true, anchor }])
		}),
	))

const file: Download = {
	id: DownloadId.make("notes"),
	name: "notes.txt",
	url,
	state: "Interrupted",
	totalBytes: 0,
	receivedBytes: 812,
	startedAt: 0,
}

it("replaces Retry with a cancel action when an interrupted transfer resumes without a known size", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			yield* shell.state({ ...peek, downloads: [file] })
			yield* play.expect(Locator.text("Failed")).toExist()
			yield* play.click(button("Retry"))
			yield* shell.state({ ...peek, downloads: [{ ...file, state: "Progressing" }] })
			yield* play.expect(button("Retry")).toBeAbsent()
			yield* play.expect(Locator.text("812 bytes")).toExist()
			yield* shell.state({ ...peek, downloads: [{ ...file, state: "Paused", totalBytes: 2000 }] })
			yield* play.expect(Locator.text("812 bytes of 2.0 KB")).toExist()
			yield* play.click(button("Cancel Download"))
			expect(shell.sent).toEqual([
				{ _tag: "RetryDownload", id: file.id },
				{ _tag: "CancelDownload", id: file.id },
			])
		}),
	))

it("offers reveal instead of retry for a failed local file without a source URL", () =>
	runPlay(
		Effect.gen(function* () {
			const { play, shell } = yield* mountOverlay
			yield* shell.state({
				...peek,
				downloads: [{ ...file, url: "" }],
				revealLabel: "Show in Explorer",
			})
			yield* play.expect(button("Retry")).toBeAbsent()
			yield* play.click(button("Show in Explorer"))
			expect(shell.sent).toEqual([{ _tag: "RevealDownload", id: file.id }, { _tag: "CloseOverlay" }])
		}),
	))
