import { DownloadId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { ago, bytes, detailOf, kindOf } from "./download-text.ts"

const MINUTE = 60_000
const now = Date.UTC(2026, 11, 2)

describe("ago", () => {
	it("writes the time since as Arc does", () => {
		expect(ago(now - 20_000, now)).toBe("Just now")
		expect(ago(now - 41 * MINUTE, now)).toBe("41 minutes ago")
		expect(ago(now - 25 * 60 * MINUTE, now)).toBe("1 day ago")
		expect(ago(now - 3 * 24 * 60 * MINUTE, now)).toBe("3 days ago")
	})
})

describe("bytes", () => {
	it("writes sizes in powers of 1000, as the Finder does", () => {
		expect(bytes(812)).toBe("812 bytes")
		expect(bytes(4_200_000)).toBe("4.2 MB")
		expect(bytes(312_000_000)).toBe("312 MB")
	})
})

describe("kindOf", () => {
	it("is the extension, or FILE without one", () => {
		expect(kindOf("report.pdf")).toBe("PDF")
		expect(kindOf("README")).toBe("FILE")
		expect(kindOf(".env")).toBe("FILE")
	})
})

describe("detailOf", () => {
	it("shows how much has arrived of a download still arriving", () => {
		const download = {
			id: DownloadId.make("a"),
			name: "a.zip",
			url: "",
			state: "Progressing" as const,
			receivedBytes: 1_500_000,
			totalBytes: 4_000_000,
			startedAt: now,
		}
		expect(detailOf(download, now)).toBe("1.5 MB of 4.0 MB")
	})
})
