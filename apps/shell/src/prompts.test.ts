import { TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { makePrompts } from "./prompts.ts"

const MEET = "https://meet.example"
const TAB = TabId.make("1")
const OTHER_TAB = TabId.make("2")

/** A Chromium callback that records every answer it gets. */
const recorder = () => {
	const answers: Array<boolean> = []
	return { answers, respond: (granted: boolean) => void answers.push(granted) }
}

const camera = { tab: TAB, origin: MEET, embedder: null, permissions: ["Camera"], link: null } as const

describe("makePrompts", () => {
	it("prompts for a tab's requests one after another, in the order they came", () => {
		const prompts = makePrompts()
		const first = prompts.add(camera, recorder().respond)
		const second = prompts.add({ ...camera, permissions: ["Location"] }, recorder().respond)
		expect(prompts.first(TAB)).toEqual(first)
		prompts.refuse(first.id)
		expect(prompts.first(TAB)).toEqual(second)
	})

	it("prompts once for the same thing asked twice, and answers both", () => {
		const prompts = makePrompts()
		const one = recorder()
		const two = recorder()
		const first = prompts.add(camera, one.respond)
		expect(prompts.add(camera, two.respond).id).toBe(first.id)
		prompts.settle(() => true)
		expect([one.answers, two.answers]).toEqual([[true], [true]])
		expect(prompts.first(TAB)).toBeUndefined()
	})

	it("answers a request only once", () => {
		const prompts = makePrompts()
		const { answers, respond } = recorder()
		const { id } = prompts.add(camera, respond)
		prompts.refuse(id)
		prompts.refuse(id)
		prompts.settle(() => true)
		prompts.forget(TAB)
		expect(answers).toEqual([false])
	})

	it("leaves waiting what cannot be settled yet", () => {
		const prompts = makePrompts()
		const location = recorder()
		prompts.add(camera, recorder().respond)
		prompts.add({ ...camera, permissions: ["Location"] }, location.respond)
		prompts.settle((request) => (request.permissions.includes("Camera") ? false : undefined))
		expect(location.answers).toEqual([])
		expect(prompts.first(TAB)?.permissions).toEqual(["Location"])
	})

	it("refuses a closed tab's requests and ends its grants, and leaves other tabs alone", () => {
		const prompts = makePrompts()
		const closing = recorder()
		const staying = recorder()
		prompts.add(camera, closing.respond)
		prompts.add({ ...camera, tab: OTHER_TAB }, staying.respond)
		prompts.grantOnce(TAB, MEET, ["Location"])
		prompts.grantOnce(OTHER_TAB, MEET, ["Location"])
		prompts.forget(TAB)
		expect(closing.answers).toEqual([false])
		expect(staying.answers).toEqual([])
		expect(prompts.grantedOnce(TAB, MEET, "Location")).toBe(false)
		expect(prompts.grantedOnce(OTHER_TAB, MEET, "Location")).toBe(true)
	})

	it("refuses a dismissed request and remembers it until the page goes", () => {
		const prompts = makePrompts()
		const { answers, respond } = recorder()
		const { id } = prompts.add(camera, respond)
		prompts.dismiss(id)
		expect(answers).toEqual([false])
		expect(prompts.dismissed(TAB, MEET, "Camera")).toBe(true)
		expect(prompts.dismissed(TAB, MEET, "Microphone")).toBe(false)
		prompts.forget(TAB)
		expect(prompts.dismissed(TAB, MEET, "Camera")).toBe(false)
	})

	it("grants once only to the origin and permissions it was given", () => {
		const prompts = makePrompts()
		prompts.grantOnce(TAB, MEET, ["Camera"])
		expect(prompts.grantedOnce(TAB, MEET, "Camera")).toBe(true)
		expect(prompts.grantedOnce(TAB, MEET, "Microphone")).toBe(false)
		expect(prompts.grantedOnce(TAB, "https://other.example", "Camera")).toBe(false)
	})
})
