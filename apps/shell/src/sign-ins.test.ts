import { TabId } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { makeSignIns } from "./sign-ins.ts"

const TAB = TabId.make("1")
const OTHER_TAB = TabId.make("2")

/** A Chromium `login` callback that records every answer it gets, `[]` for a cancel. */
const recorder = () => {
	const answers: Array<ReadonlyArray<string | undefined>> = []
	return {
		answers,
		respond: (...args: ReadonlyArray<string | undefined>) => void answers.push(args),
	}
}

const intranet = { tab: TAB, host: "intranet.example", realm: "Staff", proxy: false } as const

describe("makeSignIns", () => {
	it("shows a tab's requests one after another, in the order they came", () => {
		const signIns = makeSignIns()
		const first = signIns.add(intranet, recorder().respond)
		const second = signIns.add(
			{ ...intranet, host: "proxy.example:8080", proxy: true },
			recorder().respond,
		)
		expect(signIns.first(TAB)).toEqual(first)
		signIns.answer(first.id, null)
		expect(signIns.first(TAB)).toEqual(second)
	})

	it("signs in with what was typed, and cancels with nothing", () => {
		const signIns = makeSignIns()
		const typed = recorder()
		const cancelled = recorder()
		signIns.answer(signIns.add(intranet, typed.respond).id, { username: "ada", password: "hunter2" })
		signIns.answer(signIns.add(intranet, cancelled.respond).id, null)
		expect(typed.answers).toEqual([["ada", "hunter2"]])
		expect(cancelled.answers).toEqual([[]])
	})

	it("answers a request only once", () => {
		const signIns = makeSignIns()
		const { answers, respond } = recorder()
		const request = signIns.add(intranet, respond)
		signIns.answer(request.id, { username: "ada", password: "hunter2" })
		signIns.answer(request.id, null)
		signIns.forget(TAB)
		expect(answers).toEqual([["ada", "hunter2"]])
	})

	it("cancels a tab's requests when its page goes, and leaves other tabs' waiting", () => {
		const signIns = makeSignIns()
		const gone = recorder()
		const other = recorder()
		signIns.add(intranet, gone.respond)
		const waiting = signIns.add({ ...intranet, tab: OTHER_TAB }, other.respond)
		signIns.forget(TAB)
		expect(gone.answers).toEqual([[]])
		expect(other.answers).toEqual([])
		expect(signIns.first(TAB)).toBeUndefined()
		expect(signIns.first(OTHER_TAB)).toEqual(waiting)
	})
})
