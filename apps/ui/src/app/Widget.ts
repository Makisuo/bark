import { ModView, WIDGET_URL } from "@bark/protocol"
import { Component, Mount } from "@effect/ui"
import { Effect, Schema, Stream } from "effect"

const themeProperties = [
	"color-scheme",
	"--text",
	"--text-muted",
	"--accent",
	"--key",
	"--line",
	"--card",
	"--card-shadow",
	"--field",
	"--field-shadow",
	"--hover",
	"--pressed",
	"--palette",
]

/** A widget owns only the inside of its frame. Send its own rows and visual tokens, never BrowserState. */
export const Widget = Mount.make(
	"SidebarWidget",
	{
		args: {
			name: Schema.String,
			source: Schema.String,
			rows: ModView.fields.rows,
			status: ModView.fields.status,
		},
	},
	(node: HTMLDivElement, initial, changes) =>
		Effect.gen(function* () {
			const frame = document.createElement("iframe")
			frame.setAttribute("sandbox", "allow-scripts")
			frame.referrerPolicy = "no-referrer"
			frame.title = initial.name
			const theme = () => {
				const css = getComputedStyle(node)
				return Object.fromEntries(themeProperties.map((key) => [key, css.getPropertyValue(key)]))
			}
			let data = { rows: initial.rows, status: initial.status }
			let loaded = false
			// A sandbox without allow-same-origin has an opaque origin. Only this frame can receive the message.
			const observer = new MutationObserver(() => {
				if (loaded) frame.contentWindow?.postMessage({ theme: theme() }, "*")
			})
			const app = node.closest(".app")
			if (app) observer.observe(app, { attributes: true, attributeFilter: ["style"] })
			frame.addEventListener(
				"load",
				() => {
					loaded = true
					frame.contentWindow?.postMessage({ source: initial.source, theme: theme(), data }, "*")
				},
				{ once: true },
			)
			frame.src = WIDGET_URL
			node.append(frame)
			yield* Stream.runForEach(changes, ({ rows, status }) =>
				Effect.sync(() => {
					data = { rows, status }
					if (loaded) frame.contentWindow?.postMessage({ data }, "*")
				}),
			).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						observer.disconnect()
						frame.remove()
					}),
				),
			)
			return Component.noop
		}),
)
