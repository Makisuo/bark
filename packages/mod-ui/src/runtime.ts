/** Runs only in the opaque widget frame. There is deliberately no return channel. */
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

let current: WidgetData = { status: "Loading", rows: [] }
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

export const api = {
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
let started = false
window.addEventListener(
	"message",
	(
		event: MessageEvent<{
			theme?: Record<string, string>
			data?: WidgetData
			source?: string
		}>,
	) => {
		if (event.source !== parent || parent === window) return
		const { theme, data, source } = event.data
		if (theme)
			for (const [name, value] of Object.entries(theme))
				document.documentElement.style.setProperty(name, value)
		if (data) {
			current = data
			for (const listener of listeners) listener(data)
		}
		if (!started && source) {
			started = true
			const script = document.createElement("script")
			script.textContent = source
			document.body.append(script)
			script.remove()
			setTimeout(() => {
				if (!root.hasChildNodes()) fail()
			}, 3000)
		}
	},
)
