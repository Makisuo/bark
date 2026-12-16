import { runInNewContext } from "node:vm"
import { describe, expect, it } from "vitest"
import { installLinks } from "./link-page.ts"

type Held = {
	readonly shiftKey?: boolean
	readonly altKey?: boolean
	readonly metaKey?: boolean
	readonly ctrlKey?: boolean
}
/** What the fake frame's events carry: the pointer's path, the keys held, and a click's own fields. */
interface FakeEvent extends Held {
	readonly composedPath?: () => ReadonlyArray<unknown>
	readonly relatedTarget?: unknown
	readonly isTrusted?: boolean
	readonly button?: number
	readonly defaultPrevented?: boolean
	readonly preventDefault?: () => void
	readonly detail?: number
	readonly pointerType?: string
	readonly timeStamp?: number
	readonly key?: string
	readonly repeat?: boolean
}
/** How a click's press went, where it differs from the click: none, held otherwise, or long before. */
interface Press {
	readonly none?: boolean
	readonly held?: Held
	readonly target?: unknown
	readonly before?: number
}
type Listener = (event: FakeEvent) => void
type Keys = { shift: boolean; alt: boolean; meta: boolean; ctrl: boolean }
/** What the script posts, as the shell's `LinkReport` decodes it. */
type Post = { channel: string; payload: { _tag: string; url: string; keys: Keys } }

/**
 * A frame with just enough of the DOM for the script: nodes in a tree, whose path an event carries as
 * `composedPath` does (through shadow roots too), and the window's and the document's listeners, running
 * the same self-contained source each engine injects.
 */
const frame = ({ sub = false }: { readonly sub?: boolean } = {}) => {
	const posts: Array<Post> = []
	/** Whether each post said it came from the top frame (`top`), kept apart from what the tests compare. */
	const tops: Array<boolean | undefined> = []
	const listeners = new Map<string, Array<Listener>>()
	const on = (scope: string) => (type: string, listener: Listener) =>
		listeners.set(`${scope}:${type}`, [...(listeners.get(`${scope}:${type}`) ?? []), listener])
	class Node {
		constructor(readonly parent: Node | null = null) {}
		path(): Array<Node> {
			return [this, ...(this.parent?.path() ?? [])]
		}
	}
	class HTMLElement extends Node {
		constructor(
			parent: Node | null = null,
			readonly isContentEditable = false,
		) {
			super(parent)
		}
	}
	class HTMLAnchorElement extends HTMLElement {
		constructor(
			readonly href: string,
			parent: Node | null = null,
		) {
			super(parent, parent instanceof HTMLElement && parent.isContentEditable)
		}
		hasAttribute() {
			return true
		}
	}
	class HTMLAreaElement extends Node {}
	class SVGAElement extends Node {
		readonly href: { baseVal: string }
		constructor(href: string) {
			super()
			this.href = { baseVal: href }
		}
	}
	const context = {
		HTMLElement,
		HTMLAnchorElement,
		HTMLAreaElement,
		SVGAElement,
		URL,
		window: {
			addEventListener: on("window"),
			// An iframe's window has the page's above it; the top frame's is its own.
			get top(): object {
				return sub ? {} : this
			},
		},
		document: { addEventListener: on("document"), baseURI: "https://example.com/docs/" },
		post: (channel: string, { top, ...payload }: Post["payload"] & { top?: boolean }) => {
			tops.push(top)
			posts.push({ channel, payload })
		},
	}
	runInNewContext(`(${installLinks.toString()})()(post)`, context)
	const fire = (scope: string, type: string, event: FakeEvent) => {
		for (const listener of listeners.get(`${scope}:${type}`) ?? []) listener(event)
	}
	const mouse = (target: Node | null, held: Held = {}) => ({
		composedPath: () => target?.path() ?? [],
		shiftKey: false,
		altKey: false,
		metaKey: false,
		ctrlKey: false,
		...held,
	})
	return {
		posts,
		tops,
		payloads: () => posts.map((each) => each.payload),
		clicks: () => posts.map((each) => each.payload).filter((each) => each._tag === "Click"),
		link: (href: string, parent: Node | null = null) => new HTMLAnchorElement(href, parent),
		/** A box of text being edited, as a mail composer's. */
		editor: () => new HTMLElement(null, true),
		svgLink: (href: string) => new SVGAElement(href),
		text: (inside: Node | null = null) => new Node(inside),
		over: (target: Node | null, held?: Held) => fire("window", "mouseover", mouse(target, held)),
		move: (target: Node | null, held?: Held) => fire("window", "mousemove", mouse(target, held)),
		key: (held: Held) => fire("window", "keydown", mouse(null, held)),
		keyUp: (held: Held) => fire("window", "keyup", mouse(null, held)),
		/** A person's key, as the engine makes it (trusted), or a script's. */
		typed: (key: string, isTrusted = true, repeat = false) =>
			fire("window", "keydown", { ...mouse(null), key, isTrusted, repeat }),
		submit: () => fire("window", "submit", {}),
		leave: () => fire("document", "mouseout", { relatedTarget: null }),
		blur: () => fire("window", "blur", {}),
		/** A mouse's click on `target`, pressed there a moment before as it is held, unless `press` says. */
		click: (target: Node | null, held: Held = {}, more: FakeEvent = {}, press: Press = {}) => {
			let prevented = false
			const at = 10_000
			if (press.none !== true)
				fire("window", "mousedown", {
					...mouse(
						press.target === undefined ? target : (press.target as Node | null),
						press.held ?? held,
					),
					isTrusted: true,
					button: 0,
					timeStamp: at - (press.before ?? 80),
				})
			fire("window", "click", {
				...mouse(target, held),
				isTrusted: true,
				button: 0,
				detail: 1,
				pointerType: "mouse",
				timeStamp: at,
				defaultPrevented: false,
				preventDefault: () => {
					prevented = true
				},
				...more,
			})
			return prevented
		},
	}
}

const none = { shift: false, alt: false, meta: false, ctrl: false }

describe("installLinks", () => {
	it("says once that a person typed or sent a form, never for a script's key or a modifier held", () => {
		const page = frame()
		page.typed("a", false)
		page.typed("Shift")
		page.typed("Meta")
		// Enter held from the palette repeats into the page it opened.
		page.typed("Enter", true, true)
		expect(page.payloads()).toEqual([])
		page.typed("a")
		page.typed("b")
		page.submit()
		expect(page.payloads()).toEqual([{ _tag: "Gesture" }])
		const form = frame()
		form.submit()
		expect(form.payloads()).toEqual([{ _tag: "Gesture" }])
	})

	it("says whether it speaks from the page's top frame or an iframe's", () => {
		for (const sub of [false, true]) {
			const page = frame({ sub })
			const link = page.link("https://example.com/a")
			page.over(link)
			page.click(link, { shiftKey: true })
			expect(page.tops).toEqual(page.tops.map(() => !sub))
			expect(page.tops.length).toBeGreaterThan(1)
		}
	})

	it("says which link the pointer is over, once, and when it leaves it", () => {
		const page = frame()
		const link = page.link("https://example.com/a")
		page.over(link)
		page.move(link)
		page.over(page.text(link))
		page.over(page.text())
		page.over(page.text())
		expect(page.posts).toEqual([
			{ channel: "link", payload: { _tag: "Hover", url: "https://example.com/a", keys: none } },
			{ channel: "link", payload: { _tag: "Hover", url: "", keys: none } },
		])
	})

	it("says again when the keys held over the link change, and when the pointer leaves the frame", () => {
		const page = frame()
		const link = page.link("https://example.com/a")
		page.over(link)
		page.key({ shiftKey: true })
		page.move(link, { altKey: true, metaKey: true })
		page.leave()
		// Over nothing, a key says nothing.
		page.key({ shiftKey: true })
		expect(page.payloads()).toEqual([
			{ _tag: "Hover", url: "https://example.com/a", keys: none },
			{ _tag: "Hover", url: "https://example.com/a", keys: { ...none, shift: true } },
			{ _tag: "Hover", url: "https://example.com/a", keys: { ...none, alt: true, meta: true } },
			{ _tag: "Hover", url: "", keys: { ...none, alt: true, meta: true } },
		])
	})

	it("takes ⇧, ⌥ and ⌥⌘ clicks from the engine and leaves the rest to it", () => {
		const page = frame()
		const link = page.link("https://example.com/a")
		expect(page.click(link, { shiftKey: true })).toBe(true)
		expect(page.click(link, { altKey: true })).toBe(true)
		expect(page.click(link, { altKey: true, metaKey: true })).toBe(true)
		expect(page.click(link)).toBe(false)
		expect(page.click(link, { metaKey: true })).toBe(false)
		expect(page.click(link, { metaKey: true, shiftKey: true })).toBe(false)
		expect(page.clicks().map((each) => each.keys)).toEqual([
			{ ...none, shift: true },
			{ ...none, alt: true },
			{ ...none, alt: true, meta: true },
		])
	})

	it("leaves a click the page answered, a script's, and a link that is not a web page's alone", () => {
		const page = frame()
		const link = page.link("https://example.com/a")
		expect(page.click(link, { shiftKey: true }, { defaultPrevented: true })).toBe(false)
		expect(page.click(link, { shiftKey: true }, { isTrusted: false })).toBe(false)
		expect(page.click(link, { shiftKey: true }, { button: 1 })).toBe(false)
		expect(page.click(page.link("mailto:a@example.com"), { shiftKey: true })).toBe(false)
		expect(page.click(page.text(), { shiftKey: true })).toBe(false)
		expect(page.posts).toEqual([])
	})

	it("finds a link inside a shadow root, or an SVG one, where the event's target is its host", () => {
		const page = frame()
		// A web component's anchor: the window sees the host, the path the anchor inside it.
		page.over(page.text(page.text(page.link("https://example.com/shadow"))))
		page.over(page.text(page.svgLink("../chart")))
		// An address that is none says nothing, and throws nothing.
		page.over(page.svgLink("http://[bad"))
		expect(page.click(page.text(page.link("https://example.com/shadow")), { shiftKey: true })).toBe(true)
		expect(page.payloads().map((each) => `${each._tag} ${each.url}`)).toEqual([
			"Hover https://example.com/shadow",
			"Hover https://example.com/chart",
			"Hover ",
			"Click https://example.com/shadow",
		])
	})

	it("follows a key let go, forgets the link when the window loses focus, and skips a huge address", () => {
		const page = frame()
		const link = page.link("https://example.com/a")
		page.over(link, { shiftKey: true })
		page.keyUp({})
		page.blur()
		page.over(page.link(`https://example.com/${"a".repeat(2048)}`))
		expect(page.payloads()).toEqual([
			{ _tag: "Hover", url: "https://example.com/a", keys: { ...none, shift: true } },
			{ _tag: "Hover", url: "https://example.com/a", keys: none },
			{ _tag: "Hover", url: "", keys: none },
		])
	})

	it("leaves ⌃-clicks, a right-click's, to the engine and takes ⌥⇧-clicks for Peek", () => {
		const page = frame()
		const link = page.link("https://example.com/a")
		expect(page.click(link, { ctrlKey: true, shiftKey: true })).toBe(false)
		expect(page.click(link, { ctrlKey: true, altKey: true })).toBe(false)
		expect(page.click(link, { altKey: true, shiftKey: true })).toBe(true)
		expect(page.clicks().map((each) => each.keys)).toEqual([{ ...none, alt: true, shift: true }])
	})

	it("leaves a click to the engine that the shell would not answer: from the keyboard, a pen, or unpressed", () => {
		const page = frame()
		const link = page.link("https://example.com/a")
		const shift = { shiftKey: true }
		// ⇧-Enter on a focused link: a click with no press, `detail` 0.
		expect(page.click(link, shift, { detail: 0 }, { none: true })).toBe(false)
		expect(page.click(link, shift, { pointerType: "pen" })).toBe(false)
		expect(page.click(link, shift, { pointerType: "touch" })).toBe(false)
		expect(page.click(link, shift, {}, { none: true })).toBe(false)
		// ⇧ pressed after the press, or let go before the click.
		expect(page.click(link, shift, {}, { held: {} })).toBe(false)
		expect(page.click(link, {}, {}, { held: shift })).toBe(false)
		// Pressed on another link, or held down past a second.
		expect(page.click(link, shift, {}, { target: page.link("https://example.com/b") })).toBe(false)
		expect(page.click(link, shift, {}, { before: 1_001 })).toBe(false)
		expect(page.posts).toEqual([])
		// One press, one click.
		expect(page.click(link, shift, {}, { before: 1_000 })).toBe(true)
		expect(page.click(link, shift, {}, { none: true })).toBe(false)
		expect(page.clicks()).toHaveLength(1)
	})

	it("leaves ⇧ and ⌥ clicks in text being edited to it, where they place the selection", () => {
		const page = frame()
		const link = page.link("https://example.com/a", page.editor())
		expect(page.click(page.text(link), { shiftKey: true })).toBe(false)
		expect(page.click(link, { altKey: true })).toBe(false)
		expect(page.posts).toEqual([])
	})

	it("says the link again after a click Bark answered, the pointer still over it", () => {
		const page = frame()
		const link = page.link("https://example.com/a")
		page.over(link, { shiftKey: true })
		page.click(link, { shiftKey: true })
		expect(page.payloads().map((each) => each._tag)).toEqual(["Hover", "Click", "Hover"])
		expect(page.payloads()[2]).toEqual(page.payloads()[0])
	})
})
