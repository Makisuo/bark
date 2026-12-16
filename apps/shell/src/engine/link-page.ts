/**
 * The page's side of Arc's link preview and modified clicks (`link-preview.ts` in `@bark/protocol`): a
 * script each engine runs in every frame before the page's own, in Bark's isolated world
 * (`isolated-page.ts`), whose line to the shell the page's own scripts cannot reach. It tells the shell
 * which link is under the pointer and which keys are held, that a person typed or sent a form there, and hands it the clicks Bark answers itself:
 * ⇧ (Peek), ⌥ (Split View) and ⌥⌘ (Little Arc). Chromium would open a window for a ⇧-click and download a
 * ⌥-click's link, and WebKit likewise, so those clicks are kept from the page's engine once the page has
 * left them alone. It takes only a mouse's click whose press it saw on the same link, held the same, a
 * moment before: the clicks the shell can answer (it waits for the host's word of the same press). Any
 * other click, a link activated from the keyboard or a tap of a pen, stays the engine's, and so does a
 * ⌘-click: it opens a tab.
 *
 * BOUNDARY: the reports cross to the shell as this script shaped them from the page's DOM: the shell
 * decodes them with `LinkReport` from `@bark/protocol`.
 */

/** What the page tells the shell, on the `link` channel. */
type Post = (channel: "link", payload: unknown) => void

/** Each engine installs this function by source at document start. Keep it self-contained. */
export const installLinks = () => (post: Post) => {
	/** A longer address is not worth a preview: a `data:` link, say. */
	const LONGEST = 2048
	/** How long after its press a click is still Bark's; the shell waits a little longer for its word. */
	const PRESS_TO_CLICK = 1000
	/** Whether this is the page's top frame, not an iframe's: a Little Arc loads only its links in place. */
	const top = window === window.top
	type Keys = { shift: boolean; alt: boolean; meta: boolean; ctrl: boolean }
	const keysOf = (event: MouseEvent | KeyboardEvent): Keys => ({
		shift: event.shiftKey,
		alt: event.altKey,
		meta: event.metaKey,
		ctrl: event.ctrlKey,
	})
	const hrefOf = (target: EventTarget): string | undefined => {
		if (target instanceof HTMLAnchorElement || target instanceof HTMLAreaElement)
			return target.hasAttribute("href") ? target.href : undefined
		// An SVG link's address is relative to the document, as an anchor's is.
		if (target instanceof SVGAElement && target.href.baseVal !== "")
			return URL.canParse(target.href.baseVal, document.baseURI)
				? new URL(target.href.baseVal, document.baseURI).href
				: ""
		return undefined
	}
	// The event's path, not its target: a link inside a shadow root reaches the window as its host.
	const addressOf = (event: Event): string => {
		for (const target of event.composedPath()) {
			const href = hrefOf(target)
			if (href !== undefined) return href.length > LONGEST ? "" : href
		}
		return ""
	}
	const editable = (target: EventTarget) => target instanceof HTMLElement && target.isContentEditable
	let said = ""
	let url = ""
	let keys: Keys = { shift: false, alt: false, meta: false, ctrl: false }
	const say = () => {
		const next = `${url}\n${keys.shift}${keys.alt}${keys.meta}${keys.ctrl}`
		if (next === said) return
		said = next
		post("link", { _tag: "Hover", url, keys, top })
	}
	const pointed = (event: MouseEvent) => {
		url = addressOf(event)
		keys = keysOf(event)
		say()
	}
	window.addEventListener("mouseover", pointed, true)
	// The keys held change between moves.
	window.addEventListener(
		"mousemove",
		(event) => {
			if (url === "") return
			keys = keysOf(event)
			say()
		},
		true,
	)
	const pressed = (event: KeyboardEvent) => {
		if (url === "") return
		keys = keysOf(event)
		say()
	}
	window.addEventListener("keydown", pressed, true)
	window.addEventListener("keyup", pressed, true)
	// A person's key (not a modifier held for a click) or a form sent, once a document: what the tab does
	// from then on is theirs, not a redirect's (`Gesture`). A page's own script can send a form, never a key.
	let gestured = false
	const gesture = () => {
		if (gestured) return
		gestured = true
		post("link", { _tag: "Gesture" })
	}
	window.addEventListener(
		"keydown",
		(event) => {
			// A key held down from the palette (Enter) repeats into the page it opened: not the person's.
			if (event.isTrusted && !event.repeat && !/^(Shift|Alt|Meta|Control)$/.test(event.key)) gesture()
		},
		true,
	)
	window.addEventListener("submit", gesture, true)
	// The pointer left the frame, or the frame the window.
	document.addEventListener(
		"mouseout",
		(event) => {
			if (event.relatedTarget !== null || url === "") return
			url = ""
			say()
		},
		true,
	)
	window.addEventListener("blur", () => {
		if (url === "") return
		url = ""
		say()
	})
	// The press a click ends: where it was, the keys held, and when.
	let down: { readonly href: string; readonly keys: Keys; readonly at: number } | null = null
	window.addEventListener(
		"mousedown",
		(event) => {
			down =
				event.isTrusted && event.button === 0
					? { href: addressOf(event), keys: keysOf(event), at: event.timeStamp }
					: null
		},
		true,
	)
	// At the window as the click bubbles back up, after the handlers on the link and the elements round
	// it: a click one of them answered (`preventDefault`) or stopped short of the window stays the page's.
	// A handler the page itself puts on the window runs after this one, and cannot keep the click from Bark.
	window.addEventListener("click", (event) => {
		const press = down
		down = null
		// A script's click, a link activated from the keyboard (no press, `detail` 0) and a pen's or a
		// finger's tap stay the engine's: only a mouse's press is one the shell hears of.
		if (!event.isTrusted || event.button !== 0 || event.detail === 0 || event.defaultPrevented) return
		if ("pointerType" in event && event.pointerType !== "mouse") return
		const href = addressOf(event)
		if (!/^https?:/i.test(href)) return
		const held = keysOf(event)
		const ours = !held.ctrl && ((held.shift && !held.meta) || (held.alt && !held.shift))
		// Pressed elsewhere, held otherwise when pressed (a key let go or pressed since), or held a long time:
		// the shell would not answer it, so the engine does.
		const pressed =
			press !== null &&
			press.href === href &&
			event.timeStamp - press.at <= PRESS_TO_CLICK &&
			press.keys.shift === held.shift &&
			press.keys.alt === held.alt &&
			press.keys.meta === held.meta &&
			press.keys.ctrl === held.ctrl
		// In text being edited (a mail being written), ⇧ and ⌥ clicks place and stretch the selection.
		if (!ours || !pressed || event.composedPath().some(editable)) return
		event.preventDefault()
		post("link", { _tag: "Click", url: href, keys: held, top })
		// Bark forgot the link with the click; the pointer is still over it.
		if (url === "") return
		said = ""
		say()
	})
}
