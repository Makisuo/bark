import { ProfileId, ShellCommand } from "@bark/protocol"
import { Mount, Component } from "@effect/ui"
import { Effect, Schema, Stream } from "effect"

/** The host supplies the live icon and badge. Bark owns the button and popup placement. */
export const ExtensionButton = Mount.make(
	"ExtensionButton",
	{
		args: {
			profile: ProfileId,
			id: Schema.String,
			ephemeral: Schema.Boolean,
			sidebar: Schema.Boolean,
			toolbar: Schema.Boolean,
		},
	},
	(node: HTMLButtonElement, initial, changes) =>
		Effect.gen(function* () {
			let current = initial
			const activate = (event: MouseEvent) => {
				if (!current.toolbar) return
				event.preventDefault()
				event.stopPropagation()
				const { x, y, width, height } = node.getBoundingClientRect()
				window.bark?.send(
					ShellCommand.cases.ActivateExtension.make({
						profile: current.profile,
						id: current.id,
						menu: event.type === "contextmenu",
						anchor: { x, y, width, height },
						alignment: current.sidebar ? "bottom right" : "bottom left",
					}),
				)
			}
			node.addEventListener("click", activate)
			node.addEventListener("contextmenu", activate)
			let stop: (() => void) | undefined
			const observe = () => {
				stop?.()
				const img = node.querySelector("img")
				const badge = node.querySelector<HTMLElement>(".extension-badge")
				stop = window.bark?.observeAction?.(
					current.profile,
					current.ephemeral,
					current.id,
					(action) => {
						if (img && img.getAttribute("src") !== action.icon) img.src = action.icon
						node.title = action.title || node.getAttribute("aria-label") || ""
						if (badge) {
							badge.textContent = action.badge
							badge.style.backgroundColor = action.color
						}
					},
				)
			}
			observe()
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					stop?.()
					node.removeEventListener("click", activate)
					node.removeEventListener("contextmenu", activate)
				}),
			)
			yield* Stream.runForEach(changes, (next) =>
				Effect.sync(() => {
					const changed = next.profile !== current.profile || next.id !== current.id
					current = next
					if (changed) observe()
				}),
			)
			return Component.noop
		}),
)
