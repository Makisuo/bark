import { type BrowserState, GroupId, TabId } from "@bark/protocol"
import { Result } from "effect"
import { describe, expect, it } from "vitest"
import { parseCaps, shownToAgent, slimState, statusLine } from "./mcp.ts"

describe("parseCaps", () => {
	it("always includes core, and adds the groups asked for", () => {
		const caps = Result.getOrThrow(parseCaps(" manage ,"))
		expect([...caps].sort()).toEqual(["core", "manage"])
	})

	it("reads all as every group an agent can be offered, but not the stream", () => {
		const caps = Result.getOrThrow(parseCaps("all"))
		expect(caps.has("eval")).toBe(true)
		expect(caps.has("manage")).toBe(true)
		expect(caps.has("stream")).toBe(false)
	})

	it("rejects a name it does not know, and names it", () => {
		const parsed = parseCaps("manage,evl")
		expect(Result.isFailure(parsed)).toBe(true)
		expect(Result.isFailure(parsed) && parsed.failure).toContain("evl")
	})

	it("rejects the stream group, which no MCP tool serves", () => {
		expect(Result.isFailure(parseCaps("stream"))).toBe(true)
	})
})

describe("slimState", () => {
	const tab = (id: string, title: string) => ({
		id: TabId.make(id),
		url: `https://example.com/${id}`,
		title,
		zone: "Today" as const,
		folder: null,
		favicon: null,
		tint: null,
		color: null,
		loading: false,
		canGoBack: false,
		canGoForward: false,
		audible: false,
		muted: false,
		problem: null,
		waking: false,
		asleep: false,
		snapshot: null,
		certificateError: false,
		name: null,
		pin: null,
		away: false,
	})
	const state: Pick<BrowserState, "tabs" | "activeTabId" | "groups" | "agent"> = {
		tabs: [tab("1", "One"), tab("2", "Two")],
		activeTabId: TabId.make("2"),
		groups: [
			{
				id: GroupId.make("g1"),
				name: "Research",
				color: "Blue",
				collapsed: false,
				tabs: [TabId.make("1")],
			},
			// Another profile's group, whose tab is not in `tabs`.
			{
				id: GroupId.make("g2"),
				name: "Elsewhere",
				color: "Red",
				collapsed: true,
				tabs: [TabId.make("9")],
			},
		],
		agent: { enabled: true, clients: 1, driving: [TabId.make("1")] },
	}

	it("names each tab's group and marks the active tab", () => {
		const slim = slimState(state)
		expect(slim.tabs.map((each) => [each.id, each.group, each.active])).toEqual([
			["1", "Research", false],
			["2", null, true],
		])
	})

	it("keeps only the groups of the tabs it lists", () => {
		expect(slimState(state).groups.map((group) => group.name)).toEqual(["Research"])
	})
})

describe("statusLine", () => {
	const status = {
		tab: TabId.make("4"),
		url: "https://example.com/",
		title: 'Say "hi"',
		loading: false,
		navigated: true,
		dialog: null,
	}

	it("quotes the page's title, since the page chose it", () => {
		expect(statusLine(status)).toBe('"Say \\"hi\\"" — https://example.com/ (tab 4) · navigated')
	})

	it("says a dialog is waiting, and how to answer it", () => {
		const line = statusLine({ ...status, navigated: false, dialog: "confirm: Leave?" })
		expect(line).toContain('dialog open: "confirm: Leave?"')
		expect(line).toContain("answer it with dialog")
	})

	it("calls an empty title untitled", () => {
		expect(statusLine({ ...status, title: "" }).startsWith("(untitled) — ")).toBe(true)
	})
})

describe("shownToAgent", () => {
	const labels = (...given: ReadonlyArray<string>) =>
		shownToAgent(given.map((label) => ({ label }))).map((image) => image.label)

	it("shows a styled shot's preview in place of its picture", () => {
		expect(labels("image", "preview")).toEqual(["preview"])
		expect(labels("shots[0].image", "shots[0].preview", "home")).toEqual(["shots[0].preview", "home"])
	})

	it("keeps a picture that has no preview beside it", () => {
		expect(labels("image", "mobile 393×852", "other.preview")).toEqual([
			"image",
			"mobile 393×852",
			"other.preview",
		])
	})
})
