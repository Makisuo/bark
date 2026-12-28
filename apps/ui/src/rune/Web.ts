/** The desktop shell and its overlay share one Rune canvas on the web. Both
 * hosts still compile their own styles and route input as they do on desktop. */
import { floatingKeep, type BrowserState } from "@bark/protocol"
import { Renderer } from "@effect/ui"
import { BrowserHost, Html } from "@effect/ui/html"
import { Host as TesseraHost } from "@mapletechlabs/tessera"
import { wrapHost } from "../tessera/host.ts"
import { NativeClass } from "../native-contract.ts"
import { Toast } from "../Toast.ts"
import { Effect, Schema, Stream } from "effect"
import { Overlay } from "../Overlay.ts"
import { IntroSound } from "../IntroSound.ts"
import { ShellBridge } from "../ShellBridge.ts"
import { Input, runeHost, type Patch } from "./Host.ts"
import { mountShell } from "./Shell.ts"
import type { Surface } from "./Panels.ts"

export { emptyBrowser, emptyProfile } from "../empty-browser.ts"
export { ShellBridge, activeBrowserStates } from "../ShellBridge.ts"

// Keep every key stable even when the overlay is hidden. Native documents
// each start at zero because they live in separate Rune runtimes.
const OVERLAY = 2 ** 32
const decodeInput = Schema.decodeUnknownOption(Schema.fromJsonString(Input))

export const mountBrowser = (write: (patch: Patch) => void, surface: Surface, toastLayer?: HTMLElement) =>
	Effect.gen(function* () {
		const bridge = yield* ShellBridge
		let state: BrowserState | null = null
		yield* Effect.forkScoped(
			Stream.runForEach(bridge.states, (next) =>
				Effect.sync(() => {
					state = next
				}),
			),
		)
		// The HTML document covers part of the canvas. Only the outer frame
		// knows when the pointer really leaves the window or crosses the slack.
		let edgeWindow: number | undefined
		let slack: number | undefined
		const shell = yield* mountShell(({ put, drop }) => {
			if (edgeWindow !== undefined && drop.includes(edgeWindow)) edgeWindow = undefined
			if (slack !== undefined && drop.includes(slack)) slack = undefined
			for (const { id, attrs } of put) {
				if (attrs.class?.includes(NativeClass.edgeWindow)) edgeWindow = id
				else if (id === edgeWindow) edgeWindow = undefined
				if (attrs.class?.includes("edge-slack")) slack = id
			}
			write({
				drop,
				put: put.map((node) =>
					node.id === 0 ? { ...node, children: [...node.children, OVERLAY] } : node,
				),
			})
		})
		const overlay = runeHost(
			() => state,
			({ put, drop }) =>
				write({
					drop,
					put: put.map((node) => {
						if (node.id === OVERLAY) return { ...node, attrs: { ...node.attrs, absolute: "1" } }
						// The desktop host positions the find bar by moving its native view.
						if (node.attrs.class === NativeClass.findBar) {
							const { width } = surface.size()
							const bar = Math.min(Number(node.attrs.width), width - 32)
							return {
								...node,
								attrs: { ...node.attrs, width: String(bar), left: String(width - bar - 16) },
							}
						}
						return node
					}),
				}),
			bridge.sendNow,
			{ ...surface, rootId: OVERLAY, view: () => "overlay" },
		)
		yield* Effect.addFinalizer(() => Effect.sync(overlay.dispose))
		// As on macOS, the page sits above the shell canvas. Mount the shared
		// toast in its own non-interactive surface above the page.
		if (toastLayer) {
			const inner = yield* Effect.acquireRelease(
				Effect.sync(() => BrowserHost.makeHost(toastLayer.ownerDocument)),
				(host) => Effect.sync(() => host.dispose()),
			)
			const { host, commands } = wrapHost(inner, BrowserHost.htmlHost)
			yield* Renderer.mount(Toast, {}, toastLayer).pipe(
				Effect.provide(Renderer.layer(host)),
				Effect.provideService(TesseraHost, commands),
				Effect.provideService(Html.Host, BrowserHost.htmlHost),
			)
		}
		yield* Renderer.mount(Overlay, { nativeToasts: !!toastLayer }, overlay.root).pipe(
			Effect.provide(overlay.layer),
			Effect.provideService(IntroSound, { play: Effect.void, fade: Effect.void }),
		)
		return {
			resize: overlay.refresh,
			windowPointer(kind: "pointerenter" | "pointerleave", x: number, y: number) {
				if (edgeWindow !== undefined) shell({ id: edgeWindow, kind, x, y })
			},
			pagePointer(x: number, y: number) {
				if (slack !== undefined && state?.sidebarFloating && x >= floatingKeep(state.sidebarWidth))
					shell({ id: slack, kind: "pointerleave", x, y })
			},
			input(line: string) {
				if (!line.startsWith("event ")) return
				const decoded = decodeInput(line.slice(6))
				if (decoded._tag === "None") return
				const e = decoded.value
				if (e.id === edgeWindow && (e.kind === "pointerenter" || e.kind === "pointerleave")) return
				if (e.id >= OVERLAY) overlay.input(e)
				else if (e.id === 0 && (state?.overlay || state?.menu)) overlay.input({ ...e, id: OVERLAY })
				else shell(e)
			},
		}
	})
