import { type MediaReport, TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import {
	framesMedia,
	hasPlayer,
	isPlaying,
	type MediaTab,
	MAX_PLAYERS,
	nowPlayingOf,
	playingTabs,
	siteOf,
} from "./now-playing.ts"

/** A tab with an embedded player, unless said otherwise: one a card is for. */
const tab = (id: string, heardAt: number | null, audible: boolean): MediaTab => ({
	id: TabId.make(id),
	title: `Tab ${id}`,
	url: "https://www.example.com/watch",
	favicon: "https://www.example.com/favicon.ico",
	audible,
	muted: false,
	heardAt,
	media: null,
	mediaAt: 0,
	frameMedia: { lasting: true, pictureInPicture: false },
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
	position: 42,
	duration: 180,
	rate: 1,
	video: false,
	lasting: true,
	pictureInPicture: false,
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

	// A Slack or Calendar chime used to leave a paused card
	// behind for good.
	it("makes no card for a ding or Web Audio alone", () => {
		const ding = { ...tab("ding", 5, false), frameMedia: null, media: { ...report, lasting: false } }
		const webAudio = { ...tab("game", 6, true), frameMedia: null }
		expect(hasPlayer(ding)).toBe(false)
		expect(hasPlayer(webAudio)).toBe(false)
		expect(playingTabs([ding, webAudio], [])).toEqual([])
	})

	it("makes a card for a page's lasting media or Media Session, or a player in a frame of it", () => {
		const page = { ...tab("page", 5, false), frameMedia: null, media: report }
		const frame = { ...tab("frame", 6, false), frameMedia: { lasting: true, pictureInPicture: false } }
		// A chime after the real player keeps the card the player made.
		const both = { ...frame, id: TabId.make("both"), media: { ...report, lasting: false } }
		expect(playingTabs([page, frame, both], []).map((each) => each.id)).toEqual(["frame", "both", "page"])
	})

	// The video floats on screen already.
	it("skips a tab whose video is in Picture in Picture, and shows it again when the video is back", () => {
		const floating = { ...tab("film", 5, true), media: { ...report, pictureInPicture: true } }
		const inFrame = { ...tab("embed", 6, true), frameMedia: { lasting: true, pictureInPicture: true } }
		expect(playingTabs([floating, inFrame], [])).toEqual([])
		const back = { ...floating, media: { ...report, pictureInPicture: false } }
		expect(playingTabs([back, inFrame], []).map((each) => each.id)).toEqual(["film"])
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

describe("isPlaying", () => {
	it("counts a tab heard now, or one whose page says it plays", () => {
		expect(isPlaying({ audible: true, media: null })).toBe(true)
		expect(isPlaying({ audible: false, media: { ...report, playing: true } })).toBe(true)
		expect(isPlaying({ audible: false, media: report })).toBe(false)
	})
})

describe("framesMedia", () => {
	it("keeps one frame's player when another frame of the page has none", () => {
		const player = { frame: "player", lasting: true, pictureInPicture: false }
		const ad = { frame: "ad", lasting: false, pictureInPicture: false }
		expect(framesMedia([player, ad])).toEqual({ lasting: true, pictureInPicture: false })
		expect(framesMedia([ad, { ...player, pictureInPicture: true }])).toEqual({
			lasting: true,
			pictureInPicture: true,
		})
		expect(framesMedia([])).toBeNull()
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
			artwork: null,
			favicon: "https://www.example.com/favicon.ico",
			playing: true,
			canPrevious: false,
			canNext: false,
		})
	})

	it("shows the session's metadata and buttons", () => {
		const shown = nowPlayingOf({ ...tab("a", 1, false), media: report, mediaAt: 1_000 }, served)
		expect(shown).toMatchObject({
			position: 42,
			positionAt: 1_000,
			duration: 180,
			video: false,
			title: "Song",
			artist: "Band",
			artwork: "https://cdn.example.com/cover.jpg",
			favicon: "https://www.example.com/favicon.ico",
			playing: false,
			canNext: true,
		})
	})

	it("shows no artwork it cannot serve, and keeps the icon", () => {
		const shown = nowPlayingOf({ ...tab("a", 1, false), media: report }, () => null)
		expect(shown).toMatchObject({ artwork: null, favicon: "https://www.example.com/favicon.ico" })
	})
})
