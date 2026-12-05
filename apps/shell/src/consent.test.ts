import { describe, expect, it } from "vitest"
import { makeConsentGate, MAX_HELD } from "./consent.ts"

describe("makeConsentGate", () => {
	it("sends nothing before the user has chosen, and sends what it held, in order, once they share", () => {
		const gate = makeConsentGate<string>({ asked: false, enabled: true })
		expect(gate.sharing()).toBe(false)
		expect(gate.offer("identify")).toEqual([])
		expect(gate.offer("app_launched")).toEqual([])
		expect(gate.decide(true)).toEqual(["identify", "app_launched"])
		expect(gate.sharing()).toBe(true)
		expect(gate.offer("command_used")).toEqual(["command_used"])
	})

	it("drops what it held when the user chooses not to share, and everything after", () => {
		const gate = makeConsentGate<string>({ asked: false, enabled: true })
		gate.offer("identify")
		expect(gate.decide(false)).toEqual([])
		expect(gate.offer("command_used")).toEqual([])
		expect(gate.decide(true)).toEqual([])
		expect(gate.consent()).toEqual({ asked: true, enabled: true })
	})

	it("keeps an earlier choice: on sends at once, off holds nothing", () => {
		const sharing = makeConsentGate<string>({ asked: true, enabled: true })
		expect(sharing.offer("identify")).toEqual(["identify"])
		const declined = makeConsentGate<string>({ asked: true, enabled: false })
		expect(declined.offer("identify")).toEqual([])
		expect(declined.decide(true)).toEqual([])
	})

	it("holds no more than a launch's worth while the question waits", () => {
		const gate = makeConsentGate<number>({ asked: false, enabled: true })
		for (let index = 0; index < MAX_HELD + 50; index += 1) gate.offer(index)
		const released = gate.decide(true)
		expect(released).toHaveLength(MAX_HELD)
		expect(released[0]).toBe(0)
	})
})
