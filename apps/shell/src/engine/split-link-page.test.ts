import { runInNewContext } from "node:vm"
import { describe, expect, it } from "vitest"
import { splitLinksAllowed, splitLinkScript } from "./split-link-page.ts"

/**
 * A page with just enough of the DOM for the script, `1000` by `600`, running the same self-contained
 * source Bark's isolated world runs. `frame` makes it a frame inside the page. `allowed` is what the shell
 * last told the page (`splitLinksAllowed`), with an event the shell's script dispatches on the window.
 */
const page = ({
	frame = false,
	allowed = true,
}: { readonly frame?: boolean; readonly allowed?: boolean } = {}) => {
	const posts: Array<readonly [string, unknown]> = []

	class Element {
		matches(_selector: string) {
			return false
		}
	}
	class HTMLElement extends Element {
		isContentEditable = false
	}
	/** A text field: it takes a link dropped on it as its own text. */
	class Field extends HTMLElement {
		override matches(selector: string) {
			return selector.split(", ").includes("input")
		}
	}
	class Event {
		isTrusted = true
		prevented = false
		stopped = false
		/** `path` is where the event went, from its target out to the window (`composedPath`). */
		constructor(readonly path: ReadonlyArray<unknown> = []) {}
		composedPath() {
			return this.path
		}
		preventDefault() {
			this.prevented = true
		}
		stopImmediatePropagation() {
			this.stopped = true
		}
	}
	type Listener = (event: Event) => void
	const listeners = new Map<string, Array<Listener>>()
	class DragEvent extends Event {
		constructor(
			readonly clientX: number,
			readonly clientY: number,
			readonly dataTransfer: {
				types: Array<string>
				dropEffect: string
				getData: (type: string) => string
			},
			readonly timeStamp: number,
			path: ReadonlyArray<unknown>,
		) {
			super(path)
		}
	}
	const scope = {
		innerWidth: 1000,
		innerHeight: 600,
		addEventListener: (type: string, listener: Listener) =>
			listeners.set(type, [...(listeners.get(type) ?? []), listener]),
		Element,
		HTMLElement,
		DragEvent,
		post: (channel: string, payload: unknown) => posts.push([channel, payload]),
		get window(): object {
			return scope
		},
		get top(): object {
			return frame ? {} : scope
		},
	}
	runInNewContext(splitLinkScript("post", 60), scope)
	const fire = <E extends Event>(type: string, event: E) => {
		for (const listener of listeners.get(type) ?? []) listener(event)
		return event
	}
	// The shell's script runs in another world than the script's, and only the event crosses.
	class Said extends Event {
		constructor(readonly type: string) {
			super()
			this.isTrusted = false
		}
	}
	const tell = (can: boolean) =>
		runInNewContext(splitLinksAllowed(can), {
			Event: Said,
			dispatchEvent: (event: Said) => fire(event.type, event),
		})
	tell(allowed)
	let time = 0
	const drag = (
		x: number,
		y: number,
		types: Array<string>,
		{ uri = "https://dropped.example/", onto = [new HTMLElement()], after = 2000 } = {},
	) => {
		time += after
		return new DragEvent(
			x,
			y,
			{
				types,
				dropEffect: "none",
				getData: (type) => (type === "text/uri-list" ? `# a comment\r\n${uri}` : ""),
			},
			time,
			onto,
		)
	}
	return { posts, fire, drag, tell, HTMLElement, Field, Event }
}

describe("installSplitLinks", () => {
	it("takes a link let go near the page's edge, with where it was let go", () => {
		const { posts, fire, drag } = page()
		const over = fire("dragover", drag(990, 300, ["text/uri-list"]))
		expect(over.prevented).toBe(true)
		const dropped = fire("drop", drag(990, 300, ["text/uri-list"]))
		expect(dropped.prevented).toBe(true)
		expect(posts).toEqual([
			[
				"splitLink",
				{ _tag: "Drop", url: "https://dropped.example/", x: 990, y: 300, width: 1000, height: 600 },
			],
		])
	})

	it("leaves the page its drops away from the edge, files, and links that are not the web", () => {
		const { posts, fire, drag } = page()
		expect(fire("dragover", drag(500, 300, ["text/uri-list"])).prevented).toBe(false)
		expect(fire("drop", drag(500, 300, ["text/uri-list"])).prevented).toBe(false)
		expect(fire("drop", drag(10, 300, ["text/uri-list", "Files"])).prevented).toBe(false)
		expect(fire("drop", drag(10, 300, ["text/uri-list"], { uri: "file:///etc/hosts" })).prevented).toBe(
			false,
		)
		const made = drag(10, 300, ["text/uri-list"])
		made.isTrusted = false
		expect(fire("drop", made).prevented).toBe(false)
		expect(posts).toEqual([])
	})

	it("leaves a text field or an editable part of the page the link dropped on it", () => {
		const { posts, fire, drag, Field, HTMLElement } = page()
		expect(fire("drop", drag(10, 30, ["text/uri-list"], { onto: [new Field()] })).prevented).toBe(false)
		const editable = new HTMLElement()
		editable.isContentEditable = true
		expect(
			fire("drop", drag(10, 30, ["text/uri-list"], { onto: [new HTMLElement(), editable] })).prevented,
		).toBe(false)
		expect(posts).toEqual([])
	})

	it("leaves the page a second drop within a second of the last one it took", () => {
		const { posts, fire, drag } = page()
		expect(fire("drop", drag(10, 300, ["text/uri-list"])).prevented).toBe(true)
		expect(fire("drop", drag(10, 300, ["text/uri-list"], { after: 500 })).prevented).toBe(false)
		expect(fire("drop", drag(10, 300, ["text/uri-list"], { after: 1000 })).prevented).toBe(true)
		expect(posts).toHaveLength(2)
	})

	// A Favorite, a full split, Peek, a Little Arc or a side panel: the shell never says the page can
	// split, so its drops do what they do without Split View.
	it("keeps every drop the page's until the shell says its tab can split", () => {
		const { posts, fire, drag, tell } = page({ allowed: false })
		expect(fire("dragover", drag(10, 300, ["text/uri-list"])).prevented).toBe(false)
		expect(fire("drop", drag(10, 300, ["text/uri-list"])).prevented).toBe(false)
		expect(posts).toEqual([])
		tell(true)
		expect(fire("drop", drag(10, 300, ["text/uri-list"])).prevented).toBe(true)
		tell(false)
		expect(fire("drop", drag(10, 300, ["text/uri-list"])).prevented).toBe(false)
		expect(posts).toHaveLength(1)
	})

	// A sloppy click on a nav link, or a draggable card: a drag the page began is its own to finish.
	it("leaves the page a link dragged within it, and takes one from outside once that drag ends", () => {
		const { posts, fire, drag, Event } = page()
		fire("dragstart", new Event())
		expect(fire("dragover", drag(10, 300, ["text/uri-list"])).prevented).toBe(false)
		expect(fire("drop", drag(10, 300, ["text/uri-list"])).prevented).toBe(false)
		fire("dragend", new Event())
		// A page's script cannot make a drag of its own look like one.
		const forged = new Event()
		forged.isTrusted = false
		fire("dragstart", forged)
		expect(fire("drop", drag(10, 300, ["text/uri-list"])).prevented).toBe(true)
		expect(posts).toHaveLength(1)
	})

	it("takes no drop in a frame, whose place is not the pane's", () => {
		const { posts, fire, drag } = page({ frame: true })
		expect(fire("drop", drag(10, 300, ["text/uri-list"])).prevented).toBe(false)
		expect(posts).toEqual([])
	})
})
