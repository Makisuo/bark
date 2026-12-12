import { styled } from "@bark/mod-ui/html-style"
import {
	MOD_STATE_LIMIT,
	ModView,
	ProfileId,
	ShellCommand,
	WIDGET_URL,
	type BrowserState,
} from "@bark/protocol"
import { Component, Mount } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { Icon } from "../Icon.ts"
import { sendWidgetEvent } from "../ShellBridge.ts"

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
const Surface = Schema.Literals(["sidebar", "toolbar", "littleArc", "newTab", "command", "window"])
type Surface = typeof Surface.Type

/** The host binds the port to this installation. A frame cannot choose a profile, another mod or a shell command. */
const Widget = Mount.make(
	"ModView",
	{
		args: {
			profile: ProfileId,
			id: Schema.String,
			instance: Schema.String,
			surface: Surface,
			command: Schema.String,
			name: Schema.String,
			source: Schema.String,
			rows: ModView.fields.rows,
			status: ModView.fields.status,
			shared: Schema.NullOr(Schema.String),
		},
	},
	(node: HTMLDivElement, initial, changes) =>
		Effect.gen(function* () {
			const frame = document.createElement("iframe")
			frame.setAttribute("sandbox", "allow-scripts")
			frame.referrerPolicy = "no-referrer"
			const { name, profile, id, instance, source, surface, command } = initial
			frame.title = name
			const theme = () => {
				const css = getComputedStyle(node)
				return Object.fromEntries(themeProperties.map((key) => [key, css.getPropertyValue(key)]))
			}
			const { port1, port2 } = new MessageChannel()
			let pending: number | undefined
			let next: string | undefined
			const flush = () => {
				if (next !== undefined)
					sendWidgetEvent(
						ShellCommand.cases.SetModState.make({ profile, id, instance, value: next }),
					)
				next = undefined
			}
			port1.onmessage = (event: MessageEvent<unknown>) => {
				if (event.data === "back" && surface === "command")
					return sendWidgetEvent(ShellCommand.cases.BackModCommand.make({}))
				if (
					!instance ||
					typeof event.data !== "string" ||
					event.data.length > MOD_STATE_LIMIT ||
					event.data === ""
				)
					return
				next = event.data
				if (pending === undefined) {
					flush()
					pending = window.setTimeout(() => {
						pending = undefined
						flush()
					}, 50)
				}
			}
			let data = { rows: initial.rows, status: initial.status, shared: initial.shared }
			let loaded = false
			const observer = new MutationObserver(() => {
				if (loaded) port1.postMessage({ theme: theme() })
			})
			const app = node.closest(".app, .palette-layer, .little-arc, .mod-window")
			if (app) observer.observe(app, { attributes: true, attributeFilter: ["style"] })
			frame.addEventListener(
				"load",
				() => {
					loaded = true
					// The initial recipient has an opaque origin. All later updates use the private port.
					frame.contentWindow?.postMessage(
						{ source, surface, command, theme: theme(), data },
						"*",
						[port2],
					)
					if (surface === "command") frame.focus()
				},
				{ once: true },
			)
			frame.src = WIDGET_URL
			node.append(frame)
			yield* Stream.runForEach(changes, ({ rows, status, shared }) =>
				Effect.sync(() => {
					data = { rows, status, shared }
					if (loaded) port1.postMessage({ data })
				}),
			).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						window.clearTimeout(pending)
						flush()
						observer.disconnect()
						port1.close()
						frame.remove()
					}),
				),
			)
			return Component.noop
		}),
)

export const ModFrame = <Msg>(
	h: Html.H<Msg>,
	profile: ProfileId,
	mod: ModView,
	surface: Surface,
	dimensions: { height: string; width?: string },
	command = "",
) => {
	const {
		manifest: { id, name, ui, sidebar },
		rows,
		status,
		instance,
		shared,
	} = mod
	const source = ui?.source ?? sidebar?.widget?.source
	if (!source || !mod.enabled) return null
	return h.div
		.class("mod-widget", "mod-widget-" + surface)
		.key(JSON.stringify([profile, id, instance ?? source, surface, command]))
		.style(dimensions)
		.onMount(
			Widget({
				profile,
				id,
				instance: instance ?? "",
				surface,
				command,
				name,
				source,
				rows,
				status,
				shared: shared ?? null,
			}),
		)
}

export const ModStrip = <Msg>(
	h: Html.H<Msg>,
	browser: BrowserState,
	surface: "toolbar" | "littleArc",
	open: (id: string, command: string) => Msg,
) => {
	const entries = browser.mods.filter(
		(mod) => mod.enabled && !mod.hidden?.includes(surface) && mod.manifest.ui?.[surface],
	)
	if (!entries.length) return null
	return h.div
		.class("mod-strip")
		.attr("aria-label", "Bark mods")
		.children(
			entries.map((mod) => {
				const { name, id, ui } = mod.manifest
				const command = mod.hidden?.includes("commands") ? undefined : ui?.commands?.[0]
				const title = command && (surface === "littleArc" ? "Pop out " : "Open ") + command.title
				return styled(h.div, { layout: "row", expand: false, radius: 7, background: "key" })
					.key(id)
					.class("mod-compact")
					.attr("title", name)
					.children(
						ModFrame(h, browser.activeProfileId, mod, surface, {
							width: (ui?.[surface]?.width ?? 28) + "px",
							height: "28px",
						}),
						command &&
							h.button
								.class("mod-expand")
								.attrs({ "aria-label": title, title })
								.on("click", open(id, command.id))
								.children(Icon(h, surface === "littleArc" ? "expand" : "chevron-down")),
					)
			}),
		)
}
