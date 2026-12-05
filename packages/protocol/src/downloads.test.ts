import { describe, expect, it } from "vitest"
import { canRetry, type Download, DownloadId } from "./downloads.ts"

const download = (state: Download["state"], url = "https://example.com/a.zip"): Download => ({
	id: DownloadId.make("1"),
	name: "a.zip",
	url,
	state,
	receivedBytes: 0,
	totalBytes: 0,
	startedAt: 0,
})

describe("canRetry", () => {
	it("offers a cancelled or interrupted download again", () => {
		expect(canRetry(download("Cancelled"))).toBe(true)
		expect(canRetry(download("Interrupted"))).toBe(true)
	})

	it("leaves one that finished or is still arriving", () => {
		expect(canRetry(download("Completed"))).toBe(false)
		expect(canRetry(download("Progressing"))).toBe(false)
		expect(canRetry(download("Paused"))).toBe(false)
	})

	it("leaves a file Bark wrote itself, which came from nowhere", () => {
		expect(canRetry(download("Interrupted", ""))).toBe(false)
	})
})
