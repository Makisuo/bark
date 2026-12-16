import { type LinkKeys, NO_LINK_KEYS } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { runeFlow, waitForPatch } from "./flow.ts"

const DIM = "#afafaf"
const BRIGHT = "#ffffff"

/** Each held key, what the capsule's words are drawn in, and the capture's name. */
const steps = [
	["link-preview-address", {}, [DIM]],
	["link-preview-peek", { shift: true }, [DIM, BRIGHT, DIM]],
	["link-preview-split", { alt: true }, [DIM, BRIGHT, DIM]],
	["link-preview-tab", { meta: true }, [DIM, BRIGHT, DIM]],
	["link-preview-little-arc", { meta: true, alt: true }, [DIM, BRIGHT, DIM]],
] as const

// One flow a step: a capture draws the window twice, and a flow has four seconds.
it.each(steps)("draws the link preview %s in the page's bottom left corner", (name, keys, inks) =>
	runeFlow(({ browser, memory, overlay, capture }) =>
		Effect.gen(function* () {
			const url = "https://example.com/"
			const tab = browser.openTab(url, true, "Today")
			// A page says nothing of its links before its document.
			yield* waitForPatch(() => expect(browser.contentsOf(tab)?.url()).toBe(url))
			const page = browser.contentsOf(tab)!.id
			const hover = (link: string, held: Partial<LinkKeys>) =>
				memory.emit({
					_tag: "Message",
					id: page,
					channel: Channel.link,
					payload: { _tag: "Hover", url: link, keys: { ...NO_LINK_KEYS, ...held } },
				})
			const capsule = () =>
				[...overlay.nodes.values()].find((node) => node.attrs.class === "link-preview")
			const words = () =>
				[...overlay.nodes.values()]
					.filter((node) => /\blink-preview-(dim|bright)\b/.test(node.attrs.class ?? ""))
					.map((node) => node.attrs.color)
			hover("https://adblock-tester.com/ad-blockers/", keys)
			yield* waitForPatch(() => expect(words()).toEqual(inks))
			const { frame } = browser.state().linkPreview!
			// Arc's capsule: 24 tall and round, 6 in from the page's bottom left corner, on the space's shade.
			expect(capsule()?.attrs).toMatchObject({
				left: String(frame.x + 6),
				top: String(frame.y + frame.height - 6 - 24),
				height: "24",
				radius: "12",
				ring: "#ffffff33",
			})
			expect(capsule()?.attrs.fill).toMatch(/^#[0-9a-f]{6}$/)
			capture(name)
			// The pointer leaves the link, and the capsule goes.
			hover("", {})
			yield* waitForPatch(() => expect(capsule()).toBeUndefined())
		}),
	),
)
