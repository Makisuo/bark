/**
 * What a screen reader meets in a window. The native process walks the `NSWindow`'s accessibility
 * children as VoiceOver does and writes down each element (`Reader.swift`). The smoke run decodes
 * that here and checks the palette, Settings and a menu are there to be read and used, and that
 * what is behind a sheet is not.
 */
import { Schema } from "effect"

/** One element: an AppKit view, a part of a Rune tree (`RuneA11yNode`), or a page. */
export interface Part {
	/** The Objective-C class that answered. */
	readonly type: string
	readonly role?: string
	readonly subrole?: string
	readonly label?: string
	readonly title?: string
	/** A part of a Rune tree is identified by its host node's id. */
	readonly id?: string
	readonly value?: string
	readonly help?: string
	/** On the screen, from its lower left: x, y, width, height. */
	readonly frame?: ReadonlyArray<number>
	readonly focused?: boolean
	readonly disabled?: boolean
	readonly selected?: boolean
	readonly modal?: boolean
	/** A page view whose own parts belong to its web process. */
	readonly page?: boolean
	/** The surface that drew a top-level part. Rune's own window draws those with none. */
	readonly surface?: number
	readonly children?: ReadonlyArray<Part>
}

export const Part: Schema.Codec<Part> = Schema.Struct({
	type: Schema.String,
	role: Schema.optionalKey(Schema.String),
	subrole: Schema.optionalKey(Schema.String),
	label: Schema.optionalKey(Schema.String),
	title: Schema.optionalKey(Schema.String),
	id: Schema.optionalKey(Schema.String),
	value: Schema.optionalKey(Schema.String),
	help: Schema.optionalKey(Schema.String),
	frame: Schema.optionalKey(Schema.Array(Schema.Finite)),
	focused: Schema.optionalKey(Schema.Boolean),
	disabled: Schema.optionalKey(Schema.Boolean),
	selected: Schema.optionalKey(Schema.Boolean),
	modal: Schema.optionalKey(Schema.Boolean),
	page: Schema.optionalKey(Schema.Boolean),
	surface: Schema.optionalKey(Schema.Int),
	children: Schema.optionalKey(Schema.Array(Schema.suspend((): Schema.Codec<Part> => Part))),
})

/** A window as read: its elements, its frame on the screen, and the element that has the keyboard. */
export const Heard = Schema.Struct({
	children: Schema.Array(Part),
	frame: Schema.Array(Schema.Finite),
	focused: Schema.optionalKey(Part),
})
export type Heard = typeof Heard.Type

/** Whether the native process found the part and it took what was asked of it. */
export const Done = Schema.Struct({ done: Schema.Boolean })

/** An element with the surface that drew the tree it is in. */
export interface Met extends Part {
	readonly owner?: number
}

/** What the element is called: AppKit keeps a control's name as its title and a text's as its value. */
export const nameOf = (part: Part) =>
	part.label ?? part.title ?? (part.role === "AXStaticText" ? part.value : undefined)

const within = (inner: ReadonlyArray<number>, outer: ReadonlyArray<number>) => {
	const [x = 0, y = 0, width = 0, height = 0] = inner
	const [left = 0, bottom = 0, across = 0, up = 0] = outer
	return (
		width > 0 &&
		height > 0 &&
		x >= left &&
		y >= bottom &&
		x + width <= left + across &&
		y + height <= bottom + up
	)
}

/** Every element of the window in the order a reader meets them, and what a check asks of them. */
export const reading = (heard: Heard) => {
	const met: Met[] = []
	const walk = (part: Part, owner: number | undefined) => {
		met.push(owner === undefined ? part : { ...part, owner })
		for (const child of part.children ?? []) walk(child, owner)
	}
	for (const part of heard.children) walk(part, part.surface)
	const drawn = (part: Met) => part.type === "RuneA11yNode"
	const shell = met.filter((part) => drawn(part) && part.owner === undefined)
	const pages = met.filter((part) => part.page === true)
	/** What was met, in short, for a failed check to say: the surface, role, node and name of each. */
	const outline = () =>
		met
			.slice(0, 80)
			.map((each) =>
				[each.owner ?? "", each.role ?? each.type, each.id ?? "", nameOf(each) ?? ""].join(":"),
			)
			.join(" | ")
	/** The element a surface drew for the host's node `key`, checked for what a reader is told of it. */
	const part = (
		surface: number,
		key: number | undefined,
		want: {
			readonly role: string
			readonly subrole?: string
			readonly name?: string
			readonly focused?: boolean
		},
	) => {
		const found = met.find((each) => each.owner === surface && each.id === String(key))
		const told = found && {
			role: found.role,
			...(want.subrole !== undefined && { subrole: found.subrole }),
			...(want.name !== undefined && { name: nameOf(found) }),
			...(want.focused !== undefined && { focused: found.focused === true }),
		}
		if (!found || JSON.stringify(told) !== JSON.stringify(want))
			throw new Error(
				"A reader was to meet " +
					JSON.stringify(want) +
					" for node " +
					key +
					" and met " +
					JSON.stringify(told) +
					". The window reads " +
					outline(),
			)
		if (!found.frame || !within(found.frame, heard.frame))
			throw new Error(
				"Node " + key + " is not on the window for a reader: " + JSON.stringify(found.frame),
			)
		return found
	}
	return {
		met,
		shell,
		pages,
		part,
		/** The elements `surface` drew. */
		of: (surface: number) => met.filter((each) => each.owner === surface),
		/** The element that has the keyboard, as the window says it. */
		focused: heard.focused,
		/**
		 * Nothing is open over the window: the shell is there, then each page, and `surface` has left
		 * nothing behind.
		 */
		closed(surface: number) {
			const left = met.filter((each) => each.owner === surface)
			if (left.length > 0)
				throw new Error("A closed surface still reads " + JSON.stringify(left.map(nameOf)))
			if (!shell.some((each) => each.role === "AXButton"))
				throw new Error("A reader does not reach the shell's controls")
			const page = pages[0]
			if (!page) throw new Error("A reader does not reach the page")
			const last = shell.at(-1)
			if (last && met.indexOf(page) < met.indexOf(last))
				throw new Error("A reader meets the page before the shell")
		},
		/** `surface` is a sheet over the window: a reader reaches it and nothing behind it. */
		modal(surface: number) {
			if (!met.some((each) => each.owner === surface))
				throw new Error("A reader does not reach the open surface")
			const behind = [
				...shell,
				...pages.filter(
					(page) => met.indexOf(page) < met.findIndex((each) => each.owner === surface),
				),
			]
			if (behind.length > 0)
				throw new Error(
					"A reader reaches what is behind the sheet: " +
						JSON.stringify(behind.slice(0, 8).map(nameOf)),
				)
		},
	}
}
export type Reading = ReturnType<typeof reading>
