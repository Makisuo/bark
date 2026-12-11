import { DownloadId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import {
	freeName,
	isRisky,
	keptDownloads,
	MAX_DOWNLOADS,
	restoredDownloads,
	revealLabel,
	type SavedDownload,
	thumbnailIdOf,
	withDownload,
} from "./download-files.ts"

describe("freeName", () => {
	it("keeps a name nobody has", () => {
		expect(freeName("report.pdf", () => false)).toBe("report.pdf")
	})

	it("numbers a taken name before its extension, as the Finder does", () => {
		const taken = new Set(["report.pdf", "report (1).pdf"])
		expect(freeName("report.pdf", (name) => taken.has(name))).toBe("report (2).pdf")
	})

	it("numbers a name with no extension, or only a dot file's", () => {
		expect(freeName("README", (name) => name === "README")).toBe("README (1)")
		expect(freeName(".env", (name) => name === ".env")).toBe(".env (1)")
	})
})

const saved = (id: string, state: SavedDownload["state"], startedAt: number): SavedDownload => ({
	id: DownloadId.make(id),
	name: `${id}.zip`,
	url: `https://example.com/${id}.zip`,
	state,
	receivedBytes: 10,
	totalBytes: 10,
	startedAt,
	path: `/Downloads/${id}.zip`,
})

describe("restoredDownloads", () => {
	it("keeps the original retry profile when reading old partition records", () => {
		const record = saved("example", "Interrupted", 1)
		const restored = restoredDownloads(
			["persist:bark", "persist:bark-work"].map((partition) => ({ ...record, partition })),
			() => true,
		)
		expect(restored).toEqual([
			{ ...record, profile: "default" },
			{ ...record, profile: "work" },
		])
	})
	it("marks a download the quit cut off as interrupted", () => {
		const [restored] = restoredDownloads([saved("a", "Progressing", 1)], () => true)
		expect(restored?.state).toBe("Interrupted")
	})

	it("forgets a finished download whose file is gone, and keeps the rest newest first", () => {
		const restored = restoredDownloads(
			[saved("old", "Completed", 1), saved("gone", "Completed", 2), saved("new", "Cancelled", 3)],
			(path) => !path.includes("gone"),
		)
		expect(restored.map(({ id }) => id)).toEqual(["new", "old"])
	})

	it(`keeps only the newest ${MAX_DOWNLOADS}`, () => {
		const many = Array.from({ length: MAX_DOWNLOADS + 5 }, (_, at) => saved(`d${at}`, "Completed", at))
		const restored = restoredDownloads(many, () => true)
		expect(restored).toHaveLength(MAX_DOWNLOADS)
		expect(restored[0]?.id).toBe(`d${MAX_DOWNLOADS + 4}`)
	})
})

describe("isRisky", () => {
	it("knows the installers, apps and scripts, in any case", () => {
		for (const name of ["Setup.DMG", "tool.pkg", "run.sh", "x.command", "app.exe", "a.AppImage", "s.ps1"])
			expect(isRisky(name)).toBe(true)
	})

	it("leaves documents, pictures and archives alone", () => {
		for (const name of ["report.pdf", "photo.jpg", "notes.txt", "source.zip", "README", ".sh"])
			expect(isRisky(name)).toBe(false)
	})

	it("is not fooled by trailing dots or spaces", () => {
		expect(isRisky("invoice.exe.")).toBe(true)
		expect(isRisky("invoice.exe  ")).toBe(true)
	})
})

describe("keptDownloads", () => {
	it("never keeps the Private profile's downloads in downloads.json", () => {
		const unsaved = new Set([DownloadId.make("private")])
		const kept = keptDownloads(
			[saved("private", "Completed", 2), saved("public", "Completed", 1)],
			unsaved,
		)
		expect(kept.map((each) => each.id)).toEqual(["public"])
	})
})

describe("withDownload", () => {
	it("puts the download on top, once", () => {
		const next = withDownload(
			[saved("a", "Completed", 1), saved("b", "Completed", 2)],
			saved("b", "Completed", 3),
		)
		expect(next.downloads.map((each) => each.id)).toEqual(["b", "a"])
		expect(next.dropped).toEqual([])
	})

	it("names the downloads that fall off the end of a full list", () => {
		const full = Array.from({ length: MAX_DOWNLOADS }, (_, index) =>
			saved(`old-${index}`, "Completed", index),
		)
		const next = withDownload(full, saved("new", "Completed", MAX_DOWNLOADS))
		expect(next.downloads).toHaveLength(MAX_DOWNLOADS)
		expect(next.downloads[0]?.id).toBe("new")
		expect(next.dropped).toEqual([`old-${MAX_DOWNLOADS - 1}`])
	})
})

describe("thumbnailIdOf", () => {
	it("decodes the id a thumbnail's path names", () => {
		expect(thumbnailIdOf("/abc%2D1")).toBe("abc-1")
	})

	it("has none for a path that is not encoded right", () => {
		expect(thumbnailIdOf("/%E0%A4%A")).toBeUndefined()
	})
})

describe("revealLabel", () => {
	it("says Finder on macOS and Folder elsewhere", () => {
		expect(revealLabel("darwin")).toBe("Show in Finder")
		expect(revealLabel("win32")).toBe("Show in Folder")
		expect(revealLabel("linux")).toBe("Show in Folder")
	})
})
