import { Channel } from "@bark/protocol/channels"
import { Schema } from "effect"
import { runeDocument } from "./Document.ts"
import {
	BrowserUpdate,
	LittleArcId,
	type BrowserState,
	type ShellCommand,
	type SyncRequest,
	type Tab,
	TabId,
} from "@bark/protocol"
import { testBrowser } from "../test-shell.ts"

export const sidebar = (count: number) => {
	const state = {
		...testBrowser,
		addressBar: "Sidebar" as const,
		activeTabId: TabId.make("0"),
		tabs: Array.from({ length: count }, (_, i): Tab => ({
			id: TabId.make(String(i)),
			title: "Document " + i,
			url: "https://example.org/" + i,
			zone: "Today",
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
		})),
	}
	return selected(state, "0")
}

export const selected = (state: typeof testBrowser, id: string) => {
	const activeTabId = TabId.make(id)
	return {
		...state,
		activeTabId,
		profiles: state.profiles.map((p) => ({ ...p, activeTabId, tabs: state.tabs })),
	}
}

export const littleState = {
	...testBrowser,
	littleArcs: ["first", "second"].map((name) => ({
		id: LittleArcId.make(name),
		title: "Document " + name,
		profile: testBrowser.activeProfileId,
		url: "https://example.org/" + name,
		favicon: null,
		loading: false,
		canGoBack: true,
		canGoForward: false,
		toast: null,
		move: null,
	})),
}

const encode = Schema.encodeSync(BrowserUpdate)
export function documentFixture(search: string, initial: BrowserState) {
	const patches: string[] = []
	const controls: string[] = []
	const commands: (typeof ShellCommand.Encoded)[] = []
	const syncs: SyncRequest[] = []
	let revision = 0
	const doc = runeDocument(
		3,
		(line) => {
			if (line.startsWith("surface 3 ")) patches.push(line.slice("surface 3 ".length))
			else controls.push(line)
		},
		(channel, payload) => {
			if (channel === Channel.command) commands.push(payload)
			if (channel === Channel.sync) syncs.push(payload)
			if (channel === Channel.ready) state(initial)
		},
	)
	function state(state: BrowserState) {
		doc.message(Channel.state, encode({ _tag: "Snapshot", revision: ++revision, state }))
	}
	doc.resize({ width: 1440, height: 900 })
	doc.mount(Object.fromEntries(new URLSearchParams(search)))
	return { doc, commands, syncs, patches, controls, state }
}
