import { type MediaReport, TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { type MediaTab, MAX_PLAYERS, nowPlayingOf, playingTabs, siteOf } from "./now-playing.ts"

const tab = (id: string, heardAt: number | null, audible: boolean): MediaTab => ({
	id: TabId.make(id),
	title: `Tab ${id}`,
	url: "https://www.example.com/watch",
	favicon: "https://www.example.com/favicon.ico",
	audible,
	muted: false,
	heardAt,
	media: null,
})

const report: MediaReport = {
	title: "Song",
	artist: "Band",
	album: "Record",
	artwork: "https://cdn.example.com/cover.jpg",
	playing: false,
	canPlay: true,
	canPause: true,
	canPrevious: false,
	canNext: true,
}

describe("playingTabs", () => {
	it("skips the tab on screen and tabs that never made sound", () => {
		const tabs = [tab("a", 5, true), tab("b", null, false)]
		expect(playingTabs(tabs, [TabId.make("a")])).toEqual([])
	})

	it("skips every pane of a split on screen", () => {
		const tabs = [tab("left", 5, true), tab("right", 6, true), tab("away", 2, false)]
		expect(playingTabs(tabs, [TabId.make("left"), TabId.make("right")])[0]?.id).toBe("away")
	})

	it("prefers a tab making sound now over a paused one heard later", () => {
		const tabs = [tab("paused", 9, false), tab("playing", 2, true)]
		expect(playingTabs(tabs, [])[0]?.id).toBe("playing")
	})

	it("counts a tab whose page says it plays as playing through a quiet passage", () => {
		const quiet = { ...tab("quiet", 1, false), media: { ...report, playing: true } }
		expect(playingTabs([tab("beep", 9, false), quiet], [])[0]?.id).toBe("quiet")
	})

	it("takes the latest heard among tabs alike", () => {
		const tabs = [tab("old", 1, false), tab("new", 7, false), tab("mid", 4, false)]
		expect(playingTabs(tabs, [])[0]?.id).toBe("new")
	})

	it("stacks every tab heard, playing first, then latest, up to the cap", () => {
		const tabs = [tab("old", 1, false), tab("loud", 2, true), tab("new", 7, false), tab("mid", 4, false)]
		expect(playingTabs(tabs, []).map((each) => each.id)).toEqual(["loud", "new", "mid", "old"])
		const many = Array.from({ length: MAX_PLAYERS + 2 }, (_, index) => tab(`t${index}`, index, false))
		expect(playingTabs(many, [])).toHaveLength(MAX_PLAYERS)
	})
})

describe("siteOf", () => {
	it("names the host without www", () => {
		expect(siteOf("https://www.youtube.com/watch?v=1")).toBe("youtube.com")
		expect(siteOf("https://open.spotify.com/")).toBe("open.spotify.com")
	})

	it("keeps what is not a URL", () => {
		expect(siteOf("not a url")).toBe("not a url")
	})
})

describe("nowPlayingOf", () => {
	const served = (src: string) => src

	it("shows the tab's title and icon when the page set no session", () => {
		const shown = nowPlayingOf(tab("a", 1, true), served)
		expect(shown).toMatchObject({
			title: "Tab a",
			artist: "",
			site: "example.com",
			artwork: "https://www.example.com/favicon.ico",
			playing: true,
			canPrevious: false,
			canNext: false,
		})
	})

	it("shows the session's metadata and buttons", () => {
		const shown = nowPlayingOf({ ...tab("a", 1, false), media: report }, served)
		expect(shown).toMatchObject({
			title: "Song",
			artist: "Band",
			artwork: "https://cdn.example.com/cover.jpg",
			playing: false,
			canNext: true,
		})
	})

	it("falls back to the icon for artwork it cannot serve", () => {
		const shown = nowPlayingOf({ ...tab("a", 1, false), media: report }, () => null)
		expect(shown.artwork).toBe("https://www.example.com/favicon.ico")
	})
})
