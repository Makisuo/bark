import { Channel } from "@bark/protocol/channels"
import { Effect, Fiber } from "effect"
import { constVoid } from "effect/Function"
import { TestClock } from "effect/testing"
import { expect, expectTypeOf, it } from "vitest"
import { chromium } from "../chromium/engine.ts"
import { nativeLine, type NativeEngine } from "./native.ts"
import type { Event } from "./transport.ts"

const minimal: NativeEngine = { name: "WebKit", isolatedWorlds: false, features: ["ViewSource"] }

/** `engine`'s pages on a native line, and what its native side says, on lines that carry its tag. */
const onLine = (engine: NativeEngine, write: (line: string) => void) => {
	const line = nativeLine(write, constVoid)
	const { transport } = line.pages(engine, "/bark")
	const says = (event: Readonly<Record<string, unknown>>) =>
		line.receive(JSON.stringify({ ...event, engine: "webkit" }))
	return { ...line, transport, says }
}

it("keeps an engine's own capabilities and error codes", () => {
	const host = onLine(minimal, constVoid)
	const heard: Event[] = []
	host.transport.listen((event) => heard.push(event))
	expect(host.transport).toMatchObject(minimal)
	expect(host.transport.drive).toBeUndefined()
	expect(host.transport.keepsPages).toBeUndefined()
	const failure = { _tag: "Failed", id: 7, message: "Failed", domain: "NSURLErrorDomain", code: -1003 }
	host.says(failure)
	// An untagged line is the host's, never a page's.
	host.receive(JSON.stringify(failure))
	expect(heard).toEqual([failure])
})

// Without it a close drops the page, and neither beforeunload nor unload runs (`PageClose`). Only the
// macOS host answers Chromium's dialogs itself (`BarkDialogs`).
it("lets Chromium's pages run beforeunload and unload as they close, on macOS", () => {
	expect(onLine(chromium, constVoid).transport.asksToLeave).toBe(process.platform === "darwin")
	expect(onLine(minimal, constVoid).transport.asksToLeave).toBeUndefined()
})

it("keeps privileged UI traffic off the native pipe, even for an existing UI id", () => {
	const lines: string[] = []
	const host = onLine(minimal, (line) => lines.push(line))
	const heard: Event[] = []
	host.transport.listen((event) => heard.push(event))
	const ui: Event[] = []
	host.chromeEvents.listen((event) => ui.push(event))
	const message = { channel: Channel.command, payload: "private", id: 7 }
	type PageOp = Parameters<typeof host.transport.send>[0]["op"]
	expectTypeOf<Extract<PageOp, "createUi" | "ui" | "resource" | "window" | "stack">>().toBeNever()
	host.transport.send({ op: "message", ...message })
	expect(lines).toEqual([])
	const events = [
		{ _tag: "Message", ...message },
		{ _tag: "Resource", id: 7, url: "bark://profile" },
	] as const
	for (const event of events) {
		host.receive(JSON.stringify(event))
		host.says(event)
	}
	expect(heard).toEqual([])
	expect(ui).toEqual([])
	for (const event of events) host.chromeEvents.dispatch(event)
	expect(ui).toEqual(events)
	expect(heard).toEqual([])
	const shortcut = { _tag: "Shortcut", id: 2, key: "⌘S" }
	host.receive(JSON.stringify(shortcut))
	// A page's line never speaks for a window.
	host.says(shortcut)
	expect(ui.at(-1)).toEqual(shortcut)
	expect(ui.filter(({ _tag }) => _tag === "Shortcut")).toHaveLength(1)
	expect(heard).toEqual([])
	const media = { _tag: "Message", id: 8, channel: Channel.media, payload: { title: "Song" } }
	host.receive(JSON.stringify(media))
	host.says(media)
	expect(heard).toEqual([media])
	expect(ui).toEqual([...events, shortcut])
})

it("hears full screen on a page's line as its element's, and on the host's as a window's", () => {
	const host = onLine(minimal, constVoid)
	const heard: Event[] = []
	host.transport.listen((event) => heard.push(event))
	const windows: Event[] = []
	host.chromeEvents.listen((event) => windows.push(event))
	const page = { _tag: "FullScreen", id: 7, value: true } as const
	const window = { _tag: "FullScreen", id: 1, value: true } as const
	host.says(page)
	host.receive(JSON.stringify(window))
	expect(heard).toEqual([page])
	expect(windows).toEqual([window])
})

it("routes interleaved desktop and script replies without exposing them to the page adapter", () =>
	Effect.runPromise(
		Effect.gen(function* () {
			const seen: string[] = []
			const lines: string[] = []
			const host = onLine(
				{
					...minimal,
					connect: () => ({
						translate(event) {
							seen.push(event._tag)
							return event
						},
					}),
				},
				(line) => lines.push(line),
			)
			const desktop = yield* Effect.forkChild(host.ask({ op: "ask", id: 0 }))
			yield* TestClock.adjust(0)
			const page = yield* Effect.forkChild(host.transport.request({ op: "script", id: 1, code: "1" }))
			yield* TestClock.adjust(0)
			expect(lines.map((line) => JSON.parse(line))).toEqual([
				{ op: "ask", id: 0, serial: 1 },
				{ op: "script", id: 1, code: "1", serial: 2, engine: "webkit" },
			])
			host.says({ _tag: "Start", id: 1 })
			// Each answer on the other's line settles nothing.
			host.says({ _tag: "Result", id: 1, value: "wrong" })
			host.receive(JSON.stringify({ _tag: "Result", id: 2, value: "wrong" }))
			host.says({ _tag: "Result", id: 2, value: 1 })
			host.receive(JSON.stringify({ _tag: "Result", id: 1, value: "private" }))
			expect(yield* Fiber.join(desktop)).toBe("private")
			expect(yield* Fiber.join(page)).toBe(1)
			expect(seen).toEqual(["Start"])
		}).pipe(Effect.provide(TestClock.layer())),
	))
