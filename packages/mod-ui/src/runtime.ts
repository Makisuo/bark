/** Runs only in the opaque widget frame. Only shared state and Back can travel over its port. */
import { MOD_STATE_LIMIT } from "@bark/protocol/mod-state"
import { Command, Component, Mount, Renderer, Subscription, UiSchema, View } from "@effect/ui"
import { BrowserHost, Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Context, Effect, Layer, Option, Result, Schema, Stream, SubscriptionRef } from "effect"
import { kit, type WidgetData } from "./kit.ts"
import {
	Host,
	hostLayer,
	Route,
	route,
	routes,
	select,
	snapshot,
	state,
	StateError,
	updates,
	type Snapshot,
	type Surface,
} from "./Mod.ts"
import { Style } from "./style.ts"
import { styled } from "./html-style.ts"
import { styles } from "./styles.ts"
import { type Elements, host, UI } from "./tessera.ts"

declare const __TESSERA_CSS__: string

const style = document.createElement("style")
style.textContent = __TESSERA_CSS__ + styles
document.head.append(style)
const root = document.getElementById("root")
if (!root) throw new Error("Missing widget container")
const fail = () => {
	root.textContent = "Widget could not start. Check its code in Settings."
}
window.addEventListener("error", fail)
window.addEventListener("unhandledrejection", fail)

const ref = Effect.runSync(SubscriptionRef.make<Snapshot>({ shared: null, status: "Loading", rows: [] }))
let surface: Surface = "sidebar"
let command = ""
let port: MessagePort | undefined
const publish = (json: string) =>
	Effect.suspend(() => {
		const channel = port
		if (!channel) return Effect.fail(new StateError({ reason: "Unavailable" }))
		return Effect.try({
			try: () => channel.postMessage(json),
			catch: () => new StateError({ reason: "Unavailable" }),
		})
	})

type Root<Name extends string, Props, Model, Msg, Events, R, V extends View.Elements, L> = Component.Members<
	Name,
	Props,
	Model,
	Msg,
	Events,
	R,
	V,
	L
> &
	BrowserHost.HtmlRoot<V>

const view = <Name extends string, Props, Model, Msg, Events, R, V extends View.Elements, L, RP = never>(
	...args:
		| [component: Root<Name, {}, Model, Msg, Events, R, V, L>]
		| [
				component: Root<Name, Props, Model, Msg, Events, R, V, L>,
				props: Component.PropsInput<Props, never, RP>,
		  ]
) => (args.length === 1 ? BrowserHost.mount(args[0], {}, root) : BrowserHost.mount(args[0], args[1], root))

// Keep the renderer alive until the frame is released, including listeners and subscriptions.
const screen = <Name extends string, Props, Model, Msg, Events, R, L, RP = never>(
	...args:
		| [component: Component.Members<Name, {}, Model, Msg, Events, R, Elements, L>]
		| [
				component: Component.Members<Name, Props, Model, Msg, Events, R, Elements, L>,
				props: Component.PropsInput<Props, never, RP>,
		  ]
) => {
	const mount =
		args.length === 1
			? Layer.effectDiscard(Renderer.mount(args[0], {}, root))
			: Layer.effectDiscard(Renderer.mount(args[0], args[1], root))
	return mount.pipe(Layer.provide(host.layer()))
}

const run = <E>(app: Layer.Layer<never, E, Host>) => {
	const fiber = app.pipe(
		Layer.provide(hostLayer({ surface, command }, ref, publish)),
		Layer.launch,
		Effect.tapError(() => Effect.sync(fail)),
		Effect.runFork,
	)
	window.addEventListener("pagehide", () => fiber.interruptUnsafe(), { once: true })
	return fiber
}

const Mod = {
	stateLimit: MOD_STATE_LIMIT,
	Host,
	Route,
	route,
	snapshot,
	updates,
	state,
	view,
	screen,
	routes,
	run,
}

// Pre-existing bundles use the decoded, untyped snapshot and callback registration.
const legacyData = (data: Snapshot): WidgetData => ({
	...data,
	shared: data.shared === null ? null : JSON.parse(data.shared),
})
const watchData = <Msg>(message: (data: WidgetData) => Msg) =>
	Subscription.make(
		"Bark.widgetData",
		SubscriptionRef.changes(ref).pipe(Stream.map((data) => message(legacyData(data)))),
	)

const render = <Name extends string, Model, Msg, Events, V extends View.Elements, L>(
	component: Root<Name, {}, Model, Msg, Events, Html.Host, V, L>,
) => run(view(component))

const defineMod = (views: Parameters<typeof select<() => void>>[1]) => {
	const start = select({ surface, command }, views)
	if (!start) return fail()
	start()
}
const WriteState = Command.make("Bark.share", { args: { value: Schema.String } }, ({ value }) =>
	Effect.sync(() => {
		port?.postMessage(value)
		return Component.noop
	}),
)
const share = (state: unknown) => {
	const value = JSON.stringify(state)
	if (!value || value.length > MOD_STATE_LIMIT)
		throw new Error(`Shared state must fit in ${MOD_STATE_LIMIT} JSON characters`)
	return WriteState.make({ value })
}

export const api = {
	UI,
	Style,
	styled,
	Mod,
	Context,
	Option,
	Result,
	get surface() {
		return surface
	},
	get command() {
		return command
	},
	defineMod,
	share,
	BrowserHost,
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
	render,
	data: () => legacyData(SubscriptionRef.getUnsafe(ref)),
	watchData,
}
Object.assign(globalThis, { Bark: api })
interface Update {
	theme?: Record<string, string>
	data?: Snapshot
}
const update = ({ theme, data }: Update) => {
	if (theme)
		for (const [name, value] of Object.entries(theme))
			document.documentElement.style.setProperty(name, value)
	if (data) Effect.runSync(SubscriptionRef.set(ref, data))
}
window.addEventListener(
	"message",
	(event: MessageEvent<Update & { surface: Surface; command: string; source: string }>) => {
		if (port || event.source !== parent || parent === window || !event.ports[0]) return
		port = event.ports[0]
		port.onmessage = (event: MessageEvent<Update>) => update(event.data)
		surface = event.data.surface
		command = event.data.command
		document.documentElement.dataset.surface = surface
		update(event.data)
		const script = document.createElement("script")
		script.textContent = event.data.source
		document.body.append(script)
		script.remove()
		setTimeout(() => {
			if (!root.hasChildNodes()) fail()
		}, 3000)
	},
)
document.addEventListener("keydown", (event) => {
	if (event.defaultPrevented || event.isComposing) return
	const menu = root.querySelector<HTMLDetailsElement>(".bk-more")
	const expanded = menu?.open
	if (event.key === "Escape") {
		if (menu && expanded) {
			menu.open = false
			menu.querySelector("summary")?.focus()
		} else if (surface === "command") port?.postMessage("back")
		return
	}
	if (menu && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
		event.preventDefault()
		menu.open = !expanded
		if (menu.open) menu.querySelector<HTMLButtonElement>("button:enabled")?.focus()
		else menu.querySelector("summary")?.focus()
	} else if (expanded && menu && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
		event.preventDefault()
		const buttons = Array.from(menu.querySelectorAll("button:enabled"))
		const index = buttons.findIndex((button) => button === document.activeElement)
		const target = buttons[(index + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length]
		if (target instanceof HTMLElement) target.focus()
	} else if (
		!expanded &&
		event.key === "Enter" &&
		!event.repeat &&
		(event.target === document.body || event.target === root)
	) {
		root.querySelector<HTMLButtonElement>("[data-bk-primary]:enabled")?.click()
	}
})
document.addEventListener("click", (event) => {
	if (event.target instanceof Element && event.target.closest("summary")) return
	const menu = root.querySelector<HTMLDetailsElement>(".bk-more[open]")
	if (menu) menu.open = false
})
