import type { MediaReport, TabId } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { runeFlow, waitForPatch } from "./flow.ts"

const report = (title: string, rest: Partial<MediaReport> = {}): MediaReport => ({
	title,
	artist: "Night Radio",
	album: "",
	artwork: null,
	playing: true,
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
	...rest,
})

// The sidebar's player through a chat's chime, a song left playing, and Pause All Media.
it("shows no player for a chime, one for a song, and pauses everything from the command bar", () =>
	runeFlow(({ browser, memory, shell, overlay, capture, action, fill, press }) =>
		Effect.gen(function* () {
			const chat = browser.openTab("https://chat.example/", false, "Today")
			const music = browser.openTab("https://music.example/", false, "Today")
			browser.openTab("https://work.example/", true, "Today")
			const pageOf = (id: TabId) => browser.contentsOf(id)!.id
			const labelled = (label: string) => [...shell.nodes.values()].some((n) => n.attrs.label === label)
			/** Whether a rendered node of either surface says `text`. */
			const says = (text: string) =>
				[...shell.nodes.values(), ...overlay.nodes.values()].some((n) =>
					JSON.stringify(n).includes(text),
				)
			yield* waitForPatch(() => expect(labelled("work.example")).toBe(true))
			const chatPage = pageOf(chat)
			memory.emit({ _tag: "Audio", id: chatPage, audible: true })
			memory.emit({
				_tag: "Message",
				id: chatPage,
				channel: Channel.media,
				payload: report("", { duration: 1.2, lasting: false, canPause: false, canPlay: false }),
			})
			yield* waitForPatch(() =>
				expect(browser.state().tabs.find((t) => t.id === chat)?.audible).toBe(true),
			)
			yield* waitForPatch(() => expect(says("Mute chat.example")).toBe(true))
			expect(browser.state().nowPlaying).toEqual([])
			expect(says("Now Playing")).toBe(false)
			capture("chime-no-player")

			const musicPage = pageOf(music)
			memory.emit({ _tag: "Audio", id: musicPage, audible: true })
			memory.emit({
				_tag: "Message",
				id: musicPage,
				channel: Channel.media,
				payload: report("Midnight Drive"),
			})
			yield* waitForPatch(() =>
				expect(browser.state().nowPlaying.map((each) => each.tabId)).toEqual([music]),
			)
			yield* waitForPatch(() => expect(says("Midnight Drive")).toBe(true))
			capture("song-player")

			action("OpenLocation")
			yield* fill("Search or enter URL", "Pause All Media")
			yield* press("Search or enter URL", "Enter")
			yield* waitForPatch(() =>
				expect(browser.state().toast).toMatchObject({ kind: "PausedMedia", count: 2 }),
			)
			expect(memory.commands.filter((each) => each.op === "mediaAction")).toHaveLength(2)
			yield* waitForPatch(() => expect(says("Paused 2 Tabs")).toBe(true))
			capture("paused-all")
		}),
	))
