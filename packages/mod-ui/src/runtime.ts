/** Runs only in the opaque widget frame. Only session state and Back can travel over its port. */
import { Command, Component, Mount, Subscription, UiSchema, View } from "@effect/ui"
import { BrowserHost, Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Queue, Schema, Stream } from "effect"
import { kit, type WidgetData } from "./kit.ts"
import { styles } from "./styles.ts"

const style = document.createElement("style")
style.textContent = styles
document.head.append(style)
const root = document.getElementById("root")
if (!root) throw new Error("Missing widget container")
const fail = () => {
	root.textContent = "Widget could not start. Check its code in Settings."
}
window.addEventListener("error", fail)
window.addEventListener("unhandledrejection", fail)

let current: WidgetData = { shared: null, status: "Loading", rows: [] }
const listeners = new Set<(value: WidgetData) => void>()
const subscribe = (listener: (value: WidgetData) => void) => {
	listeners.add(listener)
	listener(current)
	return () => {
		listeners.delete(listener)
	}
}
const updates = Stream.callback<WidgetData>((queue) =>
	Effect.acquireRelease(
		Effect.sync(() => subscribe((value) => Queue.offerUnsafe(queue, value))),
		(unsubscribe) => Effect.sync(unsubscribe),
	),
)
const watchData = <Msg>(message: (data: WidgetData) => Msg) =>
	Subscription.make("Bark.widgetData", updates.pipe(Stream.map(message)))

const render = <Name extends string, Model, Msg, Events, V extends View.Elements, L>(
	component: Component.Members<Name, {}, Model, Msg, Events, Html.Host, V, L> & BrowserHost.HtmlRoot<V>,
) => Effect.runFork(Layer.launch(BrowserHost.mount(component, {}, root)))

type Surface = "sidebar" | "toolbar" | "littleArc" | "newTab" | "command" | "window"
let surface: Surface = "sidebar"
let command = ""
let port: MessagePort | undefined
type Start = () => void
const defineMod = (views: {
	sidebar?: Start
	toolbar?: Start
	littleArc?: Start
	newTab?: Start
	commands?: Readonly<Record<string, Start>>
	windows?: Readonly<Record<string, Start>>
}) => {
	const start =
		surface === "window"
			? (views.windows?.[command] ?? views.commands?.[command])
			: surface === "command"
				? views.commands?.[command]
				: views[surface]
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
	if (!value || value.length > 4096) throw new Error("Shared state must fit in 4,096 JSON characters")
	return WriteState.make({ value })
}

export const api = {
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
	data: () => current,
	watchData,
}
Object.assign(globalThis, { Bark: api })
interface Update {
	theme?: Record<string, string>
	data?: { rows: WidgetData["rows"]; status: WidgetData["status"]; shared: string | null }
}
const update = ({ theme, data }: Update) => {
	if (theme)
		for (const [name, value] of Object.entries(theme))
			document.documentElement.style.setProperty(name, value)
	if (data) {
		current = { ...data, shared: data.shared === null ? null : JSON.parse(data.shared) }
		for (const listener of listeners) listener(current)
	}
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
