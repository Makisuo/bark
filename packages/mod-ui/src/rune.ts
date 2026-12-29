/** Effect UI adapter in the isolated native widget helper. Send data only. */
import { MOD_STATE_LIMIT } from "@bark/protocol/mod-state"
import { Command, Component, Mount, Renderer, Subscription, UiSchema, View } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { CommandRefusedError, ElementCommands, type Requires } from "@mapletechlabs/tessera"
import { Context, Effect, Layer, Option, Result, Schema, Stream, SubscriptionRef } from "effect"
import { UI } from "./controls.ts"
import { kit } from "./kit.ts"
import {
	Host,
	hostLayer,
	widgetData,
	Route,
	route,
	routes,
	select,
	snapshot,
	state,
	updates,
	type Snapshot,
} from "./Mod.ts"
import { Style, styled } from "./style.ts"
import type { Control } from "./vocabulary.ts"

declare function __post(json: string): void
const post = <T>(payload: T) => __post(JSON.stringify(payload))
const ref = Effect.runSync(SubscriptionRef.make<Snapshot>({ rows: [], status: "Loading", shared: null }))
let current: Route = { surface: "sidebar", command: "" }
let serial = 0
class Part {
	readonly id = ++serial
	parent?: Part
	children: Part[] = []
	attrs = new Map<string, string>()
	events?: Renderer.Events
	constructor(
		readonly tag: string,
		public text?: string,
	) {}
}
const root = new Part("root")
const live = new Map<number, Part>()
const remove = (node: Part) => {
	if (!node.parent) return
	const siblings = node.parent.children
	siblings.splice(siblings.indexOf(node), 1)
	node.parent = undefined
}
function prop(node: Part, name: string, value: unknown) {
	if (typeof value === "string" || typeof value === "number" || value === true)
		node.attrs.set(name, String(value))
	else node.attrs.delete(name)
}
const renderTree = () => {
	const parts: object[] = []
	live.clear()
	const visit = (node: Part, parent: number) => {
		if (parts.length >= 512) throw new Error("Too many widget elements")
		live.set(node.id, node)
		parts.push({
			id: node.id,
			tag: node.tag,
			parent,
			text: node.tag === "ts:text" ? node.attrs.get("words") : node.text,
			attrs: Object.fromEntries(node.attrs),
			events: Object.keys(node.events?.handlers ?? {}),
		})
		for (const child of node.children) visit(child, node.id)
	}
	for (const child of root.children) visit(child, 0)
	post({ type: "tree", parts })
}
const host: Renderer.Host<Part> = {
	elements: ["html", "tessera"],
	runsMounts: false,
	controlled: new Set(["value"]),
	createElement: (tag) => new Part(tag),
	createText: (text) => new Part("#text", text),
	setText(node, value) {
		node.text = value
	},
	setAttr: prop,
	setProp: prop,
	insertBefore(parent, node, before) {
		if (node === before) return
		remove(node)
		node.parent = parent
		parent.children.splice(before ? parent.children.indexOf(before) : parent.children.length, 0, node)
	},
	remove,
	parentOf: (node) => node.parent,
	nextOf: (node) => node.parent?.children[node.parent.children.indexOf(node) + 1],
	setEvents(node, handlers, dispatch, options) {
		node.events = { handlers, dispatch, options }
	},
	commit: renderTree,
}
const focus = (action: string) => (part: unknown) => {
	if (part instanceof Part) post({ type: "control", action, id: part.id })
}
const refuse = (command: string) => () =>
	Effect.fail(new CommandRefusedError({ command, reason: "a widget has no commands" }))
const layer = Layer.mergeAll(
	Renderer.layer(host),
	Layer.succeed(ElementCommands, {
		setFocus: refuse("setFocus"),
		select: refuse("select"),
		scrollTo: refuse("scrollTo"),
		revealRow: refuse("revealRow"),
		measure: refuse("measure"),
	}),
	Layer.succeed(
		Html.Host,
		Html.Host.of({
			focus: focus("focus"),
			select: focus("select"),
			blur: focus("blur"),
			scrollIntoView: focus("scroll"),
			measure: () => ({ x: 0, y: 0, left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }),
			requestSubmit: () => false,
			showPicker: () => false,
		}),
	),
)
const view = <N extends string, P, M, A, B, R, V extends View.Elements, L, RP = never>(
	...args:
		| [component: Component.Members<N, {}, M, A, B, R, V, L>]
		| [component: Component.Members<N, P, M, A, B, R, V, L>, props: Component.PropsInput<P, never, RP>]
) => {
	const mount =
		args.length === 1
			? Layer.effectDiscard(Renderer.mount(args[0], {}, root))
			: Layer.effectDiscard(Renderer.mount(args[0], args[1], root))
	return mount.pipe(Layer.provide(layer))
}
/** The same mount for a component built from a widget's own controls. */
const screen = <N extends string, P, M, A, B, R, L, RP = never>(
	...args:
		| [component: Component.Members<N, {}, M, A, B, R, Requires<Control>, L>]
		| [
				component: Component.Members<N, P, M, A, B, R, Requires<Control>, L>,
				props: Component.PropsInput<P, never, RP>,
		  ]
) => (args.length === 1 ? view(args[0]) : view(args[0], args[1]))
const publish = (value: string) => Effect.sync(() => post({ type: "state", value }))
const run = <E>(app: Layer.Layer<never, E, Host>) =>
	Effect.runFork(
		app.pipe(
			Layer.provide(hostLayer(current, ref, publish)),
			Layer.launch,
			Effect.tapCause(() => Effect.sync(() => post({ type: "failed" }))),
		),
	)
const Mod = {
	Host,
	Route,
	route,
	routes,
	updates,
	state,
	snapshot,
	stateLimit: MOD_STATE_LIMIT,
	view,
	screen,
	run,
}
const Write = Command.make("Bark.share", { args: { value: Schema.String } }, ({ value }) =>
	publish(value).pipe(Effect.as(Component.noop)),
)
const defineMod = (views: Parameters<typeof select<() => void>>[1]) => {
	const start = select(current, views)
	if (!start) throw new Error("Missing view")
	start()
}
export const api = {
	Mod,
	UI,
	Style,
	styled,
	Context,
	Option,
	Result,
	Command,
	Component,
	Effect,
	Html,
	HtmlCommand,
	HtmlSubscription,
	Layer,
	Mount,
	Schema,
	Stream,
	Subscription,
	UiSchema,
	View,
	kit,
	root,
	get surface() {
		return current.surface
	},
	get command() {
		return current.command
	},
	...widgetData(ref),
	defineMod,
	render: <N extends string, M, A, B, L>(
		component: Component.Members<N, {}, M, A, B, Html.Host, Html.Elements, L>,
	) => run(view(component)),
	share: (value: unknown) => {
		const encoded = JSON.stringify(value)
		if (!encoded || encoded.length > MOD_STATE_LIMIT)
			throw new Error(`Shared state must fit in ${MOD_STATE_LIMIT} JSON characters`)
		return Write.make({ value: encoded })
	},
}
const data = Schema.Struct({
	shared: Schema.NullOr(Schema.String),
	rows: Schema.Array(Schema.Struct({ text: Schema.String, url: Schema.NullOr(Schema.String) })),
	status: Schema.Literals(["Ready", "Failed", "Loading"]),
})
const decode = Schema.decodeUnknownSync(
	Schema.fromJsonString(
		Schema.TaggedUnion({
			start: { route: Route, source: Schema.String, data },
			update: { data },
			event: { id: Schema.Int, kind: Schema.String, value: Schema.optional(Schema.String) },
		}),
	),
)
function receive(line: string) {
	const event = decode(line)
	if (event._tag === "start") {
		current = event.route
		Effect.runSync(SubscriptionRef.set(ref, event.data))
		Object.assign(globalThis, { Bark: api })

		return
	}
	if (event._tag === "update") {
		Effect.runSync(SubscriptionRef.set(ref, event.data))
		return
	}
	const target = live.get(event.id)
	for (let n = target; n; n = n.parent) {
		const events = n.events
		if (!events) continue
		const kind = event.kind === "click" && events.handlers.press ? "press" : event.kind
		const handler = events.handlers[kind]
		if (handler === undefined) continue
		const checked = target?.attrs.get("checked") !== "true"
		events.dispatch(kind, handler, {
			checked,
			value: kind === "change" ? checked : event.value,
			key: event.value,
			composing: false,
			inputType: "insertText",
			// A mod's helper is given no place or keys, only that it happened: a pointer at the origin,
			// a mouse's, with no modifiers held.
			x: 0,
			y: 0,
			button: 0,
			pointerId: 1,
			pointerType: "mouse",
			shift: false,
			ctrl: false,
			alt: false,
			meta: false,
		})
		return
	}
}
Object.assign(globalThis, { __receive: receive })
