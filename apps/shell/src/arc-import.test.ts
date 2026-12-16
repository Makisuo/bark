import { describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { archivedFavicon, sidebarFavicon } from "./arc-import.ts"

describe("Arc's icons", () => {
	/** An Arc folder whose `cache` has an icon of `size` bytes for each id given. */
	const arcWith = (cache: string, icons: Record<string, number>) => {
		const dir = mkdtempSync(join(tmpdir(), "bark-arc-icons-"))
		mkdirSync(join(dir, cache))
		for (const [id, size] of Object.entries(icons))
			writeFileSync(join(dir, cache, createHash("md5").update(id).digest("hex")), Buffer.alloc(size, 1))
		return dir
	}

	it("keeps a pinned tab's big touch icon, and drops one past the sidebar's cap", () => {
		const dir = arcWith("SidebarItemsFaviconCache", {
			small: 600,
			touch: 16_500,
			huge: 32 * 1024 + 1,
		})
		try {
			const icon = sidebarFavicon(dir)
			expect(icon("small")).toMatch(/^data:image\/png;base64,/)
			expect(icon("touch")).toMatch(/^data:image\/png;base64,/)
			expect(icon("huge")).toBeNull()
			expect(icon("missing")).toBeNull()
		} finally {
			rmSync(dir, { recursive: true })
		}
	})

	it("keeps an archived tab's icon only up to the Archive's smaller cap", () => {
		const dir = arcWith("ArchiveItemsFaviconCache", {
			small: 8 * 1024,
			touch: 16_500,
		})
		try {
			const icon = archivedFavicon(dir)
			expect(icon("small")).toMatch(/^data:image\/png;base64,/)
			expect(icon("touch")).toBeNull()
		} finally {
			rmSync(dir, { recursive: true })
		}
	})
})
