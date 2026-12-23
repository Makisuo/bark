/**
 * The page's side of Arc's link preview and modified clicks (`link-preview.ts` in `@bark/protocol`): a
 * script each engine runs in every frame before the page's own, in Bark's isolated world
 * (`isolated-page.ts`), whose line to the shell the page's own scripts cannot reach. It tells the shell
 * which link is under the pointer and which keys are held, whether the site left Undo unused,
 * and that a person typed or sent a form there. It hands the shell the clicks Bark answers itself:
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
export const installLinks = (mac: boolean) => (post: Post) => {
	/** A longer address is not worth a preview: a `data:` link, say. */
	const LONGEST = 2048
	/** How long the page has, once it hears a ⌘Z, to say whether it was used (`UNDO_ANSWER_MS`). */
	const UNDO_ANSWER = 2000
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
	let url = ""
	let keys: Keys = { shift: false, alt: false, meta: false, ctrl: false }
	let sent = ""
	let pending: number | undefined
	const say = (address = url) => {
		if (pending !== undefined) {
			window.clearTimeout(pending)
			pending = undefined
		}
		if (!address && !sent) return
		sent = address
		post("link", { _tag: "Hover", url: address, keys, top })
	}
	// A stationary pointer can cross a new link every frame as a list scrolls. Clear the old
	// preview once and send the last link when scrolling settles. A press needs it immediately
	// (Little Arc uses the pointed address to route ordinary clicks).
	const SETTLE_MS = 80
	let lastScroll = -Infinity
	window.addEventListener(
		"scroll",
		() => {
			lastScroll = performance.now()
		},
		{ capture: true, passive: true },
	)
	// Only a change of link extends the wait. An unrelated scrolling pane must not
	// suppress a stationary link indefinitely.
	let showAt = 0
	const settle = () => {
		pending = undefined
		const left = showAt - performance.now()
		if (left > 0) pending = window.setTimeout(settle, left)
		else say()
	}
	const updateKeys = (event: MouseEvent | KeyboardEvent) => {
		if (
			event.shiftKey === keys.shift &&
			event.altKey === keys.alt &&
			event.metaKey === keys.meta &&
			event.ctrlKey === keys.ctrl
		)
			return false
		keys = keysOf(event)
		return true
	}
	window.addEventListener(
		"mouseover",
		(event) => {
			const next = addressOf(event)
			const changed = updateKeys(event)
			if (url === next && !changed) return
			url = next
			const now = performance.now()
			if (!url || changed || now - lastScroll >= SETTLE_MS) return say()
			if (sent) say("")
			showAt = now + SETTLE_MS
			if (pending === undefined) pending = window.setTimeout(settle, SETTLE_MS)
		},
		true,
	)
	const pressed = (event: MouseEvent | KeyboardEvent) => {
		if (url && updateKeys(event)) say()
	}
	window.addEventListener("mousemove", pressed, true)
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
			// Capture the editing target during dispatch, while composedPath() is available.
			// Read defaultPrevented only once the site's handlers have run.
			if (
				event.isTrusted &&
				event.metaKey === mac &&
				event.ctrlKey === !mac &&
				!event.altKey &&
				!event.shiftKey &&
				event.key.toLowerCase() === "z"
			) {
				const editing =
					event.isComposing ||
					event
						.composedPath()
						.some(
							(target) =>
								editable(target) ||
								(target instanceof HTMLElement &&
									(target.tagName === "INPUT" || target.tagName === "TEXTAREA")),
						)
				// Timed from here, not from the press: the key may have waited on the host, which the shell allows for.
				const heard = performance.now()
				let answered = false
				const answer = () => {
					if (answered) return
					answered = true
					post("link", { _tag: "Undo", kept: editing || event.defaultPrevented })
				}
				// Added as the press goes out, so it comes after every handler the site had by then, and in the
				// same task: a timer in a busy page can come seconds later, too late to answer. A handler the site
				// adds to the window during this very press comes after it, and is not heard.
				const last = (each: Event) => {
					if (each === event) answer()
				}
				window.addEventListener("keydown", last)
				// A site that stopped the press on its way leaves the answer to the next task.
				window.setTimeout(() => {
					window.removeEventListener("keydown", last)
					// Too late: the shell may have given up on this press, and the answer would settle the next one.
					if (performance.now() - heard < UNDO_ANSWER) answer()
				}, 0)
			}
			// A key held down from the palette (Enter) repeats into the page it opened: not the person's.
			if (
				!gestured &&
				event.isTrusted &&
				!event.repeat &&
				!/^(Shift|Alt|Meta|Control)$/.test(event.key)
			)
				gesture()
		},
		true,
	)
	window.addEventListener("submit", gesture, true)
	// The pointer left the frame, or the frame the window.
	const clear = () => {
		if (url === "") return
		url = ""
		say()
	}
	document.addEventListener(
		"mouseout",
		(event) => {
			if (event.relatedTarget === null) clear()
		},
		true,
	)
	window.addEventListener("blur", clear)
	window.addEventListener("pagehide", clear)
	// The press a click ends: where it was, the keys held, and when.
	let down: { readonly href: string; readonly keys: Keys; readonly at: number } | null = null
	window.addEventListener(
		"mousedown",
		(event) => {
			if (pending !== undefined && event.isTrusted) say()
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
		say()
	})
}
