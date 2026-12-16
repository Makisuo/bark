import type { MessageBox } from "../../../packages/engine/src/Desktop.ts"
import { ShellCommand, type TabId } from "@bark/protocol"
import { HtmlLocator } from "@effect/ui/html/testing"
import { Deferred, Effect, Exit } from "effect"
import { TestClock } from "effect/testing"
import { expect, it } from "vitest"
import type { Browser } from "../../shell/src/browser.ts"
import { publish, publishUntil, withBrowserPlay } from "./test-browser-play.ts"

const button = (name: string) => HtmlLocator.role("button", { name })

/** The memory engine's number for the tab's page. */
const pageOf = (browser: Browser["Service"], id: TabId) => Number(browser.contentsOf(id)!.id)
const asleep = (browser: Browser["Service"], id: TabId) =>
	browser.state().tabs.find((tab) => tab.id === id)?.asleep

/**
 * A Mac short of memory, on which Bark sleeps pages unseen for five minutes, after a minute's grace, and
 * keeps three live (`lifecyclePolicy`): the minutes these tests wait for are few.
 */
const short = { memory: () => ({ total: 8 * 1024 ** 3, available: 0.25 * 1024 ** 3 }) }

/** Opens tabs behind the one on screen and lets them load. */
const background = (browser: Browser["Service"], ...sites: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const ids = sites.map((site) => browser.openTab(`https://${site}/`, false, "Today"))
		yield* publish
		return ids
	})

/** A host that sends its quits to the browser, and answers its questions as a test says. */
const quittingHost = (answer: (box: MessageBox) => number) => {
	const told: Array<boolean> = []
	const questions: Array<string> = []
	return {
		told,
		questions,
		desktop: {
			quits: { asked: () => true, answered: (going: boolean) => void told.push(going) },
			askWithCheckbox: () => Effect.succeed({ button: 0, checked: false }),
			ask: (_: unknown, box: MessageBox) =>
				Effect.sync(() => {
					questions.push(box.message)
					return answer(box)
				}),
		},
	}
}

it("keeps a tab with a draft, a call or a device awake when short of memory, but not its own say or notifications", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const [idle, draft, call, device, chat, own] = yield* background(
					browser,
					"idle.example",
					"draft.example",
					"call.example",
					"device.example",
					"chat.example",
					"own.example",
				)
				memory.inUse.set(pageOf(browser, draft!), ["Typed"])
				// Camera and microphone off: the call is still connected.
				memory.inUse.set(pageOf(browser, call!), ["Call"])
				memory.inUse.set(pageOf(browser, device!), ["Device"])
				// The page set its own onbeforeunload.
				memory.inUse.set(pageOf(browser, own!), ["BeforeUnload"])
				// Slack and Gmail keep notifying: the site may show notifications.
				browser.select(chat!)
				yield* publish
				browser.run(
					ShellCommand.cases.SetSitePermission.make({
						permission: "Notifications",
						setting: "Allow",
					}),
				)
				browser.openTab("https://front.example/", true, "Today")
				yield* publish
				yield* TestClock.adjust("6 minutes")
				yield* publishUntil("the idle tab to sleep", () => asleep(browser, idle!) === true)
				// What a site says of itself gives way to memory pressure: an onbeforeunload set and never cleared
				// would keep it awake for good.
				yield* TestClock.adjust("2 minutes")
				yield* publishUntil(
					"the pages kept only by their own say to sleep",
					() => asleep(browser, chat!) === true && asleep(browser, own!) === true,
				)
				for (const kept of [draft, call, device]) expect(asleep(browser, kept!)).toBe(false)
			}),
		"Memory",
		{ desktop: short },
	))

/** A 4 GB Mac with room to spare, which sleeps a page unseen for half an hour (`lifecyclePolicy`). */
const roomy = { memory: () => ({ total: 4 * 1024 ** 3, available: 3 * 1024 ** 3 }) }

it("keeps a tab awake by its own onbeforeunload or notifications past its idle time when memory is ample", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const [idle, chat, own] = yield* background(
					browser,
					"idle.example",
					"chat.example",
					"own.example",
				)
				memory.inUse.set(pageOf(browser, own!), ["BeforeUnload"])
				browser.select(chat!)
				yield* publish
				browser.run(
					ShellCommand.cases.SetSitePermission.make({
						permission: "Notifications",
						setting: "Allow",
					}),
				)
				browser.openTab("https://front.example/", true, "Today")
				yield* publish
				yield* TestClock.adjust("31 minutes")
				yield* publishUntil("the idle tab to sleep", () => asleep(browser, idle!) === true)
				expect(asleep(browser, chat!)).toBe(false)
				expect(asleep(browser, own!)).toBe(false)
				// Four hours unseen, they no longer hold it (`holding`, in `tab-lifecycle.test.ts`).
			}),
		"Memory",
		{ desktop: roomy },
	))

it("asks a page that would not sleep again only after ten minutes, and sleeps it once it is done", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const [draft] = yield* background(browser, "draft.example")
				const page = pageOf(browser, draft!)
				memory.inUse.set(page, ["Typed"])
				yield* TestClock.adjust("6 minutes")
				yield* publish
				expect(asleep(browser, draft!)).toBe(false)
				// The draft is sent; the page is not asked again until its ten minutes are up.
				memory.inUse.set(page, [])
				yield* TestClock.adjust("8 minutes")
				yield* publish
				expect(asleep(browser, draft!)).toBe(false)
				yield* TestClock.adjust("3 minutes")
				yield* publishUntil("the sent draft's tab to sleep", () => asleep(browser, draft!) === true)
			}),
		"Memory",
		{ desktop: short },
	))

it("keeps a page that does not answer whether it is in use awake", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const [stuck] = yield* background(browser, "stuck.example")
				const page = pageOf(browser, stuck!)
				memory.inUse.set(page, "Silent")
				yield* TestClock.adjust("6 minutes")
				yield* TestClock.adjust("2 seconds")
				yield* publish
				expect(asleep(browser, stuck!)).toBe(false)
				// Its silence counted as a refusal: it is not asked again for ten minutes, even once it answers.
				memory.inUse.set(page, [])
				yield* TestClock.adjust("8 minutes")
				yield* publish
				expect(asleep(browser, stuck!)).toBe(false)
				yield* TestClock.adjust("3 minutes")
				yield* publishUntil("the page that answers to sleep", () => asleep(browser, stuck!) === true)
			}),
		"Memory",
		{ desktop: short },
	))

it("sleeps a page whose script fails as it is asked, which has nothing to lose", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const [broken] = yield* background(browser, "broken.example")
				memory.inUse.set(pageOf(browser, broken!), "Fails")
				yield* TestClock.adjust("6 minutes")
				yield* publishUntil(
					"the page whose script fails to sleep",
					() => asleep(browser, broken!) === true,
				)
			}),
		"Memory",
		{ desktop: short },
	))

it("lets a sleeping tab's page run its unload, so what the site saves as it goes is saved", () =>
	withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const [discord] = yield* background(browser, "discord.example")
				const page = pageOf(browser, discord!)
				yield* TestClock.adjust("6 minutes")
				yield* publishUntil("the tab to sleep", () => asleep(browser, discord!) === true)
				expect(memory.unloaded).toContain(page)
			}),
		"Memory",
		{ desktop: short },
	))

it("closes a tab through its page's beforeunload: Stay keeps it, Leave closes it", () => {
	let leave = false
	const host = quittingHost(() => (leave ? 0 : 1))
	return withBrowserPlay(
		({ app, memory }, browser) =>
			Effect.gen(function* () {
				const id = browser.openTab("https://discord.example/", true, "Today")
				yield* publish
				const page = pageOf(browser, id)
				memory.asking.add(page)
				yield* app.click(button("Close discord.example"))
				yield* publishUntil("Leave site?", () => host.questions.includes("Leave this site?"))
				yield* publish
				// Stay: the tab and its page are as they were, and a later close asks again.
				expect(browser.state().tabs.map((tab) => tab.id)).toContain(id)
				expect(browser.contentsOf(id)?.isDestroyed()).toBe(false)
				expect(memory.commands.some((cmd) => cmd.op === "tryClose" && cmd.id === page)).toBe(true)
				yield* TestClock.adjust("10 seconds")
				expect(browser.state().tabs.map((tab) => tab.id)).toContain(id)
				leave = true
				yield* app.click(button("Close discord.example"))
				yield* publishUntil(
					"the tab to close",
					() => !browser.state().tabs.some((tab) => tab.id === id),
				)
				expect(host.questions.filter((question) => question === "Leave this site?")).toHaveLength(2)
			}),
		"Memory",
		{ desktop: host.desktop },
	)
})

it("closes a tab whose page asks nothing through its beforeunload and unload, without a question", () => {
	const host = quittingHost(() => 0)
	return withBrowserPlay(
		({ app, memory }, browser) =>
			Effect.gen(function* () {
				const id = browser.openTab("https://plain.example/", true, "Today")
				yield* publish
				const page = pageOf(browser, id)
				yield* app.click(button("Close plain.example"))
				yield* publishUntil(
					"the tab to close",
					() => !browser.state().tabs.some((tab) => tab.id === id),
				)
				const ops = memory.commands.filter((cmd) => cmd.id === page).map((cmd) => cmd.op)
				expect(ops.slice(-2)).toEqual(["tryClose", "dispose"])
				expect(host.questions).toEqual([])
			}),
		"Memory",
		{ desktop: host.desktop },
	)
})

it("quits only once each page ran its unload; Stay on Leave site? calls the quit off and Bark goes on", () => {
	let leave = false
	const host = quittingHost((box) => (box.message === "Leave this site?" && !leave ? 1 : 0))
	return withBrowserPlay(
		({ app, memory }, browser) =>
			Effect.gen(function* () {
				const [plain] = yield* background(browser, "plain.example")
				const discord = browser.openTab("https://discord.example/", true, "Today")
				yield* publish
				const discordPage = pageOf(browser, discord)
				const plainPage = pageOf(browser, plain!)
				memory.asking.add(discordPage)
				browser.requestQuit()
				yield* publishUntil("Leave site?", () => host.questions.includes("Leave this site?"))
				yield* publishUntil("the quit to be called off", () => host.told.includes(false))
				yield* publish
				// Stay: Bark is as it was, but for the page that had already gone, which sleeps where it was.
				expect(host.told).not.toContain(true)
				expect(browser.contentsOf(discord)?.isDestroyed()).toBe(false)
				expect(asleep(browser, plain!)).toBe(true)
				expect(memory.commands.some((cmd) => cmd.op === "tryClose" && cmd.id === plainPage)).toBe(
					true,
				)
				// And it is usable: a tab opens, and the sleeping one wakes.
				browser.openTab("https://next.example/", true, "Today")
				yield* publish
				yield* app.expect(button("next.example")).toHaveAttribute("aria-current", "page")
				browser.select(plain!)
				yield* publish
				expect(asleep(browser, plain!)).toBe(false)
				// Quit again, and leave: Bark goes.
				leave = true
				browser.requestQuit()
				yield* publishUntil("Bark to quit", () => host.told.at(-1) === true)
				expect(host.questions.filter((question) => question === "Leave this site?")).toHaveLength(2)
			}),
		"Memory",
		{ desktop: host.desktop },
	)
})

it("quits only once a tab already asking Leave site? is answered, and its Stay calls the quit off", () => {
	const told: Array<boolean> = []
	const answer = Deferred.makeUnsafe<number>()
	const desktop = {
		quits: { asked: () => true, answered: (going: boolean) => void told.push(going) },
		askWithCheckbox: () => Effect.succeed({ button: 0, checked: false }),
		ask: (_: unknown, box: MessageBox) =>
			box.message === "Leave this site?" ? Deferred.await(answer) : Effect.succeed(0),
	}
	return withBrowserPlay(
		({ app, memory }, browser) =>
			Effect.gen(function* () {
				const id = browser.openTab("https://discord.example/", true, "Today")
				yield* publish
				memory.asking.add(pageOf(browser, id))
				yield* app.click(button("Close discord.example"))
				yield* publish
				// The question is up; the quit waits for it, past the time a page has to go, and does not go.
				browser.requestQuit()
				yield* TestClock.adjust("10 seconds")
				yield* publish
				expect(told).not.toContain(true)
				expect(browser.state().tabs.some((tab) => tab.id === id)).toBe(true)
				Deferred.doneUnsafe(answer, Exit.succeed(1))
				yield* TestClock.adjust("10 seconds")
				yield* publish
				expect(told).not.toContain(true)
				expect(browser.state().tabs.some((tab) => tab.id === id)).toBe(true)
				expect(browser.contentsOf(id)?.isDestroyed()).toBe(false)
			}),
		"Memory",
		{ desktop },
	)
})

it("asks about a page that stopped answering: Wait gives it longer, Kill Page ends its renderer", () => {
	let kill = false
	const asked: Array<MessageBox> = []
	return withBrowserPlay(
		({ memory }, browser) =>
			Effect.gen(function* () {
				const id = browser.openTab("https://hung.example/", true, "Today")
				yield* publish
				const page = pageOf(browser, id)
				const hangAnswers = () =>
					memory.commands.flatMap((cmd) => (cmd.op === "hang" && cmd.id === page ? [cmd.kill] : []))
				memory.emit({ _tag: "Unresponsive", id: page })
				yield* publishUntil("Page Unresponsive", () => hangAnswers().length === 1)
				expect(asked[0]).toMatchObject({
					message: "This page isn't responding",
					buttons: ["Wait", "Kill Page"],
				})
				expect(hangAnswers()).toEqual([false])
				// Still hung: asked again, and killed.
				kill = true
				memory.emit({ _tag: "Unresponsive", id: page })
				yield* publishUntil("the kill", () => hangAnswers().length === 2)
				expect(hangAnswers()).toEqual([false, true])
			}),
		"Memory",
		{
			desktop: {
				ask: (_, box) =>
					Effect.sync(() => {
						asked.push(box)
						return kill ? 1 : 0
					}),
			},
		},
	)
})
