/**
 * What the control server runs inside a page, in an isolated world of its own (`pages.ts`): the page's
 * scripts cannot see it or tamper with it, but it shares the page's DOM.
 *
 * It builds the tree of a snapshot and gives elements their refs. A ref is `e` and a number that is
 * never used twice in a tab: the shell passes in where numbering is (`base`) and each document numbers
 * on from there. A ref names one element of one document, so after a navigation every earlier ref fails
 * as stale instead of silently naming another element.
 *
 * The script runs in one frame at a time: the main frame and, separately, every frame it cannot reach
 * into because it is cross-origin (`pages.ts` finds those through the DevTools protocol). Such a frame is
 * a node with a `frame` token in the tree; the shell snapshots that frame and puts its nodes there, and
 * asks this script where the frame is (`throughFrame`) to turn a point in the frame into one in its
 * parent's viewport. Printing the tree, once the frames are in place, is `snapshot.ts`.
 *
 * `runPage` is turned into source with `toString()` and evaluated in the page, so it must not use
 * anything from outside its own body.
 */

import type { SnapshotNode } from "./snapshot.ts"

export type PageRequest =
	| { readonly op: "snapshot"; readonly base: number; readonly ref: string | null; readonly urls: boolean }
	| { readonly op: "locate"; readonly ref: string }
	| { readonly op: "focus"; readonly ref: string }
	| { readonly op: "selectOptions"; readonly ref: string; readonly values: ReadonlyArray<string> }
	| { readonly op: "scrollInto"; readonly ref: string }
	| { readonly op: "text"; readonly ref: string | null; readonly maxChars: number }
	| { readonly op: "rect"; readonly ref: string }
	| {
			readonly op: "check"
			readonly text: string | null
			readonly textGone: string | null
			readonly ref: string | null
	  }
	| { readonly op: "fileInput"; readonly ref: string }
	| { readonly op: "setValue"; readonly ref: string; readonly value: string }
	| { readonly op: "readValue"; readonly ref: string }
	| { readonly op: "field"; readonly ref: string }
	| { readonly op: "focused" }
	| {
			readonly op: "throughFrame"
			readonly token: string
			readonly x: number
			readonly y: number
			readonly hit: boolean
	  }

/** An expression the shell evaluates in the same world for an element itself, as a protocol object. */
export const lookupExpression = (table: "byRef" | "frames", key: string) =>
	`globalThis.__bark?.${table}.get(${JSON.stringify(key)})?.deref()`

export const runPage = (request: PageRequest) => {
	type Failure = {
		readonly ok: false
		readonly reason: "StaleRef" | "NotActionable" | "Invalid"
		readonly message: string
	}
	interface State {
		next: number
		readonly byRef: Map<string, WeakRef<Element>>
		readonly refs: WeakMap<Element, string>
		/** The frames this document cannot reach into, by the token their node in the tree carries. */
		nextFrame: number
		readonly frames: Map<string, WeakRef<Element>>
		readonly frameTokens: WeakMap<Element, string>
	}
	type Node = SnapshotNode

	/** The isolated world's global, where this document's refs live between calls. */
	const holder: { __bark?: State; readonly document: Document } = globalThis
	const state: State = (holder.__bark ??= {
		next: request.op === "snapshot" ? request.base : 1,
		byRef: new Map(),
		refs: new WeakMap(),
		nextFrame: 1,
		frames: new Map(),
		frameTokens: new WeakMap(),
	})
	if (request.op === "snapshot" && request.base > state.next) state.next = request.base

	const stale = (ref: string): Failure => ({
		ok: false,
		reason: "StaleRef",
		message: `Ref ${ref} is not on this page (it is from an earlier snapshot or another page): take a new snapshot`,
	})
	const notActionable = (message: string): Failure => ({ ok: false, reason: "NotActionable", message })
	/** What will never work with this element, however long one waits: not retried. */
	const invalid = (message: string): Failure => ({ ok: false, reason: "Invalid", message })

	const resolve = (ref: string): Element | null => {
		const element = state.byRef.get(ref)?.deref()
		return element !== undefined && element.isConnected ? element : null
	}

	const frameTokenOf = (element: Element): string => {
		const known = state.frameTokens.get(element)
		if (known !== undefined) return known
		const token = `f${state.nextFrame++}`
		state.frameTokens.set(element, token)
		state.frames.set(token, new WeakRef(element))
		return token
	}

	const refOf = (element: Element): string => {
		const known = state.refs.get(element)
		if (known !== undefined) return known
		const ref = `e${state.next++}`
		state.refs.set(element, ref)
		state.byRef.set(ref, new WeakRef(element))
		return ref
	}

	// Elements are told apart by tag, not `instanceof`: an element in a frame is an instance of that
	// frame's `HTMLInputElement`, not this window's.
	const isElement = (node: globalThis.Node): node is Element => node.nodeType === 1
	const isTag = (node: globalThis.Node, tag: string) => isElement(node) && node.localName === tag
	const isInput = (node: globalThis.Node): node is HTMLInputElement => isTag(node, "input")
	const isTextArea = (node: globalThis.Node): node is HTMLTextAreaElement => isTag(node, "textarea")
	const isSelect = (node: globalThis.Node): node is HTMLSelectElement => isTag(node, "select")
	const isOption = (node: globalThis.Node): node is HTMLOptionElement => isTag(node, "option")
	const isImage = (node: globalThis.Node): node is HTMLImageElement => isTag(node, "img")
	const isAnchor = (node: globalThis.Node): node is HTMLAnchorElement => isTag(node, "a")
	const isSlot = (node: globalThis.Node): node is HTMLSlotElement => isTag(node, "slot")
	const isFrame = (node: globalThis.Node): node is HTMLIFrameElement => isTag(node, "iframe")
	const isDocument = (node: globalThis.Node): node is Document => node.nodeType === 9

	const squash = (text: string, max: number) => {
		const flat = text.replace(/\s+/g, " ").trim()
		return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
	}
	const quote = (text: string) => JSON.stringify(text)

	const INTERACTIVE = new Set([
		"link",
		"button",
		"textbox",
		"searchbox",
		"checkbox",
		"radio",
		"combobox",
		"listbox",
		"option",
		"slider",
		"spinbutton",
		"switch",
		"tab",
		"menuitem",
		"menuitemcheckbox",
		"menuitemradio",
		"treeitem",
		"clickable",
	])
	/** Roles named by their content: their children are not listed under them. */
	const NAMED_BY_CONTENT = new Set([
		"link",
		"button",
		"heading",
		"option",
		"tab",
		"menuitem",
		"menuitemcheckbox",
		"menuitemradio",
		"treeitem",
		"switch",
		"clickable",
		"cell",
		"columnheader",
		"img",
	])
	/** Named by content, but only a box around what is in it: when that holds controls, it is just walked. */
	const CONTAINERS = new Set(["cell", "columnheader"])
	/** Elements a person can act on, to tell whether something named by its content holds any. */
	const CONTROLS =
		"a[href], button, input:not([type=hidden]), select, textarea, summary, iframe, [contenteditable], [tabindex], [onclick], " +
		"[role=link], [role=button], [role=checkbox], [role=radio], [role=tab], [role=menuitem], [role=switch], [role=textbox], [role=combobox], [role=option]"
	/** Input types whose role already says what they are. */
	const PLAIN_INPUT_TYPES = new Set([
		"text",
		"search",
		"checkbox",
		"radio",
		"button",
		"submit",
		"reset",
		"image",
		"file",
		"number",
		"range",
	])
	/** Input types that cannot be typed into: their value is set as the page's own picker would. */
	const SET_INPUT_TYPES = new Set([
		"time",
		"date",
		"datetime-local",
		"month",
		"week",
		"number",
		"range",
		"color",
	])

	const STRUCTURAL = new Set([
		"list",
		"listitem",
		"table",
		"row",
		"group",
		"form",
		"navigation",
		"main",
		"banner",
		"contentinfo",
		"complementary",
		"region",
		"dialog",
		"alertdialog",
		"menu",
		"menubar",
		"tablist",
		"tabpanel",
		"tree",
		"grid",
		"article",
		"search",
		"toolbar",
	])

	const implicitRole = (element: Element): string | null => {
		const tag = element.localName
		if (tag === "a" || tag === "area") return element.hasAttribute("href") ? "link" : null
		if (tag === "button" || tag === "summary") return "button"
		if (tag === "input") {
			const type = (element.getAttribute("type") ?? "text").toLowerCase()
			if (type === "hidden") return null
			if (type === "checkbox") return "checkbox"
			if (type === "radio") return "radio"
			if (type === "range") return "slider"
			if (type === "number") return "spinbutton"
			if (type === "search") return "searchbox"
			if (["button", "submit", "reset", "image"].includes(type)) return "button"
			if (type === "file") return "button"
			return "textbox"
		}
		if (tag === "textarea") return "textbox"
		if (tag === "select") return element.hasAttribute("multiple") ? "listbox" : "combobox"
		if (tag === "option") return "option"
		if (/^h[1-6]$/.test(tag)) return "heading"
		if (tag === "img") return element.getAttribute("alt") === "" ? null : "img"
		if (tag === "nav") return "navigation"
		if (tag === "main") return "main"
		if (tag === "header")
			return element.closest("article, section, main, aside, nav") === null ? "banner" : null
		if (tag === "footer")
			return element.closest("article, section, main, aside, nav") === null ? "contentinfo" : null
		if (tag === "aside") return "complementary"
		if (tag === "form") return "form"
		if (tag === "search") return "search"
		if (tag === "ul" || tag === "ol" || tag === "menu") return "list"
		if (tag === "li") return "listitem"
		if (tag === "table") return "table"
		if (tag === "tr") return "row"
		if (tag === "td") return "cell"
		if (tag === "th") return "columnheader"
		if (tag === "dialog") return "dialog"
		if (tag === "fieldset") return "group"
		if (tag === "article") return "article"
		if (tag === "iframe") return "iframe"
		if (
			element.getAttribute("contenteditable") === "true" ||
			element.getAttribute("contenteditable") === ""
		)
			return "textbox"
		return null
	}

	const pointerOf = (element: Element) => getComputedStyle(element).cursor === "pointer"

	const roleOf = (element: Element): string | null => {
		// A role goes into the snapshot line as it is, so only a plain word counts: anything else the page
		// wrote there could pose as more lines.
		const explicit = element.getAttribute("role")?.trim().split(/\s+/)[0]?.toLowerCase()
		if (
			explicit !== undefined &&
			/^[a-z]+$/.test(explicit) &&
			explicit !== "presentation" &&
			explicit !== "none"
		)
			return explicit
		const implicit = implicitRole(element)
		if (implicit !== null) return implicit
		// Something a page made clickable without saying so: a click handler, a tab stop, or a pointer
		// cursor that its parent does not have.
		const tabIndex = element.getAttribute("tabindex")
		if (element.hasAttribute("onclick") || (tabIndex !== null && Number(tabIndex) >= 0))
			return "clickable"
		const parent = element.parentElement
		if (pointerOf(element) && (parent === null || !pointerOf(parent))) return "clickable"
		return null
	}

	const textOf = (element: Element) =>
		squash((element as HTMLElement).innerText ?? element.textContent ?? "", 100)

	const labelledBy = (element: Element) => {
		const ids = element.getAttribute("aria-labelledby")
		if (ids === null) return ""
		return squash(
			ids
				.split(/\s+/)
				.map((id) => element.ownerDocument.getElementById(id)?.textContent ?? "")
				.join(" "),
			100,
		)
	}

	const nameOf = (element: Element, role: string): string => {
		const byIds = labelledBy(element)
		if (byIds !== "") return byIds
		const label = element.getAttribute("aria-label")
		if (label !== null && label.trim() !== "") return squash(label, 100)
		if (isInput(element) || isTextArea(element) || isSelect(element)) {
			const labels = [...(element.labels ?? [])].map((each) => each.textContent ?? "").join(" ")
			if (labels.trim() !== "") return squash(labels, 100)
			if (isInput(element) && ["button", "submit", "reset"].includes(element.type))
				return squash(
					element.value ||
						(element.type === "submit" ? "Submit" : element.type === "reset" ? "Reset" : ""),
					100,
				)
			const placeholder = element.getAttribute("placeholder")
			if (placeholder !== null && placeholder.trim() !== "") return squash(placeholder, 100)
		}
		if (isImage(element)) return squash(element.alt, 100)
		if (NAMED_BY_CONTENT.has(role)) {
			const text = textOf(element)
			if (text !== "") return text
			const inner = element.querySelector("img[alt], svg title, [aria-label]")
			if (inner !== null) {
				const innerName =
					inner.getAttribute("alt") ?? inner.getAttribute("aria-label") ?? inner.textContent ?? ""
				if (innerName.trim() !== "") return squash(innerName, 100)
			}
		}
		const title = element.getAttribute("title")
		return title === null ? "" : squash(title, 100)
	}

	/** For a control with no name: what else might say what it is, such as its icon's class. */
	const hintOf = (element: Element): string => {
		const parts: Array<string> = []
		const testId = element.getAttribute("data-testid") ?? element.getAttribute("data-test")
		if (testId !== null) parts.push(`testid:${testId}`)
		const name = element.getAttribute("name")
		if (name !== null) parts.push(`name:${name}`)
		const icon = [element, ...element.querySelectorAll("svg, i, span, use")]
			.flatMap((each) => [...each.classList, each.getAttribute("href") ?? ""])
			.find((each) => /icon|ico-|fa-|material/i.test(each))
		if (icon !== undefined) parts.push(`icon:${icon}`)
		if (parts.length === 0 && element.id !== "") parts.push(`id:${element.id}`)
		return squash(parts.slice(0, 2).join("; "), 120)
	}

	const visible = (element: Element) =>
		element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
		getComputedStyle(element).display === "contents"

	const statesOf = (element: Element, role: string): Array<string> => {
		const states: Array<string> = []
		const aria = (name: string) => element.getAttribute(`aria-${name}`)
		const checked =
			isInput(element) && (role === "checkbox" || role === "radio")
				? element.checked
				: aria("checked") === "true"
		if (checked) states.push("checked")
		if ((element as HTMLButtonElement).disabled === true || aria("disabled") === "true")
			states.push("disabled")
		const expanded = aria("expanded")
		if (expanded !== null) states.push(expanded === "true" ? "expanded" : "collapsed")
		if ((isOption(element) && element.selected) || aria("selected") === "true") states.push("selected")
		if (role === "heading") {
			const level = aria("level") ?? element.localName.slice(1)
			if (/^\d{1,2}$/.test(level)) states.push(`level=${level}`)
		}
		// What kind of field it is, when its role does not say: a time, a date, an email.
		if (isInput(element) && !PLAIN_INPUT_TYPES.has(element.type)) states.push(`type=${element.type}`)
		if ((element as HTMLInputElement).required === true || aria("required") === "true")
			states.push("required")
		return states
	}

	const valueOf = (element: Element, role: string): string | null => {
		if (isInput(element)) {
			if (["checkbox", "radio", "button", "submit", "reset", "image", "file"].includes(element.type))
				return null
			if (element.value === "") return null
			return element.type === "password" ? "••••" : squash(element.value, 80)
		}
		if (isTextArea(element)) return element.value === "" ? null : squash(element.value, 80)
		if (isSelect(element))
			return squash([...element.selectedOptions].map((each) => each.label).join(", "), 80)
		if (role === "textbox" && (element as HTMLElement).isContentEditable)
			return squash(textOf(element), 80) || null
		return null
	}

	/** The document of a frame this script can reach into: one of the same origin. */
	const frameDocument = (frame: HTMLIFrameElement): Document | null => {
		try {
			return frame.contentDocument
		} catch {
			return null
		}
	}

	const childrenOf = (node: Element | ShadowRoot | Document): Array<globalThis.Node> => {
		if (isElement(node) && node.shadowRoot !== null) return [...node.shadowRoot.childNodes]
		if (isSlot(node)) return node.assignedNodes({ flatten: true })
		if (isFrame(node)) {
			const body = frameDocument(node)?.body
			return body === null || body === undefined ? [] : [body]
		}
		return [...node.childNodes]
	}

	const build = (options: { readonly urls: boolean }, root: Element | Document): Array<Node> => {
		const walk = (node: globalThis.Node): Array<Node> => {
			if (node.nodeType === 3) {
				const text = squash(node.textContent ?? "", 160)
				return text === ""
					? []
					: [
							{
								line: `text: ${quote(text)}`,
								named: true,
								structural: false,
								frame: null,
								children: [],
							},
						]
			}
			if (!isElement(node)) return []
			if (["script", "style", "noscript", "template", "head", "meta", "link"].includes(node.localName))
				return []
			if (node.getAttribute("aria-hidden") === "true") return []
			if (!visible(node)) return []
			const role = roleOf(node)
			const inner = () => childrenOf(node).flatMap(walk)
			if (role === null || role === "generic" || role === "paragraph") return inner()
			if (role === "iframe" && isFrame(node)) {
				const title = node.getAttribute("title") ?? node.getAttribute("src") ?? ""
				const line = `iframe ${quote(squash(title, 80))}`
				// A cross-origin frame is a document this script cannot see: the shell fills it in.
				if (frameDocument(node) === null)
					return [{ line, named: true, structural: true, frame: frameTokenOf(node), children: [] }]
				return [{ line, named: true, structural: true, frame: null, children: inner() }]
			}
			// Something named by its content that holds controls, such as a table cell with links in it (a
			// layout table) or a heading that is a link, is walked so those get refs. A cell's text is in its
			// children then; a heading keeps its name, which says what the section is.
			const holdsControls = NAMED_BY_CONTENT.has(role) && node.querySelector(CONTROLS) !== null
			const name = holdsControls && CONTAINERS.has(role) ? "" : nameOf(node, role)
			const interactive = INTERACTIVE.has(role)
			let line = name === "" ? role : `${role} ${quote(name)}`
			if (interactive) line += ` [ref=${refOf(node)}]`
			for (const each of statesOf(node, role)) line += ` [${each}]`
			if (interactive && name === "") {
				const hint = hintOf(node)
				if (hint !== "") line += ` [hint=${quote(hint)}]`
			}
			const value = valueOf(node, role)
			if (value !== null) line += `: ${quote(value)}`
			const children: Array<Node> = isSelect(node)
				? [...node.options].map((option) => ({
						line: `option ${quote(squash(option.label, 80))}${option.selected ? " [selected]" : ""}`,
						named: true,
						structural: false,
						frame: null,
						children: [],
					}))
				: (NAMED_BY_CONTENT.has(role) && !holdsControls) ||
					  role === "textbox" ||
					  role === "combobox" ||
					  role === "listbox"
					? []
					: inner()
			if (options.urls && role === "link" && isAnchor(node))
				children.unshift({
					line: `/url: ${quote(squash(node.href, 120))}`,
					named: true,
					structural: false,
					frame: null,
					children: [],
				})
			return [
				{
					line,
					named: name !== "",
					structural: STRUCTURAL.has(role) || (holdsControls && CONTAINERS.has(role)),
					frame: null,
					children,
				},
			]
		}
		return isDocument(root) ? walk(root.body ?? root.documentElement) : walk(root)
	}

	/** Where a frame's document starts, from the frame element's own box: inside its border and padding. */
	const contentInset = (frame: Element) => {
		const style = getComputedStyle(frame)
		return {
			x: frame.clientLeft + (Number.parseFloat(style.paddingLeft) || 0),
			y: frame.clientTop + (Number.parseFloat(style.paddingTop) || 0),
		}
	}

	/**
	 * The element's box in this frame's viewport, through any same-origin frames it is in. In the main
	 * frame that is the top window's viewport; for a cross-origin frame the shell adds where it is.
	 */
	const boxOf = (element: Element) => {
		const rect = element.getBoundingClientRect()
		let x = rect.left
		let y = rect.top
		let view = element.ownerDocument.defaultView
		while (view !== null && view !== window && view.frameElement !== null) {
			const frame = view.frameElement
			const frameRect = frame.getBoundingClientRect()
			const inset = contentInset(frame)
			x += frameRect.left + inset.x
			y += frameRect.top + inset.y
			view = frame.ownerDocument.defaultView
		}
		return { x, y, width: rect.width, height: rect.height }
	}

	const describe = (element: Element) => {
		const role = roleOf(element) ?? element.localName
		const name = nameOf(element, role)
		return name === "" ? `<${element.localName}>` : `${role} ${quote(name)}`
	}

	const inViewport = (element: Element) => {
		const rect = element.getBoundingClientRect()
		const view = element.ownerDocument.defaultView ?? window
		return (
			rect.top >= 0 &&
			rect.left >= 0 &&
			rect.bottom <= view.innerHeight &&
			rect.right <= view.innerWidth
		)
	}

	/** Whether the element says it holds a password or card details, by its autocomplete, name or id. */
	const markedSensitive = (element: Element) =>
		/(^|\s)cc-|card|cvc|cvv|security-code|password/i.test(
			["autocomplete", "name", "id"].map((each) => element.getAttribute(each) ?? "").join(" "),
		)
	/** A password or card field, or text that can be edited inside one marked as such. */
	const sensitive = (element: Element): boolean => {
		if (isInput(element)) return element.type === "password" || markedSensitive(element)
		if (!(element as HTMLElement).isContentEditable) return false
		for (let each: Element | null = element; each !== null; each = each.parentElement)
			if (markedSensitive(each)) return true
		return false
	}

	/** How a field takes text: typed into, or set as a whole as its picker would (a time, a date). */
	const fillMode = (element: Element) =>
		isInput(element) && SET_INPUT_TYPES.has(element.type) ? "set" : "type"

	/** What a field holds now, to tell whether a fill took. */
	const currentValue = (element: Element) =>
		isInput(element) || isTextArea(element) || isSelect(element)
			? element.value
			: ((element as HTMLElement).innerText ?? element.textContent ?? "")

	if (request.op === "snapshot") {
		let root: Element | Document = document
		if (request.ref !== null) {
			const element = resolve(request.ref)
			if (element === null) return stale(request.ref)
			root = element
		}
		// The refs given now are `from` to `next`: the shell keeps them with this frame.
		const from = state.next
		return { ok: true, nodes: build({ urls: request.urls }, root), from, next: state.next }
	}

	if (request.op === "throughFrame") {
		const frame = state.frames.get(request.token)?.deref()
		if (frame === undefined || !frame.isConnected)
			return {
				ok: false,
				reason: "StaleRef",
				message: "The frame this ref is in has gone from the page: take a new snapshot",
			} satisfies Failure
		if (!inViewport(frame))
			frame.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" })
		const rect = frame.getBoundingClientRect()
		const inset = contentInset(frame)
		if (request.hit) {
			// The point has to land on the frame here too: not off screen, nor under something of this page.
			const hit = frame.ownerDocument.elementFromPoint(
				rect.left + inset.x + request.x,
				rect.top + inset.y + request.y,
			)
			if (hit === null) return notActionable(`${describe(frame)} is scrolled out of view`)
			if (hit !== frame) return notActionable(`${describe(frame)} is covered by ${describe(hit)}`)
		}
		const box = boxOf(frame)
		return {
			ok: true,
			x: box.x + inset.x + request.x,
			y: box.y + inset.y + request.y,
			scrollX: window.scrollX,
			scrollY: window.scrollY,
		}
	}

	// Text is read in this frame only: the main frame, for `text` and `wait --text` on the whole page.
	if (request.op === "text") {
		const element = request.ref === null ? document.body : resolve(request.ref)
		if (element === null) return stale(request.ref ?? "")
		const text = (element as HTMLElement).innerText ?? element.textContent ?? ""
		return {
			ok: true,
			text: text.length > request.maxChars ? text.slice(0, request.maxChars) : text,
			truncated: text.length > request.maxChars,
		}
	}

	// Text is matched as `find` matches it: ignoring case.
	if (request.op === "check") {
		const body = (document.body?.innerText ?? "").toLowerCase()
		if (request.text !== null && !body.includes(request.text.toLowerCase()))
			return { ok: true, done: false }
		if (request.textGone !== null && body.includes(request.textGone.toLowerCase()))
			return { ok: true, done: false }
		if (request.ref !== null) {
			const element = resolve(request.ref)
			if (element === null || !visible(element)) return { ok: true, done: false }
		}
		return { ok: true, done: true }
	}

	// What has focus, through frames of this origin and shadow roots: whether typing now would go into a
	// password or card field. A frame this script cannot reach into is the shell's to look in, by token.
	if (request.op === "focused") {
		let active: Element | null = document.activeElement
		while (active !== null) {
			const inner: Element | null | undefined = active.shadowRoot?.activeElement
			if (inner !== null && inner !== undefined) active = inner
			else if (!isFrame(active)) break
			else {
				const inside = frameDocument(active)
				if (inside === null) return { ok: true, sensitive: false, frame: frameTokenOf(active) }
				active = inside.activeElement
			}
		}
		return { ok: true, sensitive: active !== null && sensitive(active), frame: null }
	}

	const element = resolve(request.ref)
	if (element === null) return stale(request.ref)

	if (request.op === "readValue") return { ok: true, value: currentValue(element) }

	// What a form field is, for filling many at once: how it takes a value, and whether it is ticked.
	if (request.op === "field") {
		const kind =
			isInput(element) && (element.type === "checkbox" || element.type === "radio")
				? element.type
				: isSelect(element)
					? "select"
					: fillMode(element)
		return {
			ok: true,
			kind,
			checked: isInput(element) && element.checked,
			sensitive: sensitive(element),
		}
	}

	if (request.op === "fileInput") {
		if (!isInput(element) || element.type !== "file")
			return invalid(`${describe(element)} is not a file input`)
		return { ok: true }
	}

	if (request.op === "scrollInto") {
		element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" })
		return { ok: true }
	}

	if (request.op === "rect") {
		element.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" })
		return { ok: true, ...boxOf(element), scrollX: window.scrollX, scrollY: window.scrollY }
	}

	if (request.op === "selectOptions") {
		if (!isSelect(element)) return invalid(`${describe(element)} is not a select`)
		const wanted = new Set(request.values)
		const found = [...element.options].filter(
			(option) => wanted.has(option.value) || wanted.has(option.label),
		)
		if (found.length === 0)
			return invalid(
				`No option of ${describe(element)} matches ${request.values.join(", ")}: its options are ${[
					...element.options,
				]
					.slice(0, 20)
					.map((option) => quote(option.label))
					.join(", ")}`,
			)
		for (const option of element.options) option.selected = found.includes(option)
		element.dispatchEvent(new Event("input", { bubbles: true }))
		element.dispatchEvent(new Event("change", { bubbles: true }))
		return { ok: true }
	}

	if ((element as HTMLButtonElement).disabled === true || element.getAttribute("aria-disabled") === "true")
		return notActionable(`${describe(element)} is disabled`)

	// Sets the value of a field that cannot be typed into, through the setter the element's own prototype
	// has, then tells the page as its picker would. Frameworks that track the value see it change.
	if (request.op === "setValue") {
		if (!isInput(element) || fillMode(element) !== "set")
			return invalid(`${describe(element)} takes typed text, not a set value`)
		element.focus()
		const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set
		if (setter === undefined) element.value = request.value
		else setter.call(element, request.value)
		element.dispatchEvent(new Event("input", { bubbles: true }))
		element.dispatchEvent(new Event("change", { bubbles: true }))
		return { ok: true, value: element.value }
	}

	if (request.op === "focus") {
		if (!inViewport(element))
			element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" })
		const target = element as HTMLElement
		if (
			isInput(element) &&
			["checkbox", "radio", "button", "submit", "reset", "image", "file"].includes(element.type)
		)
			return invalid(`${describe(element)} cannot be typed into: click or select it instead`)
		target.focus()
		if (fillMode(element) === "set") return { ok: true, sensitive: sensitive(element), mode: "set" }
		if (isInput(element) || isTextArea(element)) element.select()
		else if (target.isContentEditable) {
			const range = document.createRange()
			range.selectNodeContents(target)
			const selection = window.getSelection()
			selection?.removeAllRanges()
			selection?.addRange(range)
		} else return invalid(`${describe(element)} cannot be typed into`)
		return { ok: true, sensitive: sensitive(element), mode: "type" }
	}

	// locate: where to click it, once it is in view, visible and not covered.
	if (!inViewport(element))
		element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" })
	if (!visible(element)) return notActionable(`${describe(element)} is hidden`)
	const box = boxOf(element)
	if (box.width === 0 || box.height === 0) return notActionable(`${describe(element)} has no size`)
	const local = element.getBoundingClientRect()
	const hit = element.ownerDocument.elementFromPoint(
		local.left + local.width / 2,
		local.top + local.height / 2,
	)
	let reached = false
	for (
		let each: globalThis.Node | null = hit;
		each !== null;
		each = each.parentNode ?? (each as ShadowRoot).host ?? null
	) {
		if (each === element) {
			reached = true
			break
		}
	}
	if (hit !== null && !reached) return notActionable(`${describe(element)} is covered by ${describe(hit)}`)
	return { ok: true, x: box.x + box.width / 2, y: box.y + box.height / 2, sensitive: sensitive(element) }
}
