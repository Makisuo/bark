import { describe, expect, it } from "vitest"
import { Effect, Fiber, Layer, Stream } from "effect"
import { Engine, PageEvent } from "@bark/engine"
import { ShellCommand } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { Browser } from "../../browser.ts"
import { developmentBrowser } from "../../runtime.ts"
import { memoryEngine } from "./memory.ts"
import { portablePlatform } from "./platform.ts"

const withBrowser = async (
	check: (
		browser: Browser["Service"],
		memory: ReturnType<typeof memoryEngine>,
		engine: Engine["Service"],
	) => Effect.Effect<void>,
) => {
	const memory = memoryEngine()
	const root = mkdtempSync(join(tmpdir(), "bark-contract-"))
	writeFileSync(join(root, "intro.json"), JSON.stringify({ played: true }))
	const runtime = developmentBrowser().pipe(Layer.provideMerge(portablePlatform(memory.transport, root)))
	try {
		await Effect.runPromise(
			Effect.gen(function* () {
				const browser = yield* Browser
				yield* check(browser, memory, yield* Engine)
			}).pipe(Effect.provide(runtime), Effect.timeout("4 seconds")),
		)
		expect(memory.live.size).toBe(0)
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
}

describe("Browser with no Electron runtime", () => {
	it("keeps failed extension installs with the initiating profile", () =>
		withBrowser((browser) =>
			Effect.gen(function* () {
				const first = browser.state().activeProfileId
				browser.runUserAction("NewProfile", "Ui")
				while (browser.state().activeProfileId === first) yield* Effect.sleep(1)
				const second = browser.state().activeProfileId
				const id = "test-extension"
				// The portable engine always fails installation, without contacting the store.
				browser.run(ShellCommand.cases.InstallExtension.make({ id }))
				expect(browser.state().extensionInstall).toMatchObject({ _tag: "Failed", id })
				browser.run(ShellCommand.cases.SelectProfile.make({ id: first }))
				expect(browser.state().extensionInstall).toBeNull()
				browser.run(ShellCommand.cases.InstallExtension.make({ id: "another-extension" }))
				expect(browser.state().extensionInstall).toMatchObject({
					_tag: "Failed",
					id: "another-extension",
				})
				browser.run(ShellCommand.cases.SelectProfile.make({ id: second }))
				expect(browser.state().extensionInstall).toMatchObject({ _tag: "Failed", id })
			}),
		))
	it("queues work until ready, handles crashes, and never resurrects a closed page", () =>
		withBrowser((browser, memory, engine) =>
			Effect.gen(function* () {
				expect(browser.state().supportsExtensions).toBe(false)
				expect(engine.automation).toBeUndefined()
				memory.delayViews()
				const url = "https://first.example/"
				const id = browser.openTab(url, true, "Today")
				const page = browser.contentsOf(id)!
				expect(memory.commands.some((cmd) => cmd.id === page.id && cmd.op === "navigate")).toBe(false)
				memory.emit({ _tag: "Ready", id: page.id })
				yield* Effect.yieldNow
				expect(page.url()).toBe(url)
				memory.emit({ _tag: "Crash", id: page.id })
				yield* Effect.yieldNow
				expect(browser.state().tabs.find((t) => t.id === id)?.problem?._tag).toBe("Crashed")
				const late = browser.openTab("https://late.example/", true, "Today")
				const pending = browser.contentsOf(late)!
				browser.close(late)
				memory.emit({ _tag: "Ready", id: pending.id })
				expect(memory.commands.some((cmd) => cmd.id === pending.id && cmd.op === "navigate")).toBe(
					false,
				)
				expect(yield* Stream.runCollect(pending.events)).toEqual([PageEvent.Destroyed()])
			}),
		))
	it("fails queued queries when creation fails and drops a late acknowledgement", () =>
		withBrowser((browser, memory, engine) =>
			Effect.gen(function* () {
				memory.delayViews()
				const view = engine.createPageView(browser.session())
				const id = view.page.id
				view.page.load("https://pending.example/")
				const script = yield* Effect.forkChild(Effect.flip(view.page.run("1")).pipe(Effect.orDie))
				yield* Effect.yieldNow
				memory.emit({ _tag: "Failed", id, message: "Native view unavailable" })
				expect((yield* Effect.flip(view.ready).pipe(Effect.orDie))._tag).toBe("ViewFailed")
				expect((yield* Fiber.join(script))._tag).toBe("ScriptFailed")
				expect((yield* Effect.flip(view.page.capture).pipe(Effect.orDie))._tag).toBe("CaptureFailed")
				memory.emit({ _tag: "Ready", id })
				expect(
					memory.commands.some((command) => command.id === id && command.op === "navigate"),
				).toBe(false)
				expect(view.page.isLoading()).toBe(false)
				view.page.close()
			}),
		))
	it("isolates untrusted messages and restores history in a fresh view", () =>
		withBrowser((browser, memory, engine) =>
			Effect.gen(function* () {
				const id = browser.openTab("https://first.example/", true, "Today")
				const page = browser.contentsOf(id)!
				yield* Effect.yieldNow
				memory.emit({
					_tag: "Message",
					id: page.id,
					channel: Channel.command,
					payload: { _tag: "RemoveTab", id },
				})
				yield* page.loadAndWait("https://second.example/")
				expect(browser.contentsOf(id)).toBe(page)
				const saved = page.history()
				browser.close(id)
				const replacement = engine.createPageView(browser.session())
				replacement.page.restore(saved)
				yield* Effect.yieldNow
				expect(replacement.page.url()).toBe("https://second.example/")
				replacement.page.goBack()
				yield* Effect.yieldNow
				expect(replacement.page.url()).toBe("https://first.example/")
				expect(replacement.page.canGoForward()).toBe(true)
			}),
		))
	it("releases the private session and its pages on every retirement", () =>
		withBrowser((browser, memory) =>
			Effect.gen(function* () {
				const original = browser.session()
				for (let n = 0; n < 3; n++) {
					browser.runUserAction("NewPrivateProfile", "Ui")
					while (!browser.privateOnScreen()) yield* Effect.sleep(1)
					const session = browser.session()
					expect(session.profile).not.toBe(original.profile)
					const id = browser.openTab("https://private.example/", true, "Today")
					expect(browser.contentsOf(id)).toBeUndefined()
					const page = memory.commands.find(
						(cmd) => cmd.op === "create" && cmd.profile === session.profile,
					)!
					browser.runUserAction("ClosePrivateProfile", "Ui")
					while (
						!memory.commands.some((cmd) => cmd.op === "retire" && cmd.profile === session.profile)
					)
						yield* Effect.sleep(1)
					expect(memory.live.has(page.id)).toBe(false)
					expect(browser.session()).toBe(original)
				}
			}),
		))
})
