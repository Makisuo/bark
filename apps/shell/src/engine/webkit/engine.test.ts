import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { ContentRules } from "@bark/engine"
import { webKitEngine } from "./engine.ts"

const rulesOf = (blocked: ReadonlyArray<string>, provisional = false): ContentRules => ({
	blocked,
	allowed: [],
	exceptions: [],
	paused: {},
	pageScript: "",
	isolatedScript: "",
	...(provisional && { provisional: true }),
})

const roots: string[] = []
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe("WebKit's content rules", () => {
	it("keeps the provisional lists at launch for the next launch, and removes what no rules use", () => {
		const root = mkdtempSync(join(tmpdir(), "bark-webkit-rules-"))
		roots.push(root)
		const folder = join(root, "content-blocking", "webkit")
		const sent = (rules: ContentRules) => {
			const said = webKitEngine.contentRules?.(rules, root) ?? {}
			// SAFETY: the WebKit hook gives each list's identifier and file (`webKitContentRules`).
			const lists = said["lists"] as ReadonlyArray<{ readonly id: string }>
			// SAFETY: as above, the identifiers WebKit is to keep.
			return { lists: lists.map(({ id }) => id), keep: said["keep"] as ReadonlyArray<string>, said }
		}
		// The bundled list's rules at launch, then all the lists' once their copies are read.
		const bundled = sent(rulesOf(["ads.example"], true))
		expect(bundled.said).toMatchObject({ prune: false })
		writeFileSync(join(folder, "bark-blocking-old.json"), "[]")
		const all = sent(rulesOf(["ads.example", "tracker.example"]))
		expect(all.said).toMatchObject({ prune: true })
		expect(all.keep).toEqual(bundled.lists)
		const files = readdirSync(folder).sort()
		expect(files).toEqual([...bundled.lists, ...all.lists].map((id) => `${id}.json`).sort())
		expect(existsSync(join(folder, "bark-blocking-old.json"))).toBe(false)
	})
})
