/**
 * Play and Rune share a host for Tessera primitives and platform extensions. Commands use
 * the native part that owns focus or selection, such as a field's input.
 */
import { Renderer, type View } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { isTheme } from "@mapletechlabs/tessera/style"
import {
	ANNOTATIONS_PROP,
	CommandRefusedError,
	GROUP_PROP,
	ElementCommands,
	type HostNode,
	KEY_PROP,
	STYLE_PROP,
	THEME_PROP,
	validRange,
} from "@mapletechlabs/tessera"
import { Effect } from "effect"
import { barkDesign } from "../design/Tokens.ts"
import { create, type Kit, type Primitive } from "./primitives.ts"

type Handlers = Readonly<Record<string, View.Handler<unknown, any>>>

export const wrapHost = <N extends object>(inner: Renderer.Host<N>, html: Html.Host["Service"]) => {
	/** Each mounted primitive by its outer node. */
	const live = new Map<N, Primitive<N>>()
	/** Mounted primitives that actually implement `sync()`, so `commit()` doesn't scan every live primitive. */
	const syncable = new Set<Primitive<N>>()
	/** Every primitive this host built, kept across `keepAlive` detach/reattach. */
	const created = new WeakMap<N, Primitive<N>>()
	/** Mounted children by logical parent node, so `release()` walks only the removed subtree in O(subtree). */
	const childrenByParent = new WeakMap<N, Set<N>>()
	const parentMap = new WeakMap<N, N>()
	/** Children of a detached subtree, to restore into `live` when `keepAlive` puts it back. */
	const parked = new WeakMap<N, ReadonlyArray<Primitive<N>>>()
	/** A primitive's content node, back to its outer node: what `parentOf` reports. */
	const owners = new WeakMap<N, N>()
	const trackChild = (parent: N, child: N) => {
		const previous = parentMap.get(child)
		if (previous !== undefined && previous !== parent) {
			const prevSet = childrenByParent.get(previous)
			if (prevSet !== undefined) {
				prevSet.delete(child)
				if (prevSet.size === 0) childrenByParent.delete(previous)
			}
		}
		parentMap.set(child, parent)
		let set = childrenByParent.get(parent)
		if (set === undefined) {
			set = new Set()
			childrenByParent.set(parent, set)
		}
		set.add(child)
	}
	const untrackChild = (child: N) => {
		const previous = parentMap.get(child)
		if (previous === undefined) return
		parentMap.delete(child)
		const prevSet = childrenByParent.get(previous)
		if (prevSet !== undefined) {
			prevSet.delete(child)
			if (prevSet.size === 0) childrenByParent.delete(previous)
		}
	}
	const after: Array<() => void> = []
	/** Something changed since the last commit: primitives that read others (a field's listbox) look again. */
	let changed = false
	/** Where the pointer last pointed at a row: a row moving under a still pointer is no hover. */
	let pointer: { readonly x: number; readonly y: number } | undefined
	let serial = 0
	const parentOf = (node: N): N | undefined => {
		const parent = inner.parentOf(node)
		return parent === undefined ? undefined : (owners.get(parent) ?? parent)
	}
	const kit: Kit<N> = {
		el: (tag, attrs = {}) => {
			const node = inner.createElement(tag, {})
			for (const [name, value] of Object.entries(attrs))
				if (value !== undefined) inner.setAttr(node, name, value)
			return node
		},
		text: (value) => inner.createText(value),
		setText: (node, value) => inner.setText(node, value),
		attr: (node, name, value) => inner.setAttr(node, name, value),
		prop: (node, name, value) => inner.setProp(node, name, value),
		append: (parent, child, ref) => inner.insertBefore(parent, child, ref),
		remove: (node) => inner.remove(node),
		on: (node, listeners, options = {}) => {
			const handlers: Record<string, string> = {}
			for (const name of Object.keys(listeners)) handlers[name] = name
			inner.setEvents(
				node,
				handlers,
				(event, _handler, payload, onMessage) => listeners[event]?.(payload, onMessage) ?? false,
				options,
			)
		},
		fire: (primitive, event, payload = {}, onMessage) => {
			const events = primitive.events
			const handler = events?.handlers[event]
			return (
				handler !== undefined &&
				events !== undefined &&
				events.dispatch(event, handler, payload, onMessage)
			)
		},
		later: (run) => {
			after.push(run)
		},
		html,
		// SAFETY: the host's own nodes, which its `Html.Host` takes as the elements it made.
		element: (node) => node as unknown as globalThis.Element,
		moved: (at) => {
			if (pointer !== undefined && pointer.x === at.x && pointer.y === at.y) return false
			pointer = at
			return true
		},
		id: (prefix) => `${prefix}-${++serial}`,
		ancestors: function* (node) {
			for (let at = parentOf(node); at !== undefined; at = parentOf(at)) yield at
		},
		primitives: () => live.values(),
		primitiveOf: (node) => live.get(node),
	}

	const host: Renderer.Host<N> = {
		...inner,
		createElement: (tag, props) => {
			if (!tag.startsWith("ts:")) return inner.createElement(tag, props)
			const primitive = create(kit, tag, props)
			live.set(primitive.outer, primitive)
			if (primitive.sync !== undefined) syncable.add(primitive)
			created.set(primitive.outer, primitive)
			if (primitive.content !== primitive.outer) owners.set(primitive.content, primitive.outer)
			changed = true
			return primitive.outer
		},
		normalizeAttrs: (node, attrs) =>
			created.has(node) || inner.normalizeAttrs === undefined
				? attrs
				: inner.normalizeAttrs(node, attrs),
		setProp: (node, name, value) => {
			const primitive = created.get(node)
			if (primitive === undefined) return inner.setProp(node, name, value)
			changed = true
			// Universal Tessera wire props: row key, style, theme scope, and hover group.
			if (name === ANNOTATIONS_PROP) primitive.annotations?.(value)
			else if (name === KEY_PROP) {
				primitive.rowKey = typeof value === "string" ? value : undefined
				inner.setAttr(node, "data-ts-key", primitive.rowKey)
			} else if (name === STYLE_PROP) {
				if (value !== undefined && value !== null && value !== false) {
					barkDesign.assertStyle(value, "bark.style")
				}
				inner.setProp(node, STYLE_PROP, value)
			} else if (name === THEME_PROP) {
				if (value !== undefined && value !== null && value !== false) {
					barkDesign.assertTheme(value, "bark.theme")
				}
				inner.setProp(node, THEME_PROP, value)
				inner.setAttr(node, "data-ts-theme", isTheme(value) ? value.name : undefined)
			} else if (name === GROUP_PROP) {
				inner.setAttr(
					node,
					"data-ts-group",
					value === true ? "" : typeof value === "string" ? value : undefined,
				)
			} else primitive.set(name, value)
		},
		insertBefore: (parent, node, ref) => {
			changed = true
			restore(node)
			trackChild(parent, node)
			const owner = created.get(parent)
			if (owner?.place?.(node, ref, created.get(node)?.slot)) return
			inner.insertBefore(owner?.content ?? parent, node, ref)
		},
		remove: (node) => {
			changed = true
			release(node)
			untrackChild(node)
			inner.remove(node)
		},
		parentOf,
		setEvents: (node, handlers: Handlers, dispatch, options) => {
			const primitive = created.get(node)
			if (primitive === undefined) return inner.setEvents(node, handlers, dispatch, options)
			// The primitive raises its events itself, from the listeners it put on its parts.
			primitive.events = { handlers, dispatch }
		},
		commit: () => {
			if (changed) {
				changed = false
				for (const primitive of syncable) primitive.sync?.()
			}
			const runs = after.splice(0)
			inner.commit?.()
			for (const run of runs) run()
		},
		// A host that shows any vocabulary still does; another shows Tessera's too.
		elements: inner.elements === "any" ? "any" : ["tessera", ...inner.elements],
	}

	/** Before a subtree leaves: take its primitives out of `live`, remembering them in case `keepAlive` puts it back. */
	const release = (node: N) => {
		const saved: Array<Primitive<N>> = []
		const stack: Array<N> = [node]
		while (stack.length > 0) {
			const current = stack.pop()
			if (current === undefined) continue
			const primitive = live.get(current)
			if (primitive !== undefined) {
				live.delete(current)
				if (primitive.sync !== undefined) syncable.delete(primitive)
				saved.push(primitive)
				primitive.dispose?.()
			}
			const kids = childrenByParent.get(current)
			if (kids !== undefined) for (const kid of kids) stack.push(kid)
		}
		if (saved.length > 0) parked.set(node, saved)
	}

	const restore = (node: N) => {
		const saved = parked.get(node)
		if (saved !== undefined) {
			parked.delete(node)
			for (const each of saved) {
				live.set(each.outer, each)
				if (each.sync !== undefined) syncable.add(each)
			}
		} else {
			const own = created.get(node)
			if (own !== undefined) {
				live.set(own.outer, own)
				if (own.sync !== undefined) syncable.add(own)
			}
		}
	}

	/** The part a command acts on: a control's input, else the element itself. */
	const target = (node: HostNode) => {
		// SAFETY: `Renderer.Refs` holds this host's nodes; a `ts:*` element's is its primitive's outer node.
		const own = node as N
		return kit.element(created.get(own)?.focus ?? own)
	}
	const commands: ElementCommands["Service"] = {
		setFocus: (node, focused) =>
			Effect.sync(() => {
				const field = target(node)
				if (focused) html.focus(field, { preventScroll: false })
				else html.blur(field)
				return { focused }
			}),
		scrollTo: (node, to) =>
			Effect.suspend(() => {
				// SAFETY: as in `target`.
				const list = live.get(node as N)
				return list?.scrollTo?.(to)
					? Effect.void
					: Effect.fail(
							new CommandRefusedError({ command: "scrollTo", reason: "target unavailable" }),
						)
			}),
		// Rune reports bounds on input, not after the scroll settles. Its cached
		// rectangles cannot verify a row's position. Use scrollTo for unverified jumps.
		revealRow: () =>
			Effect.fail(
				new CommandRefusedError({
					command: "revealRow",
					reason: "post-scroll measurements unavailable",
				}),
			),
		measure: (node) => Effect.sync(() => html.measure(target(node))),
		select: (node, range) => {
			if (!validRange(range)) {
				return Effect.fail(new CommandRefusedError({ command: "select", reason: "invalid range" }))
			}
			return Effect.sync(() => {
				const field = target(node)
				html.focus(field, { preventScroll: false })
				html.select(field, range)
				return { focused: true as const, start: range.start, end: range.end }
			})
		},
	}
	return { host, commands }
}
